import { afterEach, describe, expect, test } from "bun:test";

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { AnnotationType } from "../types";
import { AnnotationToolbar } from "./annotation-toolbar";

/**
 * The selection toolbar is the primary annotate control on a phone, but its
 * buttons never got the touch-target markers the rest of the stack uses, so
 * they stayed 28x28 inside the compact scope. theme.css sizes marked controls
 * to var(--pn-touch-target) there and the markers are inert everywhere else,
 * so this pins the markup contract the stylesheet depends on.
 */

const hasDom = typeof document !== "undefined";
let root: Root | null = null;
let host: HTMLElement | null = null;
let anchor: HTMLElement | null = null;

afterEach(async () => {
  if (root) {
    await act(async () => {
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

describe.if(hasDom)("AnnotationToolbar touch targets", () => {
  test("every action carries the icon touch-target markers", async () => {
    const anchorEl = document.createElement("p");
    anchorEl.textContent = "annotated paragraph";
    document.body.append(anchorEl);
    anchor = anchorEl;

    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(
        <AnnotationToolbar
          element={anchorEl}
          positionMode="center-above"
          onAnnotate={() => {}}
          onClose={() => {}}
          onRequestComment={() => {}}
          onQuickLabel={() => {}}
        />
      );
    });

    const toolbar = document.querySelector<HTMLElement>(".annotation-toolbar");
    if (!toolbar) {
      throw new Error("annotation toolbar did not render");
    }

    const buttons = [...toolbar.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      expect(button.getAttribute("data-pn-touch-target")).toBe("true");
      expect(button.getAttribute("data-pn-touch-target-icon")).toBe("true");
    }

    // The row the compact-scoped gap rule keys on.
    expect(
      toolbar.querySelector("[data-pn-annotation-toolbar-row]")
    ).not.toBeNull();
  });

  test("the actions still fire", async () => {
    const anchorEl = document.createElement("p");
    anchorEl.textContent = "annotated paragraph";
    document.body.append(anchorEl);
    anchor = anchorEl;

    const annotated: AnnotationType[] = [];
    let closes = 0;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(
        <AnnotationToolbar
          element={anchorEl}
          positionMode="center-above"
          onAnnotate={(type) => {
            annotated.push(type);
          }}
          onClose={() => {
            closes += 1;
          }}
        />
      );
    });

    const find = (label: string) =>
      document.querySelector<HTMLButtonElement>(
        `.annotation-toolbar button[title="${label}"]`
      );

    await act(async () => {
      find("Delete")?.click();
    });
    await act(async () => {
      find("Cancel")?.click();
    });
    expect(annotated).toEqual([AnnotationType.DELETION]);
    expect(closes).toBe(1);
  });
});
