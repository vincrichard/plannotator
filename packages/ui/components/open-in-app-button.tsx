import type { OpenInKind } from "@plannotator/core/open-in-apps";
import { isRecord } from "@plannotator/core/project";
import { ChevronDown, Check, Copy, MoreHorizontal } from "lucide-react";
import React, { useEffect, useRef, useState } from "react";

import { runWithCleanup } from "../utils/async";
import { copyTextToClipboard } from "../utils/clipboard";
import { getLastOpenInApp, setLastOpenInApp } from "../utils/storage";
import { hasText, nonEmpty } from "../utils/values";
import { AppIcon } from "./icons/app-icon";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "./ui/dropdown-menu";

/**
 * OpenInAppButton — split button + file-actions menu.
 *
 * When the file is launchable (local session, resolvable path), the left half
 * opens it in the last-selected app and the chevron drops down the detected
 * apps (file manager, then editors, then terminals) — picking one persists it
 * AND opens immediately. The menu also carries Copy path and (review only)
 * Copy file diff.
 *
 * When launching is unavailable (remote session, or PR review with no local
 * checkout), the app actions are hidden but the copy actions remain behind a
 * `⋯` overflow button — so e.g. Copy file diff never disappears. Renders
 * nothing when there is neither an app to open nor a diff to copy.
 */

interface DetectedApp {
  id: string;
  label: string;
  kind: OpenInKind;
  icon: string;
}

interface OpenInAppButtonProps {
  filePath: string | null | undefined;
  base?: string | null;
  /** Diff/patch text for the "Copy file diff" menu action (review only). */
  diffText?: string | null;
  /**
   * When false, hide the app-launch actions (e.g. PR review with no local
   * checkout, where files aren't resolvable on disk) but keep copy actions.
   */
  canOpen?: boolean;
  /** When true, render the primary label text alongside the icon. */
  showLabel?: boolean;
  disabled?: boolean;
}

// The host app catalog is static for the session, but the all-files view
// renders one OpenInAppButton per file — so fetch /api/open-in/apps once and
// share the promise across every instance instead of N identical requests.
interface OpenInAppsResponse {
  available: boolean;
  apps: DetectedApp[];
}
let openInAppsPromise: Promise<OpenInAppsResponse> | null = null;
const loadOpenInApps = async (): Promise<OpenInAppsResponse> => {
  openInAppsPromise ??= fetchDetectedApps();
  return await openInAppsPromise;
};

export const OpenInAppButton: React.FC<OpenInAppButtonProps> = ({
  filePath,
  base,
  diffText,
  canOpen = true,
  showLabel = false,
  disabled = false,
}) => {
  const [apps, setApps] = useState<DetectedApp[] | null>(null);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [currentId, setCurrentId] = useState<string>(() => getLastOpenInApp());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const errorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const data = await loadOpenInApps();

      if (cancelled) {
        return;
      }
      setAvailable(data.available);
      setApps(data.apps);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(
    () => () => {
      if (errorTimer.current) {
        clearTimeout(errorTimer.current);
      }
    },
    []
  );

  const list = apps ?? [];
  // Apps are launchable: server says available, the surface allows it, the path
  // is resolvable, and at least one app was detected.
  const openable =
    available === true && canOpen && Boolean(filePath) && list.length > 0;

  // Nothing to do: can't open AND nothing to copy. Also preserve the
  // "hide when unavailable" behavior for surfaces whose only copy action is the
  // path (annotate in a remote session) — show the standalone menu only when
  // there's a diff to copy.
  if (!openable && !hasText(diffText)) {
    return null;
  }

  // Resolve the active app: last-used if still detected, else reveal, else first.
  const getListSomeResolvedId = () => {
    if (list.some((a) => a.id === currentId)) {
      return currentId;
    }
    if (list.some((a) => a.id === "reveal")) {
      return "reveal";
    }
    return list[0]?.id ?? "reveal";
  };
  const resolvedId = getListSomeResolvedId();
  const currentApp = list.find((a) => a.id === resolvedId) ?? list[0];

  const flashError = (msg: string) => {
    setError(msg);
    if (errorTimer.current) {
      clearTimeout(errorTimer.current);
    }
    errorTimer.current = setTimeout(() => {
      setError(null);
    }, 4000);
  };

  const open = async (appId: string) => {
    if (!hasText(filePath) || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    await runWithCleanup(
      async () => {
        try {
          const res = await fetch("/api/open-in", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ filePath, base: base ?? null, appId }),
          });
          const data: unknown = await res.json().catch(() => null);
          if (!res.ok || !isRecord(data) || !(data.ok === true)) {
            flashError(
              nonEmpty(
                isRecord(data) && typeof data.error === "string"
                  ? data.error
                  : undefined
              ) ?? "Failed to open"
            );
          }
        } catch {
          flashError("Failed to open");
        }
      },
      () => {
        setBusy(false);
      }
    );
  };

  const selectApp = (appId: string) => {
    setLastOpenInApp(appId);
    setCurrentId(appId);
    setMenuOpen(false);
    void open(appId);
  };

  const copyText = async (text: string) => {
    await copyTextToClipboard(text);
    setMenuOpen(false);
  };

  // Menu groups: file manager first, then editors, then terminals.
  const grouped = [
    list.filter((a) => a.kind === "file-manager"),
    list.filter((a) => a.kind === "editor"),
    list.filter((a) => a.kind === "terminal"),
  ].filter((g) => g.length > 0);

  const Spinner = (
    <svg className="h-3.5 w-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
      <circle
        className="opacity-25"
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="4"
      />
      <path
        className="opacity-75"
        fill="currentColor"
        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
      />
    </svg>
  );

  const isDisabled = disabled || busy;

  const renderAppControls = () => (
    <div className="flex items-center overflow-hidden rounded">
      {/* Primary: open in the current app (only when launchable). */}
      {openable && currentApp && (
        <button
          type="button"
          onClick={() => {
            void open(resolvedId);
          }}
          disabled={isDisabled}
          className={`text-muted-foreground hover:text-foreground hover:bg-muted flex items-center gap-1 py-1 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
            showLabel ? "pr-1.5 pl-2" : "px-1.5"
          }`}
          title={error ?? currentApp.label}
          aria-label={`Open in ${currentApp.label}`}
        >
          {busy ? (
            Spinner
          ) : (
            <AppIcon id={currentApp.icon} className="h-3.5 w-3.5" />
          )}
          {showLabel && (
            <span className="whitespace-nowrap">{currentApp.label}</span>
          )}
        </button>
      )}
      {/* Chevron (with primary) or standalone overflow (copy-only). */}
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              disabled={isDisabled}
              className={`text-muted-foreground hover:text-foreground hover:bg-muted flex items-center py-1 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                openable ? "border-border/50 border-l px-1" : "px-1.5"
              }`}
              title={openable ? "Open in…" : "File actions"}
              aria-label={openable ? "Choose app to open in" : "File actions"}
            />
          }
        >
          {openable ? (
            <ChevronDown className="h-3 w-3" />
          ) : (
            <MoreHorizontal className="h-3.5 w-3.5" />
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          sideOffset={6}
          className="min-w-[12rem]"
          // Don't snap focus (and its focus ring) back onto the trigger when
          // the menu closes — that left-edge bar reads as a stray artifact.
          finalFocus={false}
        >
          {openable &&
            grouped.map((group, gi) => (
              <React.Fragment key={group[0]?.kind ?? gi}>
                {gi > 0 && <DropdownMenuSeparator />}
                {group.map((app) => (
                  <DropdownMenuItem
                    key={app.id}
                    closeOnClick={false}
                    onClick={() => {
                      selectApp(app.id);
                    }}
                    className="text-xs"
                  >
                    <AppIcon id={app.icon} className="h-4 w-4" />
                    <span className="flex-1 truncate">{app.label}</span>
                    {app.id === resolvedId && (
                      <Check className="text-foreground h-3.5 w-3.5" />
                    )}
                  </DropdownMenuItem>
                ))}
              </React.Fragment>
            ))}
          {openable && (hasText(filePath) || hasText(diffText)) && (
            <DropdownMenuSeparator />
          )}
          {hasText(filePath) && (
            <DropdownMenuItem
              closeOnClick={false}
              onClick={() => {
                void copyText(filePath);
              }}
              className="text-xs"
            >
              <Copy className="h-4 w-4" />
              <span className="flex-1">Copy path</span>
            </DropdownMenuItem>
          )}
          {hasText(diffText) && (
            <DropdownMenuItem
              closeOnClick={false}
              onClick={() => {
                void copyText(diffText);
              }}
              className="text-xs"
            >
              <Copy className="h-4 w-4" />
              <span className="flex-1">Copy file diff</span>
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
  return (
    <div className="flex items-center gap-1">
      {renderAppControls()}
      {hasText(error) && (
        <output
          aria-live="polite"
          className="text-destructive max-w-[12rem] truncate text-xs"
        >
          {error}
        </output>
      )}
    </div>
  );
};

const isDetectedApp = (app: unknown): app is DetectedApp =>
  isRecord(app) &&
  typeof app.id === "string" &&
  typeof app.icon === "string" &&
  typeof app.label === "string" &&
  (app.kind === "file-manager" ||
    app.kind === "editor" ||
    app.kind === "terminal");
const fetchDetectedApps = async (): Promise<OpenInAppsResponse> => {
  try {
    const response = await fetch("/api/open-in/apps");
    const raw: unknown = await response.json();
    if (!isRecord(raw)) {
      throw new TypeError("Invalid app listing");
    }
    return {
      available: raw.available === true,
      apps: Array.isArray(raw.apps) ? raw.apps.filter(isDetectedApp) : [],
    };
  } catch {
    openInAppsPromise = null;
    return { available: false, apps: [] };
  }
};
