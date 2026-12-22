import { afterEach, describe, expect, test } from "bun:test";

import type { AnnotateAgentTerminalSide } from "@plannotator/ui/utils/annotate-agent-terminal";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { act } from "../testing/async";
import {
  AgentTerminalDisplayPopover,
  DEFAULT_DISPLAY_SETTINGS,
} from "./annotate-agent-terminal-panel";
import type { AgentTerminalDisplaySettings } from "./annotate-agent-terminal-panel";

/**
 * The Display popover's reset button (DOM-gated).
 *
 * "Reset terminal display settings" must do exactly what its label says:
 * reset the DISPLAY settings. Position (left/right/hidden) is a durable
 * layout preference persisted to config.json through onSideChange — the
 * regression this guards is the reset button also firing onSideChange("left"),
 * silently overwriting a user's chosen right/hidden placement with no
 * disclosure. The Position segmented control stays the one explicit way to
 * change placement.
 */

const hasDom = typeof document !== "undefined";
let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) {
    await act(() => root?.unmount());
  }
  root = null;
  host?.remove();
  host = null;
  if (hasDom) {
    document.body.replaceChildren();
  }
});

const NON_DEFAULT_SETTINGS: AgentTerminalDisplaySettings = {
  fontFamily: "geist",
  fontSize: 18,
  fontWeight: "light",
  lineHeight: 1.35,
};

const mountPopover = async (options: {
  side: AnnotateAgentTerminalSide;
  onChange: (updates: Partial<AgentTerminalDisplaySettings>) => void;
  onSideChange: (side: AnnotateAgentTerminalSide) => void;
}): Promise<void> => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(() => {
    root?.render(
      <AgentTerminalDisplayPopover
        settings={NON_DEFAULT_SETTINGS}
        side={options.side}
        onChange={(...args) => {
          options.onChange(...args);
        }}
        onSideChange={(...args) => {
          options.onSideChange(...args);
        }}
        defaultOpen
      />
    );
  });
};

const resetButton = (): HTMLButtonElement => {
  const button = document.querySelector<HTMLButtonElement>(
    'button[aria-label="Reset terminal display settings"]'
  );
  if (!button) {
    throw new Error("reset button missing (popover did not open)");
  }
  return button;
};

describe.if(hasDom)("agent terminal Display popover reset", () => {
  test("reset restores the display defaults and leaves the side/placement untouched", async () => {
    const changes: Partial<AgentTerminalDisplaySettings>[] = [];
    const sideChanges: AnnotateAgentTerminalSide[] = [];
    await mountPopover({
      side: "right",
      onChange: (updates) => {
        changes.push(updates);
      },
      onSideChange: (side) => {
        sideChanges.push(side);
      },
    });

    await act(() => {
      resetButton().click();
    });

    // Display settings reset to the defaults through the panel's one
    // sanitized update path...
    expect(changes).toEqual([DEFAULT_DISPLAY_SETTINGS]);
    // ...and the durable placement preference is NOT touched: a user who
    // chose "right" (or "hidden") keeps it.
    expect(sideChanges).toEqual([]);
  });

  test("the Position control stays the explicit way to change placement", async () => {
    const sideChanges: AnnotateAgentTerminalSide[] = [];
    await mountPopover({
      side: "left",
      onChange: () => {},
      onSideChange: (side) => {
        sideChanges.push(side);
      },
    });

    const rightOption = [...document.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Right"
    );
    if (!rightOption) {
      throw new Error('Position "Right" option missing');
    }
    await act(() => {
      rightOption.click();
    });

    expect(sideChanges).toEqual(["right"]);
  });
});
