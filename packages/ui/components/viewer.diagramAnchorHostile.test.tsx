/**
 * A stored annotation whose `diagramAnchor` is not an anchor must never take
 * the document down.
 *
 * `PATCH /api/external-annotations` merged its body verbatim, so any local
 * process could store `{"diagramAnchor": null}` — a value POST refuses — and
 * the diagram block then read `.family` off it: `TypeError: Cannot read
 * properties of null`, thrown during render, the whole page blank. The server
 * validator closes the hole; this is the second layer, because a row can also
 * reach the renderer from a draft, a share link, or a future writer.
 *
 * What regresses if this fails: one malformed row blanks the page instead of
 * listing as an ordinary comment.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { setTimeout as delay } from "node:timers/promises";

import { requireRecord } from "@plannotator/core/project";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { must } from "../test-setup/assert";
import {
  capturedTransform,
  capturedGeometry as CAPTURED,
  fixtureMermaid,
} from "../test-setup/diagram-fixture";
import { installInertDiagramSvgParser } from "../test-setup/diagram-svg";
import { AnnotationType } from "../types";
import type { Annotation } from "../types";
import { parseMarkdownToBlocks } from "../utils/parser";

const hasDom = typeof document !== "undefined";

// Viewer pulls in web-highlighter, whose UMD bundle reads `window` at
// module-eval time; import lazily (same pattern as Viewer.diagramLazyRestore).
const viewerMod = hasDom ? await import("./viewer") : null;
const panelMod = hasDom ? await import("./annotation-panel") : null;
const mermaidMod = hasDom ? await import("./mermaid-block") : null;

const PROSE_AFTER = "Some prose after the diagram.";
const MARKDOWN = [
  "# Plan",
  "",
  "Some prose before the diagram.",
  "",
  "```mermaid",
  "flowchart LR",
  "  U([Reviewer]) --> D{Approve?}",
  "  D -->|Yes| M[(Merge)]",
  "  D -->|No| R[Revise]",
  "```",
  "",
  PROSE_AFTER,
].join("\n");

const BLOCKS = hasDom ? parseMarkdownToBlocks(MARKDOWN) : [];
const FENCE_ID = hasDom
  ? (BLOCKS.find((b) => b.type === "code")?.id ?? "")
  : "";

const row = (id: string, diagramAnchor: unknown): Annotation => {
  const annotation: Annotation = {
    id,
    blockId: FENCE_ID,
    startOffset: 0,
    endOffset: 0,
    type: AnnotationType.COMMENT,
    text: "external finding",
    originalText: "Approve?",
    createdA: 1,
    source: "linter",
  };
  Object.defineProperty(annotation, "diagramAnchor", {
    value: diagramAnchor,
    enumerable: true,
    configurable: true,
    writable: true,
  });
  return annotation;
};

/** Exactly the shapes an unvalidated PATCH could store. `null` is the one
 *  that threw; the rest are inert today and must stay that way. */
const HOSTILE: Annotation[] = [
  row("h-null", null),
  row("h-string", "nope"),
  row("h-number", 7),
  row("h-empty-object", {}),
  row("h-wrong-v", {
    v: 2,
    family: "flowchart",
    kind: "node",
    id: "D",
    label: "Approve?",
    sourceLine: [7, 7],
  }),
  row("h-unknown-family", {
    v: 1,
    family: "not-a-family",
    kind: "node",
    id: "D",
    label: "Approve?",
    sourceLine: [7, 7],
  }),
];

let root: Root | null = null;
let host: HTMLElement | null = null;
let restoreParser: (() => void) | null = null;
const svgProto = requireRecord(
  hasDom
    ? (
        (globalThis as { SVGGraphicsElement?: typeof SVGElement })
          .SVGGraphicsElement ?? SVGElement
      ).prototype
    : {}
);
const elementProto = requireRecord(hasDom ? Element.prototype : {});
const saved = {
  getBBox: svgProto.getBBox,
  getScreenCTM: svgProto.getScreenCTM,
};
const noop = (): void => {};

const mockGetBBox = function mockGetBBox(this: Element) {
  if (this.tagName.toLowerCase() === "svg") {
    return { x: 0, y: 0, width: 452, height: 182 };
  }
  const found = CAPTURED.find(([suffix]) => this.id.endsWith(suffix));
  return found === undefined
    ? { x: 0, y: 0, width: 0, height: 0 }
    : { ...found[1].bbox };
};
beforeAll(() => {
  if (!hasDom) {
    return;
  }
  restoreParser = installInertDiagramSvgParser();
  elementProto.setPointerCapture ??= noop;
  elementProto.releasePointerCapture ??= noop;
  elementProto.hasPointerCapture ??= () => false;
  svgProto.getBBox = mockGetBBox;
  svgProto.getScreenCTM = capturedTransform;
  must(mermaidMod, "mermaidMod").__setMermaidRuntimeLoaderForTests(
    async () => await fixtureMermaid()
  );
});

afterAll(() => {
  if (!hasDom) {
    return;
  }
  svgProto.getBBox = saved.getBBox;
  svgProto.getScreenCTM = saved.getScreenCTM;
  mermaidMod?.__setMermaidRuntimeLoaderForTests(undefined);
  restoreParser?.();
});

afterEach(async () => {
  if (root !== null) {
    const finished = root;
    await actAndFlush(() => {
      finished.unmount();
    });
    root = null;
  }
  host?.remove();
  host = null;
  if (hasDom) {
    document.body.innerHTML = "";
  }
});

const settle = async (ms = 25): Promise<void> => {
  await act(async () => {
    await delay(ms);
  });
};

describe.if(hasDom)(
  "Viewer: an annotation carrying a malformed diagramAnchor",
  () => {
    test("renders the document and lists the row instead of throwing", async () => {
      const { Viewer } = must(viewerMod, "viewerMod");
      const { AnnotationPanel } = must(panelMod, "panelMod");
      const el = document.createElement("div");
      host = el;
      document.body.append(el);

      await actAndFlush(() => {
        const r = createRoot(el);
        root = r;
        r.render(
          <>
            <Viewer
              blocks={BLOCKS}
              markdown={MARKDOWN}
              annotations={HOSTILE}
              onAddAnnotation={() => {}}
              onSelectAnnotation={() => {}}
              selectedAnnotationId={null}
              mode="comment"
              taterMode={false}
              disableCodePathValidation
            />
            <AnnotationPanel
              isOpen
              annotations={HOSTILE}
              blocks={BLOCKS}
              selectedId={null}
              onSelect={() => {}}
              onDelete={() => {}}
            />
          </>
        );
      });
      await settle(80);

      // The document is on screen — the crash blanked it entirely
      // (`document.body.innerText.length === 0`, root with no children).
      expect(el.textContent).toContain(PROSE_AFTER);
      expect(el.querySelector("[data-diagram-block]")).not.toBeNull();
      // Every hostile row is still readable in the panel.
      for (const ann of HOSTILE) {
        expect(
          el.querySelector(
            `[data-annotation-panel] [data-annotation-id="${ann.id}"]`
          )
        ).not.toBeNull();
      }
    });
  }
);
