import { altKey } from "@plannotator/ui/utils/platform";
import { useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";

interface DestinationSpotlightProps {
  /** The destination-switcher button to highlight. */
  targetRef: React.RefObject<HTMLElement | null>;
  /** "GitHub" | "GitLab" — platform-aware label for the copy. */
  platformLabel: string;
  /** "PR" | "MR" — platform-aware merge-request label. */
  mrLabel: string;
  /** Uses a visible-viewport bottom surface instead of desktop anchor geometry. */
  compactTouchLayout?: boolean;
  onDismiss: () => void;
}

const PAD = 6;

/**
 * First-time coachmark for the PR feedback-destination switcher. A driver.js
 * style spotlight built with zero dependencies: a rounded cutout positioned
 * over the target whose oversized box-shadow dims the rest of the screen,
 * plus an anchored card explaining the Agent / platform toggle. Clicking
 * anywhere (or "Got it") dismisses; the caller persists the seen-flag.
 */
const kbd = (label: string) => (
  <kbd className="bg-muted border-border/60 text-foreground/70 inline-flex h-[16px] min-w-[18px] items-center justify-center rounded border border-b-[2px] px-1 font-mono text-[9px] leading-none shadow-sm">
    {label}
  </kbd>
);

export const DestinationSpotlight = ({
  targetRef,
  platformLabel,
  mrLabel,
  compactTouchLayout = false,
  onDismiss,
}: DestinationSpotlightProps) => {
  const [rect, setRect] = useState<DOMRect | null>(null);

  // Measure the target after layout; re-measure on resize AND on a short
  // interval — header siblings (error banners, partial-diff notices) mount
  // async and shift the button horizontally without any window resize, and
  // ResizeObserver can't see position-only changes. The overlay is transient
  // (one-time coachmark), so a 250ms poll is bounded and cheap; setRect with
  // an unchanged DOMRect still re-renders, but only while the overlay is up.
  useLayoutEffect(() => {
    const measure = () => {
      const el = targetRef.current;
      setRect(el ? el.getBoundingClientRect() : null);
    };
    measure();
    window.addEventListener("resize", measure);
    const interval = window.setInterval(measure, 250);
    return () => {
      window.removeEventListener("resize", measure);
      window.clearInterval(interval);
    };
  }, [targetRef]);

  // Escape dismisses like every other one-time dialog (capture + stop, so the
  // topmost overlay is the only thing one Escape closes). Any OTHER
  // non-modifier keypress means the user has moved on to real work (search,
  // shortcuts, typing) — dismiss too, but let the event proceed so the
  // shortcut still fires and its surface never opens under the dim.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onDismiss();
        return;
      }
      if (
        e.key === "Shift" ||
        e.key === "Control" ||
        e.key === "Alt" ||
        e.key === "Meta"
      ) {
        return;
      }
      onDismiss();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
    };
  }, [onDismiss]);

  if (!rect || typeof document === "undefined") {
    return null;
  }

  return createPortal(
    <div
      data-print-hide
      className="fixed inset-0 z-[90]"
      onClick={(event) => {
        if (event.target instanceof Element && event.target.closest("dialog")) {
          return;
        }
        onDismiss();
      }}
      role="presentation"
    >
      {/* Cutout: the oversized shadow dims everything except the target. */}
      <div
        className="ring-primary pointer-events-none absolute rounded-lg ring-2"
        style={{
          left: rect.left - PAD,
          top: rect.top - PAD,
          width: rect.width + PAD * 2,
          height: rect.height + PAD * 2,
          boxShadow: "0 0 0 9999px rgba(0, 0, 0, 0.55)",
        }}
      />
      {compactTouchLayout ? (
        <div className="pn-visible-viewport-overlay pointer-events-none z-[91] flex items-end">
          <dialog
            open

            aria-modal="true"
            aria-label="Review destination"
            className="border-border bg-popover pointer-events-auto max-h-full w-full overflow-y-auto rounded-xl border p-4 shadow-xl"
          >
            <div className="text-foreground text-base font-semibold">
              Choose where reviews go
            </div>
            <p className="text-muted-foreground mt-1.5 text-sm leading-relaxed">
              Post comments to {platformLabel}, or send them to your agent. Tap
              the highlighted control any time to switch.
            </p>
            <div className="mt-3 flex justify-end">
              <button
                data-pn-touch-target
                type="button"
                onClick={onDismiss}
                className="bg-primary text-primary-foreground hover:bg-primary/90 rounded-md px-4 py-2 text-sm font-medium transition-colors"
              >
                Got it
              </button>
            </div>
          </dialog>
        </div>
      ) : (
        /* Card, hung below the target and right-aligned with it (the switcher
           lives in the header's top-right cluster). */
        <div
          role="presentation"
          className="border-border bg-popover absolute w-[320px] max-w-[calc(100vw-24px)] rounded-lg border p-4 shadow-xl"
          style={{
            top: rect.bottom + PAD + 12,
            right: Math.max(12, window.innerWidth - rect.right - PAD),
          }}
          onClick={(e) => {
            e.stopPropagation();
          }}
        >
          <div className="text-foreground text-sm font-semibold">
            Where should your review go?
          </div>
          <p className="text-muted-foreground mt-1.5 text-xs leading-relaxed">
            You&apos;re reviewing {/^[AEIOUM]/u.test(mrLabel) ? "an" : "a"}{" "}
            {mrLabel}, so your feedback can go two ways: post review comments
            straight to {platformLabel}, or send them to your agent session. Use
            this switcher to change the destination at any point — per review,
            no setup.
          </p>
          <p className="text-muted-foreground/70 mt-2 text-[11px]">
            Tip: double-tap {kbd(altKey)} {kbd(altKey)} to switch quickly.
          </p>
          <div className="mt-3 flex justify-end">
            <button
              type="button"
              onClick={onDismiss}
              className="bg-primary text-primary-foreground hover:bg-primary/90 rounded-md px-3 py-1.5 text-xs font-medium transition-colors"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </div>,
    document.body
  );
};
