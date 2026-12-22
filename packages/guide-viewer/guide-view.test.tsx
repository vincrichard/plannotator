import { afterEach, describe, expect, test } from "bun:test";

import type { CodeGuideData } from "@plannotator/core/guide";
import { required, hasValue } from "@plannotator/core/project";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { GuideView, resolveGuideSectionFiles } from "./guide-view";
import { GuideHostProvider } from "./host";
import type { GuideDiffRendererProps, GuideHostValue } from "./host";
import type { DiffFile } from "./types";

let latestCodeViewProps: (GuideDiffRendererProps & Record<string, unknown>)[] =
  [];
/** Stand-in diff renderer: records the props the guide chain hands it. */
const FakeDiffRenderer = (
  props: GuideDiffRendererProps & Record<string, unknown>
) => {
  latestCodeViewProps.push(props);
  const { files } = props;
  return <div data-testid="file-code-view" data-file={files[0]?.path} />;
};

const hasDom = typeof document !== "undefined";

class FakeIntersectionObserver {
  static latest: FakeIntersectionObserver | null = null;

  private readonly deliver: (
    entries: { target: Element; isIntersecting: boolean }[]
  ) => void;
  private readonly observed = new Set<Element>();

  constructor(
    deliver: (entries: { target: Element; isIntersecting: boolean }[]) => void
  ) {
    this.deliver = deliver;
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
    this.deliver(entries.filter(({ target }) => this.observed.has(target)));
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
    ...(onGuideRevealFile && { onRevealFile: onGuideRevealFile }),
    activeSearchMatch: allFilesActiveSearchMatch,
  };
};

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  if (root !== null) {
    act(() => root?.unmount());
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
  const { onFocusFile } = options;
  const Harness = () => {
    const [focusedFile, setFocusedFile] = React.useState<string | null>(null);
    const handleFocusFile = React.useCallback((path: string) => {
      setFocusedFile(path);
      onFocusFile?.(path);
    }, []);
    return (
      <GuideHostProvider value={options.state ?? makeState()}>
        <GuideView
          guide={guide}
          reviewed={guide.reviewed}
          onToggleReviewed={() => {}}
          focusedFile={focusedFile}
          onFocusFile={handleFocusFile}
          {...(options.onRegenerate && { onRegenerate: options.onRegenerate })}
        />
      </GuideHostProvider>
    );
  };

  // A second render inside one test replaces the previous tree instead of leaking it into document.body.
  if (root !== null) {
    act(() => root?.unmount());
  }
  host?.remove();
  host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(required(host));
    root.render(<Harness />);
    await Promise.resolve();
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
        required(host).querySelector("[data-guide-explanation]")?.textContent
      ).toContain("Read the lifecycle first.");
      expect(required(host).querySelector("[data-guide-code]")).toBeNull();
      expect(required(host).querySelector('[role="separator"]')).toBeNull();
      expect(required(host).textContent).not.toContain("No code references");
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
      const code = required(host).querySelector("[data-guide-code]");
      const explanation = required(host).querySelector(
        "[data-guide-explanation]"
      );
      const toggle = required(
        [...required(host).querySelectorAll("button")].find(
          (button) => button.textContent === "Hide file list"
        )
      );
      expect(code).not.toBeNull();
      act(() => {
        toggle.click();
      });
      expect(required(host).querySelector("[data-guide-files]")).toBeNull();
      expect(required(host).querySelector('[role="separator"]')).toBeNull();
      expect(required(host).querySelector("[data-guide-code]")).toBe(code);
      expect(required(host).querySelector("[data-guide-explanation]")).toBe(
        explanation
      );
      act(() => {
        toggle.click();
      });
      expect(required(host).querySelector("[data-guide-files]")).not.toBeNull();
      expect(required(host).querySelector('[role="separator"]')).not.toBeNull();
      expect(required(host).querySelector("[data-guide-code]")).toBe(code);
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
        required(host).querySelector("[data-guide-explanation]")?.textContent
      ).toContain("No code references available");
      expect(required(host).querySelector("[data-guide-code]")).toBeNull();
      expect(required(host).textContent).toContain("outdated");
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
      expect(required(host).textContent).not.toContain("Saved");
      expect(required(host).textContent).not.toContain(
        "Generated on a different version"
      );

      await renderView(makeGuide({ saved: true }));
      expect(required(host).textContent).toContain("Saved");
      expect(required(host).textContent).not.toContain(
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
      const regenerate = [...required(host).querySelectorAll("button")].find(
        (button) => button.textContent === "Regenerate"
      );
      expect(regenerate).not.toBeNull();
      act(() => {
        required(regenerate).click();
      });
      expect(regenerated).toBe(1);
    }
  );

  test.skipIf(!hasDom)(
    "moved without a regenerate handler renders no action",
    async () => {
      await renderView(makeGuide({ saved: true, moved: true }));
      expect(
        [...required(host).querySelectorAll("button")].find(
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
      const text = required(host).textContent ?? "";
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

      expect(
        required(host).querySelectorAll("[data-guide-file-shell]")
      ).toHaveLength(250);
      const mounted = required(host).querySelectorAll(
        '[data-testid="file-code-view"]'
      );
      expect(mounted.length).toBeGreaterThan(0);
      expect(mounted.length).toBeLessThanOrEqual(8);
      expect(
        latestCodeViewProps.every((props) => props.files.length === 1)
      ).toBe(true);
      expect(required(host).querySelectorAll("diffs-container")).toHaveLength(
        0
      );
    }
  );

  test.skipIf(!hasDom)(
    "force-mounts an offscreen file before passing its tokenized reveal target",
    async () => {
      const files = Array.from({ length: 20 }, (_, index) =>
        makeFile(`src/file-${index}.ts`)
      );
      const target = files.at(19);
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
          guideRevealFile: { path: required(target).path, token: 7 },
        }),
      });

      const targeted = latestCodeViewProps.find(
        (props) =>
          props.files[0]?.path === required(target).path &&
          props.fileScrollTarget !== null &&
          props.fileScrollTarget !== undefined
      );
      expect(targeted?.fileScrollTarget).toEqual({
        filePath: required(target).path,
        token: 7,
      });
      expect(
        required(host).querySelectorAll('[data-testid="file-code-view"]').length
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
        required(host).querySelectorAll('[data-testid="file-code-view"]')
      ).toHaveLength(0);

      act(() => {
        required(root).render(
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
        required(host).querySelectorAll('[data-testid="file-code-view"]')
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
          onGuideRevealFile: (path) => {
            reveals.push(path);
          },
        }),
      });

      const chip = required(host).querySelector<HTMLButtonElement>(
        'button[title^="a.ts"]'
      );
      expect(chip).not.toBeNull();
      act(() => {
        required(chip).click();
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
      const target = files.at(19);
      const match = {
        id: `${required(target).path}:addition:1:0:0`,
        filePath: required(target).path,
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
        .toReversed()
        .find((props) => props.files[0]?.path === required(target).path);
      expect(targetProps?.fileScrollTarget).toEqual({
        filePath: required(target).path,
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
          ...required(host).querySelectorAll<HTMLElement>(
            "[data-guide-file-shell]"
          ),
        ];
        for (const [index, shell] of shells.entries()) {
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
        }

        await act(async () => {
          window.dispatchEvent(new Event("scroll"));
          await Bun.sleep(25);
        });

        expect(
          required(host).querySelector(
            `[data-testid="file-code-view"][data-file="${required(files[19]).path}"]`
          )
        ).not.toBeNull();
        expect(
          required(host).querySelectorAll('[data-testid="file-code-view"]')
            .length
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
          ...required(host).querySelectorAll<HTMLElement>(
            "[data-guide-file-shell]"
          ),
        ];
        await act(async () => {
          required(observer).trigger(
            shells.map((target, index) => ({
              target,
              isIntersecting: index < 8,
            }))
          );
          await Bun.sleep(25);
        });

        const focusedBefore = required(host).querySelector<HTMLElement>(
          `[data-testid="file-code-view"][data-file="${required(files[0]).path}"]`
        );
        expect(focusedBefore).not.toBeNull();

        const fileOneProps = [...latestCodeViewProps]
          .toReversed()
          .find((props) => props.files[0]?.path === required(files[1]).path);
        act(() => {
          required(fileOneProps).onFileCollapsedChange(
            required(files[1]).path,
            true
          );
        });

        // Let the old 1.5s force-mount lease expire; only the focus pin may keep
        // file 0 alive when the observer moves the near window away.
        await act(async () => {
          await Bun.sleep(1550);
        });
        await act(async () => {
          required(observer).trigger(
            shells.map((target, index) => ({
              target,
              isIntersecting: index >= 8 && index < 16,
            }))
          );
          await Bun.sleep(25);
        });

        expect(
          required(host).querySelector(
            `[data-testid="file-code-view"][data-file="${required(files[0]).path}"]`
          )
        ).toBe(focusedBefore);
        expect(
          required(host).querySelector(
            `[data-testid="file-code-view"][data-file="${required(files[1]).path}"]`
          )
        ).toBeNull();
        expect(
          required(host).querySelectorAll('[data-testid="file-code-view"]')
            .length
        ).toBeLessThanOrEqual(8);

        await act(async () => {
          required(observer).trigger(
            shells.map((target, index) => ({
              target,
              isIntersecting: index === 1 || (index >= 8 && index < 15),
            }))
          );
          await Bun.sleep(25);
        });

        const remountedFileOneProps = [...latestCodeViewProps]
          .toReversed()
          .find((props) => props.files[0]?.path === required(files[1]).path);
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
        ...required(host).querySelectorAll<HTMLElement>(
          '[data-testid="file-code-view"]'
        ),
      ];
      expect(codeViews).toHaveLength(2);
      const latestByFile = new Map<
        string,
        GuideDiffRendererProps & Record<string, unknown>
      >();
      for (const props of latestCodeViewProps) {
        const path = props.files[0]?.path;
        if (hasValue(path)) {
          latestByFile.set(path, props);
        }
      }
      expect(latestByFile.get("a.ts")?.isActive).toBe(true);
      expect(latestByFile.get("b.ts")?.isActive).toBe(false);
    }
  );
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

describe("Focused guide blocks", () => {
  test("resolves repeated paths into individual source-coordinate blocks without global deduplication", () => {
    const guide = focusedGuide();
    required(guide.sections[0]).diffs.push({
      id: "repeat",
      file: "large.ts",
      summary: "Return to entry.",
      newRange: { start: 1, end: 5 },
    });
    const resolved = resolveGuideSectionFiles(guide, [addedFile()]);
    expect(
      required(resolved.sectionBlocks?.[0]).map((block) => block.id)
    ).toEqual(["part-0", "part-1", "part-2", "part-3", "repeat"]);
    expect(required(resolved.sectionFiles[0]).map((file) => file.path)).toEqual(
      Array.from({ length: 5 }, () => "large.ts")
    );
    expect(required(required(resolved.sectionFiles[0])[1]).patch).toContain(
      "@@ -0,0 +251,250 @@"
    );
    expect(required(required(resolved.sectionFiles[0])[1]).patch).not.toContain(
      "+line 1\n"
    );
  });

  test.skipIf(!hasDom)(
    "mounts independent blocks, focuses only one, and expands only the chosen excerpt on request",
    async () => {
      const guide = focusedGuide();
      await renderView(guide, { state: makeState({ files: [addedFile()] }) });
      expect(required(host).querySelectorAll("[data-guide-block]").length).toBe(
        4
      );
      expect(required(host).textContent).toContain("Complete coverage");
      expect(required(host).textContent).toContain("900/900");
      const first = required(
        required(host).querySelector('[data-guide-block="part-0"]')
      );
      const second = required(
        required(host).querySelector('[data-guide-block="part-1"]')
      );
      expect(first.textContent).toContain("Part 1");
      expect(second.textContent).toContain("Part 2");
      act(() => {
        second.dispatchEvent(new Event("focusin", { bubbles: true }));
      });
      const recent = latestCodeViewProps.slice(-4);
      expect(recent.filter((props) => props.isActive)).toHaveLength(1);
      expect(
        recent.every((props) => props.contextExpansionAvailable === false)
      ).toBe(true);
      const expand = required(
        [...second.querySelectorAll("button")].find(
          (button) => button.textContent === "Show full file diff"
        )
      );
      act(() => {
        expand.click();
      });
      expect(
        required(required(latestCodeViewProps.at(-1)).files[0]).patch
      ).toContain("+line 900");
      expect(
        required(latestCodeViewProps.at(-1)).contextExpansionAvailable
      ).toBeUndefined();
      expect(second.textContent).toContain("Show focused block");
      expect(first.textContent).toContain("Show full file diff");
      act(() => {
        expand.click();
      });
      expect(
        required(latestCodeViewProps.at(-1)).contextExpansionAvailable
      ).toBe(false);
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
      expect(required(required(active[0]).files[0]).patch).toContain(
        "@@ -0,0 +501,250 @@"
      );
      expect(required(required(active[0]).files[0]).patch).not.toContain(
        "+line 1\n"
      );
    }
  );

  test.skipIf(!hasDom)(
    "quotes captured repository context without adding coverage and lists missing code actionably",
    async () => {
      const guide = focusedGuide();
      required(guide.sections[0]).diffs = [
        required(required(guide.sections[0]).diffs[0]),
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
      expect(required(host).textContent).toContain("Guide incomplete");
      expect(required(host).textContent).toContain("250/900");
      expect(required(host).textContent).toContain("251");
      expect(required(host).textContent).toContain("900");
      expect(required(host).textContent).toContain("Unchanged context");
      const contextProps = required(
        latestCodeViewProps.find(
          (props) => props.files[0]?.path === "unchanged-entry.ts"
        )
      );
      expect(contextProps.sourceSide).toBe("new");
      expect(contextProps.contextExpansionAvailable).toBeUndefined();
      expect(required(contextProps.files[0]).patch).toContain(
        "@@ -42,2 +42,2 @@"
      );
      expect(required(contextProps.files[0]).patch).toContain(" startTask();");
    }
  );
});
