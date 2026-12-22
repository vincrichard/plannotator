/**
 * DOM-gated tests (DOM_TESTS=1) for generated-file default collapse (#1317).
 * Registered in .github/workflows/test.yml's "Run UI seam-contract + DOM
 * tests" step.
 *
 * The behaviors under guard:
 *  - files in `generatedFiles` SEED their CodeView item collapsed (Pierre
 *    renders a collapsed item as its header bar only), other files don't;
 *  - collapse is a VIEW state, never a data filter: a collapsed generated
 *    item still carries its full fileDiff and seeded line annotations;
 *  - the header chevron expands in place (no CodeView remount) and reports
 *    the expansion to the owner so it can outlive remounts;
 *  - a file listed in `expandedGeneratedFiles` seeds expanded — the
 *    remount-survival half of the session contract;
 *  - a collapsed generated card shows the explicit placeholder strip, whose
 *    click expands through the SAME collapse-report funnel as the chevron;
 *  - search-match navigation expands through the funnel too, so a
 *    search-driven expansion survives a diff-switch re-seed.
 */
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";

import type { CodeAnnotation } from "@plannotator/ui/types";
import React, { useEffect, useImperativeHandle, useRef } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { act, must } from "../testing/helpers";
import { useStableCallback } from "../testing/use-stable-callback";
import type { DiffFile } from "../types";
import { noop } from "../utils/values";

interface SeededItem {
  id: string;
  collapsed?: boolean;
  fileDiff?: unknown;
  annotations?: unknown[];
}
interface ViewerProps {
  initialItems?: SeededItem[];
  className?: string;
  containerRef?: React.Ref<HTMLDivElement>;
  renderCustomHeader: (item: SeededItem) => React.ReactNode;
}
let lastCodeViewProps: ViewerProps | null = null;
let codeViewMounts = 0;

// Same capture/restore idiom as all-files-code-view.lifecycle.test.tsx — the
// SPREAD is load-bearing (mock.module rewrites the live module record).
const realPierreDiffs = { ...(await import("@pierre/diffs")) };
const realPierreDiffsReact = { ...(await import("@pierre/diffs/react")) };
const { resolveSyntaxTheme: realResolveSyntaxTheme } =
  await import("@plannotator/ui/utils/syntax-theme");

void mock.module("../worker-pool", () => ({
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: noop,
}));

void mock.module("../hooks/use-pierre-theme", () => ({
  buildLineBgOverrides: () => "",
  resolveSyntaxTheme: realResolveSyntaxTheme,
  usePierreTheme: () => ({ type: "light", css: "" }),
}));

void mock.module("@pierre/diffs", () => ({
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
    (props: ViewerProps, ref: React.ForwardedRef<unknown>) => {
      const itemsRef = useRef(
        new Map((props.initialItems ?? []).map((item) => [item.id, item]))
      );
      lastCodeViewProps = props;
      useEffect(() => {
        codeViewMounts += 1;
      }, []);
      useImperativeHandle(ref, () => ({
        addItems: noop,
        getItem: (id: string) => itemsRef.current.get(id),
        updateItem: (item: { id: string }) => {
          itemsRef.current.set(item.id, item);
          return true;
        },
        updateItemId: () => true,
        scrollTo: noop,
        setSelectedLines: noop,
        getSelectedLines: () => null,
        clearSelectedLines: noop,
        getInstance: () => ({
          getRenderedItems: () => [],
          getScrollTop: () => 0,
          getScrollHeight: () => 0,
          getHeight: () => 0,
          getTopForItem: () => 0,
          scrollTo: noop,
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
      handleLineSelectionEnd: noop,
      openLineAnnotation: noop,
      handleTokenClick: noop,
      startEdit: noop,
    }));
    return null;
  }),
}));

const { AllFilesCodeView } = await import("./all-files-code-view");

const hasDom = typeof document !== "undefined";
let root: Root | null = null;
let host: HTMLElement | null = null;
let headerRoot: Root | null = null;
let headerHost: HTMLElement | null = null;

const makeFile = (path: string): DiffFile => ({
  path,
  patch: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new`,
  additions: 1,
  deletions: 1,
  status: "modified",
});

const generatedFile = makeFile("gen/schema.sql");
const normalFile = makeFile("src/app.ts");

type Props = Partial<React.ComponentProps<typeof AllFilesCodeView>>;

const render = async (overrides: Props = {}) => {
  if (!host) {
    host = document.createElement("div");
    host.style.height = "400px";
    document.body.append(host);
    root = createRoot(host);
  }
  await act(async () => {
    must(root).render(
      <AllFilesCodeView
        files={[generatedFile, normalFile]}
        diffStyle="unified"
        annotations={[]}
        selectedAnnotationId={null}
        scrollTargetAnnotation={null}
        pendingSelection={null}
        onLineSelection={noop}
        onAddAnnotationForFile={noop}
        onEditAnnotation={noop}
        onSelectAnnotation={noop}
        onDeleteAnnotation={noop}
        generatedFiles={new Set(["gen/schema.sql"])}
        {...overrides}
      />
    );
    await Bun.sleep(25);
  });
};

const seededItems = () => lastCodeViewProps?.initialItems ?? [];
const renderHeaderFor = async (itemId: string): Promise<HTMLElement> => {
  const { renderCustomHeader } = must(lastCodeViewProps);
  expect(renderCustomHeader).toBeDefined();
  const item = seededItems().find((i) => i.id === itemId);
  expect(item).toBeDefined();
  if (!headerHost) {
    headerHost = document.createElement("div");
    document.body.append(headerHost);
    headerRoot = createRoot(headerHost);
  }
  await act(() => {
    must(headerRoot).render(must(renderCustomHeader)(must(item)));
  });
  return headerHost;
};

afterEach(async () => {
  if (root) {
    await act(() => root?.unmount());
  }
  if (headerRoot) {
    await act(() => headerRoot?.unmount());
  }
  root = null;
  headerRoot = null;
  host?.remove();
  headerHost?.remove();
  host = null;
  headerHost = null;
  codeViewMounts = 0;
  lastCodeViewProps = null;
});

afterAll(() => {
  void mock.module("@pierre/diffs", () => realPierreDiffs);
  void mock.module("@pierre/diffs/react", () => realPierreDiffsReact);
});

describe.if(hasDom)("generated-file default collapse (#1317)", () => {
  test("generated files seed collapsed with their diff data and annotations intact; others seed expanded", async () => {
    const annotation: CodeAnnotation = {
      id: "a1",
      type: "comment",
      filePath: "gen/schema.sql",
      lineStart: 1,
      lineEnd: 1,
      side: "new",
      text: "why is this regenerated?",
      createdAt: 1,
    };
    await render({ annotations: [annotation] });

    const gen = seededItems().find((i) => i.id === "gen/schema.sql");
    const normal = seededItems().find((i) => i.id === "src/app.ts");
    expect(gen?.collapsed).toBe(true);
    expect(normal?.collapsed).toBeUndefined();
    // Collapse is a view seed, never a data filter: the collapsed item still
    // carries the parsed diff and the projected line annotation.
    expect(gen?.fileDiff).toBeDefined();
    expect(gen?.annotations).toHaveLength(1);
  });

  test("the header chevron expands in place, reports to the owner, and shows the generated tag", async () => {
    const reports: [string, boolean][] = [];
    await render({
      onGeneratedFileCollapsedChange: (path, collapsed) => {
        reports.push([path, collapsed]);
      },
    });
    expect(codeViewMounts).toBe(1);

    const collapsedHeader = await renderHeaderFor("gen/schema.sql");
    expect(
      collapsedHeader.querySelector("[data-pn-generated-badge]")
    ).not.toBeNull();
    const chevron = collapsedHeader.querySelector<HTMLButtonElement>(
      'button[title="Expand diff"]'
    );
    expect(chevron).not.toBeNull();

    await act(() => {
      must(chevron).click();
    });
    expect(reports).toEqual([["gen/schema.sql", false]]);
    // Expansion is live item state — no CodeView remount (which would lose
    // scroll/selection state).
    expect(codeViewMounts).toBe(1);

    // The header re-render reflects the expanded item.
    const expandedHeader = await renderHeaderFor("gen/schema.sql");
    expect(
      expandedHeader.querySelector('button[title="Collapse diff"]')
    ).not.toBeNull();

    // A normal file's header carries no generated tag.
    const normalHeader = await renderHeaderFor("src/app.ts");
    expect(normalHeader.querySelector("[data-pn-generated-badge]")).toBeNull();
  });

  test("a file the user already expanded seeds expanded (remount survival)", async () => {
    await render({ expandedGeneratedFiles: new Set(["gen/schema.sql"]) });
    const gen = seededItems().find((i) => i.id === "gen/schema.sql");
    expect(gen?.collapsed).toBeUndefined();
  });

  test("the collapsed card shows the placeholder strip, which expands through the funnel", async () => {
    const reports: [string, boolean][] = [];
    await render({
      onGeneratedFileCollapsedChange: (path, collapsed) => {
        reports.push([path, collapsed]);
      },
    });

    const collapsedHeader = await renderHeaderFor("gen/schema.sql");
    const strip = collapsedHeader.querySelector<HTMLButtonElement>(
      "[data-pn-generated-collapsed-notice]"
    );
    expect(strip).not.toBeNull();
    // The fold is explicit, not a failed render: the strip carries the file's
    // +/- counts (server-derived data, so assert the data, not the prose).
    expect(must(strip).textContent).toContain("+1");
    expect(must(strip).textContent).toContain("-1");

    await act(() => {
      must(strip).click();
    });
    // Same funnel as the chevron: the expansion reports to the owner and the
    // live item expands in place (no CodeView remount).
    expect(reports).toEqual([["gen/schema.sql", false]]);
    expect(
      seededItems().find((i) => i.id === "gen/schema.sql")?.collapsed
    ).toBe(false);
    expect(codeViewMounts).toBe(1);

    // The re-rendered expanded card drops the strip.
    const expandedHeader = await renderHeaderFor("gen/schema.sql");
    expect(
      expandedHeader.querySelector("[data-pn-generated-collapsed-notice]")
    ).toBeNull();
  });

  test("search-match navigation expands through the funnel, surviving a re-seed round-trip", async () => {
    const reports: [string, boolean][] = [];
    const onChange = (path: string, collapsed: boolean) => {
      reports.push([path, collapsed]);
    };
    await render({ onGeneratedFileCollapsedChange: onChange });
    expect(
      seededItems().find((i) => i.id === "gen/schema.sql")?.collapsed
    ).toBe(true);

    // Search navigation lands in the collapsed generated file.
    await render({
      onGeneratedFileCollapsedChange: onChange,
      activeSearchMatch: {
        id: "m1",
        filePath: "gen/schema.sql",
        side: "addition",
        lineNumber: 1,
        text: "new",
        matchStart: 0,
        matchEnd: 3,
        snippet: "new",
      },
    });
    // The expansion reached the owner — before the F1 fix this site mutated
    // item.collapsed directly and the report was silently dropped, so the
    // expansion died on the next diff switch.
    expect(reports).toEqual([["gen/schema.sql", false]]);

    // Round trip: the owner feeds the reported expansion back while a diff
    // switch re-seeds items (new files identity + snapshot id) — the file the
    // search opened stays open.
    const expanded = new Set(
      reports.filter(([, collapsed]) => !collapsed).map(([path]) => path)
    );
    await render({
      files: [makeFile("gen/schema.sql"), makeFile("src/app.ts")],
      reviewSnapshotId: "post-switch",
      generatedFiles: new Set(["gen/schema.sql"]),
      expandedGeneratedFiles: expanded,
    });
    expect(
      seededItems().find((i) => i.id === "gen/schema.sql")?.collapsed
    ).toBeUndefined();
  });
});
