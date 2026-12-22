/**
 * Plan Save Settings Utility
 *
 * Manages settings for automatic plan saving after approval/denial.
 * Users can configure custom save path or disable saving entirely.
 *
 * Uses cookies (not localStorage) because each hook invocation runs on a
 * random port, and localStorage is scoped by origin including port.
 */

import { storage } from "./storage";

const STORAGE_KEY_ENABLED = "plannotator-save-enabled";
const STORAGE_KEY_PATH = "plannotator-save-path";

export interface PlanSaveSettings {
  enabled: boolean;
  customPath: string | null;
}

const DEFAULT_SETTINGS: PlanSaveSettings = {
  enabled: true,
  // null means use default ~/.plannotator/plans/
  customPath: null,
};

/**
 * Get current plan save settings from storage
 */
export const getPlanSaveSettings = (): PlanSaveSettings => {
  const enabled = storage.getItem(STORAGE_KEY_ENABLED);
  const customPath = storage.getItem(STORAGE_KEY_PATH);

  return {
    // default to true
    enabled: enabled !== "false",
    customPath: customPath || null,
  };
};

/**
 * Save plan save settings to storage
 */
export const savePlanSaveSettings = (settings: PlanSaveSettings): void => {
  storage.setItem(STORAGE_KEY_ENABLED, String(settings.enabled));
  if (settings.customPath) {
    storage.setItem(STORAGE_KEY_PATH, settings.customPath);
  } else {
    storage.removeItem(STORAGE_KEY_PATH);
  }
};
