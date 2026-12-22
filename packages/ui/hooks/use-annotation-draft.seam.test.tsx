/**
 * Seam test: DraftTransport override (setDraftTransport / resetDraftTransport).
 *
 * Contract:
 *  - fake.load() is called on mount (isApiMode: true, not shared).
 *  - fake.save() is called after scheduleDraftSave() fires (annotations non-empty).
 *  - resetDraftTransport() restores the default transport (does not call the fake).
 *
 * Requires DOM — runs under bun test (preloaded via bunfig.toml).
 *
 * IMPORTANT: function references are captured at module-load time (top-level)
 * so they remain valid even when configure.test.ts's mock.module() replaces
 * the module exports later during test execution.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { setTimeout as delay } from "node:timers/promises";

import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { requestUrl, stubFetch, at, must } from "../test-setup/assert";
import { AnnotationType } from "../types";
import type { Annotation } from "../types";
import * as useAnnotationDraftModule from "./use-annotation-draft";
import type { DraftTransport } from "./use-annotation-draft";

// Capture real function references at import time.
const { setDraftTransport } = useAnnotationDraftModule;
const { resetDraftTransport } = useAnnotationDraftModule;
const { useAnnotationDraft } = useAnnotationDraftModule;

const hasDom = typeof document !== "undefined";

afterEach(() => {
  resetDraftTransport();
  if (hasDom) {
    document.body.innerHTML = "";
  }
});

const makeFakeTransport = (): {
  transport: DraftTransport;
  state: { loaded: number; saved: object[] };
} => {
  const state = { loaded: 0, saved: [] as object[] };
  const transport: DraftTransport = {
    load: async () => {
      state.loaded += 1;
      return await Promise.resolve({ data: null, generation: null });
    },
    save: async (body: object) => {
      state.saved.push(body);
      await Promise.resolve();
    },
    remove: async () => {},
  };
  return { transport, state };
};

const ANNOTATION: Annotation = {
  id: "ann-seam-1",
  blockId: "block-1",
  startOffset: 0,
  endOffset: 4,
  type: AnnotationType.COMMENT,
  text: "seam check",
  originalText: "Test",
  createdA: Date.now(),
};

type HookOptions = Parameters<typeof useAnnotationDraft>[0];
type HookResult = ReturnType<typeof useAnnotationDraft>;

const Harness = ({
  opts,
  resultRef,
}: {
  opts: HookOptions;
  resultRef: { current: HookResult | null };
}) => {
  const result = useAnnotationDraft(opts);
  React.useLayoutEffect(() => {
    resultRef.current = result;
  });
  return null;
};

const mountHook = async (
  opts: HookOptions
): Promise<{
  result: { readonly current: HookResult };
  unmount: () => Promise<void>;
}> => {
  const host = document.createElement("div");
  document.body.append(host);
  const resultRef: { current: HookResult | null } = { current: null };
  const root = createRoot(host);
  await actAndFlush(() => {
    root.render(<Harness opts={opts} resultRef={resultRef} />);
  });
  return {
    result: {
      get current(): HookResult {
        return must(resultRef.current, "useAnnotationDraft result");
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

const tick = async (ms: number) => {
  await act(async () => {
    await delay(ms);
  });
};

describe("DraftTransport seam", () => {
  test.skipIf(!hasDom)(
    "fake.load() is called on mount when isApiMode is true",
    async () => {
      const { transport, state } = makeFakeTransport();
      setDraftTransport(transport);

      const session = await mountHook({
        annotations: [],
        globalAttachments: [],
        isApiMode: true,
        isSharedSession: false,
        submitted: false,
      });

      // Give the async load a moment to settle.
      await tick(50);

      expect(state.loaded).toBeGreaterThanOrEqual(1);

      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "fake.save() is called when scheduleDraftSave fires with annotations",
    async () => {
      const { transport, state } = makeFakeTransport();
      setDraftTransport(transport);

      const session = await mountHook({
        annotations: [ANNOTATION],
        globalAttachments: [],
        isApiMode: true,
        isSharedSession: false,
        submitted: false,
      });

      // let the mount-load settle + hasMountedRef = true
      await tick(50);

      await actAndFlush(() => {
        session.result.current.scheduleDraftSave();
      });

      // scheduleDraftSave has a 500 ms debounce; wait for it to fire.
      await tick(600);

      expect(state.saved.length).toBeGreaterThanOrEqual(1);

      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "resetDraftTransport restores the default (does not call the fake)",
    async () => {
      const { transport, state } = makeFakeTransport();
      setDraftTransport(transport);
      resetDraftTransport();

      // After reset, the default transport hits /api/draft — install a fetch spy.
      const fetchCalls: string[] = [];
      const realFetch = globalThis.fetch;
      globalThis.fetch = stubFetch(async (input: RequestInfo | URL) => {
        fetchCalls.push(requestUrl(input));
        return await Promise.resolve(
          Response.json({ found: false }, { status: 404 })
        );
      });

      const session = await mountHook({
        annotations: [],
        globalAttachments: [],
        isApiMode: true,
        isSharedSession: false,
        submitted: false,
      });

      await tick(50);

      globalThis.fetch = realFetch;

      // Fake was NOT called; the default transport hit /api/draft.
      expect(state.loaded).toBe(0);
      expect(fetchCalls.some((u) => u.includes("/api/draft"))).toBe(true);

      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "multi-target HTML annotations round-trip the draft transport verbatim",
    async () => {
      const MULTI_ANNOTATION: Annotation = {
        id: "ann-multi-1",
        blockId: "",
        startOffset: 0,
        endOffset: 0,
        type: AnnotationType.COMMENT,
        text: "Unify these",
        originalText: "Primary chip",
        createdA: Date.now(),
        htmlAnchor: {
          selector: "p.primary",
          tagName: "p",
          text: "Primary chip",
        },
        htmlAdditionalTargets: [
          {
            label: "Button",
            text: "Create",
            anchor: { selector: "span.btn", tagName: "span", text: "Create" },
          },
          // fail-closed target, no anchor
          { label: "rowchip", text: "adopted by 1" },
        ],
      };

      // Save side: the annotation (with its targets) appears in the save body.
      const { transport, state } = makeFakeTransport();
      setDraftTransport(transport);
      const session = await mountHook({
        annotations: [MULTI_ANNOTATION],
        globalAttachments: [],
        isApiMode: true,
        isSharedSession: false,
        submitted: false,
      });
      await tick(50);
      await actAndFlush(() => {
        session.result.current.scheduleDraftSave();
      });
      await tick(600);
      expect(state.saved.length).toBeGreaterThanOrEqual(1);
      expect(state.saved.at(-1)).toMatchObject({
        annotations: [
          { htmlAdditionalTargets: MULTI_ANNOTATION.htmlAdditionalTargets },
        ],
      });
      await session.unmount();

      // Restore side: a stored draft hands the targets back untouched.
      const restoreTransport: DraftTransport = {
        load: async () =>
          await Promise.resolve({
            data: {
              annotations: [MULTI_ANNOTATION],
              globalAttachments: [],
              ts: Date.now(),
            },
            generation: 1,
          }),
        save: async () => {},
        remove: async () => {},
      };
      setDraftTransport(restoreTransport);
      const restoreSession = await mountHook({
        annotations: [],
        globalAttachments: [],
        isApiMode: true,
        isSharedSession: false,
        submitted: false,
      });
      await tick(50);
      expect(restoreSession.result.current.draftBanner?.count).toBe(1);
      const restored = restoreSession.result.current.restoreDraft();
      expect(at(restored.annotations, 0).htmlAdditionalTargets).toEqual(
        MULTI_ANNOTATION.htmlAdditionalTargets
      );
      await restoreSession.unmount();
    }
  );
});
