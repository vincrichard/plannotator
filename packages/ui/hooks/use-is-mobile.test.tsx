import { afterEach, describe, expect, test } from "bun:test";

import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import {
  COMPACT_TOUCH_LAYOUT_MEDIA_QUERY,
  useCompactTouchLayout,
} from "./use-is-mobile";

const hasDom = typeof document !== "undefined";
let root: Root | null = null;
let host: HTMLElement | null = null;
let originalMatchMedia: typeof window.matchMedia | undefined;

const Harness = () => {
  const compact = useCompactTouchLayout();
  return <output data-compact={compact ? "true" : "false"} />;
};

afterEach(async () => {
  if (root) {
    await actAndFlush(() => {
      root?.unmount();
    });
  }
  root = null;
  host?.remove();
  host = null;
  if (hasDom && originalMatchMedia) {
    window.matchMedia = originalMatchMedia;
  }
  originalMatchMedia = undefined;
});

describe("useCompactTouchLayout", () => {
  test("uses compact width and the primary coarse pointer", () => {
    expect(COMPACT_TOUCH_LAYOUT_MEDIA_QUERY).toBe(
      "(max-width: 1024px) and (pointer: coarse)"
    );
    expect(COMPACT_TOUCH_LAYOUT_MEDIA_QUERY).not.toContain("any-pointer");
  });

  test.skipIf(!hasDom)(
    "follows media changes and removes its listener",
    async () => {
      originalMatchMedia = window.matchMedia;
      let matches = false;
      const listeners = new Set<EventListener>();

      // SAFETY: The test double implements the MediaQueryList surface consumed by the hook.
      const matchMedia = (query: string) => ({
        get matches() {
          return matches;
        },
        media: query,
        onchange: null,
        addEventListener: (
          _type: string,
          listener: EventListenerOrEventListenerObject
        ) => {
          if (typeof listener === "function") {
            listeners.add(listener);
          }
        },
        removeEventListener: (
          _type: string,
          listener: EventListenerOrEventListenerObject
        ) => {
          if (typeof listener === "function") {
            listeners.delete(listener);
          }
        },
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => true,
      });
      window.matchMedia = matchMedia;

      host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
      await actAndFlush(() => {
        root?.render(<Harness />);
      });

      expect(document.querySelector("output")?.dataset.compact).toBe("false");
      expect(listeners.size).toBe(1);

      matches = true;
      await actAndFlush(() => {
        // SAFETY: The hook reads only `matches` from this synthetic media event.
        for (const listener of listeners) {
          listener(Object.assign(new Event("change"), { matches }));
        }
      });
      expect(document.querySelector("output")?.dataset.compact).toBe("true");

      await actAndFlush(() => {
        root?.unmount();
      });
      root = null;
      expect(listeners.size).toBe(0);
    }
  );
});
