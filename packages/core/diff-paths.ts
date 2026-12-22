import { hasValue } from "./project.ts";

export interface DiffPathPair {
  oldPath?: string;
  newPath?: string;
}

/** Single-char C escapes git emits (see git's quote.c) mapped to their byte. */
const C_ESCAPES: Record<string, number> = {
  '"': 0x22,
  "\\": 0x5c,
  a: 0x07,
  b: 0x08,
  f: 0x0c,
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  v: 0x0b,
};

/**
 * Undo git's C-style path quoting (core.quotePath): `"caf\303\251.txt"` →
 * `café.txt`. Octal escapes are RAW BYTES of the UTF-8 encoded path —
 * consecutive octal escapes are collected into a byte buffer and decoded as
 * one UTF-8 sequence. JSON.parse cannot do this: octal escapes are invalid
 * JSON, so non-ASCII names silently kept their literal `\303\251` form and
 * broke every downstream file access.
 *
 * Literal (non-escaped) characters are appended as-is, NOT pushed through the
 * byte decoder — our own quoteGitPath (JSON.stringify, used when synthesizing
 * workspace patch headers) leaves unicode unescaped inside quotes, and those
 * headers round-trip through this function too. Unquoted values pass through
 * untouched.
 */
export const unquoteGitPath = (value: string): string => {
  if (!value.startsWith('"') || !value.endsWith('"')) {
    return value;
  }
  const inner = value.slice(1, -1);
  const decoder = new TextDecoder();
  let out = "";
  let pendingBytes: number[] = [];
  const flush = (): void => {
    if (pendingBytes.length > 0) {
      out += decoder.decode(new Uint8Array(pendingBytes));
      pendingBytes = [];
    }
  };
  for (let i = 0; i < inner.length; i += 1) {
    if (inner[i] !== "\\") {
      // Appending code units in order preserves any literal unicode,
      // including surrogate pairs.
      flush();
      out += inner[i];
      continue;
    }
    const next = inner[i + 1];
    if (next !== undefined && next >= "0" && next <= "7") {
      // Octal escape: up to 3 digits, one raw byte of the UTF-8 path.
      let oct = "";
      let j = i + 1;
      while (j < inner.length && oct.length < 3) {
        const ch = inner[j];
        if (ch === undefined || ch < "0" || ch > "7") {
          break;
        }
        oct += ch;
        j += 1;
      }
      pendingBytes.push(Number.parseInt(oct, 8) % 256);
      i = j - 1;
    } else if (next !== undefined && next in C_ESCAPES) {
      const escaped = C_ESCAPES[next];
      if (escaped !== undefined) {
        flush();
        out += String.fromCodePoint(escaped);
        i += 1;
      }
    } else if (
      next === "u" &&
      /^[0-9a-fA-F]{4}$/u.test(inner.slice(i + 2, i + 6))
    ) {
      // \uXXXX: never emitted by git, but our own quoteGitPath is
      // JSON.stringify, which uses it for control chars lacking a short
      // JSON escape (e.g. a vertical tab, \u000b) — synthesized workspace headers round-trip
      // through here, so this must decode or the path keeps a literal
      // backslash and file access breaks.
      flush();
      out += String.fromCodePoint(
        Number.parseInt(inner.slice(i + 2, i + 6), 16)
      );
      i += 5;
    } else {
      // Unknown escape — keep the backslash literally.
      flush();
      out += "\\";
    }
  }
  flush();
  return out;
};

export const quoteGitPath = (value: string): string => {
  if (!/[\s"\\]/u.test(value)) {
    return value;
  }
  return JSON.stringify(value);
};

const stripUnquotedPathMetadata = (token: string): string => {
  if (token.startsWith('"')) {
    return token;
  }
  const tabIndex = token.indexOf("\t");
  return tabIndex === -1 ? token : token.slice(0, tabIndex);
};

export const parsePatchPathToken = (
  token: string,
  side: "a" | "b"
): string | null => {
  const pathToken = stripUnquotedPathMetadata(token);
  if (pathToken === "/dev/null") {
    return "/dev/null";
  }
  const unquoted = unquoteGitPath(pathToken);
  const prefix = `${side}/`;
  return unquoted.startsWith(prefix) ? unquoted.slice(prefix.length) : null;
};

const scanHeaderToken = (
  input: string
): { token: string; rest: string } | null => {
  const trimmed = input.trimStart();
  if (!trimmed) {
    return null;
  }

  if (trimmed.startsWith('"')) {
    let escaped = false;
    for (let i = 1; i < trimmed.length; i += 1) {
      const char = trimmed[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === "\\") {
        escaped = true;
        continue;
      }
      if (char === '"') {
        return { token: trimmed.slice(0, i + 1), rest: trimmed.slice(i + 1) };
      }
    }
    return null;
  }

  const space = trimmed.indexOf(" ");
  if (space === -1) {
    return { token: trimmed, rest: "" };
  }
  return { token: trimmed.slice(0, space), rest: trimmed.slice(space + 1) };
};

export const parseDiffGitHeader = (header: string): DiffPathPair => {
  const prefix = "diff --git ";
  if (!header.startsWith(prefix)) {
    return {};
  }

  const rest = header.slice(prefix.length);
  if (rest.trimStart().startsWith('"')) {
    const first = scanHeaderToken(rest);
    const second = first ? scanHeaderToken(first.rest) : null;
    if (first && second) {
      const oldPath = parsePatchPathToken(first.token, "a");
      const newPath = parsePatchPathToken(second.token, "b");
      return {
        ...(hasValue(oldPath) && oldPath !== "/dev/null" ? { oldPath } : {}),
        ...(hasValue(newPath) && newPath !== "/dev/null" ? { newPath } : {}),
      };
    }
  }

  const match = /^diff --git a\/(?<oldPath>.+) b\/(?<newPath>.+)$/u.exec(
    header
  );
  if (!match) {
    return {};
  }
  return {
    ...(match[1] === undefined ? {} : { oldPath: match[1] }),
    ...(match[2] === undefined ? {} : { newPath: match[2] }),
  };
};

export const formatPatchPathToken = (
  side: "a" | "b",
  filePath: string
): string => {
  if (filePath === "/dev/null") {
    return filePath;
  }
  return quoteGitPath(`${side}/${filePath}`);
};

export const parseDiffMetadataPathToken = (token: string): string => {
  if (token === "/dev/null") {
    return token;
  }
  return unquoteGitPath(token);
};

export const formatDiffMetadataPathToken = (filePath: string): string => {
  if (filePath === "/dev/null") {
    return filePath;
  }
  return quoteGitPath(filePath);
};

export const parseDiffFilePathLines = (lines: string[]): DiffPathPair => {
  let oldPath: string | undefined;
  let newPath: string | undefined;

  for (const line of lines) {
    if (line.startsWith("@@ ") || line === "GIT binary patch") {
      break;
    }
    if (line.startsWith("--- ")) {
      const parsed = parsePatchPathToken(line.slice(4), "a");
      if (hasValue(parsed) && parsed !== "/dev/null") {
        oldPath = parsed;
      }
    } else if (line.startsWith("+++ ")) {
      const parsed = parsePatchPathToken(line.slice(4), "b");
      if (hasValue(parsed) && parsed !== "/dev/null") {
        newPath = parsed;
      }
    }
  }

  return {
    ...(oldPath === undefined ? {} : { oldPath }),
    ...(newPath === undefined ? {} : { newPath }),
  };
};

/**
 * Extended-header line the review core injects into the display-only stub it
 * emits for a file whose bytes exceed the review size cap. Without it the stub
 * is indistinguishable from a genuine binary file, and the UI could only show
 * a header-only card with no counts and no explanation — which reads as broken.
 *
 * Lives here (rather than in review-core) so the browser bundle can detect the
 * shape without pulling the whole node-facing review core in. Both server
 * runtimes get it from review-core, which is vendored to Pi alongside this file.
 *
 * The `#` prefix is what makes detection unambiguous: diff CONTENT lines are
 * always prefixed with `+`, `-`, or a space, so a bare match on this exact line
 * can only come from the extended header we wrote. Git ignores unknown
 * extended-header lines, and @pierre/diffs parses the stub identically with or
 * without it.
 */
export const OVERSIZED_REVIEW_STUB_MARKER = "#plannotator-oversized-file";

/**
 * Human-readable form of the cap for UI copy. The authoritative byte value is
 * `MAX_REVIEW_FILE_CONTENT_BYTES` in review-core, which is node-facing; a
 * review-core test asserts the two never drift.
 */
export const OVERSIZED_REVIEW_STUB_LIMIT_LABEL = "5 MB";

/** True when `patch` is one of our oversized-file stubs (see the marker above). */
export const isOversizedReviewStubPatch = (patch: string): boolean =>
  patch.split("\n").some((line) => line === OVERSIZED_REVIEW_STUB_MARKER);

/**
 * True when a single file's patch chunk carries a binary marker and no hunks,
 * so a diff renderer has literally nothing to draw for it.
 *
 * The GENERAL case, of which `isOversizedReviewStubPatch` above is the one
 * specific case we can name: git emits this shape for real binary files, and
 * the review core emits it for files it declined to read. Either way the card
 * renders as a bare header with no counts and no body, which reads as a broken
 * or empty diff rather than as content that was deliberately not shown.
 *
 * Callers that can say something more specific should ask the marker predicate
 * FIRST and fall back to this one, so a marker-carrying stub is explained once,
 * by the message that knows why.
 *
 * Scanning stops at the first hunk header: content lines always carry a `+`,
 * `-`, or space prefix, so a `Binary files ` line at column zero before any
 * `@@ ` can only be the extended header git (or the stub builder) wrote.
 */
export const isContentlessBinaryPatch = (patch: string): boolean => {
  let hasBinaryMarker = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@ ")) {
      return false;
    }
    if (line.startsWith("Binary files ") || line === "GIT binary patch") {
      hasBinaryMarker = true;
    }
  }
  return hasBinaryMarker;
};

/**
 * File extensions the code-review image preview (#1598) renders as Before /
 * After images: the formats every evergreen browser decodes. tiff and heic are
 * Safari-only, so they keep the plain binary notice.
 */
export const REVIEW_IMAGE_PREVIEW_EXTENSIONS: readonly string[] = [
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "avif",
  "bmp",
  "ico",
  "apng",
];

/** Per-side byte cap for an image preview. Separate from the 5 MB text cap. */
export const MAX_REVIEW_IMAGE_PREVIEW_BYTES = 10 * 1024 * 1024;
/** Human-readable form of the byte cap for UI copy. */
export const MAX_REVIEW_IMAGE_PREVIEW_LABEL = "10 MB";
/** Per-side decoded-size cap (width × height), so a small file cannot bomb the decoder. */
export const MAX_REVIEW_IMAGE_PREVIEW_PIXELS = 50_000_000;

/** Whether a path names a previewable image by its extension (case-insensitive). */
export const isReviewImagePath = (path: string | undefined | null): boolean => {
  if (!hasValue(path)) {
    return false;
  }
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot === -1) {
    return false;
  }
  return REVIEW_IMAGE_PREVIEW_EXTENSIONS.includes(
    name.slice(dot + 1).toLowerCase()
  );
};

/**
 * True when a single file's patch chunk has no hunks to draw and either side's
 * path is a previewable image. "No hunks" rather than "has a binary marker":
 * the GitHub files-API and GitLab JSON fallbacks emit header-only chunks for
 * binaries with no marker at all, and those deserve a preview too.
 */
export const isImagePreviewCandidate = (
  patch: string,
  path: string,
  oldPath?: string
): boolean => {
  if (!isReviewImagePath(path) && !isReviewImagePath(oldPath)) {
    return false;
  }
  return !patch.split("\n").some((line) => line.startsWith("@@ "));
};

export const parseDiffMetadataPathLines = (lines: string[]): DiffPathPair => {
  let oldPath: string | undefined;
  let newPath: string | undefined;

  for (const line of lines) {
    if (line.startsWith("rename from ") || line.startsWith("copy from ")) {
      const parsed = parseDiffMetadataPathToken(
        line.slice(line.indexOf(" from ") + " from ".length)
      );
      if (parsed !== "/dev/null") {
        oldPath = parsed;
      }
    } else if (line.startsWith("rename to ") || line.startsWith("copy to ")) {
      const parsed = parseDiffMetadataPathToken(
        line.slice(line.indexOf(" to ") + " to ".length)
      );
      if (parsed !== "/dev/null") {
        newPath = parsed;
      }
    }
  }

  return {
    ...(oldPath === undefined ? {} : { oldPath }),
    ...(newPath === undefined ? {} : { newPath }),
  };
};
