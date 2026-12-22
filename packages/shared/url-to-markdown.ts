import { htmlToMarkdown } from "./html-to-markdown";
/**
 * URL-to-Markdown conversion.
 *
 * Fetches a URL via Jina Reader (default) or plain fetch + Turndown,
 * returning clean markdown for the annotation pipeline.
 */
import { hasValue } from "./project.ts";
import { ignore, repeated, attempts } from "./single-flight";

export interface UrlToMarkdownOptions {
  /** Whether to use Jina Reader (true) or plain fetch+Turndown (false). */
  useJina: boolean;
}

export interface UrlToMarkdownResult {
  markdown: string;
  source: "jina" | "fetch+turndown" | "fetch-raw" | "content-negotiation";
}

/** True when the source indicates the markdown was converted from HTML,
 *  not returned as-is from the origin. */
export const isConvertedSource = (
  source: UrlToMarkdownResult["source"]
): boolean => source === "jina" || source === "fetch+turndown";

const FETCH_TIMEOUT_MS = 30_000;
const MAX_BODY_BYTES = 10 * 1024 * 1024;

/**
 * Skip Jina for local/private URLs — fetch them directly instead.
 *
 * IMPORTANT — IPv6 hostname format (verified empirically in Bun 1.3.11 and Node 22):
 * The WHATWG URL `hostname` getter returns IPv6 addresses WITH brackets.
 * This is why PRIVATE_IPV6 uses `^\[` — it matches the actual runtime output.
 *
 * Verified outputs (both Bun and Node return identical results):
 *   new URL("http://[::1]:3000/").hostname          → "[::1]"
 *   new URL("http://[fe80::1]/").hostname            → "[fe80::1]"
 *   new URL("http://[fc00::1]/").hostname            → "[fc00::1]"
 *   new URL("http://[fd12::1]/").hostname            → "[fd12::1]"
 *   new URL("http://[::ffff:192.168.0.1]/").hostname → "[::ffff:c0a8:1]"
 *   new URL("http://[::ffff:169.254.169.254]/").hostname → "[::ffff:a9fe:a9fe]"
 *
 * The unbracketed "::1" check (line below) covers the edge case defensively.
 */
const PRIVATE_IPV4 =
  /^(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|169\.254)\.\d{1,3}\.\d{1,3}$/u;
// Bracketed IPv6 private/reserved prefixes (matches WHATWG URL hostname getter output).
// fc00::/7 covers fc00:: through fdff::, so match [fc or [fd prefix.
const PRIVATE_IPV6 = /^\[(?:::1|::ffff:|fe80:|fc[0-9a-f]{2}:|fd[0-9a-f]{2}:)/iu;
const isLocalUrl = (url: string): boolean => {
  try {
    const { hostname } = new URL(url);
    if (
      hostname === "localhost" ||
      hostname === "::1" ||
      hostname === "[::1]" ||
      hostname === "0.0.0.0" ||
      hostname.endsWith(".local") ||
      hostname.startsWith("127.") ||
      PRIVATE_IPV4.test(hostname)
    ) {
      return true;
    }
    // IPv6 private ranges: link-local (fe80::), unique-local (fc00::/fd00::),
    // and IPv4-mapped (::ffff:) which embeds private IPv4 in hex notation
    if (PRIVATE_IPV6.test(hostname)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
};

/** Read response body with a size limit. Throws if the body exceeds MAX_BODY_BYTES. */
const readBodyWithLimit = async (res: Response): Promise<string> => {
  const contentLength = res.headers.get("content-length");
  if (hasValue(contentLength)) {
    const bytes = parseDecimal(contentLength);
    if (bytes > MAX_BODY_BYTES) {
      res.body?.cancel().catch(ignore);
      throw new Error(
        `Response too large (${Math.round(bytes / 1024 / 1024)}MB, max 10MB)`
      );
    }
  }
  const reader = res.body?.getReader();
  if (!reader) {
    // Null body is rare (e.g. manually constructed Response). Still enforce
    // the size limit via the text result length as a best-effort fallback.
    const text = await res.text();
    if (text.length > MAX_BODY_BYTES) {
      throw new Error(
        `Response too large (>${Math.round(MAX_BODY_BYTES / 1024 / 1024)}MB, max 10MB)`
      );
    }
    return text;
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  for await (const { done, value } of repeated(
    async () => await reader.read()
  )) {
    if (done) {
      break;
    }
    totalBytes += value.byteLength;
    if (totalBytes > MAX_BODY_BYTES) {
      reader.cancel().catch(ignore);
      throw new Error(
        `Response too large (>${Math.round(MAX_BODY_BYTES / 1024 / 1024)}MB, max 10MB)`
      );
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
};

const MAX_REDIRECTS = 10;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Fetch a URL as raw text — for .md/.mdx URLs that are already markdown.
 * Returns null if the server returns HTML (e.g. GitHub's viewer page for
 * a .md file), signaling the caller to fall through to Jina/Turndown.
 *
 * Uses redirect: "manual" with isLocalUrl validation on each hop —
 * same SSRF protection as fetchViaTurndown.
 */
const fetchRawText = async (url: string): Promise<string | null> => {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, FETCH_TIMEOUT_MS);
  const headers = {
    "User-Agent":
      "Mozilla/5.0 (compatible; Plannotator/1.0; +https://plannotator.ai)",
  };
  try {
    let currentUrl = url;
    let res = await fetch(currentUrl, {
      headers,
      redirect: "manual",
      signal: controller.signal,
    });

    for await (const _i of attempts(MAX_REDIRECTS)) {
      if (!REDIRECT_STATUSES.has(res.status)) {
        break;
      }
      const location = res.headers.get("location");
      if (!hasValue(location)) {
        break;
      }
      currentUrl = new URL(location, currentUrl).href;
      if (isLocalUrl(currentUrl)) {
        throw new Error(`Redirect to private/local URL blocked: ${currentUrl}`);
      }
      res.body?.cancel().catch(ignore);
      res = await fetch(currentUrl, {
        headers,
        redirect: "manual",
        signal: controller.signal,
      });
    }

    if (REDIRECT_STATUSES.has(res.status)) {
      res.body?.cancel().catch(ignore);
      throw new Error("Too many redirects");
    }
    if (!res.ok) {
      res.body?.cancel().catch(ignore);
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    // If server returns HTML (e.g. GitHub's .md viewer), signal caller to
    // fall through to Jina/Turndown instead of using raw content
    const ct = res.headers.get("content-type") ?? "";
    if (ct.includes("text/html") || ct.includes("application/xhtml+xml")) {
      res.body?.cancel().catch(ignore);
      return null;
    }
    return await readBodyWithLimit(res);
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`Timed out fetching ${url}`, { cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Content negotiation fast path — request `text/markdown` via the Accept header.
 * Sites that support Cloudflare's "Markdown for Agents" (or similar) will return
 * markdown directly, letting us skip Jina and Turndown entirely.
 * Returns null if the server doesn't serve markdown.
 */
// Short timeout — this is a best-effort optimization
const NEGOTIATION_TIMEOUT_MS = 5000;

const fetchViaContentNegotiation = async (
  url: string
): Promise<string | null> => {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, NEGOTIATION_TIMEOUT_MS);
  const headers = {
    "User-Agent":
      "Mozilla/5.0 (compatible; Plannotator/1.0; +https://plannotator.ai)",
    Accept: "text/markdown, text/html;q=0.9",
  };

  try {
    let currentUrl = url;
    let res = await fetch(currentUrl, {
      headers,
      redirect: "manual",
      signal: controller.signal,
    });

    for await (const _i of attempts(MAX_REDIRECTS)) {
      if (!REDIRECT_STATUSES.has(res.status)) {
        break;
      }
      const location = res.headers.get("location");
      if (!hasValue(location)) {
        break;
      }
      currentUrl = new URL(location, currentUrl).href;
      if (isLocalUrl(currentUrl)) {
        res.body?.cancel().catch(ignore);
        return null;
      }
      res.body?.cancel().catch(ignore);
      res = await fetch(currentUrl, {
        headers,
        redirect: "manual",
        signal: controller.signal,
      });
    }

    if (!res.ok) {
      res.body?.cancel().catch(ignore);
      return null;
    }

    const ct = res.headers.get("content-type") ?? "";
    if (!ct.includes("text/markdown")) {
      res.body?.cancel().catch(ignore);
      return null;
    }

    return await readBodyWithLimit(res);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

/** Fetch via Jina Reader — returns markdown directly. */
const fetchViaJina = async (url: string): Promise<string> => {
  // Strip fragment (never sent to server) and encode for Jina's path-based API
  const [cleanUrl] = url.split("#");
  const jinaUrl = `https://r.jina.ai/${cleanUrl}`;
  const headers: Record<string, string> = {
    Accept: "text/plain",
  };

  const apiKey = process.env.JINA_API_KEY;
  if (hasValue(apiKey)) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(jinaUrl, { headers, signal: controller.signal });
    if (!res.ok) {
      res.body?.cancel().catch(ignore);
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    return await readBodyWithLimit(res);
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("timed out", { cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
};

/** Fetch raw HTML and convert via Turndown. Follows redirects manually to validate each hop. */
const fetchViaTurndown = async (url: string): Promise<string> => {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, FETCH_TIMEOUT_MS);

  const headers = {
    "User-Agent":
      "Mozilla/5.0 (compatible; Plannotator/1.0; +https://plannotator.ai)",
    Accept: "text/html,application/xhtml+xml",
  };

  try {
    let currentUrl = url;
    let res = await fetch(currentUrl, {
      headers,
      redirect: "manual",
      signal: controller.signal,
    });

    for await (const _i of attempts(MAX_REDIRECTS)) {
      if (!REDIRECT_STATUSES.has(res.status)) {
        break;
      }
      const location = res.headers.get("location");
      if (!hasValue(location)) {
        break;
      }

      currentUrl = new URL(location, currentUrl).href;
      if (isLocalUrl(currentUrl)) {
        throw new Error(`Redirect to private/local URL blocked: ${currentUrl}`);
      }
      res.body?.cancel().catch(ignore);
      res = await fetch(currentUrl, {
        headers,
        redirect: "manual",
        signal: controller.signal,
      });
    }

    if (REDIRECT_STATUSES.has(res.status)) {
      res.body?.cancel().catch(ignore);
      throw new Error("Too many redirects");
    }
    if (!res.ok) {
      res.body?.cancel().catch(ignore);
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    const contentType = res.headers.get("content-type") ?? "";
    if (
      !contentType.includes("text/html") &&
      !contentType.includes("application/xhtml+xml")
    ) {
      res.body?.cancel().catch(ignore);
      throw new Error(`Not an HTML page (content-type: ${contentType})`);
    }
    const html = await readBodyWithLimit(res);
    return htmlToMarkdown(html);
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`Timed out fetching ${url}`, { cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Fetch a URL and return its content as markdown.
 *
 * When `useJina` is true, attempts Jina Reader first (returns markdown
 * directly, handles JS-rendered pages). On failure, warns to stderr
 * and falls back to plain fetch + Turndown.
 */
export const urlToMarkdown = async (
  url: string,
  options: UrlToMarkdownOptions
): Promise<UrlToMarkdownResult> => {
  // URLs pointing to markdown files — fetch raw if the server returns plain text.
  // If the server returns HTML (e.g. GitHub's .md viewer), fall through to Jina/Turndown.
  const urlPath = (url.split("?")[0] ?? "").split("#")[0] ?? "";
  if (/\.mdx?$/iu.test(urlPath)) {
    const text = await fetchRawText(url);
    if (text !== null) {
      return { markdown: text, source: "fetch-raw" };
    }
    // Server returned HTML for this .md URL — fall through to normal conversion
  }

  // Content negotiation fast path — if the server natively returns markdown
  // (e.g. Cloudflare's Markdown for Agents), skip Jina/Turndown entirely.
  const local = isLocalUrl(url);
  if (!local) {
    const negotiated = await fetchViaContentNegotiation(url);
    if (negotiated !== null) {
      return { markdown: negotiated, source: "content-negotiation" };
    }
  }

  if (options.useJina && !local) {
    try {
      const markdown = await fetchViaJina(url);
      return { markdown, source: "jina" };
    } catch (error) {
      process.stderr.write(
        `[plannotator] Warning: Jina Reader failed (${error instanceof Error ? error.message : String(error)}), falling back to direct fetch...\n`
      );
    }
  }

  const markdown = await fetchViaTurndown(url);
  return { markdown, source: "fetch+turndown" };
};

const parseDecimal = (text: string) => Number(/^\s*[+-]?\d+/u.exec(text)?.[0]);
