/**
 * `:::question` blocks rendered as answer cards, driven the way a host drives
 * them: answers live in the annotation list (`upsertQuestionAnswerAnnotation`)
 * and the block is re-rendered from it.
 *
 * What regresses if this fails: a pick does not reach the annotation (so the
 * answer never exports), an edit leaves a stale annotation behind, a drag
 * across option text picks the option instead of only selecting text, or an
 * unparseable block stops falling back to the plain callout.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { afterEach, describe, expect, test } from "bun:test";

import { indexQuestionBlocks } from "@plannotator/core/question-block";
import type { QuestionAnswer } from "@plannotator/core/question-block";
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../../test-setup/act";
import { valueSetter, at, must } from "../../test-setup/assert";
import type { Annotation } from "../../types";
import { exportAnnotations, parseMarkdownToBlocks } from "../../utils/parser";
import {
  buildQuestionPanelRows,
  collectQuestionAnswers,
  upsertQuestionAnswerAnnotation,
} from "../../utils/question-answers";
import { BlockRenderer } from "../block-renderer";
import type { QuestionBlockProps } from "./question-block";

const emptyInitial: never[] = [];
const hasDom = typeof document !== "undefined";

const DOC = `# Plan

:::question
Where should losing conflict versions be kept?

Last-write-wins drops the loser.

- [ ] Local only — cheap
- [ ] Server-side per user
- [ ] Nowhere

Recommended: Local only
:::

:::question-multi
Which indicators ship?

- [ ] Dot
- [ ] Banner
- [ ] Toasts

Recommended: Dot, Banner
:::

:::question-text
Describe the manual test.

Recommended: Two phones, one offline.
:::

:::question
Transport?

- [x] REST
- [ ] WebSocket
:::

:::question
- [ ] a block with no prompt is not a question
:::
`;

let latest: Annotation[] = [];

const Harness = ({
  markdown,
  readOnly = false,
  initial = emptyInitial,
  statusLabel,
}: {
  markdown: string;
  readOnly?: boolean;
  initial?: Annotation[];
  statusLabel?: QuestionBlockProps["statusLabel"];
}) => {
  const blocks = parseMarkdownToBlocks(markdown);
  const index = indexQuestionBlocks(blocks);
  const [annotations, setAnnotations] = useState<Annotation[]>(initial);
  React.useLayoutEffect(() => {
    latest = annotations;
  });
  const answers = collectQuestionAnswers(annotations);
  const onAnswer = (
    blockId: string,
    answer: QuestionAnswer | null,
    key: string
  ) => {
    setAnnotations((current) =>
      upsertQuestionAnswerAnnotation(current, blockId, answer, key)
    );
  };
  return (
    <div>
      {blocks.map((block) => {
        const question = index.find((q) => q.blockId === block.id);
        return (
          <BlockRenderer
            key={block.id}
            block={block}
            question={question}
            questionTotal={index.length}
            questionAnswer={
              question ? answers.get(question.question.key) : undefined
            }
            onAnswerQuestion={readOnly ? undefined : onAnswer}
            questionStatusLabel={statusLabel}
          />
        );
      })}
    </div>
  );
};

let root: Root | null = null;
let host: HTMLDivElement | null = null;

const mount = async (node: React.ReactElement) => {
  host = document.createElement("div");
  document.body.append(host);
  const nextRoot = createRoot(host);
  root = nextRoot;
  await actAndFlush(() => {
    nextRoot.render(node);
  });
  return host;
};

afterEach(async () => {
  if (root) {
    const activeRoot = root;
    await actAndFlush(() => {
      activeRoot.unmount();
    });
  }
  host?.remove();
  root = null;
  host = null;
  latest = [];
  window.getSelection()?.removeAllRanges();
});

const cards = (el: HTMLElement) => [
  ...el.querySelectorAll<HTMLFieldSetElement>("fieldset[data-question-key]"),
];
const cardAt = (el: HTMLElement, n: number) => at(cards(el), n, `card[${n}]`);
const answerOf = (n: number): QuestionAnswer | undefined => {
  const key = at(cards(must(host, "host")), n).dataset.questionKey;
  return latest.find((a) => a.questionAnswer?.key === key)?.questionAnswer;
};
const button = (card: HTMLElement | undefined, label: string) =>
  [...must(card, "card").querySelectorAll("button")].find(
    (b) => b.textContent === label
  );
const rowText = (card: HTMLElement | undefined, label: string) =>
  must(
    must(
      [...must(card, "card").querySelectorAll("label")].find((l) =>
        l.textContent?.includes(label)
      ),
      `label "${label}"`
    ).querySelector("span"),
    `span for "${label}"`
  );

const click = async (el: Element | null | undefined) => {
  const target = must(el, "click target");
  if (!(target instanceof HTMLElement)) {
    throw new TypeError("Expected HTMLElement click target");
  }
  await actAndFlush(() => {
    target.click();
  });
};

const type = async (
  el: HTMLInputElement | HTMLTextAreaElement | null | undefined,
  value: string
) => {
  const target = must(el, "input target");
  const proto =
    target instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = must(
    valueSetter(Object.getOwnPropertyDescriptor(proto, "value")),
    "value setter"
  );
  await actAndFlush(() => {
    setter.call(target, value);
    target.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const otherOption = (el: HTMLElement) =>
  cardAt(el, 0).querySelector<HTMLInputElement>(
    'input[aria-label^="Other answer"]'
  );

describe("QuestionBlock", () => {
  test.skipIf(!hasDom)(
    "renders every parseable question as a numbered card and an unparseable one as the callout",
    async () => {
      const el = await mount(<Harness markdown={DOC} />);
      expect(cards(el).map((c) => c.dataset.questionStatus)).toEqual([
        "open",
        "open",
        "open",
        "settled",
      ]);
      expect(cardAt(el, 0).textContent).toContain("Question 1 of 4");
      // The block with no prompt keeps today's directive rendering.
      const callout = must(
        el.querySelector('[data-directive-kind="question"]:not(fieldset)'),
        "callout"
      );
      expect(callout.textContent).toContain(
        "a block with no prompt is not a question"
      );
    }
  );

  test.skipIf(!hasDom)(
    "single choice: a pick writes one answer annotation, a second pick replaces it",
    async () => {
      const el = await mount(<Harness markdown={DOC} />);
      await click(rowText(cardAt(el, 0), "Server-side"));
      expect(answerOf(0)?.selected).toEqual(["Server-side per user"]);
      await click(rowText(cardAt(el, 0), "Nowhere"));
      expect(latest.filter((a) => a.questionAnswer)).toHaveLength(1);
      expect(answerOf(0)?.selected).toEqual(["Nowhere"]);
      expect(at(latest, 0).id).toBe(
        `ann-question-${cardAt(el, 0).dataset.questionKey}`
      );
      expect(at(latest, 0).text).toBe("Answer: Nowhere");
      expect(cardAt(el, 0).dataset.questionStatus).toBe("answered");
    }
  );

  // The owner's 0.28.17 report: a choice longer than 200 characters was cut
  // to 200 when the answer was read back, so it never showed as picked here
  // and the Inbox refused it as "not one of the question's choices".
  const LONG_CHOICE =
    "Spike first. Find out what the sign-in grants (a Claude subscription paying for turns the platform runs?) and whether Anthropic allows it for a third-party product; the placeholder stays off the product until both answers are in";
  const cases = [
    ["no separator", LONG_CHOICE],
    ["a ' — ' why", `${LONG_CHOICE} — keeps it reversible`],
    ["a ' - ' why", `${LONG_CHOICE} - keeps it reversible`],
  ] as const;
  const registerCase = (form: string, line: string) => {
    test.skipIf(!hasDom)(
      `a choice longer than 200 characters (${form}) is saved, shown and exported whole`,
      async () => {
        const el = await mount(
          <Harness
            markdown={`:::question\nWhich way first?\n\n- [ ] ${line}\n- [ ] Ship it now\n:::\n`}
          />
        );
        await click(rowText(cardAt(el, 0), "Spike first."));
        expect(answerOf(0)?.selected).toEqual([LONG_CHOICE]);
        expect(cardAt(el, 0).dataset.questionStatus).toBe("answered");
        expect(
          cardAt(el, 0).querySelectorAll<HTMLInputElement>(
            'input[type="radio"]:checked'
          )
        ).toHaveLength(1);
        expect(at(latest, 0).text).toBe(`Answer: ${LONG_CHOICE}`);
      }
    );
  };
  for (const [form, line] of cases) {
    registerCase(form, line);
  }

  test.skipIf(!hasDom)(
    'multi choice keeps document order; "Other…" rides along; clearing everything removes the annotation',
    async () => {
      const el = await mount(<Harness markdown={DOC} />);
      const card = () => cardAt(el, 1);
      await click(rowText(card(), "Toasts"));
      await click(rowText(card(), "Dot"));
      expect(answerOf(1)?.selected).toEqual(["Dot", "Toasts"]);
      await type(
        card().querySelector<HTMLInputElement>('input[type="text"]'),
        "A sound"
      );
      expect(answerOf(1)).toMatchObject({
        selected: ["Dot", "Toasts"],
        other: "A sound",
      });
      await click(rowText(card(), "Toasts"));
      await click(rowText(card(), "Dot"));
      await type(
        card().querySelector<HTMLInputElement>('input[type="text"]'),
        ""
      );
      expect(latest).toEqual([]);
    }
  );

  test.skipIf(!hasDom)(
    '"Other…" on a single question replaces the picked choice',
    async () => {
      const el = await mount(<Harness markdown={DOC} />);
      await click(rowText(cardAt(el, 0), "Nowhere"));
      await type(
        cardAt(el, 0).querySelector<HTMLInputElement>('input[type="text"]'),
        "In the debug menu"
      );
      expect(answerOf(0)).toMatchObject({
        selected: [],
        other: "In the debug menu",
      });
      expect(
        cardAt(el, 0).querySelectorAll<HTMLInputElement>(
          'input[type="radio"]:checked'
        )
      ).toHaveLength(0);
    }
  );

  test.skipIf(!hasDom)(
    "Accept recommended fills the recommended choices, or the suggested text, and then goes away",
    async () => {
      const el = await mount(<Harness markdown={DOC} />);
      await click(button(cardAt(el, 1), "Accept recommended"));
      expect(answerOf(1)?.selected).toEqual(["Dot", "Banner"]);
      expect(button(cardAt(el, 1), "Accept recommended")).toBeUndefined();

      await click(button(cardAt(el, 2), "Use"));
      expect(answerOf(2)?.text).toBe("Two phones, one offline.");
      // A settled question has no Accept recommended.
      expect(button(cardAt(el, 3), "Accept recommended")).toBeUndefined();
    }
  );

  test.skipIf(!hasDom)(
    "Skip clears the answer but keeps a note; Unskip restores an open question",
    async () => {
      const el = await mount(<Harness markdown={DOC} />);
      const card = () => cardAt(el, 0);
      await click(rowText(card(), "Nowhere"));
      await click(button(card(), "Add note"));
      await type(
        card().querySelector<HTMLTextAreaElement>("textarea"),
        "not sure yet"
      );
      await click(button(card(), "Skip"));
      expect(answerOf(0)).toMatchObject({
        selected: [],
        skipped: true,
        note: "not sure yet",
      });
      expect(card().dataset.questionStatus).toBe("skipped");
      await click(button(card(), "Unskip"));
      expect(answerOf(0)).toMatchObject({ selected: [], note: "not sure yet" });
      expect(answerOf(0)?.skipped).toBeUndefined();
    }
  );

  test.skipIf(!hasDom)(
    "free text writes the answer; emptying it removes the annotation",
    async () => {
      const el = await mount(<Harness markdown={DOC} />);
      const box = () =>
        cardAt(el, 2).querySelector<HTMLTextAreaElement>("textarea");
      await type(box(), "Two phones");
      expect(answerOf(2)?.text).toBe("Two phones");
      await type(box(), "");
      expect(latest).toEqual([]);
    }
  );

  test.skipIf(!hasDom)(
    "a settled [x] choice renders picked; changing it becomes an answer",
    async () => {
      const el = await mount(<Harness markdown={DOC} />);
      const card = () => cardAt(el, 3);
      expect(
        card()
          .querySelector<HTMLInputElement>('input[type="radio"]:checked')
          ?.closest("label")?.textContent
      ).toContain("REST");
      expect(latest).toEqual([]);
      await click(rowText(card(), "WebSocket"));
      expect(answerOf(3)?.selected).toEqual(["WebSocket"]);
    }
  );

  test.skipIf(!hasDom)(
    "a note on a settled question keeps the settled choice drawn",
    async () => {
      const el = await mount(<Harness markdown={DOC} />);
      const card = () => cardAt(el, 3);
      await click(button(card(), "Add note"));
      await type(card().querySelector("textarea"), "fine as is");
      expect(answerOf(3)?.note).toBe("fine as is");
      expect(card().dataset.questionStatus).toBe("settled");
      expect(
        card()
          .querySelector<HTMLInputElement>('input[type="radio"]:checked')
          ?.closest("label")?.textContent
      ).toContain("REST");
    }
  );

  test.skipIf(!hasDom)(
    "a drag across option text, or a click that ends with text selected, does not pick",
    async () => {
      const el = await mount(<Harness markdown={DOC} />);
      const text = rowText(cardAt(el, 0), "Server-side");
      await actAndFlush(() => {
        text.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            clientX: 10,
            clientY: 10,
            pointerType: "mouse",
          })
        );
        text.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            clientX: 60,
            clientY: 11,
          })
        );
      });
      expect(latest).toEqual([]);

      const range = document.createRange();
      range.selectNodeContents(text);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      await actAndFlush(() => {
        text.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            clientX: 10,
            clientY: 10,
            pointerType: "mouse",
          })
        );
        text.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            clientX: 10,
            clientY: 10,
          })
        );
      });
      expect(latest).toEqual([]);
      expect(cardAt(el, 0).querySelectorAll("input:checked")).toHaveLength(0);

      // A still click with nothing selected is a pick.
      window.getSelection()?.removeAllRanges();
      await actAndFlush(() => {
        text.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            clientX: 10,
            clientY: 10,
            pointerType: "mouse",
          })
        );
        text.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            clientX: 11,
            clientY: 10,
          })
        );
      });
      expect(answerOf(0)?.selected).toEqual(["Server-side per user"]);
    }
  );

  test.skipIf(!hasDom)(
    "question and option text stay annotatable; the chrome is excluded",
    async () => {
      const el = await mount(<Harness markdown={DOC} />);
      const card = cardAt(el, 0);
      const prompt = must(
        card.querySelector(`#${card.getAttribute("aria-labelledby")}`),
        "prompt"
      );
      expect(
        prompt.closest(
          ".annotation-exclude, .select-none, [data-pinpoint-ignore]"
        )
      ).toBeNull();
      expect(
        rowText(card, "Server-side").closest(
          ".annotation-exclude, .select-none, [data-pinpoint-ignore]"
        )
      ).toBeNull();
      for (const chrome of card.querySelectorAll("button")) {
        expect(chrome.closest(".annotation-exclude")).not.toBeNull();
      }
    }
  );

  test.skipIf(!hasDom)(
    "without a handler the block is read-only but still shows a stored answer",
    async () => {
      const q = at(indexQuestionBlocks(parseMarkdownToBlocks(DOC)), 0);
      const stored = upsertQuestionAnswerAnnotation(
        [],
        q.blockId,
        {
          v: 1,
          key: q.question.key,
          kind: "single",
          prompt: q.question.prompt,
          selected: ["Nowhere"],
          note: "keep it simple",
        },
        q.question.key
      );
      const el = await mount(
        <Harness markdown={DOC} readOnly initial={stored} />
      );
      const card = cardAt(el, 0);
      // Each control is disabled (not the fieldset, so host footer actions stay live).
      const controls = card.querySelectorAll<
        HTMLInputElement | HTMLTextAreaElement
      >("input, textarea");
      expect(controls.length).toBeGreaterThan(0);
      for (const control of controls) {
        expect(control.disabled).toBe(true);
      }
      expect(button(card, "Skip")).toBeUndefined();
      expect(
        card.querySelector<HTMLInputElement>("input:checked")?.closest("label")
          ?.textContent
      ).toContain("Nowhere");
      expect(card.querySelector("textarea")?.value).toBe("keep it simple");
    }
  );

  // The owner's report: a table in a question's context rendered as one
  // paragraph of pipes. The context goes through the document's own block
  // renderers now.
  test.skipIf(!hasDom)(
    "the context renders block markdown with the document renderers",
    async () => {
      const markdown = [
        ":::question-text",
        "**5. Set the numbers.**",
        "",
        "Each of these is a cap; the numbers are **my** proposals.",
        "",
        "| Limit | Proposed |",
        "| --- | --- |",
        "| Agents at once | 3 |",
        "| Longest run | 60 minutes |",
        "",
        "- first point",
        "  that wraps",
        "- second point",
        "",
        "```sh",
        'echo  "kept  spacing"',
        "```",
        "",
        "> quoted",
        ":::",
      ].join("\n");
      const el = await mount(<Harness markdown={markdown} />);
      const context = must(
        cardAt(el, 0).querySelector<HTMLElement>(
          '[data-question-part="context"]'
        ),
        "context"
      );
      const rows = [...context.querySelectorAll("table tr")].map((tr) =>
        [...tr.querySelectorAll("th, td")].map((c) => c.textContent)
      );
      expect(rows).toEqual([
        ["Limit", "Proposed"],
        ["Agents at once", "3"],
        ["Longest run", "60 minutes"],
      ]);
      expect(context.textContent).not.toContain("|");
      expect(context.querySelector("strong")?.textContent).toBe("my");
      // List items as the document draws them, the wrapped line kept in its item.
      const items = [
        ...context.querySelectorAll("[data-question-context-list] > div"),
      ].map((d) => d.textContent?.trim());
      expect(items).toEqual(["•first point\nthat wraps", "•second point"]);
      expect(context.querySelector("pre code")?.textContent).toBe(
        'echo  "kept  spacing"'
      );
      expect(context.querySelector("blockquote")?.textContent).toBe("quoted");
      // Nothing inside the card claims a block id of its own.
      expect(context.querySelectorAll("[data-block-id]").length).toBe(0);
      expect(cardAt(el, 0).getAttribute("aria-describedby")).toBe(context.id);
    }
  );

  // 0.28.2 pre-tag smoke: an answer saved on 0.28.1 quotes the bullet's first
  // line, which was its label then. It restored as "Answered" with nothing
  // picked.
  test.skipIf(!hasDom)(
    "an answer saved under a 0.28.1 label restores picked, exports, and re-saves with the current label",
    async () => {
      const markdown = [
        ":::question",
        "**4. How does a Cloudflare-run agent show in the Machines tab?**",
        "",
        "Two ways to name it:",
        "",
        '- **One per session:** "ramos · cloud-3", "ramos · cloud-4". Each agent shows',
        "  as its own machine in the Machines tab.",
        '- **One per person:** "ramos · cloud", shared by all your cloud agents. A',
        "  short Machines tab.",
        "",
        "**Recommendation:** one per session.",
        ":::",
      ].join("\n");
      const blocks = parseMarkdownToBlocks(markdown);
      const q = at(indexQuestionBlocks(blocks), 0);
      const oldLabel =
        '**One per session:** "ramos · cloud-3", "ramos · cloud-4". Each agent shows';
      const stored = upsertQuestionAnswerAnnotation(
        [],
        q.blockId,
        {
          v: 1,
          key: q.question.key,
          kind: "single",
          prompt: q.question.prompt,
          selected: [oldLabel],
        },
        q.question.key
      );
      const el = await mount(<Harness markdown={markdown} initial={stored} />);
      const card = cardAt(el, 0);
      expect(card.dataset.questionStatus).toBe("answered");
      expect(
        card.querySelector<HTMLInputElement>("input:checked")?.closest("label")
          ?.textContent
      ).toContain("One per session");

      // Untouched, it exports under the current label, as the recommendation.
      expect(exportAnnotations(blocks, latest)).toContain(
        "Answer: One per session (your recommendation)"
      );
      // The panel row reads the current label too.
      expect(at(buildQuestionPanelRows(blocks, latest), 0).answerText).toBe(
        "One per session"
      );

      // Changing the answer stores current labels only.
      await click(rowText(card, "One per person"));
      expect(answerOf(0)?.selected).toEqual(["One per person"]);
      await click(rowText(card, "One per session"));
      expect(answerOf(0)?.selected).toEqual(["One per session"]);
    }
  );

  // Rows 37 and 38 of the Inbox stress test (the same cards in plan review and annotate).
  const UNMATCHED = [
    ":::question",
    "Which store backs the cache?",
    "",
    "- [ ] Redis",
    "- [ ] Memcached",
    "",
    "Recommended: SQLite on the box",
    ":::",
  ].join("\n");

  test.skipIf(!hasDom)(
    "a choice question whose recommendation names none of its choices shows it, and Use fills Other",
    async () => {
      const el = await mount(<Harness markdown={UNMATCHED} />);
      const card = cardAt(el, 0);
      const line = must(
        card.querySelector<HTMLElement>("[data-question-suggested]"),
        "suggested line"
      );
      expect(line.textContent).toContain("SQLite on the box");
      expect(card.getAttribute("aria-describedby")?.split(" ")).toContain(
        line.id
      );
      await click(button(card, "Use"));
      expect(answerOf(0)).toMatchObject({
        selected: [],
        other: "SQLite on the box",
      });
      // Answered, the line goes (as a text question's does).
      expect(
        cardAt(el, 0).querySelector("[data-question-suggested]")
      ).toBeNull();
    }
  );

  test.skipIf(!hasDom)(
    "a read-only card draws the Other row only when the answer used it",
    async () => {
      const q = at(indexQuestionBlocks(parseMarkdownToBlocks(UNMATCHED)), 0);
      const answer = (extra: Partial<QuestionAnswer>) =>
        upsertQuestionAnswerAnnotation(
          [],
          q.blockId,
          {
            v: 1,
            key: q.question.key,
            kind: "single",
            prompt: q.question.prompt,
            selected: [],
            ...extra,
          },
          q.question.key
        );

      let el = await mount(
        <Harness
          markdown={UNMATCHED}
          readOnly
          initial={answer({ selected: ["Redis"] })}
        />
      );
      expect(otherOption(el)).toBeNull();
      const firstRoot = must(root, "root");
      await actAndFlush(() => {
        firstRoot.unmount();
      });
      must(host, "host").remove();

      el = await mount(
        <Harness
          markdown={UNMATCHED}
          readOnly
          initial={answer({ other: "Postgres" })}
        />
      );
      expect(otherOption(el)?.value).toBe("Postgres");
      const secondRoot = must(root, "root");
      await actAndFlush(() => {
        secondRoot.unmount();
      });
      must(host, "host").remove();

      // An editable card keeps the row to type into.
      el = await mount(<Harness markdown={UNMATCHED} />);
      expect(otherOption(el)).not.toBeNull();
    }
  );

  test.skipIf(!hasDom)(
    "a host status label replaces the card status tag; undefined keeps the card own",
    async () => {
      const el = await mount(
        <Harness
          markdown={DOC}
          statusLabel={(question, status) =>
            question.number === 1 && status === "answered"
              ? { label: "host-label-sentinel", tone: "open" }
              : undefined
          }
        />
      );
      await click(rowText(cardAt(el, 0), "Nowhere"));
      await click(rowText(cardAt(el, 1), "Dot"));
      expect(cardAt(el, 0).textContent).toContain("host-label-sentinel");
      expect(cardAt(el, 0).textContent).not.toContain("Answered");
      expect(cardAt(el, 1).textContent).toContain("Answered");
    }
  );
});
