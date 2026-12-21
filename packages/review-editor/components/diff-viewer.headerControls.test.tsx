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

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { stubFetchFn } from "../testing/helpers";

const realResolveSyntaxTheme = (
  await import("@plannotator/ui/utils/syntax-theme")
).resolveSyntaxTheme;

mock.module("../worker-pool", () => ({
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));

mock.module("../hooks/use-pierre-theme", () => ({
  buildLineBgOverrides: () => "",
  resolveSyntaxTheme: realResolveSyntaxTheme,
  usePierreTheme: () => ({ type: "light", css: "" }),
}));

mock.module("./toolbar-host", () => ({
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

async function waitFor<T>(
  read: () => T | null | undefined,
  timeoutMs = 3000
): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = read();
    if (value) {
      return value;
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error("waitFor timed out");
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
}

describe.if(hasDom)("header control visibility (DOM)", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  const originalFetch = globalThis.fetch;

  async function render(
    node: React.ReactElement,
    contents: { oldContent: string | null; newContent: string | null } = {
      oldContent: null,
      newContent: null,
    }
  ) {
    globalThis.fetch = stubFetchFn(
      async () =>
        new Response(JSON.stringify(contents), {
          headers: { "content-type": "application/json" },
        })
    );

    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(node);
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    return host;
  }

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
    globalThis.fetch = originalFetch;
  });

  function view(
    props: Partial<React.ComponentProps<typeof DiffViewer>>,
    onToggleViewed: () => void
  ) {
    return (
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
  }

  test("both header buttons render by default and Viewed fires its handler", async () => {
    let toggled = 0;
    const el = await render(view({}, () => toggled++));
    const viewedBtn = el.querySelector<HTMLButtonElement>(VIEWED_BUTTON);
    expect(viewedBtn).not.toBeNull();
    expect(el.querySelector(STAGE_BUTTON)).not.toBeNull();
    await act(async () => {
      viewedBtn!.click();
    });
    expect(toggled).toBe(1);
  });

  test("an unsent file comment stays with the diff it was typed on", async () => {
    const open = async (fileOccurrence: number) => {
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      const el = await render(view({ fileOccurrence }, () => {}));
      await act(async () => {
        el.querySelector<HTMLButtonElement>(
          'button[title="Add file-scoped comment"]'
        )!.click();
      });
      return document.querySelector("textarea")!;
    };
    const box = await open(1);
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value"
      )!.set!.call(box, "about the second commit");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect((await open(0)).value).toBe("");
    expect((await open(1)).value).toBe("about the second commit");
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
      el.querySelector<HTMLButtonElement>("[data-markdown-view-menu]")!;
    const choose = async (view: string) => {
      await act(async () => {
        menuButton().click();
      });
      const option = await waitFor(() =>
        document.querySelector<HTMLElement>(
          `[data-markdown-view-option="${view}"]`
        )
      );
      await act(async () => {
        option.click();
      });
    };
    expect(menuButton().getAttribute("data-markdown-view")).toBe("source");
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
    expect(menuButton().getAttribute("data-markdown-view")).toBe("source");
  });

  test("non-Markdown files do not show the preview toggle", async () => {
    const el = await render(view({}, () => {}));
    expect(el.querySelector("[data-markdown-preview-toggle]")).toBeNull();
  });
});
