/**
 * Attachments in the message header (design record
 * "inbox-attachments-header", variant Count, approved 2026-10-11), as the
 * window draws it over a REAL Inbox server in a temp data dir (its own
 * process, tests/helpers/inbox-dom-server.ts with its `header-files` seed).
 * The failure this catches: a long message whose files the reader never
 * learns about, a count that disagrees with the tiles (or says "changed"
 * when nothing changed), a band that stays open or traps Escape, and a file
 * opened from the header going somewhere other than where its tile goes.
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

import { settle, until } from "./testing/act";
import {
  NoDom,
  SilentEventSource,
  find,
  findAs,
  hasDom,
  isText,
  isTextRecord,
  must,
  readGlobal,
  setGlobal,
  shapeOf,
} from "./testing/helpers";
import { bootInbox, fetchFrom } from "./testing/inbox-process";
import type { InboxProcess } from "./testing/inbox-process";

const appModule = hasDom ? await import("./app") : null;
const InboxApp = appModule?.InboxApp ?? NoDom;

interface Files {
  thread: string;
  first: string;
  middle: string;
  last: string;
  ids: Record<string, string>;
}
interface World {
  project: string;
  waiting: string;
  filed: string;
  attachment: string;
  files: Files;
}

const isWorld = shapeOf<World>({
  project: isText,
  waiting: isText,
  filed: isText,
  attachment: isText,
  files: shapeOf<Files>({
    thread: isText,
    first: isText,
    middle: isText,
    last: isText,
    ids: isTextRecord,
  }),
});

let inbox: InboxProcess<World> | null = null;
let worlds: World[] = [];
let ids: World;
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedEventSource: unknown;

const TESTS = 6;

beforeAll(async () => {
  if (!hasDom) {
    return;
  }
  inbox = await bootInbox({
    name: "hatts",
    tests: TESTS,
    seed: "header-files",
    world: isWorld,
  });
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
  globalThis.fetch = fetchFrom(() => must(inbox).port);
  savedEventSource = readGlobal("EventSource");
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

const renderApp = async (hash: string) => {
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

const article = (el: ParentNode, messageId: string) =>
  find(el, `[data-message-article="${messageId}"]`);
const countOf = (el: ParentNode, messageId: string) =>
  el.querySelector<HTMLButtonElement>(`[data-header-files="${messageId}"]`);
const bandOf = (el: ParentNode, messageId: string) =>
  el.querySelector<HTMLElement>(`[data-header-band="${messageId}"]`);
const words = (node: Element | null | undefined) =>
  node?.textContent?.replaceAll(/\s+/gu, " ").trim() ?? "";
const press = (key: string, target: EventTarget) => {
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
    );
  });
};

/** The first message open (a later visit folds what was already looked at), its attachments' states read (the changed count needs them). */
const firstOpen = async (el: HTMLElement) => {
  await until(
    () =>
      el.querySelector(`[data-message-article="${ids.files.first}"]`) !== null,
    "the thread"
  );
  const first = article(el, ids.files.first);
  if (first.dataset.folded !== undefined) {
    act(() => {
      findAs(first, "[data-fold-head]", HTMLButtonElement).click();
    });
  }
  await until(
    () => words(countOf(el, ids.files.first)).includes("1 changed"),
    "the changed count"
  );
};

const openThread = async () => {
  const el = await renderApp(`#thread=${ids.files.thread}`);
  await firstOpen(el);
  return el;
};

test.skipIf(!hasDom)(
  'an agent message with files says so in its "to you" line, with the changed count; a message without files does not',
  async () => {
    const el = await openThread();
    const first = must(countOf(el, ids.files.first));
    // The quiet count, beside "to you": 3 attachments · 1 changed (plan.html was edited after it was sent).
    expect(first.closest(".ib-to")?.textContent).toContain("to you");
    expect(words(first).replaceAll(/\s*·\s*/gu, " · ")).toBe(
      "3 attachments · 1 changed"
    );
    expect(first.getAttribute("aria-label")).toBe("3 attachments, 1 changed");
    // A disclosure that starts closed, naming the band it opens.
    expect(first.getAttribute("aria-expanded")).toBe("false");
    const band = find(
      el,
      `#${CSS.escape(must(first.getAttribute("aria-controls")))}`
    );
    expect(band).toBe(must(bandOf(el, ids.files.first)));
    expect(band.hidden).toBe(true);
    expect(
      band.querySelectorAll<HTMLElement>("[data-attachment-id]")
    ).toHaveLength(0);
    // A short message with one unchanged file: the count, no "changed".
    expect(words(countOf(el, ids.files.last))).toBe("1 attachment");
    expect(must(countOf(el, ids.files.last)).getAttribute("aria-label")).toBe(
      "1 attachment"
    );
    // The message with no files keeps its header as it was.
    expect(countOf(el, ids.files.middle)).toBeNull();
    expect(
      article(el, ids.files.middle).querySelector(".ib-to-files")
    ).toBeNull();
    // The foot tiles are there as always.
    expect(
      article(el, ids.files.first).querySelectorAll<HTMLElement>(
        ".ib-attachments:not(.ib-hatts-tiles) [data-attachment-id]"
      )
    ).toHaveLength(3);
  }
);

test.skipIf(!hasDom)(
  "a thread whose messages carry no files has no count; a one-message thread shows it in the sender line itself",
  async () => {
    const plain = await renderApp(`#thread=${ids.waiting}`);
    await until(() => plain.querySelector(".ib-sender") !== null, "the thread");
    expect(plain.querySelector("[data-header-files]")).toBeNull();
    expect(plain.querySelector("[data-header-band]")).toBeNull();
    act(() => root?.unmount());
    host?.remove();

    const el = await renderApp(`#thread=${ids.filed}`);
    await until(() => countOf(el, ids.filed) !== null, "the count");
    // One message: no fold button, the count sits in the plain sender line.
    expect(el.querySelector("[data-fold-head]")).toBeNull();
    expect(words(countOf(el, ids.filed))).toBe("1 attachment");
  }
);

test.skipIf(!hasDom)(
  "the count opens the same tiles in a band under the sender; Escape closes it from the count or a tile, focus back on the count, the thread stays open",
  async () => {
    const el = await openThread();
    const count = must(countOf(el, ids.files.first));
    act(() => {
      count.click();
    });
    const band = must(bandOf(el, ids.files.first));
    expect(count.getAttribute("aria-expanded")).toBe("true");
    expect(band.hidden).toBe(false);
    // A labelled <section> is a region landmark.
    expect(band.tagName).toBe("SECTION");
    expect(band.getAttribute("aria-label")).toBe("Attachments in this message");
    // The same tiles as the foot, in the same order, with the same changed line; no second heading, the note under them.
    const headerTiles = [
      ...band.querySelectorAll<HTMLElement>("[data-attachment-id]"),
    ].map((t) => t.dataset.attachmentName);
    const footTiles = [
      ...article(el, ids.files.first).querySelectorAll<HTMLElement>(
        ".ib-attachments:not(.ib-hatts-tiles) [data-attachment-id]"
      ),
    ].map((t) => t.dataset.attachmentName);
    expect(headerTiles).toEqual(["spec.md", "plan.html", "run.sh"]);
    expect(headerTiles).toEqual(footTiles);
    expect(
      words(band.querySelector('[data-attachment-name="plan.html"]'))
    ).toContain("Changed since it was sent");
    expect(band.querySelector(".ib-attach-h")).toBeNull();
    expect(words(band)).toContain("Also at the end of the message.");
    // Detail ids stay unique with both sets on the page.
    const described = [
      ...el.querySelectorAll<HTMLElement>("[aria-describedby]"),
    ].map((t) => t.getAttribute("aria-describedby"));
    expect(new Set(described).size).toBe(described.length);
    // The band sits above the message body, under the sender row.
    const msg = find(article(el, ids.files.first), ".ib-msg");
    expect(msg.firstElementChild).toBe(band);

    // Escape from a tile in the band closes it and puts focus on the count.
    const tile = findAs(
      band,
      '[data-attachment-name="spec.md"]',
      HTMLButtonElement
    );
    tile.focus();
    press("Escape", tile);
    expect(count.getAttribute("aria-expanded")).toBe("false");
    expect(band.hidden).toBe(true);
    expect(document.activeElement).toBe(count);
    await settle();
    expect(window.location.hash).toContain(`thread=${ids.files.thread}`);

    // Escape on the count itself closes it too; a click closes it again as well.
    act(() => {
      count.click();
    });
    expect(band.hidden).toBe(false);
    press("Escape", count);
    expect(band.hidden).toBe(true);
    await settle();
    expect(window.location.hash).toContain(`thread=${ids.files.thread}`);
    act(() => {
      count.click();
    });
    act(() => {
      count.click();
    });
    expect(count.getAttribute("aria-expanded")).toBe("false");
    // Closed, Escape is the window's again: the thread closes.
    press("Escape", count);
    await until(
      () => !window.location.hash.includes("thread="),
      "the thread closed"
    );
  }
);

test.skipIf(!hasDom)(
  "a file opened from the header opens beside the thread exactly as its tile at the foot does",
  async () => {
    const el = await openThread();
    const specId = ids.files.ids["spec.md"];
    act(() => {
      must(countOf(el, ids.files.first)).click();
    });
    act(() => {
      findAs(
        must(bandOf(el, ids.files.first)),
        `[data-attachment-id="${specId}"]`,
        HTMLButtonElement
      ).click();
    });
    await until(
      () => el.querySelector(`[data-attachment-pane="${specId}"]`) !== null,
      "the file beside the thread"
    );
    const fromHeader = window.location.hash;
    expect(fromHeader).toContain(`file=${specId}`);
    // Focus goes into the pane, as from a tile.
    await until(
      () =>
        find(el, `[data-attachment-pane="${specId}"]`).contains(
          document.activeElement
        ),
      "focus in the pane"
    );
    // The band stays open; its tile and the foot's both say "Open beside".
    expect(must(bandOf(el, ids.files.first)).hidden).toBe(false);
    const current = [
      ...el.querySelectorAll<HTMLElement>(
        `[data-attachment-id="${specId}"][aria-current="true"]`
      ),
    ];
    expect(current).toHaveLength(2);
    // Stepping order is the thread's, whichever tile opened it: spec, plan, run, listing.
    expect(words(el.querySelector("[data-attachment-pane]"))).toContain(
      "1 of 4"
    );

    // The same file from the foot lands on the same route.
    act(() => root?.unmount());
    host?.remove();
    const again = await openThread();
    act(() => {
      findAs(
        article(again, ids.files.first),
        `.ib-attachments:not(.ib-hatts-tiles) [data-attachment-id="${specId}"]`,
        HTMLButtonElement
      ).click();
    });
    await until(
      () => again.querySelector(`[data-attachment-pane="${specId}"]`) !== null,
      "the file from the foot"
    );
    expect(window.location.hash).toBe(fromHeader);
  }
);

test.skipIf(!hasDom)(
  "folding: the fold button still folds the message; a folded line keeps its paperclip; the band starts closed when it opens again",
  async () => {
    const el = await openThread();
    const count = must(countOf(el, ids.files.first));
    act(() => {
      count.click();
    });
    expect(must(bandOf(el, ids.files.first)).hidden).toBe(false);
    // The fold button lies under the sender; the count is not inside it (no button in a button).
    const head = findAs(
      article(el, ids.files.first),
      "[data-fold-head]",
      HTMLButtonElement
    );
    expect(head.contains(count)).toBe(false);
    expect(head.getAttribute("aria-label")).toContain("Fold this message");
    act(() => {
      head.click();
    });
    await settle();
    expect(article(el, ids.files.first).dataset.folded !== undefined).toBe(
      true
    );
    expect(countOf(el, ids.files.first)).toBeNull();
    expect(bandOf(el, ids.files.first)).toBeNull();
    expect(
      words(article(el, ids.files.first).querySelector("[data-fold-head]"))
    ).toContain("3");
    act(() => {
      findAs(
        article(el, ids.files.first),
        "[data-fold-head]",
        HTMLButtonElement
      ).click();
    });
    await settle();
    expect(
      must(countOf(el, ids.files.first)).getAttribute("aria-expanded")
    ).toBe("false");
    expect(must(bandOf(el, ids.files.first)).hidden).toBe(true);
  }
);

test.skipIf(!hasDom)(
  "nothing is remembered: after another thread, the band starts closed again",
  async () => {
    const el = await openThread();
    act(() => {
      must(countOf(el, ids.files.first)).click();
    });
    expect(must(bandOf(el, ids.files.first)).hidden).toBe(false);
    // Another thread in the same window, then back (the thread pane stays mounted across threads).
    act(() => {
      window.location.hash = `#thread=${ids.filed}`;
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await until(() => countOf(el, ids.filed) !== null, "the other thread");
    act(() => {
      window.location.hash = `#thread=${ids.files.thread}`;
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await firstOpen(el);
    expect(
      must(countOf(el, ids.files.first)).getAttribute("aria-expanded")
    ).toBe("false");
    expect(must(bandOf(el, ids.files.first)).hidden).toBe(true);
  }
);
