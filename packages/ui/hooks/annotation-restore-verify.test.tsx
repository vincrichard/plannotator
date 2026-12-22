/**
 * Content-verifying restore (0.24.0, opt-in).
 *
 * A meta-based restore (`fromStore`) trusts DOM positions; after document
 * drift those positions can resolve onto the WRONG text and the highlight
 * paints silently wrong. With `verifyRestoredContent`:
 *   - a mismatching restore is removed and the text-search fallback re-anchors
 *     the annotation by its `originalText`
 *   - if the original text no longer exists either, `onRestoreMismatch` fires
 *     and nothing is painted
 * Default (off) preserves today's trust-the-positions behavior.
 */
import { afterEach, describe, expect, test } from "bun:test";

import React, { useRef } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { must } from "../test-setup/assert";
import { useAnnotationHighlighter } from "../test-setup/dom-hooks";
import { AnnotationType } from "../types";
import type { Annotation } from "../types";

const hasDom = typeof document !== "undefined";

// web-highlighter reads `window` at module-eval time; import lazily (same
// pattern as use-annotation-highlighter.test.tsx).
type HookReturn =
  import("./use-annotation-highlighter").UseAnnotationHighlighterReturn;

/** Metas that resolve onto the FIRST paragraph ("hello w…"), regardless of
 *  what the annotation's originalText claims — simulating document drift. */
const driftedAnnotation = (originalText: string): Annotation => ({
  id: `ann-${originalText}`,
  blockId: "b1",
  startOffset: 0,
  endOffset: originalText.length,
  type: AnnotationType.COMMENT,
  originalText,
  createdA: 1,
  startMeta: { parentTagName: "P", parentIndex: 0, textOffset: 0 },
  endMeta: { parentTagName: "P", parentIndex: 0, textOffset: 7 },
});

const Harness = ({
  resultRef,
  verify,
  onMismatch,
}: {
  resultRef: { current: HookReturn | null };
  verify: boolean;
  onMismatch?: ((ann: Annotation, restored: string) => void) | undefined;
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const result = useAnnotationHighlighter({
    containerRef,
    annotations: [],
    selectedAnnotationId: null,
    mode: "comment",
    verifyRestoredContent: verify,
    onRestoreMismatch: onMismatch,
  });
  React.useLayoutEffect(() => {
    resultRef.current = result;
  });
  return (
    <div ref={containerRef}>
      <div className="annotation-exclude" data-annotation-exclude>
        <span data-testid="excluded-comment">Comment</span>
      </div>
      <p data-block-id="b1">hello world</p>
      <p data-block-id="b2">goodbye world</p>
      <p data-block-id="b3">Comment</p>
    </div>
  );
};

let root: Root | null = null;
let host: HTMLElement | null = null;

const mountHarness = async (
  verify: boolean,
  onMismatch?: (ann: Annotation, restored: string) => void
): Promise<{ readonly current: HookReturn }> => {
  const el = document.createElement("div");
  host = el;
  document.body.append(el);
  const resultRef: { current: HookReturn | null } = { current: null };
  await actAndFlush(() => {
    const r = createRoot(el);
    root = r;
    r.render(
      <Harness resultRef={resultRef} verify={verify} onMismatch={onMismatch} />
    );
  });
  return {
    get current(): HookReturn {
      return must(resultRef.current, "hook");
    },
  };
};

const paintedText = (hook: HookReturn, id: string): string => {
  const doms = hook.highlighterRef.current?.getDoms(id) ?? [];
  return doms.map((d) => d.textContent ?? "").join("");
};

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
  if (hasDom) {
    document.body.innerHTML = "";
  }
});

describe("content-verifying restore", () => {
  test.skipIf(!hasDom)(
    "default trusts positions and paints the drifted (wrong) text",
    async () => {
      const hook = await mountHarness(false);
      const ann = driftedAnnotation("goodbye");
      await actAndFlush(() => {
        hook.current.applyAnnotations([ann]);
      });
      // Today's behavior, preserved: positions win, wrong text gets painted.
      expect(paintedText(hook.current, ann.id)).toBe("hello w");
    }
  );

  test.skipIf(!hasDom)(
    "verify: mismatching restore is replaced by the text-search fallback",
    async () => {
      const mismatches: string[] = [];
      const hook = await mountHarness(true, (_a, restored) => {
        mismatches.push(restored);
      });
      const ann = driftedAnnotation("goodbye");
      await actAndFlush(() => {
        hook.current.applyAnnotations([ann]);
      });
      const painted = document.querySelectorAll(
        `[data-bind-id="${ann.id}"], [data-highlight-id="${ann.id}"]`
      );
      const allPainted =
        [...painted].map((el) => el.textContent ?? "").join("") ||
        paintedText(hook.current, ann.id);
      expect(allPainted).toBe("goodbye");
      // Fallback succeeded, so no mismatch is reported.
      expect(mismatches).toHaveLength(0);
    }
  );

  test.skipIf(!hasDom)(
    "verify: reports mismatch when the original text no longer exists",
    async () => {
      const reported: { id: string; restored: string }[] = [];
      const hook = await mountHarness(true, (a, restored) => {
        reported.push({ id: a.id, restored });
      });
      const ann = driftedAnnotation("vanished");
      await actAndFlush(() => {
        hook.current.applyAnnotations([ann]);
      });
      expect(reported).toEqual([{ id: ann.id, restored: "hello w" }]);
      // Nothing painted for this annotation.
      expect(paintedText(hook.current, ann.id)).toBe("");
    }
  );

  test.skipIf(!hasDom)(
    "text fallback ignores explicitly excluded controls",
    async () => {
      const hook = await mountHarness(true);
      const ann: Annotation = {
        id: "ann-comment",
        blockId: "b3",
        startOffset: 0,
        endOffset: 7,
        type: AnnotationType.COMMENT,
        originalText: "Comment",
        createdA: 1,
      };
      await actAndFlush(() => {
        hook.current.applyAnnotations([ann]);
      });

      expect(
        document.querySelector("[data-annotation-exclude] mark")
      ).toBeNull();
      expect(
        document.querySelector('[data-block-id="b3"] mark')?.textContent
      ).toBe("Comment");
    }
  );

  test.skipIf(!hasDom)(
    "web-highlighter rejects direct selection inside excluded controls",
    async () => {
      const hook = await mountHarness(true);
      const text = document.querySelector(
        '[data-testid="excluded-comment"]'
      )?.firstChild;
      if (!text) {
        throw new Error("Expected excluded control text");
      }
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(text, text.textContent?.length ?? 0);

      await actAndFlush(() => {
        hook.current.highlightRange(range);
      });

      expect(
        document.querySelector("[data-annotation-exclude] mark")
      ).toBeNull();
      expect(hook.current?.toolbarState).toBeNull();
    }
  );
});
