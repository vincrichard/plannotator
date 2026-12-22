/**
 * Folding a thread as the window draws it (design record, not in this repo;
 * variant "Land"): which messages fold to one line and which stay open, what a
 * folded line says, the middle fold of a long read run, where the thread
 * opens, the "↓ N new" pill, the keys, and how long "New" lasts. happy-dom
 * has no layout, so where a test needs positions it gives the elements some.
 * The real browser proof is tests/e2e/inbox-thread-folding.spec.ts.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from the test.yml DOM list.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";

import { parseInboxQuestionBlocks } from "@plannotator/core/inbox-questions";
import type {
  InboxAuthor,
  InboxMessageWire,
  InboxProject,
  InboxQuestion,
  InboxThread,
} from "@plannotator/core/inbox-types";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { pause } from "./testing/act";
import { attachmentWith } from "./testing/fixtures";
import {
  NoDom,
  find,
  findAs,
  focused,
  hasDom,
  must,
  mustHtml,
  setFieldValue,
  stubFetch,
  stubProperty,
  urlOf,
} from "./testing/helpers";
import type { SizeWatch } from "./testing/size-observer";
import { sizeObserver } from "./testing/size-observer";

// Viewer pulls in web-highlighter, which reads `window` at module-eval time.
const threadModule = hasDom ? await import("./components/thread") : null;
const ThreadPane = threadModule?.ThreadPane ?? NoDom;

const PROJECT: InboxProject = {
  id: "prj_1",
  key: "docs-site-abcdef",
  name: "docs-site",
  root: "/work/docs-site",
  created_at: "2026-10-10T09:00:00.000Z",
};
const AGENT: InboxAuthor = {
  kind: "agent",
  host: "claude-code",
  session: "ses_a",
  name: "Claude Code",
};
const PERSON: InboxAuthor = { kind: "person" };
const ROOT = "msg_A1";

const ASK = [
  "I looked at three ways to add search to the docs site.",
  "",
  ":::question",
  "Which search index should the docs site use?",
  "",
  "- [ ] Pagefind",
  "- [ ] Orama",
  ":::",
  "",
  ":::question-multi",
  "Which sections go in the index?",
  "",
  "- [ ] Guides",
  "- [ ] API reference",
  ":::",
].join("\n");

const ONE_OPEN = [
  "Pagefind is wired in. Here is the plan.",
  "",
  ":::question",
  "Which shortcut opens search?",
  "",
  "- [ ] / and Cmd K",
  "- [ ] Cmd K only",
  ":::",
].join("\n");

const LATEST = [
  "CI is green. The index is **1.8 MB**.",
  "",
  ":::question",
  "When should the search index build?",
  "",
  "- [ ] On main and release tags",
  "- [ ] On every deploy",
  ":::",
].join("\n");

/** The answers section the store writes into a reply (core's composeInboxReplyBody). */
const ANSWERS_SECTION =
  "## Answers to your questions\n\n1. **Which search index should the docs site use?** Pagefind\n2. **Which sections go in the index?** Guides, API reference";

const questionsOf = (messageId: string, body: string): InboxQuestion[] =>
  parseInboxQuestionBlocks(body).map((q) => ({
    key: q.key,
    position: q.position,
    kind: q.kind,
    prompt: q.prompt,
    context: q.parsed.context,
    choices: q.parsed.choices,
    recommendation: null,
    suggested_text: null,
    decision_on_answer: false,
    stopped: q.stopped,
    holds_up: q.holds_up,
    asked_by_agent_id: "ses_a",
    orphaned: false,
    state: "open",
    answer: null,
    revision: 0,
    sent_revision: 0,
    picked_by: null,
    picked_at: null,
    sent_reply_id: null,
    decision_id: null,
    message_id: messageId,
    decision_recording: false,
    decision_draft: null,
    superseded_by: null,
  }));

const sentAs = (
  q: InboxQuestion,
  selected: string[],
  replyId: string
): InboxQuestion => ({
  ...q,
  state: "sent",
  revision: 1,
  sent_revision: 1,
  sent_reply_id: replyId,
  answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected },
});

const message = (
  id: string,
  author: InboxAuthor,
  seq: number,
  body: string,
  extra: Partial<InboxMessageWire> = {}
): InboxMessageWire => ({
  id,
  project_id: PROJECT.id,
  thread_id: ROOT,
  reply_to: id === ROOT ? null : ROOT,
  author,
  subject: id === ROOT ? "Search for the docs site" : null,
  body,
  created_at: `2026-10-10T${String(9 + Math.floor(seq / 2)).padStart(2, "0")}:${String((seq * 7) % 60).padStart(2, "0")}:00.000Z`,
  resolved_at: null,
  idempotency_key: null,
  seq,
  ...(author.kind === "person" ? { sent_annotations: 0 } : {}),
  ...extra,
});

const questionAt = (
  questions: readonly InboxQuestion[],
  index: number
): InboxQuestion => {
  const q = questions[index];
  if (!q) {
    throw new Error(`Expected question at index ${index}`);
  }
  return q;
};

const messageAt = (thread: InboxThread, index: number): InboxMessageWire => {
  const m = thread.messages[index];
  if (!m) {
    throw new Error(`Expected message at index ${index}`);
  }
  return m;
};

/**
 * Seven messages: two questions answered, a reply, a plan with a file and an
 * answered question, a reply with two annotations, a plain note, the person's
 * last reply (read by the agent), and one message after the person's look.
 */
const seven = (options: { lookAt?: number } = {}): InboxThread => {
  const rootQs = questionsOf(ROOT, ASK);
  const index = questionAt(rootQs, 0);
  const sections = questionAt(rootQs, 1);
  const shortcut = questionAt(questionsOf("msg_A2", ONE_OPEN), 0);
  const messages = [
    message(ROOT, AGENT, 2, ASK, {
      questions: [
        sentAs(index, ["Pagefind"], "msg_P1"),
        sentAs(sections, ["Guides", "API reference"], "msg_P1"),
      ],
      person_seen_seq: options.lookAt ?? 11,
      agent_checked_seq: 13,
    }),
    message(
      "msg_P1",
      PERSON,
      5,
      `Answered 2 questions.\n\nPagefind is fine. Keep the blog out for now.\n\n${ANSWERS_SECTION}`
    ),
    message("msg_A2", AGENT, 7, ONE_OPEN, {
      questions: [sentAs(shortcut, ["/ and Cmd K"], "msg_P2")],
      attachments: [
        attachmentWith({
          id: "att_1",
          name: "plan.md",
          path: "/work/docs-site/plan.md",
          named_path: null,
          kind: "markdown",
          sent_sha256: "0".repeat(64),
          size: 10,
          sent_at: "2026-10-10T12:00:00.000Z",
          sent_mtime: "2026-10-10T12:00:00.000Z",
        }),
      ],
    }),
    message(
      "msg_P2",
      PERSON,
      9,
      "Answered 1 question. The plan is close. Two notes on the file.",
      { sent_annotations: 2 }
    ),
    message(
      "msg_A3",
      AGENT,
      11,
      "Both notes are in: **results** show the [section path](https://example.com). Ready for a read."
    ),
    message(
      "msg_P3",
      PERSON,
      13,
      'Read it, looks good. One thing: an empty result says only "No results".'
    ),
    message("msg_A4", AGENT, 15, LATEST, {
      questions: questionsOf("msg_A4", LATEST),
    }),
  ];
  return {
    thread_id: ROOT,
    project: PROJECT,
    subject: "Search for the docs site",
    thread_name: null,
    resolved_at: null,
    messages,
  };
};

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
const restore: (() => void)[] = [];

beforeEach(() => {
  if (!hasDom) {
    return;
  }
  savedFetch = globalThis.fetch;
  globalThis.fetch = stubFetch(
    (input: RequestInfo | URL, init?: RequestInit) => {
      const path = urlOf(input);
      if (init?.method === "POST") {
        return Response.json({ questions: [] });
      }
      if (path.includes("/attachments")) {
        return Response.json({
          serverSession: "s",
          attachments: [],
          annotations: [],
        });
      }
      if (path.includes("/sessions")) {
        return Response.json({ home: null, project: PROJECT, sessions: [] });
      }
      return Response.json({});
    }
  );
});

afterEach(() => {
  if (!hasDom) {
    return;
  }
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  while (restore.length > 0) {
    restore.pop()?.();
  }
});

/** Override a prototype property for this test only. */
const stub = (target: object, key: string, descriptor: PropertyDescriptor) => {
  restore.push(stubProperty(target, key, descriptor));
};

const settle = async () => {
  await pause();
};

const pane = (thread: InboxThread, lookSeq?: number | null) => (
  <div className="pn-inbox">
    <ThreadPane
      thread={thread}
      sent={null}
      onQuestions={() => {}}
      onChanged={async () => {}}
      onClose={() => {}}
      decisions={[]}
      onOpenDecisionPage={() => {}}
      file={null}
      onOpenFile={() => {}}
      onOpenGuide={() => {}}
      {...(lookSeq === undefined ? {} : { lookSeq })}
    />
  </div>
);

const render = async (thread: InboxThread, lookSeq?: number | null) => {
  host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(must(host));
    root.render(pane(thread, lookSeq));
  });
  await settle();
  return host;
};

const article = (el: HTMLElement, id: string) =>
  el.querySelector<HTMLElement>(`[data-message-article="${id}"]`);
/** Where the tests put an element: the thread's box at 0, its subject and what is new where named. */
const topOf = (el: HTMLElement, tops: { subject: number; new: number }) => {
  if (el.classList.contains("ib-pbody")) {
    return 0;
  }
  if (el.dataset.new !== undefined) {
    return tops.new;
  }
  return el.classList.contains("ib-subject") ? tops.subject : 0;
};

const lineOf = (node: HTMLElement): string => {
  if (node.dataset.middleFold !== undefined) {
    return "fold";
  }
  if (node.dataset.newDivider !== undefined) {
    return "divider";
  }
  return `${node.dataset.messageArticle}:${node.dataset.folded === undefined ? "open" : "line"}`;
};

const shown = (el: HTMLElement) =>
  [
    ...el.querySelectorAll<HTMLElement>(
      ".ib-pbody > [data-message-article], .ib-pbody > [data-middle-fold], .ib-pbody > [data-new-divider]"
    ),
  ].map(lineOf);
const holdings = (el: HTMLElement, id: string) =>
  [
    ...(article(el, id)?.querySelectorAll<HTMLElement>("[data-holding]") ?? []),
  ].map((h) => `${h.dataset.holding}=${h.textContent}`);
const focusedArticle = () =>
  focused()?.closest<HTMLElement>("[data-message-article], [data-middle-fold]");
const key = (k: string, target: EventTarget = document.body) => {
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: k,
        bubbles: true,
        cancelable: true,
      })
    );
  });
};

test.skipIf(!hasDom)(
  "read messages fold to lines; the new, the last and one holding an unsent pick stay open; the middle of the read run hides",
  async () => {
    const el = await render(seven());
    // The read run A1..P3 keeps its first and last two; the new last message is open under the divider.
    expect(shown(el)).toEqual([
      "msg_A1:line",
      "fold",
      "msg_A3:line",
      "msg_P3:line",
      "divider",
      "msg_A4:open",
    ]);
    expect(find(el, "[data-middle-fold]").textContent).toBe(
      "3 earlier messages"
    );
    expect(find(el, "[data-new-divider]").textContent).toBe(
      "New since you looked"
    );
    expect(must(article(el, "msg_A4")).dataset.new !== undefined).toBe(true);
    expect(find(must(article(el, "msg_A4")), ".ib-newtag").textContent).toBe(
      "New"
    );
    expect(find(el, "[data-thread-meta]").textContent).toContain("7 messages");
    expect(find(el, "[data-thread-meta]").textContent).toContain(
      "1 new since you looked"
    );
    expect(find(el, "[data-expand-all]").textContent).toBe("Expand all");
    // Every folded line and every open header is a button that says whether it is open.
    expect(
      find(must(article(el, "msg_A1")), "[data-fold-head]").getAttribute(
        "aria-expanded"
      )
    ).toBe("false");
    expect(
      find(must(article(el, "msg_A4")), "[data-fold-head]").getAttribute(
        "aria-expanded"
      )
    ).toBe("true");

    // A message holding a pick not sent stays open though it was read and is not the last.
    const thread = seven();
    const a3 = messageAt(thread, 4);
    const q = questionAt(questionsOf("msg_A3", ONE_OPEN), 0);
    thread.messages[4] = {
      ...a3,
      body: ONE_OPEN,
      questions: [
        {
          ...q,
          message_id: "msg_A3",
          state: "picked",
          answer: {
            v: 1,
            key: q.key,
            kind: q.kind,
            prompt: q.prompt,
            selected: ["Cmd K only"],
          },
          picked_at: "2026-10-10T13:00:00.000Z",
        },
      ],
    };
    act(() => {
      must(root).unmount();
    });
    must(host).remove();
    const again = await render(thread);
    // The read run before it is four long now: the first and last two stay, one message hides.
    expect(shown(again)).toEqual([
      "msg_A1:line",
      "fold",
      "msg_A2:line",
      "msg_P2:line",
      "msg_A3:open",
      "msg_P3:line",
      "divider",
      "msg_A4:open",
    ]);
    expect(find(again, "[data-middle-fold]").textContent).toBe(
      "1 earlier message"
    );
    // Folded by hand, its line says the pick is not sent.
    act(() => {
      findAs(
        must(article(again, "msg_A3")),
        "[data-fold-head]",
        HTMLButtonElement
      ).click();
    });
    expect(holdings(again, "msg_A3")).toEqual(["picks=1 pick, not sent"]);
  }
);

test.skipIf(!hasDom)(
  "a folded line's snippet is the person's answers when every question is answered, else the message's first words; and it says what the message holds",
  async () => {
    const el = await render(seven());
    act(() => {
      findAs(el, "[data-middle-fold] button", HTMLButtonElement).click();
    });
    const snippet = (id: string) =>
      find(must(article(el, id)), "[data-snippet]");
    expect(snippet("msg_A1").dataset.snippet).toBe("answers");
    // A prompt over 40 characters is cut at a word, so the answer stays on the line; the whole prompt is the title.
    expect(snippet("msg_A1").textContent).toBe(
      "Which search index should the docs site… → Pagefind · Which sections go in the index → Guides, API reference"
    );
    expect(snippet("msg_A1").getAttribute("title")).toBe(
      "Which search index should the docs site use: Pagefind; Which sections go in the index: Guides, API reference"
    );
    expect(snippet("msg_A3").dataset.snippet).toBe("words");
    // Markdown marks gone, link text kept.
    expect(snippet("msg_A3").textContent).toBe(
      "Both notes are in: results show the section path. Ready for a read."
    );
    // A reply: the person's own words, without the store's "Answered 2 questions." and the answers section.
    expect(snippet("msg_P1").textContent).toBe(
      "Pagefind is fine. Keep the blog out for now."
    );
    expect(holdings(el, "msg_A1")).toEqual(["answered=2 answered"]);
    expect(holdings(el, "msg_A2")).toEqual(["answered=1 answered", "files=1"]);
    expect(holdings(el, "msg_P2")).toEqual([
      "annotations=2",
      "delivered=Delivered",
    ]);
    expect(holdings(el, "msg_P3")).toEqual(["delivered=Delivered"]);
    // The line's label reads the sender, the time, what it holds and the snippet.
    expect(
      find(must(article(el, "msg_A1")), "[data-fold-head]").getAttribute(
        "aria-label"
      )
    ).toMatch(
      /^Claude Code, (?:[A-Z][a-z]{2} \d{1,2}, (?:\d{4}, )?)?\d{1,2}:\d{2} [AP]M\. 2 questions answered\. Which search index should the docs site use: Pagefind; Which sections go in the index: Guides, API reference$/u
    );

    // One question answered, one still open: the first words, and "1 open question".
    const thread = seven();
    const rootQs = questionsOf(ROOT, ASK);
    const index = questionAt(rootQs, 0);
    const sections = questionAt(rootQs, 1);
    thread.messages[0] = {
      ...messageAt(thread, 0),
      questions: [sentAs(index, ["Pagefind"], "msg_P1"), sections],
    };
    act(() => {
      must(root).render(pane(thread));
    });
    expect(snippet("msg_A1").dataset.snippet).toBe("words");
    expect(snippet("msg_A1").textContent).toBe(
      "I looked at three ways to add search to the docs site."
    );
    expect(holdings(el, "msg_A1")).toEqual(["open=1 open question"]);
  }
);

test.skipIf(!hasDom)(
  "the middle fold opens to lines and focuses the first; Expand all opens everything; Fold all goes back to lines, keeping the last open",
  async () => {
    const el = await render(seven());
    act(() => {
      findAs(el, "[data-middle-fold] button", HTMLButtonElement).click();
    });
    expect(shown(el)).toEqual([
      "msg_A1:line",
      "msg_P1:line",
      "msg_A2:line",
      "msg_P2:line",
      "msg_A3:line",
      "msg_P3:line",
      "divider",
      "msg_A4:open",
    ]);
    expect(focusedArticle()?.dataset.messageArticle).toBe("msg_P1");
    await settle();
    await Bun.sleep(40);
    expect(find(el, "[data-fold-live]").textContent).toBe(
      "3 earlier messages shown"
    );

    act(() => {
      findAs(el, "[data-expand-all]", HTMLButtonElement).click();
    });
    expect(shown(el)).toEqual([
      "msg_A1:open",
      "msg_P1:open",
      "msg_A2:open",
      "msg_P2:open",
      "msg_A3:open",
      "msg_P3:open",
      "divider",
      "msg_A4:open",
    ]);
    expect(find(el, "[data-expand-all]").textContent).toBe("Fold all");
    expect(
      must(article(el, "msg_A1")).querySelector('[data-message-id="msg_A1"]')
    ).not.toBeNull();

    act(() => {
      findAs(el, "[data-expand-all]", HTMLButtonElement).click();
    });
    expect(shown(el)).toEqual([
      "msg_A1:line",
      "fold",
      "msg_A3:line",
      "msg_P3:line",
      "divider",
      "msg_A4:open",
    ]);
    expect(find(el, "[data-expand-all]").textContent).toBe("Expand all");
  }
);

test.skipIf(!hasDom)(
  "opening a line keeps it where it was: the scroll moves by however much the thread above it changed",
  async () => {
    const el = await render(seven());
    const body = find(el, ".ib-pbody");
    // A layout: at a scroll of 100 the line sits at 300; opened, the thread above it grows and it would land at 340.
    stub(HTMLElement.prototype, "getBoundingClientRect", {
      value(this: HTMLElement) {
        const y =
          this.dataset.messageArticle === "msg_A3"
            ? (this.dataset.open === undefined ? 300 : 340) -
              (body.scrollTop - 100)
            : 0;
        return {
          top: y,
          bottom: y + 40,
          left: 0,
          right: 0,
          width: 0,
          height: 40,
          x: 0,
          y,
          toJSON() {},
        };
      },
    });
    body.scrollTop = 100;
    const line = findAs(
      must(article(el, "msg_A3")),
      "[data-fold-head]",
      HTMLButtonElement
    );
    act(() => {
      line.click();
    });
    // The scroll moves 40 down, so the message stays at 300.
    expect(body.scrollTop).toBe(140);
    expect(must(article(el, "msg_A3")).dataset.open !== undefined).toBe(true);
    // Focus stays on the message the person opened (its header now).
    expect(document.activeElement).toBe(
      must(article(el, "msg_A3")).querySelector("[data-fold-head]")
    );
  }
);

test.skipIf(!hasDom)(
  "the thread opens at the divider with the last read line above it; with nothing new it opens at the top",
  async () => {
    // Every top-level element of the thread is 50px under the one before it.
    stub(HTMLElement.prototype, "offsetTop", {
      get(this: HTMLElement) {
        const parent = this.parentElement;
        return parent?.classList.contains("ib-pbody") === true
          ? [...parent.children].indexOf(this) * 50
          : 0;
      },
    });
    const el = await render(seven());
    const body = find(el, ".ib-pbody");
    const divider = find(el, "[data-new-divider]");
    const above = mustHtml(divider.previousElementSibling);
    expect(above.dataset.messageArticle).toBe("msg_P3");
    expect(body.scrollTop).toBe(above.offsetTop - 6);

    act(() => {
      must(root).unmount();
    });
    must(host).remove();
    const read = await render(seven({ lookAt: 15 }));
    expect(read.querySelector("[data-new-divider]")).toBeNull();
    expect(read.querySelector(".ib-newtag")).toBeNull();
    expect(find(read, "[data-thread-meta]").textContent).not.toContain(
      "new since you looked"
    );
    expect(find(read, ".ib-pbody").scrollTop).toBe(0);
  }
);

test.skipIf(!hasDom)(
  'the "↓ 1 new" pill shows while the first new message is below the view, and goes to it',
  async () => {
    let newTop = 2000;
    stub(HTMLElement.prototype, "getBoundingClientRect", {
      value(this: HTMLElement) {
        const y = topOf(this, { subject: 20, new: newTop });
        const h = this.classList.contains("ib-pbody") ? 800 : 40;
        return {
          top: y,
          bottom: y + h,
          left: 0,
          right: 0,
          width: 0,
          height: h,
          x: 0,
          y,
          toJSON() {},
        };
      },
    });
    const scrolled: string[] = [];
    stub(HTMLElement.prototype, "scrollIntoView", {
      value(this: HTMLElement) {
        scrolled.push(
          this.dataset.newDivider === undefined
            ? (this.dataset.messageArticle ?? this.className)
            : "divider"
        );
      },
    });
    const el = await render(seven());
    const pill = findAs(el, "[data-new-pill]", HTMLButtonElement);
    expect(pill.textContent).toBe("1 new");
    expect(pill.dataset.off !== undefined).toBe(false);
    act(() => {
      pill.click();
    });
    expect(scrolled).toContain("divider");
    expect(document.activeElement).toBe(
      must(article(el, "msg_A4")).querySelector("[data-fold-head]")
    );
    // Scrolled down to it, the pill goes.
    newTop = 300;
    act(() => {
      find(el, ".ib-pbody").dispatchEvent(new Event("scroll"));
    });
    expect(pill.dataset.off !== undefined).toBe(true);
  }
);

test.skipIf(!hasDom)(
  "keys: n goes to the first new message, j and k move between messages and the fold; never while typing",
  async () => {
    const el = await render(seven());
    key("n");
    expect(focusedArticle()?.dataset.messageArticle).toBe("msg_A4");
    key("k");
    expect(focusedArticle()?.dataset.messageArticle).toBe("msg_P3");
    key("k");
    key("k");
    expect(focusedArticle()?.dataset.middleFold).toBeDefined();
    key("k");
    expect(focusedArticle()?.dataset.messageArticle).toBe("msg_A1");
    key("k");
    expect(focusedArticle()?.dataset.messageArticle).toBe("msg_A1");
    key("j");
    key("j");
    expect(focusedArticle()?.dataset.messageArticle).toBe("msg_A3");
    // In the reply box the letters are text.
    act(() => {
      must(
        [...el.querySelectorAll("button")].find(
          (b) => b.textContent?.trim() === "Reply"
        )
      ).click();
    });
    const box = find(el, "textarea");
    box.focus();
    key("n", box);
    key("j", box);
    expect(document.activeElement).toBe(box);
  }
);

test.skipIf(!hasDom)(
  '"New" lasts until the person leaves the thread: the thread read again after the look keeps the marks; reopened, nothing is new',
  async () => {
    // As the window does it: the boundary from the first read, the thread read again after /seen.
    const el = await render(seven(), 13);
    act(() => {
      must(root).render(pane(seven({ lookAt: 15 }), 13));
    });
    expect(must(article(el, "msg_A4")).dataset.new !== undefined).toBe(true);
    expect(el.querySelector("[data-new-divider]")).not.toBeNull();
    // A message that arrives while the thread is open shows open, new, at the bottom; nothing above moves.
    const grown = seven({ lookAt: 15 });
    grown.messages.push(message("msg_A5", AGENT, 17, "Merged."));
    act(() => {
      must(root).render(pane(grown, 13));
    });
    expect(shown(el)).toEqual([
      "msg_A1:line",
      "fold",
      "msg_A3:line",
      "msg_P3:line",
      "divider",
      "msg_A4:open",
      "msg_A5:open",
    ]);
    expect(must(article(el, "msg_A5")).dataset.new !== undefined).toBe(true);
    expect(find(el, "[data-thread-meta]").textContent).toContain(
      "2 new since you looked"
    );
    // Left and opened again: the boundary is read again, after the look.
    act(() => {
      must(root).unmount();
    });
    must(host).remove();
    const seenAll: InboxThread = {
      ...grown,
      messages: grown.messages.map((m, i) =>
        i === 0 ? { ...m, person_seen_seq: 17 } : m
      ),
    };
    const reopened = await render(seenAll);
    expect(
      reopened.querySelector("[data-message-article][data-new]")
    ).toBeNull();
    expect(reopened.querySelector("[data-new-pill]")).toBeNull();
  }
);

test.skipIf(!hasDom)(
  "a one-message thread looks as it always did: no fold button, no New, no meta line, no Expand all",
  async () => {
    const thread = seven();
    const one: InboxThread = {
      ...thread,
      messages: [{ ...messageAt(thread, 0), person_seen_seq: 0 }],
    };
    const el = await render(one);
    expect(el.querySelector("[data-fold-head]")).toBeNull();
    expect(el.querySelector("[data-expand-all]")).toBeNull();
    expect(el.querySelector("[data-thread-meta]")).toBeNull();
    expect(el.querySelector(".ib-newtag")).toBeNull();
    expect(el.querySelector("[data-new-pill]")).toBeNull();
    expect(find(el, ".ib-pbody").classList.contains("ib-folding")).toBe(false);
    expect(find(must(article(el, ROOT)), ".ib-who").textContent).toBe(
      "Claude Code in docs-site"
    );
  }
);

test.skipIf(!hasDom)(
  "a payload without seqs (an older Inbox) folds nothing and marks nothing new",
  async () => {
    const thread = seven();
    const old: InboxThread = {
      ...thread,
      messages: thread.messages.map(({ seq: _seq, ...rest }) => rest),
    };
    const el = await render(old);
    expect(el.querySelector("[data-folded]")).toBeNull();
    expect(el.querySelector("[data-new]")).toBeNull();
    expect(
      el.querySelectorAll<HTMLElement>("[data-message-article][data-open]")
        .length
    ).toBe(7);
  }
);

test.skipIf(!hasDom)(
  "a link to a replaced card in a folded message opens the message, then lands on the card",
  async () => {
    const thread = seven();
    const rootQs = questionsOf(ROOT, ASK);
    const index = questionAt(rootQs, 0);
    const sections = questionAt(rootQs, 1);
    const latest = questionAt(questionsOf("msg_A4", LATEST), 0);
    thread.messages[0] = {
      ...messageAt(thread, 0),
      questions: [
        {
          ...index,
          state: "superseded",
          superseded_by: { message_id: "msg_A4", key: latest.key },
        },
        sentAs(sections, ["Guides"], "msg_P1"),
      ],
    };
    const el = await render(thread);
    expect(must(article(el, ROOT)).dataset.folded !== undefined).toBe(true);
    const link = find(
      must(article(el, "msg_A4")),
      "[data-replaces-line] .ib-q-link"
    );
    act(() => {
      link.click();
    });
    await settle();
    await Bun.sleep(40);
    expect(must(article(el, ROOT)).dataset.open !== undefined).toBe(true);
    expect(focused()?.dataset.questionKey).toBe(index.key);
  }
);

test.skipIf(!hasDom)(
  "a reply the person sends during the visit is a look: everything above it stops being new (marks, divider, pill, meta, Fold all)",
  async () => {
    // The window's boundary from before this look: msg_A4 is new.
    const el = await render(seven(), 13);
    expect(must(article(el, "msg_A4")).dataset.new !== undefined).toBe(true);
    // The person answers it; the thread is read again with their reply at the bottom.
    const answered = seven({ lookAt: 15 });
    answered.messages.push(
      message("msg_P4", PERSON, 16, "On main and release tags.")
    );
    act(() => {
      must(root).render(pane(answered, 13));
    });
    expect(el.querySelector("[data-message-article][data-new]")).toBeNull();
    expect(el.querySelector(".ib-newtag")).toBeNull();
    expect(el.querySelector("[data-new-divider]")).toBeNull();
    expect(el.querySelector("[data-new-pill]")).toBeNull();
    expect(find(el, "[data-thread-meta]").textContent).not.toContain(
      "new since you looked"
    );
    // Folded, the lines above the reply are not drawn as unread either.
    act(() => {
      findAs(el, "[data-expand-all]", HTMLButtonElement).click();
    });
    act(() => {
      findAs(el, "[data-expand-all]", HTMLButtonElement).click();
    });
    expect(find(el, "[data-expand-all]").textContent).toBe("Expand all");
    expect(el.querySelector(".ib-fl-unread")).toBeNull();
    expect(el.querySelector(".ib-newtag")).toBeNull();
    // The agent writes again after the reply: that one is new.
    act(() => {
      must(root).render(
        pane(
          {
            ...answered,
            messages: [
              ...answered.messages,
              message("msg_A5", AGENT, 18, "Done."),
            ],
          },
          13
        )
      );
    });
    expect(
      [
        ...el.querySelectorAll<HTMLElement>("[data-message-article][data-new]"),
      ].map((a) => a.dataset.messageArticle)
    ).toEqual(["msg_A5"]);
  }
);

test.skipIf(!hasDom)(
  "a reply with no words of its own shows the answers it sent; a message that is only a question shows the question",
  async () => {
    const thread = seven();
    const only =
      ":::question\nWhich **shortcut** opens `search`?\n\n- [ ] /\n- [ ] Cmd K\n:::";
    thread.messages[1] = {
      ...messageAt(thread, 1),
      body: `Answered 2 questions.\n\n${ANSWERS_SECTION}`,
    };
    thread.messages[4] = {
      ...messageAt(thread, 4),
      body: only,
      questions: questionsOf("msg_A3", only),
    };
    const el = await render(thread);
    act(() => {
      findAs(el, "[data-middle-fold] button", HTMLButtonElement).click();
    });
    const reply = find(must(article(el, "msg_P1")), "[data-snippet]");
    expect(reply.dataset.snippet).toBe("answers");
    expect(reply.textContent).toBe(
      "Which search index should the docs site… → Pagefind · Which sections go in the index → Guides, API reference"
    );
    expect(
      find(must(article(el, "msg_A3")), "[data-snippet]").textContent
    ).toBe("Which shortcut opens search");
  }
);

test.skipIf(!hasDom)(
  "the meta line says one time when the thread began and ended in the same minute; nothing inside a fold button is a div",
  async () => {
    const thread = seven();
    const at = messageAt(thread, 0).created_at;
    const el = await render({
      ...thread,
      messages: thread.messages.map((m) => ({ ...m, created_at: at })),
    });
    const span =
      el.querySelectorAll<HTMLElement>("[data-thread-meta] > span")[2]
        ?.textContent ?? "";
    expect(span).not.toContain(" to ");
    expect(span).toMatch(/\d{1,2}:\d{2} [AP]M$/u);
    expect(el.querySelectorAll<HTMLElement>("button div").length).toBe(0);
  }
);

test.skipIf(!hasDom)(
  "the pill shows while ANY new message is below the view, and goes to the first one below",
  async () => {
    const grown = seven();
    grown.messages.push(message("msg_A5", AGENT, 17, "Merged."));
    stub(HTMLElement.prototype, "getBoundingClientRect", {
      value(this: HTMLElement) {
        const id = this.dataset.messageArticle;
        const tops: Record<string, number> = { msg_A4: 300, msg_A5: 2000 };
        const y = tops[id ?? ""] ?? 0;
        const h = this.classList.contains("ib-pbody") ? 800 : 40;
        return {
          top: y,
          bottom: y + h,
          left: 0,
          right: 0,
          width: 0,
          height: h,
          x: 0,
          y,
          toJSON() {},
        };
      },
    });
    const scrolled: string[] = [];
    stub(HTMLElement.prototype, "scrollIntoView", {
      value(this: HTMLElement) {
        scrolled.push(
          this.dataset.newDivider === undefined
            ? (this.dataset.messageArticle ?? this.className)
            : "divider"
        );
      },
    });
    const el = await render(grown);
    const pill = findAs(el, "[data-new-pill]", HTMLButtonElement);
    // The first new message is in view, the second is not: the pill counts what
    // is below the view (it used to print every new message of the visit, "2 new";
    // design record "inbox-new-in-open-thread").
    expect(pill.textContent).toBe("1 new");
    expect(pill.dataset.off !== undefined).toBe(false);
    act(() => {
      pill.click();
    });
    expect(scrolled.at(-1)).toBe("msg_A5");
    expect(document.activeElement).toBe(
      must(article(el, "msg_A5")).querySelector("[data-fold-head]")
    );
  }
);

test.skipIf(!hasDom)(
  "typing in the reply box measures nothing: the chrome and the anchor follow folds and the thread, not keystrokes",
  async () => {
    const el = await render(seven());
    act(() => {
      must(
        [...el.querySelectorAll("button")].find(
          (b) => b.textContent?.trim() === "Reply"
        )
      ).click();
    });
    const box = findAs(el, "textarea", HTMLTextAreaElement);
    let measured = 0;
    stub(HTMLElement.prototype, "getBoundingClientRect", {
      value(this: HTMLElement) {
        if (this.classList.contains("ib-pbody")) {
          measured += 1;
        }
        return {
          top: 0,
          bottom: 0,
          left: 0,
          right: 0,
          width: 0,
          height: 0,
          x: 0,
          y: 0,
          toJSON() {},
        };
      },
    });
    for (const text of ["O", "On", "On m"]) {
      act(() => {
        setFieldValue(box, text);
        box.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    expect(box.value).toBe("On m");
    expect(measured).toBe(0);
  }
);

test.skipIf(!hasDom)(
  "the thread box shrinking (the reply box opening below it) brings the pill back without a scroll or a window resize",
  async () => {
    // A fake ResizeObserver the test drives, standing in for the browser's.
    const watches: SizeWatch[] = [];
    stub(globalThis, "ResizeObserver", {
      writable: true,
      value: sizeObserver((watch) => {
        watches.push(watch);
      }),
    });
    // The new message's top is at 700; the thread box ends at 800, then at 600 once the foot grows.
    let bottom = 800;
    stub(HTMLElement.prototype, "getBoundingClientRect", {
      value(this: HTMLElement) {
        const y = topOf(this, { subject: 0, new: 700 });
        const h = this.classList.contains("ib-pbody") ? bottom : 40;
        return {
          top: y,
          bottom: y + h,
          left: 0,
          right: 0,
          width: 0,
          height: h,
          x: 0,
          y,
          toJSON() {},
        };
      },
    });
    const el = await render(seven());
    const body = find(el, ".ib-pbody");
    const watcher = must(watches.find((w) => w.target === body));
    expect(watcher).toBeDefined();
    const pill = findAs(el, "[data-new-pill]", HTMLButtonElement);
    expect(pill.dataset.off !== undefined).toBe(true);
    bottom = 600;
    act(() => {
      watcher.report(0);
    });
    expect(pill.dataset.off !== undefined).toBe(false);
    act(() => {
      must(root).unmount();
    });
    root = null;
    expect(watcher.connected).toBe(false);
  }
);

// The Inbox's own notes (Mark read's set-aside note, a late Undo's reopened
// note) are written as the person's messages but are not the person's reply
// and not a look (violation A in adr/implementation/inbox-thread-state.md).
// The failures these guard: the "Saved for / Delivered to" line moved under the
// note (or vanished, the row's `sent` being the reply's), and an agent message
// posted inside the Undo window stopped reading New once the note went.
const SET_ASIDE_NOTE =
  "Set aside for now; don't wait on these:\n\n- Q1. Which shortcut opens search?";

const renderWithSent = async (
  thread: InboxThread,
  sent: { at: string; checked_at: string | null } | null,
  lookSeq?: number | null
) => {
  host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(must(host));
    root.render(
      <div className="pn-inbox">
        <ThreadPane
          thread={thread}
          sent={sent}
          onQuestions={() => {}}
          onChanged={async () => {}}
          onClose={() => {}}
          decisions={[]}
          onOpenDecisionPage={() => {}}
          file={null}
          onOpenFile={() => {}}
          onOpenGuide={() => {}}
          {...(lookSeq === undefined ? {} : { lookSeq })}
        />
      </div>
    );
  });
  await settle();
  return host;
};

test.skipIf(!hasDom)(
  "a reply, then the Inbox's set-aside note: the Saved for / Delivered to line sits on the reply, never on the note",
  async () => {
    const q = questionAt(questionsOf(ROOT, ONE_OPEN), 0);
    const thread: InboxThread = {
      thread_id: ROOT,
      project: PROJECT,
      subject: "Search for the docs site",
      thread_name: null,
      resolved_at: null,
      messages: [
        message(ROOT, AGENT, 2, ONE_OPEN, {
          questions: [
            {
              ...q,
              state: "closed",
              set_aside_at: "2026-10-10T12:00:00.000Z",
            },
          ],
          person_seen_seq: 2,
        }),
        message("msg_P1", PERSON, 5, "Still thinking about the shortcut."),
        message("msg_N1", PERSON, 7, SET_ASIDE_NOTE, {
          set_aside: [`${ROOT}/${q.key}`],
        }),
      ],
    };
    const saved = await renderWithSent(thread, {
      at: messageAt(thread, 1).created_at,
      checked_at: null,
    });
    // The reply stays open with the note after it, so its line shows.
    expect(shown(saved)).toEqual(["msg_A1:line", "msg_P1:open", "msg_N1:open"]);
    expect(
      must(article(saved, "msg_P1")).querySelector("[data-delivery]")
        ?.textContent
    ).toContain("Saved for");
    expect(
      must(article(saved, "msg_N1")).querySelector("[data-delivery]")
    ).toBeNull();
    act(() => {
      must(root).unmount();
    });
    must(host).remove();
    const delivered = await renderWithSent(thread, {
      at: messageAt(thread, 1).created_at,
      checked_at: "2026-10-10T13:00:00.000Z",
    });
    expect(
      must(article(delivered, "msg_P1")).querySelector("[data-delivery]")
        ?.textContent
    ).toContain("Delivered to");
    expect(
      must(article(delivered, "msg_N1")).querySelector("[data-delivery]")
    ).toBeNull();
  }
);

test.skipIf(!hasDom)(
  "an agent message posted inside the Undo window still reads New after the set-aside note; the visit boundary ignores the note",
  async () => {
    const q = questionAt(questionsOf(ROOT, ONE_OPEN), 0);
    const thread: InboxThread = {
      thread_id: ROOT,
      project: PROJECT,
      subject: "Search for the docs site",
      thread_name: null,
      resolved_at: null,
      messages: [
        // Mark read counted the look at the question (seq 2); the news (4) came inside the Undo window; the note (6) after.
        message(ROOT, AGENT, 2, ONE_OPEN, {
          questions: [
            {
              ...q,
              state: "closed",
              set_aside_at: "2026-10-10T12:00:00.000Z",
            },
          ],
          person_seen_seq: 2,
        }),
        message("msg_A2", AGENT, 4, "CI is green. The index is 1.8 MB."),
        message("msg_N1", PERSON, 6, SET_ASIDE_NOTE, {
          set_aside: [`${ROOT}/${q.key}`],
        }),
      ],
    };
    // The boundary read from the thread (lookBoundary): the note is no look.
    const fromThread = await renderWithSent(thread, null);
    expect(must(article(fromThread, "msg_A2")).dataset.new !== undefined).toBe(
      true
    );
    expect(find(fromThread, "[data-thread-meta]").textContent).toContain(
      "1 new since you looked"
    );
    // No reply line under the note: it is not the person's reply.
    expect(fromThread.querySelector("[data-delivery]")).toBeNull();
    act(() => {
      must(root).unmount();
    });
    must(host).remove();
    // The window's look from before this visit (lookSeq): the visit boundary takes the person's replies, not the note.
    const fromVisit = await renderWithSent(thread, null, 2);
    expect(must(article(fromVisit, "msg_A2")).dataset.new !== undefined).toBe(
      true
    );
    expect(fromVisit.querySelector("[data-new-divider]")).not.toBeNull();
  }
);
