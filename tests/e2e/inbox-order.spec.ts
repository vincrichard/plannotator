/**
 * The list's order inside a section (owner ruling 2026-10-08): newest first,
 * by the thread's latest message, in every section. Proved in a real browser
 * against the compiled binary: three agents (Pi, then OpenCode, then Claude
 * Code) each ask a question through `plannotator inbox mcp` with the MCP
 * SDK's stdio client (scripts/inbox-sim.ts), and "Waiting on you" reads
 * Claude Code, OpenCode, Pi. A reply to Pi's question moves its row to Sent
 * once the person leaves the thread;
 * a newer agent message waits behind "N new" and, once shown, sits at the top
 * of its section.
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 * PNGs light and dark at 1440 by 900 land in .local/proof/order/.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import nodePath from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";

import { SimAgent, scratchProject } from "../../scripts/inbox-sim";
import { inOrder } from "../helpers/in-order";
import { repoRoot } from "../helpers/repo-root";
import { inboxScratch, removeInboxScratch } from "./inbox-scratch";

const { join, resolve } = nodePath;

const repo = repoRoot;
const binary = resolve(
  process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, ".local/plannotator")
);
const proofDir = join(
  resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, ".local/proof")),
  "order"
);

const question = (prompt: string) =>
  [":::question", prompt, "", "- [ ] Yes", "- [ ] No", ":::"].join("\n");

interface World {
  root: string;
  dataDir: string;
  url: string;
  ledger: string;
  opencodeMessage: string;
  agents: SimAgent[];
  context: BrowserContext;
  page: Page;
  errors: string[];
  threads: { pi: string; opencode: string; claude: string };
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

/** A section's thread ids, top to bottom. */
const sectionOrder = async (page: Page, section: string): Promise<string[]> =>
  await page
    .locator(`[data-section-id="${section}"] [data-thread-id]`)
    .evaluateAll((rows) => rows.map((row) => row.dataset.threadId ?? ""));

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch("plannotator-inbox-order-e2e-");
  const dataDir = join(root, "data");
  const env = {
    PATH: process.env.PATH ?? "",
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
  const ledger = scratchProject(join(root, "src"), "ledger");
  const pi = await SimAgent.connect({ binary, env, name: "Pi", host: "pi" });
  const opencode = await SimAgent.connect({
    binary,
    env,
    name: "OpenCode",
    host: "opencode",
  });
  const claude = await SimAgent.connect({
    binary,
    env,
    name: "Claude Code",
    host: "claude-code",
  });
  // In order A, B, C, a few ms apart so each has its own time.
  const a = await pi.send({
    project_path: ledger,
    subject: "Keep the CSV header row?",
    body: question("Keep the CSV header row?"),
  });
  await sleep(20);
  const b = await opencode.send({
    project_path: ledger,
    subject: "Ship the export behind a flag?",
    body: question("Ship the export behind a flag?"),
  });
  await sleep(20);
  const c = await claude.send({
    project_path: ledger,
    subject: "Rerun the March ledger?",
    body: question("Rerun the March ledger?"),
  });
  world = {
    root,
    dataDir,
    url,
    ledger,
    opencodeMessage: b.message_id,
    agents: [pi, opencode, claude],
    context,
    page,
    errors,
    threads: { pi: a.thread_id, opencode: b.thread_id, claude: c.thread_id },
  };
});

test.afterAll(async () => {
  try {
    if (!builtWorld()) {
      return;
    }
    await Promise.all(
      world.agents.map(async (a) => {
        await a.close().catch(() => {});
      })
    );
    await world.context.close();
  } finally {
    // Every Inbox this spec started, then its folders (inbox-scratch.ts).
    await removeInboxScratch();
  }
});

test('three agents ask in order A, B, C: "Waiting on you" reads C, B, A', async () => {
  const { page, threads } = world;
  await page.goto(world.url);
  await expect(
    page.locator('[data-section-id="waiting"] [data-thread-id]')
  ).toHaveCount(3);
  expect(await sectionOrder(page, "waiting")).toEqual([
    threads.claude,
    threads.opencode,
    threads.pi,
  ]);
  await expect(page.locator(".ib-band")).toHaveText([/^Waiting on you\s*3$/u]);
  await shot("1-waiting-newest-first");
});

test("a reply to A moves A to Sent; Waiting keeps C, B", async () => {
  const { page, threads } = world;
  await page.locator(`[data-thread-id="${threads.pi}"]`).click();
  const pane = page.locator("section.ib-pane");
  await expect(
    pane.getByRole("heading", { name: "Keep the CSV header row?" })
  ).toBeVisible();
  await pane.getByText("Yes", { exact: true }).click();
  await expect(
    pane.getByText(/^Picked \d{1,2}:\d{2} [AP]M, not sent$/u)
  ).toBeVisible();
  await page.locator(".ib-pfoot").getByRole("button", { name: "Send" }).click();
  const row = page.locator(`.ib-lbody [data-thread-id="${threads.pi}"]`);
  await expect(row).toHaveAttribute("data-section", "sent");
  await expect(row).toContainText("Saved for Pi");
  // While the thread is open the person's own Send does not reorder the list (owner ruling 2026-10-11).
  expect(await sectionOrder(page, "waiting")).toEqual([
    threads.claude,
    threads.opencode,
    threads.pi,
  ]);
  await page.keyboard.press("Escape");
  await expect(pane).toHaveCount(0);
  await expect
    .poll(async () => await sectionOrder(page, "waiting"))
    .toEqual([threads.claude, threads.opencode]);
  expect(await sectionOrder(page, "sent")).toEqual([threads.pi]);
  await shot("2-reply-moves-a-to-sent");
});

test('a newer agent message waits behind "N new"; shown, its row is first in its section; no page errors', async () => {
  const { page, threads } = world;
  const [, opencode] = world.agents;
  if (!opencode) {
    throw new Error("Expected opencode agent");
  }
  const before = await sectionOrder(page, "waiting");
  await opencode.send({
    project_path: world.ledger,
    reply_to: world.opencodeMessage,
    body: question("Also gzip the file?"),
  });
  // The held rule (PR 1772): the order on screen waits for an action.
  await expect(page.locator("[data-inbox-notice]")).toContainText(
    "1 new in ledger"
  );
  expect(await sectionOrder(page, "waiting")).toEqual(before);
  await page.locator("[data-inbox-notice]").click();
  await expect
    .poll(async () => await sectionOrder(page, "waiting"))
    .toEqual([threads.opencode, threads.claude]);
  await shot("3-newer-message-first");
  expect(world.errors).toEqual([]);
});
