import { storage } from "./storage";
/**
 * Bear Notes Integration Utility
 *
 * Manages settings for auto-saving plans to Bear.
 * Uses x-callback-url protocol - no vault detection needed.
 */
import { choice } from "./values";

const STORAGE_KEY_ENABLED = "plannotator-bear-enabled";
const STORAGE_KEY_CUSTOM_TAGS = "plannotator-bear-custom-tags";
const STORAGE_KEY_TAG_POSITION = "plannotator-bear-tag-position";
const STORAGE_KEY_AUTOSAVE = "plannotator-bear-autosave";

export type TagPosition = "prepend" | "append";

/**
 * Bear integration settings
 */
export interface BearSettings {
  enabled: boolean;
  customTags: string;
  tagPosition: TagPosition;
  autoSave: boolean;
}

/**
 * Get current Bear settings from storage
 */
export const getBearSettings = (): BearSettings => ({
  enabled: storage.getItem(STORAGE_KEY_ENABLED) === "true",
  customTags: storage.getItem(STORAGE_KEY_CUSTOM_TAGS) ?? "",
  tagPosition: choice(
    storage.getItem(STORAGE_KEY_TAG_POSITION),
    ["prepend", "append"],
    "append"
  ),
  autoSave: storage.getItem(STORAGE_KEY_AUTOSAVE) === "true",
});

/**
 * Save Bear settings to storage
 */
export const saveBearSettings = (settings: BearSettings): void => {
  storage.setItem(STORAGE_KEY_ENABLED, String(settings.enabled));
  storage.setItem(STORAGE_KEY_CUSTOM_TAGS, settings.customTags);
  storage.setItem(STORAGE_KEY_TAG_POSITION, settings.tagPosition);
  storage.setItem(STORAGE_KEY_AUTOSAVE, String(settings.autoSave));
};

/**
 * Normalize raw tag input to clean kebab-case, comma-separated string.
 * Strips # prefixes, lowercases, replaces spaces with hyphens, removes invalid chars.
 */
export const normalizeTags = (raw: string): string =>
  raw
    .split(",")
    .map((t) =>
      t
        .trim()
        .replace(/^#+/u, "")
        .toLowerCase()
        .replaceAll(/\s+/gu, "-")
        .replaceAll(/[^a-z0-9\-/]/gu, "")
        .replaceAll(/\/+/gu, "/")
        .replaceAll(/^\/|\/$/gu, "")
    )
    .filter(Boolean)
    .join(", ");
