/**
 * Code-review Markdown preview: images a reviewed Markdown file shows.
 * `GET /api/review-markdown-image?doc=&side=old|new&src=&snapshot=`.
 *
 * The preview renders a Markdown file at one side of the diff, and an image
 * it names (`![shot](img/after.png)`) must be read at THAT side's revision,
 * never from the working tree by default, so a deleted file, a PR or a
 * committed diff shows the image as it was. Every decision lives here; the
 * Bun server and the Pi mirror supply only `readSide`, the same reader
 * `/api/review-image` uses. The rules, in order:
 *
 *  1. The session must have full file contents (`available`), the request
 *     must name `doc`, `side`, `src` and the current `snapshot`.
 *  2. `doc` must be a file in the current patch whose path at that side is a
 *     Markdown file (`.md`, `.mdx`, `.markdown`, or a config.json
 *     `markdownExtensions` entry), and that side must exist.
 *  3. `src` (as written; leading and trailing whitespace dropped, as a
 *     browser does) must be a plain relative or root-relative path (no scheme, no
 *     `//`, no backslash, no control characters, at most 2048 characters)
 *     naming an image by extension, checked before anything is read.
 *  4. It resolves against the doc's folder at that side (`/` = repository
 *     root, GitHub's README rule); one that climbs above the root is refused.
 *  5. The doc's text at that side must reference `src` as an image (a
 *     markdown image, a reference-style image definition, or an `<img src>`,
 *     never one inside a code block or code span), so the route reads only
 *     what the file shows.
 *  6. The image is read at that side and answered exactly like
 *     `/api/review-image` (caps, LFS pointer, sniffed type, headers, ETag).
 */

import {
  MAX_REVIEW_IMAGE_PREVIEW_BYTES,
  isReviewImagePath,
} from "./diff-paths";
import { hasValue } from "./project.ts";
import { findPatchFileEntry, validateFilePath } from "./review-core";
import type { DiffSide, FileBytesRead } from "./review-core";
import {
  ReviewImageAbortError,
  reviewImageBytesResponse,
  reviewImageErrorResponse,
} from "./review-image";
import type { ReviewImageResponse } from "./review-image";

export const REVIEW_MARKDOWN_IMAGE_ENDPOINT = "/api/review-markdown-image";

/** The longest `src` the route takes (the Inbox's message-image rule). */
export const REVIEW_MARKDOWN_IMAGE_SRC_MAX = 2048;

/** The most of the Markdown file read to check that it references `src`. */
export const REVIEW_MARKDOWN_DOC_MAX_BYTES = 2 * 1024 * 1024;

const BUILTIN_MARKDOWN_RE = /\.(?:md|mdx|markdown)$/iu;

/** True when `path` is a Markdown file the preview renders. */
export const isReviewMarkdownPath = (
  path: string,
  extraExtensions: readonly string[] = []
): boolean => {
  if (BUILTIN_MARKDOWN_RE.test(path)) {
    return true;
  }
  const lower = path.toLowerCase();
  return extraExtensions.some(
    (ext) => ext.length > 0 && lower.endsWith(ext.toLowerCase())
  );
};

// --- References -------------------------------------------------------------

/** `![alt](src)`, `![alt](<src>)`, `![alt](src "title")`. */
const MARKDOWN_IMAGE_RE =
  /!\[[^\]]*\]\(\s*(?<target><[^>\n]*>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/gu;
/** `![alt][ref]`, `![alt][]` and `![ref]`: the labels a reference image uses. */
const MARKDOWN_REF_IMAGE_RE = /!\[(?<alt>[^\]]*)\](?:\[(?<label>[^\]]*)\])?/gu;
/** `[ref]: src "title"` link reference definitions. */
const REFERENCE_DEFINITION_RE =
  /^ {0,3}\[(?<label>[^\]]+)\]:[ \t]*(?<target><[^>\n]*>|\S+)/gmu;
/** An `<img>` tag's src attribute, quoted or not. */
const HTML_IMG_SRC_RE =
  /<img\b[^>]*?\ssrc\s*=\s*(?:"(?<double>[^"]*)"|'(?<single>[^']*)'|(?<bare>[^\s"'=<>`]+))/giu;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
  nbsp: " ",
};

/** The attribute value as the browser reads it (getAttribute decodes character references). */
const decodeAttribute = (value: string): string =>
  value.replaceAll(
    /&(?<ref>#x[0-9a-f]+|#[0-9]+|[a-z]+);/giu,
    (whole, ref: string) => {
      if (ref.startsWith("#")) {
        const code =
          ref[1] === "x" || ref[1] === "X"
            ? Number.parseInt(ref.slice(2), 16)
            : Number(ref.slice(1));
        return Number.isFinite(code) && code > 0 && code <= 0x10_ff_ff
          ? String.fromCodePoint(code)
          : whole;
      }
      return NAMED_ENTITIES[ref.toLowerCase()] ?? whole;
    }
  );

const unwrapAngle = (target: string): string =>
  target.startsWith("<") && target.endsWith(">") ? target.slice(1, -1) : target;

const normalizeLabel = (label: string): string =>
  label.trim().replaceAll(/\s+/gu, " ").toLowerCase();

/**
 * An image source with the leading and trailing ASCII whitespace a browser's
 * URL parser strips (`<img src=" a.png">` loads `a.png`). The route applies it
 * to the requested `src` and to every reference alike, so the client can send
 * the source exactly as written.
 */
export const normalizeImageSource = (src: string): string =>
  src.replaceAll(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/gu, "");

/** A fence opener: up to three spaces, then three or more backticks or tildes. */
const FENCE_OPEN_RE = /^ {0,3}(?<fence>`{3,}|~{3,})(?<info>.*)$/u;
const FENCE_CLOSE_RE = /^ {0,3}(?<fence>`{3,}|~{3,})\s*$/u;
/** An inline code span that stays inside one paragraph (CommonMark's backtick-run rule). */
const INLINE_CODE_RE =
  /(?<!`)(?<ticks>`+)(?!`)(?:(?!\n[ \t]*\r?\n)[\s\S])*?[^`]\k<ticks>(?!`)/gu;

/**
 * The Markdown text with its code taken out: fenced code blocks (``` or ~~~,
 * to the matching close or the end of the text) become empty lines and inline
 * code spans are removed. An image written inside code renders as code, so it
 * is not an image the file shows.
 */
export const stripMarkdownCode = (text: string): string => {
  const lines = text.split("\n");
  let fence: { char: string; length: number } | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined) {
      continue;
    }
    if (fence) {
      const close = FENCE_CLOSE_RE.exec(line);
      const closeFence = close?.[1];
      if (
        closeFence !== undefined &&
        closeFence.startsWith(fence.char) &&
        closeFence.length >= fence.length
      ) {
        fence = null;
      }
      lines[i] = "";
      continue;
    }
    const open = FENCE_OPEN_RE.exec(line);
    const openFence = open?.[1];
    const openInfo = open?.[2];
    const openChar = openFence?.[0];
    // A backtick fence's info string cannot hold a backtick (that is inline code).
    if (
      openFence !== undefined &&
      openInfo !== undefined &&
      openChar !== undefined &&
      !(openFence.startsWith("`") && openInfo.includes("`"))
    ) {
      fence = { char: openChar, length: openFence.length };
      lines[i] = "";
    }
  }
  return lines.join("\n").replaceAll(INLINE_CODE_RE, "");
};

/**
 * Every image source the Markdown text names, as the preview's renderer
 * asks for it: a markdown image target as written (angle brackets removed),
 * a reference-style image's definition target, and each `<img src>` value
 * decoded, each through `normalizeImageSource`. Images inside code (fenced
 * blocks, inline spans) are not shown and are left out, as are remote,
 * `data:` and `blob:` sources.
 */
export const markdownImageRefs = (markdown: string): Set<string> => {
  const text = stripMarkdownCode(markdown);
  const refs = new Set<string>();
  const add = (raw: string | undefined) => {
    const src = raw === undefined ? "" : normalizeImageSource(raw);
    if (!src) {
      return;
    }
    if (/^(?:https?:|data:|blob:)/iu.test(src)) {
      return;
    }
    refs.add(src);
  };
  for (const match of text.matchAll(MARKDOWN_IMAGE_RE)) {
    const [, target] = match;
    if (target !== undefined) {
      add(unwrapAngle(target));
    }
  }
  const definitions = new Map<string, string>();
  for (const match of text.matchAll(REFERENCE_DEFINITION_RE)) {
    const [, rawLabel] = match;
    const { 2: rawTarget } = match;
    if (rawLabel === undefined || rawTarget === undefined) {
      continue;
    }
    const label = normalizeLabel(rawLabel);
    if (!definitions.has(label)) {
      definitions.set(label, unwrapAngle(rawTarget));
    }
  }
  if (definitions.size > 0) {
    for (const match of text.matchAll(MARKDOWN_REF_IMAGE_RE)) {
      // `![alt](...)` is an inline image, handled above.
      const after = text.slice((match.index ?? 0) + match[0].length);
      if (match[2] === undefined && after.startsWith("(")) {
        continue;
      }
      const rawLabel = hasValue(match[2]) ? match[2] : match[1];
      if (rawLabel !== undefined) {
        add(definitions.get(normalizeLabel(rawLabel)));
      }
    }
  }
  for (const match of text.matchAll(HTML_IMG_SRC_RE)) {
    add(decodeAttribute(match[1] ?? match[2] ?? match[3] ?? ""));
  }
  return refs;
};

// --- Path resolution --------------------------------------------------------

/** A URL scheme (`file:`, `javascript:`, `http:`); a Windows drive letter counts too. */
const hasScheme = (src: string): boolean => /^[a-z][a-z0-9+.-]*:/iu.test(src);

export type MarkdownImagePathResult =
  | { kind: "ok"; path: string }
  | { kind: "bad-request" }
  | { kind: "not-image" }
  | { kind: "outside-repo" };

/**
 * Resolve `src`, as written in the Markdown file at `docPath` (a
 * repository-relative path), to a repository-relative path. Pure.
 */
export const resolveMarkdownImagePath = (
  docPath: string,
  src: string
): MarkdownImagePathResult => {
  if (!src || src.length > REVIEW_MARKDOWN_IMAGE_SRC_MAX) {
    return { kind: "bad-request" };
  }
  if (/(?![\u0080-\u009F])[\p{Cc}]/u.test(src)) {
    return { kind: "bad-request" };
  }
  if (src.includes("\\")) {
    return { kind: "bad-request" };
  }
  if (src.startsWith("//") || hasScheme(src)) {
    return { kind: "bad-request" };
  }
  let raw = src.replace(/[?#].*$/su, "");
  if (raw === "") {
    return { kind: "bad-request" };
  }
  if (raw.includes("%")) {
    try {
      raw = decodeURIComponent(raw);
    } catch {
      // Not percent-encoded after all: keep it as written.
    }
  }
  if (/(?![\u0080-\u009F])[\p{Cc}\\]/u.test(raw)) {
    return { kind: "bad-request" };
  }
  if (!isReviewImagePath(raw)) {
    return { kind: "not-image" };
  }

  const fromRoot = raw.startsWith("/");
  const docFolder = docPath.includes("/")
    ? docPath.slice(0, docPath.lastIndexOf("/"))
    : "";
  const segments = fromRoot ? [] : docFolder.split("/").filter(Boolean);
  const resolveSegments = (): { kind: "outside-repo" } | null => {
    for (const segment of raw.split("/")) {
      if (segment === "" || segment === ".") {
        continue;
      }
      if (segment === "..") {
        if (segments.length === 0) {
          return { kind: "outside-repo" };
        }
        segments.pop();
        continue;
      }
      segments.push(segment);
    }
    return null;
  };
  const failure = resolveSegments();
  if (failure) {
    return failure;
  }

  if (segments.length === 0) {
    return { kind: "bad-request" };
  }
  const path = segments.join("/");
  try {
    validateFilePath(path);
  } catch {
    return { kind: "bad-request" };
  }
  return { kind: "ok", path };
};

// --- The request ------------------------------------------------------------

export interface ReviewMarkdownImageRequest {
  /** Query parameters (`doc`, `side`, `src`, `snapshot`). */
  params: URLSearchParams;
  /** `If-None-Match` request header, for the 304 path. */
  ifNoneMatch?: string | null;
  /** False when the session has no full file contents (static patch, P4). */
  available: boolean;
  /** The session's current patch: `doc` must be one of its files. */
  patch: string;
  /** config.json `markdownExtensions`, normalized (`.livemd`). */
  markdownExtensions?: readonly string[];
  /** Whether `snapshot` names the snapshot the server is serving right now. */
  isCurrentSnapshot: (snapshot: string) => boolean;
  /** Aborts when the client goes away. */
  signal?: AbortSignal;
  /**
   * Read one repository path at one side in the server's current mode (the
   * `/api/review-image` reader). For the old side `oldPath` names the path.
   */
  readSide: (
    side: DiffSide,
    filePath: string,
    oldPath: string | undefined,
    maxBytes: number,
    signal?: AbortSignal
  ) => Promise<FileBytesRead>;
}

const readOrError = async (
  request: ReviewMarkdownImageRequest,
  side: DiffSide,
  filePath: string,
  oldPath: string | undefined,
  maxBytes: number
): Promise<FileBytesRead | ReviewImageResponse> => {
  try {
    return await request.readSide(
      side,
      filePath,
      oldPath,
      maxBytes,
      request.signal
    );
  } catch (error) {
    if (
      error instanceof ReviewImageAbortError ||
      request.signal?.aborted === true
    ) {
      return reviewImageErrorResponse(499, {
        reason: "aborted",
        error: "The request was aborted",
      });
    }
    return reviewImageErrorResponse(502, {
      reason: "fetch-failed",
      error: error instanceof Error ? error.message : "Failed to read the file",
    });
  }
};

const isResponse = (
  value: FileBytesRead | ReviewImageResponse
): value is ReviewImageResponse => "status" in value;

/** Resolve one `GET /api/review-markdown-image` request to a transport-neutral response. */
export const handleReviewMarkdownImageRequest = async (
  request: ReviewMarkdownImageRequest
): Promise<ReviewImageResponse> => {
  if (!request.available) {
    return reviewImageErrorResponse(400, {
      reason: "unavailable",
      error: "Markdown preview images are unavailable for this review",
    });
  }
  const doc = request.params.get("doc");
  const side = request.params.get("side");
  const rawSrc = request.params.get("src");
  const src = rawSrc === null ? null : normalizeImageSource(rawSrc);
  const snapshot = request.params.get("snapshot");
  if (
    !hasValue(doc) ||
    (side !== "old" && side !== "new") ||
    !hasValue(src) ||
    !hasValue(snapshot)
  ) {
    return reviewImageErrorResponse(400, {
      reason: "bad-request",
      error: "Expected doc, side=old|new, src and snapshot",
    });
  }
  if (!request.isCurrentSnapshot(snapshot)) {
    return reviewImageErrorResponse(409, {
      reason: "stale",
      error: "Diff snapshot is stale; refresh the review",
    });
  }

  const entry = findPatchFileEntry(request.patch, doc);
  const extras = request.markdownExtensions ?? [];
  if (!entry) {
    return reviewImageErrorResponse(404, {
      reason: "not-in-diff",
      error: "No Markdown file by that path in this diff",
    });
  }
  const docSidePath = side === "old" ? entry.oldPath : entry.newPath;
  const anyMarkdown = [entry.oldPath, entry.newPath].some(
    (p) => hasValue(p) && isReviewMarkdownPath(p, extras)
  );
  if (!anyMarkdown) {
    return reviewImageErrorResponse(404, {
      reason: "not-in-diff",
      error: "That file is not a Markdown file",
    });
  }
  if (!hasValue(docSidePath)) {
    return reviewImageErrorResponse(404, {
      reason: "absent",
      error: `This file has no ${side === "old" ? "before" : "after"} version`,
    });
  }
  if (!isReviewMarkdownPath(docSidePath, extras)) {
    return reviewImageErrorResponse(404, {
      reason: "not-in-diff",
      error: "That file is not a Markdown file at this version",
    });
  }
  try {
    validateFilePath(docSidePath);
    if (hasValue(entry.newPath)) {
      validateFilePath(entry.newPath);
    }
  } catch {
    return reviewImageErrorResponse(404, {
      reason: "not-in-diff",
      error: "Invalid file path",
    });
  }

  const resolved = resolveMarkdownImagePath(docSidePath, src);
  if (resolved.kind !== "ok") {
    const pathError = (): ReviewImageResponse => {
      if (resolved.kind === "bad-request") {
        return reviewImageErrorResponse(400, {
          reason: "bad-request",
          error: "Not a usable image path",
        });
      } else if (resolved.kind === "not-image") {
        return reviewImageErrorResponse(415, {
          reason: "not-image",
          error:
            "Only png, jpg, gif, webp, svg, avif, bmp, ico and apng images are shown",
        });
      }

      return reviewImageErrorResponse(403, {
        reason: "outside-repo",
        error: "That image is outside the repository",
      });
    };
    return pathError();
  }
  const readReferencedImage = async (): Promise<ReviewImageResponse> => {
    // The doc must reference the image: the route reads only what the file shows.
    const docRead = await readOrError(
      request,
      side,
      entry.newPath ?? docSidePath,
      entry.oldPath,
      REVIEW_MARKDOWN_DOC_MAX_BYTES
    );
    if (isResponse(docRead)) {
      return docRead;
    }
    if (docRead.kind !== "ok") {
      const readError = (): ReviewImageResponse => {
        if (docRead.kind === "unavailable") {
          return reviewImageErrorResponse(400, {
            reason: "unavailable",
            error: "Markdown preview images are unavailable for this review",
          });
        } else if (docRead.kind === "missing") {
          return reviewImageErrorResponse(404, {
            reason: "missing",
            error: "The Markdown file could not be found at this version",
          });
        }

        return reviewImageErrorResponse(413, {
          reason: "too-large",
          error: "The Markdown file is too large",
          bytes: docRead.size,
        });
      };
      return readError();
    }

    const docText = new TextDecoder("utf-8", { fatal: false }).decode(
      docRead.bytes
    );
    if (!markdownImageRefs(docText).has(src)) {
      return reviewImageErrorResponse(403, {
        reason: "not-referenced",
        error: "The Markdown file does not show that image",
      });
    }

    const imageRead = await readOrError(
      request,
      side,
      resolved.path,
      resolved.path,
      MAX_REVIEW_IMAGE_PREVIEW_BYTES
    );
    if (isResponse(imageRead)) {
      return imageRead;
    }
    return reviewImageBytesResponse(imageRead, request.ifNoneMatch);
  };
  return await readReferencedImage();
};
