import { appendFileSync, mkdirSync } from "node:fs";
/**
 * Shared route handlers used by plan, review, and annotate servers.
 *
 * Eliminates duplication of /api/image, /api/upload, /api/draft, unmatched API
 * responses, and the server-ready handler across all three server files. Also
 * shares /api/agents for plan + review.
 */
import nodePath from "node:path";

import { requireRecord, hasValue } from "@plannotator/core/project";
import {
  CLASSIC_FAVICON_SVG,
  FAVICON_PNG_BYTES,
} from "@plannotator/shared/favicon";
import { z } from "zod";

import { openBrowser as openBrowserImpl } from "./browser";
import { getServerConfig } from "./config";
import { saveDraft, loadDraft, deleteDraft, getDraftGeneration } from "./draft";
import {
  validateImagePath,
  validateUploadExtension,
  UPLOAD_DIR,
} from "./image";
import { saveToObsidian, saveToBear, saveToOctarine } from "./integrations";
import type { IntegrationResult } from "./integrations";
import { writeUrlQr } from "./qr";
import { isUrlHostOverridden } from "./remote";
import {
  listReferenceSkills,
  readReferenceSkillContent,
} from "./review-skill-loader";

const { dirname } = nodePath;

const normalizeDraftGeneration = (value: unknown): number | undefined => {
  if (typeof value !== "number") {
    return undefined;
  }
  return Number.isInteger(value) && value >= 0 ? value : undefined;
};

export const readDraftGenerationFromUrl = (
  req: Request
): number | undefined => {
  const url = new URL(req.url);
  const raw =
    url.searchParams.get("generation") ??
    url.searchParams.get("draftGeneration");
  if (raw === null) {
    return undefined;
  }
  const value = Number(raw);
  return normalizeDraftGeneration(value);
};

export const readDraftGenerationFromBody = (
  body: unknown
): number | undefined => {
  if (!hasValue(body) || typeof body !== "object") {
    return undefined;
  }
  return normalizeDraftGeneration(requireRecord(body).draftGeneration);
};

/** Serve images from local paths or temp uploads. Used by all 3 servers. */
export const handleImage = async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  const imagePath = url.searchParams.get("path");
  if (!hasValue(imagePath)) {
    return new Response("Missing path parameter", { status: 400 });
  }
  const validation = validateImagePath(imagePath);
  if (!validation.valid) {
    return new Response(validation.error, { status: 403 });
  }
  try {
    const file = Bun.file(validation.resolved);
    if (await file.exists()) {
      return new Response(file);
    }
    // If not found and a base directory is provided, try resolving relative to it
    const base = url.searchParams.get("base");
    if (hasValue(base) && !imagePath.startsWith("/")) {
      const fromBase = nodePath.resolve(base, imagePath);
      const baseValidation = validateImagePath(fromBase);
      if (baseValidation.valid) {
        const baseFile = Bun.file(baseValidation.resolved);
        if (await baseFile.exists()) {
          return new Response(baseFile);
        }
      }
    }
    return new Response("File not found", { status: 404 });
  } catch {
    return new Response("Failed to read file", { status: 500 });
  }
};

/** Upload image to temp dir, return path. Used by all 3 servers. */
export const handleUpload = async (req: Request): Promise<Response> => {
  try {
    const formData = await req.formData();
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return new Response("No file provided", { status: 400 });
    }

    const extResult = validateUploadExtension(file.name);
    if (!extResult.valid) {
      return Response.json({ error: extResult.error }, { status: 400 });
    }
    mkdirSync(UPLOAD_DIR, { recursive: true });
    const tempPath = `${UPLOAD_DIR}/${crypto.randomUUID()}.${extResult.ext}`;

    await Bun.write(tempPath, file);
    return Response.json({ path: tempPath, originalName: file.name });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Upload failed";
    return Response.json({ error: message }, { status: 500 });
  }
};

/** OpenCode agent client interface (subset of OpenCode SDK) */
export interface OpencodeClient {
  app: {
    agents: (options?: object) => Promise<{
      data?: {
        name: string;
        description?: string;
        mode: string;
        hidden?: boolean;
      }[];
    }>;
  };
}

/** List available agents. Used by plan + review servers (OpenCode only). */
export const handleAgents = async (
  opencodeClient?: OpencodeClient
): Promise<Response> => {
  if (!opencodeClient) {
    return Response.json({ agents: [] });
  }

  try {
    const result = await opencodeClient.app.agents({});
    const agents = (result.data ?? [])
      .filter((a) => a.mode === "primary" && !(a.hidden === true))
      .map((a) => ({ id: a.name, name: a.name, description: a.description }));

    return Response.json({ agents });
  } catch {
    return Response.json({ agents: [], error: "Failed to fetch agents" });
  }
};

/** Save annotation draft. Used by all 3 servers. */
export const handleDraftSave = async (
  req: Request,
  contentKey: string
): Promise<Response> => {
  try {
    const body: unknown = await req.json();
    saveDraft(contentKey, requireRecord(body));
    return Response.json({ ok: true });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to save draft";
    console.error(`[draft] save failed: ${message}`);
    return Response.json({ error: message }, { status: 500 });
  }
};

/** Load annotation draft. Used by all 3 servers. */
export const handleDraftLoad = (contentKey: string): Response => {
  const draft = loadDraft(contentKey);
  if (!draft) {
    const draftGeneration = getDraftGeneration(contentKey);
    return Response.json(
      {
        found: false,
        ...(draftGeneration === null ? {} : { draftGeneration }),
      },
      { status: 404 }
    );
  }
  return Response.json(draft);
};

/** Delete annotation draft. Used by all 3 servers. */
export const handleDraftDelete = (
  contentKey: string,
  req?: Request
): Response => {
  deleteDraft(contentKey, req ? readDraftGenerationFromUrl(req) : undefined);
  return Response.json({ ok: true });
};

/**
 * List global agent skills for comment skill references. Used by plan +
 * annotate servers. Takes no client input (fixed roots only) and degrades to an
 * empty catalog on any failure so the composer never breaks.
 */
export const handleReferenceSkills = (): Response => {
  try {
    return Response.json({ skills: listReferenceSkills() });
  } catch (error) {
    console.error(
      `[plannotator] Skill catalog failed: ${error instanceof Error ? error.message : String(error)}`
    );
    return Response.json({ skills: [] });
  }
};

/**
 * Serve a referenced skill's SKILL.md contents for feedback injection
 * (`?name=<skill>`). Used by plan + annotate servers. The name is matched
 * against discovered skills only — it is never used as a path — so traversal
 * and absolute-path inputs answer 404, never a file outside the skill roots.
 */
export const handleReferenceSkillContent = (req: Request): Response => {
  try {
    const name = new URL(req.url).searchParams.get("name") ?? "";
    const skill = readReferenceSkillContent(name);
    if (!skill) {
      return Response.json({ error: "Skill not found" }, { status: 404 });
    }
    return Response.json({ skill });
  } catch (error) {
    console.error(
      `[plannotator] Skill content failed: ${error instanceof Error ? error.message : String(error)}`
    );
    return Response.json({ error: "Skill content failed" }, { status: 500 });
  }
};

/** Return the shared JSON response for an unmatched API route. */
export const handleApiNotFound = (path: string): Response =>
  Response.json({ error: "Not found", path }, { status: 404 });

/**
 * Serve the app favicon. Used by all 3 servers (plus goal-setup).
 *
 * Reads the persisted style so a classic user's first painted frame is already
 * classic. Without this the static route always answered Totman and the
 * preference only landed once React mounted, i.e. a visible flash on every load.
 *
 * The route is one URL with two possible payloads, so the response declares its
 * real type and is not cached: the entry HTML's <link rel="icon"> deliberately
 * carries no `type`/`sizes` (see apps/hook/index.html), leaving Content-Type the
 * single source of truth, and a day-long cache would re-paint the old icon after
 * a switch. loadConfig() is a small unmemoized JSON read, once per page load.
 */
export const handleFavicon = (): Response => {
  if (getServerConfig(null).favicon === "classic") {
    return new Response(CLASSIC_FAVICON_SVG, {
      headers: { "Content-Type": "image/svg+xml", "Cache-Control": "no-cache" },
    });
  }
  return new Response(FAVICON_PNG_BYTES, {
    headers: { "Content-Type": "image/png", "Cache-Control": "no-cache" },
  });
};

interface ServerReadyOptions {
  readyFile?: string;
  skipBrowserOpen?: boolean;
  openBrowser?: typeof openBrowserImpl;
}

export interface ServerReadyMetadata {
  url: string;
  isRemote: boolean;
  port: number;
  /**
   * What this server shows, in full (absolute path, URL, bundle files,
   * reviewed directory or PR URL), so a host names the right file before any
   * decision. Additive; absent when the CLI did not set it.
   */
  target?: string | string[];
}

let serverReadyTarget: string | string[] | undefined;

/**
 * The full target the next ready line names (`ServerReadyMetadata.target`).
 * The CLI serves one session per process and sets it once it has resolved
 * what it opens, before the server starts.
 */
export const setServerReadyTarget = (
  target: string | readonly string[] | undefined
): void => {
  if (
    target === undefined ||
    (typeof target === "string" ? !target.trim() : target.length === 0)
  ) {
    serverReadyTarget = undefined;
    return;
  }
  serverReadyTarget = typeof target === "string" ? target : [...target];
};

export const writeServerReadyMetadata = (
  readyFile: string,
  metadata: ServerReadyMetadata
): void => {
  mkdirSync(dirname(readyFile), { recursive: true });
  appendFileSync(readyFile, `${JSON.stringify(metadata)}\n`, "utf-8");
};

export const isCodexDesktopHost = (
  env: NodeJS.ProcessEnv = process.env
): boolean => env.__CFBundleIdentifier === "com.openai.codex";

/** Attempt to open the browser for the session URL. */
export const handleServerReady = async (
  url: string,
  isRemote: boolean,
  port: number,
  options: ServerReadyOptions = {}
): Promise<void> => {
  const readyFile = options.readyFile ?? process.env.PLANNOTATOR_READY_FILE;
  if (hasValue(readyFile)) {
    try {
      writeServerReadyMetadata(readyFile, {
        url,
        isRemote,
        port,
        ...(serverReadyTarget !== undefined && { target: serverReadyTarget }),
      });
    } catch (error) {
      if (hasValue(options.readyFile)) {
        throw error;
      }
      // Best effort: host plugins use this side channel to open the browser.
    }
  }

  // A remote/SSH session can't pop a browser on the user's machine, so the
  // session URL must be visible in the terminal — independently of whether URL
  // sharing is enabled. The share link (gated on sharing) is an extra; this
  // reachable URL is the lifeline. Without it, a sharing-disabled remote user
  // saw no URL at all and the agent hung waiting on the review.
  if (isRemote) {
    // With an advertised-URL host override the link is directly reachable
    // (e.g. over a tailnet), so the port-forwarding advice would be wrong.
    if (isUrlHostOverridden()) {
      process.stderr.write(
        `\n  Plannotator session ready — open on your device:\n  ${url}\n\n`
      );
      // The URL makes a device hop; a QR skips the retyping (TTY only). Only
      // for overridden hosts: a QR of a localhost URL scans to nowhere.
      writeUrlQr(url);
    } else {
      process.stderr.write(
        `\n  Plannotator session ready — open on your local machine (forward port ${port} if needed):\n  ${url}\n\n`
      );
    }
  } else if (isCodexDesktopHost()) {
    process.stderr.write(`\n  Plannotator session ready:\n  ${url}\n\n`);
  }

  const skipBrowserOpen =
    options.skipBrowserOpen ??
    process.env.PLANNOTATOR_SKIP_BROWSER_OPEN === "1";
  if (skipBrowserOpen) {
    return;
  }

  const opened = await (options.openBrowser ?? openBrowserImpl)(url, {
    isRemote,
    useGlimpse: true,
  });

  // Local fallback lifeline: if the browser couldn't be opened (headless box,
  // devcontainer with no display, broken open/xdg-open), the user otherwise has
  // no URL and the agent hangs at waitForDecision. Remote already printed the
  // URL above; only cover the local case here to avoid a double print.
  if (!opened && !isRemote) {
    process.stderr.write(
      `\n  Plannotator session ready — open in your browser:\n  ${url}\n\n`
    );
  }
};

/** Save to external note apps (Obsidian, Bear, Octarine). Used by plan + annotate servers. */
export const saveNotes = async (input: unknown) => {
  const results: {
    obsidian?: IntegrationResult;
    bear?: IntegrationResult;
    octarine?: IntegrationResult;
  } = {};

  const body = notesRequest.parse(input);

  const promises: Promise<unknown>[] = [];
  if (hasValue(body.obsidian?.vaultPath) && body.obsidian?.plan) {
    promises.push(
      saveToObsidian({
        vaultPath: body.obsidian.vaultPath,
        plan: body.obsidian.plan,
        folder: body.obsidian.folder,
        ...(body.obsidian.filenameFormat === undefined
          ? {}
          : { filenameFormat: body.obsidian.filenameFormat }),
        ...(body.obsidian.filenameSeparator === undefined
          ? {}
          : { filenameSeparator: body.obsidian.filenameSeparator }),
      }).then((r) => {
        results.obsidian = r;

        return r;
      })
    );
  }
  if (hasValue(body.bear?.plan)) {
    promises.push(
      saveToBear({
        plan: body.bear.plan,
        ...(body.bear.customTags === undefined
          ? {}
          : { customTags: body.bear.customTags }),
        ...(body.bear.tagPosition === undefined
          ? {}
          : { tagPosition: body.bear.tagPosition }),
      }).then((r) => {
        results.bear = r;

        return r;
      })
    );
  }
  if (hasValue(body.octarine?.plan) && body.octarine?.workspace) {
    promises.push(
      saveToOctarine(body.octarine).then((r) => {
        results.octarine = r;

        return r;
      })
    );
  }
  await Promise.allSettled(promises);

  for (const [name, result] of Object.entries(results)) {
    if (!result?.success && hasValue(result)) {
      console.error(`[${name}] Save failed: ${result.error}`);
    }
  }
  return results;
};
export const handleSaveNotes = async (req: Request): Promise<Response> => {
  try {
    const results = await saveNotes(await req.json());
    return Response.json({ ok: true, results });
  } catch (error) {
    console.error(`[Save Notes] Error:`, error);
    return Response.json({ error: "Save failed" }, { status: 500 });
  }
};

const notesRequest = z.object({
  obsidian: z
    .object({
      vaultPath: z.string().default(""),
      plan: z.string().default(""),
      folder: z.string().default(""),
      filenameFormat: z.string().optional(),
      filenameSeparator: z.enum(["space", "dash", "underscore"]).optional(),
    })
    .nullish(),
  bear: z
    .object({
      plan: z.string().default(""),
      customTags: z.string().optional(),
      tagPosition: z.enum(["prepend", "append"]).optional(),
    })
    .nullish(),
  octarine: z
    .object({
      plan: z.string().default(""),
      workspace: z.string().default(""),
      folder: z.string().default(""),
    })
    .nullish(),
});
