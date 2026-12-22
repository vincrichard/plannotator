/**
 * A restored diagram comment must survive the window in which no diagram has
 * mounted yet.
 *
 * Since 0.41.1 `Viewer` reaches `MermaidBlock` / `GraphvizBlock` through
 * `React.lazy`, so on a chunked host the document paints, the draft restores,
 * and only then does the diagram engine arrive. Between those two moments the
 * annotation names a diagram that does not exist in the DOM. Three things
 * must hold across that window, and each of them is a way to lose the comment:
 *
 * - the row stays LISTED (the panel is the only place a comment on a part of
 *   a diagram can be read at all, so dropping it here is data loss);
 * - it is not reported unanchored — `Viewer`'s "this document has no diagram"
 *   report keys on the PARSE, not on what has mounted, or every lazy load
 *   would flash the "Unanchored" chip on a comment that restores fine;
 * - once the engine arrives, the block claims the row and paints its badge,
 *   with no second restore pass and no reload.
 *
 * The engine's arrival is held open here by gating the runtime loader, which
 * is the same pending state the lazy chunk produces one step earlier.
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

import type { AnnotationRestoreReport } from "../hooks/use-annotation-highlighter";
import { actAndFlush } from "../test-setup/act";
import { must } from "../test-setup/assert";
import {
  capturedTransform,
  capturedBounds,
  fixtureMermaid,
} from "../test-setup/diagram-fixture";
import { installInertDiagramSvgParser } from "../test-setup/diagram-svg";
import { AnnotationType } from "../types";
import type { Annotation } from "../types";
import { parseMarkdownToBlocks } from "../utils/parser";

const hasDom = typeof document !== "undefined";

// Viewer pulls in web-highlighter, whose UMD bundle reads `window` at
// module-eval time; import lazily (same pattern as Viewer.crossBlockRestore).
const viewerMod = hasDom ? await import("./viewer") : null;
const panelMod = hasDom ? await import("./annotation-panel") : null;
const mermaidMod = hasDom ? await import("./mermaid-block") : null;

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
  "Some prose after.",
].join("\n");

const BLOCKS = hasDom ? parseMarkdownToBlocks(MARKDOWN) : [];
const FENCE_ID = hasDom
  ? (BLOCKS.find((b) => b.type === "code")?.id ?? "")
  : "";

/** The row a draft restore hands back: a comment on node D of the fence. */
const RESTORED: Annotation = {
  id: "a1",
  blockId: FENCE_ID,
  startOffset: 0,
  endOffset: 0,
  type: AnnotationType.COMMENT,
  text: "rename this decision",
  originalText: "Approve?",
  createdA: 1,
  diagramAnchor: {
    v: 1,
    family: "flowchart",
    kind: "node",
    id: "D",
    label: "Approve?",
    sourceLine: [7, 7],
  },
};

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

beforeAll(() => {
  if (!hasDom) {
    return;
  }
  restoreParser = installInertDiagramSvgParser();
  elementProto.setPointerCapture ??= noop;
  elementProto.releasePointerCapture ??= noop;
  elementProto.hasPointerCapture ??= () => false;
  svgProto.getBBox = capturedBounds;
  svgProto.getScreenCTM = capturedTransform;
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

const waitFor = async (check: () => void, tries = 60): Promise<void> => {
  try {
    check();
  } catch (error) {
    await settle();
    if (tries <= 1) {
      throw error;
    }
    await waitFor(check, tries - 1);
  }
};

/** The engine, held until the test lets it arrive. */
const gatedRuntime = () => {
  const { promise: gate, resolve: complete } =
    Promise.withResolvers<undefined>();
  const release = () => {
    complete(undefined);
  };
  return {
    arrive: () => {
      release?.();
    },
    loader: async () => {
      await gate;
      return await fixtureMermaid();
    },
  };
};

describe.if(hasDom)(
  "Viewer: a diagram comment restored before the diagram mounts",
  () => {
    test("stays listed and unchipped while the engine is still loading, then gets its badge", async () => {
      const { Viewer } = must(viewerMod, "viewerMod");
      const { AnnotationPanel } = must(panelMod, "panelMod");
      const { __setMermaidRuntimeLoaderForTests: setLoader } = must(
        mermaidMod,
        "mermaidMod"
      );
      const engine = gatedRuntime();
      setLoader(engine.loader);
      const reports: AnnotationRestoreReport[] = [];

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
              annotations={[RESTORED]}
              onAddAnnotation={() => {}}
              onSelectAnnotation={() => {}}
              selectedAnnotationId={null}
              mode="comment"
              taterMode={false}
              disableCodePathValidation
              onRestoreReport={(report) => {
                reports.push(report);
              }}
            />
            <AnnotationPanel
              isOpen
              annotations={[RESTORED]}
              blocks={BLOCKS}
              selectedId={null}
              onSelect={() => {}}
              onDelete={() => {}}
            />
          </>
        );
      });
      // The lazy block chunk has resolved; its engine has not.
      await waitFor(() => {
        expect(el.querySelector("[data-diagram-pending]")).not.toBeNull();
      });
      await settle(60);

      expect(el.querySelector("[data-diagram-svg] > svg")).toBeNull();
      // Listed: the panel is the comment's only home until the diagram arrives.
      expect(
        el.querySelector(
          `[data-annotation-panel] [data-annotation-id="${RESTORED.id}"]`
        )
      ).not.toBeNull();
      // Not chipped: nobody may call it unanchored while no diagram has mounted.
      expect(reports.flatMap((r) => r.unanchored)).not.toContain(RESTORED.id);

      engine.arrive();
      await waitFor(() => {
        expect(
          el.querySelector(`[data-diagram-badge="${RESTORED.id}"]`)
        ).not.toBeNull();
      });
      await waitFor(() => {
        expect(reports.some((r) => r.attempted.includes(RESTORED.id))).toBe(
          true
        );
      });

      expect(
        el.querySelector(
          `[data-annotation-panel] [data-annotation-id="${RESTORED.id}"]`
        )
      ).not.toBeNull();
      expect(reports.flatMap((r) => r.unanchored)).not.toContain(RESTORED.id);
      expect(el.querySelectorAll("[data-diagram-mark]")).toHaveLength(1);
    });
  }
);
