import React, { useEffect, useRef } from "react";

/**
 * Overlay for viewing one image enlarged. Shared by the markdown Viewer
 * (clicking an image in a document) and the raw-HTML surface (a link to a
 * local image inside the annotated page).
 *
 * The image is only ever shown through `<img src>`, so an SVG runs no script
 * and cannot reach the page.
 *
 * It is modal for the keyboard. Its keydown listener runs on the CAPTURE phase
 * at the window and stops every key there, so nothing behind it reacts:
 * Escape closes the lightbox before the HTML surface's Esc ladder sees it,
 * and Mod+Enter cannot submit a decision behind it. Focus moves to the
 * overlay when it opens, which also pulls focus out of an HTML page's iframe
 * (whose keys the parent would otherwise never see), and goes back to where
 * it was when it closes.
 */
export const ImageLightbox: React.FC<{
  src: string;
  alt: string;
  onClose: () => void;
}> = ({ src, alt, onClose }) => {
  const overlayRef = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  React.useLayoutEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const previous =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    overlayRef.current?.focus({ preventScroll: true });
    const handleKeyDown = (e: KeyboardEvent) => {
      // Tab stays native: the overlay is the only focusable thing that matters
      // here, and trapping it buys nothing for a click-to-close surface.
      if (e.key === "Tab") {
        return;
      }
      e.stopImmediatePropagation();
      if (
        e.key === "Escape" ||
        (e.key === "Enter" && (e.metaKey || e.ctrlKey))
      ) {
        e.preventDefault();
      }
      if (e.key === "Escape") {
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      if (previous && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, []);

  return (
    <dialog
      open
      ref={overlayRef}
      tabIndex={-1}

      aria-modal="true"
      aria-label={alt || "Image"}
      data-image-lightbox=""
      className="fixed inset-0 z-[200] m-0 flex h-full max-h-none w-full max-w-none cursor-zoom-out flex-col items-center justify-center bg-black/80 p-0 text-inherit backdrop-blur-sm outline-none"
    >
      <button
        type="button"
        aria-label="Close image"
        className="absolute inset-0 cursor-zoom-out"
        onClick={onClose}
      />
      <img
        src={src}
        alt={alt}
        className="relative max-h-[85vh] max-w-[90vw] rounded-lg object-contain shadow-2xl"
      />
      {alt && (
        <div className="pointer-events-none relative mt-3 max-w-[90vw] truncate text-center text-sm text-white/70">
          {alt}
        </div>
      )}
    </dialog>
  );
};
