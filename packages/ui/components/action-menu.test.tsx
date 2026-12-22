import { afterEach, describe, expect, test } from "bun:test";

import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { useVimDocumentFocus } from "../hooks/use-vim-document-focus";
import { actAndFlush } from "../test-setup/act";
import { ActionMenu } from "./action-menu";

const hasDom = typeof document !== "undefined";
let root: Root | null = null;
let host: HTMLElement | null = null;

const renderMenu = async (
  panelWidth?: "default" | "wide"
): Promise<HTMLElement> => {
  host = document.createElement("div");
  document.body.append(host);
  const r = createRoot(host);
  root = r;
  await actAndFlush(() => {
    r.render(
      <ActionMenu
        panelWidth={panelWidth}
        renderTrigger={({ toggleMenu }) => (
          <button type="button" onClick={toggleMenu}>
            Open
          </button>
        )}
      >
        {() => <div>Panel</div>}
      </ActionMenu>
    );
  });
  const trigger = host.querySelector("button");
  if (!trigger) {
    throw new Error("ActionMenu trigger did not render");
  }
  await actAndFlush(() => {
    trigger.click();
  });
  const panel = [...host.querySelectorAll("div")].find(
    (element) =>
      element.textContent === "Panel" && element.classList.contains("absolute")
  );
  if (!panel) {
    throw new Error("ActionMenu panel did not open");
  }
  return panel;
};

describe("ActionMenu panel geometry", () => {
  afterEach(async () => {
    if (root) {
      const r = root;
      await actAndFlush(() => {
        r.unmount();
      });
    }
    root = null;
    host?.remove();
    host = null;
  });

  test.skipIf(!hasDom)(
    "keeps the default width for unrelated consumers",
    async () => {
      const panel = await renderMenu();
      expect(panel.classList.contains("w-56")).toBe(true);
      expect(panel.classList.contains("w-64")).toBe(false);
    }
  );

  test.skipIf(!hasDom)(
    "offers an opt-in wide panel for three-mode pickers",
    async () => {
      const panel = await renderMenu("wide");
      expect(panel.classList.contains("w-64")).toBe(true);
      expect(panel.classList.contains("w-56")).toBe(false);
    }
  );
});

describe("ActionMenu Escape with vim document focus", () => {
  afterEach(async () => {
    if (root) {
      const r = root;
      await actAndFlush(() => {
        r.unmount();
      });
    }
    root = null;
    host?.remove();
    host = null;
  });

  // Regression: useVimDocumentFocus registers its document-level Escape
  // handler before the popover's (the vim hook mounts with the app; the
  // popover hook registers on open). Without the [data-pn-dismissable-popover]
  // entry in BLOCKING_OVERLAY_SELECTOR, vim reclaims focus and preventDefaults
  // first, the popover's handler then skips the defaultPrevented event, and
  // the menu never closes.
  test.skipIf(!hasDom)(
    "Escape closes an open menu instead of vim reclaiming focus",
    async () => {
      const focusCalls: number[] = [];
      const VimHarness: React.FC = () => {
        useVimDocumentFocus({
          enabled: true,
          blocked: false,
          focusDocument: () => {
            focusCalls.push(1);
            return true;
          },
        });
        return null;
      };

      host = document.createElement("div");
      document.body.append(host);
      const r = createRoot(host);
      root = r;
      await actAndFlush(() => {
        r.render(
          <>
            <VimHarness />
            <ActionMenu
              renderTrigger={({ toggleMenu }) => (
                <button type="button" onClick={toggleMenu}>
                  Open
                </button>
              )}
            >
              {() => <div>Panel</div>}
            </ActionMenu>
          </>
        );
      });

      const trigger = host.querySelector("button");
      if (!trigger) {
        throw new Error("ActionMenu trigger did not render");
      }
      await actAndFlush(() => {
        trigger.click();
      });
      expect(
        host.querySelector("[data-pn-dismissable-popover]")
      ).not.toBeNull();

      // mount-time autofocus may have fired
      const callsBeforeEscape = focusCalls.length;

      await actAndFlush(() => {
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          })
        );
      });

      // The menu closed, and the vim handler did NOT reclaim focus on this Escape.
      expect(host.querySelector("[data-pn-dismissable-popover]")).toBeNull();
      expect(focusCalls.length).toBe(callsBeforeEscape);
    }
  );
});
