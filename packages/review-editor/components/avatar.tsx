import React, { useState } from "react";

import { useOnChange } from "../hooks/use-on-change";
import { hasText } from "../utils/values";

/** Round author avatar with an initials fallback (and broken-image fallback).
 * Shared by the PR comments timeline and the Commits panel. */
export const Avatar = ({
  src,
  name,
  size = 22,
}: {
  src?: string | undefined;
  name: string;
  size?: number | undefined;
}) => {
  const [failed, setFailed] = useState(false);
  // A new src deserves a fresh attempt — without this, an instance whose
  // image once errored would render initials forever even after being handed
  // a valid URL. Latent today (all callers key by identity, forcing
  // remounts), but this is a shared component and must be safe for callers
  // that update src in place.
  useOnChange(src, () => {
    setFailed(false);
  });
  if (!hasText(src) || failed) {
    return (
      <span
        aria-hidden
        className="bg-muted text-muted-foreground inline-flex shrink-0 items-center justify-center rounded-full font-semibold select-none"
        style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}
      >
        {(name || "?").charAt(0).toUpperCase()}
      </span>
    );
  }
  return (
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      onError={() => {
        setFailed(true);
      }}
      className="bg-muted shrink-0 rounded-full object-cover"
      style={{ width: size, height: size }}
    />
  );
};
