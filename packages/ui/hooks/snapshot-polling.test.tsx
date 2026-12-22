import { afterEach, describe, expect, test } from "bun:test";
import { setTimeout as delay } from "node:timers/promises";

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { requestUrl } from "../test-setup/assert";
import { useAgentJobs } from "./use-agent-jobs";
import { useExternalAnnotations } from "./use-external-annotations";

const hasDom = typeof document !== "undefined";
const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;
let root: Root | undefined;
afterEach(async () => {
  if (root) {
    const r = root;
    await actAndFlush(() => {
      r.unmount();
    });
  }
  root = undefined;
  globalThis.fetch = originalFetch;
  globalThis.EventSource = originalEventSource;
  if (hasDom) {
    document.body.innerHTML = "";
  }
});

const tick = async () => {
  await act(async () => {
    await delay(550);
  });
};

// A proxy without SSE must not replace the viewer's annotations every 500 ms
// merely because an empty store's valid version is zero.
const registerPoll = (kind: "annotations" | "jobs") => {
  test(`${kind}: version zero settles, new data and clears still arrive`, async () => {
    Object.assign(globalThis, {
      EventSource: class MockEventSource extends EventTarget {
        closed = false;
        constructor() {
          super();
          queueMicrotask(() => {
            if (!this.closed) {
              this.dispatchEvent(new Event("error"));
            }
          });
        }
        close() {
          this.closed = true;
        }
      },
    });
    let version = 0;
    let items: Record<string, unknown>[] = [];
    let current: unknown[] = [];
    const requests: string[] = [];
    globalThis.fetch = Object.assign(
      async (input: string | URL | Request) => {
        const url = requestUrl(input);
        if (url.endsWith("/capabilities")) {
          return await Promise.resolve(Response.json({ providers: [] }));
        }
        requests.push(url);
        const since = new URL(url, "http://localhost").searchParams.get(
          "since"
        );
        return await Promise.resolve(
          since !== null && Number(since) === version
            ? new Response(null, { status: 304 })
            : Response.json({ [kind]: items, version })
        );
      },
      { preconnect: originalFetch.preconnect }
    );
    const Annotations = () => {
      current = useExternalAnnotations().externalAnnotations;
      return null;
    };
    const Jobs = () => {
      current = useAgentJobs().jobs;
      return null;
    };
    const host = document.createElement("div");
    document.body.append(host);
    const r = createRoot(host);
    root = r;
    await actAndFlush(() => {
      r.render(kind === "jobs" ? <Jobs /> : <Annotations />);
    });
    const initial = current;
    await tick();
    expect(requests.at(-1)).toEndWith("?since=0");
    expect(current).toBe(initial);
    items =
      kind === "jobs"
        ? [
            {
              id: "arrived",
              source: "review",
              provider: "local",
              label: "Poll",
              status: "done",
              startedAt: 1,
              command: [],
            },
          ]
        : [{ id: "arrived" }];
    version += 1;
    await tick();
    expect(current).toEqual(items);
    const arrived = current;
    await tick();
    expect(current).toBe(arrived);
    items = [];
    version += 1;
    await tick();
    expect(current).toEqual([]);
  });
};
describe.if(hasDom)("idle snapshot polling", () => {
  registerPoll("annotations");
  registerPoll("jobs");
});
