import { modKey } from "@plannotator/ui/utils/platform";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { TokenHoverState } from "../hooks/use-token-hover";
import { hasText } from "../utils/values";

/** Fixed width, so the horizontal clamp can be computed before measuring. */
const CARD_WIDTH = 400;
const EDGE_MARGIN = 12;
const RIGHT_MARGIN = 30;
const ANCHOR_GAP = 8;

/**
 * The card's own box. Split from the positioning layer so a host can restack
 * the card without restating what it looks like.
 */
const CARD_SURFACE_CLASS =
  "w-[400px] max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl";

export interface TokenHoverLocation {
  filePath: string;
  line: number;
  column: number;
}

export interface TokenHoverCardProps {
  hover: TokenHoverState;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  /** Opens the References panel for the hovered symbol, anchored at a location. */
  onSelectLocation: (location: TokenHoverLocation) => void;
  /**
   * Positioning layer. Defaults to the app's own `fixed z-[60]`.
   *
   * The announcement dialog's try-it needs the card ABOVE the modal it is
   * demonstrated inside, and the card portals to <body> like every other
   * instance, so the stacking context is the one thing its host has to be able
   * to say.
   */
  layerClassName?: string;
  /**
   * The card is on display rather than in service: its locations lead nowhere,
   * because the host has no References panel behind it (the announcement
   * dialog's try-it). The locations leave the tab order, stop looking
   * clickable, and the card leaves the accessibility tree — it portals to
   * <body>, outside the aria-modal dialog it belongs to, and its meaning is
   * carried by that dialog's own labelled region instead.
   */
  inert?: boolean;
}

const locationLabel = (filePath: string, line: number): string =>
  `${filePath}:${line}`;

/**
 * The card's contents, with no opinion about where the card sits.
 *
 * Split out from the positioning shell only. There is ONE card component and
 * the announcement dialog renders it, fixture answer and all — nothing here is
 * redrawn anywhere, because a forked copy of this markup would drift from the
 * shipped card the first time either changed.
 *
 * `interactive: false` is the only difference a display-only host needs: the
 * location buttons leave the tab order and stop advertising a click the host
 * will swallow. Every class, every section, and their order are otherwise
 * shared verbatim.
 */
const TokenHoverCardContent = ({
  data,
  onSelectLocation,
  interactive = true,
}: {
  data: TokenHoverState["data"];
  onSelectLocation: (location: TokenHoverLocation) => void;
  interactive?: boolean;
}) => {
  const {
    definition,
    alternateDefinition,
    references,
    referenceCount,
    capped,
  } = data;
  const shownCount = capped ? `${referenceCount}+` : `${referenceCount}`;
  const remaining = referenceCount - references.length;
  const inertProps = interactive
    ? {}
    : { tabIndex: -1, "aria-disabled": true as const };
  // Out of the tab order, and out of the affordance: the card's own footer
  // says "Click a location to jump", so a location that still underlines on
  // hover and shows a hand cursor is advertising something that does nothing.
  // Appended to each button's own classes, never replacing them, so the
  // display-only card stays the same card.
  const locationClass = interactive
    ? ""
    : " cursor-default hover:no-underline opacity-80";

  return (
    <>
      <div className="flex items-center gap-2 px-3.5 pt-3">
        <span className="text-primary font-mono text-sm font-bold">
          {data.symbol}
        </span>
        {definition?.symbolKind && (
          <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-[10px] font-bold tracking-wide uppercase">
            {definition.symbolKind}
          </span>
        )}
      </div>

      {hasText(definition?.signature) && (
        <div className="border-border bg-muted/40 text-foreground mx-3.5 mt-2 overflow-x-auto rounded-md border px-2.5 py-2 font-mono text-[11.5px] whitespace-pre">
          {definition.signature}
          {definition.signatureApproximate && (
            <span className="text-muted-foreground">{" // matched line"}</span>
          )}
        </div>
      )}

      {hasText(definition?.doc) && (
        <p className="text-muted-foreground mx-3.5 mt-2 text-xs leading-relaxed whitespace-pre-line">
          {definition.doc}
        </p>
      )}

      {definition && (
        <div className="text-muted-foreground mt-2.5 px-3.5 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span aria-hidden="true">→</span>
            <span>Defined at</span>
            <button
              type="button"
              {...inertProps}
              className={`text-success font-mono text-[11.5px] hover:underline${locationClass}`}
              onClick={() => {
                onSelectLocation(definition);
              }}
            >
              {locationLabel(definition.filePath, definition.line)}
            </button>
          </div>
          {alternateDefinition && (
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
              <span className="invisible" aria-hidden="true">
                →
              </span>
              <span>or possibly</span>
              <button
                type="button"
                {...inertProps}
                className={`text-success font-mono text-[11.5px] hover:underline${locationClass}`}
                onClick={() => {
                  onSelectLocation(alternateDefinition);
                }}
              >
                {locationLabel(
                  alternateDefinition.filePath,
                  alternateDefinition.line
                )}
              </button>
            </div>
          )}
        </div>
      )}

      {referenceCount > 0 && (
        <div className="border-border mt-2.5 border-t px-3.5 py-2.5">
          <div className="text-muted-foreground mb-1.5 text-xs">
            {shownCount} {referenceCount === 1 ? "reference" : "references"}
          </div>
          {references.map((reference) => (
            <div
              key={`${reference.filePath}:${reference.line}:${reference.column}`}
              className="flex gap-1.5 py-0.5 font-mono text-[11px]"
            >
              <span className="text-muted-foreground/60" aria-hidden="true">
                ❯
              </span>
              <button
                type="button"
                {...inertProps}
                className={`text-primary truncate text-left hover:underline${locationClass}`}
                onClick={() => {
                  onSelectLocation(reference);
                }}
              >
                {locationLabel(reference.filePath, reference.line)}
              </button>
            </div>
          ))}
          {remaining > 0 && (
            <div className="text-muted-foreground py-0.5 text-[11px]">
              {`… ${remaining} more in the References panel`}
            </div>
          )}
        </div>
      )}

      {/* Frozen copy: the card teaches exactly one thing, and the Alt-click
          alias is deliberately not advertised here. */}
      <div className="border-border text-muted-foreground border-t px-3.5 py-1.5 text-[10.5px]">
        Click a location to jump.{" "}
        <kbd className="border-border bg-muted rounded border px-1 font-mono text-[10px]">
          {modKey}
        </kbd>
        {modKey === "⌘" ? "" : "+"}click a token for the full References panel.
      </div>
    </>
  );
};

/**
 * The Tier 0 hover card: what the search actually found, and nothing it did
 * not. It never renders rank vocabulary, a backend name or a latency readout —
 * uncertainty is expressed by SHOWING the alternative location, not by
 * describing the algorithm.
 */
export const TokenHoverCard = ({
  hover,
  onPointerEnter,
  onPointerLeave,
  onSelectLocation,
  layerClassName = "fixed z-[60]",
  inert = false,
}: TokenHoverCardProps) => {
  const { data, rect } = hover;
  const cardRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<{
    for: TokenHoverState;
    left: number;
    top: number;
  } | null>(null);

  // Below the token, flipped above when the viewport bottom would clip it,
  // clamped horizontally. Measured in a layout effect so the flip decision uses
  // the real height and nothing is painted at the pre-measurement position.
  useLayoutEffect(() => {
    const height = cardRef.current?.offsetHeight ?? 0;
    const left = Math.max(
      EDGE_MARGIN,
      Math.min(rect.left, window.innerWidth - CARD_WIDTH - RIGHT_MARGIN)
    );
    let top = rect.bottom + ANCHOR_GAP;
    if (top + height > window.innerHeight - EDGE_MARGIN) {
      // Flipping a card taller than the space above the token would put its
      // head off the top of the viewport, where the name and signature are
      // unreachable. Clamp instead: the foot may overlap the token.
      top = Math.max(EDGE_MARGIN, rect.top - height - ANCHOR_GAP);
    }
    setPlacement({ for: hover, left, top });
  }, [hover, rect]);

  const placed = placement?.for === hover ? placement : null;

  return createPortal(
    <div
      ref={cardRef}
      // Read by the hook's scroll cancel: a scroll inside the card is not a
      // pane scroll and must not close it.
      data-token-hover-card
      // Not a dialog: nothing here takes focus, traps it, or must be
      // dismissed. It is supplementary information about the hovered token.
      role="tooltip"
      aria-label={`${data.symbol} details`}
      // A display-only card portals to <body>, which puts it OUTSIDE the
      // aria-modal dialog it is being shown inside — where a screen reader
      // would reach it as a stray tooltip with no context. Its meaning is
      // carried by that dialog's own labelled region instead. Safe to hide
      // because `inert` has already taken every control out of the tab order.
      aria-hidden={inert || undefined}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      className={`${layerClassName} ${CARD_SURFACE_CLASS}`}
      style={{
        left: placed?.left ?? rect.left,
        top: placed?.top ?? rect.bottom + ANCHOR_GAP,
        visibility: placed ? "visible" : "hidden",
      }}
    >
      <TokenHoverCardContent
        data={data}
        onSelectLocation={onSelectLocation}
        interactive={!inert}
      />
    </div>,
    document.body
  );
};
