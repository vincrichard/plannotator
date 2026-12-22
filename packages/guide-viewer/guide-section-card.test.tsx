import { afterEach, describe, expect, test } from "bun:test";

import type { GuideSection } from "@plannotator/core/guide";
import { required } from "@plannotator/core/project";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { GuideSectionCard } from "./guide-section-card";
import { GuideViewportProvider } from "./guide-viewport-manager";
import { GuideHostProvider } from "./host";
import type { GuideDiffRendererProps, GuideHostValue } from "./host";
import type { DiffFile } from "./types";

let codeViewProps: (GuideDiffRendererProps & Record<string, unknown>)[] = [];
/** Stand-in diff renderer: records the props the guide chain hands it. */
const FakeDiffRenderer = (
  props: GuideDiffRendererProps & Record<string, unknown>
) => {
  codeViewProps.push(props);
  const { files } = props;
  return (
    <div data-testid="file-code-view" data-file={files[0]?.path}>
      {props.threadOpen !== undefined && (
        // happy-dom has no layout: the stand-in thread reports a fixed height.
        <section
          data-discussion-id="t1"
          ref={(el) => {
            if (el) {
              Object.defineProperty(el, "offsetHeight", {
                value: 300,
                configurable: true,
              });
            }
          }}
        >
          <button type="button" aria-expanded={props.threadOpen === true}>
            Discussion
          </button>
        </section>
      )}
    </div>
  );
};

const hasDom = typeof document !== "undefined";

const section: GuideSection = {
  title: "Payment localization module",
  overview: "Chapter overview.",
  diffs: [{ file: "src/payments/localize.ts", summary: "Localizes payments." }],
};

const makeFile = (path = "src/payments/localize.ts"): DiffFile => ({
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
  allFilesActiveSearchMatch?: { id: string; filePath: string } | null;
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
  codeViewProps = [];
  if (hasDom) {
    document.body.innerHTML = "";
  }
});

const renderCard = (
  state: GuideHostValue,
  props: Partial<React.ComponentProps<typeof GuideSectionCard>> = {}
) => {
  const file = makeFile();
  return (
    <GuideHostProvider value={state}>
      <GuideViewportProvider>
        <GuideSectionCard
          section={section}
          files={[file]}
          index={0}
          total={1}
          reviewed={false}
          onToggleReviewed={() => {}}
          focusedFile={file.path}
          revealTarget={null}
          onActivate={() => {}}
          onRequestReveal={() => {}}
          {...props}
        />
      </GuideViewportProvider>
    </GuideHostProvider>
  );
};

describe("GuideSectionCard", () => {
  test.skipIf(!hasDom)(
    "renders per-file summaries in the card and never delegates them to the renderer",
    () => {
      // Windowing at scale is covered by guide-view.test.tsx; this guards only what the card owns.
      const files = Array.from({ length: 3 }, (_, index) =>
        makeFile(`src/file-${index}.ts`)
      );
      const summarized: GuideSection = {
        title: "Summarized chapter",
        overview: "",
        diffs: files.map((file) => ({
          file: file.path,
          summary: `Summary for ${file.path}`,
        })),
      };
      host = document.createElement("div");
      document.body.append(host);
      act(() => {
        root = createRoot(required(host));
        root.render(
          renderCard(makeState({ files }), {
            section: summarized,
            files,
            focusedFile: required(files[0]).path,
          })
        );
      });

      expect(host.querySelectorAll("[data-guide-file-shell]")).toHaveLength(3);
      expect(codeViewProps.length).toBeGreaterThan(0);
      expect(
        codeViewProps.every((props) => props.fileSummaries === undefined)
      ).toBe(true);
      expect(host.textContent).toContain("Summary for src/file-0.ts");
    }
  );

  test.skipIf(!hasDom)(
    "a reveal expands a reviewed chapter and force-targets its file CodeView",
    () => {
      const file = makeFile();
      host = document.createElement("div");
      document.body.append(host);
      act(() => {
        root = createRoot(required(host));
        root.render(
          renderCard(makeState({ files: [file] }), { reviewed: true })
        );
      });
      expect(host.querySelector("[data-guide-file-shell]")).toBeNull();

      const revealTarget = { filePath: file.path, token: 1 };
      act(() => {
        required(root).render(
          renderCard(makeState({ files: [file] }), {
            reviewed: true,
            revealTarget,
          })
        );
      });

      expect(host.querySelector("[data-guide-file-shell]")).not.toBeNull();
      const targeted = codeViewProps.find(
        (props) =>
          props.fileScrollTarget !== null &&
          props.fileScrollTarget !== undefined
      );
      expect(targeted?.fileScrollTarget).toEqual(revealTarget);
    }
  );

  test.skipIf(!hasDom)(
    "the footer marks the chapter reviewed and keeps the folded row on screen",
    () => {
      const file = makeFile();
      host = document.createElement("div");
      document.body.append(host);
      let toggled = 0;
      const scrolled: unknown[] = [];
      const original = Object.getOwnPropertyDescriptor(
        HTMLElement.prototype,
        "scrollIntoView"
      );
      HTMLElement.prototype.scrollIntoView = function scrollIntoView(
        options?: unknown
      ) {
        scrolled.push(options);
      };
      try {
        const render = (reviewed: boolean) => {
          act(() => {
            root ??= createRoot(required(host));
            root.render(
              renderCard(makeState({ files: [file] }), {
                reviewed,
                onToggleReviewed: () => {
                  toggled += 1;
                },
              })
            );
          });
        };
        render(false);
        const footer = required(
          host.querySelector("[data-guide-section-footer]")
        );
        const reviewedButton = required(
          [...footer.querySelectorAll("button")].find(
            (b) => b.textContent === "Reviewed"
          )
        );
        act(() => {
          reviewedButton.click();
        });
        expect(toggled).toBe(1);
        render(true);
        expect(host.querySelector("[data-guide-file-shell]")).toBeNull();
        expect(scrolled).toEqual([{ block: "nearest" }]);
      } finally {
        if (original) {
          Object.defineProperty(
            HTMLElement.prototype,
            "scrollIntoView",
            original
          );
        } else {
          Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
        }
      }
    }
  );

  test.skipIf(!hasDom)(
    "an open discussion thread grows the diff window and closing it shrinks it back",
    async () => {
      const file = makeFile();
      host = document.createElement("div");
      document.body.append(host);
      const height = () =>
        required(
          required(host).querySelector<HTMLElement>(
            "[data-guide-code-view-mounted]"
          )
        ).style.height;
      const render = async (threadOpen: boolean) => {
        act(() => {
          root ??= createRoot(required(host));
          root.render(renderCard(makeState({ files: [file], threadOpen })));
        });
        await act(async () => {
          await Bun.sleep(0);
        });
      };
      await render(false);
      const closed = height();
      await render(true);
      expect(Number(height().replace("px", ""))).toBe(
        Number(closed.replace("px", "")) + 300
      );
      await render(false);
      expect(height()).toBe(closed);
    }
  );

  test.skipIf(!hasDom)(
    "keeps collapse state in the lightweight shell across CodeView renders",
    () => {
      const file = makeFile();
      host = document.createElement("div");
      document.body.append(host);
      act(() => {
        root = createRoot(required(host));
        root.render(renderCard(makeState({ files: [file] })));
      });

      const latest = codeViewProps.at(-1);
      act(() => {
        required(latest).onFileCollapsedChange(file.path, true);
      });
      const shell = host.querySelector<HTMLElement>(
        "[data-guide-code-view-mounted]"
      );
      expect(shell?.style.height).toBe("49px");

      const rerendered = codeViewProps.at(-1);
      expect(required(rerendered).mountCollapsed).toBe(true);
      expect(required(rerendered).defaultCollapsed).toBeUndefined();
    }
  );

  test.skipIf(!hasDom)(
    "keeps the one-file array stable across guide rerenders",
    () => {
      const files = [makeFile()];
      host = document.createElement("div");
      document.body.append(host);
      act(() => {
        root = createRoot(required(host));
        root.render(renderCard(makeState({ files }), { files }));
      });
      const firstFileList = required(codeViewProps.at(-1)).files;

      act(() => {
        required(root).render(
          renderCard(makeState({ files, viewedFiles: new Set() }), { files })
        );
      });

      expect(required(codeViewProps.at(-1)).files).toBe(firstFileList);
    }
  );

  test.skipIf(!hasDom)(
    "forwards host renderer props and enables outer scroll chaining",
    () => {
      const file = makeFile();
      host = document.createElement("div");
      document.body.append(host);
      act(() => {
        root = createRoot(required(host));
        // Sentinel: the chain must hand getDiffRendererProps() output to the renderer untouched.
        root.render(
          renderCard(makeState({ files: [file], hostSentinel: "sentinel-42" }))
        );
      });

      const latest = codeViewProps.at(-1);
      expect(required(latest).hostSentinel).toBe("sentinel-42");
      expect(required(latest).allowScrollChaining).toBe(true);
    }
  );
});
