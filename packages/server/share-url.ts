import { requireRecord, hasValue } from "@plannotator/core/project";
import { compress } from "@plannotator/shared/compress";
/**
 * Server-side share URL generation for remote sessions
 *
 * Generates a share.plannotator.ai URL from plan content so remote users
 * can open the review in their local browser without port forwarding.
 */
import { encrypt } from "@plannotator/shared/crypto";

import { nonEmpty } from "./path-utils";

const DEFAULT_SHARE_BASE = "https://share.plannotator.ai";
const DEFAULT_PASTE_API = "https://plannotator-paste.plannotator.workers.dev";

export interface RemoteShareOptions {
  rawHtml?: string;
  pasteApiUrl?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Generate a share URL from plan markdown content.
 *
 * Returns the full hash-based URL. For remote sessions, this lets the
 * user open the plan in their local browser without any backend needed.
 */
export const generateRemoteShareUrl = async (
  plan: string,
  shareBaseUrl?: string,
  options: RemoteShareOptions = {}
): Promise<string> => {
  const base = nonEmpty(shareBaseUrl) ?? DEFAULT_SHARE_BASE;
  if (hasValue(options.rawHtml)) {
    // Callers that start from a local file should pass self-contained HTML
    // so sibling assets keep working after the payload leaves the machine.
    return await generateRemotePasteShareUrl(
      { p: plan, a: [], h: options.rawHtml, r: "html" },
      base,
      options.pasteApiUrl,
      options.fetchImpl
    );
  }
  const hash = await compress({ p: plan, a: [] });
  return `${base}/#${hash}`;
};

const generateRemotePasteShareUrl = async (
  payload: unknown,
  shareBaseUrl: string,
  pasteApiUrl = DEFAULT_PASTE_API,
  fetchImpl: typeof fetch = fetch
): Promise<string> => {
  const compressed = await compress(payload);
  const { ciphertext, key } = await encrypt(compressed);

  const response = await fetchImpl(`${pasteApiUrl}/api/paste`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: ciphertext }),
    signal: AbortSignal.timeout(5000),
  });

  if (!response.ok) {
    throw new Error(
      await readPasteError(
        response,
        `Paste service returned ${response.status}`
      )
    );
  }

  const result = requireRecord(await response.json());
  if (typeof result.id !== "string" || !result.id) {
    throw new Error("Paste service response missing id");
  }

  const pasteParam =
    pasteApiUrl === DEFAULT_PASTE_API
      ? ""
      : `&paste=${base64UrlEncode(pasteApiUrl)}`;
  return `${shareBaseUrl}/p/${result.id}#key=${key}${pasteParam}`;
};

const base64UrlEncode = (value: string): string =>
  btoa(value).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

const readPasteError = async (
  response: Response,
  fallback: string
): Promise<string> => {
  try {
    const body = requireRecord(await response.json());
    return typeof body.error === "string" && body.error.trim()
      ? body.error
      : fallback;
  } catch {
    return fallback;
  }
};

/**
 * Format byte size as human-readable string
 */
export const formatSize = (bytes: number): string => {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const kb = bytes / 1024;
  return kb < 100 ? `${kb.toFixed(1)} KB` : `${Math.round(kb)} KB`;
};

/**
 * Generate a remote share URL and write it to stderr for the user.
 * Keeps the local server running, but warns when the fallback share link
 * cannot be created for remote sessions.
 */
export const writeRemoteShareLink = async (
  content: string,
  shareBaseUrl: string | undefined,
  verb: string,
  noun: string,
  options: RemoteShareOptions = {}
): Promise<void> => {
  try {
    const shareUrl = await generateRemoteShareUrl(
      content,
      shareBaseUrl,
      options
    );
    const size = formatSize(new TextEncoder().encode(shareUrl).length);
    process.stderr.write(
      `\n  Open this link on your local machine to ${verb}:\n` +
        `  ${shareUrl}\n\n` +
        `  (${size} — ${noun}, annotations added in browser)\n\n`
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const pasteHint = hasValue(options.rawHtml)
      ? " HTML sharing uses the paste service; check PLANNOTATOR_PASTE_URL or try a smaller/self-contained HTML file."
      : "";
    process.stderr.write(
      `\n  Warning: could not create remote share link for ${noun}.\n` +
        `  ${reason}.${pasteHint}\n\n`
    );
  }
};
