import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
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

/** Real desktop review, isolated repository/data directory; never opens or replaces a user's session. */
import { chromium, firefox, webkit, expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { inOrder } from "../helpers/in-order";
import {
  bodyAs,
  checked,
  isAnything,
  isListOf,
  isOptional,
  isRecord,
  isShape,
  isText,
  parseAs,
  required,
} from "../helpers/values";

const { join, resolve } = nodePath;

const binary = resolve(
  process.env.PLANNOTATOR_E2E_BINARY ?? ".local/plannotator"
);
const proofDir = resolve(
  process.env.PLANNOTATOR_E2E_PROOF_DIR ?? ".local/proof/references"
);
const definition = ":1 export function widget(value: number) {";
const otherReference = ":2 export const next = widget(2);";

declare global {
  interface Window {
    /** How many lines each diff sent to the highlight worker had. */
    __highlightSizes: number[];
  }
}

type Methods = boolean | "go";
type Guided = boolean | "running" | "rich" | "layout" | "docstring";

/** The method file's changed lines start here. */
const methodLineOf = (methods: Methods) => (methods === "go" ? 53 : 54);
const methodFileOf = (methods: Methods) =>
  methods === "go" ? "methods.go" : "methods.py";

/** A long file with one method, before and after the change under review. */
const methodSources = (methods: Methods): { before: string; after: string } => {
  if (methods === "go") {
    const goSource = `package example\n${"// before method\n".repeat(
      19
    )}type Runner struct{}\nfunc (r *Runner) Run(value int) int {\n${Array.from(
      { length: 240 },
      (_, i) => `  v${i} := ${i}; _ = v${i}\n`
    ).join("")}  return value\n}\n${"// unrelated tail\n".repeat(80)}`;
    return {
      before: goSource,
      after: goSource
        .replace("v30 := 30", "added := 1; _ = added\n  v30 := 300")
        .replace("v190 := 190", "v190 := 1900"),
    };
  }
  const methodSource = `${"# before method\n".repeat(
    20
  )}class Runner:\n    @staticmethod\n    def run(value):\n${Array.from(
    { length: 240 },
    (_, i) => `        v${i} = ${i}\n`
  ).join("")}        return value\n${"# unrelated tail\n".repeat(80)}`;
  return {
    before: methodSource,
    after: methodSource
      .replace("v30 = 30", "v30 = 300\n        added = 1")
      .replace("v190 = 190", "v190 = 1900"),
  };
};

/** `addedLines` lines of a new file, with one call near line 240. */
const addedSource = (addedLines: number): string =>
  Array.from({ length: addedLines }, (_, i) => {
    if (i === 9) {
      return "\n";
    }
    return i === Math.min(239, addedLines - 1)
      ? "const result = widget(7);\n"
      : `export const row${i} = { name: 'cold reference row ${i}', value: ${i}, enabled: true };\n`;
  }).join("");

/** The guide the fake organizer answers with. */
const walkthrough = (methods: Methods, addedLines: number, guided: Guided) => {
  const methodLine = methodLineOf(methods);
  const methodFile = methodFileOf(methods);
  const explanation =
    "**Lifecycle**\n\n| Step | Result |\n| --- | --- |\n| Start | Ready |\n\n```mermaid\nflowchart TD\n  Start[client replays carrier] --> O[filterToolCallMessages: ownership]\n  O -->|own carrier| F{filterReasoningForStep}\n  F --> Finish\n```";
  return {
    focused: true,
    title: "Reference navigation walkthrough",
    intent: "Follow the calls to their implementation.",
    sections: [
      ...(guided === "layout"
        ? [
            {
              title: "Lifecycle overview",
              overview:
                "Start with the feature lifecycle before reading its implementation.",
              diffs: [],
            },
          ]
        : []),
      {
        title: "Callers",
        overview: guided === "rich" ? explanation : "Existing call sites.",
        diffs: ["a-main.ts", "b-other.ts", "c-distant.ts"].map((file) => ({
          id: file,
          kind: "diff",
          file,
          ...(guided === "rich" && file === "a-main.ts"
            ? { summary: explanation }
            : {}),
          oldRange: { start: 1, end: file === "c-distant.ts" ? 3 : 2 },
          newRange: { start: 1, end: file === "a-main.ts" ? 2 : 3 },
        })),
      },
      {
        title: "New calls",
        overview: "Read each part of the added file.",
        diffs: [0, 1, 2, 3].map((i) => ({
          id: `part-${i}`,
          kind: "diff",
          file: "d-added.ts",
          newRange: {
            start: i * 250 + 1,
            end: Math.min((i + 1) * 250, addedLines),
          },
        })),
      },
      ...(methods === false
        ? []
        : [
            {
              title: "Method changes",
              overview: "Read the changes inside the method.",
              diffs: [
                {
                  id: "method-start",
                  kind: "diff",
                  file: methodFile,
                  oldRange: { start: methodLine, end: methodLine },
                  newRange: { start: methodLine, end: methodLine + 1 },
                },
                {
                  id: "method-end",
                  kind: "diff",
                  file: methodFile,
                  oldRange: {
                    start: methodLine + 160,
                    end: methodLine + 160,
                  },
                  newRange: {
                    start: methodLine + 161,
                    end: methodLine + 161,
                  },
                },
              ],
            },
          ]),
      ...(guided === "docstring"
        ? [
            {
              title: "Docstring",
              overview: "An excerpt that starts inside a docstring.",
              diffs: [
                {
                  id: "docstring",
                  kind: "diff",
                  file: "e-doc.py",
                  oldRange: { start: 4, end: 7 },
                  newRange: { start: 4, end: 7 },
                },
              ],
            },
          ]
        : []),
      {
        title: "Implementation",
        overview: "The unchanged implementation.",
        diffs: [
          {
            id: "implementation",
            kind: "context",
            file: "helper.ts",
            newRange:
              methods === false ? { start: 1, end: 3 } : { start: 42, end: 42 },
          },
        ],
      },
    ],
  };
};

/** The review server's agent jobs, as the Agents tab lists them. */
const agentJobs = async (page: Page, url: string) => {
  const answer = await bodyAs(
    isShape({
      jobs: isListOf(
        isShape({
          id: isText,
          provider: isText,
          status: isText,
          error: isOptional(isText),
        })
      ),
    }),
    await page.request.get(new URL("/api/agents/jobs", url).href)
  );
  return answer.jobs;
};

/** The status of the guide job, which must be there. */
const guideStatus = async (page: Page, url: string): Promise<string> => {
  const jobs = await agentJobs(page, url);
  return required(jobs.find((job) => job.provider === "guide")).status;
};

/** The diff on screen's snapshot id. */
const snapshotOf = async (page: Page, url: string): Promise<string> => {
  const diff = await bodyAs(
    isShape({ snapshotId: isText }),
    await page.request.get(new URL("/api/diff", url).href)
  );
  return diff.snapshotId;
};

/** Launch the guide job, and wait for it unless the test holds it running. */
const organizeGuide = async (
  page: Page,
  root: string,
  url: string,
  guided: Guided
): Promise<void> => {
  if (guided === "rich") {
    mkdirSync(join(root, "data", "review_prompts"), { recursive: true });
    writeFileSync(
      join(root, "data", "review_prompts", "guided-review.md"),
      "EDITABLE_GUIDE_PROMPT: explain the lifecycle using tables and diagrams."
    );
  }
  const launched = await page.request.post(
    new URL("/api/agents/jobs", url).href,
    { data: { provider: "guide", engine: "claude" } }
  );
  expect(launched.ok()).toBe(true);
  const { job } = await bodyAs(
    isShape({ job: isShape({ id: isText }) }),
    launched
  );
  if (guided !== "running") {
    await expect
      .poll(
        async () => {
          const jobs = await agentJobs(page, url);
          const current = jobs.find((item) => item.id === job.id);
          if (current?.status === "failed") {
            throw new Error(current.error);
          }
          return current?.status;
        },
        { timeout: 30_000 }
      )
      .toBe("done");
  }
};

interface Reviewed {
  staged: boolean;
  contextLines: number;
  addedReference: boolean;
  methods: Methods;
  addedLines: number;
  guided: Guided;
}

/** Make the repository under review: a base commit, then the changes a test asks for. */
const prepareRepository = (
  repo: string,
  {
    staged,
    contextLines,
    addedReference,
    methods,
    addedLines,
    guided,
  }: Reviewed
): void => {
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
  git("config", "user.name", "Reference test");
  git("config", "user.email", "reference@example.invalid");
  writeFileSync(
    join(repo, "a-main.ts"),
    "import { widget } from './helper';\nexport const main = widget(0);\n"
  );
  writeFileSync(
    join(repo, "b-other.ts"),
    "import { widget } from './helper';\nexport const previous = widget(1);\n"
  );
  writeFileSync(
    join(repo, "helper.ts"),
    `export function widget(value: number) {\n${
      methods !== false && guided !== false
        ? "  // unchanged method context\n".repeat(80)
        : ""
    }  return value * 2;\n}\n`
  );
  const distant = `import { widget } from './helper';\nexport const setting = 1;\n${Array.from(
    { length: contextLines },
    (_, i) =>
      contextLines > 60 && i === 499
        ? "export const middle = widget(6);\n"
        : `// context ${i}\n`
  ).join("")}export const distant = widget(4);\n${
    contextLines > 60
      ? Array.from({ length: 400 }, (_, i) => `// tail ${i}\n`).join("")
      : ""
  }`;
  writeFileSync(join(repo, "c-distant.ts"), distant);
  if (methods !== false) {
    writeFileSync(
      join(repo, methodFileOf(methods)),
      methodSources(methods).before
    );
  }
  const docSource =
    'def judge():\n    """Judge the level.\n\n    Spread across the target level\'s lessons.\n    """\n    old = 1\n    return old\n';
  if (guided === "docstring") {
    writeFileSync(join(repo, "e-doc.py"), docSource);
  }
  git("add", ".");
  git("commit", "-m", "base");
  if (methods !== false) {
    writeFileSync(
      join(repo, methodFileOf(methods)),
      methodSources(methods).after
    );
  }
  writeFileSync(
    join(repo, "c-distant.ts"),
    distant
      .replace("setting = 1", "setting = 2")
      .replace("widget(4)", contextLines > 60 ? "widget(5)" : "widget(4)")
  );
  writeFileSync(
    join(repo, "a-main.ts"),
    "import { widget } from './helper';\nexport const main = widget(10);\n"
  );
  if (guided === "docstring") {
    writeFileSync(
      join(repo, "e-doc.py"),
      docSource.replace("old = 1", "old = 2")
    );
  }
  writeFileSync(
    join(repo, "b-other.ts"),
    "import { widget } from './helper';\nexport const next = widget(2);\nexport const extra = widget(3);\n"
  );
  if (addedReference) {
    writeFileSync(join(repo, "d-added.ts"), addedSource(addedLines));
    git("add", "d-added.ts");
  }
  if (staged) {
    git("add", ".");
    // rg sees this working tree; comments must use the index's original coordinates/content.
    writeFileSync(
      join(repo, "helper.ts"),
      "// working tree only\nexport function widget(value: number) {\n  return value * 99;\n}\n"
    );
    writeFileSync(
      join(repo, "b-other.ts"),
      "import { widget } from './helper';\nexport const workingOnly = widget(99);\n"
    );
  }
};

const review = async (
  page: Page,
  staged = false,
  contextLines = 60,
  addedReference = false,
  methods: Methods = false,
  addedLines = 1000,
  guided: Guided = false
) => {
  const root = mkdtempSync(join(tmpdir(), "plannotator-references-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  prepareRepository(repo, {
    staged,
    contextLines,
    addedReference,
    methods,
    addedLines,
    guided,
  });
  if (guided !== false) {
    const guide = walkthrough(methods, addedLines, guided);
    mkdirSync(join(root, "bin"));
    writeFileSync(
      join(root, "guide.json"),
      JSON.stringify({
        type: "result",
        is_error: false,
        structured_output: guide,
      })
    );
    writeFileSync(
      join(root, "bin", "claude"),
      `#!/bin/sh\ncat >"${join(root, "captured-guide-prompt")}"\n${
        guided === "running"
          ? `while [ ! -f "${join(
              root,
              "complete-guide"
            )}" ]; do sleep 0.1; done\n`
          : ""
      }cat "${join(root, "guide.json")}"\n`,
      { mode: 0o700 }
    );
  }
  const ready = join(root, "ready.jsonl");
  const child: ChildProcess = spawn(
    binary,
    [
      "review",
      repo,
      "--git",
      "--diff-type",
      staged ? "staged" : "uncommitted",
      "--no-git-remote-check",
      "--json",
    ],
    {
      env: {
        PATH:
          guided === false
            ? process.env.PATH
            : `${join(root, "bin")}:${process.env.PATH}`,
        PLANNOTATOR_DATA_DIR: join(root, "data"),
        PLANNOTATOR_READY_FILE: ready,
        PLANNOTATOR_SKIP_BROWSER_OPEN: "1",
        PLANNOTATOR_REMOTE: "0",
        PLANNOTATOR_PORT: "0",
        PLANNOTATOR_AI: guided === false ? "disabled" : undefined,
        PLANNOTATOR_SHARE: "disabled",
        PLANNOTATOR_UPDATE_CHECK: "0",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  let stderr = "";
  let stdout = "";
  required(child.stdout).on("data", (data) => {
    stdout += data;
  });
  required(child.stderr).on("data", (data) => {
    stderr += data;
  });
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
    if (guided !== false) {
      await organizeGuide(page, root, url, guided);
    }
    await page.goto(url);
    const shown =
      guided !== false && guided !== "running"
        ? page.getByRole("heading", {
            name: "Reference navigation walkthrough",
            exact: true,
          })
        : page
            .locator("diffs-container")
            .first()
            .locator('[data-line="2"]')
            .first();
    await expect(shown).toBeVisible();
    return {
      repo,
      url,
      output: () => stdout,
      capturedGuidePrompt: () =>
        readFileSync(join(root, "captured-guide-prompt"), "utf-8"),
      completeGuide: () => {
        writeFileSync(join(root, "complete-guide"), "");
      },
      async close() {
        if (child.exitCode === null) {
          child.kill("SIGTERM");
          // This test's own review child.
        }
        await expect
          .poll(() => child.exitCode !== null || child.signalCode !== null)
          .toBe(true);
        rmSync(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    // This test's own review child.
    child.kill("SIGTERM");
    throw error;
  }
};

const openReferences = async (page: Page) => {
  const token = page
    .locator("diffs-container")
    .first()
    .locator('[data-additions] [data-line="2"] [data-char]')
    .filter({ hasText: /^widget$/u });
  await token.click({ modifiers: ["ControlOrMeta"] });
  await expect(
    page
      .getByLabel("Symbol locations")
      .getByRole("heading", { name: "Definitions", exact: true })
  ).toBeVisible();
};

const choose = async (page: Page, name: string) => {
  await page
    .getByLabel("Symbol locations")
    .getByRole("button", { name, exact: true })
    .click();
};

const selectLine = async (
  page: Page,
  viewer: Locator,
  line: number,
  side: "additions" | "deletions" | "unified"
) => {
  // Clear Pierre's previous selection before choosing another range, as a reader does by clicking the code.
  const column = viewer.locator(`[data-${side}]`);
  await column.locator(`[data-line="${line}"]`).click();
  await column.locator(`[data-column-number="${line}"]`).last().click();
  if (!(await page.getByPlaceholder("Leave feedback...").isVisible())) {
    await column.locator(`[data-column-number="${line}"]`).last().hover();
    await column
      .locator(`[data-column-number="${line}"] [data-utility-button]`)
      .click();
  }
  await expect(page.getByPlaceholder("Leave feedback...")).toBeVisible();
};

const selectAddedRange = async (
  page: Page,
  viewer: Locator,
  start: number,
  end: number
) => {
  const column = viewer.locator("[data-additions]");
  await expect(column.locator(`[data-column-number="${start}"]`)).toBeVisible();
  await expect(column.locator(`[data-column-number="${end}"]`)).toBeVisible();
  const from = await column
    .locator(`[data-column-number="${start}"]`)
    .boundingBox();
  const to = await column
    .locator(`[data-column-number="${end}"]`)
    .boundingBox();
  expect(from).not.toBeNull();
  expect(to).not.toBeNull();
  await page.mouse.move(
    required(from).x + required(from).width / 2,
    required(from).y + required(from).height / 2
  );
  await page.mouse.down();
  await page.mouse.move(
    required(to).x + required(to).width / 2,
    required(to).y + required(to).height / 2,
    {
      steps: 5,
    }
  );
  await page.mouse.up();
  await expect(page.getByPlaceholder("Leave feedback...")).toBeVisible();
};

const comment = async (page: Page, text: string) => {
  await page.getByPlaceholder("Leave feedback...").fill(text);
  await page.getByRole("button", { name: "Add Comment", exact: true }).click();
};

/** Where an element is, and how far every scrolling box around it is scrolled (called in the page). */
const placeOf = (el: Element) => {
  const scroll: number[] = [];
  let parent: Element | null = el;
  while (parent) {
    if (
      parent.scrollHeight > parent.clientHeight &&
      /auto|scroll/u.test(getComputedStyle(parent).overflowY)
    ) {
      scroll.push(parent.scrollTop);
    }
    const base = parent.getRootNode();
    parent =
      parent.parentElement ?? (base instanceof ShadowRoot ? base.host : null);
  }
  return { top: el.getBoundingClientRect().top, scroll };
};

const annotations = async (page: Page): Promise<unknown> => {
  const draft = await page.evaluate(async (): Promise<unknown> => {
    const response = await fetch("/api/draft");
    return await response.json();
  });
  return (
    checked(isShape({ codeAnnotations: isAnything }), draft).codeAnnotations ??
    []
  );
};

test.use({
  viewport: { width: 1600, height: 1000 },
  actionTimeout: 15_000,
  screenshot: "only-on-failure",
});
test.beforeAll(() => mkdirSync(proofDir, { recursive: true }));

test("references use review diffs, keep per-file drafts, and persist/export old and new comments", async ({
  page,
}) => {
  const session = await review(page);
  try {
    await openReferences(page);
    const side = page.locator("[data-reference-file]");
    await expect(side).toHaveAttribute("data-reference-file", "helper.ts");
    await expect(
      side.locator(
        '[data-line-type="change-addition"], [data-line-type="change-deletion"]'
      )
    ).toHaveCount(0);
    await selectLine(page, side, 2, "unified");
    await page
      .getByPlaceholder("Leave feedback...")
      .fill("pending helper draft");
    await choose(page, otherReference);
    await expect(side.locator('[data-deletions] [data-line="2"]')).toHaveText(
      "export const previous = widget(1);"
    );
    await expect(side.locator('[data-additions] [data-line="3"]')).toHaveText(
      "export const extra = widget(3);"
    );
    await choose(page, definition);
    await selectLine(page, side, 2, "unified");
    await expect(page.getByPlaceholder("Leave feedback...")).toHaveValue(
      "pending helper draft"
    );
    await comment(page, "unchanged reference");
    await choose(page, ":63 export const distant = widget(4);");
    await expect(
      side.locator('[data-additions] [data-line="63"]')
    ).toBeInViewport();
    await expect(
      side.locator('[data-additions] [data-line="63"]')
    ).toHaveAttribute("data-selected-line", /.+/u);
    await expect(side.locator('[data-deletions] [data-line="2"]')).toHaveText(
      "export const setting = 1;"
    );

    // A pending main-view comment must survive comments in a different side-view file.
    const main = page.locator("diffs-container").first();
    await selectLine(page, main, 2, "additions");
    await page.getByPlaceholder("Leave feedback...").fill("pending main draft");
    await choose(page, otherReference);
    await selectLine(page, side, 2, "deletions");
    await comment(page, "removed reference");
    await selectAddedRange(page, side, 2, 3);
    await comment(page, "added reference");
    await selectLine(page, main, 2, "additions");
    await expect(page.getByPlaceholder("Leave feedback...")).toHaveValue(
      "pending main draft"
    );
    await comment(page, "main comment");

    await expect
      .poll(async () => await annotations(page))
      .toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: "helper.ts",
            lineStart: 2,
            lineEnd: 2,
            side: "new",
            text: "unchanged reference",
          }),
          expect.objectContaining({
            filePath: "b-other.ts",
            lineStart: 2,
            lineEnd: 2,
            side: "old",
            text: "removed reference",
          }),
          expect.objectContaining({
            filePath: "b-other.ts",
            lineStart: 2,
            lineEnd: 3,
            side: "new",
            text: "added reference",
          }),
          expect.objectContaining({
            filePath: "a-main.ts",
            lineStart: 2,
            lineEnd: 2,
            side: "new",
            text: "main comment",
          }),
        ])
      );
    await page.screenshot({
      path: join(proofDir, "changed-reference-comments.png"),
    });
    await page.reload();
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await page.getByTitle("Annotations", { exact: true }).click();
    await page.getByText("unchanged reference", { exact: true }).click();
    await expect(side).toHaveAttribute("data-reference-file", "helper.ts");
    await expect(
      side.getByText("unchanged reference", { exact: true })
    ).toBeVisible();
    await page.screenshot({
      path: join(proofDir, "unchanged-reference-restored.png"),
    });

    const sent = page.waitForRequest(
      (request) =>
        request.url().endsWith("/api/feedback") && request.method() === "POST"
    );
    await page.getByRole("button", { name: "Send Feedback" }).click();
    const decision = await sent;
    const payload = checked(
      isShape({ annotations: isAnything, feedback: isAnything }),
      decision.postDataJSON()
    );
    expect(payload.annotations).toHaveLength(4);
    expect(payload.feedback).toContain("helper.ts");
    expect(payload.feedback).toContain("removed reference");
    expect(payload.feedback).toContain("added reference");
    writeFileSync(
      join(proofDir, "feedback.json"),
      JSON.stringify(payload, null, 2)
    );
    await expect.poll(session.output).toContain("unchanged reference");
  } finally {
    await session.close();
  }
});

test("working-tree search locations are checked against staged contents, without guessed jumps", async ({
  page,
}) => {
  const session = await review(page, true);
  try {
    await openReferences(page);
    const side = page.locator("[data-reference-file]");
    await expect(side.locator('[data-line="2"]')).toHaveText(
      "  return value * 2;"
    );
    await expect(side.locator('[data-line="1"]')).toHaveAttribute(
      "data-selected-line",
      /.+/u
    );
    await choose(page, ":2 export const workingOnly = widget(99);");
    await expect(side.getByRole("status")).toContainText(
      "could not be located unambiguously"
    );
    await expect(side.locator('[data-additions] [data-line="2"]')).toHaveText(
      "export const next = widget(2);"
    );
    await expect(side.locator('[data-deletions] [data-line="2"]')).toHaveText(
      "export const previous = widget(1);"
    );
    await selectLine(page, side, 2, "additions");
    await comment(page, "reviewed index line");
    await expect
      .poll(async () => await annotations(page))
      .toEqual([
        expect.objectContaining({
          filePath: "b-other.ts",
          lineStart: 2,
          side: "new",
        }),
      ]);
    await page.screenshot({ path: join(proofDir, "staged-snapshot.png") });
  } finally {
    await session.close();
  }
});

for (const browserName of ["chromium", "firefox"] as const) {
  test.describe(`reference scroll (${browserName})`, () => {
    test("keeps a distant reference visible after rendering and opening or closing a comment", async () => {
      const browser = await { chromium, firefox }[browserName].launch();
      const page = await browser.newPage({
        viewport: { width: 1600, height: 1000 },
      });
      const session = await review(page, false, 600);
      try {
        await openReferences(page);
        const side = page.locator("[data-reference-file]");
        await choose(page, ":603 export const distant = widget(5);");
        await expect(side).toHaveAttribute(
          "data-reference-file",
          "c-distant.ts"
        );
        const line = side.locator('[data-additions] [data-line="603"]');
        await expect(line).toHaveAttribute("data-selected-line", /.+/u);
        // Full-file rendering can finish after the first successful scroll.
        await page.waitForTimeout(1000);
        await expect(line).toBeInViewport();
        await choose(page, ":502 export const middle = widget(6);");
        await expect(
          side.locator('[data-additions] [data-line="502"]')
        ).toBeInViewport();
        await choose(page, ":603 export const distant = widget(5);");
        await expect(line).toBeInViewport();
        // Let the reference jump's smooth scroll finish before testing the composer.
        await page.waitForTimeout(1000);
        const top = await line.evaluate((el) => el.getBoundingClientRect().top);
        await line
          .locator("[data-char]")
          .filter({ hasText: /^widget$/u })
          .click();
        await expect(page.getByPlaceholder("Leave feedback...")).toBeVisible();
        await page
          .getByPlaceholder("Leave feedback...")
          .fill("keep this draft in place");
        await expect
          .poll(
            async () =>
              await line.evaluate((el) => el.getBoundingClientRect().top)
          )
          .toBeCloseTo(top, 0);
        await page.keyboard.press("Escape");
        await expect(page.getByPlaceholder("Leave feedback...")).toBeHidden();
        await expect
          .poll(
            async () =>
              await line.evaluate((el) => el.getBoundingClientRect().top)
          )
          .toBeCloseTo(top, 0);
        await selectLine(page, side, 603, "additions");
        await expect(page.getByPlaceholder("Leave feedback...")).toHaveValue(
          "keep this draft in place"
        );
      } finally {
        await session.close();
        await browser.close();
      }
    });
  });
}

// The real Mac WKWebView resets its shadow-DOM scroller natively during repaint.
// Simulate that zero-offset event here to guard recovery for its Safari-less UA;
// this is a deterministic guardian regression, not WebKit engine coverage.
test("recovers native scroll resets in embedded WebKit without affecting Chromium", async () => {
  const browser = await chromium.launch();
  try {
    for await (const embeddedWebKit of inOrder([true, false])) {
      const page = await browser.newPage({
        viewport: { width: 1600, height: 1000 },
        ...(embeddedWebKit
          ? {
              userAgent:
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)",
            }
          : {}),
      });
      const session = await review(page, false, 600);
      try {
        if (embeddedWebKit) {
          await page
            .locator("diffs-container")
            .first()
            .locator('[data-additions] [data-line="2"] [data-char]')
            .filter({ hasText: /^widget$/u })
            .click({ modifiers: ["Meta"] });
          await expect(page.getByLabel("Symbol locations")).toBeVisible();
        } else {
          await openReferences(page);
        }
        await choose(page, ":603 export const distant = widget(5);");
        const line = page.locator(
          '[data-reference-file] [data-additions] [data-line="603"]'
        );
        await expect(line).toBeInViewport();
        await page.waitForTimeout(1000);
        const result = await line.evaluate((el) => {
          let viewport: Element | null = el;
          while (
            viewport &&
            !(
              viewport.scrollHeight > viewport.clientHeight &&
              getComputedStyle(viewport).overflowY === "auto"
            )
          ) {
            const base = viewport.getRootNode();
            viewport =
              viewport.parentElement ??
              (base instanceof ShadowRoot ? base.host : null);
          }
          if (!viewport) {
            throw new Error("Reference scroll viewport missing");
          }
          const before = viewport.scrollTop;
          viewport.scrollTop = 0;
          viewport.dispatchEvent(new Event("scroll"));
          return { before, after: viewport.scrollTop };
        });
        expect(result.before).toBeGreaterThan(200);
        expect(result.after).toBe(embeddedWebKit ? result.before : 0);
      } finally {
        await session.close();
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
});

test("references take most of the dock and close shortcuts target the focused review tab", async ({
  page,
}) => {
  const session = await review(page);
  try {
    await openReferences(page);
    const side = page.locator("[data-reference-file]");
    const panel = page.locator(".dv-groupview").filter({ has: side });
    const widthFraction = async () => {
      const bounds = await panel.boundingBox();
      const parent = await page.locator(".dv-dockview").boundingBox();
      return required(bounds).width / required(parent).width;
    };
    await expect.poll(widthFraction).toBeGreaterThan(0.65);
    await expect.poll(widthFraction).toBeLessThan(0.75);
    const codeBounds = await side.boundingBox();
    const listBounds = await page.getByLabel("Symbol locations").boundingBox();
    expect(required(listBounds).x).toBeGreaterThanOrEqual(
      required(codeBounds).x + required(codeBounds).width - 1
    );
    expect(
      Math.abs(required(listBounds).y - required(codeBounds).y)
    ).toBeLessThan(2);
    expect(required(codeBounds).height).toBeGreaterThan(600);
    await page.screenshot({ path: join(proofDir, "reference-focus.png") });
    await openReferences(page);
    await expect.poll(widthFraction).toBeGreaterThan(0.65);
    await selectLine(page, side, 2, "unified");
    await page.getByPlaceholder("Leave feedback...").fill("w");
    await page.keyboard.press("w");
    await expect(side).toBeVisible();
    await expect(page.getByPlaceholder("Leave feedback...")).toHaveValue("ww");
    await page.keyboard.press("Escape");
    await page
      .getByLabel("Symbol locations")
      .getByRole("heading", { name: "Definitions", exact: true })
      .click();
    await page.keyboard.press("w");
    await expect(side).toHaveCount(0);
    await expect(
      page.locator(".dv-tab").filter({ hasText: "All files" })
    ).toBeVisible();
    await openReferences(page);
    await expect.poll(widthFraction).toBeGreaterThan(0.65);
    await page.locator(".dv-tab").filter({ hasText: "All files" }).click();
    // Browser chrome may reserve this chord; verify the app handles it when delivered.
    const cancelled = await page.evaluate(
      () =>
        !window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "w",
            code: "KeyW",
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          })
        )
    );
    expect(cancelled).toBe(true);
    await expect(
      page.locator(".dv-tab").filter({ hasText: "All files" })
    ).toHaveCount(0);
    await expect(side).toBeVisible();
    const metaCancelled = await page.evaluate(
      () =>
        !window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "w",
            code: "KeyW",
            metaKey: true,
            bubbles: true,
            cancelable: true,
          })
        )
    );
    expect(metaCancelled).toBe(true);
    await expect(side).toHaveCount(0);
    const diffResponse = await page.request.get(`${session.url}/api/diff`);
    expect(diffResponse.ok()).toBe(true);
  } finally {
    await session.close();
  }
});

test("WebKit reaches a cold added-file reference without a second click", async () => {
  const browser = await webkit.launch({ args: [] });
  try {
    const page = await browser.newPage({
      viewport: { width: 1600, height: 650 },
    });
    const session = await review(page, false, 60, true);
    try {
      await openReferences(page);
      await expect(
        page
          .locator('[data-reference-file="helper.ts"] [data-line="1"]')
          .first()
      ).toBeVisible();
      await choose(page, ":240 const result = widget(7);");
      const side = page.locator('[data-reference-file="d-added.ts"]');
      // Let worker highlighting replace the initial rows; do not hover or scroll the code.
      await expect(
        side
          .locator('[data-line="240"] [data-char]')
          .filter({ hasText: "widget" })
      ).toBeVisible();
      await page.waitForTimeout(1000);
      await expect
        .poll(
          async () =>
            await side
              .locator('[data-line="240"]')
              .first()
              .evaluate((el) => {
                const base = el.getRootNode();
                const bounds =
                  base instanceof ShadowRoot
                    ? base.host
                        .closest("[data-reference-file]")
                        ?.getBoundingClientRect()
                    : null;
                const line = el.getBoundingClientRect();
                return (
                  !!bounds &&
                  line.height > 0 &&
                  line.top >= bounds.top &&
                  line.bottom <= bounds.bottom
                );
              })
        )
        .toBe(true);
    } finally {
      await session.close();
    }
  } finally {
    await browser.close();
  }
});

test("line jumps recover interrupted rendering and yield to manual scrolling", async ({
  page,
}) => {
  const session = await review(page, false, 600);
  try {
    await openReferences(page);
    await choose(page, ":603 export const distant = widget(5);");
    const side = page.locator('[data-reference-file="c-distant.ts"]');
    const line = side.locator('[data-additions] [data-line="603"]');
    await expect(line).toBeInViewport();
    await page.waitForTimeout(1000);
    // Model the measured WebKit failure: row replacement interrupts a jump
    // at a nonzero offset. The older zero-reset guardian cannot recover it.
    const interrupt = async () => {
      await line.evaluate((el) => {
        let viewport: Element | null = el;
        while (viewport && getComputedStyle(viewport).overflowY !== "auto") {
          const base = viewport.getRootNode();
          viewport =
            viewport.parentElement ??
            (base instanceof ShadowRoot ? base.host : null);
        }
        if (!viewport) {
          throw new Error("Reference viewport missing");
        }
        el.replaceWith(el.cloneNode(true));
        viewport.scrollTop -= 900;
        viewport.dispatchEvent(new Event("scroll"));
      });
    };
    await interrupt();
    await expect(line).toBeInViewport();
    const bounds = await side.boundingBox();
    await page.mouse.move(required(bounds).x + 100, required(bounds).y + 100);
    await page.mouse.wheel(0, -900);
    await expect(line).not.toBeInViewport();
    await interrupt();
    await page.waitForTimeout(300);
    await expect(line).not.toBeInViewport();
  } finally {
    await session.close();
  }
});

test("reference history restores nested lookups and preserves a manually resized dock", async ({
  page,
}) => {
  const session = await review(page);
  try {
    await openReferences(page);
    const side = page.locator("[data-reference-file]");
    const group = page.locator(".dv-groupview").filter({ has: side });
    const before = required(await group.boundingBox());
    await page.mouse.move(before.x - 2, before.y + before.height / 2);
    await page.mouse.down();
    await page.mouse.move(before.x + 180, before.y + before.height / 2, {
      steps: 8,
    });
    await page.mouse.up();
    await expect
      .poll(async () => required(await group.boundingBox()).width)
      .toBeLessThan(before.width - 100);
    const resized = required(await group.boundingBox()).width;
    await choose(page, otherReference);
    await side
      .locator('[data-additions] [data-line="2"] [data-char]')
      .filter({ hasText: /^next$/u })
      .click({ modifiers: ["ControlOrMeta"] });
    await expect(
      page.locator(".dv-tab").filter({ hasText: "References: next" })
    ).toBeVisible();
    await expect(
      page
        .getByLabel("Symbol locations")
        .getByRole("heading", { name: "Definitions", exact: true })
    ).toBeVisible();
    // Meta and Control, including the shifted '_' emitted by Mac keyboards.
    const jump = async (forward = false, meta = false) => {
      const handled = await page.evaluate(
        (held) =>
          !window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: held.shift ? "_" : "-",
              code: "Minus",
              metaKey: held.meta,
              ctrlKey: !held.meta,
              shiftKey: held.shift,
              bubbles: true,
              cancelable: true,
            })
          ),
        { shift: forward, meta }
      );
      expect(handled).toBe(true);
    };
    await jump(false, true);
    await expect(
      page.locator(".dv-tab").filter({ hasText: "References: widget" })
    ).toBeVisible();
    await expect(side).toHaveAttribute("data-reference-file", "b-other.ts");
    await page.keyboard.press("Control+-");
    await expect(side).toHaveAttribute("data-reference-file", "helper.ts");
    await page.keyboard.press("Control+Shift+-");
    await expect(side).toHaveAttribute("data-reference-file", "b-other.ts");
    await jump(true, true);
    await expect(
      page.locator(".dv-tab").filter({ hasText: "References: next" })
    ).toBeVisible();
    await jump();
    await choose(page, ":63 export const distant = widget(4);");
    // A new link discards the old forward branch, without browser zoom.
    await jump(true);
    await expect(side).toHaveAttribute("data-reference-file", "c-distant.ts");
    await expect(
      side.locator('[data-additions] [data-line="63"]')
    ).toBeInViewport();
    await page.locator(".dv-tab").filter({ hasText: "All files" }).click();
    await openReferences(page);
    await expect(side).toHaveAttribute("data-reference-file", "helper.ts");
    await expect
      .poll(async () =>
        Math.abs(required(await group.boundingBox()).width - resized)
      )
      .toBeLessThan(3);
    await selectLine(page, side, 2, "unified");
    await page
      .getByPlaceholder("Leave feedback...")
      .fill("preserve navigation draft");
    await page
      .getByPlaceholder("Leave feedback...")
      .dispatchEvent("keydown", { key: "-", code: "Minus", metaKey: true });
    await expect(side).toHaveAttribute("data-reference-file", "helper.ts");
    await expect(page.getByPlaceholder("Leave feedback...")).toHaveValue(
      "preserve navigation draft"
    );
    await page.keyboard.press("Escape");
    await jump();
    await expect(side).toHaveAttribute("data-reference-file", "a-main.ts");
    await jump(true);
    await expect(side).toHaveAttribute("data-reference-file", "helper.ts");
    await selectLine(page, side, 2, "unified");
    await expect(page.getByPlaceholder("Leave feedback...")).toHaveValue(
      "preserve navigation draft"
    );
  } finally {
    await session.close();
  }
});

test("back past the first reference closes its pane; forward restores width and pending comments", async ({
  page,
}) => {
  const session = await review(page);
  try {
    await openReferences(page);
    const side = page.locator("[data-reference-file]");
    const group = page.locator(".dv-groupview").filter({ has: side });
    const before = required(await group.boundingBox());
    await page.mouse.move(before.x - 2, before.y + before.height / 2);
    await page.mouse.down();
    await page.mouse.move(before.x + 140, before.y + before.height / 2, {
      steps: 8,
    });
    await page.mouse.up();
    const { width } = required(await group.boundingBox());
    await selectLine(page, side, 2, "unified");
    await page
      .getByPlaceholder("Leave feedback...")
      .fill("draft across history close");
    await page.keyboard.press("Escape");
    await page
      .getByLabel("Symbol locations")
      .getByRole("heading", { name: "Definitions", exact: true })
      .click();
    await page.keyboard.press("Control+-");
    await expect(side).toHaveCount(0);
    await expect(
      page.locator(".dv-active-group .dv-tab").filter({ hasText: "All files" })
    ).toBeVisible();
    await page.keyboard.press("Control+Shift+-");
    await expect(side).toHaveAttribute("data-reference-file", "helper.ts");
    await expect
      .poll(async () =>
        Math.abs(required(await group.boundingBox()).width - width)
      )
      .toBeLessThan(3);
    await selectLine(page, side, 2, "unified");
    await expect(page.getByPlaceholder("Leave feedback...")).toHaveValue(
      "draft across history close"
    );
  } finally {
    await session.close();
  }
});

for (const language of ["python", "go"] as const) {
  test(`${language} method control expands all its hunks in all-files and single-file views`, async ({
    page,
  }) => {
    const file = language === "go" ? "methods.go" : "methods.py";
    const name = language === "go" ? "Runner.Run" : "Runner.run";
    const signatureLine = language === "go" ? 22 : 23;
    const signature = language === "go" ? "func (r *Runner) Run" : "def run";
    const middle = language === "go" ? "v126" : "v125";
    const last = language === "go" ? "}" : "return value";
    const session = await review(
      page,
      false,
      60,
      false,
      language === "go" ? "go" : true
    );
    try {
      // Bring the last file into the virtualized all-files window without changing the selected tab.
      const methodHeader = page.getByText(file, { exact: true }).last();
      await methodHeader.scrollIntoViewIfNeeded();
      const viewer = page
        .locator("diffs-container")
        .filter({ has: page.locator(`[data-expand-method="${name}"]`) });
      await expect(viewer).toHaveCount(1);
      await expect(viewer.locator("[data-expand-method]")).toHaveCount(1);
      await expect(viewer.locator("[data-expand-method]")).toHaveText(
        `Expand ${name} (244 lines)`
      );
      await expect(
        viewer.locator(`[data-additions] [data-line="${signatureLine}"]`)
      ).toHaveCount(0);
      await expect(viewer.locator("[data-expand-method]")).toBeVisible();
      await page.screenshot({
        path: join(proofDir, `method-context-${language}.png`),
      });
      // Keep the whole expanded method in the virtualized window for line assertions.
      await viewer.locator("[data-expand-method]").click();
      await page.setViewportSize({ width: 1600, height: 9000 });
      // The signature, a previously hidden middle line and final body line are now present.
      await expect(
        page
          .locator(
            `diffs-container [data-additions] [data-line="${signatureLine}"]`
          )
          .filter({ hasText: signature })
      ).toHaveCount(1);
      await expect(
        page
          .locator('diffs-container [data-additions] [data-line="150"]')
          .filter({ hasText: middle })
      ).toHaveCount(1);
      await expect(
        page
          .locator('diffs-container [data-additions] [data-line="265"]')
          .filter({ hasText: last })
      ).toHaveCount(1);
      // The normal remaining-context controls still work and unrelated tail stays collapsed.
      await expect(
        page.locator('diffs-container [data-additions] [data-line="330"]')
      ).toHaveCount(0);
      const expandedViewer = page
        .locator("diffs-container")
        .filter({ has: page.locator('[data-additions] [data-line="265"]') });
      await selectLine(page, expandedViewer, 149, "deletions");
      await comment(page, "old method context");
      await page.getByRole("button", { name: `M ${file}` }).click();
      await expect(
        page.locator(".dv-tab").filter({ hasText: file })
      ).toBeVisible();
      const single = page.locator(".dv-active-group diffs-container");
      await expect(single.locator("[data-expand-method]")).toHaveCount(1);
      await page.getByRole("button", { name: "Unified", exact: true }).click();
      await expect(single.locator("[data-expand-method]")).toHaveCount(1);
      await single.locator("[data-expand-method]").click();
      await expect(
        single.locator(`[data-unified] [data-line="${signatureLine}"]`)
      ).toContainText(signature);
      await expect(
        single.locator('[data-unified] [data-line="150"]')
      ).toContainText(middle);
      await expect(
        single.locator('[data-unified] [data-line="265"]')
      ).toContainText(last);
      await selectLine(page, single, 150, "unified");
      await comment(page, "expanded method context");
      await expect
        .poll(async () => await annotations(page))
        .toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              filePath: file,
              lineStart: 149,
              lineEnd: 149,
              side: "old",
              text: "old method context",
            }),
            expect.objectContaining({
              filePath: file,
              lineStart: 150,
              lineEnd: 150,
              side: "new",
              text: "expanded method context",
            }),
          ])
        );
    } finally {
      await session.close();
    }
  });
}

// The proxy deliberately uses snapshot polling. Version zero used to rebuild
// the single-file renderer every tick, dropping hover affordances in References.
test("proxy polling keeps nested reference hover and near-top scroll stable", async ({
  page,
}) => {
  await page.route(
    "**/api/{external-annotations,agents/jobs}/stream",
    async (route) => {
      await route.fulfill({ status: 503, body: "Use snapshot polling" });
    }
  );
  const session = await review(page, false, 60, true, false, 100);
  try {
    await openReferences(page);
    const helper = page.locator('[data-reference-file="helper.ts"]');
    await helper
      .locator('[data-line="1"] [data-char]')
      .filter({ hasText: /^widget$/u })
      .click({ modifiers: ["ControlOrMeta"] });
    await choose(page, ":100 const result = widget(7);");
    const side = page.locator('[data-reference-file="d-added.ts"]');
    await expect(side.locator('[data-line="100"]')).toBeInViewport();
    await side.hover();
    await side.locator("diffs-container").evaluate((element) => {
      // End selection following.
      element.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
      let viewport = element.parentElement;
      while (
        viewport &&
        !(
          viewport.scrollHeight > viewport.clientHeight &&
          getComputedStyle(viewport).overflowY === "auto"
        )
      ) {
        viewport = viewport.parentElement;
      }
      if (!viewport) {
        throw new Error("Missing diff scroll viewport");
      }
      viewport.scrollTop = 120;
      viewport.dispatchEvent(new Event("scroll"));
    });
    const token = side
      .locator('[data-line="11"] [data-char]')
      .filter({ hasText: /^row10$/u });
    await expect(token).toBeInViewport();
    await page.keyboard.down("ControlOrMeta");
    await token.hover();
    await expect(token).toHaveClass(/pn-token-nav/u);
    const underlineStable = await token.evaluate(async (element) => {
      const { promise, resolve: done } = Promise.withResolvers<boolean>();
      let looks = 0;
      const look = () => {
        if (looks === 40) {
          done(true);
          return;
        }
        if (
          !element.isConnected ||
          !element.classList.contains("pn-token-nav")
        ) {
          done(false);
          return;
        }
        looks += 1;
        setTimeout(look, 50);
      };
      look();
      return await promise;
    });
    expect(underlineStable).toBe(true);
    await page.keyboard.up("ControlOrMeta");
    await selectLine(page, side, 10, "additions");
    await page.keyboard.press("Escape");
    const blank = side.locator('[data-column-number="10"]').last();
    await blank.hover();
    const plus = blank.locator("[data-utility-button]");
    await expect(plus).toBeVisible();
    expect(
      await plus.evaluate(async (element) => {
        const { promise, resolve: done } = Promise.withResolvers<boolean>();
        let looks = 0;
        const look = () => {
          if (looks === 40) {
            done(true);
            return;
          }
          if (
            !element.isConnected ||
            getComputedStyle(element).visibility === "hidden"
          ) {
            done(false);
            return;
          }
          looks += 1;
          setTimeout(look, 50);
        };
        look();
        return await promise;
      })
    ).toBe(true);
    const offsets = await side
      .locator("diffs-container")
      .evaluate(async (element) => {
        let viewport = element.parentElement;
        while (
          viewport &&
          !(
            viewport.scrollHeight > viewport.clientHeight &&
            getComputedStyle(viewport).overflowY === "auto"
          )
        ) {
          viewport = viewport.parentElement;
        }
        if (!viewport) {
          throw new Error("Missing diff scroll viewport");
        }
        viewport.scrollTop = 120;
        viewport.dispatchEvent(new Event("scroll"));
        const scrolled = viewport;
        const { promise, resolve: done } = Promise.withResolvers<number[]>();
        const seen: number[] = [];
        const look = () => {
          if (seen.length === 40) {
            done(seen);
            return;
          }
          seen.push(scrolled.scrollTop);
          setTimeout(look, 50);
        };
        look();
        return await promise;
      });
    expect(Math.min(...offsets)).toBe(120);
    expect(Math.max(...offsets)).toBe(120);
  } finally {
    await page.close();
    await session.close();
  }
});

for (const modifier of ["Meta", "Control"] as const) {
  test(`guided ${modifier}-click opens references and returns to the same reading position`, async ({
    page,
  }) => {
    // Catches the hidden-dock navigation bug and the guide remount that erased
    // a reader's collapsed sections and both levels of scroll position.
    const session = await review(page, false, 60, true, false, 900, true);
    try {
      await page
        .getByRole("button", { name: "Collapse section" })
        .first()
        .click();
      const collapsed = page
        .getByTitle("Expand", { exact: true })
        .filter({ hasText: "Callers" });
      await expect(collapsed).toBeVisible();
      for await (const [id, line, side] of inOrder([
        ["part-0", 240, "additions"],
        ["implementation", 1, "unified"],
      ] as const)) {
        const block = page.locator(`[data-guide-block="${id}"]`);
        await block.scrollIntoViewIfNeeded();
        if (id === "part-0") {
          await block.locator("diffs-container").evaluate((element) => {
            let viewport = element.parentElement;
            while (
              viewport &&
              !(
                viewport.scrollHeight > viewport.clientHeight &&
                getComputedStyle(viewport).overflowY === "auto"
              )
            ) {
              viewport = viewport.parentElement;
            }
            if (!viewport) {
              throw new Error("Missing guide code scroll viewport");
            }
            viewport.scrollTop = viewport.scrollHeight;
            viewport.dispatchEvent(new Event("scroll"));
          });
        }
        const token = block
          .locator(`[data-${side}] [data-line="${line}"] [data-char]`)
          .filter({ hasText: /^widget$/u });
        // Hover scrolls to the token and re-resolves it if Pierre replaces
        // the initial row with the highlighted row during actionability checks.
        await token.hover();
        await expect(token).toBeInViewport();
        // Let pointer activation and the virtualized header finish measuring.
        await token.evaluate(async () => {
          const { promise, resolve: done } = Promise.withResolvers<boolean>();
          let frames = 0;
          const tick = () => {
            if (frames === 5) {
              done(true);
              return;
            }
            frames += 1;
            requestAnimationFrame(tick);
          };
          tick();
          await promise;
        });
        const before = await token.evaluate(placeOf);
        expect(before.scroll.some((position) => position > 100)).toBe(true);
        await token.click({ modifiers: [modifier] });
        const locations = page.getByLabel("Symbol locations");
        await expect(
          locations.getByRole("heading", { name: "Definitions", exact: true })
        ).toBeVisible();
        await expect(
          locations.getByRole("heading", { name: "References", exact: true })
        ).toBeVisible();
        const definitionView = page.locator(
          '[data-reference-file="helper.ts"]'
        );
        await expect(definitionView).toBeVisible();
        await expect(
          definitionView.locator('[data-line="1"]')
        ).toBeInViewport();
        await expect(definitionView.locator('[data-line="1"]')).toContainText(
          "export function widget"
        );
        // The retained hidden guide must not handle the normal workspace's shortcut.
        await page.keyboard.press("x");
        await page.getByTitle("Open guided review", { exact: true }).click();
        await expect(collapsed).toBeAttached();
        await expect(token).toBeInViewport();
        await expect
          .poll(async () =>
            Math.abs(
              (await token.evaluate((el) => el.getBoundingClientRect().top)) -
                before.top
            )
          )
          .toBeLessThan(2);
        const { scroll: afterScroll } = await token.evaluate(placeOf);
        expect(afterScroll).toHaveLength(before.scroll.length);
        for (const [index, position] of afterScroll.entries()) {
          const prev = before.scroll[index];
          if (prev === undefined) {
            throw new Error(`Missing previous scroll position at ${index}`);
          }
          expect(Math.abs(position - prev)).toBeLessThan(2);
        }
      }
    } finally {
      await session.close();
    }
  });
}

for (const state of ["done", "running"] as const) {
  test(`mobile can leave a ${state} guided review and return`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    const guideRequests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/guide/")) {
        guideRequests.push(request.url());
      }
    });
    const session = await review(
      page,
      false,
      60,
      true,
      false,
      900,
      state === "running" ? "running" : true
    );
    try {
      const openGuide = async () => {
        await page
          .getByRole("button", { name: "Options", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Guided Review", exact: true })
          .click();
      };
      if (state === "running") {
        await openGuide();
      }
      const heading = page.getByRole("heading", {
        name:
          state === "running"
            ? /your guide/u
            : "Reference navigation walkthrough",
        exact: state !== "running",
      });
      await expect(heading).toBeVisible();
      let blockTop = 0;
      const block = page.locator('[data-guide-block="part-2"]');
      if (state === "done") {
        await page
          .getByRole("button", { name: "Collapse section" })
          .first()
          .click();
        await block.scrollIntoViewIfNeeded();
        blockTop = await block.evaluate((el) => el.getBoundingClientRect().top);
      }
      const back = page.getByRole("button", {
        name: "Back to the diff workspace",
        exact: true,
      });
      await expect(back).toBeInViewport();
      const size = await back.boundingBox();
      expect(required(size).width).toBeGreaterThanOrEqual(44);
      expect(required(size).height).toBeGreaterThanOrEqual(44);
      await back.click();
      await expect(heading).not.toBeVisible();
      await expect(
        page.getByRole("button", {
          name: "Open review navigation",
          exact: true,
        })
      ).toBeVisible();
      if (state === "running") {
        expect(await guideStatus(page, session.url)).toMatch(
          /starting|running/u
        );
        session.completeGuide();
        await expect
          .poll(async () => await guideStatus(page, session.url))
          .toBe("done");
        // The completed job card proves the browser processed its SSE update.
        await page
          .getByRole("button", { name: "Options", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Review Agents", exact: true })
          .click();
        await expect(
          page.getByRole("button", { name: "Open guide", exact: true })
        ).toBeVisible();
        await page
          .getByRole("button", { name: "Close review sidebar", exact: true })
          .click();
        expect(guideRequests).toHaveLength(0);
        await expect(page.locator("[data-guide-block]")).toHaveCount(0);
        await expect(
          page.getByRole("heading", {
            name: "Reference navigation walkthrough",
            exact: true,
          })
        ).not.toBeVisible();
        await expect(back).not.toBeVisible();
      }
      await openGuide();
      await expect(
        page.getByRole("heading", {
          name: "Reference navigation walkthrough",
          exact: true,
        })
      ).toBeVisible();
      if (state === "running") {
        await page
          .getByRole("button", { name: "Collapse section" })
          .first()
          .click();
        await block.scrollIntoViewIfNeeded();
        blockTop = await block.evaluate((el) => el.getBoundingClientRect().top);
        await back.click();
        await openGuide();
      }
      await expect(
        page
          .getByTitle("Expand", { exact: true })
          .filter({ hasText: "Callers" })
      ).toBeAttached();
      await expect
        .poll(async () =>
          Math.abs(
            (await block.evaluate((el) => el.getBoundingClientRect().top)) -
              blockTop
          )
        )
        .toBeLessThan(2);
      mkdirSync(proofDir, { recursive: true });
      await page.screenshot({
        path: join(proofDir, `mobile-guide-${state}.png`),
      });
    } finally {
      await context.close();
      await session.close();
    }
  });
}

test.describe("mobile inline discussion layout", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  for (const overflow of ["scroll", "wrap"]) {
    test(`threads use the line-number gutter with ${overflow} in guided and regular reviews`, async ({
      page,
    }) => {
      await page.context().addCookies([
        {
          name: "plannotator-diff-overflow",
          value: overflow,
          domain: "localhost",
          path: "/",
        },
      ]);
      const session = await review(page, false, 60, true, false, 1000, true);
      try {
        const snapshotId = await snapshotOf(page, session.url);
        await page.route("**/api/review-discussions", async (route) => {
          await route.fulfill({
            json: {
              supported: true,
              available: true,
              snapshotId,
              version: 1,
              threads: [
                {
                  id: "wide-thread",
                  snapshotId,
                  status: "answered",
                  createdAt: 1,
                  updatedAt: 1,
                  anchor: {
                    scope: "line",
                    filePath: "a-main.ts",
                    lineStart: 2,
                    lineEnd: 2,
                    side: "new",
                  },
                  messages: [
                    {
                      id: "a",
                      role: "assistant",
                      text: "Check the updated caller before continuing.",
                      createdAt: 1,
                    },
                  ],
                },
              ],
            },
          });
        });
        for await (const guided of inOrder([true, false])) {
          if (!guided) {
            await page
              .getByRole("button", {
                name: "Back to the diff workspace",
                exact: true,
              })
              .click();
          }
          const scope = guided
            ? page.locator('[data-guide-block="a-main.ts"]')
            : page.locator("body");
          const thread = scope.locator(
            'diffs-container [data-discussion-id="wide-thread"]:visible'
          );
          await expect(thread).toBeVisible();
          await thread.scrollIntoViewIfNeeded();
          const insets = async () =>
            await thread.evaluate((el) => {
              const diffsContainer = el.closest("diffs-container");
              if (!diffsContainer) {
                throw new Error("Missing diffs-container");
              }
              const shadow = diffsContainer.shadowRoot;
              if (!shadow) {
                throw new Error("Missing shadowRoot");
              }
              const code = shadow.querySelector("[data-code]");
              if (!code) {
                throw new Error("Missing [data-code]");
              }
              const pane = code.getBoundingClientRect();
              const card = el.getBoundingClientRect();
              const line = code.querySelector("[data-line]");
              if (!line) {
                throw new Error("Missing [data-line]");
              }
              const stage = el.closest<HTMLElement>(
                "[data-pn-compact-review-shell]"
              );
              if (!stage) {
                throw new Error("Missing [data-pn-compact-review-shell]");
              }
              const right =
                stage.getBoundingClientRect().right -
                Number(
                  getComputedStyle(stage).paddingRight.replace(/px$/u, "")
                );
              const codeBlock = code.parentElement;
              if (!codeBlock) {
                throw new Error("Missing parentElement");
              }
              return {
                overflow: codeBlock.dataset.overflow ?? null,
                threadLeft: Math.round(card.left - pane.left),
                threadRight: Math.round(right - card.right),
                codeRight: Math.round(right - pane.right),
                linePadding: getComputedStyle(line).paddingInlineEnd,
              };
            });
          const expected = {
            overflow,
            threadLeft: 4,
            threadRight: 0,
            codeRight: 0,
            linePadding: "0px",
          };
          const toggle = thread.getByRole("button", { name: /^Discussion/u });
          if ((await toggle.getAttribute("aria-expanded")) === "true") {
            await toggle.click();
          }
          await expect.poll(insets).toEqual(expected);
          // The left edge of the toggle is inside the former line-number gutter.
          await toggle.click({ position: { x: 2, y: 8 } });
          await expect(
            thread.getByRole("textbox", { name: "Follow-up question" })
          ).toBeVisible();
          await expect.poll(insets).toEqual(expected);
          // A device cutout still reserves its space when the thread is open.
          const cutout = await page.addStyleTag({
            content: ":root { --pn-safe-right: 18px; }",
          });
          await expect(
            page.locator("[data-pn-compact-review-shell]")
          ).toHaveCSS("padding-right", "18px");
          await expect.poll(insets).toEqual(expected);
          await cutout.evaluate((style) => {
            if (style instanceof Element) {
              style.remove();
            }
          });
        }
      } finally {
        await session.close();
      }
    });
  }
});

test("opening a long inline thread lets the reader scroll the guided review", async ({
  page,
}) => {
  const session = await review(page, false, 60, true, false, 1000, true);
  try {
    const snapshotId = await snapshotOf(page, session.url);
    await page.route("**/api/review-discussions", async (route) => {
      await route.fulfill({
        json: {
          supported: true,
          available: true,
          snapshotId,
          version: 1,
          threads: [
            {
              id: "long-answer",
              snapshotId,
              status: "answered",
              createdAt: 1,
              updatedAt: 2,
              anchor: {
                scope: "line",
                filePath: "a-main.ts",
                lineStart: 2,
                lineEnd: 2,
                side: "new",
              },
              messages: [
                {
                  id: "q",
                  role: "user",
                  text: "Why change this caller?",
                  createdAt: 1,
                },
                {
                  id: "a",
                  role: "assistant",
                  text: "An explanation of how the caller uses the result.\n\n".repeat(
                    50
                  ),
                  createdAt: 2,
                },
              ],
            },
          ],
        },
      });
    });
    const block = page.locator('[data-guide-block="a-main.ts"]');
    const thread = block.locator('[data-discussion-id="long-answer"]');
    const toggle = thread.getByRole("button", { name: /^Discussion/u });
    const height = async () => await block.evaluate((el) => el.clientHeight);
    for await (const width of inOrder([1440, 390])) {
      await page.setViewportSize({ width, height: 800 });
      await expect(toggle).toBeVisible();
      const closed = await height();
      await toggle.click();
      const reply = thread.getByRole("textbox", { name: "Follow-up question" });
      await expect.poll(height).toBeGreaterThan(closed + 800);
      await toggle.hover();
      const top = async () =>
        await block.evaluate((el) => el.getBoundingClientRect().top);
      const before = await top();
      const distance = await reply.evaluate(
        (el) => el.getBoundingClientRect().top - window.innerHeight / 2
      );
      await page.mouse.wheel(0, distance);
      await expect.poll(top).toBeLessThan(before - 500);
      await expect(reply).toBeInViewport();
      await toggle.click();
      await expect.poll(height).toBe(closed);
    }
  } finally {
    await session.close();
  }
});

/** What Ask agent posts: the question, where it was asked, and what the agent gets to read. */
const isAskedQuestion = isShape({
  id: isText,
  snapshotId: isText,
  anchor: isRecord,
  text: isText,
  guideContext: isText,
  codeContext: isText,
});
interface AskedQuestion {
  id: string;
  snapshotId: string;
  anchor: Record<string, unknown>;
  text: string;
  guideContext: string;
  codeContext: string;
}

test("guided questions retain chapter context and file badges follow comments and answer status", async ({
  page,
}) => {
  let submitted: AskedQuestion | undefined;
  let status = "answering";
  await page.route("**/api/review-discussions", async (route) => {
    if (route.request().method() === "POST") {
      submitted = checked(isAskedQuestion, route.request().postDataJSON());
      await route.fulfill({ status: 201, json: { thread: {} } });
    } else {
      await route.fulfill({
        json: {
          supported: true,
          available: true,
          version: 1,
          threads: submitted
            ? [
                {
                  id: submitted.id,
                  snapshotId: submitted.snapshotId,
                  anchor: submitted.anchor,
                  status,
                  createdAt: 1,
                  updatedAt: status === "answering" ? 1 : 2,
                  messages: [
                    {
                      id: "q",
                      role: "user",
                      text: submitted.text,
                      createdAt: 1,
                    },
                    ...(status === "answered"
                      ? [
                          {
                            id: "a",
                            role: "assistant",
                            text: "Here is the explanation.",
                            createdAt: 2,
                          },
                        ]
                      : []),
                  ],
                },
              ]
            : [],
        },
      });
    }
  });
  const session = await review(page, false, 60, true, false, 1000, true);
  try {
    const block = page.locator('[data-guide-block="a-main.ts"]');
    await block.scrollIntoViewIfNeeded();
    await selectLine(page, block.locator("diffs-container"), 2, "additions");
    await comment(page, "Keep this change clear.");
    const chip = page.getByRole("button").filter({ hasText: /^a-main\.ts/u });
    await expect(
      chip.getByTitle("1 annotation", { exact: true })
    ).toBeVisible();
    await selectLine(page, block.locator("diffs-container"), 2, "additions");
    await page
      .locator(".review-toolbar")
      .getByRole("button", { name: "Ask agent", exact: true })
      .click();
    await page
      .getByPlaceholder("Ask about this code...")
      .fill("Why is this caller changing?");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await expect
      .poll(() => submitted?.text)
      .toBe("Why is this caller changing?");
    expect(submitted?.anchor).toMatchObject({
      filePath: "a-main.ts",
      lineStart: 2,
      lineEnd: 2,
      side: "new",
    });
    expect(submitted?.guideContext).toContain(
      "Reference navigation walkthrough"
    );
    expect(submitted?.guideContext).toContain("Callers");
    expect(submitted?.guideContext).toContain("Existing call sites.");
    expect(submitted?.guideContext).not.toContain(
      "Read each part of the added file."
    );
    expect(submitted?.codeContext).toContain(
      "- 2 | +export const main = widget(10);"
    );
    expect(JSON.stringify(submitted).length).toBeLessThan(4000);
    const question = chip.getByLabel(/^1 unresolved question:/u);
    await expect(question).toHaveClass(/text-muted-foreground/u);
    await expect(question).toHaveAttribute("title", /0 answered, 1 answering/u);
    const pendingColor = await question.evaluate(
      (el) => getComputedStyle(el).color
    );
    status = "answered";
    await expect(question).toHaveClass(/text-orange-600/u);
    await expect(question).toHaveAttribute("title", /1 answered, 0 answering/u);
    await expect
      .poll(
        async () => await question.evaluate((el) => getComputedStyle(el).color)
      )
      .not.toBe(pendingColor);
    for await (const width of inOrder([1600, 390])) {
      await page.setViewportSize({ width, height: 1000 });
      await chip.scrollIntoViewIfNeeded();
      await expect(question).toBeVisible();
      await expect(
        chip.getByTitle("1 annotation", { exact: true })
      ).toBeVisible();
    }
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.getByRole("button", { name: "Go back", exact: true }).click();
    const treeQuestion = page
      .locator(".file-tree-item")
      .filter({ hasText: "a-main.ts" })
      .getByLabel(/^1 unresolved question:/u);
    await expect(treeQuestion).toHaveClass(/text-orange-600/u);
    status = "answering";
    await expect(treeQuestion).toHaveClass(/text-muted-foreground/u);
    status = "resolved";
    await expect(treeQuestion).toHaveCount(0);
  } finally {
    await session.close();
  }
});

for (const singleFile of [false, true]) {
  test(`search result navigation keeps the word highlighted in ${singleFile ? "a file tab" : "all files"}`, async ({
    page,
  }) => {
    const session = await review(page);
    try {
      if (singleFile) {
        await page
          .locator(".file-tree-item")
          .filter({ hasText: "a-main.ts" })
          .click();
      }
      await page.keyboard.press("ControlOrMeta+f");
      const search = page.getByPlaceholder("Search diff...");
      await search.fill("widget");
      const mark = page.locator(
        "diffs-container mark[data-review-search-active]"
      );
      const matches: readonly [string, string][] = [
        ["export const next = widget(2);", "b-other.ts"],
        ["export const main = widget(10);", "a-main.ts"],
        ["export const previous = widget(1);", "b-other.ts"],
      ];
      for await (const [snippet, path] of inOrder(matches)) {
        await page.getByRole("button").filter({ hasText: snippet }).click();
        await expect(mark.first()).toBeVisible();
        await expect(mark.first()).toHaveText("widget");
        await expect(mark.first()).toHaveAttribute(
          "data-review-search-match",
          new RegExp(path.replace(".", "\\."), "u")
        );
      }
      await search.fill("no_matching_word");
      await expect(
        page.locator("diffs-container mark[data-review-search-match]")
      ).toHaveCount(0);
    } finally {
      await session.close();
    }
  });
}

// Revealing the first gap removes its separator. The method control must move
// to a remaining gap, including when CodeView virtualizes the other lines.
for (const mode of ["all", "file"] as const) {
  test(`native context then full method expansion in ${mode} view`, async ({
    page,
  }) => {
    const session = await review(page, false, 60, false, true);
    try {
      if (mode === "file") {
        await page.getByRole("button", { name: "M methods.py" }).click();
        await page
          .getByRole("button", { name: "Unified", exact: true })
          .click();
      } else {
        await page
          .getByText("methods.py", { exact: true })
          .last()
          .scrollIntoViewIfNeeded();
      }
      // methods.py is the last file; unlike a button-based locator this survives expansion.
      const viewer =
        mode === "file"
          ? page.locator(".dv-active-group diffs-container")
          : page.locator("diffs-container").last();
      const side = mode === "file" ? "unified" : "additions";
      const control = viewer.locator('[data-expand-method="Runner.run"]');
      await expect(control).toHaveCount(1);
      await expect(
        viewer.locator(`[data-${side}] [data-line="40"]`)
      ).toHaveCount(0);
      await viewer
        .locator('[data-gutter] [data-expand-index="0"] [data-expand-button]')
        .first()
        .click();
      // Reveal the virtualized gaps for assertions without depending on scroll anchoring.
      await page.setViewportSize({ width: 1440, height: 9000 });
      await expect(
        viewer.locator(`[data-${side}] [data-line="40"]`)
      ).toHaveCount(1);
      await expect(control).toHaveCount(1);
      await control.click();
      await expect(
        viewer.locator(`[data-${side}] [data-line="150"]`)
      ).toContainText("v125");
      await expect(
        viewer.locator(`[data-${side}] [data-line="265"]`)
      ).toContainText("return value");
      await expect(control).toHaveCount(0);
      await expect(
        viewer.locator(`[data-${side}] [data-line="330"]`)
      ).toHaveCount(0);
    } finally {
      await session.close();
    }
  });
}

// A focused guide must re-enable normal context controls when showing the full patch.
test("guided full-file diff expands context and methods and returns to the focused excerpt", async ({
  page,
}) => {
  const session = await review(page, false, 60, true, true, 900, true);
  try {
    const block = page.locator('[data-guide-block="method-start"]');
    await block.scrollIntoViewIfNeeded();
    await expect(block.locator("[data-expand-method]")).toHaveCount(1);
    await block
      .getByRole("button", { name: "Show full file diff", exact: true })
      .click();
    const method = block.locator('[data-expand-method="Runner.run"]');
    await expect(method).toHaveCount(1);
    await method.click();
    await expect(
      block.locator('[data-additions] [data-line="23"]')
    ).toContainText("def run");
    await block.locator("diffs-container").evaluate((element) => {
      let viewport = element.parentElement;
      while (
        viewport &&
        !(
          viewport.scrollHeight > viewport.clientHeight &&
          getComputedStyle(viewport).overflowY === "auto"
        )
      ) {
        viewport = viewport.parentElement;
      }
      if (!viewport) {
        throw new Error("Missing guide code scroll viewport");
      }
      viewport.scrollTop = viewport.scrollHeight;
      viewport.dispatchEvent(new Event("scroll"));
    });
    await expect(
      block.locator('[data-additions] [data-line="265"]')
    ).toContainText("return value");
    await block
      .getByRole("button", { name: "Show focused block", exact: true })
      .click();
    await expect(
      block.locator('[data-additions] [data-line="265"]')
    ).toHaveCount(0);
    await expect(block.locator("[data-expand-method]")).toHaveCount(1);
    await expect(
      block.getByRole("button", { name: "Show full file diff", exact: true })
    ).toBeVisible();

    const context = page.locator('[data-guide-block="c-distant.ts"]');
    await context.scrollIntoViewIfNeeded();
    await context
      .getByRole("button", { name: "Show full file diff", exact: true })
      .click();
    await expect(
      context.locator('[data-additions] [data-line="20"]')
    ).toHaveCount(0);
    await expect(
      context.locator("[data-gutter] [data-expand-button]").first()
    ).toBeVisible();
    await context.locator("[data-gutter] [data-expand-button]").first().click();
    await expect(
      context.locator('[data-additions] [data-line="20"]')
    ).toContainText("context");
  } finally {
    await session.close();
  }
});

// Tokenized alone, the excerpt opens a string at "level's" and every later line turns string-colored.
test("focused guided excerpt starting inside a docstring highlights code after it as code", async ({
  page,
}) => {
  const session = await review(page, false, 60, true, false, 900, "docstring");
  try {
    const block = page.locator('[data-guide-block="docstring"]');
    await block.scrollIntoViewIfNeeded();
    await expect(
      block.locator('[data-additions] [data-line="4"]')
    ).toContainText("lessons");
    const color = async (line: number, word: string) =>
      await block
        .locator(`[data-additions] [data-line="${line}"]`)
        .first()
        .evaluate((row, searched) => {
          const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (node.textContent?.includes(searched) === true) {
              const owner = node.parentElement;
              if (!owner) {
                throw new Error("Missing parentElement");
              }
              return getComputedStyle(owner).color;
            }
          }
          return null;
        }, word);
    await expect
      .poll(async () => [
        (await color(4, "Spread")) === (await color(4, "lessons")),
        (await color(7, "return")) !== (await color(4, "lessons")),
      ])
      .toEqual([true, true]);
    await expect(block.locator("[data-expand-button]")).toHaveCount(1);
  } finally {
    await session.close();
  }
});

test("guided explanations render tables, emphasis and Mermaid using the editable prompt", async ({
  page,
}) => {
  const session = await review(page, false, 60, true, false, 900, "rich");
  try {
    expect(session.capturedGuidePrompt()).toContain("EDITABLE_GUIDE_PROMPT");
    const block = page.locator('[data-guide-block="a-main.ts"]');
    await expect(block.locator("table")).toHaveCount(1);
    await expect(
      block.locator("strong").filter({ hasText: "Lifecycle" })
    ).toHaveCount(1);
    await expect(page.locator('[data-diagram-block="mermaid"]')).toHaveCount(2);
    for await (const diagram of inOrder(
      await page.locator('[data-diagram-block="mermaid"]').all()
    )) {
      await expect(
        diagram.locator("svg").filter({ hasText: "Finish" })
      ).toBeVisible();
    }
    // Labels are measured outside the guide's prose; its wrapping and <p> sizes must not clip them.
    expect(
      await page
        .locator('[data-diagram-block="mermaid"] foreignObject')
        .evaluateAll((objects) =>
          objects
            .filter((object) => {
              const label = object.firstElementChild;
              if (!label) {
                throw new Error("Missing diagram label");
              }
              return (
                label.scrollWidth > Number(object.getAttribute("width")) + 1 ||
                label.scrollHeight > Number(object.getAttribute("height")) + 1
              );
            })
            .map((object) => object.textContent)
        )
    ).toEqual([]);
    for await (const width of inOrder([1600, 390])) {
      await page.setViewportSize({ width, height: 1000 });
      await expect(block.locator("table")).toBeVisible();
      await expect
        .poll(
          async () =>
            await page.evaluate(
              () => document.documentElement.scrollWidth - innerWidth
            )
        )
        .toBeLessThan(2);
    }
  } finally {
    await session.close();
  }
});

for (const guided of [false, true]) {
  test(`mobile file header saves viewed state in ${guided ? "guided" : "regular"} review`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    const session = await review(page, false, 60, guided, false, 900, guided);
    try {
      const scope = guided
        ? page.locator('[data-guide-block="a-main.ts"]')
        : page.locator("body");
      const mark = scope
        .getByRole("button", { name: "Mark file as viewed", exact: true })
        .first();
      await mark.scrollIntoViewIfNeeded();
      await expect(mark).toBeVisible();
      expect(await mark.textContent()).toBe("");
      const box = await mark.boundingBox();
      expect(required(box).width).toBeGreaterThanOrEqual(44);
      expect(required(box).height).toBeGreaterThanOrEqual(44);
      expect(required(box).x + required(box).width).toBeLessThanOrEqual(390);
      await mark.tap();
      const viewedFiles = async () => {
        const snapshot = await snapshotOf(page, session.url);
        const progress = await bodyAs(
          isShape({ viewedFiles: isListOf(isText) }),
          await page.request.get(
            new URL(
              `/api/review-progress?snapshot=${encodeURIComponent(snapshot)}`,
              session.url
            ).href
          )
        );
        return progress.viewedFiles;
      };
      await expect.poll(viewedFiles).toContain("a-main.ts");
      await page.reload();
      const unmark = scope
        .getByRole("button", { name: "Mark file as not viewed", exact: true })
        .first();
      await expect(unmark).toHaveAttribute("aria-pressed", "true");
      await unmark.scrollIntoViewIfNeeded();
      await unmark.tap();
      await expect.poll(viewedFiles).not.toContain("a-main.ts");
    } finally {
      await context.close();
      await session.close();
    }
  });
}

test("focused guided Go blocks expand previous lines and named methods without a full-file prerequisite", async ({
  page,
}) => {
  const session = await review(page, false, 60, true, "go", 900, true);
  try {
    const block = page.locator('[data-guide-block="method-start"]');
    await block.scrollIntoViewIfNeeded();
    await expect(
      block.locator('[data-expand-method="Runner.Run"]')
    ).toHaveCount(1);
    await expect(
      block.locator('[data-additions] [data-line="22"]')
    ).toHaveCount(0);
    await block.locator("[data-expand-button]").first().click();
    await expect(
      block.locator('[data-additions] [data-line="40"]')
    ).toBeVisible();
    // Growing the excerpt must not reveal the file's other changes (method-end).
    await expect(
      block.locator('[data-additions] [data-line="214"]')
    ).toHaveCount(0);
    await block.locator('[data-expand-method="Runner.Run"]').click();
    await expect(
      block.locator('[data-additions] [data-line="22"]')
    ).toContainText("func (r *Runner) Run");
    await block
      .getByRole("button", { name: "Show focused block", exact: true })
      .click();
    await expect(
      block.locator('[data-additions] [data-line="22"]')
    ).toHaveCount(0);
    await block.locator('[data-expand-method="Runner.Run"]').click();
    await expect(
      block.locator('[data-additions] [data-line="22"]')
    ).toContainText("func (r *Runner) Run");
    const context = page.locator('[data-guide-block="implementation"]');
    await context.scrollIntoViewIfNeeded();
    await expect(context.locator('[data-expand-method="widget"]')).toHaveCount(
      1
    );
    await context.locator('[data-expand-method="widget"]').click();
    await expect(
      context.locator('[data-unified] [data-line="1"]')
    ).toContainText("export function widget");
    await selectLine(page, context.locator("diffs-container"), 1, "unified");
    await comment(page, "Expanded unchanged signature");
    await expect
      .poll(async () => await annotations(page))
      .toContainEqual(
        expect.objectContaining({
          filePath: "helper.ts",
          lineStart: 1,
          side: "new",
          text: "Expanded unchanged signature",
        })
      );
    const added = page.locator('[data-guide-block="part-1"]');
    await added.scrollIntoViewIfNeeded();
    await added.locator("[data-expand-button]").first().click();
    await expect(added.locator('[data-line="231"]').first()).toBeVisible();
    await expect(added.locator('[data-line="1"]')).toHaveCount(0);
    await added
      .getByRole("button", { name: "Show focused block", exact: true })
      .click();
    await expect(added.locator('[data-line="231"]')).toHaveCount(0);
  } finally {
    await session.close();
  }
});

test("guided explanations span the file list and code, with a hideable resizable list on desktop and phone", async ({
  page,
}) => {
  const session = await review(page, false, 60, true, false, 900, "layout");
  try {
    const prose = page.locator('[data-guide-section-layout="prose"]').first();
    await expect(prose).toContainText("Lifecycle overview");
    await expect(prose.locator("[data-guide-code]")).toHaveCount(0);
    await expect(prose.locator('[role="separator"]')).toHaveCount(0);
    expect(
      required(await prose.locator("[data-guide-explanation]").boundingBox())
        .width
    ).toBeGreaterThan(required(await prose.boundingBox()).width - 2);
    const section = page
      .locator('[data-guide-section-layout="stacked"]')
      .first();
    const explanation = section.locator("[data-guide-explanation]");
    const files = section.locator("[data-guide-files]");
    const code = section.locator("[data-guide-code]");
    const divider = section.getByRole("separator");
    await section.locator("h3").scrollIntoViewIfNeeded();
    const textBox = required(await explanation.boundingBox());
    const filesBox = required(await files.boundingBox());
    const initialCode = required(await code.boundingBox());
    expect(textBox.width).toBeGreaterThan(
      required(await section.boundingBox()).width - 2
    );
    expect(filesBox.y).toBeGreaterThanOrEqual(textBox.y + textBox.height - 1);
    expect(initialCode.y).toBe(filesBox.y);
    expect(initialCode.x).toBeGreaterThan(filesBox.x + filesBox.width);
    const bar = required(await divider.boundingBox());
    const y = Math.max(90, bar.y + 40);
    await page.mouse.move(bar.x + bar.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(bar.x + 134, y, { steps: 8 });
    await page.mouse.up();
    await expect
      .poll(async () => required(await files.boundingBox()).width)
      .toBeGreaterThan(filesBox.width + 75);
    expect(required(await code.boundingBox()).width).toBeLessThan(
      initialCode.width - 75
    );
    expect(required(await explanation.boundingBox()).width).toBe(textBox.width);
    await divider.focus();
    await divider.press("Home");
    await expect(divider).toHaveAttribute("aria-valuenow", "15");
    await divider.press("ArrowLeft");
    await expect(divider).toHaveAttribute("aria-valuenow", "15");
    await divider.press("End");
    await expect(divider).toHaveAttribute("aria-valuenow", "40");
    await divider.press("ArrowRight");
    await expect(divider).toHaveAttribute("aria-valuenow", "40");
    await divider.press("Enter");
    await expect(divider).toHaveAttribute("aria-valuenow", "25");
    await section.getByRole("button", { name: "Hide file list" }).click();
    await expect(files).toHaveCount(0);
    await expect(divider).toHaveCount(0);
    expect(required(await code.boundingBox()).width).toBe(textBox.width);
    await expect(section.locator("diffs-container").first()).toBeVisible();
    await section.getByRole("button", { name: "Show file list" }).click();
    await expect(files).toBeVisible();
    await prose.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: join(proofDir, "guide-stacked-desktop.png"),
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await section.locator("h3").scrollIntoViewIfNeeded();
    await expect(divider).toBeHidden();
    const mobileText = required(await explanation.boundingBox());
    const mobileFiles = required(await files.boundingBox());
    const mobileCode = required(await code.boundingBox());
    expect(mobileFiles.y).toBeGreaterThanOrEqual(
      mobileText.y + mobileText.height - 1
    );
    expect(mobileCode.y).toBeGreaterThanOrEqual(
      mobileFiles.y + mobileFiles.height - 1
    );
    expect(Math.abs(mobileCode.width - mobileText.width)).toBeLessThan(2);
    expect(mobileCode.x + mobileCode.width).toBeLessThanOrEqual(390);
    await page.screenshot({ path: join(proofDir, "guide-stacked-mobile.png") });
    await section.getByRole("button", { name: "Hide file list" }).click();
    await expect(files).toHaveCount(0);
    expect(required(await code.boundingBox()).width).toBe(mobileText.width);
    await expect(prose.locator("[data-guide-code]")).toHaveCount(0);
  } finally {
    await session.close();
  }
});

test("a long guided chapter can be marked reviewed from its footer and folds with the next chapter in view", async ({
  page,
}) => {
  const session = await review(page, false, 60, true, false, 900, "layout");
  try {
    const chapter = page.locator("[data-guide-section-with-code]").filter({
      has: page.getByRole("heading", { name: "New calls", exact: true }),
    });
    const footer = chapter.locator("[data-guide-section-footer]");
    const folded = page.getByRole("button", {
      name: "Un-mark as reviewed",
      exact: true,
    });
    for await (const [name, width, height] of inOrder([
      ["desktop", 1440, 900],
      ["mobile", 390, 844],
    ] as const)) {
      await page.setViewportSize({ width, height });
      await footer.scrollIntoViewIfNeeded();
      // The footer closes the card: nothing of the chapter sits below it.
      const card = required(await chapter.boundingBox());
      const bar = required(await footer.boundingBox());
      expect(
        Math.abs(card.y + card.height - (bar.y + bar.height))
      ).toBeLessThan(2);
      expect(bar.x + bar.width).toBeLessThanOrEqual(width);
      await expect(
        chapter.getByRole("heading", { name: "New calls", exact: true })
      ).not.toBeInViewport();
      await footer
        .getByRole("button", { name: "Reviewed", exact: true })
        .click();
      await expect(chapter).toHaveCount(0);
      await expect(folded).toBeInViewport();
      await expect(
        page.getByRole("heading", { name: "Implementation", exact: true })
      ).toBeInViewport();
      await page.screenshot({
        path: join(proofDir, `guide-footer-reviewed-${name}.png`),
      });
      await folded.click();
      await expect(chapter).toHaveCount(1);
    }
  } finally {
    await session.close();
  }
});

test("a large source keeps changed lines navigable without sending all its folded context to Shiki", async ({
  page,
}) => {
  // Count work instead of setting a CPU-dependent wall-clock threshold.
  await page.addInitScript(() => {
    const sizes: number[] = [];
    window.__highlightSizes = sizes;
    const post: unknown = Object.getOwnPropertyDescriptor(
      Worker.prototype,
      "postMessage"
    )?.value;
    if (typeof post !== "function") {
      throw new TypeError("Missing Worker.prototype.postMessage");
    }
    Worker.prototype.postMessage = function postMessage(
      this: Worker,
      message: unknown,
      transferOrOptions?: Transferable[] | StructuredSerializeOptions
    ) {
      if (
        typeof message === "object" &&
        message !== null &&
        "type" in message &&
        message.type === "diff" &&
        "diff" in message &&
        typeof message.diff === "object" &&
        message.diff !== null &&
        "additionLines" in message.diff &&
        Array.isArray(message.diff.additionLines)
      ) {
        sizes.push(message.diff.additionLines.length);
      }
      Reflect.apply(
        post,
        this,
        transferOrOptions === undefined
          ? [message]
          : [message, transferOrOptions]
      );
    };
  });
  const session = await review(page, false, 6500);
  try {
    const large = page.locator("diffs-container").nth(2);
    await large.scrollIntoViewIfNeeded();
    // Wait for full-file hydration: the patch alone has no expandable gap.
    await expect(large.locator("[data-expand-button]").first()).toBeAttached();
    const row = large.locator('[data-additions] [data-line="6503"]').first();
    await expect(row).toHaveText("export const distant = widget(5);");
    await expect(row.locator("[data-diff-span]")).toHaveText("5");
    await row
      .locator("[data-char]")
      .filter({ hasText: /^widget$/u })
      .click({ modifiers: ["ControlOrMeta"] });
    await expect(
      page
        .getByLabel("Symbol locations")
        .getByRole("heading", { name: "Definitions", exact: true })
    ).toBeVisible();
    const sizes = await page.evaluate(() => window.__highlightSizes);
    expect(sizes.length).toBeGreaterThan(0);
    expect(Math.max(...sizes)).toBeLessThan(6500);
  } finally {
    await session.close();
  }
});
