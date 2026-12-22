import { afterEach, describe, expect, spyOn, test } from "bun:test";

import React, { useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import {
  inSequence,
  requestObject,
  requestUrl,
  stubFetchFn,
  must,
  act,
  actSync,
} from "../testing/helpers";
import { isRecord } from "../utils/values";
import { useReviewProgress } from "./use-review-progress";

const hasDom = typeof document !== "undefined";
let root: Root | null = null;
let host: HTMLElement | null = null;
let originalFetch: typeof fetch | undefined;
let api: ReturnType<typeof useReviewProgress>;
let viewed: Set<string>;
let suppressed: Set<string>;
const restoreMocks: (() => void)[] = [];

const Harness = ({ id }: { id: string }) => {
  const [files, setFiles] = useState(new Set<string>());
  const [suppressedFiles, setSuppressedFiles] = useState(new Set<string>());
  const currentViewed = files;
  useLayoutEffect(() => {
    viewed = currentViewed;
  });
  const currentSuppressed = suppressedFiles;
  useLayoutEffect(() => {
    suppressed = currentSuppressed;
  });
  const currentApi = useReviewProgress({
    snapshotId: id,
    contextKey: "review",
    enabled: true,
    setViewedFiles: setFiles,
    setSuppressedFiles,
  });
  useLayoutEffect(() => {
    api = currentApi;
  });
  return null;
};

const render = async (id: string) => {
  if (!host) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  await act(() => {
    must(root).render(<Harness id={id} />);
  });
};

const requestChanges = (body: unknown): unknown[] => {
  const { changes } = requestObject(body);
  if (!Array.isArray(changes)) {
    throw new TypeError("Expected progress changes");
  }
  return changes;
};
const viewedChange = (body: unknown) => {
  const [change] = requestChanges(body);
  if (!isRecord(change) || typeof change.viewed !== "boolean") {
    throw new Error("Expected a viewed change");
  }
  return change.viewed;
};
const payload = (viewedFiles: string[] = []) => ({
  available: true,
  key: "scope",
  fingerprints: { "a.ts": "a", "b.ts": "b" },
  viewedFiles,
  suppressedFiles: [],
});

afterEach(async () => {
  if (root) {
    await act(() => {
      must(root).unmount();
    });
  }
  root = null;
  host?.remove();
  host = null;
  if (originalFetch !== undefined) {
    globalThis.fetch = originalFetch;
  }
  for (const restore of restoreMocks.splice(0)) {
    restore();
  }
});

const testStalledLoad = (stalledAt: "headers" | "body") => {
  test(`a load stalled at ${stalledAt} times out, preserves marks and can recover`, async () => {
    originalFetch = globalThis.fetch;
    const controllers: AbortController[] = [];
    const timeout = spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const controller = new AbortController();
      controllers.push(controller);
      return controller.signal;
    });
    restoreMocks.push(() => {
      timeout.mockRestore();
    });
    let stalled = false;
    globalThis.fetch = stubFetchFn(
      async (_url: unknown, options?: RequestInit) => {
        if (!stalled) {
          return Response.json(payload(["a.ts"]));
        }
        const { promise, reject } = Promise.withResolvers<Response>();
        must(must(options).signal).addEventListener(
          "abort",
          () => {
            reject(must(must(options).signal).reason);
          },
          { once: true }
        );
        const pending = promise;
        if (stalledAt === "headers") {
          return await pending;
        }
        return Object.assign(Response.json({}), {
          json: async () => await pending,
        });
      }
    );
    await render("one");
    stalled = true;
    await render("two");
    await act(async () => {
      const flushed = api.flush();
      must(controllers.at(-1)).abort(
        new DOMException("Timed out", "TimeoutError")
      );
      await flushed;
    });
    expect(api.status).toBe("error");
    expect([...viewed]).toEqual(["a.ts"]);
    stalled = false;
    await act(async () => {
      await api.flush();
    });
    expect(api.status).toBe("ready");
  });
};
describe.if(hasDom)("durable review progress binding", () => {
  test("a late restoration cannot undo a click made while loading, and flush includes its save", async () => {
    originalFetch = globalThis.fetch;
    let resolveLoad: (response: Response) => void;
    const requests: unknown[] = [];
    globalThis.fetch = stubFetchFn(
      async (_url: unknown, options?: RequestInit) => {
        if (options?.method === "POST") {
          requests.push(requestObject(options.body));
          return Response.json({ ok: true });
        }
        const { promise, resolve } = Promise.withResolvers<Response>();
        resolveLoad = resolve;

        return await promise;
      }
    );
    await render("one");
    actSync(() => {
      api.persistViewed(["a.ts"], false);
    });
    await act(async () => {
      resolveLoad(Response.json(payload(["a.ts", "b.ts"])));
      await api.flush();
    });
    expect([...viewed]).toEqual(["b.ts"]);
    expect(requests).toEqual([
      {
        key: "scope",
        changes: [{ path: "a.ts", fingerprint: "a", viewed: false }],
      },
    ]);
  });

  test("old-snapshot loads cannot restore marks into the new review", async () => {
    originalFetch = globalThis.fetch;
    const loads = new Map<string, (response: Response) => void>();
    globalThis.fetch = stubFetchFn(async (input) => {
      const { promise, resolve } = Promise.withResolvers<Response>();
      loads.set(requestUrl(input), resolve);
      return await promise;
    });
    await render("one");
    await render("two");
    await act(() => {
      must(loads.get("/api/review-progress?snapshot=two"))(
        Response.json(payload(["b.ts"]))
      );
    });
    await act(() => {
      must(loads.get("/api/review-progress?snapshot=one"))(
        Response.json(payload(["a.ts"]))
      );
    });
    expect([...viewed]).toEqual(["b.ts"]);
  });

  test("rapid viewed/unviewed updates are written in order", async () => {
    originalFetch = globalThis.fetch;
    let finishFirst: (response: Response) => void;
    const written: boolean[] = [];
    globalThis.fetch = stubFetchFn(
      async (_url: unknown, options?: RequestInit) => {
        if (options?.method !== "POST") {
          return Response.json(payload());
        }
        written.push(viewedChange(options.body));
        if (written.length === 1) {
          const { promise, resolve } = Promise.withResolvers<Response>();
          finishFirst = resolve;

          return await promise;
        }
        return Response.json({ ok: true });
      }
    );
    await render("one");
    await act(() => {
      api.persistViewed(["a.ts"], true);
      api.persistViewed(["a.ts"], false);
    });
    expect(written).toEqual([true]);
    await act(async () => {
      finishFirst(Response.json({ ok: true }));
      await api.flush();
    });
    expect(written).toEqual([true, false]);
  });

  test("failed/unsupported restoration keeps current marks; a failed load retries on the same snapshot", async () => {
    originalFetch = globalThis.fetch;
    let outcome: "ready" | "error" | "unsupported" = "ready";
    const writes: boolean[] = [];
    globalThis.fetch = stubFetchFn((_url: unknown, options?: RequestInit) => {
      if (options?.method === "POST") {
        writes.push(viewedChange(options.body));
        return Response.json({ ok: true });
      }
      if (outcome === "error") {
        return new Response("", { status: 500 });
      }
      if (outcome === "unsupported") {
        return Response.json({ available: false });
      }
      return Response.json(payload(["a.ts"]));
    });
    await render("one");
    outcome = "unsupported";
    await render("two");
    expect(api.status).toBe("unsupported");
    expect([...viewed]).toEqual(["a.ts"]);
    outcome = "error";
    await render("three");
    expect(api.status).toBe("error");
    expect([...viewed]).toEqual(["a.ts"]);
    await act(() => {
      api.persistViewed(["a.ts"], false);
    });
    expect(api.status).toBe("error");
    outcome = "ready";
    await act(async () => {
      await api.flush();
    });
    expect(api.status).toBe("ready");
    expect([...viewed]).toEqual([]);
    expect(writes).toEqual([false]);
  });

  test("a failed write is retried before leaving, without reversing later edits", async () => {
    originalFetch = globalThis.fetch;
    const writes: boolean[] = [];
    globalThis.fetch = stubFetchFn((_url: unknown, options?: RequestInit) => {
      if (options?.method !== "POST") {
        return Response.json(payload());
      }
      writes.push(viewedChange(options.body));
      return new Response("", { status: writes.length === 1 ? 500 : 200 });
    });
    await render("one");
    await act(() => {
      api.persistViewed(["a.ts"], false);
    });
    await act(async () => {
      await api.flush();
    });
    expect(writes).toEqual([false, false]);
  });

  test("an explicit uncheck remains suppressed after an in-session content refresh", async () => {
    originalFetch = globalThis.fetch;
    let first = true;
    globalThis.fetch = stubFetchFn(() => {
      const data = { ...payload(), suppressedFiles: first ? ["a.ts"] : [] };
      first = false;
      return Response.json(data);
    });
    await render("one");
    expect([...suppressed]).toEqual(["a.ts"]);
    await render("changed-content");
    expect([...suppressed]).toEqual(["a.ts"]);
  });

  for (const stalledAt of ["headers", "body"] as const) {
    testStalledLoad(stalledAt);
  }

  test("flush has one deadline for a stalled write queue and keeps failed edits retryable", async () => {
    originalFetch = globalThis.fetch;
    const realSetTimeout = globalThis.setTimeout;
    let expireFlush: (() => void) | undefined;
    // Fire only the flush budget manually; React keeps its normal timers.
    const timer = spyOn(globalThis, "setTimeout").mockImplementation(
      new Proxy(realSetTimeout, {
        apply(target, receiver, args: unknown[]) {
          const [notify, delay] = args;
          if (delay === 5000 && typeof notify === "function") {
            expireFlush = () => {
              Reflect.apply(notify, undefined, []);
            };
            return target(() => {}, 60_000);
          }
          const timerId: unknown = Reflect.apply(target, receiver, args);
          return timerId;
        },
      })
    );
    restoreMocks.push(() => {
      timer.mockRestore();
    });
    let abortRequest: (() => void) | undefined;
    const timeout = spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const controller = new AbortController();
      abortRequest = () => {
        controller.abort(new DOMException("Timed out", "TimeoutError"));
      };
      return controller.signal;
    });
    restoreMocks.push(() => {
      timeout.mockRestore();
    });
    let stalled = true;
    const writes: boolean[] = [];
    globalThis.fetch = stubFetchFn(
      async (_url: unknown, options?: RequestInit) => {
        if (options?.method !== "POST") {
          return Response.json(payload());
        }
        writes.push(viewedChange(options.body));
        if (!stalled) {
          return Response.json({ ok: true });
        }
        const { promise, reject } = Promise.withResolvers<Response>();
        must(options.signal).addEventListener(
          "abort",
          () => {
            reject(must(options.signal).reason);
          },
          { once: true }
        );

        return await promise;
      }
    );
    await render("one");
    await act(() => {
      api.persistViewed(["a.ts"], true);
      api.persistViewed(["a.ts"], false);
    });
    await act(async () => {
      const flushed = api.flush();
      must(expireFlush)();
      await flushed;
    });
    // The review action has been released even though the first POST is pending.
    expect(writes).toEqual([true]);
    stalled = false;
    await act(async () => {
      must(abortRequest)();
      await api.flush();
    });
    expect(writes).toEqual([true, false]);
  });

  test("a large edit set is written in chunks the server accepts", async () => {
    originalFetch = globalThis.fetch;
    const paths = Array.from({ length: 6000 }, (_, i) => `f${i}.ts`);
    const sizes: number[] = [];
    globalThis.fetch = stubFetchFn((_url: unknown, options?: RequestInit) => {
      if (options?.method === "POST") {
        sizes.push(requestChanges(options.body).length);
        return Response.json({ ok: true });
      }
      return Response.json({
        ...payload(),
        fingerprints: Object.fromEntries(paths.map((p) => [p, p])),
      });
    });
    await render("one");
    await act(async () => {
      api.persistViewed(paths, true);
      await api.flush();
    });
    // The server refuses more than 5000 changes in one POST.
    expect(sizes.every((size) => size <= 5000)).toBe(true);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(6000);
  });

  test("edits the server rejects as invalid are dropped, not retried forever", async () => {
    originalFetch = globalThis.fetch;
    let posts = 0;
    globalThis.fetch = stubFetchFn((_url: unknown, options?: RequestInit) => {
      if (options?.method !== "POST") {
        return Response.json(payload());
      }
      posts += 1;
      return Response.json(
        { error: "Invalid viewed-file update" },
        { status: 400 }
      );
    });
    await render("one");
    await act(() => {
      api.persistViewed(["a.ts"], true);
    });
    await act(async () => {
      await api.flush();
    });
    await act(async () => {
      await api.flush();
    });
    expect(posts).toBe(1);
  });

  test("a failure after a later success warns again", async () => {
    originalFetch = globalThis.fetch;
    const { toast } = await import("sonner");
    const errors = spyOn(toast, "error").mockImplementation(() => 0);
    restoreMocks.push(() => {
      errors.mockRestore();
    });
    const outcomes = [500, 200, 500];
    globalThis.fetch = stubFetchFn((_url: unknown, options?: RequestInit) => {
      if (options?.method !== "POST") {
        return Response.json(payload());
      }
      return new Response("{}", { status: outcomes.shift() ?? 200 });
    });
    await render("one");
    await inSequence([true, false, true], async (isViewed) => {
      await act(async () => {
        api.persistViewed(["b.ts"], isViewed);
        await Promise.resolve();
      });
      await act(async () => {
        await Bun.sleep(0);
      });
    });
    expect(errors).toHaveBeenCalledTimes(2);
  });
});
