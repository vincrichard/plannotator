/**
 * Math must be typeset on the FIRST commit when the eager entry is imported.
 *
 * This is the DOM-level proof behind the byte-identical guarantee: Plannotator's
 * apps import `utils/math-eager`, so KaTeX is in the slot before any render,
 * and a `MathBlock` commits its typeset markup at mount, with no later swap.
 * If the slot were read asynchronously (a bare `import('katex')` in the
 * component), the first commit would carry the TeX placeholder and a mutation
 * would follow. Both facts are asserted: the committed HTML and an empty
 * MutationObserver log after the microtask queue drained.
 *
 * The second test is the lazy path a host without the eager import gets:
 * placeholder first, then a re-render when the renderer is registered. That
 * is the subscription contract; losing it leaves a host stuck on TeX text.
 *
 * DOM-gated (DOM_TESTS=1). Bun shares one process across files, so the slot
 * is restored after each test.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { setTimeout as delay } from "node:timers/promises";

import katex from "katex";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import type { Block } from "../types";
import "../utils/math-eager";
import {
  getMathRenderer,
  getMathRendererSource,
  resetMathRenderer,
  setMathRenderer,
} from "../utils/math";
import { elementData } from "../utils/values";
import { MathBlock } from "./blocks/math-block";

const hasDom = typeof document !== "undefined";
const savedRenderer = getMathRenderer();
const savedSource = getMathRendererSource();

const block: Block = {
  id: "math-1",
  type: "math",
  content: "\\int_0^1 x^2 dx",
  order: 0,
  startLine: 1,
};

let root: Root | null = null;
let host: HTMLElement | null = null;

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
  resetMathRenderer();
  if (savedRenderer) {
    setMathRenderer(savedRenderer, savedSource ?? "host");
  }
});

const mount = (): {
  el: HTMLElement;
  html: string;
  mutations: MutationRecord[];
} => {
  const el = document.createElement("div");
  host = el;
  document.body.append(el);
  const mutations: MutationRecord[] = [];
  // Observe before the root mounts so the initial commit itself is recorded;
  // the first record is expected (the mount), everything after it is a swap.
  const observer = new MutationObserver((records) => {
    mutations.push(...records);
  });
  observer.observe(el, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
  });
  const r = createRoot(el);
  root = r;
  act(() => {
    r.render(<MathBlock block={block} />);
  });
  const html = el.innerHTML;
  return { el, html, mutations };
};

describe("MathBlock first paint", () => {
  test.skipIf(!hasDom)(
    "with the eager entry imported, the first commit is typeset KaTeX and nothing swaps afterwards",
    async () => {
      expect(getMathRenderer()).toBe(katex);
      const { el, html, mutations } = mount();

      expect(html).toContain("katex-display");
      expect(html).not.toContain(">\\int_0^1 x^2 dx</div>");
      expect(elementData(el.querySelector("[data-math-tex]")).mathTex).toBe(
        "\\int_0^1 x^2 dx"
      );

      // Let effects, microtasks and any pending re-render settle, then compare.
      await act(async () => {
        await delay(0);
      });
      const mountRecords = mutations.filter(
        (m) => m.target === el && m.type === "childList"
      );
      const laterRecords = mutations.filter(
        (m) => !(m.target === el && m.type === "childList")
      );
      expect(mountRecords.length).toBeGreaterThanOrEqual(1);
      expect(laterRecords).toHaveLength(0);
      expect(el.innerHTML).toBe(html);
    }
  );

  test.skipIf(!hasDom)(
    "without registration the placeholder commits first and typesets once the renderer lands",
    async () => {
      resetMathRenderer();
      const { el, html } = mount();

      expect(html).not.toContain("katex");
      expect(html).toContain(">\\int_0^1 x^2 dx</div>");
      expect(elementData(el.querySelector("[data-math-tex]")).blockId).toBe(
        "math-1"
      );

      await actAndFlush(() => {
        setMathRenderer(katex);
      });
      expect(el.innerHTML).toContain("katex-display");
      expect(el.innerHTML).not.toContain(">\\int_0^1 x^2 dx</div>");
    }
  );
});
