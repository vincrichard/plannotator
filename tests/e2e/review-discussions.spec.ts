import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

/** Real review routes and browser, with a deterministic headless agent instead of a paid model. */
import { expect, test } from "@playwright/test";
import type { Locator, Page, Request } from "@playwright/test";

import {
  bodyAs,
  checked,
  isAnything,
  isListOf,
  isNullable,
  isOptional,
  isRecord,
  isShape,
  isText,
  parseAs,
  readJsonFile,
  required,
} from "../helpers/values";

const { join, resolve } = nodePath;

const binary = resolve(
  process.env.PLANNOTATOR_E2E_BINARY ?? ".local/plannotator"
);
const proofDir = resolve(
  process.env.PLANNOTATOR_E2E_PROOF_DIR ?? ".local/proof/discussions"
);
const parentId = "11111111-1111-4111-8111-111111111111";
const openCodeParentId = "ses_review_parent";

declare global {
  interface Window {
    /** Set only if a thread's HTML ever ran. */
    threadHtmlExecuted?: boolean;
  }
}

type LongFile = boolean | "deleted" | "offset";

/** main.ts before (`value` 1) and after (2) the change under review. */
const mainFile = (longFile: LongFile, value: number): string => {
  if (longFile === "offset") {
    const inserted =
      value === 2
        ? Array.from(
            { length: 10 },
            (_, i) => `export const inserted${i} = true;\n`
          )
        : [];
    const values = Array.from(
      { length: 60 },
      (_, i) =>
        `export const value${i + 1} = ${i === 17 || i === 18 ? value : 1};\n`
    );
    return [...inserted, ...values].join("");
  }
  if (longFile === false) {
    return `import { widget } from './helper';\nexport const result = widget(${value});\n`;
  }
  return Array.from(
    { length: 160 },
    (_, i) => `export const value${i + 1} = ${value};\n`
  ).join("");
};

/** One request the fake agent recorded: Codex's JSON-RPC, or OpenCode's API call. */
const isRequest = isShape({
  method: isOptional(isText),
  path: isOptional(isText),
  input: isOptional(isShape({ text: isOptional(isText) })),
  params: isOptional(
    isNullable(
      isShape({
        threadId: isOptional(isText),
        input: isOptional(isListOf(isShape({ text: isOptional(isText) }))),
      })
    )
  ),
});

const review = async (
  page: Page,
  answerText?: string,
  longFile: LongFile = false,
  provider: "codex" | "opencode" = "codex"
) => {
  const root = mkdtempSync(join(tmpdir(), "plannotator-discussions-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  mkdirSync(join(root, "bin"));
  const git = (...args: string[]) => {
    const result = spawnSync("git", ["-C", repo, ...args], {
      encoding: "utf-8",
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
    });
    expect(result.status, result.stderr).toBe(0);
  };
  git("init", "-b", "main");
  git("config", "user.name", "Discussion test");
  git("config", "user.email", "discussion@example.invalid");
  writeFileSync(join(repo, "main.ts"), mainFile(longFile, 1));
  writeFileSync(
    join(repo, "helper.ts"),
    "export function widget(value: number) {\n  return value * 2;\n}\n"
  );
  git("add", ".");
  git("commit", "-m", "base");
  writeFileSync(
    join(repo, "main.ts"),
    longFile === "deleted" ? "" : mainFile(longFile, 2)
  );
  if (provider === "opencode") {
    writeFileSync(
      join(repo, "z-context.ts"),
      Array.from(
        { length: 4000 },
        (_, i) => `export const unrelated${i} = "UNRELATED_CONTEXT ${i}";`
      ).join("\n")
    );
    git("add", "z-context.ts");
  }
  // The gate makes reviewing while answers are pending deterministic. Commentary/deltas must never become discussion messages.
  writeFileSync(
    join(root, "bin", "codex"),
    `#!${process.execPath}
const { createInterface } = require('node:readline');
const { appendFileSync, existsSync } = require('node:fs');
const { join, dirname } = require('node:path');
const { randomUUID } = require('node:crypto');
const root = dirname(process.cwd());
const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
let thread;
createInterface({input:process.stdin}).on('line', line => {
  const request = JSON.parse(line);
  appendFileSync(join(root, 'requests.jsonl'), JSON.stringify(request) + '\\n');
  const {id, method, params} = request;
  if (id === undefined) return;
  let result = {};
  if (method === 'config/read') result = {config:{mcp_servers:{example:{enabled:true}}}};
  if (method === 'model/list') result = {data:[]};
  if (method === 'thread/fork' || method === 'thread/resume') {
    thread = method === 'thread/fork' ? randomUUID() : params.threadId;
    result = {thread:{id:thread}};
  }
  if (method === 'turn/start') {
    const turn = randomUUID();
    send({id,result:{turn:{id:turn}}});
    send({method:'item/agentMessage/delta',params:{threadId:thread,turnId:turn,delta:'PRIVATE_PARTIAL_TEXT'}});
    send({method:'item/completed',params:{threadId:thread,turnId:turn,item:{type:'agentMessage',phase:'commentary',text:'PRIVATE_REASONING_TEXT'}}});
    const timer = setInterval(() => {
      if (!existsSync(join(root, 'release'))) return;
      clearInterval(timer);
      const text = ${answerText === undefined ? "params.input[0].text.includes('Explain further') ? 'Completed follow-up answer.' : 'Completed answer for this discussion.'" : JSON.stringify(answerText)};
      send({method:'item/completed',params:{threadId:thread,turnId:turn,item:{type:'agentMessage',phase:'final_answer',text}}});
      send({method:'turn/completed',params:{threadId:thread,turn:{id:turn,status:'completed'}}});
    }, 25);
    return;
  }
  send({id,result});
}).on('close', () => process.exit(0));
`,
    { mode: 0o700 }
  );
  if (provider === "opencode") {
    writeFileSync(
      join(root, "bin", "opencode"),
      `#!${process.execPath}
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require('node:fs');
const { join, dirname } = require('node:path');
const root = dirname(process.cwd());
const [api, method, path, flag, body] = process.argv.slice(2);
if (api !== 'api') process.exit(2);
const input = body ? JSON.parse(body) : undefined;
appendFileSync(join(root, 'requests.jsonl'), JSON.stringify({method,path,input}) + '\\n');
const send = value => process.stdout.write(JSON.stringify(value));
const child = 'ses_review_discussion', parent = '${openCodeParentId}';
const permissions = join(root, 'permissions.json'), questionFile = join(root, 'question.json');
if (path === '/api/session/'+parent+'/fork' && method === 'post') {
  send({data:{id:child,fork:{sessionID:parent}}});
} else if (path === '/api/session/'+child && method === 'patch') {
  writeFileSync(permissions, JSON.stringify(input.permissions));
} else if (path === '/api/session/'+child && method === 'get') {
  send({data:{id:child,fork:{sessionID:parent},permissions:JSON.parse(readFileSync(permissions,'utf8'))}});
} else if (path === '/api/session/'+child+'/prompt' && method === 'post') {
  const count = existsSync(questionFile) ? JSON.parse(readFileSync(questionFile,'utf8')).count+1 : 1;
  const id = 'msg_question'+count;
  writeFileSync(questionFile, JSON.stringify({id,count,text:input.text}));
  send({data:{id,sessionID:child}});
} else if (path.startsWith('/api/session/'+child+'/message?') && method === 'get') {
  if (!existsSync(questionFile)) send({data:[],cursor:{}});
  else {
    const question = JSON.parse(readFileSync(questionFile,'utf8'));
    const complete = existsSync(join(root, 'release'));
    const text = ${answerText === undefined ? "question.text.includes('Explain further') ? 'Completed follow-up answer.' : 'Completed answer for this discussion.'" : JSON.stringify(answerText)};
    send({data:[
      ...(complete ? [{id:'msg_idle'+question.count,type:'idle',outcome:'succeeded'}] : []),
      {id:'msg_answer'+question.count,type:'assistant',time:complete ? {completed:1} : {},
        ...(complete ? {finish:'stop'} : {}),content:[{type:'reasoning',text:'PRIVATE_REASONING_TEXT'},
          {type:'text',text:complete ? text : 'PRIVATE_PARTIAL_TEXT'}]},
      {id:question.id,type:'user'}],cursor:{}});
  }
} else if (path === '/api/session/'+child+'/interrupt' && method === 'post') send({data:{interrupted:true}});
else { console.error('Unexpected OpenCode request: '+JSON.stringify(process.argv)); process.exit(2); }
`,
      { mode: 0o700 }
    );
  }
  const ready = join(root, "ready.jsonl");
  const child = spawn(
    binary,
    [
      "review",
      repo,
      "--git",
      "--diff-type",
      "uncommitted",
      "--no-git-remote-check",
      "--json",
    ],
    {
      env: {
        PATH: `${join(root, "bin")}:${process.env.PATH}`,
        ...(provider === "opencode"
          ? { OPENCODE_SESSION_ID: openCodeParentId }
          : {
              PLANNOTATOR_DISCUSSION_PROVIDER: "codex",
              PLANNOTATOR_DISCUSSION_SESSION_ID: parentId,
            }),
        PLANNOTATOR_DATA_DIR: join(root, "data"),
        PLANNOTATOR_READY_FILE: ready,
        PLANNOTATOR_SKIP_BROWSER_OPEN: "1",
        PLANNOTATOR_REMOTE: "0",
        PLANNOTATOR_PORT: "0",
        PLANNOTATOR_SHARE: "disabled",
        PLANNOTATOR_UPDATE_CHECK: "0",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  let output = "";
  let stderr = "";
  child.stdout.on("data", (data) => {
    output += data;
  });
  child.stderr.on("data", (data) => {
    stderr += data;
  });
  const close = async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      // Only this test's own disposable review.
    }
    await expect
      .poll(() => child.exitCode !== null || child.signalCode !== null)
      .toBe(true);
    rmSync(root, { recursive: true, force: true });
  };
  try {
    await expect
      .poll(() => (existsSync(ready) ? readFileSync(ready, "utf-8") : stderr), {
        timeout: 30_000,
      })
      .toContain('"url"');
    const [readyLine] = readFileSync(ready, "utf-8").trim().split("\n");
    if (readyLine === undefined) {
      throw new Error("Expected ready line");
    }
    const { url } = parseAs(isShape({ url: isText }), readyLine);
    const cookies: readonly [string, string][] = [
      ["plannotator-plan-look-choice-resolved", "true"],
      ["plannotator-guide-intro-seen", "2"],
      ["plannotator-edit-mode-announcement-seen", "3"],
      ["plannotator-token-hover-announcement-seen", "1"],
      ["plannotator-announce-tui-herdr-seen", "1"],
      ["plannotator-announce-ask-session-seen", "1"],
      ["plannotator-announce-agent-tool-seen", "1"],
    ];
    await page
      .context()
      .addCookies(cookies.map(([name, value]) => ({ name, value, url })));
    await page.goto(url);
    await expect(
      page.locator("diffs-container").first().locator('[data-line="2"]').first()
    ).toBeVisible();
    return {
      close,
      output: () => output,
      release: () => {
        writeFileSync(join(root, "release"), "");
      },
      requests: () =>
        existsSync(join(root, "requests.jsonl"))
          ? readFileSync(join(root, "requests.jsonl"), "utf-8")
              .trim()
              .split("\n")
              .map((line) => parseAs(isRequest, line))
          : [],
    };
  } catch (error) {
    await close();
    throw error;
  }
};

const selectLine = async (
  page: Page,
  viewer: Locator,
  line: number,
  side: "additions" | "deletions" | "unified"
) => {
  const column = viewer.locator(`[data-${side}]`);
  await column.locator(`[data-line="${line}"]`).last().click();
  await column.locator(`[data-column-number="${line}"]`).last().click();
  if (!(await page.getByPlaceholder("Leave feedback...").isVisible())) {
    await column.locator(`[data-column-number="${line}"]`).last().hover();
    await column
      .locator(`[data-column-number="${line}"] [data-utility-button]`)
      .click();
  }
  await expect(page.getByPlaceholder("Leave feedback...")).toBeVisible();
};

/** The page's own read of the review's discussions. */
const snapshot = async (page: Page) => {
  const answer = await page.evaluate(async (): Promise<unknown> => {
    const response = await fetch("/api/review-discussions");
    return await response.json();
  });
  return checked(
    isShape({
      provider: isAnything,
      threads: isListOf(
        isShape({
          id: isText,
          status: isText,
          anchor: isShape({ filePath: isAnything }),
          conversionSaved: isAnything,
          messages: isListOf(isAnything),
          activity: isOptional(
            isNullable(
              isShape({
                lastActivityAt: isAnything,
                waitRequestedAt: isAnything,
              })
            )
          ),
        })
      ),
    }),
    answer
  );
};
/** What a post to the review must name: this server, and the diff on screen. */
const reviewedDiff = async (page: Page) =>
  await bodyAs(
    isShape({ serverSession: isText, snapshotId: isText }),
    await page.request.get(new URL("/api/diff", page.url()).href)
  );
/** The threads in one state. */
const threadsIn = async (page: Page, status: string) => {
  const { threads } = await snapshot(page);
  return threads.filter((thread) => thread.status === status);
};
/** The comments the review's draft holds; none before the first save. */
const savedComments = async (page: Page) => {
  const answer = await page.evaluate(async (): Promise<unknown> => {
    const response = await fetch("/api/draft");
    return await response.json();
  });
  const isDraft = isShape({ codeAnnotations: isOptional(isListOf(isRecord)) });
  return checked(isDraft, answer).codeAnnotations;
};
/** What Send Feedback posted. */
const feedbackOf = (request: Request) =>
  checked(
    isShape({ annotations: isListOf(isRecord), feedback: isText }),
    request.postDataJSON()
  );
const askOnLine = async (page: Page, text: string) => {
  await selectLine(
    page,
    page.locator("diffs-container").first(),
    2,
    "additions"
  );
  await page.getByPlaceholder("Leave feedback...").fill(text);
  await page
    .locator(".review-toolbar")
    .getByRole("button", { name: "Ask agent", exact: true })
    .click();
};
const expandThread = async (thread: Locator) => {
  const header = thread.locator("button[aria-expanded]");
  await expect(header).toBeVisible();
  if ((await header.getAttribute("aria-expanded")) === "false") {
    await header.click();
  }
  await expect(header).toHaveAttribute("aria-expanded", "true");
};

test.beforeAll(() => {
  mkdirSync(proofDir, { recursive: true });
});
test.use({
  viewport: { width: 1600, height: 1000 },
  actionTimeout: 15_000,
  screenshot: "only-on-failure",
});

test("OpenCode questions persist inline after the popup closes and reuse their fork for follow-ups", async ({
  page,
}, testInfo) => {
  const session = await review(page, undefined, false, "opencode");
  try {
    await expect
      .poll(async () => {
        const current = await snapshot(page);
        return current.provider;
      })
      .toBe("opencode");
    await selectLine(
      page,
      page.locator("diffs-container").first(),
      2,
      "additions"
    );
    await page
      .locator(".review-toolbar")
      .getByRole("button", { name: "Ask agent", exact: true })
      .click();
    await page
      .getByPlaceholder("Ask about this code...")
      .fill("Why does OpenCode change this call?");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(page.getByPlaceholder("Ask about this code...")).toHaveCount(
      0
    );
    const thread = page.locator("diffs-container [data-discussion-id]");
    await expect(thread).toHaveCount(1);
    await expect(thread).toContainText("Why does OpenCode change this call?");
    await expandThread(thread);
    await expect(
      thread.getByLabel("Follow-up question", { exact: true })
    ).toBeVisible();
    const id = await thread.getAttribute("data-discussion-id");
    await expect
      .poll(
        () =>
          session
            .requests()
            .filter((request) => request.path?.endsWith("/prompt") === true)
            .length
      )
      .toBe(1);
    await page.getByTitle("Annotations", { exact: true }).click();
    await expect(thread).toBeVisible();
    await expect(thread).toContainText("Answering");
    expect((await savedComments(page)) ?? []).toEqual([]);
    expect(JSON.stringify(await snapshot(page))).not.toContain("PRIVATE_");
    await expect(page.locator("body")).not.toContainText("PRIVATE_");

    session.release();
    await expect(thread).toContainText("Completed answer for this discussion.");
    await thread
      .getByLabel("Follow-up question", { exact: true })
      .fill("Explain further");
    await thread
      .getByRole("button", { name: "Send question", exact: true })
      .click();
    await expect(thread.locator("button[aria-expanded]")).toHaveAttribute(
      "aria-expanded",
      "false"
    );
    await expandThread(thread);
    await expect(thread).toContainText("Completed follow-up answer.");
    const state = await snapshot(page);
    expect(state.threads).toHaveLength(1);
    expect(state.threads[0]?.id).toBe(id);
    expect(state.threads[0]?.messages).toHaveLength(4);
    const requests = session.requests();
    expect(
      requests.filter((request) => request.path?.endsWith("/fork") === true)
    ).toEqual([
      expect.objectContaining({
        method: "post",
        path: `/api/session/${openCodeParentId}/fork`,
      }),
    ]);
    const prompts = requests.filter(
      (request) => request.path?.endsWith("/prompt") === true
    );
    expect(prompts).toHaveLength(2);
    const [firstPrompt, secondPrompt] = prompts;
    expect(firstPrompt?.path).toBe(secondPrompt?.path);
    expect(firstPrompt?.path).not.toContain(openCodeParentId);
    expect(firstPrompt?.input?.text).toContain("main.ts:2-2 (new)");
    expect(firstPrompt?.input?.text).toContain(
      "- 2 | +export const result = widget(2);"
    );
    expect(firstPrompt?.input?.text).not.toContain("UNRELATED_CONTEXT");
    expect(Buffer.byteLength(JSON.stringify(firstPrompt?.input))).toBeLessThan(
      4000
    );
    expect((await savedComments(page)) ?? []).toEqual([]);
    await page.screenshot({
      path: join(
        proofDir,
        `opencode-inline-thread-${testInfo.project.name}.png`
      ),
    });

    await thread
      .getByRole("button", { name: "Request change", exact: true })
      .click();
    await thread
      .getByLabel("Change request", { exact: true })
      .fill("Document the OpenCode call change.");
    await thread
      .getByRole("button", { name: "Save change request", exact: true })
      .click();
    await expect(thread).toHaveCount(0);
    await expect
      .poll(async () => await savedComments(page))
      .toEqual([
        expect.objectContaining({
          filePath: "main.ts",
          side: "new",
          text: "Document the OpenCode call change.",
        }),
      ]);
    const sent = page.waitForRequest(
      (request) =>
        request.url().endsWith("/api/feedback") && request.method() === "POST"
    );
    await page.getByRole("button", { name: /^Send feedback/iu }).click();
    const payload = feedbackOf(await sent);
    expect(payload.annotations).toHaveLength(1);
    expect(payload.annotations[0]?.text).toBe(
      "Document the OpenCode call change."
    );
    expect(payload.feedback).not.toMatch(
      /Why does OpenCode|Explain further|Completed answer|Completed follow-up|PRIVATE_/u
    );
    await expect
      .poll(session.output)
      .toContain("Document the OpenCode call change.");
  } finally {
    await session.close();
  }
});

for (const mobile of [false, true]) {
  test.describe(`agent opener on ${mobile ? "phone" : "desktop"}`, () => {
    test.use({ hasTouch: mobile });
    test("agent-started discussions sync, reply, resolve and convert", async ({
      page,
    }, testInfo) => {
      if (mobile) {
        await page.setViewportSize({ width: 390, height: 800 });
      }
      const session = await review(page);
      const second = await page.context().newPage();
      try {
        await second.goto(page.url());
        const diff = await reviewedDiff(page);
        const endpoint = new URL("/api/review-discussions", page.url()).href;
        const opening = {
          id: "agent-opening",
          serverSession: diff.serverSession,
          snapshotId: diff.snapshotId,
          role: "assistant",
          text: "Agent finding: removing this input may change retry behavior.",
          anchor: {
            filePath: "main.ts",
            lineStart: 2,
            lineEnd: 2,
            side: "old",
            scope: "line",
          },
        };
        const opened = await page.request.post(endpoint, { data: opening });
        expect(opened.status()).toBe(201);
        const openedAgain = await page.request.post(endpoint, {
          data: opening,
        });
        expect(openedAgain.status()).toBe(200);
        const openedSecond = await page.request.post(endpoint, {
          data: {
            ...opening,
            id: "agent-to-resolve",
            text: "Agent finding to dismiss.",
            anchor: { ...opening.anchor, side: "new" },
          },
        });
        expect(openedSecond.status()).toBe(201);
        expect(session.requests()).toEqual([]);
        const firstThread = page.locator(
          '[data-discussion-id="agent-opening"]'
        );
        const secondThread = second.locator(
          '[data-discussion-id="agent-opening"]'
        );
        await expect(firstThread).toContainText("Awaiting your reply");
        await expect(secondThread).toContainText("Awaiting your reply");
        await expandThread(secondThread);
        await expect(
          secondThread.getByText("Agent", { exact: true })
        ).toBeVisible();
        expect((await savedComments(page)) ?? []).toEqual([]);
        await secondThread
          .getByLabel("Follow-up question", { exact: true })
          .fill("Explain further: which behavior changes?");
        await secondThread
          .getByRole("button", { name: "Send question", exact: true })
          .click();
        await expect(
          secondThread.locator("button[aria-expanded]")
        ).toHaveAttribute("aria-expanded", "false");
        await expandThread(secondThread);
        await expect
          .poll(
            () =>
              session.requests().filter((r) => r.method === "turn/start").length
          )
          .toBe(1);
        const turn = session.requests().find((r) => r.method === "turn/start");
        const prompt = turn?.params?.input?.[0]?.text;
        expect(prompt).toContain(opening.text);
        expect(prompt).toContain("Reviewed patch");
        expect(prompt).toContain("main.ts:2-2 (old)");
        expect(prompt).toContain("Explain further: which behavior changes?");
        session.release();
        await expect(secondThread).toContainText("Completed follow-up answer.");
        await page.reload();
        await expandThread(firstThread);
        await expect(firstThread).toContainText("Completed follow-up answer.");
        await expect(firstThread).not.toContainText("PRIVATE_");
        const resolved = page.locator(
          '[data-discussion-id="agent-to-resolve"]'
        );
        await expandThread(resolved);
        await resolved
          .getByRole("button", { name: "Resolve", exact: true })
          .click();
        await expect(resolved).toHaveCount(0);
        await firstThread
          .getByRole("button", { name: "Request change", exact: true })
          .click();
        await firstThread
          .getByLabel("Change request", { exact: true })
          .fill("Keep the retry behavior explicit.");
        await firstThread
          .getByRole("button", { name: "Save change request", exact: true })
          .click();
        await expect(firstThread).toHaveCount(0);
        await expect(secondThread).toHaveCount(0);
        await expect
          .poll(async () => await savedComments(page))
          .toEqual([
            expect.objectContaining({
              filePath: "main.ts",
              lineStart: 2,
              lineEnd: 2,
              side: "old",
              text: "Keep the retry behavior explicit.",
            }),
          ]);
        await second.close();
        await page.reload();
        await page
          .getByRole("button", { name: "Restore", exact: true })
          .click();
        await page.screenshot({
          path: join(
            proofDir,
            `agent-opening-${mobile ? "phone" : "desktop"}-${testInfo.project.name}.png`
          ),
        });
        const sent = page.waitForRequest(
          (request) =>
            request.url().endsWith("/api/feedback") &&
            request.method() === "POST"
        );
        if (mobile) {
          await page
            .getByRole("button", { name: "Options", exact: true })
            .click();
        }
        await page.getByRole("button", { name: /^Send feedback/iu }).click();
        const payload = feedbackOf(await sent);
        expect(payload.annotations).toHaveLength(1);
        expect(payload.annotations[0]).toMatchObject({
          filePath: "main.ts",
          side: "old",
          text: "Keep the retry behavior explicit.",
        });
        expect(payload.feedback).not.toMatch(
          /Agent finding|Explain further|Completed follow-up/u
        );
        await expect
          .poll(session.output)
          .toContain("Keep the retry behavior explicit.");
      } finally {
        await second.close();
        await session.close();
      }
    });
  });
}

test("questions run separately while reviewing; only converted requests enter persisted final feedback", async ({
  page,
}, testInfo) => {
  const session = await review(page);
  try {
    const main = page.locator("diffs-container").first();
    await selectLine(page, main, 2, "deletions");
    await page
      .getByPlaceholder("Leave feedback...")
      .fill("Why did the old call change?");
    let loseResponse = true;
    await page.route("**/api/review-discussions", async (route) => {
      if (route.request().method() === "POST" && loseResponse) {
        loseResponse = false;
        // Accepted by the server; only its reply is lost.
        await route.fetch();
        await route.abort();
      } else {
        await route.continue();
      }
    });
    await page
      .locator(".review-toolbar")
      .getByRole("button", { name: "Ask agent", exact: true })
      .click();
    await expect(page.locator('.review-toolbar [role="alert"]')).toBeVisible();
    await expect(page.getByPlaceholder("Leave feedback...")).toHaveValue(
      "Why did the old call change?"
    );
    await page
      .locator(".review-toolbar")
      .getByRole("button", { name: "Ask agent", exact: true })
      .click();
    await expect(
      page.locator("diffs-container [data-discussion-id]")
    ).toContainText("Answering");
    await expandThread(page.locator("diffs-container [data-discussion-id]"));
    await expect(
      page
        .locator("diffs-container")
        .getByLabel("Follow-up question", { exact: true })
    ).toBeVisible();
    await page.unroute("**/api/review-discussions");
    await expect(
      page.getByRole("heading", { name: "Discussions", exact: true })
    ).toHaveCount(0);
    await expect(page.getByTitle("Ask agent", { exact: true })).toHaveCount(0);
    await expect
      .poll(async () => {
        const current = await snapshot(page);
        return current.threads.length;
      })
      .toBe(1);
    const questionBadge = page
      .locator(".file-tree-item")
      .filter({ hasText: "main.ts" })
      .getByLabel(/^1 unresolved question:/u);
    await expect(questionBadge).toBeVisible();

    // Selecting an unchanged reference while the first question runs must retain that question's old-side anchor.
    const token = main
      .locator('[data-additions] [data-line="2"] [data-char]')
      .filter({ hasText: /^widget$/u });
    await token.click({ modifiers: ["ControlOrMeta"] });
    const side = page.locator('[data-reference-file="helper.ts"]');
    await expect(side).toBeVisible();
    await selectLine(page, side, 2, "unified");
    await page
      .locator(".review-toolbar")
      .getByRole("button", { name: "Ask agent", exact: true })
      .click();
    await page
      .getByPlaceholder("Ask about this code...")
      .fill("Why multiply in the helper?");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await expect
      .poll(async () => {
        const found = await threadsIn(page, "answering");
        return found.length;
      })
      .toBe(2);
    await expect
      .poll(
        () =>
          session
            .requests()
            .filter((request) => request.method === "turn/start").length
      )
      .toBe(2);
    expect((await savedComments(page)) ?? []).toEqual([]);
    expect(session.output()).toBe("");
    await selectLine(page, main, 2, "additions");
    await page
      .getByPlaceholder("Leave feedback...")
      .fill("Keep the new call explicit.");
    await page
      .getByRole("button", { name: "Add Comment", exact: true })
      .click();
    expect(JSON.stringify(await snapshot(page))).not.toMatch(
      /PRIVATE_PARTIAL_TEXT|PRIVATE_REASONING_TEXT/u
    );
    await expect(page.locator("body")).not.toContainText("PRIVATE_");
    await expect
      .poll(async () => {
        const comments = await savedComments(page);
        return comments?.length;
      })
      .toBe(1);
    await page.reload();
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await expect
      .poll(async () => {
        const found = await threadsIn(page, "answering");
        return found.length;
      })
      .toBe(2);
    expect(
      session.requests().filter((request) => request.method === "turn/start")
    ).toHaveLength(2);

    session.release();
    await expect
      .poll(async () => {
        const found = await threadsIn(page, "answered");
        return found.length;
      })
      .toBe(2);
    const { threads } = await snapshot(page);
    const old = required(
      threads.find((thread) => thread.anchor.filePath === "main.ts")
    );
    const helper = required(
      threads.find((thread) => thread.anchor.filePath === "helper.ts")
    );
    expect(old.anchor).toMatchObject({ lineStart: 2, lineEnd: 2, side: "old" });
    expect(helper.anchor).toMatchObject({
      lineStart: 2,
      lineEnd: 2,
      side: "new",
    });
    const oldThread = page.locator(`[data-discussion-id="${old.id}"]`);
    await expandThread(oldThread);
    await expect(oldThread).toContainText(
      "Completed answer for this discussion."
    );
    await oldThread
      .getByLabel("Follow-up question", { exact: true })
      .fill("Explain further");
    await oldThread
      .getByRole("button", { name: "Send question", exact: true })
      .click();
    await expect(oldThread.locator("button[aria-expanded]")).toHaveAttribute(
      "aria-expanded",
      "false"
    );
    await expandThread(oldThread);
    await expect(oldThread).toContainText("Completed follow-up answer.");
    await expect(
      oldThread.getByText("Completed answer for this discussion.", {
        exact: true,
      })
    ).toBeHidden();
    await expect(
      oldThread.getByText("Completed follow-up answer.", { exact: true })
    ).toBeVisible();
    await oldThread.locator("summary").click();
    await expect(
      oldThread.getByText("Completed answer for this discussion.", {
        exact: true,
      })
    ).toBeVisible();
    await oldThread.locator("summary").click();
    await expect(
      oldThread.getByText("Completed answer for this discussion.", {
        exact: true,
      })
    ).toBeHidden();
    await page.screenshot({
      path: join(
        proofDir,
        `discussion-threads-${testInfo.project.name || "chromium"}.png`
      ),
    });
    const requests = session.requests();
    expect(
      requests.filter((request) => request.method === "thread/fork")
    ).toHaveLength(2);
    expect(
      requests
        .filter((request) => request.method === "thread/fork")
        .every((request) => request.params?.threadId === parentId)
    ).toBe(true);
    expect(
      requests.filter((request) => request.method === "thread/resume")
    ).toHaveLength(1);
    expect(
      requests.find((request) => request.method === "thread/resume")?.params
        ?.threadId
    ).not.toBe(parentId);

    // An answer and follow-ups do not resolve the thread.
    await expect(questionBadge).toBeVisible();
    await oldThread
      .getByRole("button", { name: "Resolve", exact: true })
      .click();
    await expect(questionBadge).toHaveCount(0);
    await expect(oldThread).toHaveCount(0);
    await main
      .locator('[data-additions] [data-line="2"] [data-char]')
      .filter({ hasText: /^widget$/u })
      .click({ modifiers: ["ControlOrMeta"] });
    const helperThread = page.locator(`[data-discussion-id="${helper.id}"]`);
    await expandThread(helperThread);
    await helperThread
      .getByRole("button", { name: "Request change", exact: true })
      .click();
    await helperThread
      .getByLabel("Change request", { exact: true })
      .fill("Document the helper multiplier.");
    await helperThread
      .getByRole("button", { name: "Save change request", exact: true })
      .click();
    await expect(helperThread).toHaveCount(0);
    await expect
      .poll(async () => await savedComments(page))
      .toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: "helper.ts",
            lineStart: 2,
            lineEnd: 2,
            side: "new",
            text: "Document the helper multiplier.",
          }),
          expect.objectContaining({
            filePath: "main.ts",
            lineStart: 2,
            lineEnd: 2,
            side: "new",
            text: "Keep the new call explicit.",
          }),
        ])
      );
    await expect
      .poll(async () => {
        const current = await snapshot(page);
        return current.threads.find((thread) => thread.id === helper.id)
          ?.conversionSaved;
      })
      .toBe(true);
    expect(session.output()).toBe("");

    await page.reload();
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await expect
      .poll(async () => {
        const current = await snapshot(page);
        return current.threads.map((thread) => thread.status).toSorted();
      })
      .toEqual(["converted", "resolved"]);
    const sent = page.waitForRequest(
      (request) =>
        request.url().endsWith("/api/feedback") && request.method() === "POST"
    );
    await page.getByRole("button", { name: "Send Feedback" }).click();
    const payload = feedbackOf(await sent);
    expect(payload.annotations).toHaveLength(2);
    expect(payload.annotations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: "helper.ts",
          side: "new",
          text: "Document the helper multiplier.",
        }),
        expect.objectContaining({
          filePath: "main.ts",
          side: "new",
          text: "Keep the new call explicit.",
        }),
      ])
    );
    expect(payload.feedback).not.toMatch(
      /Why did|Why multiply|Completed answer|Explain further|PRIVATE_/u
    );
    await expect
      .poll(session.output)
      .toContain("Document the helper multiplier.");
  } finally {
    await session.close();
  }
});

test("interrupted conversion preserves existing draft; deleting a saved converted comment survives reload", async ({
  page,
}) => {
  const session = await review(page);
  try {
    await selectLine(
      page,
      page.locator("diffs-container").first(),
      2,
      "additions"
    );
    await page
      .getByPlaceholder("Leave feedback...")
      .fill("Preserve my ordinary comment.");
    await page
      .getByRole("button", { name: "Add Comment", exact: true })
      .click();
    await expect
      .poll(async () => {
        const comments = await savedComments(page);
        return comments?.length;
      })
      .toBe(1);
    await askOnLine(page, "What should change here?");
    session.release();
    await expect
      .poll(async () => {
        const current = await snapshot(page);
        return current.threads[0]?.status;
      })
      .toBe("answered");
    const {
      threads: [asked],
    } = await snapshot(page);
    const { id } = required(asked);
    const thread = page.locator(`[data-discussion-id="${id}"]`);
    await expandThread(thread);
    await thread
      .getByRole("button", { name: "Request change", exact: true })
      .click();
    await thread
      .getByLabel("Change request", { exact: true })
      .fill("Disposable converted request.");
    // Simulate losing the browser after conversion is durable but before the ordinary draft saves.
    await page.route("**/api/draft", async (route) => {
      await (route.request().method() === "POST"
        ? route.abort()
        : route.continue());
    });
    await thread
      .getByRole("button", { name: "Save change request", exact: true })
      .click();
    await expect
      .poll(async () => {
        const current = await snapshot(page);
        return current.threads[0]?.status;
      })
      .toBe("converted");
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Restore", exact: true })
    ).toBeVisible();
    await page.unroute("**/api/draft");
    // Let the normal draft debounce expire while the person has not chosen Restore yet.
    await page.waitForTimeout(1500);
    expect(await savedComments(page)).toEqual([
      expect.objectContaining({ text: "Preserve my ordinary comment." }),
    ]);
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await expect
      .poll(async () => {
        const comments = await savedComments(page);
        return comments?.length;
      })
      .toBe(2);
    await expect
      .poll(async () => {
        const current = await snapshot(page);
        return current.threads[0]?.conversionSaved;
      })
      .toBe(true);
    await page.getByTitle("Annotations", { exact: true }).click();
    const card = page
      .locator("aside .group")
      .filter({ hasText: "Disposable converted request." });
    await card.hover();
    await card.getByTitle("Delete", { exact: true }).click();
    await expect
      .poll(async () => {
        const comments = await savedComments(page);
        return comments?.length;
      })
      .toBe(1);
    await page.reload();
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await page.waitForTimeout(1500);
    expect(await savedComments(page)).toEqual([
      expect.objectContaining({ text: "Preserve my ordinary comment." }),
    ]);
    const blocked = await snapshot(page);
    expect(blocked.threads[0]?.conversionSaved).toBe(true);
    expect(session.output()).toBe("");
  } finally {
    await session.close();
  }
});

test("failed initial draft read blocks conversion until saved comments load successfully", async ({
  page,
}) => {
  await page.route("**/api/draft", async (route) => {
    await (route.request().method() === "GET"
      ? route.abort()
      : route.continue());
  });
  const session = await review(page);
  try {
    await askOnLine(page, "Can we clarify this review?");
    session.release();
    await expect
      .poll(async () => {
        const current = await snapshot(page);
        return current.threads[0]?.status;
      })
      .toBe("answered");
    const {
      threads: [asked],
    } = await snapshot(page);
    const { id } = required(asked);
    const thread = page.locator(`[data-discussion-id="${id}"]`);
    await expandThread(thread);
    await expect(
      thread.getByRole("button", { name: "Request change", exact: true })
    ).toBeDisabled();
    await expect(thread).toContainText(/reload before requesting changes/iu);
    const reloaded = await snapshot(page);
    expect(reloaded.threads[0]?.status).toBe("answered");
    await page.unroute("**/api/draft");
    await page.reload();
    await expandThread(thread);
    await expect(
      thread.getByRole("button", { name: "Request change", exact: true })
    ).toBeEnabled();
    await thread
      .getByRole("button", { name: "Request change", exact: true })
      .click();
    await thread
      .getByLabel("Change request", { exact: true })
      .fill("Only save once existing comments are loaded.");
    await thread
      .getByRole("button", { name: "Save change request", exact: true })
      .click();
    await expect
      .poll(async () => await savedComments(page))
      .toEqual([
        expect.objectContaining({
          filePath: "main.ts",
          scope: "line",
          side: "new",
          lineStart: 2,
          text: "Only save once existing comments are loaded.",
        }),
      ]);
    await expect
      .poll(async () => {
        const current = await snapshot(page);
        return current.threads[0]?.conversionSaved;
      })
      .toBe(true);
    expect(session.output()).toBe("");
  } finally {
    await session.close();
  }
});

for (const failure of ["ended", "disconnected"] as const) {
  test(`${failure} review retains initial and follow-up drafts and offers recovery`, async ({
    page,
  }) => {
    const session = await review(page);
    try {
      const main = page.locator("diffs-container").first();
      await selectLine(page, main, 2, "deletions");
      await page.getByPlaceholder("Leave feedback...").fill("First question");
      await page
        .locator(".review-toolbar")
        .getByRole("button", { name: "Ask agent", exact: true })
        .click();
      await expandThread(page.locator("diffs-container [data-discussion-id]"));
      const followUp = page.getByLabel("Follow-up question", { exact: true });
      await followUp.fill("Unsent follow-up");
      await selectLine(page, main, 2, "additions");
      await page
        .locator(".review-toolbar")
        .getByRole("button", { name: "Ask agent", exact: true })
        .click();
      const input = page.getByPlaceholder("Ask about this code...");
      await input.fill("Unsent initial question");
      await page.route("**/api/review-discussions**", async (route) => {
        await (failure === "ended"
          ? route.fulfill({
              status: 410,
              contentType: "text/plain",
              body: "Review has ended or is unavailable",
            })
          : route.abort());
      });
      await page.getByRole("button", { name: "Ask", exact: true }).click();
      await expect(
        page
          .getByRole("alert")
          .filter({
            hasText:
              failure === "ended"
                ? "This review has ended"
                : "Cannot reach this review",
          })
          .first()
      ).toBeVisible();
      await expect(input).toHaveValue("Unsent initial question");
      await expect(followUp).toHaveValue("Unsent follow-up");
      const downloading = page.waitForEvent("download");
      await page
        .getByRole("button", { name: "Download saved questions", exact: true })
        .click();
      const download = await downloading;
      const saved = readJsonFile(
        isShape({ questions: isRecord }),
        await download.path()
      );
      expect(JSON.stringify(saved)).toContain("Unsent initial question");
      expect(JSON.stringify(saved)).toContain("Unsent follow-up");
      expect(Object.values(saved.questions)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            anchor: expect.objectContaining({
              filePath: "main.ts",
              lineStart: 2,
              side: "new",
            }),
          }),
        ])
      );
      expect(session.output()).toBe("");
    } finally {
      await session.close();
    }
  });
}

for (const width of [390, 1440]) {
  test.describe(`discussion layout at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: width === 390 });
    test("thread Markdown renders tables and Mermaid while malformed diagrams retain their source", async ({
      page,
      context,
    }) => {
      const table =
        "| Step | Result |\n| --- | --- |\n| Start | **Ready** |\n| Finish | Saved |";
      const draftText = `# Reply\n\n${table}`;
      const answer = `# Lifecycle\n\n${
        table
      }\n\n1. Start the task\n2. Save the result\n\n> Keep the snapshot.\n\n\`\`\`mermaid\nflowchart LR\n  Start --> Save\n  Save --> exec["withBuiltinWebTools sets executor.BillSearches = true<br/>(model_engines/utils.go:209)"]\n  exec --> cfg["config: emit_builtin_tool_usage: true"]\n\`\`\`\n\n\`\`\`mermaid\nthis is not a diagram\n\`\`\`\n\n\`\`\`draft\n${
        draftText
      }\n\`\`\`\n\n<img src="/missing-thread-image" onerror="window.threadHtmlExecuted=true"><script>window.threadHtmlExecuted=true</script>`;
      const session = await review(page, answer);
      try {
        await context.grantPermissions(["clipboard-read", "clipboard-write"]);
        await selectLine(
          page,
          page.locator("diffs-container").first(),
          2,
          width === 390 ? "unified" : "additions"
        );
        await page
          .getByPlaceholder("Leave feedback...")
          .fill(`## Question\n\n${table}`);
        await page
          .getByRole("button", { name: "Ask agent", exact: true })
          .click();
        session.release();
        const thread = page.locator("diffs-container [data-discussion-id]");
        await expect(thread).toContainText("Answered");
        await expandThread(thread);
        await expect(
          thread.getByRole("heading", { name: "Question", exact: true })
        ).toBeVisible();
        await expect(
          thread.getByRole("heading", { name: "Lifecycle", exact: true })
        ).toBeVisible();
        await expect(thread.locator("table")).toHaveCount(2);
        await expect(thread.locator("blockquote")).toContainText(
          "Keep the snapshot."
        );
        const diagrams = thread.locator('[data-diagram-block="mermaid"]');
        await expect(diagrams).toHaveCount(2);
        const graph = diagrams.first();
        await expect(graph.locator("[data-diagram-svg] svg")).toBeVisible({
          timeout: 30_000,
        });
        await expect(graph.locator("[data-diagram-svg]")).toContainText(
          "Start"
        );
        await expect(graph.locator("[data-diagram-svg]")).toContainText("Save");
        // Labels are measured outside the thread's prose; its wrapping and <p> sizes must not clip them.
        expect(
          await graph.locator("foreignObject").evaluateAll((objects) =>
            objects
              .filter((object) => {
                const label = object.firstElementChild;
                if (!label) {
                  throw new Error("Missing diagram label");
                }
                return (
                  label.scrollWidth >
                    Number(object.getAttribute("width")) + 1 ||
                  label.scrollHeight > Number(object.getAttribute("height")) + 1
                );
              })
              .map((object) => object.textContent)
          )
        ).toEqual([]);
        await expect(diagrams.last()).toContainText("Mermaid Error");
        await expect(diagrams.last().locator("pre").last()).toContainText(
          "this is not a diagram"
        );
        await expect(thread.locator("script, [onerror]")).toHaveCount(0);
        expect(
          await page.evaluate(() => window.threadHtmlExecuted)
        ).toBeUndefined();
        await expect
          .poll(
            async () =>
              await thread.evaluate((el) => el.scrollWidth - el.clientWidth)
          )
          .toBeLessThanOrEqual(1);
        await graph.scrollIntoViewIfNeeded();
        await page.screenshot({
          path: join(proofDir, `thread-markdown-${width}.png`),
        });
        await graph.hover();
        await graph
          .getByRole("button", { name: "Show source", exact: true })
          .click();
        await expect(graph.locator("pre")).toContainText("Start --> Save");
        await thread
          .getByRole("button", { name: "Copy response", exact: true })
          .click();
        expect(
          await page.evaluate(async () => await navigator.clipboard.readText())
        ).toBe(answer);
        await thread
          .getByRole("button", { name: "Copy draft", exact: true })
          .click();
        expect(
          await page.evaluate(async () => await navigator.clipboard.readText())
        ).toBe(draftText);
      } finally {
        await session.close();
      }
    });
    test("sent questions collapse and agent replies offer response and draft copying", async ({
      page,
      context,
    }) => {
      const draftText =
        "**Ready to send**\n\n- Keep the guard\n  - Preserve errors\n\n```go\n  run()\n```";
      const answer = `Proposed reply:\n\n\`\`\`\`draft\n${draftText}\n\`\`\`\`\n\nExplanation outside the draft.`;
      const session = await review(page, answer);
      try {
        await context.grantPermissions(["clipboard-read", "clipboard-write"]);
        await selectLine(
          page,
          page.locator("diffs-container").first(),
          2,
          width === 390 ? "unified" : "additions"
        );
        await page.getByPlaceholder("Leave feedback...").fill("Draft a reply");
        await page
          .getByRole("button", { name: "Ask agent", exact: true })
          .click();
        const thread = page.locator("diffs-container [data-discussion-id]");
        const header = thread.locator("button[aria-expanded]");
        await expect(header).toHaveAttribute("aria-expanded", "false");
        await expect(header).toContainText("Answering");
        session.release();
        await expect(header).toContainText("Answered");
        await expect(header).toContainText("Unread");
        await expect(header).toHaveAttribute("aria-expanded", "false");
        await expandThread(thread);
        await thread
          .getByRole("button", { name: "Copy response", exact: true })
          .click();
        expect(
          await page.evaluate(async () => await navigator.clipboard.readText())
        ).toBe(answer);
        await thread
          .getByRole("button", { name: "Copy draft", exact: true })
          .click();
        expect(
          await page.evaluate(async () => await navigator.clipboard.readText())
        ).toBe(draftText);
        await thread
          .getByLabel("Follow-up question", { exact: true })
          .fill("Explain further");
        await page.route(
          "**/api/review-discussions/*/messages",
          async (route) => {
            await route.fulfill({
              status: 503,
              json: { error: "Please retry" },
            });
          }
        );
        await thread
          .getByRole("button", { name: "Send question", exact: true })
          .click();
        await expect(thread.getByRole("alert")).toContainText("Please retry");
        await expect(header).toHaveAttribute("aria-expanded", "true");
        await expect(
          thread.getByLabel("Follow-up question", { exact: true })
        ).toHaveValue("Explain further");
        await page.unroute("**/api/review-discussions/*/messages");
        await thread
          .getByLabel("Follow-up question", { exact: true })
          .press("Control+Enter");
        await expect(header).toHaveAttribute("aria-expanded", "false");
        await expect
          .poll(async () => {
            const current = await snapshot(page);
            return current.threads[0]?.messages.length;
          })
          .toBe(4);
        await expect(header).toHaveAttribute("aria-expanded", "false");
        await expandThread(thread);
        await expect(
          thread.getByRole("button", { name: "Copy draft", exact: true }).last()
        ).toBeVisible();
      } finally {
        await session.close();
      }
    });
    test("long questions and answers fit the review pane while code scrolls locally", async ({
      page,
    }, testInfo) => {
      const prose =
        "Explain how this change affects the remaining references. ".repeat(24);
      const token = "very_long_identifier_".repeat(40);
      const question = `${prose}\n\n${token}\n\n\`${token}\``;
      const answer = `${prose}\n\n[Detailed explanation ${token}](https://example.invalid)\n\n\`\`\`ts\nconst result = "${token}";\n\`\`\``;
      const session = await review(page, answer);
      try {
        const main = page.locator("diffs-container").first();
        await selectLine(
          page,
          main,
          2,
          width === 390 ? "unified" : "additions"
        );
        await page.getByPlaceholder("Leave feedback...").fill(question);
        await page
          .getByRole("button", { name: "Ask agent", exact: true })
          .click();
        const thread = main.locator("[data-discussion-id]");
        await expandThread(thread);
        await expect(
          thread.getByLabel("Follow-up question", { exact: true })
        ).toBeVisible();
        const fits = async () =>
          await thread.evaluate((el) => ({
            overflow: el.scrollWidth - el.clientWidth,
            width: el.getBoundingClientRect().width,
            viewport: window.innerWidth,
          }));
        await expect
          .poll(async () => {
            const { overflow } = await fits();
            return overflow;
          })
          .toBeLessThanOrEqual(1);
        const drawn = await fits();
        expect(drawn.width).toBeLessThan(width);
        session.release();
        await expect(thread).toContainText("Answered");
        await expect(thread.locator("pre")).toBeVisible();
        await expect
          .poll(async () => {
            const { overflow } = await fits();
            return overflow;
          })
          .toBeLessThanOrEqual(1);
        const code = thread.locator("pre");
        expect(
          await code.evaluate((el) => el.scrollWidth > el.clientWidth)
        ).toBe(true);
        await code.evaluate((el) => {
          el.scrollLeft = 80;
        });
        expect(await code.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
        await thread
          .getByLabel("Follow-up question", { exact: true })
          .fill("Keep this unsent follow-up.");
        await page.setViewportSize({
          width: width === 390 ? 600 : 1000,
          height: 900,
        });
        await expect
          .poll(async () => {
            const { overflow } = await fits();
            return overflow;
          })
          .toBeLessThanOrEqual(1);
        await expect(
          thread.getByLabel("Follow-up question", { exact: true })
        ).toHaveValue("Keep this unsent follow-up.");
        await page.screenshot({
          path: join(
            proofDir,
            `discussion-wrap-${width}-${testInfo.project.name}.png`
          ),
        });
      } finally {
        await session.close();
      }
    });
  });
}

test.describe("touch annotation actions", () => {
  test.use({ viewport: { width: 390, height: 900 }, hasTouch: true });
  test("comments can be edited, cancelled and deleted with visible touch controls", async ({
    page,
  }) => {
    const session = await review(page);
    try {
      const main = page.locator("diffs-container").first();
      await selectLine(page, main, 2, "unified");
      await page.getByPlaceholder("Leave feedback...").fill("Original comment");
      await page
        .getByRole("button", { name: "Add Comment", exact: true })
        .tap();
      const card = main.locator("[data-annotation-id]");
      await expect(card).toContainText("Original comment");
      const edit = card.getByTitle("Edit", { exact: true });
      // A transparent action is still technically clickable; assert it can be seen without hover.
      expect(
        await edit.evaluate((el) => {
          const parent = el.parentElement;
          if (!parent) {
            throw new Error("Missing parentElement");
          }
          return getComputedStyle(parent).opacity;
        })
      ).toBe("1");
      const size = await edit.boundingBox();
      expect(required(size).width).toBeGreaterThanOrEqual(44);
      expect(required(size).height).toBeGreaterThanOrEqual(44);
      await edit.tap();
      await page
        .getByPlaceholder("Leave feedback...")
        .fill("Discard this edit");
      await page.getByRole("button", { name: "Cancel", exact: true }).tap();
      await expect(card).toContainText("Original comment");
      await edit.tap();
      await page.getByPlaceholder("Leave feedback...").fill("Updated comment");
      await page.getByRole("button", { name: "Update", exact: true }).tap();
      await expect
        .poll(async () => {
          const comments = await savedComments(page);
          return comments?.[0]?.text;
        })
        .toBe("Updated comment");
      await edit.tap();
      await page
        .getByRole("button", { name: "Delete annotation", exact: true })
        .tap();
      await expect(card).toHaveCount(0);
      await expect(page.getByPlaceholder("Leave feedback...")).toHaveCount(0);
      await expect
        .poll(async () => {
          const comments = await savedComments(page);
          return comments ?? [];
        })
        .toEqual([]);
    } finally {
      await session.close();
    }
  });
});

test("guided review forks the launching session and keeps normal guide persistence and export", async ({
  page,
}, testInfo) => {
  const guide = {
    title: "Session context guide",
    intent: "Explain the changed call",
    sections: [
      {
        title: "Adjust widget input",
        overview: "The conversation explains why the input changes.",
        diffs: [{ file: "main.ts" }],
      },
    ],
    unplacedFiles: [],
  };
  const session = await review(page, JSON.stringify(guide));
  try {
    await page.getByRole("button", { name: "Guide", exact: true }).click();
    await expect(page.getByText(/Uses a fork of your Codex/u)).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Engine", exact: true })
    ).toHaveCount(0);
    await page
      .getByRole("button", { name: "Generate guide", exact: true })
      .click();
    await expect
      .poll(
        () =>
          session.requests().filter((r) => r.method === "thread/fork").length
      )
      .toBe(1);
    const fork = session.requests().find((r) => r.method === "thread/fork");
    expect(fork?.params?.threadId).toBe(parentId);
    expect(session.requests().some((r) => r.method === "thread/start")).toBe(
      false
    );
    session.release();
    await expect(page.getByText("Adjust widget input").first()).toBeVisible();
    const completed = await bodyAs(
      isShape({
        jobs: isListOf(
          isShape({ id: isText, provider: isText, status: isText })
        ),
      }),
      await page.request.get(new URL("/api/agents/jobs", page.url()).href)
    );
    const guideJob = required(
      completed.jobs.find((job) => job.provider === "guide")
    );
    expect(guideJob.status).toBe("done");
    const saved = await bodyAs(
      isShape({
        sections: isListOf(
          isShape({ diffs: isListOf(isShape({ file: isText })) })
        ),
      }),
      await page.request.get(
        new URL(`/api/guide/${guideJob.id}`, page.url()).href
      )
    );
    expect(saved.sections[0]?.diffs[0]?.file).toBe("main.ts");
    const exported = await page.evaluate(async (id) => {
      const response = await fetch(`/api/guide/${id}/export`);
      return { status: response.status, text: await response.text() };
    }, guideJob.id);
    expect(exported.status).toBe(200);
    expect(exported.text).toContain("Session context guide");
    await page.screenshot({
      path: join(proofDir, `guide-fork-${testInfo.project.name}.png`),
    });
    await page.reload();
    // Completed guides reopen automatically when the jobs snapshot arrives.
    await expect(page.getByText("Adjust widget input").first()).toBeVisible();
  } finally {
    await session.close();
  }
});

test.describe("last-line touch comments", () => {
  test.use({ viewport: { width: 390, height: 700 }, hasTouch: true });
  for (const surface of ["all-files", "file"]) {
    for (const side of ["old", "new"]) {
      test(`the plus at the bottom opens a composer (${surface}, ${side})`, async ({
        page,
        browserName,
      }, testInfo) => {
        const session = await review(
          page,
          undefined,
          side === "old" ? "deleted" : true
        );
        try {
          if (surface === "file") {
            const row = page.getByRole("button", {
              name: /^Mark as viewed M main.ts/u,
            });
            if (!(await row.isVisible())) {
              await page
                .getByRole("button", {
                  name: "Open review navigation",
                  exact: true,
                })
                .tap();
            }
            await row.tap();
          }
          const viewer = page.locator("diffs-container").first();
          await viewer.evaluate((el) => {
            let viewport = el.parentElement;
            while (
              viewport &&
              !(
                viewport.scrollHeight > viewport.clientHeight &&
                /auto|scroll/u.test(getComputedStyle(viewport).overflowY)
              )
            ) {
              viewport = viewport.parentElement;
            }
            if (!viewport) {
              throw new Error("Missing diff scroller");
            }
            viewport.scrollTop = viewport.scrollHeight;
          });
          const lines = page.locator('diffs-container [data-line="160"]');
          const line = side === "new" ? lines.last() : lines.first();
          await expect(line).toBeVisible();
          const numbers = page.locator(
            'diffs-container [data-column-number="160"]'
          );
          const number = side === "new" ? numbers.last() : numbers.first();
          const open = async () => {
            if (surface === "all-files") {
              await line.tap();
            }
            await number.tap();
            if (
              !(await page.getByPlaceholder("Leave feedback...").isVisible())
            ) {
              await number.locator("[data-utility-button]").tap();
            }
          };
          await open();
          const composer = page.getByPlaceholder("Leave feedback...");
          await expect(composer).toBeVisible();
          await composer.fill("Comment on the very last line");
          // Firefox already ignores touch backdrop dismissal; Escape exercises draft retention there.
          await (browserName === "firefox"
            ? page.keyboard.press("Escape")
            : page.touchscreen.tap(195, 690));
          await expect(composer).not.toBeVisible();
          await (surface === "file" ? line.tap() : open());
          await expect(composer).toHaveValue("Comment on the very last line");
          await page.screenshot({
            path: join(
              proofDir,
              `last-line-${surface}-${side}-${testInfo.project.name}.png`
            ),
          });
          await page
            .getByRole("button", { name: "Add Comment", exact: true })
            .tap();
          await expect
            .poll(async () => {
              const comments = await savedComments(page);
              return comments?.map((a) => ({
                filePath: a.filePath,
                lineStart: a.lineStart,
                lineEnd: a.lineEnd,
                side: a.side,
                text: a.text,
              }));
            })
            .toEqual([
              {
                filePath: "main.ts",
                lineStart: 160,
                lineEnd: 160,
                side,
                text: "Comment on the very last line",
              },
            ]);
        } finally {
          await session.close();
        }
      });
    }
  }
});

test("quiet answers keep waiting, finish late or cancel without losing the question", async ({
  page,
}, testInfo) => {
  const session = await review(page);
  try {
    await askOnLine(page, "Why is this still running?");
    await expect
      .poll(async () => {
        const current = await snapshot(page);
        return current.threads[0]?.activity?.lastActivityAt;
      })
      .toBeTruthy();
    const {
      threads: [firstThread],
    } = await snapshot(page);
    const first = required(firstThread);
    const thread = page.locator(`[data-discussion-id="${first.id}"]`).first();
    await expandThread(thread);
    await page.clock.setFixedTime(Date.now() + 20 * 60_000);
    await expect(
      thread.getByRole("button", { name: "Keep waiting", exact: true })
    ).toBeVisible();
    const quiet = await snapshot(page);
    expect(quiet.threads[0]?.status).toBe("answering");
    expect(await thread.textContent()).not.toContain("PRIVATE_");
    await page.screenshot({
      path: join(proofDir, `quiet-answer-${testInfo.project.name}.png`),
    });
    await thread
      .getByRole("button", { name: "Keep waiting", exact: true })
      .click();
    await expect
      .poll(async () => {
        const current = await snapshot(page);
        return current.threads[0]?.activity?.waitRequestedAt;
      })
      .toBeTruthy();
    const {
      threads: [waitingThread],
    } = await snapshot(page);
    const waiting = required(waitingThread);
    expect(waiting.activity?.lastActivityAt).toBe(
      first.activity?.lastActivityAt
    );
    expect(
      session.requests().filter((r) => r.method === "thread/fork")
    ).toHaveLength(1);
    await page.clock.setFixedTime(Date.now());
    await expect(
      thread.getByRole("button", { name: "Keep waiting", exact: true })
    ).toHaveCount(0);
    await page.clock.setFixedTime(Date.now() + 20 * 60_000);
    await expect(
      thread.getByRole("button", { name: "Keep waiting", exact: true })
    ).toBeVisible();
    session.release();
    await expect(
      thread.getByText("Completed answer for this discussion.", { exact: true })
    ).toBeVisible();
    expect(await thread.textContent()).not.toContain("PRIVATE_");
    await expect(
      thread.getByRole("button", { name: "Cancel answer", exact: true })
    ).toHaveCount(0);
  } finally {
    await session.close();
  }

  // A separate held answer proves cancellation, rather than racing a completed result.
  await page.clock.setFixedTime(Date.now());
  const cancelled = await review(page);
  try {
    await askOnLine(page, "Please explain the guard");
    await expect
      .poll(async () => {
        const current = await snapshot(page);
        return current.threads[0]?.activity?.lastActivityAt;
      })
      .toBeTruthy();
    const {
      threads: [firstThread],
    } = await snapshot(page);
    const first = required(firstThread);
    const thread = page.locator(`[data-discussion-id="${first.id}"]`).first();
    await expandThread(thread);
    await thread
      .getByRole("button", { name: "Cancel answer", exact: true })
      .click();
    await expect(thread.getByRole("alert")).toContainText("cancelled");
    const afterCancel = await snapshot(page);
    expect(afterCancel.threads[0]?.messages).toHaveLength(1);
    await thread
      .getByRole("textbox", { name: "Follow-up question", exact: true })
      .fill("Explain further");
    await thread
      .getByRole("button", { name: "Send question", exact: true })
      .click();
    await expect(thread.locator("button[aria-expanded]")).toHaveAttribute(
      "aria-expanded",
      "false"
    );
    await expandThread(thread);
    await expect
      .poll(
        () =>
          cancelled.requests().filter((r) => r.method === "thread/resume")
            .length
      )
      .toBe(1);
    cancelled.release();
    await expect(
      thread.getByText("Completed follow-up answer.", { exact: true })
    ).toBeVisible();
    const afterFollowUp = await snapshot(page);
    expect(afterFollowUp.threads[0]?.messages).toHaveLength(3);
  } finally {
    await cancelled.close();
  }
});

for (const surface of ["all", "file"] as const) {
  test(`mixed-side questions and saved ranges remain inline in the ${surface} view`, async ({
    page,
  }) => {
    const session = await review(page, undefined, "offset");
    try {
      const seeded = await page.evaluate(
        async (diff) => {
          const response = await fetch("/api/review-discussions", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              serverSession: diff.serverSession,
              snapshotId: diff.snapshotId,
              id: "legacy-range",
              role: "assistant",
              text: "Existing range explanation",
              anchor: {
                filePath: "main.ts",
                lineStart: 18,
                lineEnd: 28,
                side: "old",
                scope: "line",
              },
            }),
          });
          return response.status;
        },
        await reviewedDiff(page)
      );
      expect(seeded).toBe(201);
      if (surface === "file") {
        await page
          .locator(".file-tree-item")
          .filter({ hasText: "main.ts" })
          .click();
      }
      await expect(
        page.locator('diffs-container [data-discussion-id="legacy-range"]')
      ).toBeVisible();
      await page.getByRole("button", { name: "Unified", exact: true }).click();
      await page.evaluate(() => {
        const host = [...document.querySelectorAll("diffs-container")].find(
          (node) => node.shadowRoot?.querySelector('[data-line="28"]')
        );
        if (!host) {
          throw new Error("Missing match");
        }
        const root = host.shadowRoot;
        if (!root) {
          throw new Error("Missing shadowRoot");
        }
        const first = root.querySelector(
          '[data-content] [data-line="18"][data-line-type="change-deletion"]'
        );
        if (!first) {
          throw new Error(
            'Missing [data-content] [data-line="18"][data-line-type="change-deletion"]'
          );
        }
        const last = root.querySelector(
          '[data-content] [data-line="28"][data-line-type="change-addition"]'
        );
        if (!last) {
          throw new Error(
            'Missing [data-content] [data-line="28"][data-line-type="change-addition"]'
          );
        }
        const range = document.createRange();
        range.setStart(first, 0);
        range.setEnd(last, last.childNodes.length);
        // Chromium's own ShadowRoot.getSelection: the DOM types leave it out.
        const getSelection: unknown = Reflect.get(root, "getSelection");
        const selection: unknown =
          typeof getSelection === "function"
            ? Reflect.apply(getSelection, root, [])
            : null;
        if (!(selection instanceof Selection)) {
          throw new TypeError("Missing the shadow root's selection");
        }
        selection.removeAllRanges();
        selection.addRange(range);
        host.dispatchEvent(
          new MouseEvent("mouseup", { bubbles: true, composed: true })
        );
      });
      await page
        .getByPlaceholder("Leave feedback...")
        .fill("Explain this mixed selection");
      await page
        .getByRole("button", { name: "Ask agent", exact: true })
        .click();
      const question = page
        .locator("diffs-container [data-discussion-id]")
        .filter({ hasText: "Explain this mixed selection" });
      await expect(question).toBeVisible();
      const state = await snapshot(page);
      const added = state.threads.find(
        (thread) => thread.id !== "legacy-range"
      );
      expect(added?.anchor).toMatchObject({
        lineStart: 28,
        lineEnd: 28,
        side: "new",
      });
      session.release();
      await expandThread(question);
      await expect(question).toContainText("Completed answer");
    } finally {
      await session.close();
    }
  });
}
