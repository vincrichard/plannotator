import { TextShimmer } from "@plannotator/ui/components/text-shimmer";
import React, { useState } from "react";
import { createPortal } from "react-dom";

/**
 * One-time "Introducing Guided Reviews" announcement — same shell as
 * LookAndFeelAnnouncementDialog. The hero image is CDN-hosted (not bundled),
 * so on load failure the image container hides entirely and an offline user
 * gets a clean text-only dialog instead of a broken-image icon.
 */

interface GuideIntroDialogProps {
  isOpen: boolean;
  onDismiss: () => void;
}

const HERO_IMAGE_URL = "https://plannotator.ai/assets/guided-review.webp";

export const GuideIntroDialog: React.FC<GuideIntroDialogProps> = ({
  isOpen,
  onDismiss,
}) => {
  const [imageFailed, setImageFailed] = useState(false);
  if (!isOpen) {
    return null;
  }

  return createPortal(
    <div className="bg-background/90 fixed inset-0 z-[100] flex items-center justify-center p-4 backdrop-blur-sm">
      {/* max-h clamp + scrollable body: the hero makes this panel taller
          than short viewports. */}
      <div className="bg-card border-border flex max-h-[calc(100vh-2rem)] w-full max-w-5xl flex-col rounded-xl border shadow-2xl">
        {/* Header */}
        <div className="border-border border-b p-7">
          <h3 className="text-2xl font-semibold">Introducing Guided Reviews</h3>
        </div>

        <div className="flex flex-col gap-5 overflow-y-auto p-7">
          {/* Hero. aspect ratio reserved so the panel doesn't jump on load. */}
          {!imageFailed && (
            <div className="aspect-[3476/2160] w-full">
              <img
                src={HERO_IMAGE_URL}
                alt="Guided review: chaptered changes with per-file summaries"
                className="border-border h-full w-full rounded-lg border object-cover select-none"
                draggable={false}
                onError={() => {
                  setImageFailed(true);
                }}
              />
            </div>
          )}

          <p className="text-muted-foreground text-sm leading-relaxed">
            A guided review organizes your changeset into ordered chapters, with
            the most important changes first. Every file gets a brief summary of
            what changed. It is generated on demand by your local agent CLI.
          </p>

          {/* Launch hint: a compact mock of the app header with the Guide pill. */}
          <div className="border-border bg-muted/40 flex items-center gap-3 rounded-lg border px-3 py-2">
            <span className="bg-muted rounded-md px-2 py-1 text-xs font-medium select-none">
              <TextShimmer duration={2.5} spread={1.5}>
                Guide
              </TextShimmer>
            </span>
            <span className="text-muted-foreground text-xs">
              Find Guide in the top left of the app header.
            </span>
          </div>
        </div>

        {/* Footer */}
        <div className="border-border flex justify-end border-t px-7 py-5">
          <button
            type="button"
            onClick={onDismiss}
            className="bg-primary text-primary-foreground rounded-lg px-4 py-2 text-sm font-medium transition-opacity hover:opacity-90"
          >
            Got it
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
