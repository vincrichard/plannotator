import {
  spyOn,
  afterAll,
  afterEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";

import type { CodeAnnotation, SelectedLineRange } from "@plannotator/ui/types";
import React, { useEffect, useImperativeHandle, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import {
  expectRecord,
  setControlValue,
  inSequence,
  requestUrl,
  stubFetchFn,
  must,
  act,
} from "../testing/helpers";
import { useStableCallback } from "../testing/use-stable-callback";
import type { DiffFile } from "../types";

let codeViewMounts = 0;
let codeViewUnmounts = 0;
let scrollTargets: Record<string, unknown>[] = [];
interface ViewerItem {
  id: string;
  type: "diff";
  annotations: { metadata: { annotationId: string } }[];
}
interface ViewerProps {
  className?: string;
  containerRef?: React.Ref<HTMLDivElement>;
  initialItems: ViewerItem[];
  selectedLines?: { id: string; range: SelectedLineRange };
  onSelectedLinesChange: (value: {
    id: string;
    range: SelectedLineRange;
  }) => void;
  onScroll: () => void;
  renderCustomHeader: (item: ViewerItem) => React.ReactNode;
  options: {
    diffStyle: string;
    enableLineSelection: boolean;
    enableGutterUtility: boolean;
    onPostRender: (...args: unknown[]) => void;
    onLineSelectionEnd: (
      range: SelectedLineRange | null,
      context: { item: ViewerItem | undefined }
    ) => void;
    onGutterUtilityClick: (
      range: SelectedLineRange,
      context: { item: ViewerItem }
    ) => void;
  };
}
interface CapturedToolbar {
  fileOccurrence?: number;
  patch: string;
  onAskAI: (text: string) => Promise<unknown>;
  onAddAnnotation: (type: string, text: string) => void;
}
let lastCodeViewProps: ViewerProps | null = null;
let lastToolbarProps: CapturedToolbar | null = null;
let toolbarSelections: (SelectedLineRange | null)[] = [];
let workerPoolReady = true;
/** The items the mocked viewer has on screen, by top offset. */
let renderedItems: { id: string; top: number }[] = [];

// Captured BEFORE the mocks below replace the specifiers, so this file can put
// the real modules back when it is done. `mock.module` is process global and
// bun does not unwind it at file boundaries: without this, every later file in
// the same run sees this file's stubs — a `getSingularPatch` with no hunks and
// a `processFile` that returns null. That leaked into
// diff-viewer.fullContentSwap.test.tsx on the Linux runner (and not on macOS),
// where it presented as a diff that silently never rendered.
//
// The SPREAD is load-bearing, exactly as configure.test.ts documents. A
// namespace object is a live view of the module record, and `mock.module`
// rewrites that record in place — so holding `await import(...)` and handing it
// back later re-installs the STUBS as themselves and restores nothing. Spread
// snapshots the real export values into a plain object at capture time, before
// any stub exists.
const parsedPatches: string[] = [];
const realPierreDiffs = { ...(await import("@pierre/diffs")) };
const realPierreDiffsReact = { ...(await import("@pierre/diffs/react")) };
const { resolveSyntaxTheme: realResolveSyntaxTheme } =
  await import("@plannotator/ui/utils/syntax-theme");

void mock.module("../worker-pool", () => ({
  useIsWorkerPoolReadyOrDisabled: () => workerPoolReady,
  useWorkerPoolThemeSync: () => {},
}));

void mock.module("../hooks/use-pierre-theme", () => ({
  buildLineBgOverrides: () => "",
  resolveSyntaxTheme: realResolveSyntaxTheme,
  usePierreTheme: () => ({ type: "light", css: "" }),
}));

void mock.module("@pierre/diffs", () => ({
  getSingularPatch: (patch: string) => {
    parsedPatches.push(patch);
    return {
      name: patch.includes("target.ts") ? "target.ts" : "file.ts",
      type: "change",
      hunks: [],
      splitLineCount: 1,
      unifiedLineCount: 1,
      isPartial: true,
      deletionLines: [],
      additionLines: [],
    };
  },
  processFile: () => null,
}));

void mock.module("@pierre/diffs/react", () => ({
  CodeView: React.forwardRef(
    (props: ViewerProps, ref: React.ForwardedRef<unknown>) => {
      const itemsRef = useRef(
        new Map((props.initialItems ?? []).map((item) => [item.id, item]))
      );
      React.useLayoutEffect(() => {
        lastCodeViewProps = props;
      });
      useEffect(() => {
        codeViewMounts += 1;
        return () => {
          codeViewUnmounts += 1;
        };
      }, []);
      useImperativeHandle(ref, () => ({
        addItems: () => {},
        getItem: (id: string) => itemsRef.current.get(id),
        updateItem: (item: ViewerItem) => {
          itemsRef.current.set(item.id, item);
          return true;
        },
        updateItemId: () => true,
        scrollTo: (target: Record<string, unknown>) =>
          scrollTargets.push(target),
        setSelectedLines: () => {},
        getSelectedLines: () => null,
        clearSelectedLines: () => {},
        getInstance: () => ({
          getRenderedItems: () => renderedItems,
          getScrollTop: () => 0,
          getScrollHeight: () => (renderedItems.length ? 1000 : 0),
          getHeight: () => 0,
          getTopForItem: (id: string) =>
            renderedItems.find((item) => item.id === id)?.top ?? 0,
          scrollTo: (target: Record<string, unknown>) =>
            scrollTargets.push(target),
        }),
      }));
      return <div ref={props.containerRef} className={props.className} />;
    }
  ),
  // AllFilesCodeView imports EditProvider alongside CodeView/useStableCallback.
  // mock.module replaces the whole specifier, so every value export the
  // component reads must be present here or the import throws at load time.
  EditProvider: ({ children }: { children?: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children),
  useStableCallback,
}));

void mock.module("./toolbar-host", () => ({
  ToolbarHost: React.forwardRef((_props: CapturedToolbar, ref) => {
    React.useLayoutEffect(() => {
      lastToolbarProps = _props;
    });
    useImperativeHandle(ref, () => ({
      handleLineSelectionEnd: (range: SelectedLineRange | null) => {
        toolbarSelections.push(range);
      },
      openLineAnnotation: () => {},
      handleTokenClick: () => {},
      startEdit: () => {},
    }));
    return null;
  }),
}));

const { AllFilesCodeView } = await import("./all-files-code-view");

const hasDom = typeof document !== "undefined";
let root: Root | null = null;
let host: HTMLElement | null = null;

const file: DiffFile = {
  path: "target.ts",
  patch:
    "diff --git a/target.ts b/target.ts\n--- a/target.ts\n+++ b/target.ts\n@@ -1 +1 @@\n-old\n+new",
  additions: 1,
  deletions: 1,
  status: "modified",
};

const view = (
  overrides: Partial<React.ComponentProps<typeof AllFilesCodeView>> = {}
) => (
  <AllFilesCodeView
    files={[file]}
    diffStyle="unified"
    annotations={[]}
    selectedAnnotationId={null}
    scrollTargetAnnotation={null}
    pendingSelection={null}
    onLineSelection={() => {}}
    onAddAnnotationForFile={() => {}}
    onEditAnnotation={() => {}}
    onSelectAnnotation={() => {}}
    onDeleteAnnotation={() => {}}
    {...overrides}
  />
);

const render = async (
  overrides: Partial<React.ComponentProps<typeof AllFilesCodeView>> = {}
) => {
  await act(async () => {
    must(root).render(view(overrides));
    await Bun.sleep(25);
  });
};

afterEach(async () => {
  if (root) {
    await act(() => root?.unmount());
  }
  root = null;
  host?.remove();
  host = null;
  codeViewMounts = 0;
  codeViewUnmounts = 0;
  scrollTargets = [];
  lastCodeViewProps = null;
  toolbarSelections = [];
  lastToolbarProps = null;
  workerPoolReady = true;
  renderedItems = [];
});

// Hand the real @pierre/diffs back to the process. Only the two library
// specifiers are restored. The sibling-module mocks above are NOT scoped to
// this file — `mock.module` resolves a relative specifier to an absolute module
// path, so any later file importing packages/review-editor/worker-pool,
// hooks/use-pierre-theme or components/toolbar-host sees these stubs too. They are
// left in place because workerPool cannot be captured here at all: it imports
// the Vite-only `?worker&inline` virtual module, which bun cannot resolve.
// Files that need the real ones must not share this process — that is what the
// isolated "diff-renderer DOM tests" step in .github/workflows/test.yml is for.
afterAll(() => {
  void mock.module("@pierre/diffs", () => realPierreDiffs);
  void mock.module("@pierre/diffs/react", () => realPierreDiffsReact);
});

// Guards the capture idiom itself. If the spreads above are ever reduced back
// to a bare `await import(...)`, the "real" handles become live views of the
// mocked module records and the afterAll restore silently degrades to a no-op —
// which is how discard-restore-render.test.tsx started seeing `processFile()`
// return null on the runs where the runner walked this file first.
describe("the @pierre/diffs restore handles", () => {
  test("hold the real exports, not the stubs installed over them", async () => {
    const stubbed = await import("@pierre/diffs");
    const stubbedReact = await import("@pierre/diffs/react");

    // The live namespaces are this file's stubs: `processFile: () => null`.
    expect(stubbed.processFile.length).toBe(0);

    // The captured handles must not have followed them.
    expect(realPierreDiffs.processFile).not.toBe(stubbed.processFile);
    expect(realPierreDiffs.processFile.length).toBe(2);
    expect(realPierreDiffsReact.CodeView).not.toBe(stubbedReact.CodeView);
  });
});

describe("AllFilesCodeView guide mount state", () => {
  test.skipIf(!hasDom)(
    "retains annotations received while the worker pool is loading",
    async () => {
      host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
      const files = [file];
      workerPoolReady = false;
      await render({ files });
      const annotations = [
        {
          id: "discussion-marker-agent-opening",
          type: "comment" as const,
          filePath: file.path,
          lineStart: 1,
          lineEnd: 1,
          side: "old" as const,
          text: "answered:1",
          createdAt: 1,
        },
      ];
      await render({ files, annotations });
      expect(codeViewMounts).toBe(0);
      workerPoolReady = true;
      await render({ files, annotations });
      const items = must(lastCodeViewProps).initialItems;
      expect(
        items[0]?.annotations.map(
          (annotation) => annotation.metadata.annotationId
        )
      ).toContain("discussion-marker-agent-opening");
      expect(codeViewMounts).toBe(1);
    }
  );

  test.skipIf(!hasDom)(
    "does not remount when the live shell collapse value changes",
    async () => {
      host = document.createElement("div");
      host.style.height = "400px";
      document.body.append(host);
      root = createRoot(host);

      await render({ mountCollapsed: false });
      expect(codeViewMounts).toBe(1);

      await render({ mountCollapsed: true });
      expect(codeViewMounts).toBe(1);
      expect(codeViewUnmounts).toBe(0);
    }
  );

  test.skipIf(!hasDom)(
    "restores the initial scroll position only once per mount",
    async () => {
      host = document.createElement("div");
      host.style.height = "400px";
      document.body.append(host);
      root = createRoot(host);

      await render({ initialScrollPosition: 120 });
      await render({ initialScrollPosition: 360 });

      expect(
        scrollTargets.filter((target) => target.type === "position")
      ).toEqual([{ type: "position", position: 120 }]);
    }
  );
});

const getSelectionCallbacks = () => {
  const { options, initialItems } = must(lastCodeViewProps);
  const item = must(initialItems[0]);
  return { options, item };
};

const mountCompact = async (
  compactTouchLayout: boolean,
  onSelection?: (range: SelectedLineRange | null) => void,
  sourceSide?: "new"
) => {
  host = document.createElement("div");
  host.style.height = "400px";
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    must(root).render(
      <Harness
        compactTouchLayout={compactTouchLayout}
        {...(onSelection === undefined ? {} : { onSelection })}
        {...(sourceSide === undefined ? {} : { sourceSide })}
      />
    );
    await Bun.sleep(25);
  });
};

const Harness = ({
  compactTouchLayout,
  onSelection,
  sourceSide,
}: {
  compactTouchLayout: boolean;
  sourceSide?: "new";
  onSelection?: (range: SelectedLineRange | null) => void;
}) => {
  const [pendingSelection, setPendingSelection] =
    useState<SelectedLineRange | null>(null);
  return view({
    compactTouchLayout,
    sourceSide,
    diffStyle: "split",
    pendingSelection,
    onLineSelection: (range) => {
      onSelection?.(range);
      setPendingSelection(range);
    },
  });
};

describe("AllFilesCodeView compact-touch line selection", () => {
  // Stands in for App: a published range comes straight back down as
  // `pendingSelection`. That loop is load-bearing — CodeView's selection is
  // controlled, and the reconcile effect clears the highlight whenever
  // pendingSelection is null, so a statically-null prop would wipe the range
  // the preserve branch just painted.

  test.skipIf(!hasDom)(
    "preserves a dragged range, then opens the composer from the gutter action",
    async () => {
      const observedSelections: (SelectedLineRange | null)[] = [];
      const range: SelectedLineRange = { start: 4, end: 8, side: "additions" };
      await mountCompact(true, (selection) => {
        observedSelections.push(selection);
      });
      const { options, item } = getSelectionCallbacks();

      await act(() => {
        options.onLineSelectionEnd?.(range, { item });
      });

      expect(observedSelections.at(-1)).toEqual(range);
      expect(toolbarSelections).toEqual([]);
      // Publishing the range upward is only half of "preserved": CodeView's
      // selection is controlled here, so the highlight only survives if the range
      // is also handed back down. Without this the composer would stay shut on a
      // range nothing paints.
      expect(lastCodeViewProps?.selectedLines).toEqual({ id: item.id, range });

      await act(() => {
        options.onGutterUtilityClick?.(range, { item });
      });

      expect(toolbarSelections).toEqual([range]);
    }
  );

  test.skipIf(!hasDom)(
    "anchors unchanged repository context to current source for selection, mobile capture and the discussion composer",
    async () => {
      const observedSelections: (SelectedLineRange | null)[] = [];
      const oldRange: SelectedLineRange = {
        start: 42,
        end: 44,
        side: "deletions",
        endSide: "deletions",
      };
      const expectedRange: SelectedLineRange = {
        ...oldRange,
        side: "additions",
        endSide: "additions",
      };
      await mountCompact(
        true,
        (selection) => {
          observedSelections.push(selection);
        },
        "new"
      );
      const { options, item } = getSelectionCallbacks();
      expect(must(lastCodeViewProps).options.diffStyle).toBe("unified");
      const selected = must(lastCodeViewProps).onSelectedLinesChange;
      await act(() => {
        selected({ id: item.id, range: oldRange });
      });
      expect(observedSelections.at(-1)).toEqual(expectedRange);
      await act(() => {
        options.onLineSelectionEnd?.(oldRange, { item });
      });
      expect(lastCodeViewProps?.selectedLines).toEqual({
        id: item.id,
        range: expectedRange,
      });
      expect(toolbarSelections).toEqual([]);
      await act(() => {
        options.onGutterUtilityClick?.(oldRange, { item });
      });
      expect(toolbarSelections).toEqual([expectedRange]);
    }
  );

  test.skipIf(!hasDom)(
    "retains old-side selection in ordinary diff blocks",
    async () => {
      const range: SelectedLineRange = { start: 4, end: 8, side: "deletions" };
      await mountCompact(false);
      const { options, item } = getSelectionCallbacks();
      await act(() => {
        options.onLineSelectionEnd?.(range, { item });
      });
      expect(toolbarSelections).toEqual([range]);
      expect(must(lastCodeViewProps).options.diffStyle).toBe("split");
    }
  );

  test.skipIf(!hasDom)(
    "keeps the incumbent desktop selection-to-composer transition",
    async () => {
      const range: SelectedLineRange = { start: 4, end: 8, side: "additions" };
      await mountCompact(false);
      const { options, item } = getSelectionCallbacks();

      await act(async () => {
        options.onLineSelectionEnd?.(range, { item });
        await Bun.sleep(0);
      });

      expect(toolbarSelections).toEqual([range]);
    }
  );
});

describe("AllFilesCodeView excerpt actions", () => {
  test.skipIf(!hasDom)(
    "passes the rendered repository excerpt and new-side range to Ask agent and comment callbacks",
    async () => {
      host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
      const contextFile: DiffFile = {
        ...file,
        path: "entry.ts",
        patch:
          "diff --git a/entry.ts b/entry.ts\n--- a/entry.ts\n+++ b/entry.ts\n@@ -42,1 +42,1 @@\n existingEntry();\n",
        additions: 0,
        deletions: 0,
      };
      const asks: unknown[][] = [];
      const comments: unknown[][] = [];
      await render({
        files: [contextFile],
        sourceSide: "new",
        pendingSelection: { start: 42, end: 42, side: "deletions" },
        onAskAIForFile: (...args) => {
          asks.push(args);
        },
        onAddAnnotationForFile: (...args) => {
          comments.push(args);
        },
      });
      const [item] = must(lastCodeViewProps).initialItems;
      await act(() => {
        must(lastCodeViewProps).options.onLineSelectionEnd(
          { start: 42, end: 42, side: "deletions" },
          { item }
        );
      });
      await act(async () => {
        await must(lastToolbarProps).onAskAI("Why does this entry exist?");
        must(lastToolbarProps).onAddAnnotation("comment", "Check the entry");
      });
      const selection = {
        file: contextFile,
        range: { start: 42, end: 42, side: "additions" },
      };
      expect(asks).toEqual([
        ["entry.ts", "Why does this entry exist?", selection],
      ]);
      expect(comments[0]?.[0]).toBe("entry.ts");
      expect(comments[0]?.[8]).toEqual(selection);
    }
  );
});

describe("AllFilesCodeView with one file changed by two commits", () => {
  test.skipIf(!hasDom)(
    "asks and comments about the diff the selection was made in",
    async () => {
      host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
      const [first, second] = [2, 3].map((scale): DiffFile => ({
        ...file,
        patch: file.patch.replace("+new", `+scale = ${scale}`),
      }));
      const asks: unknown[][] = [];
      const comments: unknown[][] = [];
      const SelectionHarness = () => {
        const [pendingSelection, setPendingSelection] =
          useState<
            React.ComponentProps<typeof AllFilesCodeView>["pendingSelection"]
          >(null);
        return view({
          files,
          fileOrder: "list",
          pendingSelection,
          onLineSelection: setPendingSelection,
          onAskAIForFile: (...args) => {
            asks.push(args);
          },
          onAddAnnotationForFile: (...args) => {
            comments.push(args);
          },
        });
      };
      const files = [must(first), must(second)];
      await act(async () => {
        must(root).render(<SelectionHarness />);
        await Bun.sleep(25);
      });
      const items = must(lastCodeViewProps).initialItems;
      const range: SelectedLineRange = { start: 1, end: 1, side: "additions" };
      // The second, then the first at the very same lines: only the item tells them apart.
      await inSequence(
        [
          [1, second],
          [0, first],
        ] as const,
        async ([index, asked]) => {
          await act(async () => {
            must(lastCodeViewProps).options.onLineSelectionEnd(range, {
              item: must(items[index]),
            });
            await Bun.sleep(0);
          });
          expect(lastCodeViewProps?.selectedLines).toEqual({
            id: must(items[index]).id,
            range,
          });
          expect(lastToolbarProps?.patch).toBe(must(asked).patch);
          await act(async () => {
            await must(lastToolbarProps).onAskAI("Why this scale?");
            must(lastToolbarProps).onAddAnnotation("comment", "Check");
          });
          expect(expectRecord(must(asks.at(-1))[2]).file).toBe(must(asked));
          expect(expectRecord(must(comments.at(-1))[8]).file).toBe(must(asked));
        }
      );
      expect(toolbarSelections).toEqual([range, range]);
    }
  );
});

const box = () => must(document.querySelector<HTMLTextAreaElement>("textarea"));

const pressC = async () => {
  await act(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "c", bubbles: true })
    );
  });
};

const typeComment = async (text: string) => {
  await act(() => {
    setControlValue(box(), text);
    box().dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const submitComment = async (text: string) => {
  await typeComment(text);
  await act(() => {
    box().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        metaKey: true,
        bubbles: true,
      })
    );
  });
};
const mountTwice = async (
  onAddFileCommentForFile: (...args: unknown[]) => void
) => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const files = [2, 3].map((scale): DiffFile => ({
    ...file,
    patch: file.patch.replace("+new", `+scale = ${scale}`),
  }));
  await render({ files, fileOrder: "list", onAddFileCommentForFile });
  const { initialItems: items, renderCustomHeader: header } =
    must(lastCodeViewProps);
  const slots = items.map((item) => {
    const slot = document.createElement("div");
    document.body.append(slot);
    const slotRoot = createRoot(slot);
    return {
      mount: async () => {
        await act(() => {
          slotRoot.render(header(item));
        });
      },
      unmount: async () => {
        await act(() => {
          slotRoot.unmount();
        });
        slot.remove();
      },
    };
  });
  await inSequence(slots, async (slot) => {
    await slot.mount();
  });
  const scrollTo = async (tops: number[]) => {
    await act(async () => {
      renderedItems = items.map(({ id }, index) => ({
        id,
        top: must(tops[index]),
      }));
      must(lastCodeViewProps).onScroll();
      await Bun.sleep(25);
    });
  };

  return { slots, scrollTo, type: typeComment, submit: submitComment };
};

const fileComment = (id: string, fileOccurrence?: number): CodeAnnotation => ({
  id,
  type: "comment",
  scope: "file",
  filePath: file.path,
  lineStart: 1,
  lineEnd: 1,
  side: "new",
  text: `note ${id}`,
  createdAt: 1,
  ...(fileOccurrence === undefined ? {} : { fileOccurrence }),
});

const comment = (id: string, fileOccurrence?: number): CodeAnnotation => ({
  id,
  type: "comment",
  filePath: file.path,
  lineStart: 1,
  lineEnd: 1,
  side: "new",
  text: id,
  createdAt: 1,
  ...(fileOccurrence === undefined ? {} : { fileOccurrence }),
});

describe("AllFilesCodeView in a patch of several commits", () => {
  test.skipIf(!hasDom)(
    "puts a comment only on the diff it names, and draws each diff without the next commit",
    async () => {
      host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
      const mail = `-- \n2.43.0\n\nFrom ${"a".repeat(40)} Mon Sep 17 00:00:00 2001\nSubject: next\n\n`;
      const files = [2, 3].map((scale): DiffFile => ({
        ...file,
        patch: `${file.patch.replace("+new", `+scale = ${scale}`)}${mail}`,
      }));

      parsedPatches.length = 0;
      await act(async () => {
        must(root).render(
          view({
            files,
            fileOrder: "list",
            annotations: [
              comment("second", 1),
              comment("first", 0),
              comment("both"),
            ],
            selectedAnnotationId: "second",
            scrollTargetAnnotation: { id: "second", token: 1 },
          })
        );
        await Bun.sleep(25);
      });
      const items = must(lastCodeViewProps).initialItems;
      expect(
        items.map((item) =>
          item.annotations.map(({ metadata }) => metadata.annotationId)
        )
      ).toEqual([
        ["first", "both"],
        ["second", "both"],
      ]);
      expect(must(must(lastCodeViewProps).selectedLines).id).toBe(
        must(items[1]).id
      );
      expect(scrollTargets.at(-1)?.id).toBe(must(items[1]).id);
      expect(parsedPatches.length).toBeGreaterThan(0);
      for (const patch of parsedPatches) {
        expect(patch).not.toContain("Subject: next");
      }
    }
  );

  test.skipIf(!hasDom)(
    "shows a file comment only under the diff it names, and new ones name theirs",
    async () => {
      host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
      const files = [2, 3].map((scale): DiffFile => ({
        ...file,
        patch: file.patch.replace("+new", `+scale = ${scale}`),
      }));

      await act(async () => {
        must(root).render(
          view({
            files,
            fileOrder: "list",
            annotations: [
              fileComment("second", 1),
              fileComment("first", 0),
              fileComment("both"),
            ],
            onAddFileCommentForFile: () => {},
          })
        );
        await Bun.sleep(25);
      });
      const items = must(lastCodeViewProps).initialItems;
      const header = must(lastCodeViewProps).renderCustomHeader;
      const notes = async (index: number) => {
        const slot = document.createElement("div");
        document.body.append(slot);
        const slotRoot = createRoot(slot);
        await act(() => {
          slotRoot.render(header(must(items[index])));
        });
        const found = ["first", "second", "both"].filter((id) =>
          slot.textContent.includes(`note ${id}`)
        );
        await act(() => {
          slotRoot.unmount();
        });
        slot.remove();
        return found;
      };
      expect([await notes(0), await notes(1)]).toEqual([
        ["first", "both"],
        ["second", "both"],
      ]);
    }
  );

  /** Both diffs of one file with their headers mounted, the way CodeView's slots are. */

  test.skipIf(!hasDom)(
    "`c` comments on the diff being read, not the first one of its file",
    async () => {
      const added: unknown[][] = [];
      const { slots, scrollTo, submit } = await mountTwice((...args) => {
        added.push(args);
      });
      await scrollTo([0, 500]);
      await scrollTo([-500, 0]);
      await pressC();
      await submit("second diff");
      expect(added).toEqual([[file.path, "second diff", 1]]);
      await inSequence(slots, async (slot) => {
        await slot.unmount();
      });
    }
  );

  test.skipIf(!hasDom)(
    "an unsent file comment stays with the diff it was typed on",
    async () => {
      const { slots, scrollTo, type, submit } = await mountTwice(() => {});
      const escape = async () => {
        await act(() => {
          box().dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
          );
        });
      };
      await scrollTo([0, 500]);
      await scrollTo([-500, 0]);
      await pressC();
      await type("about the second commit");
      await escape();
      expect(document.querySelector("textarea")).toBeNull();
      await scrollTo([0, 500]);
      await pressC();
      expect(box().value).toBe("");
      await escape();
      await scrollTo([-500, 0]);
      await pressC();
      expect(box().value).toBe("about the second commit");
      await submit("sent");
      await inSequence(slots, async (slot) => {
        await slot.unmount();
      });
    }
  );

  test.skipIf(!hasDom)(
    "tells the line comment box which diff of the file it is on",
    async () => {
      const { slots } = await mountTwice(() => {});
      const items = must(lastCodeViewProps).initialItems;
      await inSequence([1, 0], async (index) => {
        await act(() => {
          must(lastCodeViewProps).options.onLineSelectionEnd(
            { start: 1, end: 1, side: "additions" },
            { item: must(items[index]) }
          );
        });
        expect(lastToolbarProps?.fileOccurrence).toBe(index);
      });
      await inSequence(slots, async (slot) => {
        await slot.unmount();
      });
    }
  );

  test.skipIf(!hasDom)(
    "dragging over the code of one diff comments on that diff, not another one of its file",
    async () => {
      const { slots } = await mountTwice(() => {});
      const items = must(lastCodeViewProps).initialItems;
      const { onPostRender } = must(lastCodeViewProps).options;
      const viewport = must(must(host).querySelector(".overflow-y-auto"));
      await inSequence([1, 0], async (index) => {
        // What the viewer draws for an item: its lines, in a shadow root.
        const container = document.createElement("diffs-container");
        viewport.append(container);
        const shadow =
          container.shadowRoot ?? container.attachShadow({ mode: "open" });
        shadow.innerHTML =
          '<div data-line="1" data-line-type="change-addition">one</div><div data-line="2" data-line-type="change-addition">two</div>';
        const [first, last] = [...shadow.children].map((line) =>
          must(line.firstChild)
        );
        const selection = {
          isCollapsed: false,
          anchorNode: first,
          focusNode: last,
          toString: () => "one\ntwo",
          removeAllRanges() {
            this.isCollapsed = true;
          },
        };
        Object.assign(shadow, { getSelection: () => selection });
        await act(async () => {
          onPostRender(container, {}, "mount", { item: must(items[index]) });
          container.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
          await Bun.sleep(50);
        });
        expect(toolbarSelections.at(-1)).toEqual({
          start: 1,
          end: 2,
          side: "additions",
          endSide: "additions",
        });
        expect(lastToolbarProps?.fileOccurrence).toBe(index);
        expect(lastToolbarProps?.patch).toContain(`+scale = ${index + 2}`);
        container.remove();
      });
      expect(toolbarSelections).toHaveLength(2);
      await inSequence(slots, async (slot) => {
        await slot.unmount();
      });
    }
  );

  test.skipIf(!hasDom)(
    "`c` still works on one diff after the other one of its file left the screen",
    async () => {
      const added: unknown[][] = [];
      const { slots, scrollTo, submit } = await mountTwice((...args) => {
        added.push(args);
      });
      await scrollTo([0, 500]);
      await must(slots[1]).unmount();
      await pressC();
      expect(document.querySelector("textarea")).not.toBeNull();
      await submit("first diff");
      expect(added).toEqual([[file.path, "first diff", 0]]);
      await must(slots[0]).unmount();
    }
  );
});

const mountReadOnly = async (
  overrides: Partial<React.ComponentProps<typeof AllFilesCodeView>>
) => {
  // A second mount inside one test replaces the previous tree instead of leaking it.
  if (root) {
    await act(() => root?.unmount());
  }
  host?.remove();
  host = document.createElement("div");
  host.style.height = "400px";
  document.body.append(host);
  root = createRoot(host);
  await render(overrides);
};

describe("AllFilesCodeView readOnly (portable guide host)", () => {
  // The portable Guided Review viewer renders this component with no server
  // and no review state behind it (decision record D2/D4). These guard the
  // three things read-only must switch off without changing what the diff
  // LOOKS like: selection affordances, the window keydown handler, and the
  // /api/file-content augmentation fetch.

  test.skipIf(!hasDom)(
    "turns off line and gutter selection only in read-only mode",
    async () => {
      await mountReadOnly({ readOnly: true });
      let { options } = must(lastCodeViewProps);
      expect(options.enableLineSelection).toBe(false);
      expect(options.enableGutterUtility).toBe(false);

      // The default-on half catches an inverted `!readOnly` breaking the in-app reviewer.
      await mountReadOnly({});
      ({ options } = must(lastCodeViewProps));
      expect(options.enableLineSelection).toBe(true);
      expect(options.enableGutterUtility).toBe(true);
    }
  );

  test.skipIf(!hasDom)(
    "never fetches file content when an item mounts",
    async () => {
      const originalFetch = globalThis.fetch;
      const calls: string[] = [];
      globalThis.fetch = stubFetchFn(async (input: RequestInfo | URL) => {
        calls.push(requestUrl(input));
        return await Promise.resolve(
          Response.json(
            { oldContent: "a", newContent: "b" },
            {
              status: 200,
            }
          )
        );
      });
      try {
        await mountReadOnly({ readOnly: true, isActive: true });
        const { options } = must(lastCodeViewProps);
        const [item] = must(lastCodeViewProps).initialItems;
        await act(async () => {
          options.onPostRender?.(document.createElement("div"), {}, "mount", {
            item,
          });
          await Bun.sleep(10);
        });
        expect(
          calls.filter((url) => url.includes("/api/file-content"))
        ).toHaveLength(0);
      } finally {
        globalThis.fetch = originalFetch;
      }
    }
  );

  test.skipIf(!hasDom)(
    "control: a live host does fetch file content on item mount",
    async () => {
      const originalFetch = globalThis.fetch;
      const calls: string[] = [];
      globalThis.fetch = stubFetchFn(async (input: RequestInfo | URL) => {
        calls.push(requestUrl(input));
        return await Promise.resolve(
          Response.json(
            { oldContent: null, newContent: null },
            {
              status: 200,
            }
          )
        );
      });
      try {
        await mountReadOnly({ isActive: true });
        const { options } = must(lastCodeViewProps);
        await act(async () => {
          options.onPostRender?.(document.createElement("div"), {}, "mount", {
            item: must(lastCodeViewProps).initialItems[0],
          });
          await Bun.sleep(10);
        });
        expect(
          calls.filter((url) => url.includes("/api/file-content"))
        ).toHaveLength(1);
      } finally {
        globalThis.fetch = originalFetch;
      }
    }
  );

  test.skipIf(!hasDom)(
    "does not install the window keydown handler",
    async () => {
      const added = spyOn(window, "addEventListener");
      try {
        await mountReadOnly({ readOnly: true, isActive: true });
        expect(
          added.mock.calls.filter(([type]) => type === "keydown")
        ).toHaveLength(0);
      } finally {
        added.mockRestore();
      }
    }
  );
});
