import { mkdirSync, existsSync, statSync } from "node:fs";
/**
 * Note-taking app integrations (Obsidian, Bear)
 */
import nodePath from "node:path";

import { hasValue } from "@plannotator/core/project";
import {
  extractTitle,
  generateFrontmatter,
  generateFilename,
  generateOctarineFrontmatter,
  stripH1,
  buildHashtags,
  buildBearContent,
} from "@plannotator/shared/integrations-common";
import type {
  ObsidianConfig,
  BearConfig,
  OctarineConfig,
  IntegrationResult,
} from "@plannotator/shared/integrations-common";
import { resolveUserPath } from "@plannotator/shared/resolve-file";
import { $ } from "bun";

import { detectProjectName } from "./project";

const { join } = nodePath;

export type {
  ObsidianConfig,
  BearConfig,
  OctarineConfig,
  IntegrationResult,
} from "@plannotator/shared/integrations-common";
export {
  detectObsidianVaults,
  extractTitle,
  generateFrontmatter,
  generateFilename,
  generateOctarineFrontmatter,
  stripH1,
  buildHashtags,
  buildBearContent,
} from "@plannotator/shared/integrations-common";

/**
 * Extract tags from markdown content using simple heuristics
 * Includes project name detection (git repo or directory name)
 */
export const extractTags = async (markdown: string): Promise<string[]> => {
  const tags = new Set<string>(["plannotator"]);

  // Add project name tag (git repo name or directory fallback)
  const projectName = await detectProjectName();
  if (hasValue(projectName)) {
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

  // Extract from first H1 title
  const h1Match =
    /^#\s+(?:Implementation\s+Plan:|Plan:)?\s*(?<capture1>.+)$/imu.exec(
      markdown
    );
  if (hasValue(h1Match?.[1])) {
    const titleWords = h1Match[1]
      .toLowerCase()
      .replaceAll(/[^\w\s-]/gu, " ")
      .split(/\s+/u)
      .filter((word) => word.length > 2 && !stopWords.has(word));
    for (const word of titleWords.slice(0, 3)) {
      tags.add(word);
    }
  }

  // Extract code fence languages
  const langMatches = markdown.matchAll(/```(?<capture1>\w+)/gu);
  const seenLangs = new Set<string>();
  for (const [, lang] of langMatches) {
    if (!hasValue(lang)) {
      continue;
    }
    const normalizedLang = lang.toLowerCase();
    if (
      !seenLangs.has(normalizedLang) &&
      !["json", "yaml", "yml", "text", "txt", "markdown", "md"].includes(
        normalizedLang
      )
    ) {
      seenLangs.add(normalizedLang);
      tags.add(normalizedLang);
    }
  }

  return [...tags].slice(0, 7);
};

// --- Obsidian Integration ---

/**
 * Save plan to Obsidian vault with cross-platform path handling
 */
export const saveToObsidian = async (
  config: ObsidianConfig
): Promise<IntegrationResult> => {
  try {
    const { vaultPath, folder, plan } = config;

    if (!vaultPath?.trim()) {
      return { success: false, error: "Vault path is required" };
    }

    const normalizedVault = resolveUserPath(vaultPath);

    // Validate vault path exists and is a directory
    if (!existsSync(normalizedVault)) {
      return {
        success: false,
        error: `Vault path does not exist: ${normalizedVault}`,
      };
    }

    const vaultStat = statSync(normalizedVault);
    if (!vaultStat.isDirectory()) {
      return {
        success: false,
        error: `Vault path is not a directory: ${normalizedVault}`,
      };
    }

    // Build target folder path
    const folderName = folder.trim() || "plannotator";
    const targetFolder = join(normalizedVault, folderName);

    // Create folder if it doesn't exist (guard for Bun mkdirSync regression)
    if (!existsSync(targetFolder)) {
      mkdirSync(targetFolder, { recursive: true });
    }

    // Generate filename and full path
    const filename = generateFilename(
      plan,
      config.filenameFormat,
      config.filenameSeparator
    );
    const filePath = join(targetFolder, filename);

    // Generate content with frontmatter and backlink
    const tags = await extractTags(plan);
    const frontmatter = generateFrontmatter(tags);
    const content = `${frontmatter}\n\n[[Plannotator Plans]]\n\n${plan}`;

    // Write file
    await Bun.write(filePath, content);

    return { success: true, path: filePath };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return { success: false, error: message };
  }
};

/**
 * Save plan to Bear using x-callback-url
 */
export const saveToBear = async (
  config: BearConfig
): Promise<IntegrationResult> => {
  try {
    const { plan, customTags, tagPosition = "append" } = config;

    const title = extractTitle(plan);
    const body = stripH1(plan);

    const tags = hasValue(customTags?.trim())
      ? undefined
      : await extractTags(plan);
    const hashtags = buildHashtags(customTags, tags ?? []);

    const content = buildBearContent(body, hashtags, tagPosition);

    const url = `bear://x-callback-url/create?title=${encodeURIComponent(title)}&text=${encodeURIComponent(content)}&open_note=no`;

    await $`open ${url}`.quiet();

    return { success: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return { success: false, error: message };
  }
};

/**
 * Save plan to Octarine using octarine:// URI scheme
 */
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
    // Strip .md — Octarine auto-adds it
    const basename = filename.replace(/\.md$/u, "");
    const path = folder ? `${folder}/${basename}` : basename;

    const tags = await extractTags(plan);
    const frontmatter = generateOctarineFrontmatter(tags);
    const content = `${frontmatter}\n\n${plan}`;

    const url = `octarine://create?path=${encodeURIComponent(path)}&content=${encodeURIComponent(content)}&workspace=${encodeURIComponent(workspace)}&fresh=true&openAfter=false`;

    await $`open ${url}`.quiet();

    return { success: true, path };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return { success: false, error: message };
  }
};
