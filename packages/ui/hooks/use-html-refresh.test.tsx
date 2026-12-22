/**
 * Refresh-cycle guards for the published useHtmlRefresh (DOM-gated).
 *
 * The failures worth catching: a superseded or post-navigation fetch still
 * applying its bytes; a missing/unavailable snapshot applying anything; the
 * restore acknowledgement firing more than once per refresh, or for a
 * report that belongs to another document or an older reload generation.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { setTimeout as delay } from "node:timers/promises";

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { at, must } from "../test-setup/assert";
import { useHtmlRefresh } from "./use-html-refresh";
import type {
  HtmlRefreshResult,
  HtmlRefreshSnapshot,
  UseHtmlRefreshReturn,
} from "./use-html-refresh";

const hasDom = typeof document !== "undefined";

interface Deferred {
  resolve: (value: HtmlRefreshSnapshot) => void;
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(async () => {
  if (!hasDom) {
    return;
  }
  await actAndFlush(() => {
    root?.unmount();
  });
  root = null;
  host?.remove();
  host = null;
});

const Harness = ({
  documentKey,
  fetchSnapshot,
  onSnapshot,
  onUnanchored,
  onResult,
  api,
}: {
  documentKey: string | null;
  fetchSnapshot: (key: string | null) => Promise<HtmlRefreshSnapshot>;
  onSnapshot: (rawHtml: string) => void;
  onUnanchored: (ids: string[]) => void;
  onResult: (result: HtmlRefreshResult) => void;
  api: { current: UseHtmlRefreshReturn | null };
}) => {
  const result = useHtmlRefresh({
    documentKey,
    fetchSnapshot,
    onSnapshot,
    onUnanchored,
    onResult,
  });
  React.useImperativeHandle(api, () => result);
  return null;
};

const mount = async (initialKey: string | null) => {
  const hostEl = document.createElement("div");
  host = hostEl;
  document.body.append(hostEl);
  const r = createRoot(hostEl);
  root = r;
  const apiRef: { current: UseHtmlRefreshReturn | null } = { current: null };
  const pending: Deferred[] = [];
  const fetched: (string | null)[] = [];
  const snapshots: string[] = [];
  const unanchored: string[][] = [];
  const results: HtmlRefreshResult[] = [];
  const fetchSnapshot = async (key: string | null) => {
    const request = Promise.withResolvers<HtmlRefreshSnapshot>();
    fetched.push(key);
    pending.push({ resolve: request.resolve });
    return await request.promise;
  };
  const render = async (documentKey: string | null) => {
    await actAndFlush(() => {
      r.render(
        <Harness
          documentKey={documentKey}
          fetchSnapshot={fetchSnapshot}
          onSnapshot={(raw) => {
            snapshots.push(raw);
          }}
          onUnanchored={(ids) => {
            unanchored.push(ids);
          }}
          onResult={(res) => {
            results.push(res);
          }}
          api={apiRef}
        />
      );
    });
  };
  await render(initialKey);
  const settle = async (index: number, value: HtmlRefreshSnapshot) => {
    // The hook's continuation (apply, generation bump, isRefreshing reset)
    // runs several microtasks after the fetch resolves; a macrotask turn
    // keeps every resulting state update inside act.
    await act(async () => {
      at(pending, index).resolve(value);
      await delay(0);
    });
  };
  const api = {
    get current(): UseHtmlRefreshReturn {
      return must(apiRef.current, "useHtmlRefresh api");
    },
  };
  return { api, render, settle, fetched, snapshots, unanchored, results };
};

describe.if(hasDom)("useHtmlRefresh (published)", () => {
  test("a superseded fetch never applies: only the newest refresh lands", async () => {
    const h = await mount("a.html");
    let first = Promise.resolve();
    let second = Promise.resolve();
    await actAndFlush(() => {
      first = h.api.current.refresh();
    });
    await actAndFlush(() => {
      second = h.api.current.refresh();
    });
    expect(h.fetched).toEqual(["a.html", "a.html"]);
    await h.settle(0, { status: "ok", rawHtml: "<p>stale</p>" });
    expect(h.snapshots).toEqual([]);
    expect(h.api.current.isRefreshing).toBe(true);
    await h.settle(1, { status: "ok", rawHtml: "<p>fresh</p>" });
    await first;
    await second;
    expect(h.snapshots).toEqual(["<p>fresh</p>"]);
    expect(h.api.current.reloadGeneration).toBe(1);
    expect(h.api.current.isRefreshing).toBe(false);
    expect(h.results).toEqual(["refreshed"]);
  });

  test("a document change cancels the in-flight fetch and its restore ack", async () => {
    const h = await mount("a.html");
    let inflight = Promise.resolve();
    await actAndFlush(() => {
      inflight = h.api.current.refresh();
    });
    await h.render("b.html");
    expect(h.api.current.isRefreshing).toBe(false);
    await h.settle(0, { status: "ok", rawHtml: "<p>from a</p>" });
    await inflight;
    expect(h.snapshots).toEqual([]);
    expect(h.api.current.reloadGeneration).toBe(0);
    // No pending ack survives the navigation: a report is ignored.
    h.api.current.reportAnnotationRestore(["x"]);
    expect(h.unanchored).toEqual([]);
  });

  test("missing and unavailable snapshots report their outcome and apply nothing", async () => {
    const h = await mount("a.html");
    let p = Promise.resolve();
    await actAndFlush(() => {
      p = h.api.current.refresh();
    });
    await h.settle(0, { status: "missing" });
    await p;
    await actAndFlush(() => {
      p = h.api.current.refresh();
    });
    await h.settle(1, { status: "unavailable" });
    await p;
    expect(h.results).toEqual(["missing", "unavailable"]);
    expect(h.snapshots).toEqual([]);
    expect(h.api.current.reloadGeneration).toBe(0);
  });

  test("the restore ack fires once per refresh with the first report, and only for that generation", async () => {
    const h = await mount("a.html");
    // Before any refresh a report has nothing to acknowledge.
    h.api.current.reportAnnotationRestore(["early"]);
    expect(h.unanchored).toEqual([]);

    let p = Promise.resolve();
    await actAndFlush(() => {
      p = h.api.current.refresh();
    });
    await h.settle(0, { status: "ok", rawHtml: "<p>v2</p>" });
    await p;
    h.api.current.reportAnnotationRestore(["lost-1", "lost-2"]);
    h.api.current.reportAnnotationRestore([]);
    expect(h.unanchored).toEqual([["lost-1", "lost-2"]]);

    // A clean refresh acknowledges an empty report too (the host clears its chip).
    await actAndFlush(() => {
      p = h.api.current.refresh();
    });
    await h.settle(1, { status: "ok", rawHtml: "<p>v3</p>" });
    await p;
    h.api.current.reportAnnotationRestore([]);
    h.api.current.reportAnnotationRestore(["late"]);
    expect(h.unanchored).toEqual([["lost-1", "lost-2"], []]);
  });

  test("a rejecting fetchSnapshot is an unavailable outcome, never an unhandled rejection", async () => {
    const hostEl = document.createElement("div");
    host = hostEl;
    document.body.append(hostEl);
    const r = createRoot(hostEl);
    root = r;
    const api: { current: UseHtmlRefreshReturn | null } = { current: null };
    const results: HtmlRefreshResult[] = [];
    const snapshots: string[] = [];
    await actAndFlush(() => {
      r.render(
        <Harness
          documentKey="a.html"
          fetchSnapshot={async () =>
            await Promise.reject(new Error("network down"))
          }
          onSnapshot={(raw) => {
            snapshots.push(raw);
          }}
          onUnanchored={() => {}}
          onResult={(res) => {
            results.push(res);
          }}
          api={api}
        />
      );
    });
    await act(async () => {
      await must(api.current, "api").refresh();
    });
    expect(results).toEqual(["unavailable"]);
    expect(snapshots).toEqual([]);
    expect(must(api.current, "api").isRefreshing).toBe(false);
  });

  test("canRefresh follows enabled and the document key", async () => {
    const h = await mount(null);
    expect(h.api.current.canRefresh).toBe(false);
    await act(async () => {
      await h.api.current.refresh();
    });
    expect(h.fetched).toEqual([]);
    await h.render("a.html");
    expect(h.api.current.canRefresh).toBe(true);
  });
});
