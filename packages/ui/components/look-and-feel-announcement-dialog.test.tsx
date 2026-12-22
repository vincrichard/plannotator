import { afterEach, describe, expect, mock, test } from "bun:test";

import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { LookAndFeelAnnouncementDialog } from "./look-and-feel-announcement-dialog";

const hasDom = typeof document !== "undefined";
let root: Root | null = null;
let host: HTMLElement | null = null;

const mountDialog = async (
  props: {
    gridEnabled?: boolean;
    onToggleGrid?: (enabled: boolean) => void;
    onDismiss?: () => void;
  } = {}
) => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await actAndFlush(() => {
    root?.render(
      <LookAndFeelAnnouncementDialog
        isOpen
        gridEnabled={props.gridEnabled ?? true}
        onToggleGrid={props.onToggleGrid ?? (() => {})}
        onDismiss={props.onDismiss ?? (() => {})}
      />
    );
  });
};

const option = (label: string): HTMLButtonElement => {
  const match = [
    ...document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
  ].find((button) => button.textContent?.includes(label));
  if (!match) {
    throw new Error(`Missing ${label} option`);
  }
  return match;
};

describe("LookAndFeelAnnouncementDialog", () => {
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

  test.skipIf(!hasDom)(
    "renders only the Grid/Clean decision as a labelled modal",
    async () => {
      await mountDialog();

      const dialog = document.querySelector("dialog[open]");
      expect(dialog?.getAttribute("aria-modal")).toBe("true");
      expect(dialog?.textContent).not.toContain("0.20.0");
      expect(dialog?.textContent).not.toContain("release notes");
      expect(dialog?.querySelectorAll("button[aria-pressed]")).toHaveLength(2);
      expect(option("Grid").getAttribute("aria-pressed")).toBe("true");
      expect(option("Clean").getAttribute("aria-pressed")).toBe("false");
    }
  );

  test.skipIf(!hasDom)(
    "exposes the real choice and a single completion action",
    async () => {
      const onToggleGrid = mock(() => {});
      const onDismiss = mock(() => {});
      await mountDialog({ onToggleGrid, onDismiss });

      await actAndFlush(() => {
        option("Clean").click();
      });
      expect(onToggleGrid).toHaveBeenCalledWith(false);

      const continueButton = [
        ...document.querySelectorAll<HTMLButtonElement>("button"),
      ].find((button) => button.textContent === "Continue");
      if (!continueButton) {
        throw new Error("missing Continue button");
      }
      expect(document.activeElement).toBe(continueButton);

      await actAndFlush(() => {
        continueButton?.click();
      });
      expect(onDismiss).toHaveBeenCalledTimes(1);
    }
  );

  test.skipIf(!hasDom)(
    "Escape resolves the displayed choice and restores prior focus",
    async () => {
      const prior = document.createElement("button");
      prior.textContent = "Prior";
      document.body.append(prior);
      prior.focus();
      const onDismiss = mock(() => {});
      await mountDialog({ onDismiss });

      await actAndFlush(() => {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
        );
      });

      expect(onDismiss).toHaveBeenCalledTimes(1);
      await actAndFlush(() => {
        root?.unmount();
      });
      root = null;
      expect(document.activeElement).toBe(prior);
    }
  );
});
