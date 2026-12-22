import { storage } from "./storage";
/**
 * Permission Mode Settings Utility (Claude Code only)
 *
 * Manages the preferred permission mode to restore after plan approval.
 * Claude Code 2.1.7+ supports updatedPermissions in hook responses.
 *
 * Available modes:
 * - acceptEdits: Auto-approve file edits only
 * - auto: Autonomous execution gated by a model-based safety classifier (Claude Code 2026-03+, Sonnet 4.6+)
 * - bypassPermissions: Auto-approve all tool calls
 * - default: Manually approve each tool call
 */
import { choice } from "./values";

const STORAGE_KEY_MODE = "plannotator-permission-mode";
const STORAGE_KEY_CONFIGURED = "plannotator-permission-mode-configured";

export type PermissionMode =
  | "bypassPermissions"
  | "acceptEdits"
  | "auto"
  | "default";

export interface PermissionModeSettings {
  mode: PermissionMode;
  // Whether user has explicitly set this
  configured: boolean;
}

export const PERMISSION_MODE_OPTIONS: {
  value: PermissionMode;
  label: string;
  description: string;
}[] = [
  {
    value: "acceptEdits",
    label: "Auto-accept Edits",
    description: "Auto-approve file edits, ask for other tools",
  },
  {
    value: "auto",
    label: "Auto Mode",
    description:
      "Autonomous execution with a safety classifier (requires Claude Code 2026-03+ and Sonnet 4.6+)",
  },
  {
    value: "bypassPermissions",
    label: "Bypass Permissions",
    description:
      "Auto-approve all tool calls (equivalent to --dangerously-skip-permissions)",
  },
  {
    value: "default",
    label: "Manual Approval",
    description: "Manually approve each tool call",
  },
];

const DEFAULT_MODE: PermissionMode = "acceptEdits";

/**
 * Get current permission mode settings from storage
 */
export const getPermissionModeSettings = (): PermissionModeSettings => {
  const mode = storage.getItem(STORAGE_KEY_MODE);
  const configured = storage.getItem(STORAGE_KEY_CONFIGURED) === "true";

  return {
    mode: choice(
      mode,
      PERMISSION_MODE_OPTIONS.map((option) => option.value),
      DEFAULT_MODE
    ),
    configured,
  };
};

/**
 * Save permission mode settings to storage
 */
export const savePermissionModeSettings = (mode: PermissionMode): void => {
  storage.setItem(STORAGE_KEY_MODE, mode);
  storage.setItem(STORAGE_KEY_CONFIGURED, "true");
};

/**
 * Check if the user needs to configure their permission mode preference
 */
export const needsPermissionModeSetup = (): boolean =>
  storage.getItem(STORAGE_KEY_CONFIGURED) !== "true";
