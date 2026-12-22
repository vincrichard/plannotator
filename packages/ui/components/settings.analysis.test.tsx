import { afterEach, describe, expect, test } from "bun:test";

import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { Settings } from "./settings";

const hasDom = typeof document !== "undefined";
let host: HTMLDivElement | null = null;
let root: Root | null = null;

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

describe("Settings Analysis tab", () => {
  test.skipIf(!hasDom)(
    "shows both independent analysis layer toggles",
    async () => {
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
          />
        );
      });

      const analysisTab = [
        ...document.querySelectorAll<HTMLButtonElement>("button"),
      ].find((button) => button.textContent?.trim() === "Analysis");
      await actAndFlush(() => {
        analysisTab?.click();
      });

      const switches = [...document.querySelectorAll('[role="switch"]')];
      expect(switches.length).toBeGreaterThanOrEqual(2);
      // Deliberate label locks: these two layer names are maintainer-frozen.
      expect(document.body.textContent).toContain("Semantic changes");
      expect(document.body.textContent).toContain("Call flow");
    }
  );
});
