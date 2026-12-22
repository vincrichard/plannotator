import { randomBytes } from "node:crypto";
/**
 * Careful reads and writes of files that belong to the person's agents
 * (`~/.cursor/mcp.json`, `~/.codex/AGENTS.md`, …), for the Inbox's agent
 * connections (inbox-agents.ts) and notes (inbox-agent-notes.ts).
 *
 * The rules (the approved design, "Safety"):
 *  - A symlink (a dotfiles repo) is read and written at its target.
 *  - Anything that is not a regular file once resolved, is over 1 MiB, or is
 *    not UTF-8 is refused: nothing is written.
 *  - A write goes to a temp file in the same folder, then a rename, keeping
 *    the file's mode. Line endings are the caller's: `withLineEndings` puts
 *    the file's own back (CRLF stays CRLF).
 *  - A write whose result equals the file is skipped, so its mtime does not
 *    change (Codex and OpenCode 2 re-send an instruction file that changed
 *    into every open session).
 *
 * Bun-only callers, node:fs only.
 */
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";

import { hasValue } from "@plannotator/core/project";

const { dirname, isAbsolute, join, resolve } = nodePath;

/** Files larger than this are never edited. */
export const AGENT_FILE_MAX_BYTES = 1024 * 1024;

export type AgentFileRead =
  | { kind: "missing"; path: string; target: string }
  /**
   * `text` without its UTF-8 BOM (`bom` says it had one; put it back when
   * writing); `crlf`: CRLF is the file's dominant line ending (more CRLF than
   * lone LF), which new text takes.
   */
  | {
      kind: "file";
      path: string;
      target: string;
      text: string;
      mode: number;
      crlf: boolean;
      bom: boolean;
      linked: boolean;
    }
  | { kind: "refused"; path: string; target: string; reason: string };

/** Where `path` leads: its target when it is a symlink (followed as far as it exists), else itself. */
export const resolveAgentFileTarget = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    // A dangling link names a target that does not exist yet: write there.
    try {
      if (lstatSync(path).isSymbolicLink()) {
        const link = readlinkSync(path);
        return isAbsolute(link) ? link : resolve(dirname(path), link);
      }
    } catch {
      // Missing: the path itself.
    }
    return path;
  }
};

/** Read an agent's file under the rules above. */
export const readAgentFile = (path: string): AgentFileRead => {
  const target = resolveAgentFileTarget(path);
  let linked = false;
  try {
    linked = lstatSync(path).isSymbolicLink();
  } catch {
    linked = false;
  }
  let stat;
  try {
    stat = statSync(target);
  } catch (error) {
    if (
      (error instanceof Error && "code" in error ? error : undefined)?.code ===
      "ENOENT"
    ) {
      return { kind: "missing", path, target };
    }
    return { kind: "refused", path, target, reason: describeFsError(error) };
  }
  if (!stat.isFile()) {
    return {
      kind: "refused",
      path,
      target,
      reason: "it is not a regular file",
    };
  }
  if (stat.size > AGENT_FILE_MAX_BYTES) {
    return { kind: "refused", path, target, reason: "it is larger than 1 MiB" };
  }
  let bytes: Buffer;
  try {
    bytes = readFileSync(target);
  } catch (error) {
    return { kind: "refused", path, target, reason: describeFsError(error) };
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { kind: "refused", path, target, reason: "it is not UTF-8 text" };
  }
  // TextDecoder drops a leading BOM; the bytes say whether there was one.
  const bom =
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf;
  if ((text.codePointAt(0) ?? Number.NaN) === 0xfe_ff) {
    text = text.slice(1);
  }
  return {
    kind: "file",
    path,
    target,
    text,
    mode: stat.mode % 512,
    crlf: dominantCrlf(text),
    bom,
    linked,
  };
};

/** More CRLF than lone LF line endings. */
export const dominantCrlf = (text: string): boolean => {
  const crlf = (text.match(/\r\n/gu) ?? []).length;
  const lf = (text.match(/\n/gu) ?? []).length - crlf;
  return crlf > lf;
};

/** `text` in a file that read as `read`: its BOM back. */
export const withBom = (text: string, bom: boolean): string =>
  bom ? `﻿${text}` : text;

/** `text` with LF line endings turned into the file's own (CRLF stays CRLF). */
export const withLineEndings = (text: string, crlf: boolean): string => {
  const lf = text.replaceAll("\r\n", "\n");
  return crlf ? lf.replaceAll("\n", "\r\n") : lf;
};

/**
 * Write `text` to `target` atomically: a temp file beside it, then a rename,
 * keeping `mode`. Creates the folder when missing (`mkdirParents`).
 */
export const writeAgentFileAtomic = (
  target: string,
  text: string,
  mode: number,
  mkdirParents = true
): void => {
  const dir = dirname(target);
  if (mkdirParents) {
    mkdirSync(dir, { recursive: true });
  }
  const temp = join(dir, `.${randomBytes(6).toString("hex")}.plannotator.tmp`);
  try {
    writeFileSync(temp, text, { mode });
    chmodSync(temp, mode);
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
};

/** A short, plain reason for a file-system error. */
export const describeFsError = (error: unknown): string => {
  const code = (error instanceof Error && "code" in error ? error : undefined)
    ?.code;
  if (code === "EACCES" || code === "EPERM") {
    return "permission denied";
  }
  if (code === "EROFS") {
    return "it is on a read-only disk";
  }
  if (code === "ENOSPC") {
    return "the disk is full";
  }
  if (code === "EISDIR") {
    return "it is a folder";
  }
  if (code === "ENOTDIR") {
    return "a folder on its path is a file";
  }
  return error instanceof Error ? error.message : String(error);
};

/** The indentation a JSON file uses (its first indented line), two spaces by default. */
export const jsonIndentOf = (text: string): string | number => {
  const match = /\n(?<capture1>[ \t]+)["}\]]/u.exec(
    text.replaceAll("\r\n", "\n")
  );
  if (!hasValue(match?.[1])) {
    return 2;
  }
  return match[1].includes("\t") ? "\t" : match[1].length;
};

/**
 * JSON with comments and trailing commas (Gemini's settings, OpenCode's
 * opencode.jsonc, Amp's settings) turned into plain JSON, for READING only:
 * Plannotator never writes such a file itself (the agent's own `mcp add`
 * does). Strings are kept as they are.
 */
export const stripJsonComments = (text: string): string => {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') {
        j += text[j] === "\\" ? 2 : 1;
      }
      out += text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") {
        i += 1;
      }
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out.replaceAll(/,(?<capture1>\s*[}\]])/gu, "$1");
};
