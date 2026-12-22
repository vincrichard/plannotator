import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setTimeout as delay } from "node:timers/promises";

import React, { act } from "react";
/**
 * Geometry-forced expanded composer (DOM_TESTS=1)
 *
 * On a fine-pointer viewport the composer normally opens as a popover and the
 * expanded dialog is a user choice, so Escape and the Collapse button take it
 * back. When the anchor has no room, the position tracker FORCES the dialog,
 * and collapsing recomputes the same geometry and immediately re-expands. That
 * made Escape a no-op and left the composer with no keyboard exit.
 */
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { mediaQuery } from "../test-setup/media";
import { CommentPopover } from "./comment-popover";

const hasDom = typeof document !== "undefined";

// Fine pointer, and a viewport short enough that a mid-document anchor has
// under 280px of room on either side (the popover's minimum).
const VIEWPORT_WIDTH = 900;
const VIEWPORT_HEIGHT = 560;
const CRAMPED_ANCHOR = {
  top: 280,
  bottom: 300,
  left: 400,
  right: 460,
  width: 60,
};
const ROOMY_ANCHOR = { top: 40, bottom: 60, left: 400, right: 460, width: 60 };
const anchorRect = ({ left, top, width, bottom }: typeof CRAMPED_ANCHOR) =>
  new DOMRect(left, top, width, bottom - top);

let root: Root | null = null;
let host: HTMLElement | null = null;
let originalMatchMedia: typeof window.matchMedia | undefined;
let originalWidth = 0;
let originalHeight = 0;

// SAFETY: implements the MediaQueryList surface the composer consumes; nothing
// matches, which is a fine-pointer desktop.
const fineMatchMedia = (query: string) => mediaQuery(query, false);

const setViewport = (width: number, height: number): void => {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
  });
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    value: height,
  });
};

const mount = async (ui: React.ReactElement): Promise<void> => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await actAndFlush(() => {
    root?.render(ui);
  });
  await act(async () => {
    await delay(0);
  });
};

const dialog = (): HTMLElement | null =>
  document.querySelector<HTMLElement>("dialog[open]");

const collapseButton = (): HTMLButtonElement | null =>
  document.querySelector<HTMLButtonElement>('button[title="Collapse"]');

const pressEscapeInComposer = async (): Promise<void> => {
  const textarea = document.querySelector<HTMLTextAreaElement>("textarea");
  if (!textarea) {
    throw new Error("composer textarea did not render");
  }
  await actAndFlush(() => {
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      })
    );
  });
};

beforeEach(() => {
  if (!hasDom) {
    return;
  }
  originalMatchMedia = window.matchMedia;
  originalWidth = window.innerWidth;
  originalHeight = window.innerHeight;
  window.matchMedia = fineMatchMedia;
  setViewport(VIEWPORT_WIDTH, VIEWPORT_HEIGHT);
});

afterEach(async () => {
  if (root) {
    await actAndFlush(() => {
      root?.unmount();
    });
  }
  root = null;
  host?.remove();
  host = null;
  if (hasDom) {
    document.body.replaceChildren();
    if (originalMatchMedia) {
      window.matchMedia = originalMatchMedia;
    }
    setViewport(originalWidth, originalHeight);
  }
});

describe.if(hasDom)("CommentPopover forced expansion", () => {
  test("a cramped anchor opens the dialog with no Collapse control", async () => {
    await mount(
      <CommentPopover
        anchorRect={anchorRect(CRAMPED_ANCHOR)}
        contextText="selected text"
        isGlobal={false}
        onSubmit={() => {}}
        onClose={() => {}}
      />
    );

    expect(dialog()).not.toBeNull();
    expect(collapseButton()).toBeNull();
  });

  test("Escape closes a forced dialog instead of bouncing off the re-expand", async () => {
    let closes = 0;
    await mount(
      <CommentPopover
        anchorRect={anchorRect(CRAMPED_ANCHOR)}
        contextText="selected text"
        isGlobal={false}
        onSubmit={() => {}}
        onClose={() => {
          closes += 1;
        }}
      />
    );
    expect(dialog()).not.toBeNull();

    await pressEscapeInComposer();
    expect(closes).toBe(1);
  });

  test("a user-expanded dialog still collapses on Escape and keeps its Collapse control", async () => {
    let closes = 0;
    await mount(
      <CommentPopover
        anchorRect={anchorRect(ROOMY_ANCHOR)}
        contextText="selected text"
        isGlobal={false}
        onSubmit={() => {}}
        onClose={() => {
          closes += 1;
        }}
      />
    );
    // Roomy anchor: opens as a popover.
    expect(dialog()).toBeNull();

    const expand = document.querySelector<HTMLButtonElement>(
      'button[title="Expand"]'
    );
    if (!expand) {
      throw new Error("popover did not render its Expand control");
    }
    await actAndFlush(() => {
      expand.click();
    });
    expect(dialog()).not.toBeNull();
    expect(collapseButton()).not.toBeNull();

    await pressEscapeInComposer();
    expect(closes).toBe(0);
    expect(dialog()).toBeNull();
  });
});
