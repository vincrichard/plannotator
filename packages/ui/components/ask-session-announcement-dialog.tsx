import { ExternalLink, Pause, Play } from "lucide-react";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { AskSessionAgent } from "../utils/ask-session-announcement";
import {
  prefersReducedMotion,
  XMark,
} from "./terminal-tools-announcement-dialog";

/**
 * One-time announcement for "Ask this session": Ask AI is answered by the
 * agent session that opened Plannotator (Claude Code, Pi, OpenCode), and
 * reviews no longer hold that session. Video first, like the terminal-tools
 * announcement it follows: real footage of a real Claude Code session and the
 * real review app fills the top of the panel, over one headline, two short
 * sentences and one action row. Same shell (portal, z-[100], hand-rolled
 * Escape + Tab wrap + focus restore, backdrop dismiss, capture-phase keydown
 * that swallows Mod+Enter).
 *
 * LAST in each app's first-run dialog chain; the Apps gate rendering through
 * askSessionAnnouncementEligible and useFirstRunAnnouncementWindow.
 *
 * The footage is hosted on plannotator.ai (`apps/marketing/public/assets/`),
 * not inlined, so the dialog has to look right without it: the poster stays up
 * while the video buffers, and if the media cannot load the frame keeps its
 * place and offers the X post instead.
 */

/** The feature's docs page (goes live with the 0.28.0 release that ships this dialog). */
export const ASK_SESSION_DOCS_URL =
  "https://docs.plannotator.ai/open-source/workflows/ask-this-session";

/** The X post the footage was cut for. */
export const ASK_SESSION_WATCH_URL =
  "https://x.com/plannotator/status/2106875215170899992";

/** Same look as the terminal-tools announcement's outbound actions. */
const OUTBOUND_ACTION_CLASS =
  "inline-flex min-h-9 items-center gap-2 rounded-lg border border-border bg-surface-0/40 px-3 text-sm font-medium text-foreground outline-none transition-colors motion-reduce:transition-none hover:bg-surface-1/70 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-card";

/** Where the marketing deploy publishes `apps/marketing/public/assets/`. */
const MEDIA_BASE_URL = "https://plannotator.ai/assets";

export const ASK_SESSION_DEMO = {
  mp4: `${MEDIA_BASE_URL}/ask-this-session-demo.mp4`,
  webm: `${MEDIA_BASE_URL}/ask-this-session-demo.webm`,
  poster: `${MEDIA_BASE_URL}/ask-this-session-poster.jpg`,
  description:
    "A code review opened from Claude Code: two lines are selected and asked about in Plannotator, the question arrives in the Claude Code session, and its answer streams back into the Ask AI panel. Then a comment is sent and arrives in Claude Code as a message.",
} as const;

/** The footage is 1280x800. */
const DEMO_ASPECT = 1280 / 800;

interface AgentCopy {
  readonly name: string;
  /** How the session stays free. OpenCode's plan review still holds the session. */
  readonly freeLine: string;
}

const AGENT_COPY: Record<AskSessionAgent, AgentCopy> = {
  "claude-code": {
    name: "Claude Code",
    freeLine:
      "Claude Code stays free while you review, and your decision arrives as a message.",
  },
  pi: {
    name: "Pi",
    freeLine:
      "Pi stays free while you review, and your decision arrives as a message.",
  },
  opencode: {
    name: "OpenCode",
    freeLine:
      "Code review and annotate no longer hold the session, and your feedback arrives as a message.",
  },
};

interface AskSessionAnnouncementDialogProps {
  readonly isOpen: boolean;
  /**
   * The host whose session is connected to this Plannotator session
   * (connectedAskSessionAgent); names the agent in the copy. The Apps only
   * open the dialog while one is connected.
   */
  readonly agent: AskSessionAgent;
  /** Marks the announcement seen and closes it. Also wired to Escape and the backdrop. */
  readonly onDismiss: () => void;
  /** Test seam. Defaults to the media query. */
  readonly reducedMotion?: boolean;
}

/**
 * The footage. Muted, looping, inline; autoplays unless the reader asked for
 * reduced motion, in which case the poster waits behind a play button.
 */
const DemoPlayer = ({ reducedMotion }: { readonly reducedMotion: boolean }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(!reducedMotion);
  const [failed, setFailed] = useState(false);

  const toggle = useCallback(() => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    if (video.paused) {
      // Autoplay policies can reject play(); the button simply stays put.
      void video.play().catch(() => {
        /* No action required. */
      });
    } else {
      video.pause();
    }
  }, []);

  return (
    <div
      className="group bg-muted relative w-full overflow-hidden"
      style={{ aspectRatio: String(DEMO_ASPECT) }}
    >
      <video
        ref={videoRef}
        data-ask-session-demo
        poster={ASK_SESSION_DEMO.poster}
        muted
        playsInline
        loop
        autoPlay={!reducedMotion}
        preload="auto"
        aria-label={ASK_SESSION_DEMO.description}
        onPlay={() => {
          setPlaying(true);
        }}
        onPause={() => {
          setPlaying(false);
        }}
        onCanPlayThrough={(event) => {
          setPlaying(!event.currentTarget.paused);
        }}
        onClick={toggle}
        className="absolute inset-0 h-full w-full object-cover"
      >
        <source src={ASK_SESSION_DEMO.mp4} type="video/mp4" />
        {/* The last source is the one whose error means nothing could load. */}
        <source
          src={ASK_SESSION_DEMO.webm}
          type="video/webm"
          onError={() => {
            setFailed(true);
          }}
        />
      </video>

      {failed ? (
        <div
          data-ask-session-demo-unavailable
          className="bg-background/70 absolute inset-0 grid place-items-center backdrop-blur-sm"
        >
          <a
            href={ASK_SESSION_WATCH_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="border-border bg-card text-foreground hover:bg-surface-1 focus-visible:ring-primary focus-visible:ring-offset-background inline-flex min-h-10 items-center gap-2 rounded-lg border px-4 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
          >
            <XMark className="size-3.5" />
            Watch on X
          </a>
        </div>
      ) : (
        <button
          type="button"
          onClick={toggle}
          aria-label={playing ? "Pause demo" : "Play demo"}
          data-ask-session-playback={playing ? "pause" : "play"}
          className={
            playing
              ? "border-border/60 bg-background/70 text-foreground focus-visible:ring-primary absolute bottom-3 left-3 grid size-9 place-items-center rounded-full border opacity-0 backdrop-blur-sm transition-opacity outline-none group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 motion-reduce:transition-none"
              : "border-border/60 bg-background/80 text-foreground focus-visible:ring-primary absolute top-1/2 left-1/2 grid size-16 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border shadow-lg backdrop-blur-sm transition-transform outline-none hover:scale-105 focus-visible:ring-2 motion-reduce:transition-none"
          }
        >
          {playing ? (
            <Pause className="size-4" aria-hidden="true" />
          ) : (
            <Play className="ml-0.5 size-6 fill-current" aria-hidden="true" />
          )}
        </button>
      )}
    </div>
  );
};

export const AskSessionAnnouncementDialog = ({
  isOpen,
  agent,
  onDismiss,
  reducedMotion,
}: AskSessionAnnouncementDialogProps) => {
  const dismissRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onDismissRef = useRef(onDismiss);
  const motionPreference = React.useMemo(() => prefersReducedMotion(), []);
  const reduced = reducedMotion ?? motionPreference;
  const copy = AGENT_COPY[agent];

  useEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);

  useEffect((): (() => void) | undefined => {
    if (!isOpen) {
      return undefined;
    }

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    dismissRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onDismissRef.current();
        return;
      }
      // Both apps submit their decision on Mod+Enter from a window-level
      // handler. This listener runs on the capture phase, so swallowing the
      // chord here stops a keystroke aimed at the announcement from approving
      // a plan or posting a review behind it.
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key !== "Tab") {
        return;
      }

      const dialog = document.querySelector<HTMLElement>(
        "[data-ask-session-announcement-dialog]"
      );
      const focusable = [
        ...(dialog?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
        ) ?? []),
      ].filter((element) => element.getAttribute("tabindex") !== "-1");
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

    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      previousFocusRef.current?.focus();
      previousFocusRef.current = null;
    };
  }, [isOpen]);

  if (!isOpen) {
    return null;
  }

  return createPortal(
    <div
      role="presentation"
      className="bg-background/90 fixed inset-0 z-[100] flex items-center justify-center p-4 backdrop-blur-sm"
      // The dialog collects no decision, so closing it from the backdrop loses nothing.
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onDismissRef.current();
        }
      }}
    >
      <dialog
        open
        data-ask-session-announcement-dialog
        data-ask-session-agent={agent}

        aria-modal="true"
        aria-labelledby="ask-session-announcement-title"
        aria-describedby="ask-session-announcement-description"
        // Width follows the viewport height as well as its width: the footage
        // keeps its aspect ratio, so on a short window the panel narrows until
        // video plus footer fit instead of scrolling the video out of view.
        // The 12rem is the footer's height, with the wrap at narrow widths.
        style={{
          width: `min(1120px, 100%, calc((100dvh - 2rem - 12rem) * ${DEMO_ASPECT}))`,
        }}
        className="border-border bg-card static m-0 flex max-h-[calc(100dvh-2rem)] min-w-0 flex-col overflow-hidden rounded-xl border text-inherit shadow-2xl"
      >
        <div className="border-border shrink-0 border-b">
          <DemoPlayer reducedMotion={reduced} />
        </div>

        <div className="min-h-0 overflow-y-auto px-5 py-5 sm:px-7 sm:py-6">
          <h2
            id="ask-session-announcement-title"
            className="text-xl font-semibold tracking-tight text-balance sm:text-2xl"
          >
            Ask {copy.name}, right from Plannotator
          </h2>
          <p
            id="ask-session-announcement-description"
            className="text-muted-foreground mt-1 text-sm leading-relaxed text-pretty"
          >
            Ask AI now goes to the {copy.name} session that opened Plannotator,
            and the answer streams back here. {copy.freeLine}
          </p>

          <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-3">
            <p
              data-ask-session-status="connected"
              className="text-foreground inline-flex min-w-0 items-center gap-2 text-sm"
            >
              <span
                className="bg-success size-2 shrink-0 rounded-full"
                aria-hidden="true"
              />
              This session is connected. Open Ask AI to try it.
            </p>
            {/* The actions wrap as one group, so a narrow panel puts them on their
                own row under the status line instead of splitting them. */}
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              {/* Like the terminal-tools announcement's outbound links: opening
                  either one does not dismiss the announcement or spend its cookie. */}
              <a
                href={ASK_SESSION_WATCH_URL}
                target="_blank"
                rel="noopener noreferrer"
                data-ask-session-watch
                className={OUTBOUND_ACTION_CLASS}
              >
                <XMark className="size-3.5" />
                Watch on X
              </a>
              <a
                href={ASK_SESSION_DOCS_URL}
                target="_blank"
                rel="noopener noreferrer"
                data-ask-session-learn-more
                className={OUTBOUND_ACTION_CLASS}
              >
                Learn more about Ask this session
                <ExternalLink className="size-3.5" aria-hidden="true" />
              </a>
              <button
                ref={dismissRef}
                type="button"
                onClick={onDismiss}
                className="bg-primary text-primary-foreground focus-visible:ring-primary focus-visible:ring-offset-card min-h-9 rounded-lg px-5 text-sm font-medium transition-opacity outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-offset-2 motion-reduce:transition-none"
              >
                Got it
              </button>
            </div>
          </div>
        </div>
      </dialog>
    </div>,
    document.body
  );
};
