/**
 * Composer overlay gutter (#1525).
 *
 * The composer paints its glyphs with a mirror <div> over a transparent-text
 * textarea; only the caret comes from the textarea itself. When a classic,
 * layout-consuming scrollbar appears (Windows/Linux), the textarea's line box
 * narrows and the `overflow: hidden` mirror's does not, so the two wrap at
 * different points and the caret is drawn away from the glyph. The failures
 * guarded here:
 *
 *  - the mirror not picking up the scrollbar width (the bug itself),
 *  - the fix writing an inline style on platforms with overlay scrollbars,
 *    where the measured width is 0 — macOS/iOS/touch must stay byte-identical,
 *  - a stale gutter left behind when the scrollbar goes away, and
 *  - a resize that adds or drops the scrollbar without a keystroke (the
 *    ResizeObserver path; `syncScroll` alone only runs on scroll/value change).
 *
 * happy-dom has no layout engine, so the textarea's box metrics are stubbed.
 *
 * DOM-gated (DOM_TESTS=1), same harness as comment-popover.skillReferences.test.tsx.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { valueSetter, must } from "../test-setup/assert";
import {
  resetSkillCatalogCache,
  resetSkillCatalogTransport,
  setSkillCatalogTransport,
} from "../utils/skill-catalog";
import type { SkillCatalogEntry } from "../utils/skill-references";

const hasDom = typeof document !== "undefined";

const popoverMod = hasDom ? await import("./comment-popover") : null;

const catalog: SkillCatalogEntry[] = [
  {
    name: "animate",
    root: "claude",
    description: "Motion design",
    humanOnly: false,
  },
];

let root: Root | null = null;
let host: HTMLElement | null = null;

const mountPopover = async () => {
  const { CommentPopover } = must(popoverMod, "popoverMod");
  const el = document.createElement("div");
  host = el;
  document.body.append(el);
  await actAndFlush(() => {
    const r = createRoot(el);
    root = r;
    r.render(
      <CommentPopover
        anchorRect={new DOMRect(100, 100, 60, 20)}
        contextText="selected text"
        isGlobal={false}
        onSubmit={() => {}}
        onClose={() => {}}
        skillReferences
      />
    );
  });
  // flush the catalog fetch effect
  await act(async () => {});
};

beforeEach(() => {
  if (!hasDom) {
    return;
  }
  resetSkillCatalogCache();
  setSkillCatalogTransport(async () => await Promise.resolve(catalog));
});

afterEach(async () => {
  if (root) {
    const r = root;
    await actAndFlush(() => {
      r.unmount();
    });
    root = null;
  }
  host?.remove();
  host = null;
  if (hasDom) {
    document.body.innerHTML = "";
  }
  resetSkillCatalogCache();
  resetSkillCatalogTransport();
});

const textarea = (): HTMLTextAreaElement => {
  const el = document.querySelector<HTMLTextAreaElement>(
    "[data-comment-popover] textarea"
  );
  if (!el) {
    throw new Error("CommentPopover textarea did not render");
  }
  return el;
};

const overlay = (): HTMLElement => {
  const el = document.querySelector<HTMLElement>("[data-skill-ref-overlay]");
  if (!el) {
    throw new Error("composer overlay did not render");
  }
  return el;
};

/** Give the layout-less textarea a content box, with `scrollbar` px eaten. */
const stubBox = (
  el: HTMLTextAreaElement,
  scrollbar: number,
  border = 0
): void => {
  const width = 320;
  Object.defineProperty(el, "offsetWidth", {
    value: width,
    configurable: true,
  });
  Object.defineProperty(el, "clientWidth", {
    value: width - scrollbar - border * 2,
    configurable: true,
  });
  // stands in for the composer's `px-1`
  el.style.paddingRight = "4px";
  if (border) {
    el.style.border = `${border}px solid black`;
  }
};

const type = async (el: HTMLTextAreaElement, value: string): Promise<void> => {
  const setter = valueSetter(
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")
  );
  await actAndFlush(() => {
    if (setter) {
      setter.call(el, value);
    } else {
      el.value = value;
    }
    el.selectionEnd = value.length;
    el.selectionStart = value.length;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("composer overlay gutter", () => {
  test.skipIf(!hasDom)(
    "mirrors a classic scrollbar onto the overlay padding",
    async () => {
      await mountPopover();
      const el = textarea();
      stubBox(el, 12);
      await type(el, "a long enough comment to wrap");
      // 4px class padding + the 12px the scrollbar took from the textarea.
      expect(overlay().style.paddingRight).toBe("16px");
    }
  );

  test.skipIf(!hasDom)(
    "counts borders as borders, never as scrollbar",
    async () => {
      await mountPopover();
      const el = textarea();
      // offsetWidth - clientWidth === 14 here
      stubBox(el, 12, 1);
      await type(el, "a long enough comment to wrap");
      expect(overlay().style.paddingRight).toBe("16px");
    }
  );

  test.skipIf(!hasDom)(
    "writes no inline style at all when the scrollbar takes no layout (macOS/touch)",
    async () => {
      await mountPopover();
      const el = textarea();
      stubBox(el, 0);
      await type(el, "a long enough comment to wrap");
      await type(el, "a long enough comment to wrap, and then some more of it");
      const ov = overlay();
      expect(ov.style.paddingRight).toBe("");
      // Stronger than an empty value: the overlay carries no style attribute,
      // so the rendered DOM is identical to the pre-fix build.
      expect(ov.getAttribute("style")).toBeNull();
    }
  );

  test.skipIf(!hasDom)(
    "drops the gutter again when the scrollbar goes away",
    async () => {
      await mountPopover();
      const el = textarea();
      stubBox(el, 12);
      await type(el, "a long enough comment to wrap");
      expect(overlay().style.paddingRight).toBe("16px");

      stubBox(el, 0);
      await type(el, "short");
      expect(overlay().style.paddingRight).toBe("");
      expect(overlay().getAttribute("style")).toBeNull();
    }
  );

  test.skipIf(!hasDom)(
    "a resize that adds the scrollbar re-syncs without a keystroke",
    async () => {
      const realRO = globalThis.ResizeObserver;
      const observers: FakeResizeObserver[] = [];
      let disconnected = 0;
      class FakeResizeObserver {
        readonly notifyResize: ResizeObserverCallback;
        constructor(notifyResize: ResizeObserverCallback) {
          this.notifyResize = notifyResize;
          observers.push(this);
        }
        readonly observed = new Set<Element>();
        observe(element: Element) {
          this.observed.add(element);
        }
        unobserve(element: Element) {
          this.observed.delete(element);
        }
        disconnect() {
          this.observed.clear();
          disconnected += 1;
        }
      }
      globalThis.ResizeObserver = FakeResizeObserver;
      try {
        await mountPopover();
        const el = textarea();
        stubBox(el, 0);
        await type(el, "a long enough comment to wrap");
        expect(overlay().getAttribute("style")).toBeNull();

        // The panel narrows and the textarea grows a scrollbar — no keystroke,
        // no scroll event; only the observer can notice.
        stubBox(el, 12);
        expect(observers.length).toBeGreaterThan(0);
        await actAndFlush(() => {
          for (const obs of observers) {
            obs.notifyResize([], obs);
          }
        });
        expect(overlay().style.paddingRight).toBe("16px");

        await actAndFlush(() => {
          must(root, "root").unmount();
          root = null;
        });
        expect(disconnected).toBeGreaterThan(0);
      } finally {
        globalThis.ResizeObserver = realRO;
      }
    }
  );

  test.skipIf(!hasDom)("runs without a ResizeObserver at all", async () => {
    const realRO = globalThis.ResizeObserver;
    // Simulate an environment without the API.
    delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    try {
      await mountPopover();
      const el = textarea();
      stubBox(el, 12);
      await type(el, "a long enough comment to wrap");
      // The scroll/value-change path still carries the fix.
      expect(overlay().style.paddingRight).toBe("16px");
    } finally {
      globalThis.ResizeObserver = realRO;
    }
  });
});
