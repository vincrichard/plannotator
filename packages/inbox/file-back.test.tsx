/**
 * The way back to the list while a file is open beside the thread (design
 * record "inbox-file-back-to-list", variant 1, approved 2026-10-12): the
 * whole window (InboxApp) over a REAL Inbox server in a temp data dir (its own
 * process, tests/helpers/inbox-dom-server.ts). What is proved: `‹ Inbox` leads
 * the thread header only while a file hides the list on a desktop, and the
 * thread's own × goes while it shows; a click closes the file (through the
 * pane's unsaved-comment question, as the file's × does), brings the sidebar
 * and the list back with the thread still open, and puts focus on the
 * thread's row; it names the project when the list is filtered; with no file
 * open the header is as before. The compiled-binary proof is
 * tests/e2e/inbox-attachments.spec.ts.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from the test.yml DOM list.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAsync, settle, until } from "./testing/act";
import {
  NoDom,
  SilentEventSource,
  bodyText,
  find,
  findAs,
  hasDom,
  isText,
  must,
  readGlobal,
  setGlobal,
  shapeOf,
  stubFetch,
  urlOf,
} from "./testing/helpers";
import { askInbox, bootInbox } from "./testing/inbox-process";
import type { InboxProcess } from "./testing/inbox-process";

const appModule = hasDom ? await import("./app") : null;
const InboxApp = appModule?.InboxApp ?? NoDom;

let inbox: InboxProcess<World> | null = null;
/** One seeded project per test: the window keeps the first server session it saw, so every test shares one server. */
interface World {
  project: string;
  stopped: string;
  waiting: string;
  mixed: string;
  update: string;
  same: string;
  sameUpdate: string;
  picked: string;
  pickedUpdate: string;
  filed: string;
  attachment: string;
}

const isWorld = shapeOf<World>({
  project: isText,
  stopped: isText,
  waiting: isText,
  mixed: isText,
  update: isText,
  same: isText,
  sameUpdate: isText,
  picked: isText,
  pickedUpdate: isText,
  filed: isText,
  attachment: isText,
});
let worlds: World[] = [];
let ids: World = {
  project: "",
  stopped: "",
  waiting: "",
  mixed: "",
  update: "",
  same: "",
  sameUpdate: "",
  picked: "",
  pickedUpdate: "",
  filed: "",
  attachment: "",
};
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedEventSource: unknown;

const loopback = async (path: string, method = "GET", body?: string) =>
  await askInbox(must(inbox).port, path, method, body);

const TESTS = 4;

beforeAll(async () => {
  if (!hasDom) {
    return;
  }
  inbox = await bootInbox({ name: "fileback", tests: TESTS, world: isWorld });
  ({ worlds } = inbox);
});

afterAll(async () => {
  if (!hasDom) {
    return;
  }
  await inbox?.stop();
  inbox = null;
});

beforeEach(() => {
  if (!hasDom) {
    return;
  }
  ids = must(worlds.shift());
  savedFetch = globalThis.fetch;
  globalThis.fetch = stubFetch(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = urlOf(input);
      const method = init?.method ?? "GET";
      const body = bodyText(init);
      const answer = await loopback(path, method, body);
      return new Response(answer.text, {
        status: answer.status,
        headers: { "Content-Type": "application/json" },
      });
    }
  );
  savedEventSource = readGlobal("EventSource");
  // The event stream is not needed: every action reads the list again itself.
  setGlobal("EventSource", SilentEventSource);
  window.location.hash = "";
});

afterEach(() => {
  if (!hasDom) {
    return;
  }
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  setGlobal("EventSource", savedEventSource);
});

const renderApp = async (hash = "") => {
  window.location.hash = hash;
  host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(must(host));
    root.render(<InboxApp />);
  });
  await settle();
  return host;
};

const back = (el: ParentNode) =>
  el.querySelector<HTMLButtonElement>(
    "section.ib-pane .ib-phead [data-file-back]"
  );
const closeThread = (el: ParentNode) =>
  el.querySelector(
    'section.ib-pane .ib-phead button[aria-label="Close the thread"]'
  );
const sidebarState = (el: ParentNode) =>
  el.querySelector<HTMLElement>(".ib-sb")?.dataset.state ?? null;
const listRow = (el: ParentNode, threadId: string) =>
  el.querySelector<HTMLElement>(
    `.ib-listcol .ib-lbody [data-thread-id="${threadId}"]`
  );

test.skipIf(!hasDom)(
  "with a file open beside the thread, ‹ Inbox leads the header and brings the list back",
  async () => {
    const el = await renderApp(`#thread=${ids.filed}&file=${ids.attachment}`);
    await until(
      () => el.querySelector(".ib-view") !== null && back(el) !== null,
      "the file beside the thread"
    );
    // The list and the sidebar are hidden by the file; the way back leads, ahead of Archive, and the thread's × is gone.
    expect(el.querySelector(".ib-listcol")).toBeNull();
    expect(sidebarState(el)).toBe("collapsed");
    const head = find(el, "section.ib-pane .ib-phead");
    expect(head.firstElementChild).toBe(back(el));
    expect(must(back(el)).getAttribute("aria-label")).toBe("Back to Inbox");
    expect(must(back(el)).textContent?.trim()).toBe("Inbox");
    expect(must(back(el)).title).toBe("Close notes.md and show the list");
    expect(closeThread(el)).toBeNull();
    expect(el.querySelector("[data-stack-back]")).toBeNull();

    await actAsync(() => {
      must(back(el)).click();
    });
    await until(
      () =>
        el.querySelector(".ib-view") === null &&
        listRow(el, ids.filed) !== null,
      "the list back beside the thread"
    );
    // The file closed; the thread is still open beside the list, the sidebar back to the saved choice (open).
    expect(window.location.hash).toContain(`thread=${ids.filed}`);
    expect(window.location.hash).not.toContain("file=");
    expect(
      el.querySelector(`section.ib-pane[data-thread-id="${ids.filed}"]`)
    ).not.toBeNull();
    expect(sidebarState(el)).toBe("expanded");
    // The header is as it is with no file: no way back, the thread's × again.
    expect(back(el)).toBeNull();
    expect(closeThread(el)).not.toBeNull();
    // Focus on this thread's row in the list, and one line for a screen reader.
    await until(
      () => document.activeElement === listRow(el, ids.filed),
      "focus on the thread row"
    );
    await until(
      () =>
        el.querySelector("[data-inbox-live]")?.textContent ===
        "Inbox list shown. notes.md closed.",
      "the live region"
    );
  }
);

test.skipIf(!hasDom)(
  "with the list filtered to a project, the way back names the project",
  async () => {
    const el = await renderApp(
      `#project=${ids.project}&thread=${ids.filed}&file=${ids.attachment}`
    );
    await until(() => back(el) !== null, "the way back");
    const name = must(back(el)).textContent?.trim() ?? "";
    expect(name).toMatch(/^billing-\d+$/u);
    expect(must(back(el)).getAttribute("aria-label")).toBe(`Back to ${name}`);
    await actAsync(() => {
      must(back(el)).click();
    });
    await until(() => listRow(el, ids.filed) !== null, "the project list back");
    expect(window.location.hash).toContain(`project=${ids.project}`);
    await until(
      () => document.activeElement === listRow(el, ids.filed),
      "focus on the thread row"
    );
  }
);

test.skipIf(!hasDom)(
  "a typed comment in the open file asks first, as the file close does; Keep writing stays",
  async () => {
    const el = await renderApp(`#thread=${ids.filed}&file=${ids.attachment}`);
    await until(
      () => el.querySelector(".ib-view") !== null && back(el) !== null,
      "the file beside the thread"
    );
    // A comment composer with words in it (Plannotator's popover draws in a portal on the page).
    const popover = document.createElement("div");
    popover.dataset.commentPopover = "";
    const area = document.createElement("textarea");
    area.value = "Not saved yet";
    popover.append(area);
    document.body.append(popover);
    try {
      await actAsync(() => {
        must(back(el)).click();
      });
      await until(
        () => el.querySelector("[data-step-guard]") !== null,
        "the question row"
      );
      await actAsync(() => {
        findAs(el, "[data-guard-keep]", HTMLButtonElement).click();
      });
      await settle();
      expect(el.querySelector(".ib-view")).not.toBeNull();
      expect(window.location.hash).toContain("file=");
      // Discard goes on: the file closes and the list comes back.
      await actAsync(() => {
        must(back(el)).click();
      });
      await until(
        () => el.querySelector("[data-step-guard]") !== null,
        "the question row again"
      );
      await actAsync(() => {
        findAs(el, "[data-guard-discard]", HTMLButtonElement).click();
      });
      await until(
        () =>
          el.querySelector(".ib-view") === null &&
          listRow(el, ids.filed) !== null,
        "the list back"
      );
    } finally {
      popover.remove();
    }
  }
);

test.skipIf(!hasDom)(
  "with no file open, the thread header is as before: no way back, the thread's ×",
  async () => {
    const el = await renderApp(`#thread=${ids.filed}`);
    await until(
      () =>
        el.querySelector(`section.ib-pane[data-thread-id="${ids.filed}"]`) !==
          null && listRow(el, ids.filed) !== null,
      "the thread beside the list"
    );
    expect(back(el)).toBeNull();
    expect(el.querySelector("[data-stack-back]")).toBeNull();
    expect(closeThread(el)).not.toBeNull();
    expect(sidebarState(el)).toBe("expanded");
  }
);
