import { existsSync, readFileSync } from "node:fs";
import nodePath from "node:path";

import { hasValue, isRecord } from "./project.ts";

// --- Types ---

export interface ObsidianConfig {
  vaultPath: string;
  folder: string;
  plan: string;
  // Custom format string, e.g. '{YYYY}-{MM}-{DD} - {title}'
  filenameFormat?: string;
  // Replace spaces in filename
  filenameSeparator?: "space" | "dash" | "underscore";
}

export interface BearConfig {
  plan: string;
  customTags?: string;
  tagPosition?: "prepend" | "append";
}

export interface OctarineConfig {
  plan: string;
  workspace: string;
  folder: string;
}

export interface IntegrationResult {
  success: boolean;
  error?: string;
  path?: string;
}

/**
 * Detect Obsidian vaults by reading Obsidian's config file
 * Returns array of vault paths found on the system
 */
export const detectObsidianVaults = (): string[] => {
  try {
    const home =
      (hasValue(process.env.HOME)
        ? process.env.HOME
        : process.env.USERPROFILE) ?? "";
    let configPath: string;

    // Platform-specific config locations
    if (process.platform === "darwin") {
      configPath = nodePath.join(
        home,
        "Library/Application Support/obsidian/obsidian.json"
      );
    } else if (process.platform === "win32") {
      const appData = hasValue(process.env.APPDATA)
        ? process.env.APPDATA
        : nodePath.join(home, "AppData/Roaming");
      configPath = nodePath.join(appData, "obsidian/obsidian.json");
    } else {
      // Linux
      configPath = nodePath.join(home, ".config/obsidian/obsidian.json");
    }

    if (!existsSync(configPath)) {
      return [];
    }

    const configContent = readFileSync(configPath, "utf-8");
    const config: unknown = JSON.parse(configContent);

    if (!isRecord(config) || !isRecord(config.vaults)) {
      return [];
    }

    // Extract vault paths, filter to ones that exist
    const vaults: string[] = [];
    for (const vaultId of Object.keys(config.vaults)) {
      const vault = config.vaults[vaultId];
      if (
        isRecord(vault) &&
        typeof vault.path === "string" &&
        vault.path.length > 0 &&
        existsSync(vault.path)
      ) {
        vaults.push(vault.path);
      }
    }

    return vaults;
  } catch {
    return [];
  }
};

// --- Frontmatter and Filename Generation ---

/**
 * Generate frontmatter for the note
 */
export const generateFrontmatter = (tags: string[]): string => {
  const now = new Date().toISOString();
  const tagList = tags.map((t) => t.toLowerCase()).join(", ");
  return `---
created: ${now}
source: plannotator
tags: [${tagList}]
---`;
};

/**
 * Extract title from markdown (first H1 heading)
 */
export const extractTitle = (markdown: string): string => {
  const h1Match =
    /^#\s+(?:Implementation\s+Plan:|Plan:)?\s*(?<title>.+)$/imu.exec(markdown);
  if (hasValue(h1Match?.[1])) {
    // Clean up the title for use as filename
    return (
      h1Match[1]
        .trim()
        // Remove invalid/problematic filename chars
        .replaceAll(/[<>:"/\\|?*(){}[\]#~`]/gu, "")
        // Normalize whitespace
        .replaceAll(/\s+/gu, " ")
        // Re-trim after stripping
        .trim()
        // Limit length
        .slice(0, 50)
    );
  }
  return "Plan";
};

/** Default filename format matching original behavior */
export const DEFAULT_FILENAME_FORMAT =
  "{title} - {Mon} {D}, {YYYY} {h}-{mm}{ampm}";

/**
 * Generate filename from a format string with variable substitution.
 *
 * Supported variables:
 *   {title}  - Plan title from first H1 heading
 *   {YYYY}   - 4-digit year
 *   {MM}     - 2-digit month (01-12)
 *   {DD}     - 2-digit day (01-31)
 *   {Mon}    - Abbreviated month name (Jan, Feb, ...)
 *   {D}      - Day without leading zero
 *   {HH}     - 2-digit hour, 24h (00-23)
 *   {h}      - Hour without leading zero, 12h
 *   {hh}     - 2-digit hour, 12h (01-12)
 *   {mm}     - 2-digit minutes (00-59)
 *   {ss}     - 2-digit seconds (00-59)
 *   {ampm}   - am/pm
 *
 * Default format: '{title} - {Mon} {D}, {YYYY} {h}-{mm}{ampm}'
 * Example output: 'User Authentication - Jan 2, 2026 2-30pm.md'
 */
export const generateFilename = (
  markdown: string,
  format?: string,
  separator?: "space" | "dash" | "underscore"
): string => {
  const title = extractTitle(markdown);
  const now = new Date();

  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];

  const hour24 = now.getHours();
  const hour12 = hour24 % 12 || 12;
  const ampm = hour24 >= 12 ? "pm" : "am";

  const vars: Record<string, string> = {
    title,
    YYYY: String(now.getFullYear()),
    MM: String(now.getMonth() + 1).padStart(2, "0"),
    DD: String(now.getDate()).padStart(2, "0"),
    Mon: months[now.getMonth()] ?? "Jan",
    D: String(now.getDate()),
    HH: String(hour24).padStart(2, "0"),
    h: String(hour12),
    hh: String(hour12).padStart(2, "0"),
    mm: String(now.getMinutes()).padStart(2, "0"),
    ss: String(now.getSeconds()).padStart(2, "0"),
    ampm,
  };

  const templateText = format?.trim();
  const template = hasValue(templateText)
    ? templateText
    : DEFAULT_FILENAME_FORMAT;
  const result = template.replaceAll(
    /\{(?<key>\w+)\}/gu,
    (match: string, key: string) => vars[key] ?? match
  );

  // Sanitize: remove characters invalid in filenames
  let sanitized = result
    .replaceAll(/[<>:"/\\|?*]/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim();

  // Apply separator preference (replace spaces with dash or underscore)
  if (separator === "dash") {
    sanitized = sanitized.replaceAll(" ", "-");
  } else if (separator === "underscore") {
    sanitized = sanitized.replaceAll(" ", "_");
  }

  return sanitized.endsWith(".md") ? sanitized : `${sanitized}.md`;
};

// --- Bear Integration ---

export const stripH1 = (plan: string): string =>
  plan.replace(/^#\s+.+\n?/mu, "").trimStart();

export const buildHashtags = (
  customTags: string | undefined,
  autoTags: string[]
): string => {
  if (hasValue(customTags?.trim())) {
    return customTags
      .split(",")
      .map((t) => `#${t.trim()}`)
      .filter((t) => t !== "#")
      .join(" ");
  }
  return autoTags.map((t) => `#${t}`).join(" ");
};

export const buildBearContent = (
  body: string,
  hashtags: string,
  tagPosition: "prepend" | "append"
): string =>
  tagPosition === "prepend"
    ? `${hashtags}\n\n${body}`
    : `${body}\n\n${hashtags}`;

// --- Octarine Integration ---

/**
 * Generate YAML frontmatter for an Octarine note.
 * Uses Octarine's property format (list-style tags, Status, Author, Last Edited).
 */
export const generateOctarineFrontmatter = (tags: string[]): string => {
  // YYYY-MM-DDTHH:MM
  const now = new Date().toISOString().slice(0, 16);
  const tagLines = tags.map((t) => `  - ${t.toLowerCase()}`).join("\n");
  return `---\ntags:\n${tagLines}\nStatus: Draft\nAuthor: plannotator\nLast Edited: ${now}\n---`;
};
