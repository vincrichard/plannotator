import React, { useLayoutEffect, useRef } from "react";

/**
 * Says why a file's card has no diff in it.
 *
 * A patch chunk with a binary marker and no hunks renders as an empty body:
 * the card is a bare header with no counts and no reason, which reads as a
 * broken diff. That shape covers genuine binary files and files the review
 * core declined to read, so the copy commits to neither cause.
 */
export const BinaryFileNotice: React.FC<{
  /** Re-measure hook for the virtualized all-files host, whose custom-header
   *  slot heights are not auto-observed. */
  onHeightChange?: () => void;
}> = ({ onHeightChange }) => {
  const onHeightChangeRef = useRef(onHeightChange);
  useLayoutEffect(() => {
    onHeightChangeRef.current = onHeightChange;
  });
  // Before paint, so the host re-measures without a one-frame overlap with the
  // content below.
  useLayoutEffect(() => {
    onHeightChangeRef.current?.();
  }, []);

  return (
    <div
      data-binary-file-notice=""
      className="text-muted-foreground border-border bg-muted/30 border-b px-4 py-2 text-xs leading-relaxed"
    >
      Binary or oversized file, content not shown.
    </div>
  );
};
