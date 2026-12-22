import { MAX_REVIEW_IMAGE_PREVIEW_LABEL } from "@plannotator/shared/diff-paths";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useOnChange } from "../hooks/use-on-change";
import type { DiffFileStatus } from "../types";
import {
  fetchReviewImage,
  formatImageBytes,
  peekReviewImage,
  retainReviewImageUrl,
} from "../utils/review-image";
import type {
  ReviewImageData,
  ReviewImageError,
  ReviewImageSide,
} from "../utils/review-image";
import { consume, noop, hasNumber, hasText } from "../utils/values";

/**
 * Before / After preview for a changed image in code review (#1598).
 *
 * Replaces the "Binary or oversized file" notice for a hunkless chunk whose
 * path is an image, when the server advertises `imagePreviewSupported`. It
 * fetches only the sides that exist (After for an addition, Before for a
 * deletion), only while mounted — the all-files view mounts header slots for
 * the virtual window only — and aborts on unmount. When the server cannot show
 * the file as an image at all, `fallback` (the plain notice) renders instead.
 */

type SideState =
  | { state: "loading" }
  | { state: "ok"; image: ReviewImageData }
  | { state: "error"; error: ReviewImageError };

export interface ImageDiffPreviewProps {
  filePath: string;
  status: DiffFileStatus;
  snapshotId?: string | undefined;
  /** `all-files` reserves a fixed pane height so the virtualized item is
   *  measured once rather than again when the image decodes. */
  variant: "single" | "all-files";
  compact?: boolean | undefined;
  /** The plain notice, shown when neither side is a displayable image. */
  fallback: React.ReactNode;
  /** Shown instead of `fallback` when every side is over the byte cap. */
  tooLargeFallback?: React.ReactNode | undefined;
  /** Re-measure hook for the virtualized all-files host. */
  onHeightChange?: (() => void) | undefined;
}

const sidesFor = (status: DiffFileStatus): ReviewImageSide[] => {
  if (status === "added") {
    return ["new"];
  }

  if (status === "deleted") {
    return ["old"];
  }

  return ["old", "new"];
};

const initialState = (
  snapshotId: string | undefined,
  path: string,
  side: ReviewImageSide
): SideState => {
  const cached = hasText(snapshotId)
    ? peekReviewImage(snapshotId, path, side)
    : undefined;
  return cached ? { state: "ok", image: cached } : { state: "loading" };
};

const describeError = (error: ReviewImageError): string => {
  switch (error.reason) {
    case "lfs-pointer": {
      return "the file is stored in Git LFS";
    }
    case "not-image": {
      return "not a recognized image format";
    }
    case "decode": {
      return "the image could not be decoded";
    }
    case "too-large": {
      if (hasNumber(error.width) && hasNumber(error.height)) {
        return `${error.width} × ${error.height} px is over the preview limit`;
      }
      return `larger than ${MAX_REVIEW_IMAGE_PREVIEW_LABEL}${hasNumber(error.bytes) ? ` (${formatImageBytes(error.bytes)})` : ""}`;
    }
    case "missing": {
      return "the file could not be found at this version";
    }
    case "stale": {
      return "the diff changed; refresh the review";
    }
    case "network": {
      return "the server could not be reached";
    }
    default: {
      return "the file could not be loaded";
    }
  }
};

const CHECKERBOARD: React.CSSProperties = {
  backgroundImage:
    "repeating-conic-gradient(var(--muted) 0% 25%, var(--background) 0% 50%)",
  backgroundSize: "16px 16px",
};

const signed = (value: number, unit: string): string =>
  `${(() => {
    if (value > 0) {
      return "+";
    }

    if (value < 0) {
      return "−";
    }

    return "±";
  })()}${Math.abs(value)}${unit}`;

const signedBytes = (delta: number): string =>
  `${(() => {
    if (delta > 0) {
      return "+";
    }

    if (delta < 0) {
      return "−";
    }

    return "±";
  })()}${formatImageBytes(Math.abs(delta))}`;

export const ImageDiffPreview: React.FC<ImageDiffPreviewProps> = ({
  filePath,
  status,
  snapshotId,
  variant,
  compact = false,
  fallback,
  tooLargeFallback,
  onHeightChange,
}): React.ReactNode => {
  const sides = sidesFor(status);
  const [states, setStates] = useState<Record<ReviewImageSide, SideState>>(
    () => ({
      old: initialState(snapshotId, filePath, "old"),
      new: initialState(snapshotId, filePath, "new"),
    })
  );
  // Natural sizes the <img> reports, for formats without server dimensions (SVG).
  const [natural, setNatural] = useState<
    Partial<Record<ReviewImageSide, { width: number; height: number }>>
  >({});

  // Lazy: fetch only once the card is actually near the viewport. The
  // all-files view mounts header slots for its virtual window, and before
  // items are measured that window can briefly span dozens of cards.
  const rootRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(
    () => typeof IntersectionObserver === "undefined"
  );
  useEffect(() => {
    const el = rootRef.current;
    if (visible || !el || typeof IntersectionObserver === "undefined") {
      return noop;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px 0px" }
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [visible]);

  // Keep every URL this card shows alive until it unmounts, even if the cache
  // evicts it meanwhile (an <img> may not have loaded it yet).
  const oldUrl = states.old.state === "ok" ? states.old.image.url : undefined;
  const newUrl = states.new.state === "ok" ? states.new.image.url : undefined;
  useEffect(
    () => (hasText(oldUrl) ? retainReviewImageUrl(oldUrl) : undefined),
    [oldUrl]
  );
  useEffect(
    () => (hasText(newUrl) ? retainReviewImageUrl(newUrl) : undefined),
    [newUrl]
  );

  const sidesKey = sides.join(",");
  useOnChange(JSON.stringify([snapshotId, filePath, sidesKey, visible]), () => {
    if (!hasText(snapshotId) || !visible) {
      return noop;
    }
    const controller = new AbortController();
    for (const side of sidesKey
      .split(",")
      .filter((s) => s === "old" || s === "new")) {
      const cached = peekReviewImage(snapshotId, filePath, side);
      if (cached) {
        setStates((prev) =>
          prev[side].state === "ok"
            ? prev
            : { ...prev, [side]: { state: "ok", image: cached } }
        );
        continue;
      }
      setStates((prev) => ({ ...prev, [side]: { state: "loading" } }));
      consume(
        fetchReviewImage(snapshotId, filePath, side, controller.signal),
        (result) => {
          if (controller.signal.aborted) {
            return;
          }
          setStates((prev) => ({
            ...prev,
            [side]: result.ok
              ? { state: "ok", image: result.image }
              : { state: "error", error: result.error },
          }));
        }
      ).catch(() => {
        // Aborted on unmount / snapshot change: nothing to update.
      });
    }
    return () => {
      controller.abort();
    };
  });

  const sideStates = sides.map((side) => ({ side, ...states[side] }));
  const loaded = sideStates.filter(
    (s): s is { side: ReviewImageSide; state: "ok"; image: ReviewImageData } =>
      s.state === "ok"
  );
  const errors = sideStates.filter(
    (
      s
    ): s is {
      side: ReviewImageSide;
      state: "error";
      error: ReviewImageError;
    } => s.state === "error"
  );

  const [firstLoaded] = loaded;
  const [, secondLoaded] = loaded;
  const resolveUnchanged = () =>
    sides.length === 2 &&
    firstLoaded !== undefined &&
    secondLoaded !== undefined &&
    firstLoaded.image.digest === secondLoaded.image.digest;
  const unchanged = resolveUnchanged();
  const dimsOf = (side: ReviewImageSide, image?: ReviewImageData) =>
    hasNumber(image?.width) && hasNumber(image?.height)
      ? { width: image.width, height: image.height }
      : natural[side];
  // Owner ruling: tall images (and narrow or compact layouts) stack Before
  // above After; stacked tall panes get more height, which is what makes the
  // stack worth it.
  const tall = loaded.some(({ side, image }) => {
    const d = dimsOf(side, image);
    return !!d && d.height > d.width * 1.2;
  });
  const shownSides: ReviewImageSide[] = unchanged ? ["new"] : sides;
  const stacked = compact || (tall && shownSides.length === 2);
  const resolveMaxPaneHeight = () => {
    if (variant === "all-files") {
      if (stacked && tall) {
        return 480;
      }

      return 360;
    }

    if (stacked && tall) {
      return 640;
    }

    return 480;
  };
  const maxPaneHeight = resolveMaxPaneHeight();
  // All-files: a fixed box (the virtualized item is measured without waiting
  // on decode), sized to the tallest image once its header dimensions are
  // known so a 16px icon does not sit in a 360px pane. Until then a modest
  // reservation; the ResizeObserver below re-measures the one change.
  const tallestImage = Math.max(
    0,
    ...loaded.map(({ side, image }) => dimsOf(side, image)?.height ?? 0)
  );
  const resolveAllFilesPaneHeight = () => {
    if (loaded.length === 0) {
      return Math.min(maxPaneHeight, 200);
    }

    if (tallestImage > 0) {
      return Math.max(96, Math.min(maxPaneHeight, tallestImage + 18));
    }

    return maxPaneHeight;
  };
  const allFilesPaneHeight = resolveAllFilesPaneHeight();
  const paneHeight =
    variant === "all-files" ? allFilesPaneHeight : maxPaneHeight;

  // Nothing displayable on any side: the plain notice explains it better than
  // a row of error lines would (a `.png` that is really a zip, say).
  let mode: "preview" | "fallback" | "too-large" = hasText(snapshotId)
    ? "preview"
    : "fallback";
  if (mode === "preview" && errors.length === sides.length) {
    if (errors.every((e) => e.error.reason === "not-image")) {
      mode = "fallback";
    } else if (
      Boolean(tooLargeFallback) &&
      errors.every(
        (e) => e.error.reason === "too-large" && !hasNumber(e.error.width)
      )
    ) {
      mode = "too-large";
    }
  }

  // Re-measure the virtualized item whenever this block's own height changes
  // (layout flip, error line). Pane heights are fixed, so image decode alone
  // never changes it. The fallback notices re-measure themselves.
  const onHeightChangeRef = useRef(onHeightChange);
  useLayoutEffect(() => {
    onHeightChangeRef.current = onHeightChange;
  });
  const lastHeight = useRef<number>(-1);
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (
      mode === "fallback" ||
      mode === "too-large" ||
      !el ||
      !onHeightChangeRef.current
    ) {
      return noop;
    }
    const report = () => {
      const { height } = el.getBoundingClientRect();
      if (height !== lastHeight.current) {
        lastHeight.current = height;
        onHeightChangeRef.current?.();
      }
    };
    report();
    if (typeof ResizeObserver === "undefined") {
      return noop;
    }
    const observer = new ResizeObserver(report);
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [mode]);

  if (mode === "fallback") {
    return fallback;
  }
  if (mode === "too-large") {
    return tooLargeFallback;
  }

  const before = loaded.find((s) => s.side === "old")?.image;
  const after = loaded.find((s) => s.side === "new")?.image;
  const beforeDims = dimsOf("old", before);
  const afterDims = dimsOf("new", after);

  const renderPane = (side: ReviewImageSide) => {
    const state = states[side];
    const image = state.state === "ok" ? state.image : undefined;
    const dims = dimsOf(side, image);
    const resolveLabel = () => {
      if (unchanged) {
        return "Image";
      }

      if (side === "old") {
        return "Before";
      }

      return "After";
    };
    const label = resolveLabel();
    const showDelta = !unchanged && side === "new" && !!before && !!after;
    return (
      <figure
        key={side}
        className="m-0 flex min-w-0 flex-col gap-1.5"
        data-image-side={side}
      >
        <figcaption className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
          {label}
        </figcaption>
        <div
          className="border-border bg-background/60 relative flex items-center justify-center overflow-hidden rounded border p-2"
          // All-files reserves the height up front (one measurement); the
          // single-file view sizes to the image, up to the same cap.
          style={
            variant === "all-files"
              ? { height: paneHeight }
              : { minHeight: 120 }
          }
        >
          {state.state === "loading" && (
            <div
              className="bg-muted/40 absolute inset-0 animate-pulse"
              aria-label="Loading image"
            />
          )}
          {image && (
            <img
              src={image.url}
              alt={`${label}: ${filePath}`}
              draggable={false}
              className="max-h-full max-w-full object-contain"
              style={
                variant === "all-files"
                  ? CHECKERBOARD
                  : { ...CHECKERBOARD, maxHeight: paneHeight - 18 }
              }
              onLoad={(event) => {
                const el = event.currentTarget;
                if (el.naturalWidth && el.naturalHeight) {
                  setNatural((prev) => ({
                    ...prev,
                    [side]: {
                      width: el.naturalWidth,
                      height: el.naturalHeight,
                    },
                  }));
                }
              }}
              onError={() => {
                setStates((prev) => ({
                  ...prev,
                  [side]: {
                    state: "error",
                    error: { status: 200, reason: "decode" },
                  },
                }));
              }}
            />
          )}
          {state.state === "error" && (
            <p
              className="text-muted-foreground px-4 text-center text-xs"
              data-image-error={state.error.reason}
            >
              Preview unavailable: {describeError(state.error)}
            </p>
          )}
        </div>
        <div className="text-muted-foreground min-h-[1rem] text-[11px] leading-4 tabular-nums">
          {image && (
            <>
              {dims ? `${dims.width} × ${dims.height} · ` : ""}
              {formatImageBytes(image.bytes)}
              {showDelta && (
                <span className="ml-2" data-image-delta="">
                  {beforeDims &&
                  afterDims &&
                  (beforeDims.width !== afterDims.width ||
                    beforeDims.height !== afterDims.height)
                    ? `(${signed(afterDims.width - beforeDims.width, "")} × ${signed(afterDims.height - beforeDims.height, " px")}, `
                    : "("}
                  {signedBytes(after.bytes - before.bytes)})
                </span>
              )}
            </>
          )}
        </div>
      </figure>
    );
  };

  const resolveStyle = () => ({
    gridTemplateColumns:
      stacked || shownSides.length === 1
        ? "minmax(0, 1fr)"
        : "repeat(auto-fit, minmax(min(100%, 240px), 1fr))",
  });
  return (
    <div
      ref={rootRef}
      data-image-diff-preview=""
      className="border-border bg-muted/30 border-b px-4 py-3"
    >
      <div className="grid gap-4" style={resolveStyle()}>
        {shownSides.map(renderPane)}
      </div>
      {unchanged && (
        <p
          className="text-muted-foreground mt-2 text-xs"
          data-image-unchanged=""
        >
          Contents unchanged.
        </p>
      )}
    </div>
  );
};
