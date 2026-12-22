/**
 * AnnotationPanel `unanchoredIds` (DOM-gated).
 *
 * Failures to catch: the chip appearing on a card the host did not flag,
 * missing on one it did, and (the compatibility guard) the panel's DOM
 * changing at all when the prop is absent.
 */
import { afterEach, describe, expect, test } from "bun:test";

import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { at, must } from "../test-setup/assert";
import { AnnotationType } from "../types";
import type { Annotation } from "../types";
import { elementData } from "../utils/values";
import { AnnotationPanel } from "./annotation-panel";

const hasDom = typeof document !== "undefined";

const row = (id: string, overrides: Partial<Annotation> = {}): Annotation => ({
  id,
  blockId: "b1",
  startOffset: 0,
  endOffset: 5,
  type: AnnotationType.COMMENT,
  text: `note ${id}`,
  originalText: "hello",
  createdA: Number(id.replaceAll(/\D/gu, "")) || 1,
  ...overrides,
});

let root: Root | null = null;
let host: HTMLElement | null = null;

const mount = async (ui: React.ReactElement): Promise<HTMLElement> => {
  const el = document.createElement("div");
  host = el;
  document.body.append(el);
  await actAndFlush(() => {
    const r = createRoot(el);
    root = r;
    r.render(ui);
  });
  return el;
};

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
});

const annotations = [
  row("a1"),
  row("a2"),
  row("g3", { type: AnnotationType.GLOBAL_COMMENT, originalText: "" }),
];
const baseProps = {
  isOpen: true,
  annotations,
  blocks: [],
  onSelect: () => {},
  onDelete: () => {},
  selectedId: null,
};

describe.if(hasDom)("AnnotationPanel unanchoredIds", () => {
  test("absent prop renders exactly today's DOM (no chip, byte-identical to an empty set)", async () => {
    const mountResult = await mount(<AnnotationPanel {...baseProps} />);
    const absent = mountResult.innerHTML;
    await actAndFlush(() => {
      must(root, "root").unmount();
    });
    root = null;
    host?.remove();
    const mountResult2 = await mount(
      <AnnotationPanel {...baseProps} unanchoredIds={new Set()} />
    );
    const empty = mountResult2.innerHTML;
    expect(absent).toBe(empty);
    expect(absent).not.toContain("data-annotation-unanchored");
  });

  test("only the flagged cards carry the chip, and it follows the set", async () => {
    const el = await mount(
      <AnnotationPanel
        {...baseProps}
        unanchoredIds={new Set(["a2", "missing"])}
      />
    );
    const chips = [...el.querySelectorAll("[data-annotation-unanchored]")];
    expect(chips.length).toBe(1);
    expect(
      elementData(
        must(at(chips, 0).closest("[data-annotation-id]"), "closest card")
      ).annotationId
    ).toBe("a2");

    await actAndFlush(() => {
      must(root, "root").render(
        <AnnotationPanel {...baseProps} unanchoredIds={new Set(["a1"])} />
      );
    });
    const after = [...el.querySelectorAll("[data-annotation-unanchored]")];
    expect(after.length).toBe(1);
    expect(
      elementData(
        must(at(after, 0).closest("[data-annotation-id]"), "closest card")
      ).annotationId
    ).toBe("a1");
  });
});
