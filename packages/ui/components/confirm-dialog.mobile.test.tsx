import { afterEach, describe, expect, mock, test } from "bun:test";
import { setTimeout as delay } from "node:timers/promises";

import React, { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { ConfirmDialog } from "./confirm-dialog";

const hasDom = typeof document !== "undefined";

let root: Root | null = null;
let host: HTMLElement | null = null;

interface HarnessProps {
  readonly onClose?: () => void;
  readonly onConfirm?: () => void;
  readonly showCancel?: boolean;
}

const Harness = ({ onClose, onConfirm, showCancel = false }: HarnessProps) => {
  const [isOpen, setIsOpen] = useState(true);

  return (
    <ConfirmDialog
      isOpen={isOpen}
      onClose={() => {
        onClose?.();
        setIsOpen(false);
      }}
      {...(onConfirm === undefined ? {} : { onConfirm })}
      title="Discard changes?"
      message="This action cannot be undone."
      confirmText="Discard"
      cancelText="Keep editing"
      showCancel={showCancel}
      variant="warning"
    />
  );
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

describe("ConfirmDialog mobile foundation", () => {
  test.skipIf(!hasDom)(
    "uses the safe visible viewport and touch-safe actions",
    async () => {
      await mount(<Harness showCancel />);

      const popup = document.querySelector<HTMLElement>(
        '[data-plannotator-confirm-dialog="true"]'
      );
      const overlay = document.querySelector<HTMLElement>(
        ".pn-visible-viewport-overlay"
      );
      const actions = [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[data-pn-touch-target="true"]'
        ),
      ];

      expect(popup?.getAttribute("role")).toBe("dialog");
      expect(overlay).not.toBeNull();
      expect(actions.map((button) => button.textContent)).toEqual([
        "Keep editing",
        "Discard",
      ]);
      const [firstAction] = actions;
      if (!firstAction) {
        throw new Error("missing first action");
      }
      expect(document.activeElement).toBe(firstAction);
    }
  );

  test.skipIf(!hasDom)(
    "contains Escape and restores focus to the prior control",
    async () => {
      const prior = document.createElement("button");
      prior.textContent = "Open warning";
      document.body.append(prior);
      prior.focus();
      const onClose = mock(() => {});

      await mount(<Harness showCancel onClose={onClose} />);
      expect(document.activeElement?.textContent).toBe("Keep editing");

      await actAndFlush(() => {
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          })
        );
      });

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(
        document.querySelector("[data-plannotator-confirm-dialog]")
      ).toBeNull();
      expect(document.activeElement).toBe(prior);
    }
  );

  test.skipIf(!hasDom)(
    "preserves the established non-dismissible backdrop",
    async () => {
      const onClose = mock(() => {});
      await mount(<Harness showCancel onClose={onClose} />);
      const backdrop = document.querySelector<HTMLElement>(
        '[data-slot="dialog-overlay"]'
      );

      await actAndFlush(() => {
        backdrop?.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true })
        );
        backdrop?.dispatchEvent(
          new PointerEvent("pointerup", { bubbles: true })
        );
        backdrop?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(onClose).not.toHaveBeenCalled();
      expect(
        document.querySelector("[data-plannotator-confirm-dialog]")
      ).not.toBeNull();
    }
  );

  test.skipIf(!hasDom)(
    "keeps the established command-enter confirmation shortcut",
    async () => {
      const onConfirm = mock(() => {});
      await mount(<Harness onConfirm={onConfirm} />);

      await actAndFlush(() => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            metaKey: true,
            bubbles: true,
            cancelable: true,
          })
        );
      });

      expect(onConfirm).toHaveBeenCalledTimes(1);
    }
  );
});
