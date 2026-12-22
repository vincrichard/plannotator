/**
 * DOM-gated tests (DOM_TESTS=1) for image previews in the all-files view
 * (#1598). Registered in .github/workflows/test.yml's "Run UI seam-contract +
 * DOM tests" step.
 *
 * The failure under guard: Pierre's CodeView sizes each item from
 * `itemMetrics` and never measures the custom header slot, and the Before/After
 * image preview renders inside that slot. Without telling Pierre the slot's
 * real height, an image card is modeled as a bare 33px header, so it leaves the
 * virtual window after ~33px of scroll and the code files below jump into its
 * place. The fix hands the measured header height to that item's own
 * VirtualizedFileDiff (`setMetrics`) and re-lays it out (`updateItem`).
 *
 * The real virtualizer cannot run under happy-dom (no layout), so these tests
 * drive the seam: the header slot's measured height must reach the item's
 * instance, only for image-preview items, and follow the card when it shrinks.
 */
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";

import React, { useImperativeHandle, useRef } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { must, act, actSync } from "../testing/helpers";
import { useStableCallback } from "../testing/use-stable-callback";
import type { DiffFile } from "../types";

let lastCodeViewProps: CapturedProps | null = null;
const updatedItemIds: string[] = [];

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
  getSingularPatch: (patch: string) => ({
    name: /diff --git a\/(?<path>\S+)/u.exec(patch)?.[1] ?? "file.ts",
    type: "change",
    hunks: [],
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
        updateItem: (item: { id: string }) => {
          updatedItemIds.push(item.id);
          itemsRef.current.set(item.id, item);
          return true;
        },
        updateItemId: () => true,
        scrollTo: () => {},
        setSelectedLines: () => {},
        getSelectedLines: () => null,
        clearSelectedLines: () => {},
        getInstance: () => ({
          getRenderedItems: () => [],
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

const { AllFilesCodeView } = await import("./all-files-code-view");

const hasDom = typeof document !== "undefined";

// --- Layout stand-ins (happy-dom has no layout) ------------------------------

/** Height the "browser" reports for a header slot that holds a preview. */
let previewHeaderHeight = 0;
// PANEL_HEADER_HEIGHT
const HEADER_HEIGHT = 33;

const observers = new Set<FakeResizeObserver>();
class FakeResizeObserver {
  private readonly targets = new Set<Element>();
  private readonly callback: ResizeObserverCallback;
  constructor(notify: ResizeObserverCallback) {
    this.callback = notify;
    observers.add(this);
  }
  observe(el: Element) {
    this.targets.add(el);
  }
  unobserve(el: Element) {
    this.targets.delete(el);
  }
  disconnect() {
    this.targets.clear();
    observers.delete(this);
  }
  fire() {
    if (this.targets.size === 0) {
      return;
    }
    const entries = [...this.targets].map((target) => ({
      target,
      contentRect: target.getBoundingClientRect(),
      borderBoxSize: [],
      contentBoxSize: [],
      devicePixelContentBoxSize: [],
    }));
    this.callback(entries, this);
  }
}
const resizeAll = () => {
  for (const observer of observers) {
    observer.fire();
  }
};

const originalResizeObserver = globalThis.ResizeObserver;
const originalRect = hasDom
  ? Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "getBoundingClientRect"
    )
  : undefined;

const measureHeader = function measureHeader(this: HTMLElement) {
  const height = this.querySelector("[data-test-preview]")
    ? previewHeaderHeight
    : HEADER_HEIGHT;
  return {
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 800,
    bottom: height,
    width: 800,
    height,
    toJSON() {},
  };
};
const installLayout = () => {
  Reflect.set(globalThis, "ResizeObserver", FakeResizeObserver);
  HTMLElement.prototype.getBoundingClientRect = measureHeader;
};

// --- Fixtures ------------------------------------------------------------------

const imageFile: DiffFile = {
  path: "public/icon.png",
  patch:
    "diff --git a/public/icon.png b/public/icon.png\nindex 1111111..2222222 100644\nBinary files a/public/icon.png and b/public/icon.png differ",
  additions: 0,
  deletions: 0,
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

const renderImagePreview = () => <div data-test-preview="" />;

type Props = Partial<React.ComponentProps<typeof AllFilesCodeView>>;
let root: Root | null = null;
let host: HTMLElement | null = null;
let headerRoot: Root | null = null;
let headerHost: HTMLElement | null = null;

const render = async (overrides: Props = {}) => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    must(root).render(
      <AllFilesCodeView
        files={[imageFile, codeFile]}
        diffStyle="split"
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
    await Bun.sleep(25);
  });
};

interface CapturedProps {
  className?: string;
  containerRef?: React.Ref<HTMLDivElement>;
  initialItems?: SeededItem[];
  renderCustomHeader: (item: SeededItem) => React.ReactNode;
  options: {
    onPostRender: (
      node: HTMLElement,
      instance: unknown,
      phase: string,
      context: { item: SeededItem }
    ) => void;
  };
}
interface SeededItem {
  id: string;
  collapsed?: boolean;
}
const seededItem = (id: string) =>
  must((lastCodeViewProps?.initialItems ?? []).find((item) => item.id === id));

/** Mount one item's custom header the way CodeView's header slot would. */
const mountHeader = async (id: string, item: SeededItem = seededItem(id)) => {
  const { renderCustomHeader } = must(lastCodeViewProps);
  if (!headerHost) {
    headerHost = document.createElement("div");
    document.body.append(headerHost);
    headerRoot = createRoot(headerHost);
  }
  await act(() => {
    must(headerRoot).render(<>{renderCustomHeader(item)}</>);
  });
};

/** Fire CodeView's onPostRender for an item with a stand-in instance. */
const mockMetrics = () => ({
  setMetrics: mock((_metrics?: Record<string, unknown>) => {}),
});
const postRender = (id: string, instance = mockMetrics()) => {
  const { options } = must(lastCodeViewProps);
  actSync(() => {
    options.onPostRender(document.createElement("div"), instance, "mount", {
      item: seededItem(id),
    });
  });
  return instance;
};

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
  updatedItemIds.length = 0;
  observers.clear();
  previewHeaderHeight = 0;
  Reflect.set(globalThis, "ResizeObserver", originalResizeObserver);
  if (originalRect) {
    Object.defineProperty(
      HTMLElement.prototype,
      "getBoundingClientRect",
      originalRect
    );
  } else if (hasDom) {
    Reflect.deleteProperty(HTMLElement.prototype, "getBoundingClientRect");
  }
});

afterAll(() => {
  void mock.module("@pierre/diffs", () => realPierreDiffs);
  void mock.module("@pierre/diffs/react", () => realPierreDiffsReact);
});

describe.if(hasDom)(
  "all-files image previews keep their real height in the virtual list (#1598)",
  () => {
    test("an image card's measured header height reaches its item's metrics and re-lays it out", async () => {
      installLayout();
      previewHeaderHeight = 420;
      await render({ renderImagePreview });

      await mountHeader(imageFile.path);
      const instance = postRender(imageFile.path);
      const { setMetrics } = instance;

      expect(setMetrics).toHaveBeenCalledTimes(1);
      expect(setMetrics.mock.calls[0]?.[0]?.diffHeaderHeight).toBe(420);
      // The rest of the item's metrics stay the shared ones.
      expect(setMetrics.mock.calls[0]?.[0]?.hunkSeparatorHeight).toBe(32);
      expect(updatedItemIds).toContain(imageFile.path);

      // The re-layout renders the item again; with nothing changed that render
      // must not re-apply, or every render would trigger another one.
      updatedItemIds.length = 0;
      postRender(imageFile.path, instance);
      expect(setMetrics).toHaveBeenCalledTimes(1);
      expect(updatedItemIds).toEqual([]);
    });

    test("the card growing after its images load, and collapsing to a bare header, both re-size the item", async () => {
      installLayout();
      // loading placeholder
      previewHeaderHeight = 233;
      await render({ renderImagePreview });
      await mountHeader(imageFile.path);
      const { setMetrics } = postRender(imageFile.path);
      expect(setMetrics.mock.calls.at(-1)?.[0]?.diffHeaderHeight).toBe(233);

      // images decoded
      previewHeaderHeight = 391;
      actSync(() => {
        resizeAll();
      });
      expect(setMetrics.mock.calls.at(-1)?.[0]?.diffHeaderHeight).toBe(391);

      // Collapsing removes the preview: the item must go back to the shared
      // header height rather than keep a 391px hole.
      await mountHeader(imageFile.path, {
        ...seededItem(imageFile.path),
        collapsed: true,
      });
      actSync(() => {
        resizeAll();
      });
      expect(setMetrics.mock.calls.at(-1)?.[0]?.diffHeaderHeight).toBe(
        HEADER_HEIGHT
      );
    });

    test("a hidden panel (0px) keeps the last measured height instead of collapsing the card", async () => {
      installLayout();
      previewHeaderHeight = 400;
      await render({ renderImagePreview });
      await mountHeader(imageFile.path);
      const { setMetrics } = postRender(imageFile.path);
      expect(setMetrics).toHaveBeenCalledTimes(1);

      previewHeaderHeight = 0;
      actSync(() => {
        resizeAll();
      });
      expect(setMetrics).toHaveBeenCalledTimes(1);
    });

    test("code files and hosts without image previews (guide chain, guides.show) never get a per-item override", async () => {
      installLayout();
      previewHeaderHeight = 420;
      await render({ renderImagePreview });
      await mountHeader(codeFile.path);
      expect(postRender(codeFile.path).setMetrics).not.toHaveBeenCalled();

      if (root) {
        await act(() => root?.unmount());
      }
      host?.remove();
      // no renderImagePreview
      await render();
      await mountHeader(imageFile.path);
      expect(postRender(imageFile.path).setMetrics).not.toHaveBeenCalled();
    });
  }
);
