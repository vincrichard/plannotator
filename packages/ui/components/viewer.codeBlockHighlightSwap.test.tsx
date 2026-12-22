/**
 * A code-block annotation mark must survive every syntax-highlight swap.
 *
 * Fenced code is annotated by hand — one `<mark data-bind-id>` inside the
 * `<code>` element — while `applyHighlight` owns that same element's children.
 * Every swap (palette change, dark/light toggle, or the first async grammar
 * attach after load) replaces those children, so without the swap listener in
 * `Viewer` the mark is silently wiped and never comes back.
 *
 * The swap tests assert the SAME pair of facts after the swap: the mark is
 * still there, AND the tokens carry the new theme's colours. Getting one
 * without the other is the bug in either direction.
 *
 * `@pierre/diffs` is stood in for through `__setCodeHighlightModuleForTests`,
 * which keeps Shiki's full bundle out of the test and — more importantly —
 * lets the second test decide EXACTLY when the async swap lands relative to the
 * restore it races. That ordering is a released promise, never a sleep.
 */
import { afterEach, describe, expect, test } from "bun:test";

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { must } from "../test-setup/assert";
import { AnnotationType } from "../types";
import type { Annotation, Block } from "../types";
import {
  __resetCodeHighlightCacheForTests,
  __setCodeHighlightModuleForTests,
} from "../utils/code-highlight";
import { syncHistoryHighlight } from "../utils/undo-history";
import { elementData, hasText } from "../utils/values";
import { useTheme } from "./theme-provider";

const hasDom = typeof document !== "undefined";

// Viewer pulls in @plannotator/web-highlighter, whose UMD bundle reads `window`
// at module-eval time. Import lazily so this file loads under the DOM-less
// default `bun test` run.
const viewerMod = hasDom ? await import("./viewer") : null;
type ViewerHandle = import("./viewer").ViewerHandle;
const themeMod = hasDom ? await import("./theme-provider") : null;
type SetColorTheme = ReturnType<
  NonNullable<typeof themeMod>["useTheme"]
>["setColorTheme"];

const CODE = "const archived = true;";
const codeBlocks: Block[] = [
  {
    id: "code-1",
    type: "code",
    content: CODE,
    language: "typescript",
    order: 0,
    startLine: 1,
  },
];

/** One distinctive colour per Shiki theme, so "did the tokens re-theme?" is a
 *  string match rather than a guess. */
const TOKEN_COLOR = {
  "github-dark": "#79c0ff",
  "github-light": "#0550ae",
  "kanagawa-wave": "#7e9cd8",
};
const TOKEN_COLOR_MAP = new Map<string, string>(Object.entries(TOKEN_COLOR));

/**
 * Stand-in for `@pierre/diffs`. `attach` decides when a (lang, theme) pair
 * becomes available: `'immediate'` resolves on the microtask queue, `'gated'`
 * hands back a release function so a test can hold the async swap open.
 */
const fakePierre = (
  attach: "immediate" | "gated"
): {
  mod: NonNullable<Parameters<typeof __setCodeHighlightModuleForTests>[0]>;
  release: () => void;
} => {
  const pending: (() => void)[] = [];
  const mod = {
    getSharedHighlighter: async () => {
      if (attach === "gated") {
        const request = Promise.withResolvers<undefined>();
        pending.push(() => {
          request.resolve(undefined);
        });
        await request.promise;
      }
    },
    getHighlighterIfLoaded: () => ({
      codeToTokens: (code: string, { theme }: { theme: string }) => ({
        // One token per line reproduces the source byte-for-byte, which is what
        // `highlightToHtml` insists on before it will emit markup at all.
        tokens: code.split("\n").map((line) => [
          {
            content: line,
            color: TOKEN_COLOR_MAP.get(theme) ?? "#ffffff",
          },
        ]),
      }),
    }),
  };
  return {
    mod,
    release: () => {
      const waiting = pending.splice(0);
      for (const resolve of waiting) {
        resolve();
      }
    },
  };
};

/** A whole-fence annotation, the shape `applyCodeBlockAnnotation` produces. */
const codeBlockAnnotation = (id: string, type: AnnotationType): Annotation => ({
  id,
  blockId: "code-1",
  startOffset: 0,
  endOffset: CODE.length,
  type,
  originalText: CODE,
  createdA: Date.now(),
});

let root: Root | null = null;
let host: HTMLElement | null = null;
let keySeq = 0;

interface Controls {
  setColorTheme: SetColorTheme;
  viewer: ViewerHandle | null;
  removeAnnotation: (id: string) => void;
  repaintAnnotation: (id: string) => void;
}
const controls: Controls = {
  setColorTheme: () => {},
  viewer: null,
  removeAnnotation: () => {},
  repaintAnnotation: () => {},
};

const Harness: React.FC<{ initial: Annotation[] }> = ({ initial }) => {
  const { Viewer } = must(viewerMod, "viewerMod");
  const [annotations, setAnnotations] = React.useState<Annotation[]>(initial);
  const theme = useTheme();
  const viewerRef = React.useRef<ViewerHandle>(null);
  React.useEffect(() => {
    controls.setColorTheme = theme.setColorTheme;
    controls.viewer = viewerRef.current;
    // Mirrors App's removeAnnotation: strip the highlight, then drop it from
    // state. The two happen in that order, one tick apart.
    controls.removeAnnotation = (id: string) => {
      viewerRef.current?.removeHighlight(id);
      setAnnotations((prev) => prev.filter((a) => a.id !== id));
    };
    controls.repaintAnnotation = (id: string) => {
      const annotation = annotations.find((candidate) => candidate.id === id);
      if (!annotation) {
        return;
      }
      syncHistoryHighlight(viewerRef.current, annotation, true);
    };
  });
  return (
    <Viewer
      ref={viewerRef}
      blocks={codeBlocks}
      markdown={`\`\`\`typescript\n${CODE}\n\`\`\``}
      annotations={annotations}
      onAddAnnotation={(annotation) => {
        setAnnotations((prev) => [...prev, annotation]);
      }}
      onSelectAnnotation={() => {}}
      selectedAnnotationId={null}
      mode="redline"
      inputMethod="pinpoint"
      taterMode={false}
      disableCodePathValidation
    />
  );
};

const mountHarness = async (initial: Annotation[] = []): Promise<void> => {
  const { ThemeProvider } = must(themeMod, "themeMod");
  const el = document.createElement("div");
  host = el;
  document.body.append(el);
  await actAndFlush(() => {
    const r = createRoot(el);
    root = r;
    r.render(
      // A fresh storage key per mount: ThemeProvider persists the palette, and
      // a leftover cookie would otherwise decide the starting theme.
      <ThemeProvider
        defaultTheme="dark"
        defaultColorTheme="github"
        colorThemeStorageKey={`plannotator-color-theme-swap-test-${(keySeq += 1)}`}
        storageKey={`plannotator-theme-swap-test-${keySeq}`}
      >
        <Harness initial={initial} />
      </ThemeProvider>
    );
  });
};

/** Let queued microtasks (the highlighter attach + its swap) run. */
const flush = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

const codeEl = (): HTMLElement => {
  const el = document.querySelector<HTMLElement>(
    '[data-block-id="code-1"] code'
  );
  if (!el) {
    throw new Error("fenced code block did not render");
  }
  return el;
};

const tokenColors = (): string[] =>
  [...codeEl().querySelectorAll<HTMLElement>("span[style]")].map(
    (span) => span.getAttribute("style") ?? ""
  );

afterEach(async () => {
  if (root) {
    const r = root;
    await actAndFlush(() => {
      r.unmount();
    });
    root = null;
  }
  host?.remove();
  host = null;
  controls.viewer = null;
  controls.setColorTheme = () => {};
  controls.removeAnnotation = () => {};
  controls.repaintAnnotation = () => {};
  if (hasDom) {
    document.body.innerHTML = "";
  }
  __resetCodeHighlightCacheForTests();
});

describe("code-block annotations across highlight swaps", () => {
  test.skipIf(!hasDom)(
    "a palette change re-themes the tokens and keeps the mark",
    async () => {
      const { mod } = fakePierre("immediate");
      __setCodeHighlightModuleForTests(mod);

      await mountHarness();
      await flush();

      // Baseline: the fence is highlighted in the github-dark palette.
      expect(tokenColors().join(" ")).toContain(TOKEN_COLOR["github-dark"]);

      // Annotate the whole fence (pinpoint + redline is the code-block path).
      const block = must(
        document.querySelector<HTMLElement>('[data-block-id="code-1"]'),
        "code-1 block"
      );
      await actAndFlush(() => {
        block.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        block.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      const mark = must(
        codeEl().querySelector<HTMLElement>("mark[data-bind-id]"),
        "mark"
      );
      expect(mark.textContent).toBe(CODE);

      // Switch the palette. This is the reported repro.
      await actAndFlush(() => {
        controls.setColorTheme("kanagawa-wave");
      });
      await flush();

      const after = codeEl();
      // Both facts, together: the mark is still there...
      const survivor = must(
        after.querySelector<HTMLElement>("mark[data-bind-id]"),
        "survivor mark"
      );
      expect(survivor.textContent).toBe(CODE);
      expect(after.textContent).toBe(CODE);
      // ...and the tokens moved to the new theme.
      const styles = tokenColors().join(" ");
      expect(styles).toContain(TOKEN_COLOR["kanagawa-wave"]);
      expect(styles).not.toContain(TOKEN_COLOR["github-dark"]);
    }
  );

  test.skipIf(!hasDom)(
    "a history repaint survives the next palette change",
    async () => {
      const { mod } = fakePierre("immediate");
      __setCodeHighlightModuleForTests(mod);

      await mountHarness();
      await flush();

      const block = document.querySelector<HTMLElement>(
        '[data-block-id="code-1"]'
      );
      if (!block) {
        throw new Error("fenced code block did not render");
      }
      await actAndFlush(() => {
        block.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        block.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      const annotationId =
        codeEl().querySelector<HTMLElement>("mark[data-bind-id]")?.dataset
          .bindId;
      if (!hasText(annotationId)) {
        throw new Error("fenced code block was not annotated");
      }

      await actAndFlush(() => {
        controls.repaintAnnotation(annotationId);
      });
      expect(
        codeEl().querySelector(`[data-bind-id="${annotationId}"]`)
      ).not.toBeNull();

      await actAndFlush(() => {
        controls.setColorTheme("kanagawa-wave");
      });
      await flush();

      expect(
        codeEl().querySelector(`[data-bind-id="${annotationId}"]`)
      ).not.toBeNull();
      expect(tokenColors().join(" ")).toContain(TOKEN_COLOR["kanagawa-wave"]);
    }
  );

  test.skipIf(!hasDom)(
    "an async swap that lands after a share/draft restore does not wipe it",
    async () => {
      // The cousin bug: restore fires on a timer after load, and on a slow
      // machine the FIRST async highlight swap can land after it. Held open
      // explicitly here so the ordering is decided by the test, not by luck.
      const { mod, release } = fakePierre("gated");
      __setCodeHighlightModuleForTests(mod);

      const restored: Annotation = {
        id: "codeblock-restored",
        blockId: "code-1",
        startOffset: 0,
        endOffset: CODE.length,
        type: AnnotationType.DELETION,
        originalText: CODE,
        createdA: Date.now(),
      };

      await mountHarness([restored]);
      await flush();

      // The swap is still pending: the fence is plain and unmarked.
      expect(tokenColors()).toEqual([]);
      expect(codeEl().querySelector("mark[data-bind-id]")).toBeNull();

      // Restore runs first — exactly what App does on a share/draft load.
      await actAndFlush(() => {
        controls.viewer?.applySharedAnnotations([restored]);
      });
      expect(
        codeEl().querySelector(`[data-bind-id="${restored.id}"]`)
      ).not.toBeNull();

      // Now let the swap land on top of the restored mark.
      await actAndFlush(() => {
        release();
      });
      await flush();

      const after = codeEl();
      expect(
        after.querySelector(`[data-bind-id="${restored.id}"]`)
      ).not.toBeNull();
      expect(after.textContent).toBe(CODE);
      expect(tokenColors().join(" ")).toContain(TOKEN_COLOR["github-dark"]);
    }
  );

  test.skipIf(!hasDom)(
    "removal is honoured even though it re-highlights the block",
    async () => {
      // Removing an annotation re-highlights the fence on its way out, and the
      // host only drops it from state on the NEXT tick — so for one tick the
      // swap listener sees a list that still names the annotation whose mark was
      // just deleted. It must not be the one painted back in.
      const { mod } = fakePierre("immediate");
      __setCodeHighlightModuleForTests(mod);

      const older = codeBlockAnnotation(
        "codeblock-older",
        AnnotationType.COMMENT
      );
      const newer = codeBlockAnnotation(
        "codeblock-newer",
        AnnotationType.DELETION
      );
      await mountHarness([older, newer]);
      await flush();

      // Two annotations, one fence: the later one owns the mark, exactly as it
      // does when a block is annotated twice.
      expect(
        elementData(codeEl().querySelector("mark[data-bind-id]")).bindId
      ).toBe(newer.id);

      await actAndFlush(() => {
        controls.removeAnnotation(newer.id);
      });
      await flush();

      // The removed one is gone, and the fence falls back to the annotation that
      // is still on it rather than being left bare.
      const after = codeEl();
      expect(after.querySelector(`[data-bind-id="${newer.id}"]`)).toBeNull();
      expect(
        after.querySelector(`[data-bind-id="${older.id}"]`)
      ).not.toBeNull();
      expect(after.textContent).toBe(CODE);

      // And a later palette change — after the tombstone has been retired —
      // still honours the removal.
      await actAndFlush(() => {
        controls.setColorTheme("kanagawa-wave");
      });
      await flush();
      expect(codeEl().querySelector(`[data-bind-id="${newer.id}"]`)).toBeNull();
      expect(
        codeEl().querySelector(`[data-bind-id="${older.id}"]`)
      ).not.toBeNull();
      expect(tokenColors().join(" ")).toContain(TOKEN_COLOR["kanagawa-wave"]);
    }
  );
});
