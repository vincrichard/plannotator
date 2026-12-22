import { afterEach, describe, expect, mock, test } from "bun:test";
import { setTimeout as delay } from "node:timers/promises";

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { valueSetter, forEachInOrder, at, must } from "../test-setup/assert";
import { buildDecisionSpec } from "../utils/decision-spec";
import type {
  DecisionActionId,
  DecisionSpecInput,
} from "../utils/decision-spec";
import { asInstance } from "../utils/values";
import { DecisionControl } from "./decision-control";
import type { DecisionHandler } from "./decision-control";

const hasDom = typeof document !== "undefined";

let root: Root | null = null;
let host: HTMLElement | null = null;

const REVIEW_FEEDBACK: DecisionSpecInput = {
  app: "review",
  gate: true,
  count: 3,
  hasFeedback: true,
  approvalNotesSupported: true,
};
const ANNOTATE_EMPTY: DecisionSpecInput = {
  app: "annotate",
  gate: false,
  count: 0,
  hasFeedback: false,
  approvalNotesSupported: false,
};

const makeHandlers = (): Record<DecisionActionId, ReturnType<typeof mock>> => ({
  primary: mock((_note?: string) => {}),
  "note-with-approval": mock((_note?: string) => {}),
  "request-changes": mock((_note?: string) => {}),
  "note-with-feedback": mock((_note?: string) => {}),
  "approve-with-notes": mock((_note?: string) => {}),
  "discard-and-finish": mock((_note?: string) => {}),
});

const mountControl = async (
  input: DecisionSpecInput,
  handlers: Record<DecisionActionId, DecisionHandler>,
  extraProps: Partial<React.ComponentProps<typeof DecisionControl>> = {}
): Promise<void> => {
  const el = document.createElement("div");
  host = el;
  document.body.append(el);
  const r = createRoot(el);
  root = r;
  await actAndFlush(() => {
    r.render(
      <DecisionControl
        spec={buildDecisionSpec(input)}
        handlers={handlers}
        busy={false}
        isLoading={false}
        {...extraProps}
      />
    );
  });
};

const popover = (): HTMLElement | null =>
  document.querySelector<HTMLElement>("[data-decision-popover]");

const openMenu = async (): Promise<void> => {
  const caret = document.querySelector<HTMLButtonElement>(
    "[data-decision-caret]"
  );
  if (!caret) {
    throw new Error("caret did not render");
  }
  await actAndFlush(() => {
    caret.click();
  });
};

const menuItems = (): HTMLButtonElement[] => [
  ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
];

const clickItem = async (labelPart: string): Promise<void> => {
  const item = menuItems().find((el) => el.textContent?.includes(labelPart));
  if (!item) {
    throw new Error(`menu item containing "${labelPart}" not found`);
  }
  await actAndFlush(() => {
    item.click();
  });
};

const noteInput = (): HTMLTextAreaElement => {
  const el = document.querySelector<HTMLTextAreaElement>(
    "[data-decision-note-input]"
  );
  if (!el) {
    throw new Error("note field did not render");
  }
  return el;
};

const typeNote = async (value: string): Promise<void> => {
  const el = noteInput();
  const setter = valueSetter(
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")
  );
  setter?.call(el, value);
  await actAndFlush(() => {
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const pressKey = async (
  target: EventTarget,
  init: KeyboardEventInit
): Promise<KeyboardEvent> => {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  await actAndFlush(() => {
    target.dispatchEvent(event);
  });
  return event;
};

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
  if (hasDom) {
    document.body.replaceChildren();
  }
});

const confirmButton = () =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (el) => el.textContent === "Discard & approve"
  );

const dialog = () =>
  document.querySelector<HTMLElement>("[data-plannotator-confirm-dialog]");

describe("DecisionControl", () => {
  // Guards the in-flight branches' zero-state flip coming back: the left
  // segment fires the primary and NEVER opens the popover, in both states.
  test.skipIf(!hasDom)(
    "left segment calls handlers.primary and never opens the popover",
    async () => {
      await forEachInOrder([ANNOTATE_EMPTY, REVIEW_FEEDBACK], async (input) => {
        const handlers = makeHandlers();
        await mountControl(input, handlers);
        const primary = must(
          document.querySelector<HTMLButtonElement>("[data-decision-primary]"),
          "primary button"
        );
        await actAndFlush(() => {
          primary.click();
        });
        expect(handlers.primary).toHaveBeenCalledTimes(1);
        expect(popover()).toBeNull();
        await actAndFlush(() => {
          must(root, "root").unmount();
        });
        root = null;
        host?.remove();
        host = null;
        document.body.replaceChildren();
      });
    }
  );

  // Guards a revert to a one-line field: Enter stays a newline, Mod+Enter
  // (both modifier spellings) fires the composer action once, trimmed.
  test.skipIf(!hasDom)(
    "Mod+Enter submits the trimmed note; plain Enter does not submit",
    async () => {
      await forEachInOrder(
        [{ metaKey: true }, { ctrlKey: true }],
        async (modifier) => {
          const handlers = makeHandlers();
          await mountControl(REVIEW_FEEDBACK, handlers);
          await openMenu();
          await clickItem("Send with a note…");
          await typeNote("  ship it  ");

          await pressKey(noteInput(), { key: "Enter" });
          expect(handlers["note-with-feedback"]).not.toHaveBeenCalled();
          expect(popover()?.dataset.decisionPopover).toBe("composer");

          await pressKey(noteInput(), { key: "Enter", ...modifier });
          expect(handlers["note-with-feedback"]).toHaveBeenCalledTimes(1);
          expect(handlers["note-with-feedback"]).toHaveBeenCalledWith(
            "ship it"
          );
          expect(popover()).toBeNull();

          await actAndFlush(() => {
            must(root, "root").unmount();
          });
          root = null;
          host?.remove();
          host = null;
          document.body.replaceChildren();
        }
      );
    }
  );

  // Guards both throwing away a half-typed note and hijacking the host app's
  // own Escape ladder.
  test.skipIf(!hasDom)(
    "Escape ladder: composer keeps the draft, menu consumes, closed propagates",
    async () => {
      const handlers = makeHandlers();
      await mountControl(REVIEW_FEEDBACK, handlers);

      const documentEscapes: KeyboardEvent[] = [];
      const spy = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          documentEscapes.push(event);
        }
      };
      document.addEventListener("keydown", spy);
      try {
        // Rung 1: composer → menu, draft kept.
        await openMenu();
        await clickItem("Send with a note…");
        await typeNote("half a thought");
        await pressKey(noteInput(), { key: "Escape" });
        expect(popover()?.dataset.decisionPopover).toBe("menu");
        expect(documentEscapes.length).toBe(0);
        await clickItem("Send with a note…");
        expect(noteInput().value).toBe("half a thought");
        await pressKey(noteInput(), { key: "Escape" });

        // Rung 2: menu → closed, consumed, focus back on the caret.
        await pressKey(document.activeElement ?? must(popover(), "popover"), {
          key: "Escape",
        });
        expect(popover()).toBeNull();
        expect(documentEscapes.length).toBe(0);
        expect(document.activeElement).toBe(
          document.querySelector("[data-decision-caret]")
        );

        // Rung 3: nothing open → the event is NOT consumed by the control.
        await pressKey(document.body, { key: "Escape" });
        expect(documentEscapes.length).toBe(1);
      } finally {
        document.removeEventListener("keydown", spy);
      }
    }
  );

  // The action stays visually enabled and an empty note refocuses the field —
  // never a disabled-gray submit, never an empty submission.
  test.skipIf(!hasDom)(
    "empty note does not submit and refocuses the field",
    async () => {
      const handlers = makeHandlers();
      await mountControl(REVIEW_FEEDBACK, handlers);
      await openMenu();
      await clickItem("Send with a note…");
      await typeNote("   ");

      const send = must(
        document.querySelector<HTMLButtonElement>(
          "[data-decision-composer-send]"
        ),
        "send button"
      );
      expect(send.disabled).toBe(false);
      await actAndFlush(() => {
        send.click();
      });

      expect(handlers["note-with-feedback"]).not.toHaveBeenCalled();
      expect(popover()?.dataset.decisionPopover).toBe("composer");
      expect(document.activeElement).toBe(noteInput());
    }
  );

  // Guards a refactor that fires the destructive discard without its one
  // confirm, and the cancel path that must return to the open menu.
  test.skipIf(!hasDom)(
    "discard item raises the confirm; confirm fires, cancel returns to the menu",
    async () => {
      const handlers = makeHandlers();
      await mountControl(REVIEW_FEEDBACK, handlers);
      await openMenu();
      await clickItem("Approve, discard 3 annotations…");
      expect(dialog()).not.toBeNull();
      expect(handlers["discard-and-finish"]).not.toHaveBeenCalled();

      // Cancel: back to the open menu, one decision still one click away.
      const cancel = must(
        [...must(dialog(), "dialog").querySelectorAll("button")].find(
          (el) => el.textContent === "Cancel"
        ),
        "Cancel button"
      );
      await actAndFlush(() => {
        cancel.click();
      });
      expect(dialog()).toBeNull();
      expect(popover()?.dataset.decisionPopover).toBe("menu");
      expect(handlers["discard-and-finish"]).not.toHaveBeenCalled();

      // Confirm: exactly one handler call, after confirmation only.
      await clickItem("Approve, discard 3 annotations…");
      const go = must(
        [...must(dialog(), "dialog").querySelectorAll("button")].find(
          // Frozen copy (maintainer-approved): 'Discard & approve'.
          (el) => el.textContent === "Discard & approve"
        ),
        "Discard & approve button"
      );
      await actAndFlush(() => {
        go.click();
      });
      expect(handlers["discard-and-finish"]).toHaveBeenCalledTimes(1);
      expect(dialog()).toBeNull();
    }
  );

  // Guards the Escape leak: when focus has dropped OUTSIDE the popover (Tab
  // past the last item, click on popover padding), the document-level Escape
  // must dismiss AND consume — the host apps' window-level Escape ladders
  // must never also act on the same keypress. A closed control must not
  // consume anything.
  test.skipIf(!hasDom)(
    "outside-focus Escape dismisses fail-closed; closed control does not consume",
    async () => {
      const handlers = makeHandlers();
      await mountControl(REVIEW_FEEDBACK, handlers);

      const windowEscapes: KeyboardEvent[] = [];
      const windowSpy = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          windowEscapes.push(event);
        }
      };
      window.addEventListener("keydown", windowSpy);
      try {
        // Menu open, focus outside: Escape closes and never reaches window.
        await openMenu();
        asInstance(document.activeElement, HTMLElement)?.blur?.();
        const consumed = await pressKey(document.body, { key: "Escape" });
        expect(popover()).toBeNull();
        expect(consumed.defaultPrevented).toBe(true);
        expect(windowEscapes.length).toBe(0);

        // Composer open, focus outside: consume-and-close-ALL (an outside
        // Escape is an outside-dismissal gesture, like an outside click) — and
        // the draft survives the full close.
        await openMenu();
        await clickItem("Send with a note…");
        await typeNote("kept across dismissal");
        asInstance(document.activeElement, HTMLElement)?.blur?.();
        await pressKey(document.body, { key: "Escape" });
        expect(popover()).toBeNull();
        expect(windowEscapes.length).toBe(0);
        await openMenu();
        await clickItem("Send with a note…");
        expect(noteInput().value).toBe("kept across dismissal");
        // back to menu
        await pressKey(noteInput(), { key: "Escape" });
        await pressKey(must(document.activeElement, "activeElement"), {
          key: "Escape",
          // close
        });

        // Closed: the control holds no listener, the ladder gets the event.
        const passedThrough = await pressKey(document.body, { key: "Escape" });
        expect(passedThrough.defaultPrevented).toBe(false);
        expect(windowEscapes.length).toBe(1);
      } finally {
        window.removeEventListener("keydown", windowSpy);
      }
    }
  );

  // Guards the HTML/live-app hang-over-the-page defect: iframe clicks never
  // reach the parent document, so iframe focus must dismiss — but only when
  // the host says the surface is framed.
  test.skipIf(!hasDom)(
    "blur to an iframe dismisses only with dismissOnIframeFocus",
    async () => {
      await forEachInOrder([true, false], async (framed) => {
        const handlers = makeHandlers();
        await mountControl(REVIEW_FEEDBACK, handlers, {
          dismissOnIframeFocus: framed,
        });
        await openMenu();
        expect(popover()).not.toBeNull();

        const iframe = document.createElement("iframe");
        document.body.append(iframe);
        iframe.focus();
        await act(async () => {
          window.dispatchEvent(new Event("blur"));
          await delay(0);
        });

        if (framed) {
          expect(popover()).toBeNull();
        } else {
          expect(popover()).not.toBeNull();
        }

        iframe.remove();
        await actAndFlush(() => {
          must(root, "root").unmount();
        });
        root = null;
        host?.remove();
        host = null;
        document.body.replaceChildren();
      });
    }
  );

  // Guards the menu's keyboard contract: arrow keys rove between the
  // role="menuitem" rows and wrap at both ends.
  test.skipIf(!hasDom)(
    "roving focus: Down/Up move between menu items and wrap",
    async () => {
      const handlers = makeHandlers();
      await mountControl(REVIEW_FEEDBACK, handlers);
      await openMenu();

      const items = menuItems();
      expect(items.length).toBe(3);
      expect(document.activeElement).toBe(at(items, 0));

      const pop = must(popover(), "popover");
      await pressKey(pop, { key: "ArrowDown" });
      expect(document.activeElement).toBe(at(items, 1));
      await pressKey(pop, { key: "ArrowDown" });
      expect(document.activeElement).toBe(at(items, 2));
      await pressKey(pop, { key: "ArrowDown" });
      expect(document.activeElement).toBe(at(items, 0));
      await pressKey(pop, { key: "ArrowUp" });
      expect(document.activeElement).toBe(at(items, 2));
      await pressKey(pop, { key: "End" });
      expect(document.activeElement).toBe(at(items, 2));
      await pressKey(pop, { key: "Home" });
      expect(document.activeElement).toBe(at(items, 0));
    }
  );

  // F6: the spec is live. Without the fallback, deleting the annotations that
  // back an open composer (feedback state -> empty state) leaves the popover
  // rendering an empty shell until Escape.
  test.skipIf(!hasDom)(
    "live spec change that removes the active composer item morphs back to the menu",
    async () => {
      const handlers = makeHandlers();
      await mountControl(REVIEW_FEEDBACK, handlers);
      await openMenu();
      await clickItem("Send with a note");
      expect(popover()?.dataset.decisionPopover).toBe("composer");
      await typeNote("half-typed");

      // The last annotation is deleted elsewhere: the state flips to empty and
      // `note-with-feedback` leaves the spec while the composer is open.
      await actAndFlush(() => {
        must(root, "root").render(
          <DecisionControl
            spec={buildDecisionSpec({
              app: "review",
              gate: true,
              count: 0,
              hasFeedback: false,
              approvalNotesSupported: true,
            })}
            handlers={handlers}
            busy={false}
            isLoading={false}
          />
        );
      });

      // Not an empty shell: the popover is back in menu state with the new items.
      expect(popover()?.dataset.decisionPopover).toBe("menu");
      expect(menuItems().length).toBeGreaterThan(0);
      for (const handler of Object.values(handlers)) {
        expect(handler).not.toHaveBeenCalled();
      }

      // Same rule for an OPEN CONFIRM (L2): the dialog resolves from the live
      // spec, so when its item leaves the spec it closes back to the menu
      // instead of confirming a stale decision.
      await actAndFlush(() => {
        must(root, "root").render(
          <DecisionControl
            spec={buildDecisionSpec(REVIEW_FEEDBACK)}
            handlers={handlers}
            busy={false}
            isLoading={false}
          />
        );
      });
      await clickItem("discard 3");
      expect(confirmButton()).toBeDefined();
      await actAndFlush(() => {
        must(root, "root").render(
          <DecisionControl
            spec={buildDecisionSpec({
              app: "review",
              gate: true,
              count: 0,
              hasFeedback: false,
              approvalNotesSupported: true,
            })}
            handlers={handlers}
            busy={false}
            isLoading={false}
          />
        );
      });
      expect(confirmButton()).toBeUndefined();
      expect(popover()?.dataset.decisionPopover).toBe("menu");
      expect(handlers["discard-and-finish"]).not.toHaveBeenCalled();
    }
  );
});
