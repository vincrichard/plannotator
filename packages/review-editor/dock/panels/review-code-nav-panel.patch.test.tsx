/**
 * The References panel in a `--patch-file` review. DOM-gated (DOM_TESTS=1).
 *
 * What the panel says must match what was searched and what is shown: a search
 * of the patch alone says so, a file outside the patch is the working tree
 * rather than "the review snapshot", and a patched file opens from the patch
 * when the server has no file to read (`/api/file-content` answers 400).
 */
import { afterEach, describe, expect, mock, test } from "bun:test";

import type { CodeNavResponse } from "@plannotator/shared/code-nav";
import { parseDiffToFiles } from "@plannotator/shared/diff-files";
import type { IDockviewPanelProps } from "dockview-react";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import type { DiffFile } from "../../types";
import type { ReviewState } from "../review-state-context";

// Vite-only virtual module (`?worker&inline`) that bun cannot resolve.
mock.module("../../worker-pool", () => ({
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));

const { ReviewStateProvider } = await import("../review-state-context");
const { ReviewCodeNavPanel } = await import("./review-code-nav-panel");

const hasDom = typeof document !== "undefined";
const originalFetch = globalThis.fetch;
let root: Root | null = null;
let host: HTMLElement | null = null;

const LONG_LINE = `export const charge = (${"amount, ".repeat(40)}) => 0;`;
const changed: DiffFile = {
  path: "src/pay.ts",
  additions: 1,
  deletions: 1,
  status: "modified",
  patch: `diff --git a/src/pay.ts b/src/pay.ts\n--- a/src/pay.ts\n+++ b/src/pay.ts\n@@ -1,2 +1,2 @@\n const first = 1;\n-old\n+${LONG_LINE}\n`,
};
const hit = (filePath: string, line: number, snippet: string) =>
  ({
    kind: "definition",
    confidence: "likely",
    filePath,
    line,
    column: 0,
    snippet,
  }) as const;

async function render(
  overrides: Partial<ReviewState>,
  searchScope: CodeNavResponse["searchScope"]
) {
  const state = {
    files: [changed],
    sourceKind: "patch",
    snapshotId: "one",
    contextExpansionAvailable: false,
    allAnnotations: [],
    aiMessages: [],
    activeFileSearchMatches: [],
    aiHistoryForSelection: [],
    viewedFiles: new Set(),
    generatedFiles: new Set(),
    stagedFiles: new Set(),
    diffStyle: "unified",
    codeNavIsLoading: false,
    codeNavActiveSymbol: "charge",
    codeNavResult: {
      backend: "search",
      complete: true,
      definitions: [],
      references: [],
      stats: { elapsedMs: 1, capped: false },
      searchScope,
    },
    onSelectCodeNavTarget: () => {},
    onSelectAnnotation: () => {},
    onLineSelection: () => {},
    ...overrides,
  } as unknown as ReviewState;
  const api = {
    isActive: true,
    onDidActiveChange: () => ({ dispose() {} }),
    setTitle() {},
    updateParameters() {},
    close() {},
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <ReviewStateProvider value={state}>
        <ReviewCodeNavPanel
          {...({ api, params: {} } as unknown as IDockviewPanelProps)}
        />
      </ReviewStateProvider>
    );
  });
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
  return host;
}

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
  }
  root = null;
  host?.remove();
  host = null;
  globalThis.fetch = originalFetch;
});

const answerFileContent = (response: () => Response) => {
  globalThis.fetch = Object.assign(async () => response(), {
    preconnect: originalFetch.preconnect,
  });
};

describe.if(hasDom)("References in a patch review", () => {
  test("says when only the patch was searched, and stays quiet otherwise", async () => {
    answerFileContent(() => Response.json({}, { status: 400 }));
    const note = "Searched only the lines in this patch";
    expect(
      (await render({ codeNavTarget: null }, "patch")).textContent
    ).toContain(note);
    await act(async () => {
      root!.unmount();
    });
    expect(
      (await render({ codeNavTarget: null }, "head")).textContent
    ).not.toContain(note);
  });

  test("says how many files a search of the checkout left out, and stays quiet when there are none", async () => {
    answerFileContent(() => Response.json({}, { status: 400 }));
    const result: Omit<CodeNavResponse, "complete"> = {
      backend: "search",
      definitions: [],
      references: [],
      stats: { elapsedMs: 1, capped: false },
      searchScope: "head",
    };
    for (const [unsearchedFiles, note] of [
      [1, "Not searched: 1 file only moved"],
      [2, "Not searched: 2 files only moved"],
      [undefined, null],
    ] as const) {
      const panel = await render(
        {
          codeNavTarget: null,
          codeNavResult: {
            ...result,
            complete: !unsearchedFiles,
            ...(unsearchedFiles === undefined ? {} : { unsearchedFiles }),
          },
        },
        "head"
      );
      const list = panel.querySelector(
        '[aria-label="Symbol locations"]'
      )!.textContent;
      if (note) {
        expect(list).toContain(note);
      } else {
        expect(list).not.toContain("Not searched");
      }
      await act(async () => {
        root!.unmount();
      });
    }
  });

  test("a patched file opens from the patch with no error when there is no file to read", async () => {
    answerFileContent(() =>
      Response.json({ error: "unavailable" }, { status: 400 })
    );
    const target = {
      ...hit("src/pay.ts", 2, `${LONG_LINE.slice(0, 200)}…`),
      side: "new" as const,
    };
    const panel = await render({ codeNavTarget: target }, "patch");
    expect(
      panel.querySelector('[data-reference-file="src/pay.ts"]')
    ).not.toBeNull();
    expect(panel.querySelector("diffs-container")).not.toBeNull();
    expect(
      [...panel.querySelectorAll('[role="status"]')].map(
        (status) => status.textContent
      )
    ).toEqual([]);
  });

  test("a copied file's source opens as itself, and a file changed twice opens as its last commit left it", async () => {
    const section = (header: string, text: string): DiffFile => ({
      path: "src/pay.ts",
      additions: 1,
      deletions: 1,
      status: "modified",
      patch: `diff --git a/src/pay.ts b/src/pay.ts\n${header}--- a/src/pay.ts\n+++ b/src/pay.ts\n@@ -1 +1 @@\n-old\n+${text}\n`,
    });
    const copied: DiffFile = {
      path: "src/copied.ts",
      oldPath: "src/original.ts",
      additions: 0,
      deletions: 0,
      status: "renamed",
      patch:
        "diff --git a/src/original.ts b/src/copied.ts\nsimilarity index 100%\ncopy from src/original.ts\ncopy to src/copied.ts\n",
    };
    const files = [
      copied,
      section("", "charge(1);"),
      section("", "charge(2);"),
    ];
    answerFileContent(() =>
      Response.json({ oldContent: "charge();\n", newContent: "charge();\n" })
    );
    const original = await render(
      {
        files,
        codeNavTarget: {
          ...hit("src/original.ts", 1, "charge();"),
          side: "new",
        },
      },
      "head"
    );
    expect(
      original
        .querySelector("[data-reference-file]")
        ?.getAttribute("data-reference-file")
    ).toBe("src/original.ts");
    expect(original.textContent).toContain("Unchanged file");
    expect([...original.querySelectorAll('[role="status"]')]).toEqual([]);
    await act(async () => {
      root!.unmount();
    });

    // The search quotes the last version; the first commit's section would not have the line.
    answerFileContent(() => Response.json({}, { status: 400 }));
    const twice = await render(
      {
        files,
        codeNavTarget: { ...hit("src/pay.ts", 1, "charge(2);"), side: "new" },
      },
      "patch"
    );
    expect(
      [...twice.querySelectorAll('[role="status"]')].map(
        (status) => status.textContent
      )
    ).toEqual([]);
  });

  test("a line an earlier commit wrote opens where it is now, beside the last commit's change", async () => {
    const section = (hunk: string): DiffFile => ({
      path: "src/pay.ts",
      additions: 1,
      deletions: 1,
      status: "modified",
      patch: `diff --git a/src/pay.ts b/src/pay.ts\n--- a/src/pay.ts\n+++ b/src/pay.ts\n${hunk}`,
    });
    const files = [
      section("@@ -2 +2 @@\n-old\n+function charge() {}\n"),
      section("@@ -17 +17 @@\n-charge(22);\n+charge(23);\n"),
    ];
    answerFileContent(() => Response.json({}, { status: 400 }));
    const panel = await render(
      {
        files,
        codeNavTarget: {
          ...hit("src/pay.ts", 2, "function charge() {}"),
          side: "new",
        },
      },
      "patch"
    );
    expect(
      [...panel.querySelectorAll('[role="status"]')].map(
        (status) => status.textContent
      )
    ).toEqual([]);
    await act(async () => {
      root!.unmount();
    });
    // A line neither shows is still refused.
    const gone = await render(
      {
        files,
        codeNavTarget: {
          ...hit("src/pay.ts", 9, "function charge() {}"),
          side: "new",
        },
      },
      "patch"
    );
    expect(gone.querySelector('[role="status"]')?.textContent).toContain(
      "could not be located"
    );
  });

  test("a git format-patch file opens without the mail that follows it, from the patch and from a checkout", async () => {
    const mail = (subject: string, body: string) =>
      `From ${"a".repeat(40)} Mon Sep 17 00:00:00 2001\nFrom: T <t@example.invalid>\nSubject: [PATCH] ${subject}\n\n---\n 1 file changed\n\n${body}-- \n2.43.0\n\n`;
    const change = (path: string, text: string) =>
      `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old();\n+${text}\n`;
    const files = parseDiffToFiles(
      mail("one", change("src/pay.ts", "charge(1);")) +
        mail(
          "two\n\n@@ -1 +1 @@\n-old();\n+quoted();",
          change("src/z.ts", "charge(2);")
        )
    );
    // What Pierre reads as a second patch.
    expect(files[0]?.patch).toContain("Subject: [PATCH] two");
    for (const response of [
      () => Response.json({}, { status: 400 }),
      () =>
        Response.json({ oldContent: "old();\n", newContent: "charge(1);\n" }),
    ]) {
      answerFileContent(response);
      const panel = await render(
        {
          files,
          codeNavTarget: { ...hit("src/pay.ts", 1, "charge(1);"), side: "new" },
        },
        "head"
      );
      expect(
        panel.querySelector(
          '[data-reference-file="src/pay.ts"] diffs-container'
        )
      ).not.toBeNull();
      expect([...panel.querySelectorAll('[role="status"]')]).toEqual([]);
      await act(async () => {
        root!.unmount();
      });
    }
  });

  test("a file outside the patch is labelled as the working tree", async () => {
    answerFileContent(() =>
      Response.json({ oldContent: "charge();\n", newContent: "charge();\n" })
    );
    const target = {
      ...hit("src/other.ts", 1, "charge();"),
      side: "new" as const,
    };
    const patched = await render({ codeNavTarget: target }, "head");
    expect(patched.textContent).toContain("Unchanged file · Working tree");
    await act(async () => {
      root!.unmount();
    });
    expect(
      (await render({ codeNavTarget: target, sourceKind: "vcs" }, "head"))
        .textContent
    ).toContain("Unchanged file · review snapshot");
  });
});
