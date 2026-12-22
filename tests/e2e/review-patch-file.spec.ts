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

/** `plannotator review --patch-file` in a real browser: references and discussion threads, with and without the patch's repository. */
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { inOrder } from "../helpers/in-order";
import {
  checked,
  isAnything,
  isListOf,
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
  process.env.PLANNOTATOR_E2E_PROOF_DIR ?? ".local/proof/patch-file"
);
const parentId = "11111111-1111-4111-8111-111111111111";
const forkId = "22222222-2222-4222-8222-222222222222";

test.use({
  viewport: { width: 1600, height: 1000 },
  actionTimeout: 15_000,
  screenshot: "only-on-failure",
});
test.beforeAll(() => mkdirSync(proofDir, { recursive: true }));

type Git = (...args: string[]) => string;

const reviewPatch = async (
  page: Page,
  launchFrom: "repository" | "elsewhere",
  makePatch?: (git: Git, repo: string) => string
) => {
  const root = mkdtempSync(join(tmpdir(), "plannotator-patch-file-"));
  const repo = join(root, "repo");
  for (const dir of [repo, join(root, "elsewhere"), join(root, "bin")]) {
    mkdirSync(dir);
  }
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const git: Git = (...args) => {
    const result = spawnSync(
      "git",
      [
        "-C",
        repo,
        "-c",
        "user.name=Patch test",
        "-c",
        "user.email=patch@example.invalid",
        ...args,
      ],
      { encoding: "utf-8", env: gitEnv }
    );
    expect(result.status, result.stderr).toBe(0);
    return result.stdout;
  };
  git("init", "-b", "main");
  writeFileSync(
    join(repo, "a-main.ts"),
    "import { widget } from './helper';\nexport const main = widget(0);\n"
  );
  const below = `${"// filler\n".repeat(12)}export const distant = widget(22);\n`;
  writeFileSync(
    join(repo, "helper.ts"),
    `export function widget(value: number) {\n  return value * 2;\n}\n${below}`
  );
  writeFileSync(
    join(repo, "original.ts"),
    "export const original = widget(7);\n"
  );
  writeFileSync(
    join(repo, "unchanged.ts"),
    "export const outside = widget(9);\n"
  );
  git("add", ".");
  git("commit", "-m", "base");
  writeFileSync(
    join(repo, "a-main.ts"),
    "import { widget } from './helper';\nexport const main = widget(10);\n"
  );
  writeFileSync(
    join(repo, "helper.ts"),
    `// Doubles.\nexport function widget(value: number, scale = 2) {\n  return value * scale;\n}\n${below}`
  );
  writeFileSync(
    join(repo, "copied.ts"),
    "export const original = widget(7);\n"
  );
  git("add", ".");
  const patch = join(root, "change.patch");
  writeFileSync(
    patch,
    makePatch?.(git, repo) ??
      git("diff", "--cached", "-C", "--find-copies-harder")
  );
  // The patch is under review, not applied.
  git("reset", "-q", "--hard");
  writeFileSync(
    join(root, "bin", "claude"),
    `#!/bin/sh\ncat > "${join(root, "asked")}"\nprintf '%s\\n' '{"type":"system","subtype":"init","session_id":"${forkId}"}' '{"type":"result","subtype":"success","session_id":"${forkId}","result":"Because the scale is now a choice."}'\n`,
    { mode: 0o700 }
  );

  const ready = join(root, "ready.jsonl");
  const child = spawn(binary, ["review", "--patch-file", patch, "--json"], {
    cwd: launchFrom === "repository" ? repo : join(root, "elsewhere"),
    env: {
      PATH: `${join(root, "bin")}:${process.env.PATH}`,
      PLANNOTATOR_DISCUSSION_PROVIDER: "claude",
      PLANNOTATOR_DISCUSSION_SESSION_ID: parentId,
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
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (data) => {
    stderr += data;
  });
  const close = async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      // This test's own review child.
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
    return { close, asked: () => readFileSync(join(root, "asked"), "utf-8") };
  } catch (error) {
    await close();
    throw error;
  }
};

const changedCall = (page: Page) =>
  page
    .locator("diffs-container")
    .first()
    .locator('[data-additions] [data-line="2"] [data-char]')
    .filter({ hasText: /^widget$/u });
const locations = (page: Page) => page.getByLabel("Symbol locations");
const choose = async (page: Page, name: string) => {
  await locations(page).getByRole("button", { name, exact: true }).click();
};
/** The first Ask agent thread, as the review page itself reads it. */
const firstThread = async (page: Page) => {
  const answer: unknown = await page.evaluate(async (): Promise<unknown> => {
    const response = await fetch("/api/review-discussions");
    return await response.json();
  });
  return checked(
    isShape({
      threads: isListOf(
        isShape({
          anchor: isAnything,
          status: isAnything,
          conversionSaved: isAnything,
          messages: isListOf(isShape({ text: isAnything })),
        })
      ),
    }),
    answer
  ).threads[0];
};
const statuses = (page: Page) =>
  page.getByLabel("References", { exact: true }).getByRole("status");

test("away from its repository, a patch answers references and questions by itself", async ({
  page,
}) => {
  const session = await reviewPatch(page, "elsewhere");
  try {
    await changedCall(page).hover();
    await expect(page.locator("[data-token-hover-card]")).toContainText(
      "export function widget(value: number, scale = 2) {"
    );
    await changedCall(page).click({ modifiers: ["ControlOrMeta"] });
    await expect(locations(page)).toContainText(
      "Searched only the lines in this patch"
    );
    await expect(page.locator("[data-token-hover-card]")).toHaveCount(0);
    await choose(page, ":2 export function widget(value: number, scale = 2) {");
    await expect(
      page.locator('[data-reference-file="helper.ts"] [data-line="2"]').last()
    ).toBeVisible();
    await expect(statuses(page)).toHaveCount(0);
    await expect(locations(page)).not.toContainText("unchanged.ts");

    // The previewed definition takes a question, answered by the launching session.
    const row = page.locator(
      '[data-reference-file="helper.ts"] [data-additions]'
    );
    await row.locator('[data-column-number="2"]').last().click();
    if (!(await page.getByPlaceholder("Leave feedback...").isVisible())) {
      await row.locator('[data-column-number="2"]').last().hover();
      await row
        .locator('[data-column-number="2"] [data-utility-button]')
        .click();
    }
    await page.getByPlaceholder("Leave feedback...").fill("Why a scale?");
    await expect(
      page.locator(".review-toolbar").getByRole("button", { name: "Ask AI" })
    ).toHaveCount(0);
    await page
      .locator(".review-toolbar")
      .getByRole("button", { name: "Ask agent", exact: true })
      .click();
    await expect
      .poll(async () => {
        const thread = await firstThread(page);
        return thread?.messages.at(-1)?.text;
      })
      .toBe("Because the scale is now a choice.");
    expect(session.asked()).toContain("NOT the reviewed code");
    await page.screenshot({ path: join(proofDir, "elsewhere.png") });
  } finally {
    await session.close();
  }
});

for (const launchFrom of ["repository", "elsewhere"] as const) {
  test(`in a git format-patch read from ${launchFrom}, each commit's diff opens and keeps its own question`, async ({
    page,
  }) => {
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(String(error)));
    page.on("console", (message) => {
      if (/PatchDiff|unparseable/u.test(message.text())) {
        problems.push(message.text());
      }
    });
    const session = await reviewPatch(page, launchFrom, (git, repo) => {
      git("reset", "-q", "--hard");
      const commit = (path: string, text: string) => {
        writeFileSync(join(repo, path), text);
        git("add", ".");
        git("commit", "-qm", `change ${path}`);
      };
      const filler = "// filler\n".repeat(3);
      commit("a-main.ts", `${filler}widget('base');\n`);
      for (const word of ["first", "second"]) {
        commit("a-main.ts", `${filler}widget('${word}');\n`);
      }
      // So the mail of another commit follows each diff of a-main.ts.
      commit("z-last.ts", `${filler}widget('last');\n`);
      return git("format-patch", "--stdout", "-3");
    });
    try {
      await page
        .locator("diffs-container")
        .first()
        .locator('[data-additions] [data-line="4"] [data-char]')
        .filter({ hasText: /^widget$/u })
        .click({ modifiers: ["ControlOrMeta"] });
      await choose(page, ":4 widget('second');");
      const preview = page.locator(
        '[data-reference-file="a-main.ts"] [data-additions]'
      );
      await expect(preview.locator('[data-line="4"]').last()).toContainText(
        "widget('second');"
      );
      await expect(statuses(page)).toHaveCount(0);

      await preview.locator('[data-column-number="4"]').last().click();
      if (!(await page.getByPlaceholder("Leave feedback...").isVisible())) {
        await preview.locator('[data-column-number="4"]').last().hover();
        await preview
          .locator('[data-column-number="4"] [data-utility-button]')
          .click();
      }
      await page.getByPlaceholder("Leave feedback...").fill("Why second?");
      await page
        .locator(".review-toolbar")
        .getByRole("button", { name: "Ask agent", exact: true })
        .click();
      await expect
        .poll(async () => {
          const thread = await firstThread(page);
          return thread?.anchor;
        })
        .toMatchObject({
          filePath: "a-main.ts",
          lineStart: 4,
          fileOccurrence: 1,
        });
      const shown = page
        .locator("diffs-container")
        .filter({ has: page.locator("[data-discussion-id]") });
      await expect(shown.first()).toBeVisible();
      for await (const card of inOrder(await shown.all())) {
        await expect(
          card.locator('[data-additions] [data-line="4"]')
        ).toContainText("widget('second');");
      }
      expect(problems).toEqual([]);
      await page.screenshot({
        path: join(proofDir, `format-patch-${launchFrom}.png`),
      });

      // Made a change request and restored, it still leads to the commit it was asked about.
      await expect
        .poll(async () => {
          const thread = await firstThread(page);
          return thread?.status;
        })
        .toBe("answered");
      const card = page.locator("[data-discussion-id]").first();
      const toggle = card.locator("button[aria-expanded]");
      if ((await toggle.getAttribute("aria-expanded")) === "false") {
        await toggle.click();
      }
      await card
        .getByRole("button", { name: "Request change", exact: true })
        .click();
      await card
        .getByLabel("Change request", { exact: true })
        .fill("Rename the second one");
      await card
        .getByRole("button", { name: "Save change request", exact: true })
        .click();
      await expect
        .poll(async () => {
          const thread = await firstThread(page);
          return thread?.conversionSaved;
        })
        .toBe(true);
      await page.reload();
      await page.getByRole("button", { name: "Restore", exact: true }).click();
      await page
        .getByRole("button", { name: /Mark as viewed.*z-last.ts/u })
        .first()
        .click();
      if (
        !(await page.getByRole("heading", { name: "Annotations" }).isVisible())
      ) {
        await page.getByTitle("Annotations", { exact: true }).click();
      }
      await page
        .getByText("Rename the second one", { exact: true })
        .last()
        .click();
      await expect(
        page
          .locator('diffs-container:visible [data-additions] [data-line="4"]')
          .first()
      ).toContainText("widget('second');");
    } finally {
      await session.close();
    }
  });
}

test("an ordinary comment leads back to the commit it was made on, past a file that gave up the name", async ({
  page,
}) => {
  const session = await reviewPatch(page, "elsewhere", (git, repo) => {
    git("reset", "-q", "--hard");
    const commit = (path: string, text: string) => {
      writeFileSync(join(repo, path), text);
      git("add", ".");
      git("commit", "-qm", `change ${path}`);
    };
    const filler = "// filler\n".repeat(3);
    commit("a-main.ts", `${filler}widget('base');\n`);
    git("mv", "a-main.ts", "moved.ts");
    commit("a-first.ts", `${filler}widget('source');\n`);
    for (const word of ["first", "second"]) {
      commit("a-main.ts", `${filler}widget('${word}');\n`);
    }
    commit("z-last.ts", `${filler}widget('last');\n`);
    return git("format-patch", "--stdout", "-4");
  });
  try {
    await page
      .locator("diffs-container")
      .first()
      .locator('[data-additions] [data-line="4"] [data-char]')
      .filter({ hasText: /^widget$/u })
      .click({ modifiers: ["ControlOrMeta"] });
    await choose(page, ":4 widget('second');");
    const preview = page.locator(
      '[data-reference-file="a-main.ts"] [data-additions]'
    );
    await preview.locator('[data-column-number="4"]').last().click();
    if (!(await page.getByPlaceholder("Leave feedback...").isVisible())) {
      await preview.locator('[data-column-number="4"]').last().hover();
      await preview
        .locator('[data-column-number="4"] [data-utility-button]')
        .click();
    }
    await page
      .getByPlaceholder("Leave feedback...")
      .fill("Rename the second one");
    const saved = page.waitForResponse(
      (response) =>
        response.url().includes("/api/draft") &&
        response.request().method() === "POST" &&
        required(response.request().postData()).includes(
          "Rename the second one"
        )
    );
    await page
      .locator(".review-toolbar")
      .getByRole("button", { name: "Add Comment", exact: true })
      .click();
    const savedDraft = await saved;
    expect(
      checked(
        isShape({ codeAnnotations: isAnything }),
        savedDraft.request().postDataJSON()
      ).codeAnnotations
    ).toMatchObject([{ filePath: "a-main.ts", fileOccurrence: 1 }]);
    await page.reload();
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await page
      .getByRole("button", { name: /Mark as viewed.*z-last.ts/u })
      .first()
      .click();
    if (
      !(await page.getByRole("heading", { name: "Annotations" }).isVisible())
    ) {
      await page.getByTitle("Annotations", { exact: true }).click();
    }
    await page
      .getByText("Rename the second one", { exact: true })
      .last()
      .click();
    await expect(
      page
        .locator('diffs-container:visible [data-additions] [data-line="4"]')
        .first()
    ).toContainText("widget('second');");
  } finally {
    await session.close();
  }
});

test("a suggestion starts from the selected code, not from a hunk the next commit's message quotes", async ({
  page,
}) => {
  const session = await reviewPatch(page, "elsewhere", (git, repo) => {
    git("commit", "-qm", "first");
    writeFileSync(join(repo, "other.ts"), "// other\n");
    git("add", ".");
    git("commit", "-qm", "second\n\n@@ -2 +2 @@\n-wrong\n+unrelated");
    return git("format-patch", "--stdout", "-C", "--find-copies-harder", "-2");
  });
  try {
    // All files is the opening view. The message follows the last file of the first commit.
    const card = page
      .locator("diffs-container")
      .filter({ hasText: "scale = 2" })
      .first();
    await card.locator('[data-additions] [data-column-number="2"]').click();
    if (!(await page.getByPlaceholder("Leave feedback...").isVisible())) {
      await card.locator('[data-additions] [data-column-number="2"]').hover();
      await card
        .locator(
          '[data-additions] [data-column-number="2"] [data-utility-button]'
        )
        .click();
    }
    await page
      .locator(".review-toolbar")
      .getByRole("button", { name: /suggested code/iu })
      .click();
    await expect(page.locator(".review-toolbar textarea").last()).toHaveValue(
      "export function widget(value: number, scale = 2) {"
    );
    await page.screenshot({ path: join(proofDir, "suggestion.png") });
  } finally {
    await session.close();
  }
});

test("a hunk quoted in the next commit's message does not hide the line a reference leads to", async ({
  page,
}) => {
  const session = await reviewPatch(page, "elsewhere", (git, repo) => {
    git("commit", "-qm", "first");
    writeFileSync(join(repo, "other.ts"), "// other\n");
    git("add", ".");
    git("commit", "-qm", "second\n\n@@ -2 +2 @@\n-wrong\n+unrelated");
    return git("format-patch", "--stdout", "-2");
  });
  try {
    await changedCall(page).click({ modifiers: ["ControlOrMeta"] });
    await choose(page, ":2 export function widget(value: number, scale = 2) {");
    await expect(
      page.locator('[data-reference-file="helper.ts"] [data-line="2"]').last()
    ).toBeVisible();
    await expect(statuses(page)).toHaveCount(0);
  } finally {
    await session.close();
  }
});

test("from its repository, a patch also reaches the files it does not touch", async ({
  page,
}) => {
  const session = await reviewPatch(page, "repository");
  try {
    await changedCall(page).click({ modifiers: ["ControlOrMeta"] });
    await expect(
      locations(page).getByRole("heading", { name: "Definitions", exact: true })
    ).toBeVisible();
    await expect(locations(page)).not.toContainText("Searched only");
    // The definition the patch replaces is still on disk, and is not offered.
    await expect(locations(page)).not.toContainText("widget(value: number) {");
    // Lines from the patch's hunk to one it moves but does not show, asked about from the preview: on disk they are at other numbers.
    await choose(page, ":17 export const distant = widget(22);");
    const distant = page.locator(
      '[data-reference-file="helper.ts"] [data-additions]'
    );
    await distant.locator('[data-column-number="6"]').last().click();
    await distant
      .locator('[data-column-number="17"]')
      .last()
      .click({ modifiers: ["Shift"] });
    if (!(await page.getByPlaceholder("Leave feedback...").isVisible())) {
      await distant.locator('[data-column-number="17"]').last().hover();
      await distant
        .locator('[data-column-number="17"] [data-utility-button]')
        .click();
    }
    await page
      .getByPlaceholder("Leave feedback...")
      .fill("What value does this pass?");
    await page
      .locator(".review-toolbar")
      .getByRole("button", { name: "Ask agent", exact: true })
      .click();
    await expect
      .poll(() => {
        try {
          return session.asked();
        } catch {
          return "";
        }
      })
      .toContain("17 | export const distant = widget(22);");
    expect(session.asked()).toContain("- a-main.ts");
    // The patch does not say which version it copied, so only the file it was copied from is offered.
    await expect(
      locations(page).getByTitle("copied.ts", { exact: true })
    ).toHaveCount(0);
    await expect(locations(page)).toContainText(
      "Not searched: 1 file only moved"
    );
    await choose(page, ":1 export const original = widget(7);");
    await expect(
      page.locator('[data-reference-file="original.ts"] [data-line="1"]').last()
    ).toContainText("export const original = widget(7);");
    await choose(page, ":1 export const outside = widget(9);");
    await expect(
      page
        .locator('[data-reference-file="unchanged.ts"] [data-line="1"]')
        .last()
    ).toBeVisible();
    await expect(page.getByText("Unchanged file · Working tree")).toBeVisible();
    await expect(statuses(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Git Add/u })).toHaveCount(0);
    await page.screenshot({ path: join(proofDir, "repository.png") });
  } finally {
    await session.close();
  }
});
