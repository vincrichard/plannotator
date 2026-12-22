/**
 * AnnotationPanel's Questions section (`questionRows`, DOM-gated).
 *
 * What regresses if this fails: answers show twice (as a Questions row AND a
 * Comment card), a row click stops reaching the host (no jump to the card),
 * an answer whose question was edited away vanishes from the panel instead
 * of listing Unanchored, or a host that passes no rows loses its answers
 * from the timeline.
 */
import { afterEach, describe, expect, test } from "bun:test";

import { indexQuestionBlocks } from "@plannotator/core/question-block";
import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { at, must } from "../test-setup/assert";
import { AnnotationType } from "../types";
import type { Annotation } from "../types";
import { parseMarkdownToBlocks } from "../utils/parser";
import {
  buildQuestionPanelRows,
  questionAnswerToAnnotation,
} from "../utils/question-answers";
import type { QuestionPanelRow } from "../utils/question-answers";
import { elementData } from "../utils/values";
import { AnnotationPanel } from "./annotation-panel";

const hasDom = typeof document !== "undefined";

const DOC = `# Plan

:::question
Where should conflicts live?

- [ ] Local only
- [ ] Server-side
:::

:::question-text
Describe the test.
:::
`;
const blocks = parseMarkdownToBlocks(DOC);
const q1 = at(indexQuestionBlocks(blocks), 0);
const answer = questionAnswerToAnnotation(
  q1.blockId,
  {
    v: 1,
    key: q1.question.key,
    kind: "single",
    prompt: q1.question.prompt,
    selected: ["Local only"],
  },
  1
);
const orphan = questionAnswerToAnnotation(
  "",
  {
    v: 1,
    key: "q-deadbeef",
    kind: "single",
    prompt: "An old question?",
    selected: ["Yes"],
  },
  2
);
const comment: Annotation = {
  id: "c1",
  blockId: at(blocks, 0).id,
  startOffset: 0,
  endOffset: 4,
  type: AnnotationType.COMMENT,
  text: "Rename this",
  originalText: "Plan",
  createdA: 3,
};

let root: Root | null = null;
let host: HTMLElement | null = null;

const mount = async (ui: React.ReactElement): Promise<HTMLElement> => {
  const el = document.createElement("div");
  host = el;
  document.body.append(el);
  await actAndFlush(() => {
    const r = createRoot(el);
    root = r;
    r.render(ui);
  });
  return el;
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
});

const cardIds = (el: HTMLElement) =>
  [...el.querySelectorAll("[data-annotation-id]")].map(
    (c) => elementData(c).annotationId ?? ""
  );

describe("AnnotationPanel Questions section", () => {
  test.skipIf(!hasDom)(
    "answers list as Questions rows, not comment cards; a row click reaches the host",
    async () => {
      const annotations = [answer, comment];
      const rows = buildQuestionPanelRows(blocks, annotations);
      const selected: QuestionPanelRow[] = [];
      const el = await mount(
        <AnnotationPanel
          isOpen
          annotations={annotations}
          blocks={blocks}
          onSelect={() => {}}
          onDelete={() => {}}
          selectedId={null}
          questionRows={rows}
          onSelectQuestion={(row) => {
            selected.push(row);
          }}
        />
      );
      const rowEls = [
        ...el.querySelectorAll<HTMLElement>("[data-question-row]"),
      ];
      expect(rowEls.map((r) => r.dataset.questionRowStatus)).toEqual([
        "answered",
        "open",
      ]);
      expect(at(rowEls, 0).textContent).toContain("Local only");
      expect(at(rowEls, 1).textContent).toContain("Not answered yet");
      // The comment stays a card; the answer does not become one.
      expect(cardIds(el)).toEqual(["c1"]);
      await actAndFlush(() => {
        at(rowEls, 1).click();
      });
      expect(selected.map((r) => r.key)).toEqual([at(rows, 1).key]);
    }
  );

  test.skipIf(!hasDom)(
    "an answer whose question is gone is Unanchored and can be removed",
    async () => {
      const annotations = [orphan];
      const deleted: string[] = [];
      const el = await mount(
        <AnnotationPanel
          isOpen
          annotations={annotations}
          blocks={blocks}
          onSelect={() => {}}
          onDelete={(id) => {
            deleted.push(id);
          }}
          selectedId={null}
          questionRows={buildQuestionPanelRows(blocks, annotations)}
        />
      );
      const orphanRow = must(
        el.querySelector<HTMLElement>('[data-question-row="q-deadbeef"]'),
        "orphan row"
      );
      expect(
        orphanRow.querySelector("[data-annotation-unanchored]")
      ).not.toBeNull();
      expect(orphanRow.textContent).toContain("An old question?");
      await actAndFlush(() => {
        must(
          [...orphanRow.querySelectorAll("button")].find(
            (b) => b.textContent === "Remove answer"
          ),
          "Remove answer button"
        ).click();
      });
      expect(deleted).toEqual([orphan.id]);
    }
  );

  test.skipIf(!hasDom)(
    "without questionRows the panel lists answers as it always did",
    async () => {
      const el = await mount(
        <AnnotationPanel
          isOpen
          annotations={[answer, comment]}
          blocks={blocks}
          onSelect={() => {}}
          onDelete={() => {}}
          selectedId={null}
        />
      );
      expect(el.querySelector("[data-questions-panel]")).toBeNull();
      expect(cardIds(el).toSorted((a, b) => a.localeCompare(b))).toEqual(
        [answer.id, "c1"].toSorted()
      );
    }
  );
});
