/**
 * The semantic target graph over REAL rendered blocks (BlockRenderer), not
 * hand-written fixtures.
 *
 * What regresses if this fails:
 * - a real list item stops targeting its text (the marker heuristic broke);
 * - a callout or alert (a title, then a body that may hold a list) is
 *   mistaken for a list item and targets only one of its children;
 * - a question card targets its prompt for every pointer position (its first
 *   child is a `select-none` eyebrow), or Vim can no longer step into and out
 *   of the card's parts.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { afterEach, describe, expect, test } from "bun:test";

import { indexQuestionBlocks } from "@plannotator/core/question-block";
import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { BlockRenderer } from "../components/block-renderer";
import { actAndFlush } from "../test-setup/act";
import { at, must, mustHtml } from "../test-setup/assert";
import { parseMarkdownToBlocks } from "./parser";

const hasDom = typeof document !== "undefined";
const targeting = hasDom ? await import("./block-targeting") : null;

const DOC = `- First item with **bold** text
- [ ] A task item

:::note
Callout lead paragraph.

- callout list entry
:::

> [!WARNING]
> Alert lead paragraph.
>
> - alert list entry

:::question
Where should conflicts live?

- [ ] Local only
- [ ] Server-side
:::

Closing paragraph.
`;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(async () => {
  if (root) {
    const r = root;
    await actAndFlush(() => {
      r.unmount();
    });
  }
  host?.remove();
  root = null;
  host = null;
});

const mount = async (doc = DOC): Promise<HTMLDivElement> => {
  const blocks = parseMarkdownToBlocks(doc);
  const index = indexQuestionBlocks(blocks);
  const el = document.createElement("div");
  host = el;
  document.body.append(el);
  const r = createRoot(el);
  root = r;
  await actAndFlush(() => {
    r.render(
      <>
        {blocks.map((block) => {
          const question = index.find((q) => q.blockId === block.id);
          return (
            <BlockRenderer
              key={block.id}
              block={block}
              question={question}
              questionTotal={index.length}
              onAnswerQuestion={() => {}}
            />
          );
        })}
      </>
    );
  });
  return el;
};

const blockOf = (container: HTMLElement, selector: string): HTMLElement => {
  const el = container.querySelector<HTMLElement>(selector);
  if (!el) {
    throw new Error(`missing ${selector}`);
  }
  return must(el.closest<HTMLElement>("[data-block-id]"), "closest block");
};

describe.if(hasDom)("semantic target graph over rendered blocks", () => {
  test("a real list item still targets its text, not its marker", async () => {
    const { buildSemanticTargetGraph, resolveSemanticTargetAtPoint } = must(
      targeting,
      "targeting"
    );
    const el = await mount();
    const item = must(
      [...el.querySelectorAll<HTMLElement>("[data-block-id]")].find((b) =>
        b.textContent?.includes("First item")
      ),
      "First item"
    );
    const graph = buildSemanticTargetGraph(el);
    const target = must(
      graph.byKey.get(`${item.dataset.blockId}:block`),
      "item target"
    );
    expect(target.element).not.toBe(item);
    expect(target.element.textContent).toBe("First item with bold text");
    expect(target.label).toStartWith("list item:");
    const marker = mustHtml(item.firstElementChild, "marker");
    expect(marker.matches(".select-none")).toBe(true);
    expect(resolveSemanticTargetAtPoint(graph, marker)?.key).toBe(target.key);

    // A task item's marker is a checkbox; the same rule applies.
    const task = must(
      [...el.querySelectorAll<HTMLElement>("[data-block-id]")].find((b) =>
        b.textContent?.includes("A task item")
      ),
      "task item"
    );
    const taskTarget = must(
      graph.byKey.get(`${task.dataset.blockId}:block`),
      "task target"
    );
    expect(taskTarget.element.textContent).toBe("A task item");
    expect(taskTarget.label).toStartWith("list item:");
  });

  test("a callout or alert whose body holds a list targets the whole block", async () => {
    const { buildSemanticTargetGraph, resolveSemanticTargetAtPoint } = must(
      targeting,
      "targeting"
    );
    const el = await mount();
    for (const selector of [
      '[data-block-type="directive"]:not(fieldset)',
      '[data-block-type="alert"]',
    ]) {
      const block = blockOf(el, selector);
      const graph = buildSemanticTargetGraph(el);
      const target = must(
        graph.byKey.get(`${block.dataset.blockId}:block`),
        "block target"
      );
      expect(target.element).toBe(block);
      expect(target.label).not.toStartWith("list item");
      const entry = must(
        [...block.querySelectorAll<HTMLElement>("span, li, p")].find(
          (n) =>
            (n.textContent ?? "").endsWith("list entry") &&
            n.children.length === 0
        ),
        "list entry"
      );
      expect(resolveSemanticTargetAtPoint(graph, entry)?.key).toBe(target.key);
    }
  });

  test("a question card is one block whose parts the pointer and Vim reach", async () => {
    const {
      buildSemanticTargetGraph,
      resolveSemanticTargetAtPoint,
      moveSemanticTarget,
      getSemanticTargetChildren,
    } = must(targeting, "targeting");
    const el = await mount();
    const card = must(
      el.querySelector<HTMLElement>("fieldset.question-block"),
      "question card"
    );
    const graph = buildSemanticTargetGraph(el);
    const cardTarget = must(
      graph.byKey.get(`${card.dataset.blockId}:block`),
      "cardTarget"
    );
    expect(cardTarget.element).toBe(card);

    const parts = getSemanticTargetChildren(graph, cardTarget).map(
      (t) => t.element.textContent
    );
    expect(parts).toEqual([
      "Where should conflicts live?",
      "Local only",
      "Server-side",
    ]);

    // Pointer: each choice row (its padding and radio included) is that choice.
    const rows = card.querySelectorAll<HTMLElement>(
      "label[data-question-option]"
    );
    expect(
      resolveSemanticTargetAtPoint(graph, at(rows, 0))?.element.textContent
    ).toBe("Local only");
    expect(
      resolveSemanticTargetAtPoint(
        graph,
        must(at(rows, 1).querySelector("input"), "option radio")
      )?.element.textContent
    ).toBe("Server-side");
    // The eyebrow is never a target.
    expect(
      resolveSemanticTargetAtPoint(
        graph,
        mustHtml(card.firstElementChild, "eyebrow")
      )
    ).toBeNull();

    // Vim: into the card, across its parts, back out, and on to the next block.
    const prompt = must(
      moveSemanticTarget(graph, cardTarget, "child"),
      "prompt"
    );
    expect(prompt.element.textContent).toBe("Where should conflicts live?");
    const first = must(
      moveSemanticTarget(graph, prompt, "next-sibling"),
      "first"
    );
    expect(first.element.textContent).toBe("Local only");
    expect(moveSemanticTarget(graph, first, "parent")?.key).toBe(
      cardTarget.key
    );
    const next = must(moveSemanticTarget(graph, first, "next-block"), "next");
    expect(next.element.textContent).toBe("Closing paragraph.");
    expect(moveSemanticTarget(graph, next, "previous-block")?.key).toBe(
      cardTarget.key
    );
  });

  // A card whose context holds a table and a code fence: before the card was
  // checked first, the graph took the whole card for a table (or a code
  // block) because it now contains one.
  test("a question card whose context holds a table or code is still one card of parts", async () => {
    const {
      buildSemanticTargetGraph,
      resolveSemanticTargetAtPoint,
      getSemanticTargetChildren,
    } = must(targeting, "targeting");
    const el = await mount(
      `:::question\nSet the numbers?\n\n| Limit | Proposed |\n| --- | --- |\n| Agents | 3 |\n\n\`\`\`sh\nrun it\n\`\`\`\n\n- [ ] OK\n- [ ] Change\n:::\n\nAfter.\n`
    );
    const card = must(
      el.querySelector<HTMLElement>("fieldset.question-block"),
      "question card"
    );
    // The context's blocks carry no block id of their own.
    expect(card.querySelectorAll("[data-block-id]").length).toBe(0);
    const graph = buildSemanticTargetGraph(el);
    const cardTarget = must(
      graph.byKey.get(`${card.dataset.blockId}:block`),
      "cardTarget"
    );
    expect(cardTarget.element).toBe(card);
    expect(graph.byKey.has(`${card.dataset.blockId}:table`)).toBe(false);
    expect(graph.byKey.has(`${card.dataset.blockId}:code`)).toBe(false);
    const context = must(
      card.querySelector<HTMLElement>('[data-question-part="context"]'),
      "context"
    );
    expect(
      getSemanticTargetChildren(graph, cardTarget).map((t) => t.element)
    ).toContain(context);
    // A table cell and a code line in the context resolve to the context part.
    const cell = must(card.querySelector<HTMLElement>("td"), "cell");
    expect(
      resolveSemanticTargetAtPoint(graph, cell, { clientX: 0, clientY: 0 })
        ?.element
    ).toBe(context);
    expect(
      resolveSemanticTargetAtPoint(
        graph,
        must(card.querySelector<HTMLElement>("pre code"), "pre code")
      )?.element
    ).toBe(context);
  });
});
