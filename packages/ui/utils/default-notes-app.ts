import { storage } from "./storage";
/**
 * Default Notes App Preference
 *
 * Stores the user's preferred notes app for the Cmd/Ctrl+S shortcut.
 * Uses cookies (not localStorage) because each hook invocation runs on a random port.
 */
import { choice } from "./values";

const STORAGE_KEY = "plannotator-default-notes-app";

export type DefaultNotesApp =
  | "obsidian"
  | "bear"
  | "octarine"
  | "download"
  | "ask";

export const getDefaultNotesApp = (): DefaultNotesApp =>
  choice(
    storage.getItem(STORAGE_KEY),
    ["obsidian", "bear", "octarine", "download", "ask"],
    "ask"
  );

export const saveDefaultNotesApp = (app: DefaultNotesApp): void => {
  storage.setItem(STORAGE_KEY, app);
};
