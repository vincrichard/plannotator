/**
 * Seam test: FileTreeBackend override (setFileTreeBackend / resetFileTreeBackend).
 *
 * Contract: after setFileTreeBackend(fake), useFileBrowser.fetchTree() calls
 * fake.loadTree(dirPath) instead of /api/reference/files.
 * resetFileTreeBackend() restores the default.
 *
 * Requires DOM — runs under bun test (preloaded via bunfig.toml).
 *
 * IMPORTANT: function references are captured at module-load time (top-level)
 * so they remain valid even when configure.test.ts's mock.module() replaces
 * the module exports later during test execution.
 */
import { afterEach, describe, expect, test } from "bun:test";

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { requestUrl, stubFetch } from "../test-setup/assert";
import { requireValue } from "../utils/values";
import * as useFileBrowserModule from "./use-file-browser";

// Capture real function references at import time.
const { setFileTreeBackend } = useFileBrowserModule;
const { resetFileTreeBackend } = useFileBrowserModule;
const { useFileBrowser } = useFileBrowserModule;
type UseFileBrowserReturn = ReturnType<typeof useFileBrowser>;
type FileTreeBackend = useFileBrowserModule.FileTreeBackend;

const hasDom = typeof document !== "undefined";
const realEventSource = (globalThis as Record<string, unknown>).EventSource;

afterEach(() => {
  resetFileTreeBackend();
  if (hasDom) {
    document.body.innerHTML = "";
  }
  if (realEventSource === undefined) {
    delete (globalThis as Record<string, unknown>).EventSource;
  } else {
    (globalThis as Record<string, unknown>).EventSource = realEventSource;
  }
});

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
  result: { current: UseFileBrowserReturn | null };
  unmount: () => Promise<void>;
}> => {
  const host = document.createElement("div");
  document.body.append(host);
  const resultRef: { current: UseFileBrowserReturn | null } = { current: null };
  let root: Root;
  await actAndFlush(() => {
    root = createRoot(host);
    root.render(<Harness resultRef={resultRef} />);
  });
  return {
    result: resultRef,
    unmount: async () => {
      await actAndFlush(() => {
        root.unmount();
      });
      host.remove();
    },
  };
};

// Suppress EventSource so the watcher branch doesn't open a live stream
// and cause interference.
const suppressEventSource = () => {
  (globalThis as Record<string, unknown>).EventSource = undefined;
};

describe("FileTreeBackend seam", () => {
  test.skipIf(!hasDom)(
    "fake.loadTree is called with the expected dirPath",
    async () => {
      suppressEventSource();
      const loadTreeCalls: string[] = [];
      const dirPath = "/repo/docs";
      const fakeBackend: FileTreeBackend = {
        loadTree: async (path: string) => {
          loadTreeCalls.push(path);
          return await Promise.resolve(
            Response.json(
              { tree: [] },
              {
                status: 200,
                headers: { "Content-Type": "application/json" },
              }
            )
          );
        },
        loadVaultTree: async () =>
          await Promise.resolve(Response.json({ tree: [] }, { status: 200 })),
        watchTrees: () => {},
      };

      setFileTreeBackend(fakeBackend);

      const session = await mountHook();

      await act(async () => {
        await requireValue(session.result.current).fetchTree(dirPath);
      });

      expect(loadTreeCalls).toContain(dirPath);

      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "resetFileTreeBackend restores the default (does not call the fake)",
    async () => {
      suppressEventSource();
      const fakeCalls: string[] = [];
      const fakeBackend: FileTreeBackend = {
        loadTree: async (path: string) => {
          fakeCalls.push(path);
          return await Promise.resolve(new Response("{}", { status: 200 }));
        },
        loadVaultTree: async () =>
          await Promise.resolve(new Response("{}", { status: 200 })),
        watchTrees: () => {},
      };

      setFileTreeBackend(fakeBackend);
      resetFileTreeBackend();

      // After reset, the default backend calls fetch(/api/reference/files...).
      const fetchCalls: string[] = [];
      const realFetch = globalThis.fetch;
      globalThis.fetch = stubFetch(async (input: RequestInfo | URL) => {
        fetchCalls.push(requestUrl(input));
        return await Promise.resolve(
          Response.json(
            { tree: [] },
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }
          )
        );
      });

      const session = await mountHook();

      await act(async () => {
        await requireValue(session.result.current).fetchTree("/some/dir");
      });

      globalThis.fetch = realFetch;

      // The fake was NOT consulted; the default backend hit /api/reference/files.
      expect(fakeCalls).toHaveLength(0);
      expect(fetchCalls.some((u) => u.includes("/api/reference/files"))).toBe(
        true
      );

      await session.unmount();
    }
  );
});
