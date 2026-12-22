/**
 * The export's location line for a comment made on a rendered diagram part.
 *
 * What regresses: the agent reading the feedback sees `Feedback on:
 * "Approve?"` with no way to find the node in the fence — the part id and
 * the document line are the grep handles; or a malformed anchor from
 * another writer throws instead of being skipped; or every other
 * annotation's export changes.
 */
import { describe, expect, test } from "bun:test";

import { AnnotationType } from "../types";
import type { Annotation, Block } from "../types";
import {
  exportAnnotationEntry,
  exportAnnotations,
  exportLinkedDocAnnotations,
  parseMarkdownToBlocks,
} from "./parser";

const MARKDOWN = [
  "# Plan",
  "",
  "Some prose.",
  "",
  "```mermaid",
  "flowchart LR",
  "  U --> D{Approve?}",
  "  D -->|Yes| M",
  "```",
  "",
  "More prose.",
].join("\n");

const blocks = (): Block[] => parseMarkdownToBlocks(MARKDOWN);

describe("exportAnnotations: diagram anchors", () => {
  test("a diagram comment prints the location line under its heading", () => {
    const fence = blocks().find((b) => b.type === "code");
    if (!fence) {
      throw new Error("missing code block");
    }
    const ann: Annotation = {
      id: "d1",
      blockId: fence.id,
      startOffset: 0,
      endOffset: 0,
      type: AnnotationType.COMMENT,
      text: "Rename this step",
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
    const out = exportAnnotations(blocks(), [ann]);
    expect(out).toContain(
      'Feedback on: "Approve?"\nDiagram node Approve? (D), line 7\n> Rename this step'
    );
    // The fence's own line range still leads the heading.
    expect(out).toContain('(lines 5–9) Feedback on: "Approve?"');
  });

  test("a malformed anchor is skipped and a text comment is byte-identical to before", () => {
    const fence = blocks().find((b) => b.type === "code");
    if (!fence) {
      throw new Error("missing code block");
    }
    const base: Annotation = {
      id: "t1",
      blockId: fence.id,
      startOffset: 0,
      endOffset: 0,
      type: AnnotationType.COMMENT,
      text: "note",
      originalText: "Approve?",
      createdA: 1,
    };
    const plain = exportAnnotations(blocks(), [base]);
    const malformed = exportAnnotations(blocks(), [
      { ...base, diagramAnchor: { kind: "node" } },
    ]);
    expect(malformed).toBe(plain);
    expect(plain).not.toContain("Diagram node");
  });
});

const diagramAnnotation = (blockId: string): Annotation => ({
  id: "d1",
  blockId,
  startOffset: 0,
  endOffset: 0,
  type: AnnotationType.COMMENT,
  text: "Rename this step",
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
});
describe("the other two export paths carry the location line too", () => {
  // What regresses: a folder / linked-doc annotate submit, and a single
  // copied entry, lose `Diagram node Approve? (D), line 7` while the main
  // export keeps it.

  test("exportLinkedDocAnnotations", () => {
    const docBlocks = blocks();
    const fence = docBlocks.find((b) => b.type === "code");
    if (!fence) {
      throw new Error("missing code block");
    }
    const out = exportLinkedDocAnnotations(
      new Map([
        [
          "docs/plan.md",
          {
            annotations: [diagramAnnotation(fence.id)],
            globalAttachments: [],
            blocks: docBlocks,
          },
        ],
      ])
    );
    expect(out).toContain(
      'Feedback on: "Approve?"\nDiagram node Approve? (D), line 7\n> Rename this step'
    );
  });

  test("exportAnnotationEntry", () => {
    expect(exportAnnotationEntry(diagramAnnotation("block-x"))).toContain(
      'Feedback on: "Approve?"\nDiagram node Approve? (D), line 7\n> Rename this step'
    );
  });

  test("a whole-diagram comment prints the family and the fence range", () => {
    const whole: Annotation = {
      ...diagramAnnotation("block-x"),
      originalText: "flowchart LR",
      diagramAnchor: {
        v: 1,
        family: "flowchart",
        kind: "diagram",
        label: "flowchart LR",
        sourceLine: [6, 8],
      },
    };
    expect(exportAnnotationEntry(whole)).toContain(
      "Diagram (flowchart), lines 6–8\n"
    );
  });
});
