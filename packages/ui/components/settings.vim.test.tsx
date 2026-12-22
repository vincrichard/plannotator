import { afterEach, describe, expect, test } from "bun:test";

import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { configStore } from "../config";
import { actAndFlush } from "../test-setup/act";
import { Settings } from "./settings";

const hasDom = typeof document !== "undefined";
let root: Root | null = null;
let host: HTMLElement | null = null;

const buttonWithExactText = (text: string): HTMLButtonElement => {
  const button = [
    ...document.querySelectorAll<HTMLButtonElement>("button"),
  ].find((candidate) => candidate.textContent?.trim() === text);
  if (!button) {
    throw new Error(`Button labelled "${text}" did not render`);
  }
  return button;
};

const mountSettings = async (
  mode: "plan" | "annotate" | "review"
): Promise<void> => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await actAndFlush(() => {
    root?.render(
      <Settings
        taterMode={false}
        onTaterModeChange={() => {}}
        mode={mode}
        externalOpen
      />
    );
  });
};

describe("Settings Vim panel", () => {
  afterEach(async () => {
    const mountedRoot = root;
    if (mountedRoot) {
      await actAndFlush(() => {
        mountedRoot.unmount();
      });
    }
    root = null;
    host?.remove();
    host = null;
    configStore.set("vimModeEnabled", false);
    configStore.set("vimHudEnabled", false);
    configStore.set("vimHudKeyPanelEnabled", true);
    if (hasDom) {
      document.body.replaceChildren();
    }
  });

  test.skipIf(!hasDom)(
    "keeps Vim configuration in a dedicated plan settings panel",
    async () => {
      configStore.set("vimModeEnabled", false);
      configStore.set("vimHudEnabled", false);
      configStore.set("vimHudKeyPanelEnabled", true);
      await mountSettings("plan");

      await actAndFlush(() => {
        buttonWithExactText("Vim").click();
      });

      const vimToggle = document.querySelector<HTMLButtonElement>(
        'button[role="switch"][aria-label="Vim controls"]'
      );
      const hudToggle = document.querySelector<HTMLButtonElement>(
        'button[role="switch"][aria-label="Vim HUD"]'
      );
      const keyPanelToggle = document.querySelector<HTMLButtonElement>(
        'button[role="switch"][aria-label="Key panel"]'
      );
      expect(vimToggle).not.toBeNull();
      expect(hudToggle?.disabled).toBe(true);
      expect(keyPanelToggle?.disabled).toBe(true);
      expect(document.body.textContent).toContain("Learn while you navigate");

      await actAndFlush(() => {
        vimToggle?.click();
      });
      expect(hudToggle?.disabled).toBe(false);
      expect(keyPanelToggle?.disabled).toBe(true);

      await actAndFlush(() => {
        hudToggle?.click();
      });
      expect(keyPanelToggle?.disabled).toBe(false);
      expect(keyPanelToggle?.getAttribute("aria-checked")).toBe("true");

      await actAndFlush(() => {
        keyPanelToggle?.click();
      });
      expect(configStore.get("vimHudKeyPanelEnabled")).toBe(false);

      await actAndFlush(() => {
        buttonWithExactText("Shortcuts").click();
      });
      expect(
        document.querySelector(
          'button[role="switch"][aria-label="Vim controls"]'
        )
      ).toBeNull();
      expect(
        document.querySelector('button[role="switch"][aria-label="Vim HUD"]')
      ).toBeNull();
      expect(
        document.querySelector('button[role="switch"][aria-label="Key panel"]')
      ).toBeNull();
    }
  );

  test.skipIf(!hasDom)(
    "does not offer document Vim settings in code review",
    async () => {
      await mountSettings("review");

      expect(
        [...document.querySelectorAll<HTMLButtonElement>("button")].some(
          (candidate) => candidate.textContent?.trim() === "Vim"
        )
      ).toBe(false);
    }
  );

  test.skipIf(!hasDom)(
    "offers the dedicated Vim panel in annotate mode",
    async () => {
      await mountSettings("annotate");

      await actAndFlush(() => {
        buttonWithExactText("Vim").click();
      });

      expect(
        document.querySelector(
          'button[role="switch"][aria-label="Vim controls"]'
        )
      ).not.toBeNull();
    }
  );

  test.skipIf(!hasDom)(
    "exposes modal semantics and closes on Escape",
    async () => {
      await mountSettings("plan");
      const dialog = document.querySelector<HTMLElement>("dialog[open]");
      expect(dialog?.getAttribute("aria-labelledby")).toBe(
        "plannotator-settings-title"
      );

      await actAndFlush(() => {
        dialog?.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          })
        );
      });

      expect(document.querySelector("dialog[open]")).toBeNull();
    }
  );
});
