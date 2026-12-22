/** How the person is acting on the window (a key or a pointer), and where focus is or goes. */

import { unsentReply } from "../unsent";

/**
 * The person's last way of acting: a key, or a pointer (a mouse, a finger,
 * a pen). The window moves focus for the person (to a closed thread's row, to
 * the row now in a gone row's slot, to the first row Show brought in) only
 * after a key: after a mouse or a tap it would put a row under the keyboard
 * that the person never chose, and `E` would mark it read.
 */
let lastInput: "keyboard" | "pointer" | null = null;
if (typeof window !== "undefined") {
  window.addEventListener(
    "keydown",
    () => {
      lastInput = "keyboard";
    },
    true
  );
  window.addEventListener(
    "pointerdown",
    () => {
      lastInput = "pointer";
    },
    true
  );
  // A screen reader (or switch access) presses a control with a click that no key or pointer came
  // before, and that counts no clicks (`detail` 0): the person is not using a mouse.
  window.addEventListener(
    "click",
    (event) => {
      if (event.detail === 0) {
        lastInput = "keyboard";
      }
    },
    true
  );
}

/**
 * The element the person aimed a key at on purpose: one with keyboard focus
 * (`:focus-visible`). A row that holds focus because it was clicked, or because
 * the window put focus there after a mouse action, is not.
 */
export const keyboardFocused = (el: Element): boolean => {
  try {
    return el.matches(":focus-visible");
  } catch {
    // A DOM without the selector (tests): focus counts.
    return true;
  }
};

export const lastWasKey = (): boolean => lastInput === "keyboard";

/** A field that takes typing. */
export const isTextField = (element: Element | null): boolean =>
  element instanceof HTMLElement &&
  (element.tagName === "TEXTAREA" ||
    element.tagName === "INPUT" ||
    element.isContentEditable);

/** A reply is being typed: the box holds unsent text, or a text field has focus. The one-time dialogs wait. */
export const replyInProgress = (): boolean =>
  unsentReply() !== null || isTextField(document.activeElement);

/** Nothing holds focus: whatever had it left the page. */
export const focusLost = (): boolean =>
  document.activeElement === null || document.activeElement === document.body;

/** A row of the list on screen, by its thread (one element per row: the wide, two-line or phone row). */
export const rowElement = (
  body: ParentNode,
  threadId: string
): HTMLElement | null =>
  body.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(threadId)}"]`);

/** Focus the first element on screen that matches one of `selectors`, in order (a list draws some rows twice, one hidden). */
export const focusFirst = (selectors: readonly string[]): void => {
  for (const selector of selectors) {
    const el = [...document.querySelectorAll<HTMLElement>(selector)].find(
      (candidate) => candidate.getClientRects().length > 0
    );
    if (el) {
      el.focus();
      return;
    }
  }
};
