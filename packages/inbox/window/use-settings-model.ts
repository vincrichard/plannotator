/** Settings as the server last answered them, and the switches that change them. */

import { useCallback, useState } from "react";

import { inboxApi } from "../api";
import type { AgentToolHost, SettingsModel } from "../api";
import { withCleanup } from "../lifecycle";
import { adoptSavedTheme } from "../theme";
import { errorWords } from "../values";

const NOT_SAVED = "The setting was not saved.";

export const useSettingsModel = () => {
  const [settings, setSettings] = useState<SettingsModel | null>(null);
  const [error, setError] = useState<string | null>(null);
  // "Over your tailnet": saved to config.json and applied at once; the answer carries the address or why not.
  const [tailscaleBusy, setTailscaleBusy] = useState(false);

  /** Put what a write answered over the settings read last. */
  const patch = useCallback((saved: Partial<SettingsModel>) => {
    setSettings((current) => (current ? { ...current, ...saved } : current));
  }, []);
  const refresh = useCallback(async () => {
    try {
      const next = await inboxApi.settings();
      adoptSavedTheme(next.theme);
      setSettings(next);
    } catch (error_) {
      setError(errorWords(error_));
    }
  }, []);
  /** A switch the server refused: say why, and show what is stored. */
  const refused = (cause: unknown) => {
    setError(errorWords(cause, NOT_SAVED));
    void refresh();
  };

  const toggleTool = async (host: AgentToolHost, next: boolean) => {
    setError(null);
    setSettings((current) =>
      current
        ? {
            ...current,
            inbox_tool: {
              ...current.inbox_tool,
              hosts: { ...current.inbox_tool.hosts, [host]: next },
            },
          }
        : current
    );
    try {
      const saved = await inboxApi.saveInboxTool({ [host]: next });
      patch({ inbox_tool: saved.inbox_tool });
    } catch (error_) {
      refused(error_);
    }
  };
  const toggleTailscale = async (next: boolean, replaceExposed = false) => {
    setError(null);
    setTailscaleBusy(true);
    await withCleanup(
      async () => {
        try {
          const saved = await inboxApi.saveTailscale(next, replaceExposed);
          patch({ tailscale: saved.tailscale });
        } catch (error_) {
          refused(error_);
        }
      },
      () => {
        setTailscaleBusy(false);
      }
    );
  };
  return {
    settings,
    error,
    setError,
    patch,
    refresh,
    toggleTool,
    tailscaleBusy,
    toggleTailscale,
  };
};

export type SettingsState = ReturnType<typeof useSettingsModel>;
