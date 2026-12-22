/**
 * The row you open stays put (design record "inbox-open-stays-put", variant
 * B, approved 2026-10-12): the whole window (InboxApp) over a REAL Inbox in a
 * temp data dir (its own process, tests/helpers/inbox-dom-server.ts with its
 * plain agent news). What is proved: opening a "New since you looked" row
 * unbolds it where it is, with focus kept on it; opening a second row moves
 * nothing; closing the thread settles the list a beat later (at once under
 * reduced motion, with no animation), and focus goes to the row now in the
 * opened row's slot, never to the page; an agent's message that arrived while
 * reading stays behind "N new · Show" after the close until Show; and where
 * the thread covers the list (a phone), Back shows the list as it was left
 * and it settles while the next thread covers it.
 *
 * The slide itself (its frames) is proved in a real browser by
 * tests/e2e/inbox-open-stays-put.spec.ts; happy-dom lays nothing out.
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

import { PHONE_QUERY } from "./phone";
import { rowInSlot, SETTLE_BEAT_MS } from "./settle";
import { pause, until } from "./testing/act";
import { readThread, sectionOnServer } from "./testing/answers";
import {
  NoDom,
  bodyJson,
  bodyText,
  find,
  findAs,
  focused,
  hasDom,
  isText,
  listOf,
  mediaAnswers,
  must,
  mustHtml,
  noop,
  parseJson,
  readGlobal,
  setGlobal,
  shapeOf,
  stubFetch,
  stubProperty,
  urlOf,
} from "./testing/helpers";
import { askInbox, bootInbox } from "./testing/inbox-process";
import type { InboxProcess } from "./testing/inbox-process";

const appModule = hasDom ? await import("./app") : null;
const InboxApp = appModule?.InboxApp ?? NoDom;

interface World {
  project: string;
  news: string[];
}

const isWorld = shapeOf<World>({ project: isText, news: listOf(isText) });
let inbox: InboxProcess<World> | null = null;
let worlds: World[] = [];
let world: World = { project: "", news: [] };
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedEventSource: unknown;
let savedMatchMedia: typeof window.matchMedia;
/** The window's event stream, which the test fires by hand (the stream itself is not needed). */
let pokeStream: (() => void) | null = null;
let posted: string[] = [];
/** The JSON bodies the window posted, with their paths. */
let postedBodies: { path: string; body: Record<string, unknown> }[] = [];

const loopback = async (path: string, method = "GET", body?: string) =>
  await askInbox(must(inbox).port, path, method, body);

const serverSection = async (threadId: string): Promise<string | undefined> =>
  await sectionOnServer(must(inbox).port, threadId);

/** An agent writes while the person reads (the server's stdin). */
const agentSends = async (body: string, reply_to?: string): Promise<string> => {
  const answer = await must(inbox).ask(
    JSON.stringify({
      send: {
        project: world.project,
        session: "ses_late",
        body,
        ...(reply_to === undefined ? {} : { reply_to }),
      },
    })
  );
  return parseJson(answer, shapeOf<{ sent: string }>({ sent: isText })).sent;
};

const TESTS = 9;

beforeAll(async () => {
  if (!hasDom) {
    return;
  }
  inbox = await bootInbox({
    name: "staysput",
    tests: TESTS,
    seed: "news",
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

/** What the window's media queries answer in this test. */
let media = { phone: false, reduce: false };

/** The window's own stream listener, called when the test says the store moved. */
const keepRecordListener = (
  type: string,
  listener: (event: { data: string }) => void
) => {
  if (type === "record") {
    pokeStream = () => {
      listener({ data: "" });
    };
  }
};

beforeEach(() => {
  if (!hasDom) {
    return;
  }
  world = must(worlds.shift());
  media = { phone: false, reduce: false };
  savedFetch = globalThis.fetch;
  posted = [];
  postedBodies = [];
  globalThis.fetch = stubFetch(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "POST") {
        posted.push(urlOf(input));
        postedBodies.push({
          path: urlOf(input),
          body: bodyJson(init),
        });
      }
      const answer = await loopback(
        urlOf(input),
        init?.method ?? "GET",
        bodyText(init)
      );
      return new Response(answer.text, {
        status: answer.status,
        headers: { "Content-Type": "application/json" },
      });
    }
  );
  savedEventSource = readGlobal("EventSource");
  setGlobal(
    "EventSource",
    class {
      close = noop;
      addEventListener = keepRecordListener;
    }
  );
  savedMatchMedia = window.matchMedia;
  window.matchMedia = mediaAnswers((query) => {
    if (query === PHONE_QUERY) {
      return media.phone;
    }
    return query.includes("prefers-reduced-motion: reduce") && media.reduce;
  });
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
  pokeStream = null;
  globalThis.fetch = savedFetch;
  setGlobal("EventSource", savedEventSource);
  window.matchMedia = savedMatchMedia;
});

const renderApp = async (hash: string): Promise<HTMLElement> => {
  window.location.hash = hash;
  host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(must(host));
    root.render(<InboxApp />);
  });
  await until(
    () => must(host).querySelector(".ib-lbody [data-thread-id]") !== null,
    "the list"
  );
  return host;
};

const rowOf = (el: HTMLElement, id: string) =>
  el.querySelector<HTMLElement>(
    `.ib-listcol .ib-lbody [data-thread-id="${id}"]`
  );
const sectionOfRow = (el: HTMLElement, id: string) =>
  rowOf(el, id)?.closest<HTMLElement>("[data-section-id]")?.dataset.sectionId ??
  null;
/** The thread ids in the order the list shows them. */
const order = (el: HTMLElement) =>
  [
    ...el.querySelectorAll<HTMLElement>(
      ".ib-listcol .ib-lbody [data-thread-id]"
    ),
  ].map((r) => must(r.dataset.threadId));

/** Open a row the way a keyboard does: focus it, then press it. */
const openRow = async (
  el: HTMLElement,
  id: string,
  looked: "quiet" | null = "quiet"
) => {
  const row = must(rowOf(el, id));
  act(() => {
    row.focus();
    row.click();
  });
  await until(
    () =>
      el.querySelector("section.ib-pane") !== null &&
      window.location.hash.includes(id),
    `the thread ${id}`
  );
  // The look is recorded and the list read again.
  if (looked) {
    await until(
      async () => (await serverSection(id)) === looked,
      "the look on the server"
    );
  }
  await pause(120);
};

/** Close the thread with the keyboard (Escape). */
const closeThread = () => {
  act(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
  });
};

/** A mouse or a finger lands (the window's last way of acting becomes a pointer). */
const pointerDown = (target: EventTarget = document.body) => {
  act(() => {
    target.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  });
};

/**
 * A mouse click: a pointer down, then a click that counts one click. (`el.click()` counts none,
 * which is how a screen reader presses a control.)
 */
const mouseClick = (el: HTMLElement) => {
  pointerDown(el);
  act(() => {
    el.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })
    );
  });
};

const newsAt = (index: number): string => {
  const id = world.news[index];
  if (id === undefined || id === "") {
    throw new Error(`Expected world.news[${index}]`);
  }
  return id;
};

test.skipIf(!hasDom)(
  "opening a New row unbolds it where it is, keeps it selected and keeps focus on it",
  async () => {
    const el = await renderApp(`#project=${world.project}`);
    // By id, never by position: rows written in the same millisecond order by id.
    const first = newsAt(0);
    expect(sectionOfRow(el, first)).toBe("new");
    expect(must(rowOf(el, first)).classList.contains("ib-u")).toBe(true);
    const before = order(el);
    await openRow(el, first);
    // On the server the look moved it to Quiet; on screen it has not moved.
    expect(sectionOfRow(el, first)).toBe("new");
    expect(order(el)).toEqual(before);
    const row = must(rowOf(el, first));
    expect(row.classList.contains("ib-u")).toBe(false);
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(document.activeElement).toBe(row);
  }
);

test.skipIf(!hasDom)(
  "opening a second row while one is open moves nothing; closing settles both, and focus goes to the row now in the slot",
  async () => {
    const el = await renderApp(`#project=${world.project}`);
    const first = newsAt(0);
    const second = newsAt(1);
    const before = order(el);
    await openRow(el, first);
    await openRow(el, second);
    expect(order(el)).toEqual(before);
    expect(sectionOfRow(el, first)).toBe("new");
    expect(must(rowOf(el, first)).classList.contains("ib-u")).toBe(false);

    closeThread();
    // The list widened; the rows wait out the beat, and focus is on the closed row.
    await pause(20);
    expect(el.querySelector("section.ib-pane")).toBeNull();
    expect(order(el)).toEqual(before);
    expect(document.activeElement).toBe(rowOf(el, second));
    // Then they settle: both read rows leave for folded Quiet.
    await pause(SETTLE_BEAT_MS + 60);
    await until(
      () => rowOf(el, first) === null && rowOf(el, second) === null,
      "the settle"
    );
    expect(
      el.querySelector('[data-section-id="quiet"] .ib-n')?.textContent
    ).toBe("2");
    // Focus is never dropped to the page: the row that now sits in the closed row's slot has it.
    // (The next row on screen, else the one before: which rows follow depends on ids when times tie.)
    const slot = must(
      rowInSlot(before, second, (id) => rowOf(el, id) !== null)
    );
    expect(slot).toBeTruthy();
    expect(document.activeElement).toBe(rowOf(el, slot));
  }
);

test.skipIf(!hasDom)(
  "an agent's message that arrives while reading stays behind Show after the close; Show brings it in",
  async () => {
    const el = await renderApp(`#project=${world.project}`);
    const first = newsAt(0);
    await openRow(el, first);
    const late = await agentSends("A late note from the agent.");
    act(() => {
      must(pokeStream)();
    });
    await until(
      () => el.querySelector("[data-inbox-notice]") !== null,
      'the "1 new" notice'
    );
    expect(find(el, "[data-inbox-notice]").textContent).toContain("1 new in");
    expect(rowOf(el, late)).toBeNull();

    closeThread();
    await pause(SETTLE_BEAT_MS + 60);
    await until(() => rowOf(el, first) === null, "the settle");
    // Closing settled only the person's own read: the agent's message still waits.
    expect(rowOf(el, late)).toBeNull();
    expect(find(el, "[data-inbox-notice]").textContent).toContain("1 new in");

    // Show from the keyboard: its line goes away, and focus goes to the row it brought in, not to the page.
    const notice = findAs(el, "[data-inbox-notice]", HTMLButtonElement);
    act(() => {
      notice.focus();
      notice.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
      notice.click();
    });
    await until(() => rowOf(el, late) !== null, "Show");
    expect(sectionOfRow(el, late)).toBe("new");
    expect(el.querySelector("[data-inbox-notice]")).toBeNull();
    expect(document.activeElement).toBe(rowOf(el, late));
  }
);

// The failure this guards (design record "inbox-new-in-open-thread", the
// /seen race): the look sent when a thread opens marked the thread seen up to
// whatever the server held when it took the look, so a message that landed
// between the window's read and the look was marked seen without being shown.
// The look now carries `through_seq`, the newest agent message of the read.
test.skipIf(!hasDom)(
  "the look sent on open covers the newest agent message the window read, and an arrival after it stays unseen",
  async () => {
    const first = newsAt(0);
    // The thread holds two agent messages before the person opens it.
    await agentSends("A follow-up before you looked.", first);
    const { messages } = await readThread(must(inbox).port, first);
    const newest = Math.max(
      ...messages
        .filter((m) => m.author.kind === "agent")
        .map((m) => must(m.seq))
    );
    const el = await renderApp(`#project=${world.project}`);
    await openRow(el, first);
    const looks = postedBodies.filter((p) =>
      p.path.startsWith(`/api/inbox/threads/${first}/seen`)
    );
    expect(looks.length).toBe(1);
    expect(looks[0]?.body.through_seq).toBe(newest);

    // An agent message lands in the open thread: drawn, but not shown long enough to count (happy-dom lays
    // nothing out), so the store keeps it unseen and the list's "N new" never names the open thread.
    const arrival = await agentSends("Arrived while you read.", first);
    act(() => {
      must(pokeStream)();
    });
    await until(
      () => el.querySelector(`[data-message-article="${arrival}"]`) !== null,
      "the arrival in the thread"
    );
    await pause(1300);
    expect(await serverSection(first)).toBe("new");
    expect(el.querySelector("[data-inbox-notice]")).toBeNull();
    expect(
      postedBodies.filter((p) =>
        p.path.startsWith(`/api/inbox/threads/${first}/seen`)
      ).length
    ).toBe(1);
  }
);

test.skipIf(!hasDom)(
  "under reduced motion the close settles at once, with nothing animated",
  async () => {
    media.reduce = true;
    let animations = 0;
    const restoreAnimate = stubProperty(HTMLElement.prototype, "animate", {
      writable: true,
      value: () => {
        animations += 1;
        return { cancel: noop };
      },
    });
    try {
      const el = await renderApp(`#project=${world.project}`);
      const first = newsAt(0);
      await openRow(el, first);
      closeThread();
      // No beat: the list is settled in the same commit as the close.
      expect(rowOf(el, first)).toBeNull();
      expect(
        document.activeElement && document.activeElement !== document.body
      ).toBe(true);
      expect(animations).toBe(0);
    } finally {
      restoreAnimate();
    }
  }
);

test.skipIf(!hasDom)(
  "a phone: Back shows the list as it was left, and it settles while the next thread covers it",
  async () => {
    media.phone = true;
    const el = await renderApp(`#project=${world.project}`);
    const first = newsAt(0);
    const second = newsAt(1);
    const before = order(el);
    await openRow(el, first);
    // Back from the keyboard (Escape).
    closeThread();
    await until(() => el.querySelector("section.ib-pane") === null, "Back");
    await pause(SETTLE_BEAT_MS + 60);
    // As left: the row read is in place, no longer bold, with focus on it.
    expect(order(el)).toEqual(before);
    expect(must(rowOf(el, first)).classList.contains("ib-u")).toBe(false);
    expect(document.activeElement).toBe(rowOf(el, first));
    act(() => {
      mustHtml(document.activeElement).blur();
    });

    await openRow(el, second);
    // Behind the thread the list caught up: the first read row went to Quiet; the one opened kept its place.
    expect(rowOf(el, first)).toBeNull();
    expect(sectionOfRow(el, second)).toBe("new");
    // A tap on Back: the list as left, and no row is handed focus (nothing the person did not choose).
    // (A real phone hides the list under the thread, which takes focus off the row opened; happy-dom does not.)
    act(() => {
      focused()?.blur();
    });
    mouseClick(
      findAs(el, "section.ib-pane [data-phone-back]", HTMLButtonElement)
    );
    await until(() => el.querySelector("section.ib-pane") === null, "Back");
    expect(sectionOfRow(el, second)).toBe("new");
    expect(
      document.activeElement?.closest("[data-thread-id]") ?? null
    ).toBeNull();
  }
);

test.skipIf(!hasDom)(
  "after a mouse close the window hands no row focus, and E marks nothing the person did not choose",
  async () => {
    const el = await renderApp(`#project=${world.project}`);
    const first = newsAt(0);
    await openRow(el, first);
    // A row that waits on the person (a question), so Mark read would apply to it.
    const asked = await agentSends(
      "One question:\n\n:::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::"
    );
    act(() => {
      must(pokeStream)();
    });
    await until(
      () => el.querySelector("[data-inbox-notice]") !== null,
      'the "1 new" notice'
    );
    mouseClick(findAs(el, "[data-inbox-notice]", HTMLButtonElement));
    await until(() => rowOf(el, asked) !== null, "Show");
    mouseClick(
      findAs(
        el,
        'section.ib-pane [aria-label="Close the thread"]',
        HTMLButtonElement
      )
    );
    await pause(SETTLE_BEAT_MS + 120);
    await until(() => rowOf(el, first) === null, "the settle");
    expect(
      document.activeElement?.closest("[data-thread-id]") ?? null
    ).toBeNull();
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "e", bubbles: true })
      );
    });
    await pause(150);
    expect(posted.filter((path) => path.endsWith("/read"))).toEqual([]);
  }
);

test.skipIf(!hasDom)(
  "Mark read inside an open thread: the toast says the row will move, and it moves when the list settles",
  async () => {
    const el = await renderApp(`#project=${world.project}`);
    const first = newsAt(0);
    await openRow(el, first);
    // A New row once looked at waits on nobody (Mark read is off): a question from an agent does.
    const asked = await agentSends(
      "One question:\n\n:::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::"
    );
    act(() => {
      must(pokeStream)();
    });
    await until(
      () => el.querySelector("[data-inbox-notice]") !== null,
      'the "1 new" notice'
    );
    act(() => {
      findAs(el, "[data-inbox-notice]", HTMLButtonElement).click();
    });
    await until(() => rowOf(el, asked) !== null, "Show");
    await openRow(el, asked, null);
    await until(
      () =>
        el.querySelector("[data-mark-read]") !== null &&
        !findAs(el, "[data-mark-read]", HTMLButtonElement).disabled,
      "Mark read"
    );
    act(() => {
      findAs(el, "[data-mark-read]", HTMLButtonElement).click();
    });
    await until(
      () => document.querySelector("[data-inbox-toast]") !== null,
      "the toast"
    );
    expect(find(document, "[data-inbox-toast]").textContent).toContain(
      "will move to Quiet"
    );
    expect(sectionOfRow(el, asked)).toBe("waiting");
    closeThread();
    await pause(SETTLE_BEAT_MS + 60);
    await until(() => rowOf(el, asked) === null, "the settle");
  }
);

test.skipIf(!hasDom)(
  "a screen reader closing the thread (a click with no pointer and no key before it) keeps focus on the row",
  async () => {
    const el = await renderApp(`#project=${world.project}`);
    const first = newsAt(0);
    await openRow(el, first);
    // The person used a mouse earlier; then their screen reader presses Close, which is a click counting none.
    pointerDown();
    act(() => {
      focused()?.blur();
    });
    act(() => {
      findAs(
        el,
        'section.ib-pane [aria-label="Close the thread"]',
        HTMLButtonElement
      ).click();
    });
    await until(
      () => el.querySelector("section.ib-pane") === null,
      "the close"
    );
    expect(document.activeElement).toBe(rowOf(el, first));
  }
);
