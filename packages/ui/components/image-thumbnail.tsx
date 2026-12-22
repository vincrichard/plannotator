import React, { useState } from "react";

import { hasText } from "../utils/values";

export type ImageSrcResolver = (path: string, base?: string) => string;

/**
 * Default image URL resolver — Plannotator's local server behavior, verbatim.
 * Remote URLs pass through; local paths resolve through `/api/image`.
 */
const defaultImageSrcResolver: ImageSrcResolver = (path, base) => {
  if (path.startsWith("http://") || path.startsWith("https://")) {
    // Remote URL, use directly
    return path;
  }
  let url = `/api/image?path=${encodeURIComponent(path)}`;
  if (hasText(base) && !path.startsWith("/")) {
    url += `&base=${encodeURIComponent(base)}`;
  }
  return url;
};

// Module-level resolver, stable identity. Defaults to Plannotator's behavior so
// callers and consumers are unchanged. A host (e.g. Workspaces) calls
// `setImageSrcResolver` once at startup to resolve images via its own backend.
let imageSrcResolver: ImageSrcResolver = defaultImageSrcResolver;

/** Override how image paths resolve to URLs. Call once at app startup. */
export const setImageSrcResolver = (resolver: ImageSrcResolver): void => {
  imageSrcResolver = resolver;
};

/** Reset to the default (Plannotator local) resolver. Mainly for tests. */
export const resetImageSrcResolver = (): void => {
  imageSrcResolver = defaultImageSrcResolver;
};

/**
 * Get the display URL for an image path or URL.
 * Delegates to the active resolver (default = Plannotator `/api/image`).
 */
export const getImageSrc = (path: string, base?: string): string =>
  imageSrcResolver(path, base);

interface ImageThumbnailProps {
  path: string;
  size?: "sm" | "md" | "lg";
  onClick?: () => void;
  onRemove?: () => void;
  showRemove?: boolean;
  className?: string;
}

const SIZES = {
  sm: "w-6 h-6",
  md: "w-10 h-10",
  lg: "w-16 h-16",
};

export const ImageThumbnail: React.FC<ImageThumbnailProps> = ({
  path,
  size = "md",
  onClick,
  onRemove,
  showRemove = true,
  className = "",
}) => {
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);

  const sizeClass = SIZES[size];
  const renderThumbnail = () => {
    const image = (
      <img
        src={getImageSrc(path)}
        alt="Attachment"
        loading="lazy"

        onLoad={() => {
          setLoading(false);
        }}
        onError={() => {
          setError(true);
          setLoading(false);
        }}
        className={`${sizeClass} border-border rounded border object-cover ${onClick ? "cursor-pointer hover:opacity-80" : ""}`}
      />
    );
    return onClick ? (
      <button
        type="button"
        className="contents"
        onClick={onClick}
        aria-label="Open attachment"
      >
        {image}
      </button>
    ) : (
      image
    );
  };

  return (
    <div className={`group relative ${sizeClass} ${className}`}>
      {loading && !error && (
        <div className="bg-muted absolute inset-0 animate-pulse rounded" />
      )}

      {error ? (
        <div
          className={`${sizeClass} bg-muted text-muted-foreground flex items-center justify-center rounded`}
        >
          <svg
            className="h-4 w-4"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={1.5}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909m-18 3.75h16.5a1.5 1.5 0 001.5-1.5V6a1.5 1.5 0 00-1.5-1.5H3.75A1.5 1.5 0 002.25 6v12a1.5 1.5 0 001.5 1.5zm10.5-11.25h.008v.008h-.008V8.25zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0z"
            />
          </svg>
        </div>
      ) : (
        renderThumbnail()
      )}

      {/* Remove button */}
      {showRemove && onRemove && (
        <button
          aria-label="Remove image"
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          className="bg-destructive text-destructive-foreground absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full opacity-0 transition-opacity group-hover:opacity-100"
        >
          <svg
            className="h-2.5 w-2.5"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={3}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        </button>
      )}
    </div>
  );
};
