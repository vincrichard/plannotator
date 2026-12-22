import { afterEach, describe, expect, mock, test } from "bun:test";

import { configStore } from "@plannotator/ui/config";
import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { act } from "../testing/helpers";
import { reviewState } from "../testing/review-state";
import { ReviewDockRightActions } from "./review-dock-right-actions";
import { ReviewStateProvider } from "./review-state-context";

const hasDom = typeof document !== "undefined";
let root: Root | null = null;
let host: HTMLElement | null = null;
let originalDiffStyle: "split" | "unified" = "split";

afterEach(async () => {
  if (root) {
    await act(() => root?.unmount());
  }
  root = null;
  host?.remove();
  host = null;
  configStore.set("diffStyle", originalDiffStyle);
});

describe("ReviewDockRightActions", () => {
  test.skipIf(!hasDom)(
    "removes dense dock actions from the compact tab strip",
    async () => {
      originalDiffStyle = configStore.get("diffStyle");
      configStore.set("diffStyle", "unified");
      const onDiffStyleChange = mock(() => {});
      const state = reviewState({
        diffStyle: "unified",
        onDiffStyleChange,
        isCompactTouchLayout: true,
        allFilesAllCollapsed: false,
        onToggleAllFilesCollapsed: () => {},
      });

      host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
      await act(() =>
        root?.render(
          <ReviewStateProvider value={state}>
            <ReviewDockRightActions activePanel={undefined} />
          </ReviewStateProvider>
        )
      );

      expect(host?.querySelector("button")).toBeNull();
      expect(onDiffStyleChange).not.toHaveBeenCalled();
      expect(configStore.get("diffStyle")).toBe("unified");
    }
  );

  test.skipIf(!hasDom)(
    "preserves desktop split and options controls",
    async () => {
      const state = reviewState({
        diffStyle: "unified",
        onDiffStyleChange: mock(() => {}),
        isCompactTouchLayout: false,
        allFilesAllCollapsed: false,
        onToggleAllFilesCollapsed: () => {},
      });

      host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
      await act(() =>
        root?.render(
          <ReviewStateProvider value={state}>
            <ReviewDockRightActions activePanel={undefined} />
          </ReviewStateProvider>
        )
      );

      expect(
        [...host.querySelectorAll("button")].some(
          (button) => button.textContent === "Split"
        )
      ).toBe(true);
      expect(
        [...host.querySelectorAll("button")].some(
          (button) => button.title === "Diff display options"
        )
      ).toBe(true);
    }
  );
});
