import { isDiagramRenderKind } from "@plannotator/core/annotatable";
/**
 * Portable sharing utilities for Plannotator
 *
 * Enables sharing plan + annotations via URL hash using:
 * - Native CompressionStream/DecompressionStream (deflate-raw)
 * - Base64url encoding for URL safety
 *
 * Inspired by textarea.my's approach.
 */
import { compress, decompress } from "@plannotator/core/compress";
import { encrypt, decrypt } from "@plannotator/core/crypto";
import { requireRecord } from "@plannotator/core/project";

import { AnnotationType } from "../types";
import type { Annotation, DocumentRenderAs, ImageAttachment } from "../types";
import { readSharePayload } from "../utils/share-payload";
import { stringField, nonEmpty, hasText } from "./values";

// Image in shareable format: plain string (old) or [path, name] tuple (new)
type ShareableImage = string | [string, string];

// Minimal shareable annotation format: [type, originalText, text?, author?, images?, quickLabel?]
export type ShareableAnnotation =
  // Deletion: type, original, author, images
  | ["D", string, string | null, (ShareableImage[] | undefined)?]
  | [
      "C",
      string,
      string,
      string | null,
      (ShareableImage[] | undefined)?,
      (1 | undefined)?,
      // Comment: type, original, comment, author, images, isQuickLabel
    ]
  // Global Comment: type, comment, author, images
  | ["G", string, string | null, (ShareableImage[] | undefined)?];

export interface SharePayload {
  // plan markdown
  p: string;
  a: ShareableAnnotation[];
  // global attachments (path strings or [path, name] tuples)
  g?: ShareableImage[];
  // diffContext per annotation, parallel to `a`
  d?: (string | null)[];
  // source per annotation (external tool identifier), parallel to `a`
  s?: (string | undefined)[];
  // raw HTML content (direct HTML rendering mode)
  h?: string;
  // render mode flag (omitted = markdown)
  r?: "html";
}

/**
 * The markdown a document ships as in a share payload's `p`.
 *
 * A whole-file diagram source (.mmd/.dot) has no fence of its own — the
 * annotate session renders it as one diagram because the SERVER said so in
 * `renderAs`, and a share link carries no server. So it travels as the fenced
 * form, which the portal's ordinary markdown parse turns back into the same
 * diagram block. This is deliberately smaller than adding a render-mode flag
 * (`r: 'html'`'s sibling): the portal needs no change at all.
 *
 * Diagram comments themselves still degrade to text comments in a share link,
 * exactly as they do today — `diagramAnchor` is dropped like `htmlAnchor`
 * (see sharing.multiTarget.test.ts).
 */
export const shareableDocumentMarkdown = (
  markdown: string,
  renderAs: DocumentRenderAs | undefined
): string => {
  if (!isDiagramRenderKind(renderAs) || markdown === "") {
    return markdown;
  }
  const language = renderAs === "graphviz" ? "dot" : "mermaid";
  // A diagram source can itself contain a ``` run only in a comment/label;
  // a four-backtick fence keeps such a body intact.
  const fence = markdown.includes("```") ? "````" : "```";
  return `${fence}${language}\n${markdown.replace(/\n+$/u, "")}\n${fence}`;
};

/**
 * Convert ShareableImage[] to ImageAttachment[] (handles old plain-string format)
 */
export const parseShareableImages = (
  raw: ShareableImage[] | undefined
): ImageAttachment[] | undefined => {
  if (!raw || raw.length === 0) {
    return undefined;
  }
  return raw.map((img) => {
    if (typeof img === "string") {
      // Old format: plain path string — derive name from filename
      const name =
        nonEmpty(
          img
            .split("/")
            .pop()
            ?.replace(/\.[^.]+$/u, "")
        ) ?? "image";
      return { path: img, name };
    }
    return { path: img[0], name: img[1] };
  });
};

/**
 * Convert ImageAttachment[] to ShareableImage[] for compact serialization
 */
export const toShareableImages = (
  images: ImageAttachment[] | undefined
): ShareableImage[] | undefined => {
  if (!images || images.length === 0) {
    return undefined;
  }
  return images.map((img) => [img.path, img.name]);
};

// Re-export compress/decompress from shared package (single source of truth)
export { compress, decompress } from "@plannotator/core/compress";

/**
 * Convert full Annotation objects to minimal shareable format
 */
export const toShareable = (annotations: Annotation[]): ShareableAnnotation[] =>
  annotations.map((ann) => {
    const author = nonEmpty(ann.author) ?? null;
    const images = toShareableImages(ann.images);

    // Handle GLOBAL_COMMENT specially - it starts with 'G' (from GLOBAL_COMMENT)
    if (ann.type === AnnotationType.GLOBAL_COMMENT) {
      return ["G", ann.text ?? "", author, images];
    }

    if (ann.type === AnnotationType.DELETION) {
      return ["D", ann.originalText, author, images];
    }

    // COMMENT
    if (ann.isQuickLabel === true) {
      return [
        "C",
        ann.originalText,
        ann.text ?? "",
        author,
        images ?? undefined,
        1,
      ];
    }
    return ["C", ann.originalText, ann.text ?? "", author, images];
  });

/**
 * Convert shareable format back to full Annotation objects
 * Note: blockId, offsets, and meta will need to be populated separately
 * by finding the text in the rendered document.
 */
export const fromShareable = (
  data: ShareableAnnotation[],
  diffContexts?: (string | null)[] | null,
  sources?: (string | undefined)[] | null
): Annotation[] => {
  const typeMap: Record<string, AnnotationType> = {
    D: AnnotationType.DELETION,
    C: AnnotationType.COMMENT,
    G: AnnotationType.GLOBAL_COMMENT,
  };

  return data.map((item, index) => {
    const [type] = item;

    // Handle global comments specially: ['G', text, author, images?]
    if (type === "G") {
      const [, text] = item;
      const { 2: author } = item;
      const { 3: rawImages } = item;
      const parsedImages = parseShareableImages(rawImages);

      return {
        id: `shared-${index}-${Date.now()}`,
        blockId: "",
        startOffset: 0,
        endOffset: 0,
        type: AnnotationType.GLOBAL_COMMENT,
        ...(text ? { text } : {}),
        originalText: "",
        createdA: Date.now() + index,
        ...(hasText(author) ? { author } : {}),
        ...(parsedImages === undefined ? {} : { images: parsedImages }),
        ...(hasText(sources?.[index]) ? { source: sources[index] } : {}),
      };
    }

    const [, originalText] = item;
    // For deletion: [type, original, author, images?]
    // For others: [type, original, text, author, images?]
    const text = type === "D" ? undefined : item[2];
    const author = type === "D" ? item[2] : item[3];
    const rawImages = type === "D" ? item[3] : item[4];
    const parsedImages = parseShareableImages(rawImages);
    const readSharedFlags = (): {
      isQuickLabel: true | undefined;
      diffContext: Annotation["diffContext"];
    } => {
      // Comment annotations may have isQuickLabel flag at index 5
      const isQuickLabel =
        type === "C" && item.length > 5 && item[5] === 1 ? true : undefined;

      const diffContextRaw = diffContexts?.[index];
      const diffContext =
        diffContextRaw === "added" ||
        diffContextRaw === "removed" ||
        diffContextRaw === "modified"
          ? diffContextRaw
          : undefined;
      return { isQuickLabel, diffContext };
    };
    const { isQuickLabel, diffContext } = readSharedFlags();
    return {
      id: `shared-${index}-${Date.now()}`,
      // Will be populated during highlight restoration
      blockId: "",
      startOffset: 0,
      endOffset: 0,
      type: typeMap[type] ?? AnnotationType.COMMENT,
      ...(hasText(text) ? { text } : {}),
      originalText,
      // Preserve order
      createdA: Date.now() + index,
      ...(hasText(author) ? { author } : {}),
      ...(parsedImages === undefined ? {} : { images: parsedImages }),
      ...(isQuickLabel ? { isQuickLabel } : {}),
      ...(diffContext === undefined ? {} : { diffContext }),
      ...(hasText(sources?.[index]) ? { source: sources[index] } : {}),
      // startMeta/endMeta will be set by web-highlighter
    };
  });
};

const buildDiffContextArray = (
  annotations: Annotation[]
): (string | null)[] | null => {
  const arr = annotations.map((a) => nonEmpty(a.diffContext) ?? null);
  return arr.some((v) => v !== null) ? arr : null;
};

const buildSourceArray = (
  annotations: Annotation[]
): (string | undefined)[] | null => {
  const arr = annotations.map((a) => nonEmpty(a.source) ?? undefined);
  return arr.some((v) => v !== undefined) ? arr : null;
};

/**
 * Generate a full shareable URL from plan and annotations
 */
export const generateShareUrl = async (
  markdown: string,
  annotations: Annotation[],
  globalAttachments?: ImageAttachment[],
  baseUrl: string = DEFAULT_SHARE_BASE,
  rawHtml?: string
): Promise<string | null> => {
  // HTML content is too large for URL hashes — force paste service path
  if (hasText(rawHtml)) {
    return null;
  }
  const diffContexts = buildDiffContextArray(annotations);
  const sources = buildSourceArray(annotations);
  const shareImages =
    (globalAttachments?.length ?? 0) === 0
      ? undefined
      : toShareableImages(globalAttachments);
  const payload: SharePayload = {
    p: markdown,
    a: toShareable(annotations),
    ...(shareImages === undefined ? {} : { g: shareImages }),
    ...(diffContexts ? { d: diffContexts } : {}),
    ...(sources ? { s: sources } : {}),
  };

  const hash = await compress(payload);
  return `${baseUrl}/#${hash}`;
};

/**
 * Parse a share URL hash and return the payload
 * Returns null if no valid hash or parsing fails
 */
export const parseShareHash = async (): Promise<SharePayload | null> => {
  // Remove leading #
  const raw = window.location.hash.slice(1);
  // Strip callback params (?cb=...&ct=...)
  const [hash] = raw.split("?");

  if (!hasText(hash)) {
    return null;
  }

  try {
    return readSharePayload(await decompress(hash));
  } catch (error) {
    console.warn("Failed to parse share hash:", error);
    return null;
  }
};

/**
 * Get the size of a URL in a human-readable format
 */
export const formatUrlSize = (url: string): string => {
  const bytes = new Blob([url]).size;
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  return `${(bytes / 1024).toFixed(1)} KB`;
};

// ---------------------------------------------------------------------------
// Short URL support (paste-service backed)
// ---------------------------------------------------------------------------

const DEFAULT_PASTE_API = "https://plannotator-paste.plannotator.workers.dev";
const DEFAULT_SHARE_BASE = "https://share.plannotator.ai";

export class ShortShareUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ShortShareUrlError";
  }
}

/**
 * Create a short share URL by posting compressed plan data to the paste service.
 *
 * Returns `{ shortUrl, id }` on success, or `null` when the paste service is
 * unavailable (e.g. self-hosted environments without a paste backend). Callers
 * should fall back to the hash-based URL in that case.
 *
 * The request has a 5-second timeout so UI responsiveness is not affected.
 */
export const createShortShareUrl = async (
  markdown: string,
  annotations: Annotation[],
  globalAttachments?: ImageAttachment[],
  options?: {
    /** Override the paste API base URL (default: https://plannotator-paste.plannotator.workers.dev) */
    pasteApiUrl?: string;
    /** Override the share site base URL used in the returned short link */
    shareBaseUrl?: string;
  },
  rawHtml?: string
): Promise<{ shortUrl: string; id: string } | null> => {
  const pasteApi = options?.pasteApiUrl ?? DEFAULT_PASTE_API;
  const shareBase = options?.shareBaseUrl ?? DEFAULT_SHARE_BASE;

  try {
    const diffContexts = buildDiffContextArray(annotations);
    const sources = buildSourceArray(annotations);
    const shareImages =
      (globalAttachments?.length ?? 0) === 0
        ? undefined
        : toShareableImages(globalAttachments);
    const payload: SharePayload = {
      p: markdown,
      a: toShareable(annotations),
      ...(shareImages === undefined ? {} : { g: shareImages }),
      ...(diffContexts ? { d: diffContexts } : {}),
      ...(sources ? { s: sources } : {}),
      ...(hasText(rawHtml) ? { h: rawHtml, r: "html" as const } : {}),
    };

    const compressed = await compress(payload);

    // Encrypt before uploading — server only sees ciphertext
    const { ciphertext, key } = await encrypt(compressed);

    const response = await fetch(`${pasteApi}/api/paste`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: ciphertext }),
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      if (response.status === 413) {
        throw new ShortShareUrlError(
          await readPasteError(response, "Share payload is too large")
        );
      }
      console.warn(`[sharing] Paste service returned ${response.status}`);
      return null;
    }

    const result = {
      id: stringField(requireRecord(await response.json()), "id"),
    };
    // Embed paste origin in fragment when non-default so the share portal can
    // fetch from the right service without a server.
    const pasteParam =
      pasteApi === DEFAULT_PASTE_API
        ? ""
        : `&paste=${btoa(pasteApi).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")}`;
    const shortUrl = `${shareBase}/p/${result.id}#key=${key}${pasteParam}`;

    return { shortUrl, id: result.id };
  } catch (error) {
    if (error instanceof ShortShareUrlError) {
      throw error;
    }
    // Service unavailable — expected for self-hosted setups without a paste backend.
    // The caller is responsible for falling back to hash-based sharing silently.
    return null;
  }
};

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
 * Load plan data from a paste service using the paste ID embedded in a short URL.
 *
 * Fetches the compressed payload from `<pasteApiUrl>/api/paste/<pasteId>` and
 * decompresses it into a `SharePayload`. Returns `null` on any failure.
 */
export const loadFromPasteId = async (
  pasteId: string,
  pasteApiUrl: string = DEFAULT_PASTE_API,
  encryptionKey?: string
): Promise<SharePayload | null> => {
  try {
    const response = await fetch(`${pasteApiUrl}/api/paste/${pasteId}`, {
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      console.warn(
        `[sharing] Paste fetch returned ${response.status} for id ${pasteId}`
      );
      return null;
    }

    const result = {
      data: stringField(requireRecord(await response.json()), "data"),
    };

    if (hasText(encryptionKey)) {
      // Encrypted path: decrypt ciphertext, then decompress
      const compressed = await decrypt(result.data, encryptionKey);
      return readSharePayload(await decompress(compressed));
    }

    // Legacy unencrypted path: decompress directly
    return readSharePayload(await decompress(result.data));
  } catch (error) {
    console.warn("[sharing] Failed to load from paste ID:", error);
    return null;
  }
};
