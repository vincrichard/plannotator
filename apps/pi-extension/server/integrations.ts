/**
 * Note-taking app integrations (Obsidian, Bear, Octarine).
 * Node.js equivalents of packages/server/integrations.ts.
 * Config types, save functions, tag extraction, filename generation
 */

import { execSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  extractTitle,
  generateFrontmatter,
  generateFilename,
  generateOctarineFrontmatter,
  stripH1,
  buildHashtags,
  buildBearContent,
} from "../generated/integrations-common.ts";
import type {
  ObsidianConfig,
  BearConfig,
  OctarineConfig,
  IntegrationResult,
} from "../generated/integrations-common.ts";
import { sanitizeTag } from "../generated/project.ts";
import { resolveUserPath } from "../generated/resolve-file.ts";
import { hasText, isRecord } from "../values.ts";

export type {
  ObsidianConfig,
  BearConfig,
  OctarineConfig,
  IntegrationResult,
} from "../generated/integrations-common.ts";
export {
  extractTitle,
  generateFrontmatter,
  generateFilename,
  generateOctarineFrontmatter,
  stripH1,
  buildHashtags,
  buildBearContent,
  detectObsidianVaults,
} from "../generated/integrations-common.ts";

/** Detect project name from git or cwd (sync). Used by extractTags for note integrations. */
const detectProjectNameSync = (): string | null => {
  try {
    const toplevel = execSync("git rev-parse --show-toplevel", {
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
    if (toplevel) {
      const name = sanitizeTag(path.basename(toplevel));
      if (hasText(name)) {
        return name;
      }
    }
  } catch {
    /* not in a git repo */
  }
  try {
    return sanitizeTag(path.basename(process.cwd())) ?? null;
  } catch {
    return null;
  }
};

export const extractTags = async (markdown: string): Promise<string[]> => {
  const tags = new Set<string>(["plannotator"]);
  const projectName = detectProjectNameSync();
  if (hasText(projectName)) {
    tags.add(projectName);
  }
  const stopWords = new Set([
    "the",
    "and",
    "for",
    "with",
    "this",
    "that",
    "from",
    "into",
    "plan",
    "implementation",
    "overview",
    "phase",
    "step",
    "steps",
  ]);
  const h1Match =
    /^#\s+(?:Implementation\s+Plan:|Plan:)?\s*(?<title>.+)$/imu.exec(markdown);
  const title = h1Match?.groups?.title;
  if (hasText(title)) {
    const words = title
      .toLowerCase()
      .replaceAll(/[^\w\s-]/gu, " ")
      .split(/\s+/u)
      .filter((w) => w.length > 2 && !stopWords.has(w))
      .slice(0, 3);
    for (const word of words) {
      tags.add(word);
    }
  }
  const seenLangs = new Set<string>();
  for (const { groups } of markdown.matchAll(/```(?<lang>\w+)/gu)) {
    const lang = groups?.lang;
    if (!hasText(lang)) {
      continue;
    }
    const n = lang.toLowerCase();
    if (
      !seenLangs.has(n) &&
      !["json", "yaml", "yml", "text", "txt", "markdown", "md"].includes(n)
    ) {
      seenLangs.add(n);
      tags.add(n);
    }
  }
  return await Promise.resolve([...tags].slice(0, 7));
};

export const saveToObsidian = async (
  config: ObsidianConfig
): Promise<IntegrationResult> => {
  try {
    const { vaultPath, folder, plan } = config;
    if (!vaultPath?.trim()) {
      return { success: false, error: "Vault path is required" };
    }
    const normalizedVault = resolveUserPath(vaultPath);
    if (!existsSync(normalizedVault)) {
      return {
        success: false,
        error: `Vault path does not exist: ${normalizedVault}`,
      };
    }
    if (!statSync(normalizedVault).isDirectory()) {
      return {
        success: false,
        error: `Vault path is not a directory: ${normalizedVault}`,
      };
    }
    const folderName = folder.trim() || "plannotator";
    const targetFolder = path.join(normalizedVault, folderName);
    if (!existsSync(targetFolder)) {
      mkdirSync(targetFolder, { recursive: true });
    }
    const filename = generateFilename(
      plan,
      config.filenameFormat,
      config.filenameSeparator
    );
    const filePath = path.join(targetFolder, filename);
    const tags = await extractTags(plan);
    const frontmatter = generateFrontmatter(tags);
    const content = `${frontmatter}\n\n[[Plannotator Plans]]\n\n${plan}`;
    writeFileSync(filePath, content);
    return { success: true, path: filePath };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
};

export const saveToBear = async (
  config: BearConfig
): Promise<IntegrationResult> => {
  try {
    const { plan, customTags, tagPosition = "append" } = config;
    const title = extractTitle(plan);
    const body = stripH1(plan);
    const tags = hasText(customTags?.trim())
      ? undefined
      : await extractTags(plan);
    const hashtags = buildHashtags(customTags, tags ?? []);
    const content = buildBearContent(body, hashtags, tagPosition);
    const url = `bear://x-callback-url/create?title=${encodeURIComponent(title)}&text=${encodeURIComponent(content)}&open_note=no`;
    spawn("open", [url], { stdio: "ignore" });
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
};

export const saveToOctarine = async (
  config: OctarineConfig
): Promise<IntegrationResult> => {
  try {
    const { plan } = config;
    const workspace = config.workspace.trim();
    if (!workspace) {
      return { success: false, error: "Workspace is required" };
    }
    const folder = config.folder.trim() || "plannotator";
    const filename = generateFilename(plan);
    const base = filename.replace(/\.md$/u, "");
    const notePath = folder ? `${folder}/${base}` : base;
    const tags = await extractTags(plan);
    const frontmatter = generateOctarineFrontmatter(tags);
    const content = `${frontmatter}\n\n${plan}`;
    const url = `octarine://create?path=${encodeURIComponent(notePath)}&content=${encodeURIComponent(content)}&workspace=${encodeURIComponent(workspace)}&fresh=true&openAfter=false`;
    spawn("open", [url], { stdio: "ignore" });
    return { success: true, path: notePath };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
};

const isText = (value: unknown): boolean =>
  typeof value === "string" && value !== "";

/** Whether the reviewer's Obsidian settings name a vault and carry the document to save. */
const isObsidianSave = (value: unknown): value is ObsidianConfig =>
  isRecord(value) && isText(value.vaultPath) && isText(value.plan);

const isBearSave = (value: unknown): value is BearConfig =>
  isRecord(value) && isText(value.plan);

const isOctarineSave = (value: unknown): value is OctarineConfig =>
  isRecord(value) && isText(value.plan) && isText(value.workspace);

/**
 * Save a document to every note app the request's settings ask for
 * (`body.obsidian`, `body.bear`, `body.octarine`), side by side. A save that
 * fails is logged and reported in its result; it never throws.
 */
export const saveToNoteApps = async (
  body: Record<string, unknown>
): Promise<Record<string, IntegrationResult>> => {
  const { obsidian, bear, octarine } = body;
  const results: Record<string, IntegrationResult> = {};
  const record = async (
    app: string,
    saving: Promise<IntegrationResult>
  ): Promise<void> => {
    results[app] = await saving;
  };
  await Promise.allSettled([
    ...(isObsidianSave(obsidian)
      ? [record("obsidian", saveToObsidian(obsidian))]
      : []),
    ...(isBearSave(bear) ? [record("bear", saveToBear(bear))] : []),
    ...(isOctarineSave(octarine)
      ? [record("octarine", saveToOctarine(octarine))]
      : []),
  ]);
  for (const [app, result] of Object.entries(results)) {
    if (!result.success) {
      console.error(`[${app}] Save failed: ${result.error}`);
    }
  }
  return results;
};
