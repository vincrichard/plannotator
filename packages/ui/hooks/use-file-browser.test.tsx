import { afterEach, describe, expect, test } from "bun:test";
import { setTimeout as delay } from "node:timers/promises";

import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { requestUrl, stubFetch, at, must } from "../test-setup/assert";
import type { VaultNode } from "../types";
import { isPresent } from "../utils/values";
import { useFileBrowser } from "./use-file-browser";

type UseFileBrowserReturn = ReturnType<typeof useFileBrowser>;

const hasDom = typeof document !== "undefined";
const realFetch = globalThis.fetch;
const realEventSource = globalThis.EventSource;

class MockEventSource extends EventTarget {
  static instances: MockEventSource[] = [];
  readonly url: string;
  closed = false;

  constructor(url: string) {
    super();
    this.url = url;
    MockEventSource.instances.push(this);
  }

  emit(data: unknown): void {
    this.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify(data) })
    );
  }

  close(): void {
    this.closed = true;
  }
}

const response = (body: unknown, status = 200): Response =>
  Response.json(body, {
    status,
    headers: { "Content-Type": "application/json" },
  });

const installFetchResponses = (responses: Response[]): string[] => {
  const calls: string[] = [];
  const nextFetch = async () =>
    await Promise.resolve(
      responses.shift() ?? response({ error: "unexpected fetch" }, 500)
    );
  globalThis.fetch = stubFetch(async (input: RequestInfo | URL) => {
    calls.push(requestUrl(input));
    return await nextFetch();
  });
  return calls;
};

const installDeferredFetch = (): {
  calls: string[];
  resolve: (response: Response) => void;
} => {
  const calls: string[] = [];
  const { promise: pending, resolve } = Promise.withResolvers<Response>();
  globalThis.fetch = stubFetch(async (input: RequestInfo | URL) => {
    calls.push(requestUrl(input));
    return await pending;
  });
  return { calls, resolve };
};

const installMockEventSource = (): void => {
  MockEventSource.instances = [];
  Object.assign(globalThis, { EventSource: MockEventSource });
};

const deferred = <T,>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} => Promise.withResolvers<T>();

const Harness = ({
  resultRef,
}: {
  resultRef: { current: UseFileBrowserReturn | null };
}) => {
  const result = useFileBrowser();
  React.useLayoutEffect(() => {
    resultRef.current = result;
  });
  return null;
};

const mountHook = async (): Promise<{
  result: { readonly current: UseFileBrowserReturn };
  unmount: () => Promise<void>;
}> => {
  const host = document.createElement("div");
  document.body.append(host);
  const resultRef: { current: UseFileBrowserReturn | null } = { current: null };
  const root = createRoot(host);
  await actAndFlush(() => {
    root.render(<Harness resultRef={resultRef} />);
  });
  return {
    result: {
      get current(): UseFileBrowserReturn {
        return must(resultRef.current, "useFileBrowser result");
      },
    },
    unmount: async () => {
      await actAndFlush(() => {
        root.unmount();
      });
      host.remove();
    },
  };
};

const fetchTree = async (
  browser: UseFileBrowserReturn,
  dirPath: string,
  options?: { quiet?: boolean }
): Promise<void> => {
  await act(async () => {
    await browser.fetchTree(dirPath, options);
  });
};

const tick = async (ms: number) => {
  await act(async () => {
    await delay(ms);
  });
};

afterEach(() => {
  globalThis.fetch = realFetch;
  if (isPresent(realEventSource)) {
    globalThis.EventSource = realEventSource;
  } else {
    delete (globalThis as Record<string, unknown>).EventSource;
  }
  MockEventSource.instances = [];
  if (hasDom) {
    document.body.innerHTML = "";
  }
});

describe("useFileBrowser", () => {
  test.skipIf(!hasDom)(
    "waits for the initial tree fetch before opening the live watcher",
    async () => {
      installMockEventSource();
      const dirPath = "/tmp/plannotator-docs";
      const pending = deferred<Response>();
      const calls: string[] = [];
      globalThis.fetch = stubFetch(async (input: RequestInfo | URL) => {
        calls.push(requestUrl(input));
        return await pending.promise;
      });

      const session = await mountHook();
      await actAndFlush(() => {
        session.result.current.fetchAll([dirPath]);
      });
      await tick(0);

      expect(calls).toHaveLength(1);
      expect(session.result.current.dirs[0]).toMatchObject({
        path: dirPath,
        isLoading: true,
      });
      expect(MockEventSource.instances).toHaveLength(0);

      await act(async () => {
        pending.resolve(response({ tree: [] }));
        await tick(0);
      });
      await tick(0);

      expect(session.result.current.dirs[0]).toMatchObject({
        path: dirPath,
        isLoading: false,
        error: null,
      });
      expect(MockEventSource.instances).toHaveLength(1);
      expect(MockEventSource.instances[0]?.url).toContain(
        "/api/reference/files/stream?"
      );

      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "waits for all initial folder snapshots before opening the live watcher",
    async () => {
      installMockEventSource();
      const firstDir = "/tmp/plannotator-docs-a";
      const secondDir = "/tmp/plannotator-docs-b";
      const first = deferred<Response>();
      const second = deferred<Response>();
      const pending = [first.promise, second.promise];
      const calls: string[] = [];
      globalThis.fetch = stubFetch(async (input: RequestInfo | URL) => {
        calls.push(requestUrl(input));
        return await (pending.shift() ??
          response({ error: "unexpected fetch" }, 500));
      });

      const session = await mountHook();
      await actAndFlush(() => {
        session.result.current.fetchAll([firstDir, secondDir]);
      });
      await tick(0);

      expect(calls).toHaveLength(2);
      expect(MockEventSource.instances).toHaveLength(0);

      await act(async () => {
        first.resolve(
          response({ tree: [{ type: "file", name: "a.md", path: "a.md" }] })
        );
        await Promise.resolve();
      });
      await tick(0);

      expect(
        session.result.current.dirs.find((dir) => dir.path === firstDir)
      ).toMatchObject({
        isLoading: false,
        hasLoadedTree: true,
      });
      expect(
        session.result.current.dirs.find((dir) => dir.path === secondDir)
      ).toMatchObject({
        isLoading: true,
        hasLoadedTree: false,
      });
      expect(MockEventSource.instances).toHaveLength(0);

      await act(async () => {
        second.resolve(
          response({ tree: [{ type: "file", name: "b.md", path: "b.md" }] })
        );
        await Promise.resolve();
      });
      await tick(0);

      expect(MockEventSource.instances).toHaveLength(1);
      expect(MockEventSource.instances[0]?.url).toContain(
        encodeURIComponent(firstDir)
      );
      expect(MockEventSource.instances[0]?.url).toContain(
        encodeURIComponent(secondDir)
      );

      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "quiet invalid-directory refresh clears stale files",
    async () => {
      const dirPath = "/tmp/plannotator-docs";
      const tree: VaultNode[] = [{ type: "file", name: "a.md", path: "a.md" }];
      installFetchResponses([
        response({
          tree,
          workspaceStatus: {
            available: true,
            rootPath: dirPath,
            files: {},
            totals: { files: 0, additions: 0, deletions: 0 },
          },
        }),
        response({ error: "Invalid directory path" }, 400),
      ]);

      const session = await mountHook();
      await fetchTree(session.result.current, dirPath);
      expect(session.result.current.dirs[0]?.tree).toEqual(tree);
      expect(session.result.current.dirs[0]?.error).toBeNull();

      await fetchTree(session.result.current, dirPath, { quiet: true });
      expect(session.result.current.dirs[0]).toMatchObject({
        path: dirPath,
        tree: [],
        error: "Invalid directory path",
      });
      expect(session.result.current.dirs[0]?.workspaceStatus).toBeUndefined();

      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "quiet server failure preserves the previous tree",
    async () => {
      const dirPath = "/tmp/plannotator-docs";
      const tree: VaultNode[] = [{ type: "file", name: "a.md", path: "a.md" }];
      installFetchResponses([
        response({ tree }),
        response({ error: "Failed to list directory files" }, 500),
      ]);

      const session = await mountHook();
      await fetchTree(session.result.current, dirPath);
      await fetchTree(session.result.current, dirPath, { quiet: true });

      expect(session.result.current.dirs[0]).toMatchObject({
        path: dirPath,
        tree,
        error: null,
      });

      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "refreshes after an SSE ready event from reconnect",
    async () => {
      installMockEventSource();
      const dirPath = "/tmp/plannotator-docs";
      const initialTree: VaultNode[] = [
        { type: "file", name: "a.md", path: "a.md" },
      ];
      const reconnectedTree: VaultNode[] = [
        { type: "file", name: "a.md", path: "a.md" },
        { type: "file", name: "b.md", path: "b.md" },
      ];
      const calls = installFetchResponses([
        response({ tree: initialTree }),
        response({ tree: reconnectedTree }),
      ]);

      const session = await mountHook();
      await fetchTree(session.result.current, dirPath);
      await tick(0);

      const source = at(MockEventSource.instances, 0);
      expect(source.url).toContain("/api/reference/files/stream?");
      expect(session.result.current.dirs[0]?.tree).toEqual(initialTree);
      expect(calls).toHaveLength(1);

      source.emit({ type: "ready", dirPath });
      await tick(150);
      expect(calls).toHaveLength(1);
      expect(session.result.current.dirs[0]?.tree).toEqual(initialTree);

      source.emit({ type: "ready", dirPath });
      await tick(150);
      expect(calls).toHaveLength(2);
      expect(session.result.current.dirs[0]?.tree).toEqual(reconnectedTree);

      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "waits for the first tree snapshot before opening the live stream",
    async () => {
      installMockEventSource();
      const dirPath = "/tmp/plannotator-docs";
      const tree: VaultNode[] = [{ type: "file", name: "a.md", path: "a.md" }];
      const pendingFetch = installDeferredFetch();

      const session = await mountHook();
      await act(async () => {
        void session.result.current.fetchTree(dirPath);
        await Promise.resolve();
      });

      expect(pendingFetch.calls).toHaveLength(1);
      expect(session.result.current.dirs[0]).toMatchObject({
        path: dirPath,
        isLoading: true,
      });
      expect(MockEventSource.instances).toHaveLength(0);

      pendingFetch.resolve(response({ tree }));
      await tick(0);

      expect(session.result.current.dirs[0]).toMatchObject({
        path: dirPath,
        isLoading: false,
        hasLoadedTree: true,
      });
      expect(MockEventSource.instances).toHaveLength(1);

      await session.unmount();
    }
  );
});
