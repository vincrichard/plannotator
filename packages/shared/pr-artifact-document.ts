import type { PRContext, PRMetadata, PRRuntime } from "./pr-types";
import { repeated, attempts } from "./single-flight";

const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
const MAX_MEDIA_BYTES = 64 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 4;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const AUTH_CACHE_MS = 5 * 60 * 1000;
const PRIVATE_IPV4_RE =
  /^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/u;
const PRIVATE_IPV6_RE = /^\[(?:::1|::ffff:|fe80:|fc|fd)/iu;
/**
 * A GitLab upload secret is 32 lowercase hex characters and the filename is a single path
 * segment. Matching a looser shape would let a link in an attacker-authored MR body steer
 * the rewritten, credentialed GET at an arbitrary `/api/v4/...` path, leaving the safety of
 * that request to GitLab's router rather than to this allowlist.
 */
const GITLAB_UPLOAD_RE =
  /^\/uploads\/(?<secret>[0-9a-f]{32})\/(?<filename>[^/]+)$/u;
/** Provider sign-in entry points. Landing here means our credentials were not accepted. */
const SIGN_IN_PATH_RE =
  /^\/(?:users\/(?:sign_in|auth)|login|session|oauth\/authorize)(?:\/|$)/u;

interface ProviderAuthCacheEntry {
  readonly expiresAt: number;
  readonly promise: Promise<Record<string, string>>;
}

const providerAuthCache = new Map<string, ProviderAuthCacheEntry>();

export class PRArtifactDocumentError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "PRArtifactDocumentError";
    this.status = status;
  }
}

export interface PRArtifactDocument {
  readonly content: string;
  readonly contentType: string;
}

/** Bounded provider content suitable for a same-origin media response. */
export interface PRArtifactContent {
  readonly content: Uint8Array;
  readonly contentType: string;
  readonly status: number;
  readonly contentRange?: string;
  readonly acceptRanges?: string;
}

export interface PRArtifactContentOptions {
  /** Context-referenced document from which a relative resource was derived. */
  readonly sourceUrl?: string;
  /** Valid single-range header forwarded for video seeking. */
  readonly range?: string;
}

const contextMarkdown = (context: PRContext): readonly string[] => [
  context.body,
  ...context.comments.map((comment) => comment.body),
  ...context.reviews.map((review) => review.body),
  ...context.reviewThreads.flatMap((thread) =>
    thread.comments.map((comment) => comment.body)
  ),
];

const decodeHtmlEntities = (value: string): string =>
  value.replaceAll(/&(?:amp|quot|apos|lt|gt|#\d+|#x[\da-f]+);/giu, (entity) => {
    const normalized = entity.toLowerCase();
    if (normalized === "&amp;") {
      return "&";
    }
    if (normalized === "&quot;") {
      return '"';
    }
    if (normalized === "&apos;") {
      return "'";
    }
    if (normalized === "&lt;") {
      return "<";
    }
    if (normalized === "&gt;") {
      return ">";
    }
    const numeric = normalized.startsWith("&#x")
      ? Number.parseInt(normalized.slice(3, -1), 16)
      : Number(normalized.slice(2, -1));
    return Number.isInteger(numeric) && numeric >= 0 && numeric <= 0x10_ff_ff
      ? String.fromCodePoint(numeric)
      : entity;
  });

const isReferencedByContext = (
  url: URL,
  metadata: PRMetadata,
  context: PRContext
): boolean => {
  const metadataOrigin = new URL(metadata.url).origin.toLowerCase();
  const needles = [url.href];
  if (url.origin.toLowerCase() === metadataOrigin) {
    needles.push(`${url.pathname}${url.search}`);
  }
  return contextMarkdown(context).some((markdown) => {
    const decodedEntities = decodeHtmlEntities(markdown);
    return needles.some((needle) => decodedEntities.includes(needle));
  });
};

const providerOrigin = (metadata: PRMetadata): string =>
  new URL(metadata.url).origin.toLowerCase();

const isSameOrigin = (url: URL, origin: string): boolean =>
  url.origin.toLowerCase() === origin;

interface GitHubRepositoryPath {
  readonly mode: "blob" | "raw";
  readonly remainder: string;
}

const githubRepositoryPath = (
  url: URL,
  metadata: Extract<PRMetadata, { platform: "github" }>
): GitHubRepositoryPath | null => {
  const [owner, repo, rawMode, ...remainder] = url.pathname
    .split("/")
    .filter(Boolean);
  if (
    owner?.toLowerCase() !== metadata.owner.toLowerCase() ||
    repo?.toLowerCase() !== metadata.repo.toLowerCase()
  ) {
    return null;
  }
  const mode = rawMode?.toLowerCase();
  if ((mode !== "blob" && mode !== "raw") || remainder.length === 0) {
    return null;
  }
  return { mode, remainder: remainder.join("/") };
};

const isGitHubArtifactHost = (
  url: URL,
  metadata: Extract<PRMetadata, { platform: "github" }>
): boolean => {
  const origin = url.origin.toLowerCase();
  const metadataOrigin = providerOrigin(metadata);
  if (origin === metadataOrigin) {
    if (/^\/user-attachments\/(?:assets|files)\//u.test(url.pathname)) {
      return true;
    }
    return githubRepositoryPath(url, metadata) !== null;
  }
  if (metadataOrigin !== "https://github.com") {
    return false;
  }
  if (origin === "https://raw.githubusercontent.com") {
    const [owner, repo] = url.pathname.split("/").filter(Boolean);
    return (
      owner?.toLowerCase() === metadata.owner.toLowerCase() &&
      repo?.toLowerCase() === metadata.repo.toLowerCase()
    );
  }
  return (
    origin === "https://user-images.githubusercontent.com" ||
    origin === "https://private-user-images.githubusercontent.com"
  );
};

const isGitLabArtifactHost = (
  url: URL,
  metadata: Extract<PRMetadata, { platform: "gitlab" }>
): boolean => {
  if (!isSameOrigin(url, providerOrigin(metadata))) {
    return false;
  }
  const projectPath = `/${metadata.projectPath.replaceAll(/^\/+|\/+$/gu, "")}`;
  return (
    url.pathname.startsWith("/uploads/") ||
    url.pathname.startsWith(`${projectPath}/uploads/`) ||
    url.pathname.startsWith(`${projectPath}/-/raw/`) ||
    url.pathname.startsWith(`${projectPath}/-/blob/`)
  );
};

const gitlabProjectPath = (
  metadata: Extract<PRMetadata, { platform: "gitlab" }>
): string => metadata.projectPath.replaceAll(/^\/+|\/+$/gu, "");

/**
 * GitLab serves `/uploads/<secret>/<file>` from a Rails web route that only honors
 * session cookies — a `PRIVATE-TOKEN` request is redirected to the sign-in page, so the
 * link is unreadable from a CLI. The uploads REST API serves the same bytes for a token,
 * so route upload links through it.
 */
const gitlabUploadApiUrl = (
  url: URL,
  metadata: Extract<PRMetadata, { platform: "gitlab" }>
): URL | null => {
  const projectPath = gitlabProjectPath(metadata);
  const projectPrefix = `/${projectPath}`;
  const uploadPath = url.pathname.startsWith(`${projectPrefix}/uploads/`)
    ? url.pathname.slice(projectPrefix.length)
    : url.pathname;
  const match = GITLAB_UPLOAD_RE.exec(uploadPath);
  if (match === null) {
    return null;
  }
  const [, secret, filename] = match;
  return new URL(
    `${url.origin}/api/v4/projects/${encodeURIComponent(projectPath)}/uploads/${secret}/${filename}${url.search}`
  );
};

const isProviderArtifactUrl = (url: URL, metadata: PRMetadata): boolean => {
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return false;
  }
  // Bitbucket artifact documents are not supported yet: no URL is a provider artifact.
  if (metadata.platform === "bitbucket") {
    return false;
  }
  return metadata.platform === "github"
    ? isGitHubArtifactHost(url, metadata)
    : isGitLabArtifactHost(url, metadata);
};

const providerContentUrl = (url: URL, metadata: PRMetadata): URL => {
  if (metadata.platform === "bitbucket") {
    return url;
  }
  if (metadata.platform === "github") {
    const metadataOrigin = providerOrigin(metadata);
    if (isSameOrigin(url, metadataOrigin)) {
      const repositoryPath = githubRepositoryPath(url, metadata);
      if (repositoryPath !== null) {
        const repoPrefix = `/${metadata.owner}/${metadata.repo}/`;
        if (metadataOrigin === "https://github.com") {
          return new URL(
            `https://raw.githubusercontent.com${repoPrefix}${repositoryPath.remainder}${url.search}`
          );
        }
        if (repositoryPath.mode === "blob") {
          return new URL(
            `${url.origin}${repoPrefix}raw/${repositoryPath.remainder}${url.search}`
          );
        }
      }
    }
    return url;
  }

  const uploadUrl = gitlabUploadApiUrl(url, metadata);
  if (uploadUrl !== null) {
    return uploadUrl;
  }

  const blobMarker = "/-/blob/";
  if (url.pathname.includes(blobMarker)) {
    const rawUrl = new URL(url);
    rawUrl.pathname = rawUrl.pathname.replace(blobMarker, "/-/raw/");
    return rawUrl;
  }
  return url;
};

/** True only for context-referenced attachment/file URLs on the active provider. */
export const isPRArtifactDocumentUrlAllowed = (
  rawUrl: string,
  metadata: PRMetadata,
  context: PRContext
): boolean => {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  url.hash = "";
  return (
    isProviderArtifactUrl(url, metadata) &&
    isReferencedByContext(url, metadata, context)
  );
};

const isPRArtifactContentUrlAllowed = (
  rawUrl: string,
  sourceUrl: string | undefined,
  metadata: PRMetadata,
  context: PRContext
): boolean => {
  if (sourceUrl === undefined) {
    return isPRArtifactDocumentUrlAllowed(rawUrl, metadata, context);
  }
  if (!isPRArtifactDocumentUrlAllowed(sourceUrl, metadata, context)) {
    return false;
  }
  try {
    const url = new URL(rawUrl);
    url.hash = "";
    return isProviderArtifactUrl(url, metadata);
  } catch {
    return false;
  }
};

const isPrivateNetworkUrl = (url: URL): boolean => {
  const host = url.hostname.toLowerCase();
  return (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "[::1]" ||
    host.endsWith(".local") ||
    PRIVATE_IPV4_RE.test(host) ||
    PRIVATE_IPV6_RE.test(host)
  );
};

const mayFollowProviderRedirect = (currentUrl: URL, nextUrl: URL): boolean => {
  if (currentUrl.protocol === "https:" && nextUrl.protocol !== "https:") {
    return false;
  }
  return (
    (nextUrl.protocol === "https:" || nextUrl.protocol === "http:") &&
    !isPrivateNetworkUrl(nextUrl)
  );
};

const providerAuthHeaders = async (
  runtime: PRRuntime,
  metadata: PRMetadata
): Promise<Record<string, string>> => {
  const cacheKey = `${metadata.platform}:${metadata.host.toLowerCase()}`;
  const cached = providerAuthCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return await cached.promise;
  }

  const promise = (async (): Promise<Record<string, string>> => {
    try {
      if (metadata.platform === "bitbucket") {
        return {};
      }
      const command = metadata.platform === "github" ? "gh" : "glab";
      const args =
        metadata.platform === "github"
          ? ["auth", "token", "--hostname", metadata.host]
          : ["config", "get", "token", "--host", metadata.host];
      const result = await runtime.runCommand(command, args);
      const token = result.exitCode === 0 ? result.stdout.trim() : "";
      if (token === "") {
        return {};
      }
      return metadata.platform === "github"
        ? { Authorization: `Bearer ${token}` }
        : { "PRIVATE-TOKEN": token };
    } catch {
      return {};
    }
  })();
  providerAuthCache.set(cacheKey, {
    expiresAt: Date.now() + AUTH_CACHE_MS,
    promise,
  });
  const headers = await promise;
  if (Object.keys(headers).length === 0) {
    providerAuthCache.delete(cacheKey);
  }
  return headers;
};

const shouldSendProviderAuth = (url: URL, metadata: PRMetadata): boolean => {
  const origin = url.origin.toLowerCase();
  const metadataOrigin = providerOrigin(metadata);
  if (origin === metadataOrigin) {
    return true;
  }
  if (
    metadata.platform === "gitlab" ||
    metadataOrigin !== "https://github.com"
  ) {
    return false;
  }
  return (
    origin === "https://raw.githubusercontent.com" ||
    origin === "https://private-user-images.githubusercontent.com"
  );
};

/**
 * Our credentials were not accepted. Name the command that fixes it: the alternative is a
 * bare transport status, which reads as a broken artifact rather than a missing login.
 */
const providerAuthRequiredError = (
  metadata: PRMetadata
): PRArtifactDocumentError => {
  const loginHint = (() => {
    if (metadata.platform === "github") {
      return `gh auth login --hostname ${metadata.host}`;
    }
    if (metadata.platform === "bitbucket") {
      return "set PLANNOTATOR_BITBUCKET_TOKEN";
    }
    return `glab auth login --hostname ${metadata.host}`;
  })();
  return new PRArtifactDocumentError(
    `Artifact host requires authentication: run \`${loginHint}\``,
    401
  );
};

/**
 * A direct refusal carries the same diagnosis as a sign-in redirect: GitLab's `/api/v4`
 * routes answer 401/403 as JSON instead of redirecting to a login page. GitHub's 403 is
 * excluded because it also covers rate limiting and SSO enforcement, where a login hint
 * would point at the wrong problem.
 */
const isProviderAuthRefusal = (status: number, metadata: PRMetadata): boolean =>
  status === 401 || (status === 403 && metadata.platform === "gitlab");

const responseContentLength = (response: Response): number | undefined => {
  const contentEncoding = response.headers.get("content-encoding");
  if (
    contentEncoding !== null &&
    contentEncoding.toLowerCase() !== "identity"
  ) {
    return undefined;
  }
  const rawLength = response.headers.get("content-length");
  if (rawLength === null || !/^\d+$/u.test(rawLength)) {
    return undefined;
  }
  const contentLength = Number(rawLength);
  return Number.isSafeInteger(contentLength) ? contentLength : undefined;
};

const rejectOversizedResponse = async (
  response: Response,
  maxBytes: number
): Promise<void> => {
  const contentLength = responseContentLength(response);
  if (contentLength === undefined || contentLength <= maxBytes) {
    return;
  }
  await response.body?.cancel();
  throw new PRArtifactDocumentError(
    "Artifact content is too large to preview",
    413
  );
};

const readBytesWithLimit = async (
  response: Response,
  maxBytes: number
): Promise<Uint8Array> => {
  await rejectOversizedResponse(response, maxBytes);
  const reader = response.body?.getReader();
  if (reader === undefined) {
    const content = new Uint8Array(await response.arrayBuffer());
    if (content.byteLength > maxBytes) {
      throw new PRArtifactDocumentError(
        "Artifact content is too large to preview",
        413
      );
    }
    return content;
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  for await (const chunk of repeated(async () => await reader.read())) {
    if (chunk.done) {
      break;
    }
    totalBytes += chunk.value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel();
      throw new PRArtifactDocumentError(
        "Artifact content is too large to preview",
        413
      );
    }
    chunks.push(chunk.value);
  }
  const content = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    content.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return content;
};

/**
 * The GitLab uploads API answers every file with `application/octet-stream`. Responses are
 * served with `nosniff`, so an unrefined type would stop images and video from rendering.
 *
 * Deliberately no `html` or `js`: naming an active type here buys nothing, because an HTML
 * artifact is read through the document route, which always serves `text/plain`. Leaving
 * them in would make the safety of the media route depend on its CSP header forever.
 */
const EXTENSION_CONTENT_TYPES: Readonly<Record<string, string>> = {
  avif: "image/avif",
  css: "text/css",
  gif: "image/gif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  json: "application/json",
  md: "text/markdown",
  mov: "video/quicktime",
  mp4: "video/mp4",
  pdf: "application/pdf",
  png: "image/png",
  svg: "image/svg+xml",
  txt: "text/plain",
  webm: "video/webm",
  webp: "image/webp",
};

const refineOpaqueContentType = (contentType: string, url: URL): string => {
  if (contentType !== "application/octet-stream") {
    return contentType;
  }
  const extension = url.pathname.split(".").pop()?.toLowerCase() ?? "";
  return EXTENSION_CONTENT_TYPES[extension] ?? contentType;
};

const isValidRangeHeader = (range: string | undefined): range is string =>
  range !== undefined && /^bytes=\d*-\d*$/u.test(range);

const proxyUrl = (rawUrl: string, sourceUrl: string): string =>
  `/api/pr-artifact-content?${new URLSearchParams({ url: rawUrl, source: sourceUrl })}`;

const rewriteCssReferences = (
  css: string,
  cssUrl: URL,
  sourceUrl: string,
  metadata: PRMetadata
): string => {
  const rewriteReference = (rawReference: string): string | null => {
    const reference = rawReference.trim();
    if (
      reference === "" ||
      reference.startsWith("#") ||
      /^(?:data|blob):/iu.test(reference)
    ) {
      return null;
    }
    try {
      const resolved = new URL(reference, cssUrl);
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
        return null;
      }
      if (!isProviderArtifactUrl(resolved, metadata)) {
        return null;
      }
      return proxyUrl(resolved.href, sourceUrl);
    } catch {
      return null;
    }
  };
  const urlsRewritten = css.replaceAll(
    /url\(\s*(?<quote>["']?)(?<reference>[^"')]+)\k<quote>\s*\)/giu,
    (match, quote: string, rawReference: string) => {
      const rewritten = rewriteReference(rawReference);
      return rewritten === null ? match : `url(${quote}${rewritten}${quote})`;
    }
  );
  return urlsRewritten.replaceAll(
    /(?<prefix>@import\s+)(?<quote>["'])(?<reference>[^"']+)\k<quote>/giu,
    (match, prefix: string, quote: string, rawReference: string) => {
      const rewritten = rewriteReference(rawReference);
      return rewritten === null
        ? match
        : `${prefix}${quote}${rewritten}${quote}`;
    }
  );
};

const fetchArtifactContent = async (
  runtime: PRRuntime,
  metadata: PRMetadata,
  context: PRContext,
  rawUrl: string,
  maxBytes: number,
  options: PRArtifactContentOptions
): Promise<PRArtifactContent> => {
  if (
    !isPRArtifactContentUrlAllowed(rawUrl, options.sourceUrl, metadata, context)
  ) {
    throw new PRArtifactDocumentError(
      "Artifact URL is not available in this review",
      403
    );
  }

  const providerHeaders = await providerAuthHeaders(runtime, metadata);
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort();
  }, FETCH_TIMEOUT_MS);
  const requestedUrl = new URL(rawUrl);
  requestedUrl.hash = "";
  // Kept so a 404 from the rewritten uploads API can be told apart from a 404 anywhere else.
  const uploadApiUrl =
    metadata.platform === "gitlab"
      ? gitlabUploadApiUrl(requestedUrl, metadata)
      : null;
  let currentUrl = providerContentUrl(requestedUrl, metadata);
  try {
    for await (const redirects of attempts(MAX_REDIRECTS + 1)) {
      const url = currentUrl;
      const response = await fetch(url, {
        redirect: "manual",
        signal: controller.signal,
        headers: {
          Accept: "*/*",
          "User-Agent": "Plannotator artifact review",
          ...(isValidRangeHeader(options.range)
            ? { Range: options.range }
            : {}),
          ...(shouldSendProviderAuth(currentUrl, metadata)
            ? providerHeaders
            : {}),
        },
      });
      if (REDIRECT_STATUSES.has(response.status)) {
        const followRedirect = async () => {
          const location = response.headers.get("location");
          await response.body?.cancel();
          if (location === null || redirects === MAX_REDIRECTS) {
            throw new PRArtifactDocumentError(
              "Artifact document redirected too many times",
              502
            );
          }
          const nextUrl = new URL(location, url);
          if (!mayFollowProviderRedirect(url, nextUrl)) {
            throw new PRArtifactDocumentError(
              "Artifact document redirected to a blocked address",
              403
            );
          }
          // A sign-in hop returns HTTP 200 with a login/SSO page. Following it would render
          // that page as the artifact, so fail loudly instead.
          if (SIGN_IN_PATH_RE.test(nextUrl.pathname)) {
            throw providerAuthRequiredError(metadata);
          }
          return nextUrl;
        };
        currentUrl = await followRedirect();

        continue;
      }
      if (!response.ok) {
        const handleFailure = async () => {
          await response.body?.cancel();
          // `GET /projects/:id/uploads/:secret/:filename` landed in GitLab 17.4. An older
          // self-hosted instance has no such route, while the original web route still reads
          // a public project anonymously, so retry that route once before giving up. The
          // retry is same-origin, so it carries credentials on the usual terms.
          if (
            response.status === 404 &&
            uploadApiUrl !== null &&
            url.href === uploadApiUrl.href
          ) {
            return requestedUrl;
          }
          if (isProviderAuthRefusal(response.status, metadata)) {
            throw providerAuthRequiredError(metadata);
          }
          throw new PRArtifactDocumentError(
            `Artifact host returned HTTP ${response.status}`,
            502
          );
        };
        currentUrl = await handleFailure();
        continue;
      }
      const readContent = async (): Promise<PRArtifactContent> => {
        const mime = response.headers
          .get("content-type")
          ?.split(";", 1)[0]
          ?.trim();
        const contentType = refineOpaqueContentType(
          mime === undefined || mime === "" ? "text/plain" : mime,
          url
        );

        const shouldRewriteCss =
          contentType === "text/css" && options.sourceUrl !== undefined;
        let content = await readBytesWithLimit(
          response,
          shouldRewriteCss ? Math.min(maxBytes, MAX_DOCUMENT_BYTES) : maxBytes
        );
        if (shouldRewriteCss && options.sourceUrl !== undefined) {
          const css = new TextDecoder().decode(content);
          content = new TextEncoder().encode(
            rewriteCssReferences(css, url, options.sourceUrl, metadata)
          );
        }
        const contentRange = response.headers.get("content-range");
        const acceptRanges = response.headers.get("accept-ranges");
        return {
          content,
          contentType,
          status: response.status,
          ...(contentRange === null ? {} : { contentRange }),
          ...(acceptRanges === null ? {} : { acceptRanges }),
        };
      };
      return await readContent();
    }
    throw new PRArtifactDocumentError(
      "Artifact document redirected too many times",
      502
    );
  } catch (error) {
    if (error instanceof PRArtifactDocumentError) {
      throw error;
    }
    if (error instanceof Error && error.name === "AbortError") {
      throw new PRArtifactDocumentError(
        "Artifact document request timed out",
        504
      );
    }
    throw new PRArtifactDocumentError("Failed to fetch artifact document", 502);
  } finally {
    clearTimeout(timeout);
  }
};

/** Fetch bounded media or a derived document resource with provider authentication. */
export const fetchPRArtifactContent = async (
  runtime: PRRuntime,
  metadata: PRMetadata,
  context: PRContext,
  rawUrl: string,
  options: PRArtifactContentOptions = {}
): Promise<PRArtifactContent> =>
  await fetchArtifactContent(
    runtime,
    metadata,
    context,
    rawUrl,
    MAX_MEDIA_BYTES,
    options
  );

/** Fetch one active PR/MR text document without exposing provider credentials to the browser. */
export const fetchPRArtifactDocument = async (
  runtime: PRRuntime,
  metadata: PRMetadata,
  context: PRContext,
  rawUrl: string
): Promise<PRArtifactDocument> => {
  const result = await fetchArtifactContent(
    runtime,
    metadata,
    context,
    rawUrl,
    MAX_DOCUMENT_BYTES,
    {}
  );
  return {
    content: new TextDecoder().decode(result.content),
    contentType: result.contentType,
  };
};
