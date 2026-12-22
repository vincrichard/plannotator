/**
 * Draft/share restores survive an upgrade that changes the rendered element
 * census.
 *
 * web-highlighter's stored metas are positional: `parentIndex` is the index
 * among ALL elements of that tag under the container. #1509 hoisted a GitHub
 * alert's bold-only first line out of the alert body and onto the icon row, so
 * a titled alert stopped contributing its own `<p>` — every stored index after
 * it now names a LATER element, and the restore resolves onto the wrong text.
 * Viewer turns the hook's content verification on for exactly this: the bad
 * resolve is dropped and the text search re-anchors the annotation by its own
 * quote.
 *
 * Requires DOM (happy-dom) — runs under DOM_TESTS=1.
 */
import { afterEach, describe, expect, test } from "bun:test";

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { at, must } from "../test-setup/assert";
import { AnnotationType } from "../types";
import type { Annotation } from "../types";
import { parseMarkdownToBlocks } from "../utils/parser";

const hasDom = typeof document !== "undefined";

// Viewer pulls in web-highlighter, whose UMD bundle reads `window` at
// module-eval time; import lazily (same pattern as Viewer.consumer.test).
const viewerMod = hasDom ? await import("./viewer") : null;

const MARKDOWN = [
  "> [!TIP]",
  "> **Browser quirks**",
  ">",
  "> Safari drops the label when ALPHA happens in the caret path.",
  "",
  "Trailing paragraph BRAVO keeps running well past the end of the alert body.",
].join("\n");

const QUOTE = "ALPHA happens";

let root: Root | null = null;
let host: HTMLElement | null = null;

interface ViewerHandle {
  applySharedAnnotations: (annotations: Annotation[]) => void;
}

const mount = async (): Promise<{ readonly current: ViewerHandle }> => {
  const { Viewer } = must(viewerMod, "viewerMod");
  const el = document.createElement("div");
  host = el;
  document.body.append(el);
  const ref = React.createRef<ViewerHandle>();
  await act(async () => {
    const r = createRoot(el);
    root = r;
    r.render(
      <Viewer
        ref={ref as never}
        blocks={parseMarkdownToBlocks(MARKDOWN)}
        markdown={MARKDOWN}
        annotations={[]}
        onAddAnnotation={() => {}}
        onSelectAnnotation={() => {}}
        selectedAnnotationId={null}
        mode="comment"
        taterMode={false}
        disableCodePathValidation
      />
    );
  });
  return {
    get current(): ViewerHandle {
      return must(ref.current, "viewer handle");
    },
  };
};

afterEach(async () => {
  if (root) {
    const r = root;
    await act(async () => {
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

const articleRoot = (): HTMLElement => {
  const article = document.querySelector<HTMLElement>(
    'article[data-print-region="article"]'
  );
  if (!article) {
    throw new Error("Viewer did not render its annotation container");
  }
  return article;
};

/**
 * The draft a reviewer wrote on the PRE-#1509 build: the alert body still
 * rendered the title as its own `<p>`, so the paragraph holding the quote sat
 * one `<p>` later in the container than it does today. Everything else (the
 * quote, the offsets inside the paragraph) is unchanged, which is what makes
 * the stale index resolve silently onto a different paragraph.
 */
const preUpgradeDraft = (): Annotation => {
  const paragraphs = [...articleRoot().querySelectorAll("p")];
  const index = paragraphs.findIndex((p) =>
    (p.textContent ?? "").includes(QUOTE)
  );
  if (index === -1) {
    throw new Error("Alert body paragraph did not render");
  }
  const drifted = paragraphs[index + 1];
  const textOffset = (at(paragraphs, index).textContent ?? "").indexOf(QUOTE);
  // The stale index must land on real, longer text, or the restore would fail
  // for want of a target rather than because it resolved onto the wrong one.
  if (
    !drifted ||
    (drifted.textContent ?? "").length < textOffset + QUOTE.length
  ) {
    throw new Error("Fixture no longer reproduces the drift this test guards");
  }
  return {
    id: "ann-drifted",
    // Any stable id: restore resolves on the metas and the quote, never on
    // this. Keep it camelCase — Tailwind scans this file, and a hyphenated id
    // that parses as a utility candidate leaks a rule into every build.
    blockId: "alertBody",
    startOffset: textOffset,
    endOffset: textOffset + QUOTE.length,
    type: AnnotationType.COMMENT,
    text: "which quirk?",
    originalText: QUOTE,
    createdA: 1,
    startMeta: { parentTagName: "P", parentIndex: index + 1, textOffset },
    endMeta: {
      parentTagName: "P",
      parentIndex: index + 1,
      textOffset: textOffset + QUOTE.length,
    },
  };
};

describe("Viewer restore after an element-census change", () => {
  test.skipIf(!hasDom)(
    "a pre-#1509 draft is rescued by text instead of painting the wrong line",
    async () => {
      const ref = await mount();
      const draft = preUpgradeDraft();
      await act(async () => {
        ref.current.applySharedAnnotations([draft]);
      });

      const painted = [
        ...document.querySelectorAll<HTMLElement>(
          `[data-bind-id="${draft.id}"], [data-highlight-id="${draft.id}"]`
        ),
      ];
      expect(painted.map((el) => el.textContent ?? "").join("")).toBe(QUOTE);
      // The paragraph the stale index pointed at keeps no highlight at all.
      const trailing = [...articleRoot().querySelectorAll("p")].find((p) =>
        (p.textContent ?? "").includes("BRAVO")
      );
      expect(trailing?.querySelector("mark")).toBeNull();
      // ...and the rescued highlight is inside the alert it was written on.
      expect(painted[0]?.closest('[data-block-type="alert"]')).not.toBeNull();
    }
  );
});
