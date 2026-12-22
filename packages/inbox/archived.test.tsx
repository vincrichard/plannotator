/**
 * Archived threads out of the list, and Settings' Archived block (owner
 * ruling 2026-10-12): the whole window (InboxApp) over a REAL Inbox server in
 * a temp data dir (its own process, tests/helpers/inbox-dom-server.ts), the
 * window's fetches carried to it over loopback. What is proved: archiving the
 * open thread keeps its row in place (shown archived) until the person leaves
 * the thread, then the row is gone from every section; Settings lists it with
 * its project, agent and message count; Unarchive puts it back in the list
 * and opens it there; a deep link still opens an archived thread with
 * Unarchive in its foot; several projects group the rows under a header
 * per project (no dropdown); an agent's reply into an archived thread brings
 * it back to the list and out of the block; nothing archived says so.
 *
 * The tests share one server (the window keeps the first server session it
 * saw), so each archives its own world's threads and puts back what it took.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from the test.yml DOM list.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import path from "node:path";

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { settle, until } from "./testing/act";
import { readThread } from "./testing/answers";
import {
  NoDom,
  SilentEventSource,
  find,
  findAs,
  hasDom,
  isNumber,
  isText,
  must,
  readGlobal,
  setGlobal,
  shapeOf,
  typeInto,
} from "./testing/helpers";
import {
  askInbox,
  askJson,
  bootInbox,
  fetchFrom,
} from "./testing/inbox-process";
import type { InboxProcess } from "./testing/inbox-process";

// Each test waits on another process's answers several times over.
setDefaultTimeout(20_000);

const appModule = hasDom ? await import("./app") : null;
const InboxApp = appModule?.InboxApp ?? NoDom;

interface World {
  project: string;
  stopped: string;
  waiting: string;
  mixed: string;
  filed: string;
}

const isWorld = shapeOf<World>({
  project: isText,
  stopped: isText,
  waiting: isText,
  mixed: isText,
  filed: isText,
});
let inbox: InboxProcess<World> | null = null;
let worlds: World[] = [];
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedEventSource: unknown;

const loopback = async (target: string, method = "GET", body?: string) =>
  await askInbox(must(inbox).port, target, method, body);

/** Archive or unarchive a thread straight on the server (the thread id is its first message's). */
const setArchived = async (threadId: string, resolved: boolean) => {
  const answer = await loopback(
    `/api/inbox/messages/${threadId}/resolve`,
    "POST",
    JSON.stringify({ resolved })
  );
  expect(answer.status).toBe(200);
  await Bun.sleep(5);
};

beforeAll(async () => {
  if (!hasDom) {
    return;
  }
  inbox = await bootInbox({ name: "archived", tests: 2, world: isWorld });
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
  savedFetch = globalThis.fetch;
  globalThis.fetch = fetchFrom(() => must(inbox).port);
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

const button = (el: ParentNode, text: string): HTMLButtonElement => {
  const found = [...el.querySelectorAll("button")].find(
    (b) => b.textContent?.replaceAll(/\s+/gu, " ").trim() === text
  );
  if (!found) {
    throw new Error(
      `no button "${text}" in ${[...el.querySelectorAll("button")].map((b) => b.textContent?.trim()).join(" | ")}`
    );
  }
  return found;
};

const listRow = (el: HTMLElement, threadId: string) =>
  el.querySelector(
    `.ib-listcol [data-row="${threadId}"], [data-row="${threadId}"]`
  );
const archivedRow = (el: HTMLElement, threadId: string) =>
  el.querySelector(`[data-archived-thread="${threadId}"]`);
const go = async (hash: string) => {
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await settle();
};

// First, while the server holds nothing archived.
test.skipIf(!hasDom)("Settings says when nothing is archived", async () => {
  const el = await renderApp("#settings/archived");
  await until(
    () => el.querySelector("[data-archived-empty]") !== null,
    "the empty Archived block"
  );
  expect(el.querySelector("[data-settings-archived]")?.textContent).toContain(
    "Nothing archived."
  );
  expect(el.querySelector("[data-archived-project]")).toBeNull();
});

const worldAt = (index: number): (typeof worlds)[number] => {
  const world = worlds[index];
  if (!world) {
    throw new Error(`Expected world at index ${index}`);
  }
  return world;
};

test.skipIf(!hasDom)(
  "archive the open thread: its row stays until the person leaves; Settings lists it; Unarchive puts it back and opens it",
  async () => {
    const world = worldAt(0);
    const el = await renderApp(`#thread=${world.waiting}`);
    await until(
      () =>
        listRow(el, world.waiting) !== null &&
        el.querySelector('[aria-label="Archive the thread"]') !== null,
      "the thread and its row"
    );

    act(() => {
      findAs(
        el,
        '[aria-label="Archive the thread"]',
        HTMLButtonElement
      ).click();
    });
    await until(
      () =>
        el.textContent?.includes("Archived. The next message from") ?? false,
      "the archived foot"
    );
    // The person's own write never reorders the list while the thread is open: the row stays, shown archived.
    const held = must(listRow(el, world.waiting));
    expect(held).not.toBeNull();
    expect(held.textContent).toContain("Archived");

    act(() => {
      findAs(
        el,
        '.ib-phead [aria-label="Close the thread"]',
        HTMLButtonElement
      ).click();
    });
    await until(
      () => listRow(el, world.waiting) === null,
      "the row gone from the list"
    );
    // Gone from every section, Quiet included; the rest of the world is still there.
    expect(listRow(el, world.stopped)).not.toBeNull();

    await go("#settings/archived");
    await until(
      () => archivedRow(el, world.waiting) !== null,
      "the row in Settings"
    );
    const row = must(archivedRow(el, world.waiting));
    expect(row.textContent).toContain(
      "Which search index should the docs use?"
    );
    expect(row.textContent).toContain("Archived today");
    expect(row.querySelector(".ib-d")?.textContent).toMatch(/· 1 message$/u);
    expect(el.querySelector("[data-archived-count]")?.textContent).toBe(
      "1 archived thread"
    );

    act(() => {
      button(row, "Unarchive").click();
    });
    await until(
      () => window.location.hash === `#thread=${world.waiting}`,
      "the thread opened"
    );
    await until(
      () => listRow(el, world.waiting) !== null,
      "the row back in the list"
    );
    await until(
      () => el.querySelector('[aria-label="Archive the thread"]') !== null,
      "the thread open, not archived"
    );
    expect(el.querySelector("[data-inbox-toast]")?.textContent).toContain(
      "Moved back to your Inbox"
    );
    const archived = await askJson(
      must(inbox).port,
      "/api/inbox/threads/archived",
      shapeOf<{ total: number }>({ total: isNumber })
    );
    expect(archived.total).toBe(0);
  }
);

test.skipIf(!hasDom)(
  "a deep link opens an archived thread with Unarchive in its foot, and the list leaves it out",
  async () => {
    const world = worldAt(0);
    await setArchived(world.mixed, true);
    try {
      const el = await renderApp(`#thread=${world.mixed}`);
      await until(
        () =>
          el.textContent?.includes("Archived. The next message from") ?? false,
        "the archived foot"
      );
      expect(listRow(el, world.mixed)).toBeNull();
      act(() => {
        button(find(el, ".ib-acts"), "Unarchive").click();
      });
      await until(
        () => el.querySelector('[aria-label="Archive the thread"]') !== null,
        "the thread unarchived"
      );
      act(() => {
        findAs(
          el,
          '.ib-phead [aria-label="Close the thread"]',
          HTMLButtonElement
        ).click();
      });
      await until(
        () => listRow(el, world.mixed) !== null,
        "the row back in the list"
      );
    } finally {
      await setArchived(world.mixed, false);
    }
  }
);

test.skipIf(!hasDom)(
  "several projects: rows grouped under a header per project with its count, newest archived first, no dropdown",
  async () => {
    const a = worldAt(0);
    const b = worldAt(1);
    await setArchived(a.stopped, true);
    await setArchived(b.waiting, true);
    await setArchived(a.filed, true);
    try {
      const el = await renderApp("#settings/archived");
      await until(
        () =>
          el.querySelectorAll<HTMLElement>("[data-archived-thread]").length ===
          3,
        "three archived rows"
      );
      const block = find(el, "[data-settings-archived]");
      expect(block.querySelector("select")).toBeNull();
      expect(el.querySelector("[data-archived-count]")?.textContent).toBe(
        "3 archived threads"
      );
      const groups = [
        ...block.querySelectorAll<HTMLElement>("[data-archived-group]"),
      ];
      // The project archived most recently first, each with its own rows in order.
      expect(groups.map((g) => g.dataset.archivedGroup)).toEqual([
        a.project,
        b.project,
      ]);
      expect(
        groups.map((g) =>
          g
            .querySelector("h3")
            ?.textContent?.replaceAll(/\s+/gu, " ")
            .trim()
            .slice(-4)
        )
      ).toEqual([" · 2", " · 1"]);
      expect(
        [
          ...(groups[0]?.querySelectorAll<HTMLElement>(
            "[data-archived-thread]"
          ) ?? []),
        ].map((r) => r.dataset.archivedThread)
      ).toEqual([a.filed, a.stopped]);
      expect(
        [
          ...(groups[1]?.querySelectorAll<HTMLElement>(
            "[data-archived-thread]"
          ) ?? []),
        ].map((r) => r.dataset.archivedThread)
      ).toEqual([b.waiting]);
    } finally {
      await setArchived(a.stopped, false);
      await setArchived(b.waiting, false);
      await setArchived(a.filed, false);
    }
  }
);

/** An agent's reply_to reply, over the Inbox's own MCP (stateless: one tools/call). */
const agentReply = async (
  replyTo: string,
  body: string,
  project = "billing-1"
) =>
  await askInbox(
    must(inbox).port,
    "/mcp",
    "POST",
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "send_message",
        arguments: {
          project_path: path.join(must(inbox).projectsDir, project),
          agent_session: "ses_reply",
          agent_name: "Claude Code",
          reply_to: replyTo,
          body,
        },
      },
    }),
    { Accept: "application/json, text/event-stream" }
  );

test.skipIf(!hasDom)(
  "an agent's reply into an archived thread brings it back to the list and out of the Archived block",
  async () => {
    const world = worldAt(1);
    await setArchived(world.filed, true);
    try {
      const el = await renderApp("#settings/archived");
      await until(
        () => archivedRow(el, world.filed) !== null,
        "the archived row"
      );
      const answer = await agentReply(
        world.filed,
        "One more thing.\n\n:::question\nShip the CSV export today?\n\n- [ ] Yes\n- [ ] No\n:::"
      );
      expect(answer.status).toBe(200);
      expect(answer.text).not.toContain('"isError":true');
      // The event stream is stubbed here, so load the window again to read the store as it now is.
      act(() => root?.unmount());
      host?.remove();
      const list = await renderApp("#");
      await until(
        () => listRow(list, world.filed) !== null,
        "the row back in the list"
      );
      expect(
        must(listRow(list, world.filed)).closest<HTMLElement>(
          "[data-section-id]"
        )?.dataset.sectionId
      ).toBe("waiting");
      await go("#settings/archived");
      await until(
        () =>
          list.querySelector<HTMLElement>("[data-settings-archived]")?.dataset
            .settingsArchived === "0",
        "the Archived block without it"
      );
      expect(archivedRow(list, world.filed)).toBeNull();
      // Opened, it still says archived (the agent wrote after it), with Unarchive in its foot.
      await go(`#thread=${world.filed}`);
      await until(
        () =>
          list
            .querySelector("[data-came-back]")
            ?.textContent?.includes("Unarchive") ?? false,
        "the came-back foot"
      );
    } finally {
      await setArchived(world.filed, false);
    }
  }
);

const type = (el: HTMLElement, words: string) => {
  const text = findAs(el, "textarea", HTMLTextAreaElement);
  act(() => {
    typeInto(text, words);
  });
};

test.skipIf(!hasDom)(
  "a came-back thread is answered without unarchiving: its later message takes a reply, the foot says so, the thread stays archived",
  async () => {
    const world = worldAt(0);
    await setArchived(world.waiting, true);
    try {
      const answer = await agentReply(
        world.waiting,
        "Follow-up.\n\n:::question\nKeep the old index too?\n\n- [ ] Yes\n- [ ] No\n:::",
        "billing-0"
      );
      expect(answer.status).toBe(200);
      const el = await renderApp(`#thread=${world.waiting}`);
      await until(
        () => el.querySelector("[data-came-back]") !== null,
        "the came-back note"
      );
      expect(find(el, "[data-came-back]").textContent).toContain(
        "wrote after you archived it. Your reply goes to it; the thread stays archived."
      );
      // Not the read-only archived foot: the reply box is offered.
      expect(el.textContent).not.toContain("starts a new thread");
      act(() => {
        button(find(el, ".ib-pfoot"), "Reply").click();
      });
      await settle();
      type(el, "Keep it for a week.");
      act(() => {
        button(find(el, ".ib-pfoot"), "Send").click();
      });
      await until(() => el.querySelector("textarea") === null, "the Send");
      const thread = await readThread(must(inbox).port, world.waiting);
      const agentMessages = thread.messages.filter(
        (m) => m.author.kind === "agent"
      );
      const later = must(agentMessages.at(-1));
      const sent = must(thread.messages.at(-1));
      expect(sent).toMatchObject({
        author: { kind: "person" },
        reply_to: later.id,
      });
      expect(sent.body).toContain("Keep it for a week.");
      expect(thread.resolved_at).not.toBeNull();
    } finally {
      await setArchived(world.waiting, false);
    }
  }
);
