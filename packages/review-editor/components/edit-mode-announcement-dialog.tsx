import { TextShimmer } from "@plannotator/ui/components/text-shimmer";
import { Ban, MessageSquarePlus, Pencil, Send } from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useOnChange } from "../hooks/use-on-change";
import { noop, hasText } from "../utils/values";
import {
  EDIT_MODE_DEMO_POSTER_SRC,
  EDIT_MODE_DEMO_VIDEO_SRC,
} from "./edit-mode-demo-media";

/**
 * One-time Edit Mode (edit-to-suggest) announcement. Same big-format shell as
 * LookAndFeelAnnouncementDialog, with the Vim-announcement ask: introduce the
 * feature and let the user turn the real setting on now or keep it off.
 * Either action marks the announcement seen; the App owns both callbacks.
 *
 * LAST in the first-run dialog chain (guide intro, look-and-feel, review
 * setup, analysis chooser, then this). The App gates rendering through
 * editModeAnnouncementCanShow so the chain dialogs never stack.
 */

interface EditModeAnnouncementDialogProps {
  readonly isOpen: boolean;
  /** Persist editSuggestions=true and mark seen. */
  readonly onEnable: () => void;
  /** Just mark seen. Also wired to Escape. */
  readonly onDismiss: () => void;
  /** Test seam; defaults to the build-time inlined recording (or null). */
  readonly demoVideoSrc?: string | null;
  /** Test seam; defaults to the build-time inlined poster still. */
  readonly demoPosterSrc?: string;
}

interface FactRowProps {
  readonly icon: React.ReactNode;
  readonly title: string;
  readonly description: string;
}

const FactRow = ({ icon, title, description }: FactRowProps) => (
  <div className="border-border bg-muted/25 flex items-start gap-3 rounded-xl border p-3.5">
    <span
      aria-hidden="true"
      className="border-primary/25 bg-primary/10 text-primary mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg border"
    >
      {icon}
    </span>
    <span className="min-w-0 flex-1">
      <span className="text-foreground block text-sm font-semibold">
        {title}
      </span>
      <span className="text-muted-foreground mt-0.5 block text-xs leading-relaxed">
        {description}
      </span>
    </span>
  </div>
);

/**
 * Static stand-in for the screen recording: a mock split of the all-files
 * diff mid-edit, with the resulting suggestion comment underneath. Replaced
 * wholesale by the <video> once EDIT_MODE_DEMO_VIDEO_SRC is set.
 */
const EditModeDemoPlaceholder = () => (
  <div
    data-edit-mode-demo-placeholder
    className="border-border bg-muted/20 flex h-full min-h-[300px] flex-col overflow-hidden rounded-xl border"
    aria-hidden="true"
  >
    {/* Mock file header with the Edit entry + session strip */}
    <div className="border-border bg-muted/40 flex items-center gap-2 border-b px-3.5 py-2">
      <span className="text-foreground/80 font-mono text-[11px] font-medium">
        src/retry.ts
      </span>
      <span className="border-border bg-background/70 text-muted-foreground ml-auto inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium">
        <Pencil className="h-2.5 w-2.5" />
        Edit
      </span>
    </div>
    <div className="border-warning/25 bg-warning/10 flex items-center gap-2 border-b px-3.5 py-1">
      <span className="text-warning text-[10px] font-semibold">Editing</span>
      <span className="border-border/60 text-muted-foreground/70 rounded border px-1 py-px text-[8px] font-medium tracking-wide uppercase">
        Experimental
      </span>
      <span className="text-muted-foreground text-[10px]">1 change</span>
    </div>

    {/* Mock diff lines with an in-place edit */}
    <div className="flex-1 space-y-px px-3.5 py-3 font-mono text-[11px] leading-5">
      <div className="text-muted-foreground/70">
        <span className="text-muted-foreground/40 mr-3 select-none">41</span>
        {"export function retry(fn, attempts) {"}
      </div>
      <div className="bg-destructive/10 text-destructive/90 decoration-destructive/50 rounded line-through">
        <span className="text-muted-foreground/40 mr-3 select-none">42</span>
        {"  const delay = 1000;"}
      </div>
      <div className="bg-success/10 text-success rounded">
        <span className="text-muted-foreground/40 mr-3 select-none">42</span>
        {"  const delay = baseDelay * 2 ** attempt;"}
        <span className="bg-foreground ml-0.5 inline-block h-3.5 w-px animate-pulse align-middle" />
      </div>
      <div className="text-muted-foreground/70">
        <span className="text-muted-foreground/40 mr-3 select-none">43</span>
        {"  return schedule(fn, delay);"}
      </div>
    </div>

    {/* The resulting suggestion comment */}
    <div className="border-border bg-background/60 border-t px-3.5 py-3">
      <div className="border-primary/25 bg-primary/[0.06] rounded-lg border p-2.5">
        <div className="text-primary flex items-center gap-1.5 text-[10px] font-semibold tracking-wide uppercase">
          <MessageSquarePlus className="h-3 w-3" />
          Suggestion
        </div>
        <div className="text-muted-foreground mt-1 font-mono text-[10px] leading-4">
          <span className="text-destructive/80 block">
            - const delay = 1000;
          </span>
          <span className="text-success block">
            + const delay = baseDelay * 2 ** attempt;
          </span>
        </div>
      </div>
    </div>
  </div>
);

export const EditModeAnnouncementDialog = ({
  isOpen,
  onEnable,
  onDismiss,
  demoVideoSrc = EDIT_MODE_DEMO_VIDEO_SRC,
  demoPosterSrc = EDIT_MODE_DEMO_POSTER_SRC,
}: EditModeAnnouncementDialogProps) => {
  const primaryActionRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onDismissRef = useRef(onDismiss);
  const [enableChoice, setEnableChoice] = useState(false);

  useEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);

  useOnChange(isOpen, () => {
    if (!isOpen) {
      return noop;
    }

    // A reopened dialog must not remember a previously flipped switch.
    setEnableChoice(false);
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    primaryActionRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onDismissRef.current();
        return;
      }
      if (event.key !== "Tab") {
        return;
      }

      const dialog = document.querySelector<HTMLElement>(
        "[data-edit-mode-announcement-dialog]"
      );
      const focusable = [
        ...(dialog?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
        ) ?? []),
      ];
      if (focusable.length === 0) {
        return;
      }

      const [first] = focusable;
      const last = focusable.at(-1);
      if (!first || !last) {
        return;
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      previousFocusRef.current?.focus();
      previousFocusRef.current = null;
    };
  });

  if (!isOpen) {
    return null;
  }

  return createPortal(
    <div className="bg-background/90 fixed inset-0 z-[100] flex items-center justify-center p-4 backdrop-blur-sm">
      <dialog
        open
        data-edit-mode-announcement-dialog

        aria-modal="true"
        aria-labelledby="edit-mode-announcement-title"
        aria-describedby="edit-mode-announcement-description"
        className="border-border bg-card flex max-h-[calc(100dvh-2rem)] w-full max-w-5xl flex-col overflow-hidden rounded-xl border shadow-2xl"
      >
        <header className="border-border border-b px-7 py-6">
          <span className="border-primary/25 bg-primary/10 text-primary inline-flex items-center rounded-full border px-2.5 py-1 text-[10px] font-semibold tracking-[0.13em] uppercase">
            New · Experimental
          </span>
          <h2
            id="edit-mode-announcement-title"
            className="mt-3 text-2xl font-semibold tracking-tight"
          >
            Edit code to suggest
          </h2>
          <p
            id="edit-mode-announcement-description"
            className="text-muted-foreground mt-1.5 max-w-3xl text-sm leading-relaxed"
          >
            A new way to give review feedback: make the change you want to see,
            right in the diff. It is experimental and off by default. Turn it on
            with the switch below, or leave it off, and nothing else changes.
          </p>
        </header>

        <div className="grid min-h-0 flex-1 grid-cols-[1.1fr_1fr] gap-6 overflow-y-auto px-7 py-6 max-[820px]:grid-cols-1">
          <section aria-label="Edit Mode demo" className="min-h-[300px]">
            {hasText(demoVideoSrc) ? (
              <video
                src={demoVideoSrc}
                poster={demoPosterSrc}
                autoPlay
                loop
                muted
                playsInline
                aria-hidden="true"
                // Recording is 1100x700; matching the aspect ratio means no
                // cropping and no letterboxing inside the rounded frame.
                className="border-border bg-muted/20 aspect-[11/7] w-full rounded-xl border object-cover"
              />
            ) : (
              <EditModeDemoPlaceholder />
            )}
          </section>

          <section
            aria-label="How Edit Mode works"
            className="flex min-w-0 flex-col gap-3"
          >
            <FactRow
              icon={<Pencil className="h-4 w-4" />}
              title="Edit in the diff"
              description="Click Edit on a file in the all-files review view, then type your change directly into the diff in your browser. One file at a time."
            />
            <FactRow
              icon={<Send className="h-4 w-4" />}
              title="Edits become suggestions"
              description="When you finish, your net changes become ordinary suggestion annotations, the same kind the suggestion editor creates, and flow into your review feedback."
            />
            <FactRow
              icon={<Ban className="h-4 w-4" />}
              title="Your files stay untouched"
              description="The browser never writes to your files on disk. The agent applies the suggestions from your feedback."
            />
            <FactRow
              icon={<MessageSquarePlus className="h-4 w-4" />}
              title="Annotate mid-edit"
              description="You can also select text inside the diff while editing and turn the selection into an annotation."
            />
          </section>
        </div>

        <footer className="border-border flex items-center justify-between gap-4 border-t px-7 py-5">
          <p className="text-muted-foreground text-xs">
            Change this anytime in Settings → Editor → Edit Code to Suggest.
          </p>
          {/* The enable decision is an explicit switch, deliberately separate from the
              dismiss action: a primary "Turn it on" button reads as a generic continue
              and gets clicked blind. Done applies whatever the switch says; with the
              switch untouched it is a plain dismissal. */}
          <div className="flex items-center gap-3">
            <div className="border-border bg-muted/20 flex items-center gap-3 rounded-lg border px-3.5 py-2">
              <span id="edit-mode-enable-label">
                <TextShimmer
                  className="text-sm font-medium"
                  duration={2.5}
                  spread={1.5}
                >
                  Enable Edit Mode
                </TextShimmer>
              </span>
              <button
                type="button"
                role="switch"
                aria-labelledby="edit-mode-enable-label"
                aria-checked={enableChoice}
                onClick={() => {
                  setEnableChoice((value) => !value);
                }}
                className={`focus-visible:ring-primary focus-visible:ring-offset-card relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none ${
                  enableChoice ? "bg-primary" : "bg-muted"
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${
                    enableChoice ? "translate-x-6" : "translate-x-1"
                  }`}
                />
              </button>
            </div>
            <button
              ref={primaryActionRef}
              type="button"
              onClick={() => {
                if (enableChoice) {
                  onEnable();
                } else {
                  onDismiss();
                }
              }}
              className="bg-primary text-primary-foreground focus-visible:ring-primary focus-visible:ring-offset-card min-h-10 rounded-lg px-4 text-sm font-medium hover:opacity-90 focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
            >
              Done
            </button>
          </div>
        </footer>
      </dialog>
    </div>,
    document.body
  );
};
