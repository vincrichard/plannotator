import { afterEach, describe, expect, test } from "bun:test";

import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { Settings } from "./settings";

/**
 * The compact review shell renders a session-only unified diff, so the
 * Display tab's Split/Unified control had no effect there while still writing
 * the persisted DESKTOP preference. Hide it on compact and say what the phone
 * is doing; leave the desktop control exactly as it was.
 */

const hasDom = typeof document !== "undefined";
let host: HTMLDivElement | null = null;
let root: Root | null = null;

const openDisplayTab = async (isCompactTouchLayout: boolean): Promise<void> => {
  host = document.createElement("div");
  document.body.append(host);
  const r = createRoot(host);
  root = r;
  await actAndFlush(() => {
    r.render(
      <Settings
        taterMode={false}
        onTaterModeChange={() => {}}
        mode="review"
        externalOpen
        isCompactTouchLayout={isCompactTouchLayout}
      />
    );
  });

  const displayTab = [
    ...document.querySelectorAll<HTMLButtonElement>("button"),
  ].find((button) => button.textContent?.trim() === "Editor");
  if (!displayTab) {
    throw new Error("review display tab did not render");
  }
  await actAndFlush(() => {
    displayTab.click();
  });
};

const styleControlButtons = (): HTMLButtonElement[] =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].filter(
    (button) =>
      button.textContent?.trim() === "Split" ||
      button.textContent?.trim() === "Unified"
  );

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
  }
});

describe.if(hasDom)("review Display tab diff style", () => {
  test("desktop keeps the Split/Unified control", async () => {
    await openDisplayTab(false);

    const options = styleControlButtons();
    expect(
      options.map((button) => button.textContent?.trim()).toSorted()
    ).toEqual(["Split", "Unified"]);
    expect(document.body.textContent).not.toContain(
      "unified diffs for the session"
    );
  });

  test("compact hides the control and explains the session behavior", async () => {
    await openDisplayTab(true);

    expect(styleControlButtons()).toHaveLength(0);
    expect(document.body.textContent).toContain(
      "unified diffs for the session"
    );
    // The rest of the tab is unaffected.
    expect(document.body.textContent).toContain("Diff Style");
  });
});
