import { afterEach, describe, expect, test } from "bun:test";

import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { must } from "../test-setup/assert";
import { AnnotationToolbar } from "./annotation-toolbar";

/**
 * The commentOnly seam (DOM-gated): HTML and live-app surfaces present a
 * comment-only selection toolbar (no Delete, no quick labels), while the
 * markdown surface keeps the full toolbar. This guards the seam in BOTH
 * directions — dropping the prop would resurrect Delete on HTML surfaces,
 * and inverting it would strip Delete from markdown.
 */

const hasDom = typeof document !== "undefined";
let root: Root | null = null;
let host: HTMLElement | null = null;
let anchor: HTMLElement | null = null;

afterEach(async () => {
  if (root) {
    await actAndFlush(() => {
      root?.unmount();
    });
  }
  root = null;
  host?.remove();
  host = null;
  anchor?.remove();
  anchor = null;
  if (hasDom) {
    document.body.replaceChildren();
  }
});

const mount = async (props: {
  commentOnly?: boolean;
  withQuickLabels?: boolean;
  positionMode?: "center-above" | "top-right";
}) => {
  const anchorEl = document.createElement("p");
  anchorEl.textContent = "annotated paragraph";
  document.body.append(anchorEl);
  anchor = anchorEl;
  const hostEl = document.createElement("div");
  document.body.append(hostEl);
  host = hostEl;
  const r = createRoot(hostEl);
  root = r;
  await actAndFlush(() => {
    r.render(
      <AnnotationToolbar
        element={anchorEl}
        positionMode={props.positionMode ?? "center-above"}
        onAnnotate={() => {}}
        onClose={() => {}}
        onRequestComment={() => {}}
        onQuickLabel={props.withQuickLabels === true ? () => {} : undefined}
        commentOnly={props.commentOnly}
      />
    );
  });
  const toolbar = document.querySelector<HTMLElement>(".annotation-toolbar");
  if (!toolbar) {
    throw new Error("annotation toolbar did not render");
  }
  return [...toolbar.querySelectorAll<HTMLButtonElement>("button")].map(
    (b) => b.title
  );
};

describe.if(hasDom)("AnnotationToolbar commentOnly seam", () => {
  test("centered placement exposes its anchor without changing the existing transform or animation", async () => {
    await mount({});
    const toolbar = must(
      document.querySelector<HTMLElement>(".annotation-toolbar"),
      "annotation toolbar"
    );
    expect(toolbar.dataset.pnAnnotationToolbarCentered).toBe("true");
    expect(
      toolbar.style.getPropertyValue("--pn-annotation-toolbar-anchor-x")
    ).toBe(toolbar.style.left);
    expect(toolbar.style.transform).toBe("translateX(-50%)");
    expect(toolbar.style.animation).toBe(
      "annotation-toolbar-in 0.15s ease-out"
    );
  });

  test("right-aligned placement does not opt into horizontal correction", async () => {
    await mount({ positionMode: "top-right" });
    const toolbar = must(
      document.querySelector<HTMLElement>(".annotation-toolbar"),
      "annotation toolbar"
    );
    expect(toolbar.dataset.pnAnnotationToolbarCentered !== undefined).toBe(
      false
    );
    expect(
      toolbar.style.getPropertyValue("--pn-annotation-toolbar-anchor-x")
    ).toBe("");
    expect(toolbar.style.left).toBe("");
    expect(toolbar.style.right).not.toBe("");
  });

  test("commentOnly without a label handler hides Delete and every label affordance", async () => {
    const titles = await mount({ commentOnly: true });
    expect(titles).toContain("Comment");
    expect(titles).not.toContain("Delete");
    expect(titles).not.toContain("Quick label");
    expect(titles).not.toContain("Looks good");
  });

  test("commentOnly with a label handler restores ONLY the thumbs-up (no Delete, no picker)", async () => {
    // The restricted restore: HTML/live surfaces get exactly one label
    // affordance back. A regression that also renders the Zap picker (or
    // Delete) re-opens the comment-only ruling this seam enforces.
    const titles = await mount({ commentOnly: true, withQuickLabels: true });
    expect(titles).toContain("Comment");
    expect(titles).toContain("Looks good");
    expect(titles).not.toContain("Delete");
    expect(titles).not.toContain("Quick label");
  });

  test("the default (markdown surface) toolbar keeps Delete and quick labels", async () => {
    const titles = await mount({ withQuickLabels: true });
    expect(titles).toContain("Delete");
    expect(titles).toContain("Comment");
    expect(titles).toContain("Quick label");
    expect(titles).toContain("Looks good");
  });
});
