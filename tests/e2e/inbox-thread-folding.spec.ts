/**
 * Folding a thread (design record, not in this repo; variant "Land"), proved
 * in a real browser against the compiled binary. Claude Code and the person
 * go back and forth in docs-site through `plannotator inbox mcp`
 * (scripts/inbox-sim.ts) and the window's own routes: questions answered, a
 * file annotated, a guided review, replies the agent read. The person looks;
 * then one more message arrives. Seven messages, one new.
 *
 * Opened, the thread lands at "New since you looked" with the last read line
 * above it; the read run folds to lines, its middle behind "3 earlier
 * messages"; each line says what its message holds; opening a line keeps it
 * where it was; n, j and k move between messages; Expand all gives back the
 * fully open thread, and the "↓ 1 new" pill points down to the new message.
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 * PNGs light and dark at 1440 by 900 land in .local/proof/thread-folding/
 * (or PLANNOTATOR_E2E_PROOF_DIR/thread-folding).
 */

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";

import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";

import { SimAgent, scratchProject } from "../../scripts/inbox-sim";
import { inOrder } from "../helpers/in-order";
import { repoRoot } from "../helpers/repo-root";
import {
  bodyAs,
  checked,
  isListOf,
  isOptional,
  isShape,
  isText,
  required,
} from "../helpers/values";
import { inboxScratch, removeInboxScratch } from "./inbox-scratch";

const { join, resolve } = nodePath;

const repo = repoRoot;
const binary = resolve(
  process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, ".local/plannotator")
);
const proofDir = join(
  resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, ".local/proof")),
  "thread-folding"
);

/** A 160-odd character prompt with inline markdown: its folded line must still show the answer. */
const LONG_PROMPT =
  "Which search index should the docs site use for its first public release, given the **1.6 MB** index, the `astro build` step in CI and the review deadline this Friday?";
const LONG_PLAIN =
  "Which search index should the docs site use for its first public release, given the 1.6 MB index, the astro build step in CI and the review deadline this Friday";

const ASK = [
  "I looked at three ways to add search to the docs site. Short version: the site is static, about 240 pages, and every option works with the Astro build we already have.",
  "",
  "| Option | How it runs | Cost |",
  "| --- | --- | --- |",
  "| Pagefind | Index built at deploy, searched in the browser | ~1.6 MB index, no service |",
  "| Algolia DocSearch | Hosted crawler and API | Free for open source, needs approval |",
  "",
  "Two calls before I start:",
  "",
  ":::question",
  LONG_PROMPT,
  "",
  "Decision: when answered",
  "",
  "- [ ] Pagefind",
  "- [ ] Algolia DocSearch",
  "",
  "Recommended: Pagefind",
  ":::",
  "",
  ":::question-multi",
  "Which sections go in the index?",
  "",
  "- [ ] Guides",
  "- [ ] API reference",
  "- [ ] Blog",
  ":::",
].join("\n");

const PLAN = [
  "Pagefind is wired into the build on a branch. Before I polish it, here is the plan. Annotate it if something is off.",
  "",
  ":::question",
  "Which shortcut opens search?",
  "",
  "- [ ] / and ⌘K",
  "- [ ] ⌘K only",
  ":::",
].join("\n");

const LATEST = [
  "CI is green. The empty state now offers the closest section and a GitHub search link.",
  "",
  "One number changed my mind about deploys: the index is **1.8 MB** across 312 files, and building it on every deploy adds about **40 seconds** to each preview build.",
  "",
  "| Build | Previews | Main |",
  "| --- | --- | --- |",
  "| Every deploy | always current, +40 s each | current |",
  "| Main and release tags | the last main index | current |",
  "| Release tags only | can lag by days | can lag by days |",
  "",
  "What changes either way:",
  "",
  "- The index is uploaded with the site, never served from elsewhere.",
  "- The panel keeps the last query when it reopens.",
  "- An empty result suggests the closest section.",
  "",
  ":::question",
  "When should the search index build?",
  "",
  "Stopped: the docs-search branch cannot merge without this.",
  "",
  "- [ ] On main and release tags",
  "- [ ] On every deploy",
  "",
  "Recommended: On main and release tags",
  ":::",
].join("\n");

interface World {
  root: string;
  dataDir: string;
  url: string;
  docs: string;
  claude: SimAgent;
  context: BrowserContext;
  page: Page;
  errors: string[];
  threadId: string;
  ids: [string, string, string, string, string, string, string];
}

let world: World;
/** The world, or nothing when `beforeAll` failed before it was assembled. */
const builtWorld = (): World | undefined => world;

const shot = async (name: string): Promise<void> => {
  const { page } = world;
  for await (const scheme of inOrder(["light", "dark"] as const)) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(proofDir, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({
    colorScheme: "light",
    reducedMotion: "no-preference",
  });
};

const post = async (path: string, body: unknown): Promise<Response> => {
  const response = await fetch(`${world.url.replace(/\/$/u, "")}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.status, await response.clone().text()).toBe(200);
  return response;
};

/** The person's Send on a message; returns the reply's id. */
const replyTo = async (messageId: string, body: unknown): Promise<string> => {
  const sent = await bodyAs(
    isShape({ reply: isShape({ id: isText }) }),
    await post(`/api/inbox/messages/${messageId}/reply`, body)
  );
  return sent.reply.id;
};

const isAskedQuestion = isShape({
  key: isText,
  kind: isText,
  prompt: isText,
});
const isSent = isShape({
  attachments: isOptional(isListOf(isShape({ id: isText }))),
  message_id: isText,
  questions: isListOf(isAskedQuestion),
  thread_id: isText,
});
const answer = (
  q: { key: string; kind: string; prompt: string },
  selected: string[]
) => ({
  key: q.key,
  revision: 0,
  answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected },
});

const pane = () => world.page.locator("section.ib-pane");
const article = (id: string) =>
  pane().locator(`[data-message-article="${id}"]`);
/** The message the focus is in. */
const focusedArticle = async (page: Page): Promise<string | null> =>
  await page
    .locator(":focus")
    .evaluate(
      (el) =>
        el.closest<HTMLElement>("[data-message-article]")?.dataset
          .messageArticle ?? null
    );
const top = async (id: string) => required(await article(id).boundingBox()).y;

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch("plannotator-inbox-folding-e2e-");
  const dataDir = join(root, "data");
  // Nothing here may reach the real tailscale CLI: a trap fails loudly first on PATH.
  const trap = join(root, "bin");
  mkdirSync(trap);
  writeFileSync(
    join(trap, "tailscale"),
    "#!/bin/sh\necho 'inbox-thread-folding.spec: tailscale must not run' >&2\nexit 97\n"
  );
  chmodSync(join(trap, "tailscale"), 0o755);
  const env = {
    PATH: `${trap}:${process.env.PATH ?? ""}`,
    HOME: root,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: "none",
  };
  const started = spawnSync(binary, ["inbox", "--background"], {
    env,
    encoding: "utf-8",
    timeout: 60_000,
  });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: "light",
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(message.text());
    }
  });
  const docs = scratchProject(join(root, "src"), "docs-site");
  writeFileSync(
    join(docs, "search-plan.md"),
    "# Search plan\n\nThe index builds after `astro build`, in CI only.\n\nResults are grouped by section.\n"
  );
  const claude = await SimAgent.connect({
    binary,
    env,
    name: "Claude Code",
    host: "claude-code",
  });
  world = {
    root,
    dataDir,
    url,
    docs,
    claude,
    context,
    page,
    errors,
    threadId: "",
    ids: ["", "", "", "", "", "", ""],
  };

  // 1. Claude Code asks two questions; 2. the person answers both.
  const ask = checked(
    isSent,
    await claude.send({
      project_path: docs,
      subject: "Search for the docs site",
      body: ASK,
    })
  );
  world.threadId = ask.thread_id;
  const [index, sections] = ask.questions;
  if (!index || !sections) {
    throw new Error("Expected two questions in ask");
  }
  const r1 = await replyTo(ask.message_id, {
    idempotency_key: "r1",
    // No words of its own: its folded line shows the answers it sent.
    questions: [
      answer(index, ["Pagefind"]),
      answer(sections, ["Guides", "API reference"]),
    ],
  });
  // 3. The plan as a file, one more question; 4. the person answers with two annotations on it.
  const plan = checked(
    isSent,
    await claude.send({
      project_path: docs,
      body: PLAN,
      reply_to: ask.message_id,
      attachments: ["search-plan.md"],
    })
  );
  const planAttachment = plan.attachments?.[0];
  if (!planAttachment) {
    throw new Error("Expected plan attachment");
  }
  for await (const id of inOrder(["ann-1", "ann-2"])) {
    await post("/api/inbox/annotations", {
      attachment_id: planAttachment.id,
      version: "current",
      annotation: {
        id,
        type: "COMMENT",
        text: "Show the section path on each result.",
        originalText: "Results are grouped by section.",
        blockId: "block-1",
        startOffset: 0,
        endOffset: 0,
        createdA: 1,
      },
    });
  }
  const [planQuestion] = plan.questions;
  if (!planQuestion) {
    throw new Error("Expected plan question");
  }
  const r2 = await replyTo(plan.message_id, {
    idempotency_key: "r2",
    words: "The plan is close. Two notes on the file.",
    questions: [answer(planQuestion, ["/ and ⌘K"])],
    feedback:
      "# Feedback on the attached files\n\nShow the section path on each result.",
    annotation_ids: ["ann-1", "ann-2"],
  });
  // 5. A guided review of the change; 6. the person's reply. The agent reads every reply.
  const { example } = await claude.guideBrief();
  const guide = await claude.submitGuide({
    project_path: docs,
    ...example,
    body: "Both notes are in: results show the section path. Ready for a read, file by file.",
    reply_to: ask.message_id,
  });
  const r3 = await replyTo(guide.message_id, {
    idempotency_key: "r3",
    words:
      'Read it, looks good. One thing: an empty result says only "No results".',
  });
  await claude.readThread(ask.thread_id);
  // The person looks at the thread (the window's look), then 7. one more message arrives: new since that look.
  await post(`/api/inbox/threads/${ask.thread_id}/seen`, {});
  const latest = checked(
    isSent,
    await claude.send({
      project_path: docs,
      body: LATEST,
      reply_to: ask.message_id,
    })
  );
  world.ids = [
    ask.message_id,
    r1,
    plan.message_id,
    r2,
    guide.message_id,
    r3,
    latest.message_id,
  ];
});

test.afterAll(async () => {
  try {
    if (!builtWorld()) {
      return;
    }
    await world.claude.close().catch(() => {});
    await world.context.close();
  } finally {
    // Every Inbox this spec started, then its folders (inbox-scratch.ts).
    await removeInboxScratch();
  }
});

test('opened, the thread lands at "New since you looked" with the last read line above it; the subject moves into the header', async () => {
  const { page, ids } = world;
  await page.goto(world.url);
  await page.locator(`.ib-lbody [data-thread-id="${world.threadId}"]`).click();
  await expect(pane().locator("[data-thread-meta]")).toContainText(
    /^7 messages.*1 new since you looked$/u
  );
  const divider = pane().locator("[data-new-divider]");
  await expect(divider).toHaveText("New since you looked");
  // The last read line just above the divider, both in view; the subject scrolled away into the header.
  await expect(article(ids[5])).toBeInViewport();
  await expect(divider).toBeInViewport();
  await expect(pane().locator("h2.ib-subject")).not.toBeInViewport();
  await expect(pane().locator("[data-header-subject]")).toHaveAttribute(
    "data-on",
    ""
  );
  await expect(pane().locator("[data-header-subject]")).toHaveText(
    "Search for the docs site"
  );
  // The new message is open with its New pill and its question card; it is the last, so the pill is off.
  await expect(article(ids[6])).toHaveAttribute("data-new", "");
  await expect(article(ids[6])).toHaveAttribute("data-open", "");
  await expect(article(ids[6]).locator(".ib-newtag")).toHaveText("New");
  await expect(
    article(ids[6]).getByText("When should the search index build?")
  ).toBeVisible();
  await expect(pane().locator("[data-new-pill]")).toHaveAttribute(
    "data-off",
    ""
  );
  await shot("1-opened-at-new");
});

test('the read run folds: first and last two as lines, the middle behind "3 earlier messages"; each line says what its message holds', async () => {
  const { ids } = world;
  for await (const id of inOrder([ids[0], ids[4], ids[5]])) {
    await expect(article(id)).toHaveAttribute("data-folded", "");
  }
  for await (const id of inOrder([ids[1], ids[2], ids[3]])) {
    await expect(article(id)).toHaveCount(0);
  }
  await expect(pane().locator("[data-middle-fold]")).toHaveText(
    "3 earlier messages"
  );
  // Every question answered: the line shows the answers, not the first words.
  const first = article(ids[0]);
  // A long prompt is cut at a word, so the answer stays on the line; the whole prompt is the line's title.
  const answers = first.locator('[data-snippet="answers"]');
  await expect(answers).toHaveText(
    "Which search index should the docs site… → Pagefind · Which sections go in the index → Guides, API reference"
  );
  await expect(answers).toHaveAttribute(
    "title",
    `${LONG_PLAIN}: Pagefind; Which sections go in the index: Guides, API reference`
  );
  const line = required(await answers.boundingBox());
  const shown = required(await answers.locator("b").first().boundingBox());
  expect(shown.x).toBeGreaterThanOrEqual(line.x);
  expect(shown.x + shown.width).toBeLessThanOrEqual(line.x + line.width);
  await expect(first.locator("[data-holding]")).toHaveText(["2 answered"]);
  await expect(article(ids[4]).locator('[data-snippet="words"]')).toHaveText(
    /^Both notes are in: results show the section path/u
  );
  await expect(article(ids[4]).locator("[data-holding]")).toHaveText([
    "Guided review",
  ]);
  await expect(article(ids[5]).locator("[data-holding]")).toHaveText([
    "Delivered",
  ]);
  // The fold opens to lines, not to full messages; the plan's line holds its file, the reply its annotations.
  await pane().locator("[data-middle-fold] button").click();
  await expect(pane().locator("[data-middle-fold]")).toHaveCount(0);
  await expect(pane().locator(":focus")).toHaveAttribute(
    "aria-label",
    /^You, /u
  );
  await expect(article(ids[2]).locator("[data-holding]")).toHaveText([
    "1 answered",
    "1",
  ]);
  await expect(article(ids[2]).locator('[data-holding="files"]')).toHaveText(
    "1"
  );
  await expect(
    article(ids[3]).locator('[data-holding="annotations"]')
  ).toHaveText("2");
  await expect(
    article(ids[3]).locator('[data-holding="delivered"]')
  ).toHaveText("Delivered");
  // Replies: the person's own words, without "Answered N questions." and the answers section; with no words, the answers.
  await expect(article(ids[3]).locator('[data-snippet="words"]')).toHaveText(
    "The plan is close. Two notes on the file."
  );
  await expect(article(ids[1]).locator('[data-snippet="answers"]')).toHaveText(
    "Which search index should the docs site… → Pagefind · Which sections go in the index → Guides, API reference"
  );
  await shot("2-middle-fold-opened");
});

test("opening and folding a line keeps it where it was", async () => {
  const { page, ids } = world;
  const id = required(ids.at(4));
  const before = await top(id);
  await article(id).locator("[data-fold-head]").click();
  await expect(article(id)).toHaveAttribute("data-open", "");
  await expect(article(id).locator(".ib-body")).toBeVisible();
  expect(Math.abs((await top(id)) - before)).toBeLessThan(2);
  await expect(page.locator(":focus")).toHaveAttribute("aria-expanded", "true");
  await shot("3-opened-in-place");
  await article(id).locator("[data-fold-head]").click();
  await expect(article(id)).toHaveAttribute("data-folded", "");
  expect(Math.abs((await top(id)) - before)).toBeLessThan(2);
  await expect(page.locator(":focus")).toHaveAttribute(
    "aria-expanded",
    "false"
  );
});

test("keys: n goes to the first new message, k and j move between messages; never while typing", async () => {
  const { page, ids } = world;
  await page
    .locator("h2.ib-subject")
    .click({ force: true })
    .catch(() => {});
  await page.keyboard.press("n");
  await expect(page.locator(":focus")).toHaveAttribute(
    "aria-label",
    /^Claude Code, .*, new\. Fold this message$/u
  );
  await page.keyboard.press("k");
  await expect(page.locator(":focus")).toHaveAttribute("aria-label", /^You, /u);
  expect(await focusedArticle(page)).toBe(ids[5]);
  await page.keyboard.press("k");
  expect(await focusedArticle(page)).toBe(ids[4]);
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  expect(await focusedArticle(page)).toBe(ids[6]);
  // Enter folds the focused message; Enter again opens it.
  await page.keyboard.press("Enter");
  await expect(article(ids[6])).toHaveAttribute("data-folded", "");
  await expect(article(ids[6]).locator("[data-holding]")).toHaveText([
    "1 open question",
  ]);
  await page.keyboard.press("Enter");
  await expect(article(ids[6])).toHaveAttribute("data-open", "");
  // Typing in the reply box is typing.
  await pane()
    .locator(".ib-pfoot")
    .getByRole("button", { name: "Reply" })
    .click();
  const box = page.getByRole("textbox", { name: "Reply to Claude Code" });
  await box.pressSequentially("nj");
  await expect(box).toHaveValue("nj");
  await expect(box).toBeFocused();
  await pane()
    .locator(".ib-pfoot")
    .getByRole("button", { name: "Cancel" })
    .click();
});

test("Expand all gives back today's fully open thread; scrolled up, the pill points down to the new message", async () => {
  const { page, ids } = world;
  await pane().locator("[data-expand-all]").click();
  await expect(pane().locator("[data-expand-all]")).toHaveText("Fold all");
  for await (const id of inOrder(ids)) {
    await expect(article(id)).toHaveAttribute("data-open", "");
  }
  await expect(pane().locator("[data-folded]")).toHaveCount(0);
  await expect(pane().locator("[data-middle-fold]")).toHaveCount(0);
  await expect(
    article(ids[0]).getByText(
      /^Which search index should the docs site use for its first public release/u
    )
  ).toBeVisible();
  await expect(article(ids[3]).locator(".ib-body")).toContainText(
    "The plan is close."
  );
  await pane()
    .locator(".ib-pbody")
    .evaluate((el) => {
      el.scrollTo({ top: 0 });
    });
  const pill = pane().locator("[data-new-pill]");
  await expect(pill).not.toHaveAttribute("data-off", "");
  await expect(pill).toHaveText("1 new");
  await expect(pane().locator("[data-header-subject]")).not.toHaveAttribute(
    "data-on",
    ""
  );
  await shot("4-expanded-pill");
  // A real click where the pill floats (a locator click would scroll the sticky pill's own spot into view first).
  const box = required(await pill.boundingBox());
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(pane().locator("[data-new-divider]")).toBeInViewport();
  await expect(pill).toHaveAttribute("data-off", "");
  // Fold all: back to lines, the new message's included; the last stays open.
  await pane().locator("[data-expand-all]").click();
  await expect(pane().locator("[data-expand-all]")).toHaveText("Expand all");
  await expect(article(ids[6])).toHaveAttribute("data-open", "");
  await expect(pane().locator("[data-middle-fold]")).toHaveText(
    "3 earlier messages"
  );
  expect(world.errors).toEqual([]);
});

test("a pick folded says it is not sent; the reply that sends it is a look, so nothing above it is new any more; reopened, the thread opens at the top", async () => {
  const { page, ids } = world;
  // A pick on the new question: the list and the thread update, the marks stay.
  await article(ids[6])
    .getByText("On main and release tags", { exact: true })
    .click();
  await expect(pane().locator(".ib-pfoot")).toContainText("Not sent");
  await expect(article(ids[6])).toHaveAttribute("data-new", "");
  // Folded by hand, its line says the pick is not sent.
  await article(ids[6]).locator("[data-fold-head]").click();
  await expect(article(ids[6]).locator("[data-holding]")).toHaveText([
    "1 pick, not sent",
  ]);
  await shot("5-pick-folded");
  await article(ids[6]).locator("[data-fold-head]").click();
  // Send: the person's reply is a look at everything before it.
  await pane()
    .locator(".ib-pfoot")
    .getByRole("button", { name: "Send", exact: true })
    .click();
  await expect(pane().locator("[data-thread-meta]")).toHaveText(/^8 messages/u);
  await expect(pane().locator("[data-message-article][data-new]")).toHaveCount(
    0
  );
  await expect(pane().locator(".ib-newtag")).toHaveCount(0);
  await expect(pane().locator("[data-new-divider]")).toHaveCount(0);
  await expect(pane().locator("[data-new-pill]")).toHaveCount(0);
  await expect(pane().locator("[data-thread-meta]")).not.toContainText(
    "new since you looked"
  );
  await shot("6-sent");
  // Left and opened again: nothing new, the thread opens at the top.
  await pane().getByRole("button", { name: "Close the thread" }).click();
  await expect(pane()).toHaveCount(0);
  await page.locator(`.ib-lbody [data-thread-id="${world.threadId}"]`).click();
  await expect(pane().locator("[data-thread-meta]")).toHaveText(/^8 messages/u);
  await expect(pane().locator("[data-new-divider]")).toHaveCount(0);
  await expect(pane().locator("h2.ib-subject")).toBeInViewport();
  expect(world.errors).toEqual([]);
});
