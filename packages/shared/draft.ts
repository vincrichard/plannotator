/**
 * Draft Storage
 *
 * Persists annotation drafts to ~/.plannotator/drafts/ so they survive
 * server crashes. Each draft is keyed by a content hash of the plan/diff
 * it was created against.
 *
 * Runtime-agnostic: uses only node:fs, node:path, node:os, node:crypto.
 */

import { createHash } from "node:crypto";
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  renameSync,
  unlinkSync,
  existsSync,
} from "node:fs";
import nodePath from "node:path";

import { getPlannotatorDataDir } from "./data-dir";
import { isRecord } from "./project.ts";

/**
 * Get the drafts directory, creating it if needed.
 */
export const getDraftDir = (): string => {
  const dir = nodePath.join(getPlannotatorDataDir(), "drafts");
  mkdirSync(dir, { recursive: true });
  return dir;
};

/**
 * Generate a stable key from content using truncated SHA-256.
 * Same content always produces the same key across server restarts.
 */
export const contentHash = (content: string): string =>
  createHash("sha256").update(content).digest("hex").slice(0, 16);

const draftPath = (key: string): string =>
  nodePath.join(getDraftDir(), `${key}.json`);

const tombstonePath = (key: string): string =>
  nodePath.join(getDraftDir(), `${key}.deleted.json`);

const readGeneration = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null;

const readTombstoneGeneration = (key: string): number | null => {
  const filePath = tombstonePath(key);
  try {
    if (!existsSync(filePath)) {
      return null;
    }
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf-8"));
    return isRecord(parsed) ? readGeneration(parsed.draftGeneration) : null;
  } catch {
    return null;
  }
};

/**
 * Generation recorded by the key's delete tombstone, or null when the key has
 * never been deleted with a generation. Exposed for callers that store one
 * logical draft under several keys (PR review drafts, see review-draft.ts) and
 * must let one key's tombstone guard the others.
 */
export const getDraftTombstoneGeneration = (key: string): number | null =>
  readTombstoneGeneration(key);

const readStoredDraftGeneration = (key: string): number | null => {
  const filePath = draftPath(key);
  try {
    if (!existsSync(filePath)) {
      return null;
    }
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf-8"));
    return isRecord(parsed) ? readGeneration(parsed.draftGeneration) : null;
  } catch {
    return null;
  }
};

export const getDraftGeneration = (key: string): number | null => {
  const generations = [
    readStoredDraftGeneration(key),
    readTombstoneGeneration(key),
  ].filter((value): value is number => value !== null);
  return generations.length > 0 ? Math.max(...generations) : null;
};

const writeTombstoneGeneration = (
  key: string,
  draftGeneration: number
): void => {
  const filePath = tombstonePath(key);
  writeFileSync(filePath, JSON.stringify({ draftGeneration }), "utf-8");
};

const clearTombstone = (key: string): void => {
  const filePath = tombstonePath(key);
  try {
    if (existsSync(filePath)) {
      unlinkSync(filePath);
    }
  } catch {
    // Ignore cleanup failures.
  }
};

/**
 * Save a draft to disk.
 */
export const saveDraft = (key: string, data: object): boolean => {
  const draftGeneration = readGeneration(
    isRecord(data) ? data.draftGeneration : undefined
  );
  const deletedGeneration = readTombstoneGeneration(key);
  if (
    draftGeneration !== null &&
    deletedGeneration !== null &&
    draftGeneration <= deletedGeneration
  ) {
    return false;
  }
  const storedGeneration = readStoredDraftGeneration(key);
  if (
    draftGeneration !== null &&
    storedGeneration !== null &&
    draftGeneration < storedGeneration
  ) {
    return false;
  }

  // Write-then-rename so a crash mid-write can't leave a truncated draft —
  // loadDraft would silently return null at exactly the recovery moment
  // drafts exist for. rename() is atomic within a directory.
  const finalPath = draftPath(key);
  const tmpPath = `${finalPath}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(data), "utf-8");
  renameSync(tmpPath, finalPath);
  if (draftGeneration === null) {
    clearTombstone(key);
  }
  return true;
};

/**
 * Load a draft from disk. Returns null if not found.
 */
export const loadDraft = (key: string): Record<string, unknown> | null => {
  const filePath = draftPath(key);
  try {
    if (!existsSync(filePath)) {
      return null;
    }
    const draft: unknown = JSON.parse(readFileSync(filePath, "utf-8"));
    if (!isRecord(draft)) {
      return null;
    }
    const draftGeneration = readGeneration(draft.draftGeneration);
    const deletedGeneration = readTombstoneGeneration(key);
    if (
      draftGeneration !== null &&
      deletedGeneration !== null &&
      draftGeneration <= deletedGeneration
    ) {
      return null;
    }
    return draft;
  } catch {
    return null;
  }
};

/**
 * Delete a draft from disk. No-op if not found.
 */
export const deleteDraft = (key: string, draftGeneration?: number): void => {
  const filePath = draftPath(key);
  try {
    const generation = readGeneration(draftGeneration);
    if (generation !== null) {
      const knownGeneration = getDraftGeneration(key);
      if (knownGeneration !== null && generation < knownGeneration) {
        return;
      }
    }

    if (existsSync(filePath)) {
      unlinkSync(filePath);
    }
    if (generation === null) {
      clearTombstone(key);
    } else {
      writeTombstoneGeneration(key, generation);
    }
  } catch {
    // Ignore delete failures
  }
};
