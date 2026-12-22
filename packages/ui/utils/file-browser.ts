import { storage } from "./storage";
/**
 * File Browser Settings
 *
 * Manages settings for the markdown file browser sidebar tab.
 * Users add directories to browse; settings persist via cookies.
 */
import { hasText } from "./values";

const STORAGE_KEY_ENABLED = "plannotator-filebrowser-enabled";
const STORAGE_KEY_DIRS = "plannotator-filebrowser-dirs";

export interface FileBrowserSettings {
  enabled: boolean;
  directories: string[];
}

export const getFileBrowserSettings = (): FileBrowserSettings => {
  const dirsRaw = storage.getItem(STORAGE_KEY_DIRS);
  let directories: string[] = [];
  if (hasText(dirsRaw)) {
    try {
      const parsed: unknown = JSON.parse(dirsRaw);
      if (Array.isArray(parsed)) {
        directories = parsed.filter((dir: unknown) => typeof dir === "string");
      }
    } catch {
      /* ignore corrupt cookie */
    }
  }
  return {
    enabled: storage.getItem(STORAGE_KEY_ENABLED) === "true",
    directories,
  };
};

export const saveFileBrowserSettings = (
  settings: FileBrowserSettings
): void => {
  storage.setItem(STORAGE_KEY_ENABLED, String(settings.enabled));
  storage.setItem(STORAGE_KEY_DIRS, JSON.stringify(settings.directories));
};

export const isFileBrowserEnabled = (): boolean => {
  const settings = getFileBrowserSettings();
  return settings.enabled && settings.directories.length > 0;
};
