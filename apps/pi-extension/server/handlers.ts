/**
 * Shared request handlers reused across plan, review, and annotate servers.
 * handleImageRequest, handleUploadRequest, handleDraftRequest, handleFavicon
 */

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { getServerConfig } from "../generated/config.ts";
import {
  saveDraft,
  loadDraft,
  deleteDraft,
  getDraftGeneration,
} from "../generated/draft.ts";
import {
  CLASSIC_FAVICON_SVG,
  FAVICON_PNG_BYTES,
} from "../generated/favicon.ts";
import type {
  createReviewDraftSession,
  ReviewDraftKeys,
} from "../generated/review-draft.ts";
import {
  listReferenceSkills,
  readReferenceSkillContent,
} from "../generated/review-skill-loader.ts";
import { asRecord, hasText } from "../values.ts";
import { json, parseBody, send, toWebRequest } from "./helpers.ts";
import { saveToNoteApps } from "./integrations.ts";

type Res = import("node:http").ServerResponse;

const ALLOWED_IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "bmp",
  "ico",
  "tiff",
  "tif",
  "avif",
]);

const IMAGE_CONTENT_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
  tiff: "image/tiff",
  tif: "image/tiff",
  avif: "image/avif",
};

const UPLOAD_DIR = path.join(tmpdir(), "plannotator");

const getExtension = (filePath: string): string => {
  const lastDot = filePath.lastIndexOf(".");
  if (lastDot === -1) {
    return "";
  }
  return filePath.slice(lastDot + 1).toLowerCase();
};

const validateImagePath = (
  rawPath: string
): {
  valid: boolean;
  resolved: string;
  error?: string;
} => {
  const resolved = path.resolve(rawPath);
  const ext = getExtension(resolved);

  if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      resolved,
      error: "Path does not point to a supported image file",
    };
  }

  return { valid: true, resolved };
};

const validateUploadExtension = (
  fileName: string
): {
  valid: boolean;
  ext: string;
  error?: string;
} => {
  const ext = getExtension(fileName) || "png";
  if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      ext,
      error: `File extension ".${ext}" is not a supported image type`,
    };
  }

  return { valid: true, ext };
};

const getImageContentType = (filePath: string): string =>
  (IMAGE_CONTENT_TYPES[getExtension(filePath)] ?? "") ||
  "application/octet-stream";

export const handleImageRequest = (res: Res, url: URL): void => {
  const imagePath = url.searchParams.get("path");
  if (!hasText(imagePath)) {
    send(res, "Missing path parameter", 400, { "Content-Type": "text/plain" });
    return;
  }

  const tryServePath = (candidate: string): boolean => {
    const validation = validateImagePath(candidate);
    if (!validation.valid) {
      return false;
    }
    try {
      if (!existsSync(validation.resolved)) {
        return false;
      }
      const data = readFileSync(validation.resolved);
      send(res, data, 200, {
        "Content-Type": getImageContentType(validation.resolved),
      });
      return true;
    } catch {
      return false;
    }
  };

  if (tryServePath(imagePath)) {
    return;
  }

  const base = url.searchParams.get("base");
  if (
    hasText(base) &&
    !imagePath.startsWith("/") &&
    tryServePath(path.resolve(base, imagePath))
  ) {
    return;
  }

  const validation = validateImagePath(imagePath);
  if (!validation.valid) {
    send(
      res,
      hasText(validation.error) ? validation.error : "Invalid image path",
      403,
      {
        "Content-Type": "text/plain",
      }
    );
    return;
  }

  send(res, "File not found", 404, { "Content-Type": "text/plain" });
};

export const handleUploadRequest = async (
  req: IncomingMessage,
  res: Res
): Promise<void> => {
  try {
    const request = toWebRequest(req);
    const formData = await request.formData();
    const file = formData.get("file");
    if (file === null || typeof file === "string") {
      json(res, { error: "No file provided" }, 400);
      return;
    }

    const extResult = validateUploadExtension(file.name);
    if (!extResult.valid) {
      json(res, { error: extResult.error }, 400);
      return;
    }

    mkdirSync(UPLOAD_DIR, { recursive: true });
    const tempPath = path.join(UPLOAD_DIR, `${randomUUID()}.${extResult.ext}`);
    const bytes = Buffer.from(await file.arrayBuffer());
    writeFileSync(tempPath, bytes);
    json(res, { path: tempPath, originalName: file.name });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Upload failed";
    json(res, { error: message }, 500);
  }
};

const sendDraftSaveError = (res: Res, error: unknown): void => {
  const message =
    error instanceof Error ? error.message : "Failed to save draft";
  console.error(`[draft] save failed: ${message}`);
  json(res, { error: message }, 500);
};

export const handleDraftRequest = async (
  req: IncomingMessage,
  res: Res,
  draftKey: string
): Promise<void> => {
  if (req.method === "POST") {
    try {
      saveDraft(draftKey, await parseBody(req));
      json(res, { ok: true });
    } catch (error) {
      sendDraftSaveError(res, error);
    }
    return;
  }
  if (req.method === "DELETE") {
    deleteDraft(draftKey, readDraftGenerationFromUrl(req));
    json(res, { ok: true });
    return;
  }
  const draft = loadDraft(draftKey);
  if (draft) {
    json(res, draft);
    return;
  }
  const draftGeneration = getDraftGeneration(draftKey);
  json(
    res,
    {
      found: false,
      ...(draftGeneration === null ? {} : { draftGeneration }),
    },
    404
  );
};

/**
 * Code-review /api/draft (#1590). Mirrors the Bun review route: outside PR
 * mode the keys carry only the patch hash and every call degrades to the
 * plain draft functions, byte-identical to handleDraftRequest.
 */
export const handleReviewDraftRequest = async (
  req: IncomingMessage,
  res: Res,
  keys: ReviewDraftKeys,
  drafts: ReturnType<typeof createReviewDraftSession>
): Promise<void> => {
  if (req.method === "POST") {
    try {
      const saved = drafts.save(keys, await parseBody(req));
      // PR mode reports a rejected (stale-generation) save; local
      // reviews keep the historical always-ok response.
      if (!saved && hasText(keys.targetKey)) {
        json(
          res,
          {
            ok: false,
            error: "stale draft generation",
            ...drafts.state(keys),
          },
          409
        );
        return;
      }
      json(res, { ok: true });
    } catch (error) {
      sendDraftSaveError(res, error);
    }
    return;
  }
  if (req.method === "DELETE") {
    drafts.remove(keys, readDraftGenerationFromUrl(req));
    json(res, { ok: true });
    return;
  }
  const loaded = drafts.load(keys);
  if (loaded.found) {
    json(res, loaded.draft);
    return;
  }
  json(
    res,
    {
      found: false,
      ...(loaded.draftGeneration === null
        ? {}
        : { draftGeneration: loaded.draftGeneration }),
    },
    404
  );
};

export const readDraftGenerationFromUrl = (
  req: IncomingMessage
): number | undefined => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const raw =
    url.searchParams.get("generation") ??
    url.searchParams.get("draftGeneration");
  if (raw === null) {
    return undefined;
  }
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : undefined;
};

export const readDraftGenerationFromBody = (
  body: unknown
): number | undefined => {
  const value = asRecord(body)?.draftGeneration;
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : undefined;
};

/**
 * Serve the app favicon. Mirrors packages/server/shared-handlers.ts
 * handleFavicon() exactly: the persisted style decides the payload, the response
 * declares its real type, and it is not cached because one URL now has two
 * possible bodies. See that file for the full reasoning.
 */
export const handleFavicon = (res: Res): void => {
  if (getServerConfig(null).favicon === "classic") {
    send(res, Buffer.from(CLASSIC_FAVICON_SVG, "utf-8"), 200, {
      "Content-Type": "image/svg+xml",
      "Cache-Control": "no-cache",
    });
    return;
  }
  send(res, Buffer.from(FAVICON_PNG_BYTES), 200, {
    "Content-Type": "image/png",
    "Cache-Control": "no-cache",
  });
};

/**
 * List global agent skills for comment skill references. Used by plan +
 * annotate servers. Takes no client input (fixed roots only) and degrades to an
 * empty catalog on any failure so the composer never breaks.
 */
export const handleReferenceSkillsRequest = (res: Res): void => {
  try {
    json(res, { skills: listReferenceSkills() });
  } catch (error) {
    console.error(
      `[plannotator] Skill catalog failed: ${error instanceof Error ? error.message : String(error)}`
    );
    json(res, { skills: [] });
  }
};

/**
 * Serve a referenced skill's SKILL.md contents for feedback injection
 * (`?name=<skill>`). Used by plan + annotate servers. The name is matched
 * against discovered skills only — it is never used as a path — so traversal
 * and absolute-path inputs answer 404, never a file outside the skill roots.
 */
export const handleReferenceSkillContentRequest = (
  res: Res,
  url: URL
): void => {
  try {
    const name = url.searchParams.get("name") ?? "";
    const skill = readReferenceSkillContent(name);
    if (!skill) {
      json(res, { error: "Skill not found" }, 404);
      return;
    }
    json(res, { skill });
  } catch (error) {
    console.error(
      `[plannotator] Skill content failed: ${error instanceof Error ? error.message : String(error)}`
    );
    json(res, { error: "Skill content failed" }, 500);
  }
};

/** Save to external note apps (Obsidian, Bear, Octarine). Used by plan + annotate servers. */
export const handleSaveNotesRequest = async (
  req: IncomingMessage,
  res: Res
): Promise<void> => {
  try {
    json(res, {
      ok: true,
      results: await saveToNoteApps(await parseBody(req)),
    });
  } catch (error) {
    console.error(`[Save Notes] Error:`, error);
    json(res, { error: "Save failed" }, 500);
  }
};
