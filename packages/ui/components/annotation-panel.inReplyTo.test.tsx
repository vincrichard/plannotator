/**
 * Panel threading (DOM-gated): a reply renders indented directly under its
 * parent regardless of interleaving timestamps, an orphan reply renders as
 * a top-level card, and a list without replies renders no reply wrapper
 * (the additive-field guarantee).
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

const hasDom = typeof document !== "undefined";
const panelModule = hasDom ? await import("./annotation-panel") : null;

const ann = (
  id: string,
  createdA: number,
  extra: Partial<Annotation> = {}
): Annotation => ({
  id,
  blockId: "blk-a",
  startOffset: 0,
  endOffset: 3,
  type: AnnotationType.COMMENT,
  text: `text ${id}`,
  originalText: "abc",
  createdA,
  ...extra,
});

let root: Root | null = null;
let host: HTMLElement | null = null;

const render = async (annotations: Annotation[]) => {
  const { AnnotationPanel } = must(panelModule, "panelModule");
  const el = document.createElement("div");
  host = el;
  document.body.append(el);
  await actAndFlush(() => {
    const r = createRoot(el);
    root = r;
    r.render(
      <AnnotationPanel
        isOpen
        annotations={annotations}
        blocks={[]}
        onSelect={() => {}}
        onDelete={() => {}}
        selectedId={null}
      />
    );
  });
  return el;
};

afterEach(async () => {
  if (root) {
    const r = root;
    await actAndFlush(() => {
      r.unmount();
    });
  }
  host?.remove();
  root = null;
  host = null;
});

describe.skipIf(!hasDom)("AnnotationPanel inReplyTo threading", () => {
  test("a reply sits right under its parent, indented, even when another comment was created in between", async () => {
    const el = await render([
      ann("p", 1),
      ann("other", 2),
      ann("r", 3, { inReplyTo: "p" }),
    ]);
    const ids = [...el.querySelectorAll("[data-annotation-id]")].map(
      (n) => elementData(n).annotationId
    );
    expect(ids).toEqual(["p", "r", "other"]);
    const reply = el.querySelector('[data-annotation-reply="true"]');
    expect(reply?.querySelector('[data-annotation-id="r"]')).not.toBeNull();
    expect(el.querySelectorAll('[data-annotation-reply="true"]').length).toBe(
      1
    );
  });

  test("an orphan reply renders as a top-level card", async () => {
    const el = await render([ann("a", 1), ann("r", 2, { inReplyTo: "gone" })]);
    expect(el.querySelectorAll('[data-annotation-reply="true"]').length).toBe(
      0
    );
    expect(
      [...el.querySelectorAll("[data-annotation-id]")].map(
        (n) => elementData(n).annotationId
      )
    ).toEqual(["a", "r"]);
  });

  test("an inReplyTo cycle renders every member as a top-level card, in order, and a reply to one still threads", async () => {
    const el = await render([
      ann("x", 1, { inReplyTo: "y" }),
      ann("y", 2, { inReplyTo: "x" }),
      ann("r", 3, { inReplyTo: "x" }),
    ]);
    expect(
      [...el.querySelectorAll("[data-annotation-id]")].map(
        (n) => elementData(n).annotationId
      )
    ).toEqual(["x", "r", "y"]);
    const replies = el.querySelectorAll('[data-annotation-reply="true"]');
    expect(replies.length).toBe(1);
    expect(
      at(replies, 0).querySelector('[data-annotation-id="r"]')
    ).not.toBeNull();
  });

  test("without replies there is no reply wrapper and the order is creation order", async () => {
    const el = await render([ann("b", 2), ann("a", 1)]);
    expect(el.querySelectorAll('[data-annotation-reply="true"]').length).toBe(
      0
    );
    expect(
      [...el.querySelectorAll("[data-annotation-id]")].map(
        (n) => elementData(n).annotationId
      )
    ).toEqual(["a", "b"]);
  });
});
