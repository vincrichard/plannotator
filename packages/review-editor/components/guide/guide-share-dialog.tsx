import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@plannotator/ui/components/ui/dialog";
import { Link2, Lock, Trash2 } from "lucide-react";
import React, { useMemo, useState } from "react";

import { useOnChange } from "../../hooks/use-on-change";
import { withCleanup, isRecord, runAsync, hasText } from "../../utils/values";
import { CopyButton } from "../copy-button";

/** What `/api/guide/:jobId/share-info` reports about a link that already exists. */
export interface GuideShareExisting {
  url: string;
  createdAt: string;
}

/** The one-time response of `POST /api/guide/:jobId/share`. */
export interface GuideShareCreated {
  id: string;
  url: string;
  deleteToken: string;
  bytes: number;
  /**
   * Whether the server wrote the link (and its delete token) to the saved
   * guide, so Remove link works here later. False when the guide has no
   * persisted envelope (guide history off): then only the token removes it.
   */
  recorded: boolean;
}

interface GuideShareDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /** Live guide job id or `saved:{id}`. */
  jobId: string;
  /** Size of the portable export (guide + diff), from `/export-info`. */
  bytes: number;
  /** Base URL of the share service, from `/share-info`. */
  serviceUrl: string;
  /** Link the server already remembers for this guide, if any. */
  existing: GuideShareExisting | null;
  /** Result of a Create earlier in this guide view; owned by the caller so it outlives close/reopen. */
  created: GuideShareCreated | null;
  onCreated: (share: GuideShareCreated) => void;
  onRemoved: () => void;
}

export const formatShareBytes = (bytes: number): string => {
  if (bytes >= 1_000_000) {
    return `${(bytes / 1_000_000).toFixed(1)} MB`;
  }
  if (bytes >= 1000) {
    return `${Math.round(bytes / 1000)} KB`;
  }
  return `${bytes} B`;
};

const serviceHost = (serviceUrl: string): string => {
  try {
    return new URL(serviceUrl).host;
  } catch {
    return serviceUrl;
  }
};

const parseCreated = (input: unknown): GuideShareCreated | null => {
  if (!isRecord(input)) {
    return null;
  }
  const r = input;
  if (
    typeof r.id !== "string" ||
    typeof r.url !== "string" ||
    typeof r.deleteToken !== "string"
  ) {
    return null;
  }
  return {
    id: r.id,
    url: r.url,
    deleteToken: r.deleteToken,
    bytes:
      typeof r.bytes === "number" && Number.isFinite(r.bytes) ? r.bytes : 0,
    recorded: r.recorded === true,
  };
};

/**
 * Reads the `{ error }` body the review server sends on 403/404/502 so the
 * dialog can show the server's own words; falls back to the status line.
 */
const readServerError = async (res: Response): Promise<string> => {
  try {
    const data: unknown = await res.json();
    if (isRecord(data)) {
      const message = data.error;
      if (typeof message === "string" && message.trim()) {
        return message;
      }
    }
  } catch {
    // Not JSON (or empty). The status line is the best we have.
  }
  return `Request failed (HTTP ${res.status})`;
};

const formatDate = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};

interface LinkRowProps {
  label: string;
  value: string;
  testId: string;
  mono?: boolean;
}

/** One labelled value with its own Copy button. */
const LinkRow = ({ label, value, testId, mono = true }: LinkRowProps) => (
  <div className="flex flex-col gap-1">
    <span className="text-muted-foreground/70 text-[11px] font-medium tracking-wide uppercase">
      {label}
    </span>
    <div className="border-border/60 bg-muted/30 flex items-center gap-2 rounded-md border px-2.5 py-1.5">
      <code
        className={`text-foreground min-w-0 flex-1 truncate text-[12px] ${mono ? "font-mono" : ""}`}
        title={value}
        data-testid={testId}
      >
        {value}
      </code>
      <CopyButton
        text={value}
        variant="inline"
        label="Copy"
        className="shrink-0"
      />
    </div>
  </div>
);

/**
 * "Create share link" dialog for a Guided Review. Nothing is uploaded until
 * the user clicks Create: the dialog first states exactly what goes to the
 * share service (the guide plus the diff it describes, at the size the export
 * would be) and that the upload is end-to-end encrypted by default with the
 * key carried in the link fragment. "Allow link previews" opts into storing
 * the guide unencrypted (`{ public: true }`) so the hosted page can carry a
 * title and og: tags. After Create the URL and the delete token are shown,
 * each with Copy; the token is returned by the server exactly once, so this
 * dialog is the only place it can be copied from, and the caller keeps that
 * result so a reopen shows it again instead of a second Create. When the
 * server already remembers a link for this guide the dialog shows it with
 * Remove link.
 */
export const GuideShareDialog: React.FC<GuideShareDialogProps> = ({
  isOpen,
  onClose,
  jobId,
  bytes,
  serviceUrl,
  existing,
  created,
  onCreated,
  onRemoved,
}) => {
  const [publicPreview, setPublicPreview] = useState(false);
  const [busy, setBusy] = useState<"create" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const encoded = encodeURIComponent(jobId);
  // An existing link names its own host (it may have been created against a
  // different share URL than the one configured now); a new upload goes to
  // the configured one.
  const host = serviceHost(existing && !created ? existing.url : serviceUrl);

  useOnChange(
    useMemo(() => [isOpen, created], [isOpen, created]),
    () => {
      if (!isOpen) {
        return;
      }
      setBusy(null);
      setError(null);
      // The checkbox describes the link once created, so it only resets with the form.
      if (!created) {
        setPublicPreview(false);
      }
    }
  );

  const handleCreate = async () => {
    if (busy) {
      return;
    }
    setBusy("create");
    setError(null);
    await withCleanup(
      async () => {
        try {
          const res = await fetch(`/api/guide/${encoded}/share`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(publicPreview ? { public: true } : {}),
          });
          if (!res.ok) {
            setError(await readServerError(res));
            return;
          }
          const share = parseCreated(await res.json().catch(() => null));
          if (!share) {
            setError("The server returned an unexpected response.");
            return;
          }
          onCreated(share);
        } catch (error_) {
          setError(
            error_ instanceof Error && error_.message
              ? error_.message
              : "Could not reach the review server."
          );
        }
      },
      () => {
        setBusy(null);
      }
    );
  };

  const handleRemove = async () => {
    if (busy) {
      return;
    }
    setBusy("remove");
    setError(null);
    await withCleanup(
      async () => {
        try {
          const res = await fetch(`/api/guide/${encoded}/share`, {
            method: "DELETE",
          });
          if (!res.ok) {
            setError(await readServerError(res));
            return;
          }
          onRemoved();
        } catch (error_) {
          setError(
            error_ instanceof Error && error_.message
              ? error_.message
              : "Could not reach the review server."
          );
        }
      },
      () => {
        setBusy(null);
      }
    );
  };

  const showExisting = !created && existing !== null;

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !busy) {
          onClose();
        }
      }}
    >
      <DialogContent
        backdropClassName="bg-background/80 backdrop-blur-sm"
        className="bg-card text-foreground max-w-md rounded-xl p-0 shadow-2xl transition-none"
        data-testid="guide-share-dialog"
      >
        <div className="min-h-0 overflow-y-auto p-5 sm:p-6">
          <div className="mb-3 flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="border-primary/25 bg-primary/10 text-primary grid h-8 w-8 shrink-0 place-items-center rounded-lg border"
            >
              <Link2 size={15} />
            </span>
            <DialogTitle className="tracking-normal">
              {(() => {
                if (created) {
                  return "Share link created";
                }

                if (showExisting) {
                  return "Share link";
                }

                return "Create share link";
              })()}
            </DialogTitle>
          </div>

          {(() => {
            if (created) {
              return (
                <div className="flex flex-col gap-4">
                  <DialogDescription>
                    Anyone with this link can open the guide.{" "}
                    {publicPreview
                      ? "The guide is stored unencrypted so link previews can show its title."
                      : "The key that opens it is the part after # and never leaves this link."}
                  </DialogDescription>
                  <LinkRow
                    label="Link"
                    value={created.url}
                    testId="guide-share-url"
                  />
                  <LinkRow
                    label="Delete token"
                    value={created.deleteToken}
                    testId="guide-share-delete-token"
                  />
                  <p className="text-muted-foreground text-xs leading-relaxed">
                    Keep the delete token somewhere safe: it is shown only this
                    once, and it is what removes the link later.{" "}
                    {created.recorded ? (
                      <>
                        Use Remove link here while this Plannotator remembers
                        it, or{" "}
                        <code className="font-mono text-[11px]">
                          plannotator guide unshare {created.id} --token …
                        </code>{" "}
                        anywhere.
                      </>
                    ) : (
                      <>
                        This guide is not saved locally, so{" "}
                        <code className="font-mono text-[11px]">
                          plannotator guide unshare {created.id} --token …
                        </code>{" "}
                        is the only way to remove it.
                      </>
                    )}
                  </p>
                </div>
              );
            }

            if (showExisting) {
              return (
                <div className="flex flex-col gap-4">
                  <DialogDescription>
                    This guide already has a share link, created{" "}
                    {formatDate(existing.createdAt)}. Removing it deletes the
                    upload from {host}; the link stops working right away.
                  </DialogDescription>
                  <LinkRow
                    label="Link"
                    value={existing.url}
                    testId="guide-share-url"
                  />
                </div>
              );
            }

            return (
              <div className="flex flex-col gap-4">
                <DialogDescription>
                  This uploads the guide and the diff it describes (
                  {formatShareBytes(bytes)}) to {host}. Anyone with the link can
                  open it, without Plannotator.
                </DialogDescription>
                <div className="border-border bg-muted/25 flex items-start gap-2.5 rounded-lg border p-3">
                  <Lock
                    size={14}
                    className="text-muted-foreground mt-0.5 shrink-0"
                    aria-hidden="true"
                  />
                  <p className="text-muted-foreground text-xs leading-relaxed">
                    <span className="text-foreground font-medium">
                      End-to-end encrypted:
                    </span>{" "}
                    {host} never sees the code. The key is in the link, after
                    the #, and is not sent to the server.
                  </p>
                </div>
                <label className="text-muted-foreground flex cursor-pointer items-start gap-2 text-sm select-none">
                  <input
                    type="checkbox"
                    checked={publicPreview}
                    onChange={(e) => {
                      setPublicPreview(e.target.checked);
                    }}
                    className="border-border mt-0.5 rounded"
                    data-testid="guide-share-public"
                  />
                  <span>
                    Allow link previews
                    <span className="text-muted-foreground/80 block text-xs">
                      Stores the guide unencrypted so chat apps can show its
                      title.
                    </span>
                  </span>
                </label>
              </div>
            );
          })()}

          {hasText(error) && (
            <p
              role="alert"
              className="border-destructive/30 bg-destructive/10 text-destructive mt-4 rounded-md border px-3 py-2 text-xs"
              data-testid="guide-share-error"
            >
              {error}
            </p>
          )}

          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              data-pn-touch-target
              onClick={onClose}
              disabled={busy !== null}
              className="bg-muted text-muted-foreground hover:bg-muted/80 rounded-md px-4 py-2 text-sm font-medium transition-colors disabled:opacity-50"
            >
              {created || showExisting ? "Close" : "Cancel"}
            </button>
            {(showExisting || created?.recorded === true) && (
              <button
                type="button"
                data-pn-touch-target
                onClick={runAsync(handleRemove)}
                disabled={busy !== null}
                className="border-destructive/40 text-destructive hover:bg-destructive/10 inline-flex items-center gap-1.5 rounded-md border px-4 py-2 text-sm font-medium transition-colors disabled:opacity-50"
                data-testid="guide-share-remove"
              >
                <Trash2 size={13} />
                {busy === "remove" ? "Removing…" : "Remove link"}
              </button>
            )}
            {!created && !showExisting && (
              <button
                type="button"
                data-pn-touch-target
                onClick={runAsync(handleCreate)}
                disabled={busy !== null}
                className="bg-primary text-primary-foreground rounded-md px-4 py-2 text-sm font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
                data-testid="guide-share-create"
              >
                {busy === "create" ? "Uploading…" : "Create"}
              </button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
