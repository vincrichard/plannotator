import { isRecord } from "@plannotator/core/project";
import React, { useState } from "react";

import { useChanged } from "../hooks/use-changed";
/**
 * Export Modal with tabs for Share, Annotations, and Notes
 *
 * Share tab (default): Shows shareable URL with copy button
 * Annotations tab: Shows human-readable annotations output with copy/download
 * Notes tab: Save plan to Obsidian/Bear without approving
 */
import { getBearSettings } from "../utils/bear";
import { copyTextToClipboard } from "../utils/clipboard";
import { getObsidianSettings, getEffectiveVaultPath } from "../utils/obsidian";
import { getOctarineSettings } from "../utils/octarine";
import { wrapFeedbackForAgent } from "../utils/parser";
import type { CallbackResult } from "../utils/values";
import { nonEmpty, hasText } from "../utils/values";
import { OverlayScrollArea } from "./overlay-scroll-area";

/** POST body shape sent to the notes endpoint (mirrors what the Notes tab builds today). */
interface SaveToNotesPayload {
  obsidian?: object;
  bear?: object;
  octarine?: object;
}

/** Parsed response from the notes endpoint. */
interface SaveToNotesResult {
  results?: Record<string, { success?: boolean; error?: string | undefined }>;
}

/** Default save-to-notes wire: today's literal POST to /api/save-notes. */
const defaultSaveToNotes = async (
  body: SaveToNotesPayload
): Promise<SaveToNotesResult> => {
  const res = await fetch("/api/save-notes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload: unknown = await res.json();
  if (!isRecord(payload) || !isRecord(payload.results)) {
    return {};
  }
  const results = Object.fromEntries(
    Object.entries(payload.results).flatMap(([key, value]) =>
      isRecord(value)
        ? [
            [
              key,
              {
                success: value.success === true,
                error:
                  typeof value.error === "string" ? value.error : undefined,
              },
            ],
          ]
        : []
    )
  );
  return { results };
};

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  shareUrl: string;
  shareUrlSize: string;
  /** Short share URL from the paste service (empty string when unavailable) */
  shortShareUrl?: string | undefined;
  /** Whether the short URL is currently being generated */
  isGeneratingShortUrl?: boolean | undefined;
  /** Error from the last short URL generation attempt (empty string = no error) */
  shortUrlError?: string | undefined;
  /** Generate a short URL on demand (user clicks "Create short link") */
  onGenerateShortUrl?: (() => CallbackResult<Promise<unknown>>) | undefined;
  annotationsOutput: string;
  annotationCount: number;
  taterSprite?: React.ReactNode | undefined;
  sharingEnabled?: boolean | undefined;
  markdown?: string | undefined;
  isApiMode?: boolean | undefined;
  initialTab?: Tab | undefined;
  /** Override the save-to-notes wire. Default: POST /api/save-notes (today's behavior). */
  onSaveToNotes?:
    | ((payload: SaveToNotesPayload) => Promise<SaveToNotesResult>)
    | undefined;
  /**
   * Wrap the annotations output for the clipboard Copy button. Annotate
   * sessions pass a mode-aware wrapper so Copy matches Send Feedback instead
   * of the plan-deny framing (#1107). Default: plan-deny wrap (today's
   * plan-review behavior).
   */
  wrapCopiedAnnotations?: ((feedback: string) => string) | undefined;
}

type Tab = "share" | "annotations" | "notes";

type SaveTarget = "obsidian" | "bear" | "octarine";
type SaveStatus = "idle" | "saving" | "success" | "error";

export const ExportModal: React.FC<ExportModalProps> = ({
  isOpen,
  onClose,
  shareUrl,
  shareUrlSize,
  shortShareUrl = "",
  isGeneratingShortUrl = false,
  shortUrlError = "",
  onGenerateShortUrl,
  annotationsOutput,
  annotationCount,
  taterSprite,
  sharingEnabled = true,
  markdown,
  isApiMode = false,
  initialTab,
  onSaveToNotes = defaultSaveToNotes,
  wrapCopiedAnnotations = wrapFeedbackForAgent,
}) => {
  const fieldId = React.useId();

  const defaultTab =
    nonEmpty(initialTab) ?? (sharingEnabled ? "share" : "annotations");
  const [activeTab, setActiveTab] = useState<Tab>(defaultTab);
  const [copied, setCopied] = useState<
    "short" | "full" | "annotations" | false
  >(false);
  const [saveStatus, setSaveStatus] = useState<Record<SaveTarget, SaveStatus>>({
    obsidian: "idle",
    bear: "idle",
    octarine: "idle",
  });
  const [saveErrors, setSaveErrors] = useState<Record<string, string>>({});

  // Reset tab when modal opens
  if (useChanged(isOpen, initialTab, sharingEnabled) && isOpen) {
    setActiveTab(defaultTab);
  }

  // Reset save status when modal opens
  if (useChanged(isOpen) && isOpen) {
    setSaveStatus({ obsidian: "idle", bear: "idle", octarine: "idle" });
    setSaveErrors({});
  }

  if (!isOpen) {
    return null;
  }

  const showNotesTab = isApiMode && Boolean(markdown);
  const obsidianSettings = getObsidianSettings();
  const bearSettings = getBearSettings();
  const octarineSettings = getOctarineSettings();
  const effectiveVaultPath = getEffectiveVaultPath(obsidianSettings);
  const isObsidianReady =
    obsidianSettings.enabled && effectiveVaultPath.trim().length > 0;
  const isBearReady = bearSettings.enabled;
  const isOctarineReady =
    octarineSettings.enabled && octarineSettings.workspace.trim().length > 0;

  const handleCopy = async (
    text: string,
    which: "short" | "full" | "annotations"
  ) => {
    if (await copyTextToClipboard(text)) {
      setCopied(which);
      setTimeout(() => {
        setCopied(false);
      }, 2000);
    } else {
      console.error("Failed to copy");
    }
  };

  const handleCopyAnnotations = async () => {
    await handleCopy(wrapCopiedAnnotations(annotationsOutput), "annotations");
  };

  // Warn when the hash URL may be too long for messaging apps
  const urlIsLarge = shareUrl.length > 2048;
  // Hash-based sharing unavailable (e.g. HTML render mode) — show only short link
  const hashUnavailable = !shareUrl && !!onGenerateShortUrl;

  const handleDownloadAnnotations = () => {
    const blob = new Blob([annotationsOutput], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "annotations.md";
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSaveToNotes = async (target: SaveTarget) => {
    if (!hasText(markdown)) {
      return;
    }

    setSaveStatus((prev) => ({ ...prev, [target]: "saving" }));
    setSaveErrors((prev) => {
      const next = { ...prev };
      Reflect.deleteProperty(next, target);
      return next;
    });

    const body: { obsidian?: object; bear?: object; octarine?: object } = {};

    if (target === "obsidian") {
      body.obsidian = {
        vaultPath: effectiveVaultPath,
        folder: obsidianSettings.folder || "plannotator",
        plan: markdown,
        ...(hasText(obsidianSettings.filenameFormat) && {
          filenameFormat: obsidianSettings.filenameFormat,
        }),
        ...(obsidianSettings.filenameSeparator &&
          obsidianSettings.filenameSeparator !== "space" && {
            filenameSeparator: obsidianSettings.filenameSeparator,
          }),
      };
    }
    if (target === "bear") {
      body.bear = { plan: markdown };
    }
    if (target === "octarine") {
      body.octarine = {
        plan: markdown,
        workspace: octarineSettings.workspace,
        folder: octarineSettings.folder || "plannotator",
      };
    }

    try {
      const data = await onSaveToNotes(body);
      const result = data.results?.[target];

      if (result?.success === true) {
        setSaveStatus((prev) => ({ ...prev, [target]: "success" }));
      } else {
        setSaveStatus((prev) => ({ ...prev, [target]: "error" }));
        setSaveErrors((prev) => ({
          ...prev,
          [target]: nonEmpty(result?.error) ?? "Save failed",
        }));
      }
    } catch {
      setSaveStatus((prev) => ({ ...prev, [target]: "error" }));
      setSaveErrors((prev) => ({ ...prev, [target]: "Save failed" }));
    }
  };

  const handleSaveAll = async () => {
    const targets: SaveTarget[] = [];
    if (isObsidianReady) {
      targets.push("obsidian");
    }
    if (isBearReady) {
      targets.push("bear");
    }
    if (isOctarineReady) {
      targets.push("octarine");
    }
    await Promise.all(
      targets.map(async (t) => {
        await handleSaveToNotes(t);
      })
    );
  };

  const readyCount = [isObsidianReady, isBearReady, isOctarineReady].filter(
    Boolean
  ).length;

  // Determine which tabs to show
  const showTabs = sharingEnabled || showNotesTab;

  const renderSaveStatusContent = () => {
    if (saveStatus.obsidian === "saving") {
      return "Saving...";
    }
    if (saveStatus.obsidian === "success") {
      return "Saved";
    }
    if (saveStatus.obsidian === "error") {
      return "Failed";
    }
    return "Save";
  };
  const renderActiveTab = () => {
    if (activeTab === "share" && sharingEnabled) {
      const renderFullLink = () =>
        !hashUnavailable && (
          <div>
            <label className="text-muted-foreground mb-2 block text-xs font-medium">
              {shortShareUrl ? "Full URL (backup)" : "Shareable URL"}
            </label>
            <div className="group relative">
              <textarea
                readOnly
                value={shareUrl}
                className="bg-muted focus:ring-accent/50 h-24 w-full resize-none rounded-lg p-3 pr-20 font-mono text-xs focus:ring-2 focus:outline-none"
                onClick={(e) => {
                  e.currentTarget.select();
                }}
              />
              <button
                type="button"
                onClick={() => {
                  void handleCopy(shareUrl, "full");
                }}
                className="bg-background/80 hover:bg-background border-border/50 absolute top-2 right-2 flex items-center gap-1 rounded border px-2 py-1 text-xs font-medium transition-colors"
              >
                {copied === "full" ? (
                  <>
                    <svg
                      className="h-3 w-3"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth={2}
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M5 13l4 4L19 7"
                      />
                    </svg>
                    Copied
                  </>
                ) : (
                  <>
                    <svg
                      className="h-3 w-3"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth={2}
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                      />
                    </svg>
                    Copy
                  </>
                )}
              </button>
              <div className="text-muted-foreground bg-muted absolute right-2 bottom-2 rounded px-1.5 py-0.5 text-[10px]">
                {shareUrlSize}
              </div>
            </div>
            {!shortShareUrl && !isGeneratingShortUrl && !urlIsLarge && (
              <p className="text-muted-foreground mt-1 text-[10px]">
                Shared content is compressed, not encrypted, in the URL
                fragment. The portal request does not include that fragment.
              </p>
            )}
          </div>
        );
      const renderShortLink = () => {
        if (shortShareUrl) {
          return (
            <div>
              <label
                htmlFor={`${fieldId}-share-link`}
                className="text-muted-foreground mb-2 block text-xs font-medium"
              >
                Share Link
              </label>
              <div className="group relative">
                <input
                  id={`${fieldId}-share-link`}
                  readOnly
                  value={shortShareUrl}
                  className="bg-muted focus:ring-accent/50 w-full rounded-lg p-3 pr-20 font-mono text-xs focus:ring-2 focus:outline-none"
                  onClick={(e) => {
                    e.currentTarget.select();
                  }}
                />
                <button
                  type="button"
                  onClick={() => {
                    void handleCopy(shortShareUrl, "short");
                  }}
                  className="bg-background/80 hover:bg-background border-border/50 absolute top-1.5 right-2 flex items-center gap-1 rounded border px-2 py-1 text-xs font-medium transition-colors"
                >
                  {copied === "short" ? (
                    <>
                      <svg
                        className="h-3 w-3"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        strokeWidth={2}
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M5 13l4 4L19 7"
                        />
                      </svg>
                      Copied
                    </>
                  ) : (
                    <>
                      <svg
                        className="h-3 w-3"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        strokeWidth={2}
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                        />
                      </svg>
                      Copy
                    </>
                  )}
                </button>
              </div>
              <p className="text-muted-foreground mt-1 text-[10px]">
                Encrypted short link. The browser uploads AES-256-GCM
                ciphertext; the decryption key stays in the URL fragment.
              </p>
            </div>
          );
        }
        if (isGeneratingShortUrl) {
          return (
            <div className="text-muted-foreground bg-muted flex items-center gap-2 rounded-lg p-3 text-xs">
              <svg
                className="h-3 w-3 animate-spin"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path d="M12 2v4m0 12v4m-7.07-3.93l2.83-2.83m8.48-8.48l2.83-2.83M2 12h4m12 0h4m-3.93 7.07l-2.83-2.83M7.76 7.76L4.93 4.93" />
              </svg>
              Generating short link...
            </div>
          );
        }
        if (onGenerateShortUrl) {
          return (
            <div
              className={`rounded-lg border p-3 ${
                urlIsLarge
                  ? "border-amber-500/20 bg-amber-500/10"
                  : "bg-muted/50 border-border"
              }`}
            >
              {urlIsLarge && (
                <p className="mb-2 text-xs text-amber-600 dark:text-amber-400">
                  This URL may be too long for some messaging apps.
                </p>
              )}
              <button
                type="button"
                onClick={() => {
                  void onGenerateShortUrl();
                }}
                className="bg-primary text-primary-foreground rounded-md px-3 py-1.5 text-xs font-medium transition-opacity hover:opacity-90"
              >
                Create short link
              </button>
              {shortUrlError && (
                <p className="mt-1 text-[10px] text-amber-500">
                  ({shortUrlError})
                </p>
              )}
            </div>
          );
        }
        return null;
      };
      return (
        <div className="space-y-4">
          {/* Short URL — primary copy target when available */}
          {renderShortLink()}

          {/* Full hash URL — hidden when hash-based sharing is unavailable (HTML mode) */}
          {renderFullLink()}

          <p className="text-muted-foreground text-xs">
            Anyone with the full link can view the shared content, including
            services used to send the link. Hosted short-link ciphertext expires
            after 7 days.
          </p>
        </div>
      );
    }
    if (activeTab === "notes" && showNotesTab) {
      const renderBearSettings = () => {
        const getBearColor = () => {
          if (saveStatus.bear === "success") {
            return "bg-success/15 text-success";
          }
          if (saveStatus.bear === "error") {
            return "bg-destructive/15 text-destructive";
          }
          if (saveStatus.bear === "saving") {
            return "bg-muted text-muted-foreground opacity-50";
          }
          return "bg-primary text-primary-foreground hover:opacity-90";
        };
        const getBearLabel = () => {
          if (saveStatus.bear === "saving") {
            return "Saving...";
          }
          if (saveStatus.bear === "success") {
            return "Saved";
          }
          if (saveStatus.bear === "error") {
            return "Failed";
          }
          return "Save";
        };
        return (
          <div className="border-border space-y-2 rounded-lg border p-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span
                  className={`h-2 w-2 rounded-full ${isBearReady ? "bg-success" : "bg-muted-foreground/30"}`}
                />
                <span className="text-sm font-medium">Bear</span>
              </div>
              {isBearReady ? (
                <button
                  type="button"
                  onClick={() => {
                    void handleSaveToNotes("bear");
                  }}
                  disabled={saveStatus.bear === "saving"}
                  className={`rounded-md px-3 py-1 text-xs font-medium transition-all ${getBearColor()}`}
                >
                  {getBearLabel()}
                </button>
              ) : (
                <span className="text-muted-foreground text-xs">
                  Not configured
                </span>
              )}
            </div>
            {!isBearReady && (
              <div className="text-muted-foreground/70 text-[10px]">
                Enable in Settings &gt; Saving &gt; Bear
              </div>
            )}
            {hasText(saveErrors.bear) && (
              <div className="text-destructive text-[10px]">
                {saveErrors.bear}
              </div>
            )}
          </div>
        );
      };
      const renderObsidianSettings = () => {
        const getObsidianColor = () => {
          if (saveStatus.obsidian === "success") {
            return "bg-success/15 text-success";
          }
          if (saveStatus.obsidian === "error") {
            return "bg-destructive/15 text-destructive";
          }
          if (saveStatus.obsidian === "saving") {
            return "bg-muted text-muted-foreground opacity-50";
          }
          return "bg-primary text-primary-foreground hover:opacity-90";
        };
        return (
          <div className="border-border space-y-2 rounded-lg border p-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span
                  className={`h-2 w-2 rounded-full ${isObsidianReady ? "bg-success" : "bg-muted-foreground/30"}`}
                />
                <span className="text-sm font-medium">Obsidian</span>
              </div>
              {isObsidianReady ? (
                <button
                  type="button"
                  onClick={() => {
                    void handleSaveToNotes("obsidian");
                  }}
                  disabled={saveStatus.obsidian === "saving"}
                  className={`rounded-md px-3 py-1 text-xs font-medium transition-all ${getObsidianColor()}`}
                >
                  {renderSaveStatusContent()}
                </button>
              ) : (
                <span className="text-muted-foreground text-xs">
                  Not configured
                </span>
              )}
            </div>
            {isObsidianReady && (
              <div className="text-muted-foreground/70 text-[10px]">
                {effectiveVaultPath}/{obsidianSettings.folder || "plannotator"}/
              </div>
            )}
            {!isObsidianReady && (
              <div className="text-muted-foreground/70 text-[10px]">
                Enable in Settings &gt; Saving &gt; Obsidian
              </div>
            )}
            {hasText(saveErrors.obsidian) && (
              <div className="text-destructive text-[10px]">
                {saveErrors.obsidian}
              </div>
            )}
          </div>
        );
      };
      const getOctarineLabel = () => {
        if (saveStatus.octarine === "saving") {
          return "Saving...";
        }
        if (saveStatus.octarine === "success") {
          return "Saved";
        }
        if (saveStatus.octarine === "error") {
          return "Failed";
        }
        return "Save";
      };
      const getOctarineColor = () => {
        if (saveStatus.octarine === "success") {
          return "bg-success/15 text-success";
        }
        if (saveStatus.octarine === "error") {
          return "bg-destructive/15 text-destructive";
        }
        if (saveStatus.octarine === "saving") {
          return "bg-muted text-muted-foreground opacity-50";
        }
        return "bg-primary text-primary-foreground hover:opacity-90";
      };
      return (
        <div className="space-y-4">
          <p className="text-muted-foreground text-xs">
            Save this plan to your notes app without approving or denying.
          </p>

          {/* Obsidian */}
          {renderObsidianSettings()}

          {/* Bear */}
          {renderBearSettings()}

          {/* Octarine */}
          <div className="border-border space-y-2 rounded-lg border p-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span
                  className={`h-2 w-2 rounded-full ${isOctarineReady ? "bg-success" : "bg-muted-foreground/30"}`}
                />
                <span className="text-sm font-medium">Octarine</span>
              </div>
              {isOctarineReady ? (
                <button
                  type="button"
                  onClick={() => {
                    void handleSaveToNotes("octarine");
                  }}
                  disabled={saveStatus.octarine === "saving"}
                  className={`rounded-md px-3 py-1 text-xs font-medium transition-all ${getOctarineColor()}`}
                >
                  {getOctarineLabel()}
                </button>
              ) : (
                <span className="text-muted-foreground text-xs">
                  Not configured
                </span>
              )}
            </div>
            {isOctarineReady && (
              <div className="text-muted-foreground/70 text-[10px]">
                {octarineSettings.workspace} /{" "}
                {octarineSettings.folder || "plannotator"}/
              </div>
            )}
            {!isOctarineReady && (
              <div className="text-muted-foreground/70 text-[10px]">
                Enable in Settings &gt; Saving &gt; Octarine
              </div>
            )}
            {hasText(saveErrors.octarine) && (
              <div className="text-destructive text-[10px]">
                {saveErrors.octarine}
              </div>
            )}
          </div>

          {/* Save All button */}
          {readyCount >= 2 && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  void handleSaveAll();
                }}
                disabled={
                  saveStatus.obsidian === "saving" ||
                  saveStatus.bear === "saving" ||
                  saveStatus.octarine === "saving"
                }
                className="bg-primary text-primary-foreground rounded-md px-3 py-1.5 text-xs font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                Save All
              </button>
            </div>
          )}
        </div>
      );
    }
    return (
      <pre className="bg-muted overflow-x-auto rounded-lg p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap">
        {annotationsOutput}
      </pre>
    );
  };
  const renderModal = () => (
    <div
      role="presentation"
      className="bg-card border-border relative flex max-h-[80vh] w-full max-w-2xl flex-col rounded-xl border shadow-2xl"
      onClick={(e) => {
        e.stopPropagation();
      }}
    >
      {taterSprite}

      {/* Header */}
      <div className="border-border border-b p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">Export</h3>
          <div className="flex items-center gap-3">
            <span className="text-muted-foreground text-xs">
              {annotationCount} annotation{annotationCount === 1 ? "" : "s"}
            </span>
            <button
              aria-label="Close export dialog"
              type="button"
              onClick={onClose}
              className="hover:bg-muted text-muted-foreground hover:text-foreground rounded-md p-1.5 transition-colors"
            >
              <svg
                className="h-4 w-4"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </button>
          </div>
        </div>
      </div>

      {/* Body */}
      <OverlayScrollArea className="min-h-0 flex-1">
        <div className="p-4">
          {/* Tabs */}
          {showTabs && (
            <div className="bg-muted mb-4 flex gap-1 rounded-lg p-1">
              {sharingEnabled && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab("share");
                  }}
                  className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                    activeTab === "share"
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  Share
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setActiveTab("annotations");
                }}
                className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === "annotations"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Annotations
              </button>
              {showNotesTab && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab("notes");
                  }}
                  className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                    activeTab === "notes"
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  Notes
                </button>
              )}
            </div>
          )}

          {/* Tab content */}
          {renderActiveTab()}
        </div>
      </OverlayScrollArea>

      {/* Footer actions - only show for Annotations tab */}
      {activeTab === "annotations" && (
        <div className="border-border flex justify-end gap-2 border-t p-4">
          <button
            type="button"
            onClick={() => {
              void handleCopyAnnotations();
            }}
            className="bg-muted hover:bg-muted/80 rounded-md px-3 py-1.5 text-xs font-medium transition-colors"
          >
            {copied === "annotations" ? "Copied!" : "Copy"}
          </button>
          <button
            type="button"
            onClick={handleDownloadAnnotations}
            className="bg-primary text-primary-foreground rounded-md px-3 py-1.5 text-xs font-medium transition-opacity hover:opacity-90"
          >
            Download Annotations
          </button>
        </div>
      )}
    </div>
  );
  return (
    <div className="bg-background/80 fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm">
      {renderModal()}
    </div>
  );
};
