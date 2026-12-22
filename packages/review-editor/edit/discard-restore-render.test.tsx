/**
 * Discard must repaint the pristine diff PROMPTLY.
 *
 * Empirical repro of the QA-confirmed defect: after an edit session ends via
 * Discard, `writeRestore` correctly writes the pristine fileDiff (fresh
 * cacheKey, edit off, version bump, updateItem) — app/item state ends fully
 * pristine — but @pierre/diffs 1.3.2's DiffHunksRenderer.renderDiff only
 * swaps its render cache for new content while the cache is UNhighlighted.
 * The ended session leaves `renderCache.highlighted === true`, so the
 * teardown repaint keeps painting the stale EDITED content and merely queues
 * an async worker highlight of the pristine diff (30ms-seconds away, or
 * never if that task is invalidated). The fix clears the live instance's
 * render cache after the restore write so the very next paint takes the
 * cold-render path and shows pristine immediately.
 *
 * This is a full integration test: the REAL @pierre/diffs React CodeView +
 * EditProvider + worker pool (real Bun workers under happy-dom), the real
 * lazy editor chunk, real `Editor.applyEdits`, and the real useEditSession
 * controller. The assertion is deliberately bounded to a short settle after
 * `cancelEdit` — the pristine pixels must be there promptly, not after an
 * unbounded async heal.
 *
 * DOM-gated (DOM_TESTS=1) and registered in .github/workflows/test.yml's
 * "Run UI seam-contract + DOM tests" step.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { processFile } from "@pierre/diffs";
import type { CodeViewItem } from "@pierre/diffs";
import {
  CodeView,
  EditProvider,
  WorkerPoolContextProvider,
} from "@pierre/diffs/react";
import type { CodeViewHandle } from "@pierre/diffs/react";
import type { DiffAnnotationMetadata } from "@plannotator/ui/types";
import React, { useRef } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { must, act } from "../testing/helpers";
import type { DiffFile } from "../types";
import { isRecord } from "../utils/values";
import { isPierreEditor } from "./pierre-edit-adapter";
import { useEditSession } from "./use-edit-session";
import type { EditSessionApi } from "./use-edit-session";

const hasDom = typeof document !== "undefined";

// The repo's happy-dom preload (packages/ui/test-setup/happy-dom.ts) keeps
// Bun's native Worker global, so the pool below spawns REAL workers running
// Pierre's actual worker script — the bug only exists on the worker-pool
// rendering path.
const workerScriptPath = fileURLToPath(
  import.meta.resolve("@pierre/diffs/worker/worker.js")
);
const spawnedWorkers: Worker[] = [];

// happy-dom has no canvas 2d context; the editor's TextMeasure needs one.
const canvasPrototype = hasDom
  ? globalThis.HTMLCanvasElement?.prototype
  : undefined;
const originalGetContext = canvasPrototype
  ? Object.getOwnPropertyDescriptor(canvasPrototype, "getContext")
  : undefined;
if (canvasPrototype) {
  Object.defineProperty(canvasPrototype, "getContext", {
    configurable: true,
    writable: true,
    value: function value(
      this: HTMLCanvasElement,
      type: string,
      ...rest: unknown[]
    ) {
      if (type === "2d") {
        return {
          font: "",
          measureText: (text: string) => ({ width: (text?.length ?? 0) * 8 }),
        };
      }
      const original: unknown = originalGetContext?.value;
      if (typeof original !== "function") {
        return null;
      }
      const result: unknown = Reflect.apply(original, this, [type, ...rest]);
      return result;
    },
  });
}

afterAll(() => {
  if (canvasPrototype && originalGetContext) {
    Object.defineProperty(canvasPrototype, "getContext", originalGetContext);
  }
  for (const worker of spawnedWorkers) {
    try {
      worker.terminate();
    } catch {
      // Already gone.
    }
  }
});

// A realistically sized file (not a 3-liner) so the unfixed async heal has a
// real window — matching how the defect presents on actual review diffs.
const filler = (n: number, name: string) =>
  Array.from({ length: n }, (_, i) => `const ${name}${i} = ${i};`).join("\n");
const HEAD = filler(60, "filler");
const TAIL = filler(50, "tail");
const PRISTINE_NEW = `${HEAD}\nexport function add(a: number, b: number) {\n  return a + b;\n}\n${TAIL}\n`;
const OLD = `${HEAD}\nexport function add(a: number, b: number) {\n  return a + b; // old\n}\n${TAIL}\n`;

const PATCH = [
  "diff --git a/calc.ts b/calc.ts",
  "index 0000000..1111111 100644",
  "--- a/calc.ts",
  "+++ b/calc.ts",
  "@@ -58,7 +58,7 @@",
  " const filler57 = 57;",
  " const filler58 = 58;",
  " const filler59 = 59;",
  " export function add(a: number, b: number) {",
  "-  return a + b; // old",
  "+  return a + b;",
  " }",
  " const tail0 = 0;",
  "",
].join("\n");

const PRISTINE_MARKER = "return a + b;";
const EDITED_MARKER = "edited-marker";

/** All text content including shadow roots (Pierre renders into shadow DOM). */
const shadowText = (host: HTMLElement): string => {
  let out = host.textContent ?? "";
  const visit = (root: ParentNode) => {
    for (const el of root.querySelectorAll("*")) {
      const shadow = el.shadowRoot;
      if (shadow) {
        out += shadow.textContent ?? "";
        visit(shadow);
      }
    }
  };
  visit(host);
  return out;
};

const sleep = async (ms: number) => {
  await Bun.sleep(ms);
};

const waitFor = async (
  predicate: () => boolean,
  timeoutMs: number,
  stepMs = 25
): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  const check = async (): Promise<boolean> => {
    if (Date.now() < deadline) {
      if (predicate()) {
        return true;
      }
      await act(async () => {
        await sleep(stepMs);
      });
      return await check();
    }
    return predicate();
  };
  return await check();
};

describe.if(hasDom)(
  "edit-mode Discard repaints the pristine diff (DOM)",
  () => {
    let root: Root | null = null;
    let host: HTMLDivElement | null = null;

    afterAll(async () => {
      if (root) {
        await act(() => {
          must(root).unmount();
        });
        root = null;
      }
      host?.remove();
      host = null;
    });

    test("pristine content is visible (and edited content gone) promptly after cancelEdit", async () => {
      const fileDiff = must(
        processFile(PATCH, {
          oldFile: { name: "calc.ts", contents: OLD },
          newFile: { name: "calc.ts", contents: PRISTINE_NEW },
        })
      );
      expect(fileDiff).toBeTruthy();
      fileDiff.cacheKey = "gen-1::item-1";

      const item: CodeViewItem<DiffAnnotationMetadata> = {
        id: "item-1",
        type: "diff",
        fileDiff,
        version: 0,
      };
      const file: DiffFile = {
        path: "calc.ts",
        patch: PATCH,
        additions: 1,
        deletions: 1,
        status: "modified",
      };

      let api: EditSessionApi | null = null;
      let handle: CodeViewHandle<DiffAnnotationMetadata> | null = null;
      const fileSetKeyRef = { current: "gen-1" };

      const Harness = () => {
        const viewerRef = useRef<CodeViewHandle<DiffAnnotationMetadata> | null>(
          null
        );
        const itemIdToFileRef = useRef(new Map([[item.id, file]]));
        const reviewBaseRef = useRef<string | undefined>(undefined);
        const reviewSnapshotIdRef = useRef<string | undefined>(undefined);
        const annotationsRef = useRef([]);
        api = useEditSession({
          enabled: true,
          viewerRef,
          itemIdToFileRef,
          fileSetKeyRef,
          reviewBaseRef,
          reviewSnapshotIdRef,
          annotationsRef,
          onAddSuggestions: () => {},
          refreshItem: () => {},
        });
        return (
          <EditProvider createEditor={api.createEditor}>
            <CodeView<DiffAnnotationMetadata>
              ref={(h) => {
                viewerRef.current = h;
                handle = h;
              }}
              // happy-dom reports zero-size rects; give the virtualizer a
              // viewport so the item actually renders.
              containerRef={(el) => {
                if (el) {
                  el.getBoundingClientRect = () => ({
                    x: 0,
                    y: 0,
                    top: 0,
                    left: 0,
                    right: 1000,
                    bottom: 800,
                    width: 1000,
                    height: 800,
                    toJSON() {
                      return {};
                    },
                  });
                }
              }}
              initialItems={[item]}
              editorOptions={api.editorOptions}
              {...{ onItemEditChange: api.onItemEditChange }}
              {...{ onItemEditComplete: api.onItemEditComplete }}
            />
          </EditProvider>
        );
      };

      host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
      await act(() => {
        must(root).render(
          <WorkerPoolContextProvider
            poolOptions={{
              poolSize: 1,
              totalASTLRUCacheSize: 100,
              workerFactory: () => {
                const worker = new Worker(workerScriptPath);
                spawnedWorkers.push(worker);
                return worker;
              },
            }}
            highlighterOptions={{
              preferredHighlighter: "shiki-js",
              useTokenTransformer: true,
              langs: ["typescript"],
            }}
          >
            <Harness />
          </WorkerPoolContextProvider>
        );
      });

      // Reach the live FileDiff instance the same way the fix does.
      const isHighlighted = () => {
        const instance = handle
          ?.getInstance()
          ?.getRenderedItems()
          .find((r) => r.id === item.id)?.instance;
        const renderer: unknown = instance
          ? Reflect.get(instance, "hunksRenderer")
          : null;
        return (
          isRecord(renderer) &&
          isRecord(renderer.renderCache) &&
          renderer.renderCache.highlighted === true
        );
      };

      // Wait for the initial render to reach a HIGHLIGHTED cache — the exact
      // precondition under which upstream's renderDiff refuses to swap
      // content on the restore repaint.
      expect(await waitFor(isHighlighted, 15_000)).toBe(true);
      expect(shadowText(host)).toContain(PRISTINE_MARKER);

      // Enter edit mode through the real controller (awaits the real lazy
      // editor chunk, then flips item.edit on).
      await act(() => {
        must<EditSessionApi>(api).startEdit(item.id);
      });
      expect(
        await waitFor(
          () => must<EditSessionApi>(api).editingItemIdRef.current === item.id,
          10_000
        )
      ).toBe(true);
      expect(
        await waitFor(() => Boolean(handle?.getEditor(item.id)), 10_000)
      ).toBe(true);

      // A real keystroke through the real Editor: insert a uniquely
      // greppable line into the function body.
      const editor = must<CodeViewHandle<DiffAnnotationMetadata>>(
        handle
      ).getEditor(item.id);
      if (!isPierreEditor(editor)) {
        throw new TypeError("Editor not attached");
      }
      await act(() => {
        editor.applyEdits([
          {
            range: {
              start: { line: 61, character: 0 },
              end: { line: 61, character: 0 },
            },
            newText: `  // ${EDITED_MARKER}\n`,
          },
        ]);
      });
      expect(
        await waitFor(
          () => shadowText(must(host)).includes(EDITED_MARKER),
          10_000
        )
      ).toBe(true);

      // DISCARD, then assert within one short bounded settle (a frame's
      // worth) — NOT after the unbounded async worker heal the unfixed code
      // depends on.
      await act(() => {
        must<EditSessionApi>(api).cancelEdit();
      });
      await act(async () => {
        await sleep(16);
      });

      const text = shadowText(host);
      expect(text).toContain(PRISTINE_MARKER);
      expect(text).not.toContain(EDITED_MARKER);
      // And no annotation was created: Discard leaves state fully pristine.
      expect(must<EditSessionApi>(api).editingItemIdRef.current).toBeNull();
    }, 60_000);
  }
);
