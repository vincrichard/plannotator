import { afterEach, describe, expect, test } from "bun:test";

import React, { useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { asyncStub, must, act } from "../testing/helpers";
import { useCodeNav } from "./use-code-nav";
import type { CodeNavRequest, CodeNavResponse } from "./use-code-nav";

let root: Root | undefined;
let host: HTMLElement | undefined;
let originalFetch: typeof fetch | undefined;
let nav: ReturnType<typeof useCodeNav>;
const request: CodeNavRequest = {
  symbol: "widget",
  filePath: "main.ts",
  line: 7,
  charStart: 0,
  side: "old",
};
const result: CodeNavResponse = {
  backend: "search",
  complete: true,
  searchScope: "head",
  stats: { elapsedMs: 1, capped: false },
  definitions: [
    {
      kind: "definition",
      confidence: "likely",
      filePath: "helper.ts",
      line: 10,
      column: 1,
      snippet: "function widget() {}",
    },
  ],
  references: [],
};
const Harness = ({ snapshot }: { snapshot: string }) => {
  const currentNav = useCodeNav(snapshot);
  useLayoutEffect(() => {
    nav = currentNav;
  });
  return null;
};
const render = async (snapshot = "one") => {
  if (!host) {
    originalFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      asyncStub(() => Response.json(result)),
      {
        preconnect: globalThis.fetch.preconnect,
      }
    );
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  await act(() => {
    must(root).render(<Harness snapshot={snapshot} />);
  });
};
afterEach(async () => {
  if (root) {
    await act(() => {
      must(root).unmount();
    });
  }
  root = undefined;
  host?.remove();
  host = undefined;
  if (originalFetch !== undefined) {
    globalThis.fetch = originalFetch;
  }
});
describe.if(typeof document !== "undefined")(
  "reference navigation history",
  () => {
    test("restores source sides, result lists and lines; branches and clears on snapshot changes", async () => {
      await render();
      await act(async () => {
        await nav.resolve(request);
      });
      await act(() => {
        nav.select({ filePath: "other.ts", line: 40, side: "new" });
      });
      await act(() => {
        nav.select({ filePath: "other.ts", line: 40, side: "new" });
      });
      await act(() => {
        nav.go(-1);
      });
      expect(nav.target?.filePath).toBe("helper.ts");
      expect(nav.backReturnsToSource).toBe(true);
      await act(() => {
        nav.go(-1);
      });
      expect(nav.target).toEqual({ filePath: "main.ts", line: 7, side: "old" });
      expect(nav.canGoBack).toBe(false);
      expect(nav.isAtSource).toBe(true);
      await act(() => {
        nav.go(1);
      });
      expect(nav.target?.line).toBe(10);
      expect(nav.result).toEqual(result);
      await act(() => {
        nav.select({ filePath: "branch.ts", line: 20, side: "new" });
      });
      expect(nav.canGoForward).toBe(false);
      await render("two");
      expect(nav.target).toBeNull();
      expect(nav.canGoBack).toBe(false);
    });

    test("back cancels a pending lookup and ignores a late response", async () => {
      await render();
      await act(async () => {
        await nav.resolve(request);
      });
      let finish: (response: Response) => void;
      globalThis.fetch = Object.assign(
        async () => {
          const { promise, resolve } = Promise.withResolvers<Response>();
          finish = resolve;
          return await promise;
        },
        { preconnect: globalThis.fetch.preconnect }
      );
      let pending: Promise<void>;
      await act(() => {
        pending = nav.resolve({
          ...request,
          symbol: "other",
          filePath: "other.ts",
        });
      });
      expect(nav.isLoading).toBe(true);
      await act(() => {
        nav.go(-1);
      });
      expect(nav.target?.filePath).toBe("helper.ts");
      await act(async () => {
        finish(Response.json({ ...result, definitions: [] }));
        await pending;
      });
      expect(nav.target?.filePath).toBe("helper.ts");
      expect(nav.activeSymbol).toBe("widget");
      expect(nav.isLoading).toBe(false);
    });
  }
);
