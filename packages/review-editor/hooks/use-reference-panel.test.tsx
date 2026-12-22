/**
 * Opening References replaces the hover card (#1461): one that stays open, or a
 * dwell that resolves into one seconds after the click, covers the panel.
 * DOM-gated (DOM_TESTS=1). What closing the card does is in use-token-hover.test.tsx.
 */
import { afterEach, describe, expect, test } from "bun:test";

import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { asyncStub, must, act } from "../testing/helpers";
import { useReferencePanel } from "./use-reference-panel";

const originalFetch = globalThis.fetch;
let root: Root | null = null;

afterEach(async () => {
  if (root) {
    await act(() => {
      must(root).unmount();
    });
  }
  root = null;
  globalThis.fetch = originalFetch;
});

const openReferences = async (
  hasReferenceSource: boolean
): Promise<string[]> => {
  const events: string[] = [];
  globalThis.fetch = Object.assign(
    asyncStub((url: unknown) => {
      events.push(String(url));
      return Response.json({
        backend: "search",
        complete: true,
        definitions: [],
        references: [],
        stats: { elapsedMs: 0, capped: false },
        searchScope: "patch",
      });
    }),
    { preconnect: originalFetch.preconnect }
  );
  let panel: ReturnType<typeof useReferencePanel>;
  const Harness = () => {
    panel = useReferencePanel({
      dockApi: null,
      snapshotId: "one",
      sourcePanelId: "diff",
      guideOpen: false,
      hasReferenceSource,
      closeTokenHover: () => {
        events.push("card closed");
      },
      onShowReferences: () => {},
    });
    return null;
  };
  root = createRoot(document.createElement("div"));
  await act(() => {
    must(root).render(<Harness />);
  });
  await act(() => {
    panel.handleCodeNavRequest({
      symbol: "charge",
      filePath: "a.ts",
      line: 1,
      charStart: 0,
      side: "new",
    });
  });
  return events;
};

describe.if(typeof document !== "undefined")("opening References", () => {
  test("closes the hover card before it searches", async () => {
    expect(await openReferences(true)).toEqual([
      "card closed",
      "/api/code-nav/resolve",
    ]);
  });

  test("closes the card even when there is nothing to search", async () => {
    expect(await openReferences(false)).toEqual(["card closed"]);
  });
});
