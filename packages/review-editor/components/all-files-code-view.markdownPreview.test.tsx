/**
 * DOM-gated tests (DOM_TESTS=1) for Markdown previews in the all-files view.
 * Registered in .github/workflows/test.yml's "Run UI seam-contract + DOM
 * tests" step (it mocks @pierre/diffs, so it runs with --isolate).
 *
 * The contract under guard: a previewed Markdown file's card replaces its
 * diff rows. Its CodeView item carries a hunkless diff (so Pierre draws
 * nothing under the header slot that holds the preview) and gets the real
 * diff back the moment the file goes back to Source; the header carries the
 * host's view control (the Source / Changes / Read menu) for Markdown files
 * only; a search hit in a previewed file sends it back to Source.
 * A host that passes no `markdownPreview` (the guide chain, guides.show) gets
 * none of it.
 */
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";

import React, { useImperativeHandle, useRef } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { must, act } from "../testing/helpers";
import { useStableCallback } from "../testing/use-stable-callback";
import type { DiffFile } from "../types";
import { requireInstance } from "../utils/values";

let lastCodeViewProps: CapturedProps | null = null;
// What the stand-in CodeView reports as on screen, and the edit session's file.
let renderedItems: { id: string; element: HTMLElement }[] = [];
let viewport: HTMLElement | undefined;
let fakeEditingItemId: string | null = null;
const scrolls: string[] = [];
const updatedItems: {
  id: string;
  fileDiff: { hunks: unknown[]; cacheKey?: string };
}[] = [];

const realPierreDiffs = { ...(await import("@pierre/diffs")) };
const realPierreDiffsReact = { ...(await import("@pierre/diffs/react")) };
const { resolveSyntaxTheme: realResolveSyntaxTheme } =
  await import("@plannotator/ui/utils/syntax-theme");

void mock.module("../worker-pool", () => ({
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));

void mock.module("../hooks/use-pierre-theme", () => ({
  buildLineBgOverrides: () => "",
  resolveSyntaxTheme: realResolveSyntaxTheme,
  usePierreTheme: () => ({ type: "light", css: "" }),
}));

void mock.module("@pierre/diffs", () => ({
  DEFAULT_CODE_VIEW_FILE_METRICS:
    realPierreDiffs.DEFAULT_CODE_VIEW_FILE_METRICS,
  // One stand-in hunk per patch that has one, so "hunkless" is observable.
  getSingularPatch: (patch: string) => ({
    name: /diff --git a\/(?<path>\S+)/u.exec(patch)?.[1] ?? "file.ts",
    type: "change",
    hunks: patch.includes("@@") ? [{ stand: "in" }] : [],
    splitLineCount: 1,
    unifiedLineCount: 1,
    isPartial: true,
    deletionLines: [],
    additionLines: [],
  }),
  processFile: () => null,
}));

void mock.module("@pierre/diffs/react", () => ({
  CodeView: React.forwardRef(
    (props: CapturedProps, ref: React.ForwardedRef<unknown>) => {
      const itemsRef = useRef(
        new Map((props.initialItems ?? []).map((item) => [item.id, item]))
      );
      lastCodeViewProps = props;
      useImperativeHandle(ref, () => ({
        addItems: () => {},
        getItem: (id: string) => itemsRef.current.get(id),
        updateItem: (item: {
          id: string;
          fileDiff: { hunks: unknown[]; cacheKey?: string };
        }) => {
          updatedItems.push({ id: item.id, fileDiff: item.fileDiff });
          itemsRef.current.set(item.id, item);
          return true;
        },
        updateItemId: () => true,
        scrollTo: (target: { id?: string }) => {
          scrolls.push(target.id ?? "");
        },
        setSelectedLines: () => {},
        getSelectedLines: () => null,
        clearSelectedLines: () => {},
        getInstance: () => ({
          getRenderedItems: () => renderedItems,
          getContainerElement: () => viewport,
          getScrollTop: () => 0,
          getScrollHeight: () => 0,
          getHeight: () => 0,
          getTopForItem: () => 0,
          scrollTo: () => {},
        }),
      }));
      return <div ref={props.containerRef} className={props.className} />;
    }
  ),
  EditProvider: ({ children }: { children?: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children),
  useStableCallback,
}));

void mock.module("./toolbar-host", () => ({
  ToolbarHost: React.forwardRef((_props, ref) => {
    useImperativeHandle(ref, () => ({
      handleLineSelectionEnd: () => {},
      openLineAnnotation: () => {},
      handleTokenClick: () => {},
      startEdit: () => {},
    }));
    return null;
  }),
}));

// An edit session stand-in: only which item it holds matters here.
void mock.module("../edit/use-edit-session", () => ({
  useEditSession: () =>
    new Proxy(
      {
        editingItemId: fakeEditingItemId,
        editingItemIdRef: { current: fakeEditingItemId },
        editUnavailableRef: { current: new Map() },
        dirtyStore: { subscribe: () => () => {}, getSnapshot: () => 0 },
        createEditor: undefined,
      },
      {
        get: (target, key) => {
          const value: unknown =
            key in target ? Reflect.get(target, key) : () => {};
          return value;
        },
      }
    ),
}));

const { AllFilesCodeView } = await import("./all-files-code-view");

const hasDom = typeof document !== "undefined";

const mdFile: DiffFile = {
  path: "docs/guide.md",
  patch:
    "diff --git a/docs/guide.md b/docs/guide.md\n--- a/docs/guide.md\n+++ b/docs/guide.md\n@@ -1 +1 @@\n-# Old\n+# New",
  additions: 1,
  deletions: 1,
  status: "modified",
};
const codeFile: DiffFile = {
  path: "src/app.ts",
  patch:
    "diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-old\n+new",
  additions: 1,
  deletions: 1,
  status: "modified",
};

type Props = Partial<React.ComponentProps<typeof AllFilesCodeView>>;
interface CapturedProps {
  className?: string;
  containerRef?: React.Ref<HTMLDivElement>;
  initialItems?: SeededItem[];
  renderCustomHeader: (item: SeededItem) => React.ReactNode;
}
interface SeededItem {
  id: string;
  collapsed?: boolean;
  fileDiff: { hunks: unknown[]; cacheKey?: string };
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let headerRoot: Root | null = null;
let headerHost: HTMLElement | null = null;

const viewProps = (
  overrides: Props
): React.ComponentProps<typeof AllFilesCodeView> => ({
  files: [mdFile, codeFile],
  diffStyle: "split",
  annotations: [],
  selectedAnnotationId: null,
  scrollTargetAnnotation: null,
  pendingSelection: null,
  onLineSelection: () => {},
  onAddAnnotationForFile: () => {},
  onEditAnnotation: () => {},
  onSelectAnnotation: () => {},
  onDeleteAnnotation: () => {},
  isActive: true,
  ...overrides,
});

const render = async (overrides: Props = {}) => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    must(root).render(<AllFilesCodeView {...viewProps(overrides)} />);
    await Bun.sleep(25);
  });
};

const rerender = async (overrides: Props) => {
  await act(async () => {
    must(root).render(<AllFilesCodeView {...viewProps(overrides)} />);
    await Bun.sleep(25);
  });
};

const seededItem = (id: string) =>
  must((lastCodeViewProps?.initialItems ?? []).find((item) => item.id === id));

/** Mount one item's custom header the way CodeView's header slot would. */
const mountHeader = async (id: string) => {
  const { renderCustomHeader } = must(lastCodeViewProps);
  if (!headerHost) {
    headerHost = document.createElement("div");
    document.body.append(headerHost);
    headerRoot = createRoot(headerHost);
  }
  await act(() => {
    must(headerRoot).render(<>{renderCustomHeader(seededItem(id))}</>);
  });
  return headerHost;
};

const preview = (paths: string[], calls: [string, string][]) => ({
  previewedPaths: new Set(paths),
  isPreviewable: (file: DiffFile) => file.path.endsWith(".md"),
  show: (path: string, view: string) => {
    calls.push([path, view]);
  },
  renderViewControl: ({
    file,
    touch,
  }: {
    file: DiffFile;
    iconOnly: boolean;
    touch: boolean;
  }) => (
    <span data-test-md-view-control={file.path} data-touch={String(touch)} />
  ),
  render: ({ file }: { file: DiffFile }) => (
    <div data-test-md-preview={file.path} />
  ),
});

afterEach(async () => {
  if (root) {
    await act(() => root?.unmount());
  }
  if (headerRoot) {
    await act(() => headerRoot?.unmount());
  }
  host?.remove();
  headerHost?.remove();
  headerRoot = null;
  root = headerRoot;
  headerHost = null;
  host = headerHost;
  lastCodeViewProps = null;
  updatedItems.length = 0;
  renderedItems = [];
  viewport = undefined;
  fakeEditingItemId = null;
  scrolls.length = 0;
});

afterAll(() => {
  void mock.module("@pierre/diffs", () => realPierreDiffs);
  void mock.module("@pierre/diffs/react", () => realPierreDiffsReact);
});

const previewBox = (top: number, bottom: number) => {
  const el = document.createElement("div");
  el.getBoundingClientRect = () => ({
    top,
    bottom,
    left: 0,
    right: 800,
    width: 800,
    height: bottom - top,
    x: 0,
    y: top,
    toJSON: () => ({}),
  });
  document.body.append(el);
  return el;
};

const box = (top: number, bottom: number) => {
  const el = document.createElement("div");
  el.tabIndex = 0;
  el.getBoundingClientRect = () => ({
    top,
    bottom,
    left: 0,
    right: 800,
    width: 800,
    height: bottom - top,
    x: 0,
    y: top,
    toJSON: () => ({}),
  });
  document.body.append(el);
  return el;
};

describe.if(hasDom)("Markdown previews in the all-files view", () => {
  test("a previewed Markdown file shows its card instead of diff rows; code files are untouched", async () => {
    const calls: [string, string][] = [];
    await render({ markdownPreview: preview([mdFile.path], calls) });

    expect(seededItem(mdFile.path).fileDiff.hunks).toEqual([]);
    expect(seededItem(mdFile.path).fileDiff.cacheKey).toEndWith("#md-preview");
    expect(seededItem(codeFile.path).fileDiff.hunks.length).toBe(1);

    const header = await mountHeader(mdFile.path);
    expect(
      header.querySelector(`[data-test-md-preview="${mdFile.path}"]`)
    ).not.toBeNull();
    expect(
      header.querySelector<HTMLElement>(
        `[data-test-md-view-control="${mdFile.path}"]`
      )?.dataset.touch
    ).toBe("false");

    const codeHeader = await mountHeader(codeFile.path);
    expect(codeHeader.querySelector("[data-test-md-view-control]")).toBeNull();
  });

  test("Source swaps the real diff back in place, and a rendered view swaps it out again", async () => {
    const calls: [string, string][] = [];
    await render({ markdownPreview: preview([], calls) });
    expect(seededItem(mdFile.path).fileDiff.hunks.length).toBe(1);

    await rerender({ markdownPreview: preview([mdFile.path], calls) });
    const on = must(updatedItems.findLast((u) => u.id === mdFile.path));
    expect(on.fileDiff.hunks).toEqual([]);

    await rerender({ markdownPreview: preview([], calls) });
    const off = must(updatedItems.findLast((u) => u.id === mdFile.path));
    expect(off.fileDiff.hunks.length).toBe(1);
    expect(updatedItems.some((u) => u.id === codeFile.path)).toBe(false);
  });

  test("a search hit in a previewed file sends it back to Source", async () => {
    const calls: [string, string][] = [];
    const match = {
      id: "m1",
      filePath: mdFile.path,
      side: "addition" as const,
      lineNumber: 1,
      text: "# New",
      snippet: "# New",
      matchStart: 2,
      matchEnd: 5,
    };
    await render({ markdownPreview: preview([mdFile.path], calls) });
    await rerender({
      markdownPreview: preview([mdFile.path], calls),
      activeSearchMatch: match,
      activeSearchMatchId: "m1",
    });
    expect(calls).toContainEqual([mdFile.path, "source"]);
  });

  test("tells the host which file the edit session holds, so its view is locked", async () => {
    const editing: (string | null)[] = [];
    fakeEditingItemId = mdFile.path;
    await render({
      markdownPreview: {
        ...preview([], []),
        onEditingFileChange: (path: string | null) => {
          editing.push(path);
        },
      },
      enableEditSuggestions: true,
      onAddSuggestionsForFile: () => {},
    });
    expect(editing.at(-1)).toBe(mdFile.path);
    fakeEditingItemId = null;
    await rerender({
      markdownPreview: {
        ...preview([], []),
        onEditingFileChange: (path: string | null) => {
          editing.push(path);
        },
      },
      enableEditSuggestions: true,
      onAddSuggestionsForFile: () => {},
    });
    expect(editing.at(-1)).toBeNull();
  });

  test("the file in an edit session keeps its diff; the swap held back runs once the edit ends, and search scrolls there", async () => {
    const calls: [string, string][] = [];
    // Stable files: only the edit session changes between the renders below.
    const editProps = {
      files: [mdFile, codeFile],
      enableEditSuggestions: true,
      onAddSuggestionsForFile: () => {},
    };
    fakeEditingItemId = mdFile.path;
    await render({ markdownPreview: preview([], calls), ...editProps });
    // Asked to show it rendered mid-edit: the editor's diff stays. One object
    // from here on, so only the edit session changes between renders.
    const held = preview([mdFile.path], calls);
    await rerender({ markdownPreview: held, ...editProps });
    expect(updatedItems.some((u) => u.id === mdFile.path)).toBe(false);

    // A search hit in it scrolls to the line instead of asking for Source.
    const match = {
      id: "m1",
      filePath: mdFile.path,
      side: "addition" as const,
      lineNumber: 1,
      text: "# New",
      snippet: "# New",
      matchStart: 2,
      matchEnd: 5,
    };
    await rerender({
      markdownPreview: held,
      ...editProps,
      activeSearchMatch: match,
      activeSearchMatchId: "m1",
    });
    await act(async () => {
      await Bun.sleep(40);
    });
    expect(calls).not.toContainEqual([mdFile.path, "source"]);
    expect(scrolls).toContain(mdFile.path);

    // The edit ends: the held-back swap runs.
    fakeEditingItemId = null;
    await rerender({
      markdownPreview: held,
      ...editProps,
      activeSearchMatch: match,
      activeSearchMatchId: "m1",
    });
    expect(
      updatedItems.findLast((u) => u.id === mdFile.path)?.fileDiff.hunks
    ).toEqual([]);
  });

  test("P never picks a file in the overscan: focus counts only inside the viewport", async () => {
    let resolve: (() => string | null) | null = null;
    const secondMd: DiffFile = {
      ...mdFile,
      path: "docs/notes.md",
      patch: mdFile.patch.replaceAll("docs/guide.md", "docs/notes.md"),
    };

    viewport = box(0, 600);
    // rendered as overscan below the viewport
    const offscreen = box(700, 900);
    renderedItems = [
      { id: mdFile.path, element: box(0, 400) },
      { id: secondMd.path, element: offscreen },
    ];
    await render({
      files: [mdFile, secondMd],
      markdownPreview: {
        ...preview([], []),
        registerViewTarget: (fn: (() => string | null) | null) => {
          resolve = fn;
        },
      },
    });
    offscreen.focus();
    expect(document.activeElement).toBe(offscreen);
    expect(must<() => string | null>(resolve)()).toBe(mdFile.path);
  });

  test("P acts on the Markdown file under the pointer, else the top-most Markdown file in view (never just the last)", async () => {
    let resolve: (() => string | null) | null = null;
    const secondMd: DiffFile = {
      ...mdFile,
      path: "docs/notes.md",
      patch: mdFile.patch.replaceAll("docs/guide.md", "docs/notes.md"),
    };

    viewport = previewBox(0, 600);
    // Everything fits: code at the top, two Markdown files below it.
    renderedItems = [
      { id: codeFile.path, element: previewBox(0, 100) },
      { id: mdFile.path, element: previewBox(100, 300) },
      { id: secondMd.path, element: previewBox(300, 500) },
    ];
    await render({
      files: [codeFile, mdFile, secondMd],
      markdownPreview: {
        ...preview([], []),
        registerViewTarget: (fn: (() => string | null) | null) => {
          resolve = fn;
        },
      },
    });
    expect(resolve).not.toBeNull();
    // No pointer, no focus: the top-most Markdown file in view.
    expect(must<() => string | null>(resolve)()).toBe(mdFile.path);

    // The pointer over the second Markdown file.
    const surface = requireInstance(must(host).firstElementChild, HTMLElement);
    await act(() => {
      surface.dispatchEvent(
        new MouseEvent("pointermove", {
          bubbles: true,
          clientX: 50,
          clientY: 400,
        })
      );
    });
    expect(must<() => string | null>(resolve)()).toBe(secondMd.path);
    // Over the code file: nothing to switch.
    await act(() => {
      surface.dispatchEvent(
        new MouseEvent("pointermove", {
          bubbles: true,
          clientX: 50,
          clientY: 50,
        })
      );
    });
    expect(must<() => string | null>(resolve)()).toBeNull();
    // The pointer leaves (React derives pointerleave from pointerout): back
    // to the top-most Markdown file in view.
    await act(() => {
      surface.dispatchEvent(
        new MouseEvent("pointerout", {
          bubbles: true,
          relatedTarget: document.body,
        })
      );
    });
    expect(must<() => string | null>(resolve)()).toBe(mdFile.path);
  });

  test("without the host seam (guide chain, guides.show) nothing is previewed", async () => {
    await render();
    expect(seededItem(mdFile.path).fileDiff.hunks.length).toBe(1);
    const header = await mountHeader(mdFile.path);
    expect(header.querySelector("[data-test-md-view-control]")).toBeNull();
    expect(header.querySelector("[data-markdown-view-menu]")).toBeNull();
  });
});
