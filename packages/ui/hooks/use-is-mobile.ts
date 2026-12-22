import { useSyncExternalStore, useMemo } from "react";

/** Maximum CSS viewport width that can enter Plannotator's compact touch shell. */
export const COMPACT_TOUCH_LAYOUT_MAX_WIDTH = 1024;

/**
 * Canonical media query for the compact application shell.
 *
 * The primary pointer is intentional: `any-pointer: coarse` also matches
 * touchscreen laptops whose primary mouse or trackpad needs the desktop shell.
 */
export const COMPACT_TOUCH_LAYOUT_MEDIA_QUERY = `(max-width: ${COMPACT_TOUCH_LAYOUT_MAX_WIDTH}px) and (pointer: coarse)`;

const serverSnapshot = () => false;
const useMediaQuery = (query: string): boolean => {
  const store = useMemo(() => {
    const media =
      typeof window === "undefined" ? null : window.matchMedia(query);
    return {
      getSnapshot: () => media?.matches ?? false,
      subscribe: (notify: () => void) => {
        media?.addEventListener("change", notify);
        return () => {
          media?.removeEventListener("change", notify);
        };
      },
    };
  }, [query]);
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    serverSnapshot
  );
};
export const useIsMobile = (breakpoint = 768): boolean =>
  useMediaQuery(`(max-width: ${breakpoint - 1}px)`);
export const useCompactTouchLayout = (): boolean =>
  useMediaQuery(COMPACT_TOUCH_LAYOUT_MEDIA_QUERY);
