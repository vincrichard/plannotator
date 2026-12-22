/**
 * The Mark read / Archive toast on a phone: one line and Undo, never the
 * desktop's sentence, its second line and Reply (on an iPhone those wrapped
 * to 171 px over the reply foot). The desktop toast is unchanged.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from the test.yml DOM list.
 */
import { afterEach, expect, test } from "bun:test";

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { markReadToast } from "./mark-read";
import { NoDom, find, findAs, hasDom, must } from "./testing/helpers";

const toastModule = hasDom ? await import("./components/toast") : null;
const InboxToast = toastModule?.InboxToast ?? NoDom;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const render = (
  phone: boolean,
  onUndo: () => void,
  onReply: () => void
): HTMLElement => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  // An agent stopped on the thread: the desktop warns and offers Reply.
  const copy = markReadToast(
    {
      subject: "Stripe 409 on the retry worker",
      author: {
        kind: "agent",
        name: "Claude Code",
        host: "claude-code",
        session: null,
      },
      questions: {
        open: 1,
        picked: 0,
        stopped: true,
        holds_up: [],
        prompt: null,
      },
    },
    1
  );
  act(() => {
    must(root).render(
      <InboxToast
        toast={{ id: 1, ...copy, onUndo, onReply }}
        onDismiss={() => {}}
        phone={phone}
      />
    );
  });
  return find(host, "[data-inbox-toast]");
};

test.skipIf(!hasDom)("a phone: the short line and Undo, which undoes", () => {
  let undone = 0;
  const toast = render(
    true,
    () => {
      undone += 1;
    },
    () => {}
  );
  expect(toast.querySelector(".ib-tline")?.textContent).toBe(
    "Read. Moved to Quiet."
  );
  // One line (inbox.css .ib-tone): the thread's banner says the rest.
  expect(toast.querySelector(".ib-tline")?.classList.contains("ib-tone")).toBe(
    true
  );
  expect(toast.querySelector("small")).toBeNull();
  const buttons = [...toast.querySelectorAll("button")].map((b) =>
    b.textContent?.trim()
  );
  expect(buttons).toEqual(["Undo"]);
  act(() => {
    findAs(toast, "[data-toast-undo]", HTMLButtonElement).click();
  });
  expect(undone).toBe(1);
});

test.skipIf(!hasDom)(
  "a phone: an error (no short line) keeps its words whole and may wrap, with a close",
  () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => {
      must(root).render(
        <InboxToast
          toast={{
            id: 2,
            text: "The thread did not change: the Inbox could not be reached.",
            warn: true,
          }}
          onDismiss={() => {}}
          phone
        />
      );
    });
    const toast = find(host, "[data-inbox-toast]");
    const line = find(toast, ".ib-tline");
    expect(line.textContent).toBe(
      "The thread did not change: the Inbox could not be reached."
    );
    expect(line.classList.contains("ib-tone")).toBe(false);
    expect(toast.querySelector('[aria-label="Dismiss"]')).not.toBeNull();
  }
);

test.skipIf(!hasDom)(
  "a desktop window: the sentence, its details, Reply, Undo and the close",
  () => {
    const toast = render(
      false,
      () => {},
      () => {}
    );
    expect(toast.querySelector(".ib-tline")).toBeNull();
    expect(toast.querySelector(".ib-tmsg span")?.textContent).toContain(
      "moved to Quiet"
    );
    expect(toast.querySelector("small")?.textContent).toContain(
      "was stopped on it"
    );
    expect(toast.querySelector("[data-toast-reply]")).not.toBeNull();
    expect(toast.querySelector("[data-toast-undo]")).not.toBeNull();
    expect(toast.querySelector('[aria-label="Dismiss"]')).not.toBeNull();
  }
);
