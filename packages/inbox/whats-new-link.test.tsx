/**
 * The sidebar's "What's new in X" link after an update installed outside the
 * Inbox (the install script run by hand, so no notes were saved): the whole
 * window (InboxApp) over a REAL Inbox server in a temp data dir (its own
 * process, tests/helpers/inbox-dom-server.ts in `whats-new` mode: this Inbox
 * is 0.28.19, the one before it 0.28.18, the release API a fake on loopback).
 * What is proved: the link shows and opens the notes the server fetched by the
 * release's tag; with update checks off and no notes saved there is no link.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from the test.yml DOM list.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { settle, until } from "./testing/act";
import {
  NoDom,
  SilentEventSource,
  findAs,
  hasDom,
  isUnknown,
  must,
  readGlobal,
  setGlobal,
} from "./testing/helpers";
import { askInbox, bootInbox, fetchFrom } from "./testing/inbox-process";
import type { InboxProcess } from "./testing/inbox-process";

const appModule = hasDom ? await import("./app") : null;
const InboxApp = appModule?.InboxApp ?? NoDom;

let inbox: InboxProcess<unknown> | null = null;
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedEventSource: unknown;

const loopback = async (path: string, method = "GET", body?: string) =>
  await askInbox(must(inbox).port, path, method, body);

/** One Inbox per test: the env decides whether update checks are on. */
const startInbox = async (env: Record<string, string> = {}) => {
  inbox = await bootInbox({
    name: "whatsnew",
    seed: "whats-new",
    world: isUnknown,
    fakeTailscale: false,
    env: { PLANNOTATOR_UPDATE_CHECK: "", ...env },
  });
};

beforeEach(() => {
  if (!hasDom) {
    return;
  }
  savedFetch = globalThis.fetch;
  globalThis.fetch = fetchFrom(() => must(inbox).port);
  savedEventSource = readGlobal("EventSource");
  setGlobal("EventSource", SilentEventSource);
  window.location.hash = "";
});

afterEach(async () => {
  if (!hasDom) {
    return;
  }
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  setGlobal("EventSource", savedEventSource);
  await inbox?.stop();
  inbox = null;
});

const renderApp = () => {
  host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(must(host));
    root.render(<InboxApp />);
  });
  return host;
};

test.skipIf(!hasDom)(
  "the link shows after an update installed by hand, and opens the notes fetched for that version",
  async () => {
    await startInbox();
    const el = renderApp();
    await until(
      () => !!el.querySelector('[data-whats-new-link="0.28.19"]'),
      "the What's new link"
    );
    const link = findAs(
      el,
      '[data-whats-new-link="0.28.19"]',
      HTMLButtonElement
    );
    expect(link.textContent).toContain("What's new in 0.28.19");
    act(() => {
      link.click();
    });
    await until(
      () =>
        el
          .querySelector('[data-whats-new-page="0.28.19"]')
          ?.textContent?.includes("What 0.28.19 brings to the Inbox.") ?? false,
      "the notes"
    );
    expect(el.querySelector(".ib-error")).toBeNull();
  }
);

test.skipIf(!hasDom)(
  "update checks off and no notes saved: no link",
  async () => {
    await startInbox({ PLANNOTATOR_UPDATE_CHECK: "0" });
    const el = renderApp();
    await until(
      () => !!el.querySelector(".ib-listcol, [data-section-id], .pn-inbox"),
      "the window"
    );
    await settle();
    expect(el.querySelector("[data-whats-new-link]")).toBeNull();
    // The route has nothing to show either, and asked nobody.
    const { status } = await loopback("/api/inbox/whats-new?version=0.28.19");
    expect(status).toBe(404);
  }
);
