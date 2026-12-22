/**
 * The control-visibility preferences (#1277) must gate the per-file diff
 * header too: a reviewer who turned the Viewed / Git Add controls off in the
 * Tree controls popover should not see them anywhere. Guards the flag
 * threading DiffViewer -> FileHeader (each flag hides only its own button,
 * and a visible button still fires its handler). The V / A shortcuts bypass
 * these buttons by design and are not exercised here.
 *
 * DOM-gated (DOM_TESTS=1) and registered in .github/workflows/test.yml's
 * "Run diff-renderer DOM tests" step.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";

import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { setControlValue, stubFetchFn, must, act } from "../testing/helpers";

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

void mock.module("./toolbar-host", () => ({
  ToolbarHost: React.forwardRef(() => null),
}));

const { DiffViewer } = await import("./diff-viewer");

const hasDom = typeof document !== "undefined";

const MARKDOWN_PATCH = [
  "diff --git a/README.md b/README.md",
  "index 0000000..1111111 100644",
  "--- a/README.md",
  "+++ b/README.md",
  "@@ -1,3 +1,5 @@",
  "-# Old",
  "+# New",
  " ",
  "-old text",
  "+| Feature | Status |",
  "+| --- | --- |",
  "+| Preview | **Ready** |",
  "",
].join("\n");

const TEXT_PATCH = [
  "diff --git a/calc.ts b/calc.ts",
  "index 0000000..1111111 100644",
  "--- a/calc.ts",
  "+++ b/calc.ts",
  "@@ -1,3 +1,3 @@",
  " const a = 1;",
  "-const b = 1;",
  "+const b = 2;",
  " const c = 3;",
  "",
].join("\n");

const VIEWED_BUTTON = 'button[title*="viewed (V)"]';
const STAGE_BUTTON = 'button[title*="this file (A)"]';

const waitFor = async <T,>(
  read: () => T | null | undefined,
  timeoutMs = 3000
): Promise<T> => {
  const start = Date.now();
  const poll = async (): Promise<T> => {
    const value = read();
    if (value !== undefined && value !== null) {
      return value;
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error("waitFor timed out");
    }
    await act(async () => {
      await Bun.sleep(20);
    });
    return await poll();
  };
  return await poll();
};

const view = (
  props: Partial<React.ComponentProps<typeof DiffViewer>>,
  onToggleViewed: () => void
) => (
  <DiffViewer
    patch={TEXT_PATCH}
    filePath="calc.ts"
    diffStyle="unified"
    annotations={[]}
    selectedAnnotationId={null}
    scrollTargetAnnotation={null}
    pendingSelection={null}
    onLineSelection={() => {}}
    onAddAnnotation={() => {}}
    onAddFileComment={() => {}}
    onEditAnnotation={() => {}}
    onSelectAnnotation={() => {}}
    onDeleteAnnotation={() => {}}
    onToggleViewed={onToggleViewed}
    onStage={() => {}}
    canStage
    {...props}
  />
);

const emptyContents = () => ({ oldContent: null, newContent: null });

describe.if(hasDom)("header control visibility (DOM)", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  const originalFetch = globalThis.fetch;

  const render = async (
    node: React.ReactElement,
    contents: {
      oldContent: string | null;
      newContent: string | null;
    } = emptyContents()
  ) => {
    globalThis.fetch = stubFetchFn(() =>
      Response.json(contents, {
        headers: { "content-type": "application/json" },
      })
    );

    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      must(root).render(node);
      await Bun.sleep(25);
    });
    return host;
  };

  const open = async (fileOccurrence: number) => {
    if (root) {
      await act(() => {
        must(root).unmount();
      });
    }
    const el = await render(view({ fileOccurrence }, () => {}));
    await act(() => {
      must(
        el.querySelector<HTMLButtonElement>(
          'button[title="Add file-scoped comment"]'
        )
      ).click();
    });
    return must(document.querySelector("textarea"));
  };
  afterEach(async () => {
    if (root) {
      await act(() => {
        must(root).unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
    globalThis.fetch = originalFetch;
  });

  test("both header buttons render by default and Viewed fires its handler", async () => {
    let toggled = 0;
    const el = await render(
      view({}, () => {
        toggled += 1;
      })
    );
    const viewedBtn = el.querySelector<HTMLButtonElement>(VIEWED_BUTTON);
    expect(viewedBtn).not.toBeNull();
    expect(el.querySelector(STAGE_BUTTON)).not.toBeNull();
    await act(() => {
      must(viewedBtn).click();
    });
    expect(toggled).toBe(1);
  });

  test("an unsent file comment stays with the diff it was typed on", async () => {
    const box = await open(1);
    await act(() => {
      setControlValue(box, "about the second commit");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const firstBox = await open(0);
    expect(firstBox.value).toBe("");
    const secondBox = await open(1);
    expect(secondBox.value).toBe("about the second commit");
  });

  test("showViewedControls={false} hides only the Viewed button", async () => {
    const el = await render(view({ showViewedControls: false }, () => {}));
    expect(el.querySelector(VIEWED_BUTTON)).toBeNull();
    expect(el.querySelector(STAGE_BUTTON)).not.toBeNull();
  });

  test("showStageControls={false} hides only the Git Add button", async () => {
    const el = await render(view({ showStageControls: false }, () => {}));
    expect(el.querySelector(STAGE_BUTTON)).toBeNull();
    expect(el.querySelector(VIEWED_BUTTON)).not.toBeNull();
  });

  test("one header menu: Changes renders the change, Read the whole new version, Source the diff again", async () => {
    const oldContent = "# Old\n\nold text\n";
    const newContent =
      "# New\n\n| Feature | Status |\n| --- | --- |\n| Preview | **Ready** |\n";
    const el = await render(
      view({ patch: MARKDOWN_PATCH, filePath: "README.md" }, () => {}),
      { oldContent, newContent }
    );

    const menuButton = () =>
      must(el.querySelector<HTMLButtonElement>("[data-markdown-view-menu]"));
    const choose = async (candidateView: string) => {
      await act(() => {
        menuButton().click();
      });
      const option = await waitFor(() =>
        document.querySelector<HTMLElement>(
          `[data-markdown-view-option="${candidateView}"]`
        )
      );
      await act(() => {
        option.click();
      });
    };
    expect(menuButton().dataset.markdownView).toBe("source");
    await choose("changes");
    await waitFor(() => el.querySelector(".plan-diff-added h1"));

    // The rendered diff: the old heading struck, the new one added.
    expect(el.querySelector(".plan-diff-removed h1")?.textContent).toBe("Old");
    expect(el.querySelector(".plan-diff-added h1")?.textContent).toBe("New");
    expect(el.querySelector("table")).not.toBeNull();
    expect(el.textContent).toContain("Ready");

    // The whole new version, no diff marks; the header menu is the file's only view control.
    await choose("read");
    expect([...el.querySelectorAll("h1")].map((h) => h.textContent)).toEqual([
      "New",
    ]);
    expect(el.querySelector(".plan-diff-removed, .plan-diff-added")).toBeNull();
    expect(el.querySelectorAll("[data-markdown-view-menu]").length).toBe(1);

    await choose("source");
    expect(el.querySelector("h1")).toBeNull();
    expect(menuButton().dataset.markdownView).toBe("source");
  });

  test("non-Markdown files do not show the preview toggle", async () => {
    const el = await render(view({}, () => {}));
    expect(el.querySelector("[data-markdown-preview-toggle]")).toBeNull();
  });
});
