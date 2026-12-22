import { afterEach, describe, expect, test } from "bun:test";

import type { CodeGuideData } from "@plannotator/core/guide";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { GuideHostProvider } from "./host";
import type { GuideHostValue } from "./host";
import type { DiffFile } from "./types";

let latestCodeViewProps: Record<string, unknown>[] = [];
/** Stand-in diff renderer: records the props the guide chain hands it. */
const FakeDiffRenderer = (props: Record<string, unknown>) => {
  latestCodeViewProps.push(props);
  const files = props.files as DiffFile[];
  return <div data-testid="file-code-view" data-file={files[0]?.path} />;
};
import { GuideView, resolveGuideSectionFiles } from "./guide-view";

const hasDom = typeof document !== "undefined";

class FakeIntersectionObserver {
  static latest: FakeIntersectionObserver | null = null;

  private readonly callback: IntersectionObserverCallback;
  private readonly observed = new Set<Element>();

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    FakeIntersectionObserver.latest = this;
  }

  observe = (target: Element) => {
    this.observed.add(target);
  };

  unobserve = (target: Element) => {
    this.observed.delete(target);
  };

  disconnect = () => {
    this.observed.clear();
  };

  trigger(entries: { target: Element; isIntersecting: boolean }[]) {
    const observedEntries = entries
      .filter(({ target }) => this.observed.has(target))
      .map(
        ({ target, isIntersecting }) =>
          ({ target, isIntersecting }) as IntersectionObserverEntry
      );
    this.callback(observedEntries, this as unknown as IntersectionObserver);
  }
}

const makeGuide = (overrides: Partial<CodeGuideData> = {}): CodeGuideData => ({
  title: "Persisted guide",
  intent: "Test intent.",
  sections: [
    {
      title: "Core",
      overview: "The heart.",
      diffs: [{ file: "a.ts", summary: "Changes A." }],
    },
  ],
  reviewed: [false],
  ...overrides,
});

const makeFile = (path: string): DiffFile => ({
  path,
  patch: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new`,
  additions: 1,
  deletions: 1,
  status: "modified",
});

interface HostOverrides {
  files?: DiffFile[];
  guideRevealFile?: { path: string; token: number } | null;
  onGuideRevealFile?: (path: string) => void;
  allFilesActiveSearchMatch?: {
    id: string;
    filePath: string;
    lineNumber?: number;
    side?: "addition" | "deletion" | "context";
  } | null;
  [passthrough: string]: unknown;
}

/** Build a GuideHost value: known host fields map onto the contract, anything else is forwarded to the renderer. */
const makeState = (overrides: HostOverrides = {}): GuideHostValue => {
  const {
    files = [],
    guideRevealFile = null,
    onGuideRevealFile,
    allFilesActiveSearchMatch = null,
    ...passthrough
  } = overrides;
  return {
    files,
    DiffRenderer: FakeDiffRenderer,
    // Mirrors the in-app host, which also forwards the active match to the renderer.
    getDiffRendererProps: () => ({
      ...passthrough,
      activeSearchMatch: allFilesActiveSearchMatch,
    }),
    revealFile: guideRevealFile,
    onRevealFile: onGuideRevealFile,
    activeSearchMatch: allFilesActiveSearchMatch,
  };
};

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root !== null) {
    await act(async () => root?.unmount());
    root = null;
  }
  host?.remove();
  host = null;
  latestCodeViewProps = [];
  if (hasDom) {
    document.body.innerHTML = "";
  }
});

const renderView = async (
  guide: CodeGuideData,
  options: {
    onRegenerate?: () => void;
    state?: GuideHostValue;
    onFocusFile?: (path: string) => void;
  } = {}
) => {
  const Harness = () => {
    const [focusedFile, setFocusedFile] = React.useState<string | null>(null);
    const handleFocusFile = React.useCallback(
      (path: string) => {
        setFocusedFile(path);
        options.onFocusFile?.(path);
      },
      [options.onFocusFile]
    );
    return (
      <GuideHostProvider value={options.state ?? makeState()}>
        <GuideView
          guide={guide}
          reviewed={guide.reviewed}
          onToggleReviewed={() => {}}
          focusedFile={focusedFile}
          onFocusFile={handleFocusFile}
          onRegenerate={options.onRegenerate}
        />
      </GuideHostProvider>
    );
  };

  // A second render inside one test replaces the previous tree instead of leaking it into document.body.
  if (root !== null) {
    await act(async () => root?.unmount());
  }
  host?.remove();
  host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<Harness />);
  });
};

describe("resolveGuideSectionFiles", () => {
  test("preserves chapter order, separates unplaced files, and ignores stale or duplicate refs", () => {
    const guide = makeGuide({
      sections: [
        {
          title: "First",
          overview: "",
          diffs: [{ file: "b.ts" }, { file: "missing.ts" }],
        },
        {
          title: "Second",
          overview: "",
          diffs: [{ file: "a.ts" }, { file: "b.ts" }],
        },
      ],
      unplacedFiles: ["c.ts", "a.ts"],
      reviewed: [false, false],
    });

    const resolved = resolveGuideSectionFiles(guide, [
      makeFile("a.ts"),
      makeFile("b.ts"),
      makeFile("c.ts"),
    ]);

    expect(
      resolved.sectionFiles.map((files) => files.map((file) => file.path))
    ).toEqual([["b.ts"], ["a.ts"]]);
    expect(resolved.unplacedFiles.map((file) => file.path)).toEqual(["c.ts"]);
  });
});

describe("Guide section layout", () => {
  test.skipIf(!hasDom)(
    "prose-only sections omit the code pane and its resize control",
    async () => {
      await renderView(
        makeGuide({
          sections: [
            {
              title: "Overview",
              overview: "Read the lifecycle first.",
              diffs: [],
            },
          ],
        })
      );
      expect(
        host!.querySelector("[data-guide-explanation]")?.textContent
      ).toContain("Read the lifecycle first.");
      expect(host!.querySelector("[data-guide-code]")).toBeNull();
      expect(host!.querySelector('[role="separator"]')).toBeNull();
      expect(host!.textContent).not.toContain("No code references");
    }
  );

  test.skipIf(!hasDom)(
    "hiding the file list keeps the explanation and code mounted",
    async () => {
      await renderView(
        makeGuide({
          sections: [
            {
              title: "Overview",
              overview: "Read the lifecycle first.",
              diffs: [{ file: "a.ts" }],
            },
          ],
        }),
        {
          state: makeState({ files: [makeFile("a.ts")] }),
        }
      );
      const code = host!.querySelector("[data-guide-code]");
      const explanation = host!.querySelector("[data-guide-explanation]");
      const toggle = [...host!.querySelectorAll("button")].find(
        (button) => button.textContent === "Hide file list"
      )!;
      expect(code).not.toBeNull();
      await act(async () => {
        toggle.click();
      });
      expect(host!.querySelector("[data-guide-files]")).toBeNull();
      expect(host!.querySelector('[role="separator"]')).toBeNull();
      expect(host!.querySelector("[data-guide-code]")).toBe(code);
      expect(host!.querySelector("[data-guide-explanation]")).toBe(explanation);
      await act(async () => {
        toggle.click();
      });
      expect(host!.querySelector("[data-guide-files]")).not.toBeNull();
      expect(host!.querySelector('[role="separator"]')).not.toBeNull();
      expect(host!.querySelector("[data-guide-code]")).toBe(code);
    }
  );

  test.skipIf(!hasDom)(
    "missing references keep their warning in the explanation instead of reserving a code pane",
    async () => {
      await renderView(
        makeGuide({
          sections: [
            {
              title: "Outdated",
              overview: "An explanation.",
              diffs: [{ file: "missing.ts" }],
            },
          ],
        })
      );
      expect(
        host!.querySelector("[data-guide-explanation]")?.textContent
      ).toContain("No code references available");
      expect(host!.querySelector("[data-guide-code]")).toBeNull();
      expect(host!.textContent).toContain("outdated");
    }
  );
});

describe("GuideView persistence affordances (#1112)", () => {
  test.skipIf(!hasDom)(
    "question context identifies the current guide chapter and block without other chapters",
    async () => {
      const contexts = new Map<string, string>();
      const state = makeState({ files: [makeFile("a.ts"), makeFile("b.ts")] });
      state.getDiffRendererProps = ({ file, guideContext }) => {
        contexts.set(file.path, guideContext ?? "");
        return {};
      };
      await renderView(
        makeGuide({
          sections: [
            {
              title: "Shutdown",
              overview: "Close the worker.",
              diffs: [{ file: "a.ts", summary: "Release its socket." }],
            },
            {
              title: "Unrelated chapter",
              overview: "Must stay out of the first question.",
              diffs: [{ file: "b.ts" }],
            },
          ],
        }),
        { state }
      );
      expect(contexts.get("a.ts")).toContain("Persisted guide");
      expect(contexts.get("a.ts")).toContain("Test intent.");
      expect(contexts.get("a.ts")).toContain("Shutdown");
      expect(contexts.get("a.ts")).toContain("Close the worker.");
      expect(contexts.get("a.ts")).toContain("Release its socket.");
      expect(contexts.get("a.ts")).not.toContain("Unrelated chapter");
    }
  );

  test.skipIf(!hasDom)(
    "renders the Saved chip only when persisted, and no outdated hint either way",
    async () => {
      await renderView(makeGuide());
      expect(host!.textContent).not.toContain("Saved");
      expect(host!.textContent).not.toContain(
        "Generated on a different version"
      );

      await renderView(makeGuide({ saved: true }));
      expect(host!.textContent).toContain("Saved");
      expect(host!.textContent).not.toContain(
        "Generated on a different version"
      );
    }
  );

  test.skipIf(!hasDom)(
    "renders the outdated hint with a wired Regenerate action when moved",
    async () => {
      let regenerated = 0;
      await renderView(makeGuide({ saved: true, moved: true }), {
        onRegenerate: () => {
          regenerated += 1;
        },
      });
      const regenerate = [...host!.querySelectorAll("button")].find(
        (button) => button.textContent === "Regenerate"
      );
      expect(regenerate).not.toBeNull();
      await act(async () => {
        regenerate!.click();
      });
      expect(regenerated).toBe(1);
    }
  );

  test.skipIf(!hasDom)(
    "moved without a regenerate handler renders no action",
    async () => {
      await renderView(makeGuide({ saved: true, moved: true }));
      expect(
        [...host!.querySelectorAll("button")].find(
          (button) => button.textContent === "Regenerate"
        )
      ).toBeUndefined();
    }
  );
});

describe("GuideView section count", () => {
  test.skipIf(!hasDom)(
    'numbers the cards against the sections the header counts; "Everything else" is unnumbered',
    async () => {
      const guide = makeGuide({
        sections: [
          { title: "First", overview: "", diffs: [{ file: "a.ts" }] },
          { title: "Second", overview: "", diffs: [{ file: "b.ts" }] },
        ],
        unplacedFiles: ["c.ts"],
        reviewed: [false, false],
      });
      await renderView(guide, {
        state: makeState({
          files: [makeFile("a.ts"), makeFile("b.ts"), makeFile("c.ts")],
        }),
      });
      const text = host!.textContent ?? "";
      expect(text).toContain("2 sections");
      expect(text).toContain("01 / 02");
      expect(text).toContain("02 / 02");
      expect(text).not.toContain("/ 03");
    }
  );
});

describe("GuideView per-file windowing", () => {
  test.skipIf(!hasDom)(
    "keeps 250 file shells while mounting only a bounded one-file CodeView window",
    async () => {
      const files = Array.from({ length: 250 }, (_, index) =>
        makeFile(`src/file-${index}.ts`)
      );
      const groups = [74, 38, 19, 30, 42, 47];
      let offset = 0;
      const sections = groups.map((count, sectionIndex) => {
        const sectionFiles = files.slice(offset, offset + count);
        offset += count;
        return {
          title: `Chapter ${sectionIndex + 1}`,
          overview: "Virtualized chapter.",
          diffs: sectionFiles.map((file) => ({
            file: file.path,
            summary: `Summary for ${file.path}`,
          })),
        };
      });
      const guide = makeGuide({ sections, reviewed: groups.map(() => false) });

      await renderView(guide, { state: makeState({ files }) });

      expect(host!.querySelectorAll("[data-guide-file-shell]")).toHaveLength(
        250
      );
      const mounted = host!.querySelectorAll('[data-testid="file-code-view"]');
      expect(mounted.length).toBeGreaterThan(0);
      expect(mounted.length).toBeLessThanOrEqual(8);
      expect(
        latestCodeViewProps.every(
          (props) => (props.files as DiffFile[]).length === 1
        )
      ).toBe(true);
      expect(host!.querySelectorAll("diffs-container")).toHaveLength(0);
    }
  );

  test.skipIf(!hasDom)(
    "force-mounts an offscreen file before passing its tokenized reveal target",
    async () => {
      const files = Array.from({ length: 20 }, (_, index) =>
        makeFile(`src/file-${index}.ts`)
      );
      const target = files[19];
      const guide = makeGuide({
        sections: [
          {
            title: "Large chapter",
            overview: "",
            diffs: files.map((file) => ({ file: file.path })),
          },
        ],
        reviewed: [false],
      });

      await renderView(guide, {
        state: makeState({
          files,
          guideRevealFile: { path: target.path, token: 7 },
        }),
      });

      const targeted = latestCodeViewProps.find(
        (props) =>
          (props.files as DiffFile[])[0]?.path === target.path &&
          props.fileScrollTarget != null
      );
      expect(targeted?.fileScrollTarget).toEqual({
        filePath: target.path,
        token: 7,
      });
      expect(
        host!.querySelectorAll('[data-testid="file-code-view"]').length
      ).toBeLessThanOrEqual(8);
    }
  );

  test.skipIf(!hasDom)(
    "a reviewed chapter stays collapsed until navigation reveals it",
    async () => {
      const files = [makeFile("a.ts")];
      const guide = makeGuide({ reviewed: [true] });
      const baseState = makeState({ files });
      await renderView(guide, { state: baseState });
      expect(
        host!.querySelectorAll('[data-testid="file-code-view"]')
      ).toHaveLength(0);

      await act(async () => {
        root!.render(
          <GuideHostProvider
            value={makeState({
              files,
              guideRevealFile: { path: "a.ts", token: 1 },
            })}
          >
            <GuideView
              guide={guide}
              reviewed={guide.reviewed}
              onToggleReviewed={() => {}}
              focusedFile={null}
              onFocusFile={() => {}}
            />
          </GuideHostProvider>
        );
      });
      expect(
        host!.querySelectorAll('[data-testid="file-code-view"]')
      ).toHaveLength(1);
    }
  );

  test.skipIf(!hasDom)(
    "routes a file chip through the shared reveal channel",
    async () => {
      const reveals: string[] = [];
      const files = [makeFile("a.ts")];
      await renderView(makeGuide(), {
        state: makeState({
          files,
          onGuideRevealFile: (path) => reveals.push(path),
        }),
      });

      const chip = host!.querySelector<HTMLButtonElement>(
        'button[title^="a.ts"]'
      );
      expect(chip).not.toBeNull();
      await act(async () => {
        chip!.click();
      });
      expect(reveals).toEqual(["a.ts"]);
    }
  );

  test.skipIf(!hasDom)(
    "reveals, mounts, and activates an offscreen search result",
    async () => {
      const files = Array.from({ length: 20 }, (_, index) =>
        makeFile(`src/file-${index}.ts`)
      );
      const target = files[19];
      const match = {
        id: `${target.path}:addition:1:0:0`,
        filePath: target.path,
        side: "addition" as const,
        lineNumber: 1,
        text: "new",
        matchStart: 0,
        matchEnd: 3,
        snippet: "new",
      };
      const guide = makeGuide({
        sections: [
          {
            title: "Large chapter",
            overview: "",
            diffs: files.map((file) => ({ file: file.path })),
          },
        ],
        reviewed: [false],
      });

      await renderView(guide, {
        state: makeState({
          files,
          activeSearchMatchId: match.id,
          allFilesActiveSearchMatch: match,
          searchMatches: [match],
        }),
      });

      const targetProps = [...latestCodeViewProps]
        .reverse()
        .find((props) => (props.files as DiffFile[])[0]?.path === target.path);
      expect(targetProps?.fileScrollTarget).toEqual({
        filePath: target.path,
        token: 1,
      });
      expect(targetProps?.activeSearchMatch).toEqual(match);
      expect(targetProps?.isActive).toBe(true);
    }
  );

  test.skipIf(!hasDom)(
    "updates the bounded fallback window while scrolling without IntersectionObserver",
    async () => {
      const originalObserver = globalThis.IntersectionObserver;
      Object.defineProperty(globalThis, "IntersectionObserver", {
        configurable: true,
        value: undefined,
      });

      try {
        const files = Array.from({ length: 20 }, (_, index) =>
          makeFile(`src/file-${index}.ts`)
        );
        const guide = makeGuide({
          sections: [
            {
              title: "Large chapter",
              overview: "",
              diffs: files.map((file) => ({ file: file.path })),
            },
          ],
          reviewed: [false],
        });
        await renderView(guide, { state: makeState({ files }) });

        const shells = [
          ...host!.querySelectorAll<HTMLElement>("[data-guide-file-shell]"),
        ];
        shells.forEach((shell, index) => {
          const top = index === 19 ? 100 : 5000 + index * 100;
          shell.getBoundingClientRect = () => ({
            x: 0,
            y: top,
            top,
            right: 800,
            bottom: top + 80,
            left: 0,
            width: 800,
            height: 80,
            toJSON: () => ({}),
          });
        });

        await act(async () => {
          window.dispatchEvent(new Event("scroll"));
          await new Promise((resolve) => {
            setTimeout(resolve, 25);
          });
        });

        expect(
          host!.querySelector(
            `[data-testid="file-code-view"][data-file="${files[19].path}"]`
          )
        ).not.toBeNull();
        expect(
          host!.querySelectorAll('[data-testid="file-code-view"]').length
        ).toBeLessThanOrEqual(8);
      } finally {
        Object.defineProperty(globalThis, "IntersectionObserver", {
          configurable: true,
          value: originalObserver,
        });
      }
    }
  );

  test.skipIf(!hasDom)(
    "pins the focused card and restores collapsed state after a real eviction",
    async () => {
      const originalObserver = globalThis.IntersectionObserver;
      Object.defineProperty(globalThis, "IntersectionObserver", {
        configurable: true,
        value: FakeIntersectionObserver,
      });

      try {
        const files = Array.from({ length: 20 }, (_, index) =>
          makeFile(`src/file-${index}.ts`)
        );
        const guide = makeGuide({
          sections: [
            {
              title: "Large chapter",
              overview: "",
              diffs: files.map((file) => ({ file: file.path })),
            },
          ],
          reviewed: [false],
        });
        await renderView(guide, { state: makeState({ files }) });

        const observer = FakeIntersectionObserver.latest;
        expect(observer).not.toBeNull();
        const shells = [
          ...host!.querySelectorAll<HTMLElement>("[data-guide-file-shell]"),
        ];
        await act(async () => {
          observer!.trigger(
            shells.map((target, index) => ({
              target,
              isIntersecting: index < 8,
            }))
          );
          await new Promise((resolve) => {
            setTimeout(resolve, 25);
          });
        });

        const focusedBefore = host!.querySelector<HTMLElement>(
          `[data-testid="file-code-view"][data-file="${files[0].path}"]`
        );
        expect(focusedBefore).not.toBeNull();

        const fileOneProps = [...latestCodeViewProps]
          .reverse()
          .find(
            (props) => (props.files as DiffFile[])[0]?.path === files[1].path
          );
        await act(async () => {
          (
            fileOneProps!.onFileCollapsedChange as (
              path: string,
              collapsed: boolean
            ) => void
          )(files[1].path, true);
        });

        // Let the old 1.5s force-mount lease expire; only the focus pin may keep
        // file 0 alive when the observer moves the near window away.
        await act(async () => {
          await new Promise((resolve) => {
            setTimeout(resolve, 1550);
          });
        });
        await act(async () => {
          observer!.trigger(
            shells.map((target, index) => ({
              target,
              isIntersecting: index >= 8 && index < 16,
            }))
          );
          await new Promise((resolve) => {
            setTimeout(resolve, 25);
          });
        });

        expect(
          host!.querySelector(
            `[data-testid="file-code-view"][data-file="${files[0].path}"]`
          )
        ).toBe(focusedBefore);
        expect(
          host!.querySelector(
            `[data-testid="file-code-view"][data-file="${files[1].path}"]`
          )
        ).toBeNull();
        expect(
          host!.querySelectorAll('[data-testid="file-code-view"]').length
        ).toBeLessThanOrEqual(8);

        await act(async () => {
          observer!.trigger(
            shells.map((target, index) => ({
              target,
              isIntersecting: index === 1 || (index >= 8 && index < 15),
            }))
          );
          await new Promise((resolve) => {
            setTimeout(resolve, 25);
          });
        });

        const remountedFileOneProps = [...latestCodeViewProps]
          .reverse()
          .find(
            (props) => (props.files as DiffFile[])[0]?.path === files[1].path
          );
        expect(remountedFileOneProps?.mountCollapsed).toBe(true);
      } finally {
        FakeIntersectionObserver.latest = null;
        Object.defineProperty(globalThis, "IntersectionObserver", {
          configurable: true,
          value: originalObserver,
        });
      }
    }
  );

  test.skipIf(!hasDom)(
    "only the focused file enables CodeView keyboard handling",
    async () => {
      const files = [makeFile("a.ts"), makeFile("b.ts")];
      const guide = makeGuide({
        sections: [
          { title: "A", overview: "", diffs: [{ file: "a.ts" }] },
          { title: "B", overview: "", diffs: [{ file: "b.ts" }] },
        ],
        reviewed: [false, false],
      });
      await renderView(guide, { state: makeState({ files }) });

      const codeViews = [
        ...host!.querySelectorAll<HTMLElement>(
          '[data-testid="file-code-view"]'
        ),
      ];
      expect(codeViews).toHaveLength(2);
      const latestByFile = new Map<string, Record<string, unknown>>();
      for (const props of latestCodeViewProps) {
        const path = (props.files as DiffFile[])[0]?.path;
        if (path) {
          latestByFile.set(path, props);
        }
      }
      expect(latestByFile.get("a.ts")?.isActive).toBe(true);
      expect(latestByFile.get("b.ts")?.isActive).toBe(false);
    }
  );
});

describe("Focused guide blocks", () => {
  const addedFile = (): DiffFile => ({
    path: "large.ts",
    status: "added",
    additions: 900,
    deletions: 0,
    patch: `diff --git a/large.ts b/large.ts\nnew file mode 100644\n--- /dev/null\n+++ b/large.ts\n@@ -0,0 +1,900 @@\n${Array.from(
      { length: 900 },
      (_, i) => `+line ${i + 1}`
    ).join("\n")}\n`,
  });
  const focusedGuide = (): CodeGuideData =>
    makeGuide({
      focused: true,
      sections: [
        {
          title: "Lifecycle",
          overview: "Start, execute, finish.",
          diffs: Array.from({ length: 4 }, (_, i) => ({
            id: `part-${i}`,
            file: "large.ts",
            summary: `Part ${i + 1}`,
            newRange: { start: i * 250 + 1, end: Math.min((i + 1) * 250, 900) },
          })),
        },
      ],
      reviewed: [false],
    });

  test("resolves repeated paths into individual source-coordinate blocks without global deduplication", () => {
    const guide = focusedGuide();
    guide.sections[0].diffs.push({
      id: "repeat",
      file: "large.ts",
      summary: "Return to entry.",
      newRange: { start: 1, end: 5 },
    });
    const resolved = resolveGuideSectionFiles(guide, [addedFile()]);
    expect(resolved.sectionBlocks?.[0].map((block) => block.id)).toEqual([
      "part-0",
      "part-1",
      "part-2",
      "part-3",
      "repeat",
    ]);
    expect(resolved.sectionFiles[0].map((file) => file.path)).toEqual(
      Array(5).fill("large.ts")
    );
    expect(resolved.sectionFiles[0][1].patch).toContain("@@ -0,0 +251,250 @@");
    expect(resolved.sectionFiles[0][1].patch).not.toContain("+line 1\n");
  });

  test.skipIf(!hasDom)(
    "mounts independent blocks, focuses only one, and expands only the chosen excerpt on request",
    async () => {
      const guide = focusedGuide();
      await renderView(guide, { state: makeState({ files: [addedFile()] }) });
      expect(host!.querySelectorAll("[data-guide-block]").length).toBe(4);
      expect(host!.textContent).toContain("Complete coverage");
      expect(host!.textContent).toContain("900/900");
      const first = host!.querySelector('[data-guide-block="part-0"]')!;
      const second = host!.querySelector('[data-guide-block="part-1"]')!;
      expect(first.textContent).toContain("Part 1");
      expect(second.textContent).toContain("Part 2");
      await act(async () =>
        second.dispatchEvent(new Event("focusin", { bubbles: true }))
      );
      const recent = latestCodeViewProps.slice(-4);
      expect(recent.filter((props) => props.isActive)).toHaveLength(1);
      expect(
        recent.every((props) => props.contextExpansionAvailable === false)
      ).toBe(true);
      const expand = [...second.querySelectorAll("button")].find(
        (button) => button.textContent === "Show full file diff"
      )!;
      await act(async () => {
        expand.click();
      });
      expect(
        (latestCodeViewProps.at(-1)!.files as DiffFile[])[0].patch
      ).toContain("+line 900");
      expect(
        latestCodeViewProps.at(-1)!.contextExpansionAvailable
      ).toBeUndefined();
      expect(second.textContent).toContain("Show focused block");
      expect(first.textContent).toContain("Show full file diff");
      await act(async () => {
        expand.click();
      });
      expect(latestCodeViewProps.at(-1)!.contextExpansionAvailable).toBe(false);
    }
  );

  test.skipIf(!hasDom)(
    "reveals the block containing a searched line rather than the first occurrence of its file",
    async () => {
      const guide = focusedGuide();
      await renderView(guide, {
        state: makeState({
          files: [addedFile()],
          allFilesActiveSearchMatch: {
            id: "line-700",
            filePath: "large.ts",
            lineNumber: 700,
            side: "addition",
          },
        }),
      });
      const active = latestCodeViewProps
        .slice(-4)
        .filter((props) => props.isActive);
      expect(active).toHaveLength(1);
      expect((active[0].files as DiffFile[])[0].patch).toContain(
        "@@ -0,0 +501,250 @@"
      );
      expect((active[0].files as DiffFile[])[0].patch).not.toContain(
        "+line 1\n"
      );
    }
  );

  test.skipIf(!hasDom)(
    "quotes captured repository context without adding coverage and lists missing code actionably",
    async () => {
      const guide = focusedGuide();
      guide.sections[0].diffs = [
        guide.sections[0].diffs[0],
        {
          id: "entry",
          file: "unchanged-entry.ts",
          kind: "context",
          summary: "The existing entry point.",
          newRange: { start: 42, end: 43 },
          source: "startTask();\nawait cleanup();",
        },
      ];
      await renderView(guide, { state: makeState({ files: [addedFile()] }) });
      expect(host!.textContent).toContain("Guide incomplete");
      expect(host!.textContent).toContain("250/900");
      expect(host!.textContent).toContain("251");
      expect(host!.textContent).toContain("900");
      expect(host!.textContent).toContain("Unchanged context");
      const contextProps = latestCodeViewProps.find(
        (props) => (props.files as DiffFile[])[0]?.path === "unchanged-entry.ts"
      )!;
      expect(contextProps.sourceSide).toBe("new");
      expect(contextProps.contextExpansionAvailable).toBeUndefined();
      expect((contextProps.files as DiffFile[])[0].patch).toContain(
        "@@ -42,2 +42,2 @@"
      );
      expect((contextProps.files as DiffFile[])[0].patch).toContain(
        " startTask();"
      );
    }
  );
});
