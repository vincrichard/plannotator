/**
 * The Inbox sidebar is Workspaces' sidebar primitive (packages/inbox/shell),
 * proved in a real Chromium against the compiled binary under a temp
 * PLANNOTATOR_DATA_DIR: the toggle closes and opens it on the shell spring
 * (the width sampled every frame), ⌘B / Ctrl+B toggles it (not while typing), the choice
 * survives a reload, the hover peek shows the navigation while it is closed,
 * the edge collapses on a click and resizes on a drag (and closes past half
 * the minimum, reopening when the held pointer comes back), reduced motion
 * lands without travel, and a phone width gets the sheet.
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 * The PNGs, the video and the sampled curves land in .local/proof/sidebar/.
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";

import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";

import {
  DEMO_MESSAGES,
  SimAgent,
  scratchProject,
} from "../../scripts/inbox-sim";
import { inOrder } from "../helpers/in-order";
import { repoRoot } from "../helpers/repo-root";
import { bodyAs, isListOf, isShape, isText, required } from "../helpers/values";
import { inboxScratch, removeInboxScratch } from "./inbox-scratch";

const { join, resolve } = nodePath;

const repo = repoRoot;
const builtBinary = resolve(
  process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, ".local/plannotator")
);
const proofDir = join(
  resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, ".local/proof")),
  "sidebar"
);
const WIDTH = 232;

interface World {
  root: string;
  dataDir: string;
  url: string;
  agent: SimAgent;
  context: BrowserContext;
  page: Page;
  errors: string[];
}

let world: World;
/** The world, or nothing when `beforeAll` failed before it was assembled. */
const builtWorld = (): World | undefined => world;
const curves: Record<string, [number, number][]> = {};

const side = (page: Page) =>
  page.getByRole("complementary", { name: "Inbox navigation" });

/** The in-flow spacer's width every animation frame for `ms`, while `act` runs. */
const sampleWidth = async (
  page: Page,
  act: () => Promise<void>,
  ms = 900
): Promise<[number, number][]> => {
  const sampling = page.evaluate(async (duration) => {
    const { promise, resolve: done } =
      Promise.withResolvers<[number, number][]>();
    const out: [number, number][] = [];
    const t0 = performance.now();
    const tick = () => {
      const gap = document.querySelector(".ib-sb-gap");
      const t = performance.now() - t0;
      out.push([
        Math.round(t),
        gap ? Number(getComputedStyle(gap).width.replace(/px$/u, "")) : -1,
      ]);
      if (t < duration) {
        requestAnimationFrame(tick);
      } else {
        done(out);
      }
    };
    requestAnimationFrame(tick);
    return await promise;
  }, ms);
  await page.waitForTimeout(32);
  await act();
  return await sampling;
};

/** The widths strictly between the ends: the frames the spring drew. */
const travel = (samples: [number, number][], end: number): number[] =>
  samples.map(([, w]) => w).filter((w) => w > 0.5 && w < end - 0.5);

const shot = async (name: string): Promise<void> => {
  const { page } = world;
  for await (const scheme of inOrder(["light", "dark"] as const)) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(proofDir, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({
    colorScheme: "light",
    reducedMotion: "no-preference",
  });
};

const cookie = async (
  page: Page,
  name: string
): Promise<string | undefined> => {
  const cookies = await page.context().cookies();
  return cookies.find((c) => c.name === name)?.value;
};

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(
    existsSync(builtBinary),
    `build the binary first: ${builtBinary}`
  ).toBe(true);
  mkdirSync(proofDir, { recursive: true });
  for (const file of readdirSync(proofDir)) {
    rmSync(join(proofDir, file), { recursive: true, force: true });
  }
  const root = inboxScratch("plannotator-inbox-sidebar-e2e-");
  const dataDir = join(root, "data");
  const home = join(root, "home");
  mkdirSync(home);
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: "none",
  };
  // The data dir this run hands the binary is its own temp folder, never the person's.
  expect(env.PLANNOTATOR_DATA_DIR.startsWith(root)).toBe(true);
  const started = spawnSync(builtBinary, ["inbox", "--background"], {
    env,
    encoding: "utf-8",
    timeout: 60_000,
  });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  const agent = await SimAgent.connect({
    binary: builtBinary,
    env,
    name: "Claude Code",
    host: "claude-code",
  });
  await agent.send({
    project_path: scratchProject(join(root, "src"), "billing-svc"),
    subject: "Stripe 409",
    body: DEMO_MESSAGES.stopped,
  });
  await agent.send({
    project_path: scratchProject(join(root, "src"), "docs-site"),
    subject: "Install page",
    body: DEMO_MESSAGES.holding,
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: "light",
    recordVideo: { dir: proofDir, size: { width: 1440, height: 900 } },
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(message.text());
    }
  });
  world = { root, dataDir, url, agent, context, page, errors };
});

test.afterAll(async () => {
  try {
    if (!builtWorld()) {
      return;
    }
    await world.agent.close().catch(() => {});
    const video = world.page.video();
    await world.context.close();
    if (video) {
      await video.saveAs(join(proofDir, "sidebar.webm")).catch(() => {});
    }
    if (video) {
      await video.delete().catch(() => {});
    }
    writeFileSync(
      join(proofDir, "curves.json"),
      JSON.stringify(curves, null, 1)
    );
  } finally {
    // Every Inbox this spec started, then its folders (inbox-scratch.ts).
    await removeInboxScratch();
  }
});

test("the toggle closes and opens the sidebar on the spring, and the list takes the width", async () => {
  const { page, url } = world;
  await page.goto(url);
  await expect(side(page)).toBeVisible();
  await expect(
    side(page).getByRole("button", { name: "billing-svc" })
  ).toBeVisible();
  const list = page.locator(".ib-listcol");
  await expect
    .poll(
      async () => await list.evaluate((el) => el.getBoundingClientRect().left)
    )
    .toBe(WIDTH);
  await shot("open");

  const trigger = page
    .locator(".ib-lhead")
    .getByRole("button", { name: "Toggle Sidebar" });
  const closing = await sampleWidth(page, async () => {
    await trigger.click();
  });
  curves.close = closing;
  expect(closing[0]?.[1]).toBe(WIDTH);
  expect(closing.at(-1)?.[1]).toBe(0);
  // A spring, not a jump: many frames between the ends, never growing on the way down.
  expect(travel(closing, WIDTH).length).toBeGreaterThanOrEqual(10);
  for (let i = 1; i < closing.length; i += 1) {
    const curr = closing[i];
    const prev = closing[i - 1];
    if (curr && prev) {
      expect(curr[1]).toBeLessThanOrEqual(prev[1]);
    }
  }
  await expect(side(page)).toBeHidden();
  await expect(page.locator(".ib-sb-panel")).toHaveAttribute("inert", "");
  expect(await list.evaluate((el) => el.getBoundingClientRect().left)).toBe(0);
  expect(await cookie(page, "plannotator-inbox-sidebar-open")).toBe("false");
  await shot("closed");

  const opening = await sampleWidth(page, async () => {
    await trigger.click();
  });
  curves.open = opening;
  expect(opening.at(-1)?.[1]).toBe(WIDTH);
  expect(travel(opening, WIDTH).length).toBeGreaterThanOrEqual(10);
  // The bounce never draws the sidebar wider than its width.
  expect(Math.max(...opening.map(([, w]) => w))).toBe(WIDTH);
  await expect(side(page)).toBeVisible();
  expect(await cookie(page, "plannotator-inbox-sidebar-open")).toBe("true");
});

test("Copy connect prompt copies the prompt naming this binary, says Copied, and keeps focus", async () => {
  const { page, context, url } = world;
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: new URL(url).origin,
  });
  const foot = side(page).locator(".ib-side-foot");
  // Just above Settings, an ordinary row of the same height.
  await expect(foot.locator(".ib-nav")).toHaveText([
    "Copy connect prompt",
    "Settings",
  ]);
  const row = foot.getByRole("button", { name: "Copy connect prompt" });
  const settings = foot.getByRole("button", { name: "Settings" });
  expect(required(await row.boundingBox()).height).toBe(
    required(await settings.boundingBox()).height
  );
  // The settings carry this run's absolute binary; the row copies it once they have loaded.
  await expect
    .poll(async () => {
      const answer = await bodyAs(
        isShape({ mcp_command: isListOf(isText) }),
        await page.request.get(new URL("/api/inbox/settings", world.url).href)
      );
      return answer.mcp_command[0];
    })
    .toBe(builtBinary);
  await row.click();
  await expect(foot.locator("button[data-connect-prompt]")).toHaveText(
    "Copied"
  );
  await expect(foot.locator("button[data-connect-prompt]")).toBeFocused();
  await expect(side(page).locator("[data-connect-prompt-live]")).toHaveText(
    "Connect prompt copied."
  );
  const copied = await page.evaluate(
    async () => await navigator.clipboard.readText()
  );
  expect(copied).toContain(`Run Plannotator as: ${builtBinary}`);
  expect(copied).toContain(`${builtBinary} inbox --help`);
  expect(copied).toContain("plannotator inbox --help");
  await shot("connect-prompt-copied");
  await expect(foot.locator("button[data-connect-prompt]")).toHaveText(
    "Copy connect prompt",
    { timeout: 4000 }
  );
});

test("⌘B and Ctrl+B toggle it, and the choice survives a reload", async () => {
  const { page } = world;
  const closing = await sampleWidth(page, async () => {
    await page.keyboard.press("Meta+b");
  });
  expect(closing.at(-1)?.[1]).toBe(0);
  await expect(side(page)).toBeHidden();
  await page.reload();
  await expect(page.locator(".ib-lhead h1")).toBeVisible();
  // Closed from the first frame: a reload restores, it does not animate.
  expect(
    await page
      .locator(".ib-sb-gap")
      .evaluate((el) => getComputedStyle(el).width)
  ).toBe("0px");
  await expect(side(page)).toBeHidden();
  const opening = await sampleWidth(page, async () => {
    await page.keyboard.press("Control+b");
  });
  expect(opening.at(-1)?.[1]).toBe(WIDTH);
  await expect(side(page)).toBeVisible();
  await page.reload();
  await expect(side(page)).toBeVisible();
});

test("⌘B in the reply box is typing: the sidebar stays", async () => {
  const { page, url } = world;
  await page.locator(".ib-lbody [data-thread-id]").first().click();
  await page
    .locator(".ib-pfoot")
    .getByRole("button", { name: "Reply", exact: true })
    .click();
  const reply = page.locator("textarea.ib-rtext");
  await reply.fill("Retry with the same key");
  await reply.focus();
  await page.keyboard.press("ControlOrMeta+b");
  await page.waitForTimeout(700);
  await expect(side(page)).toBeVisible();
  await expect(page.locator(".ib-sb")).toHaveAttribute(
    "data-state",
    "expanded"
  );
  await expect(reply).toBeFocused();
  await expect(reply).toHaveValue("Retry with the same key");
  expect(await cookie(page, "plannotator-inbox-sidebar-open")).toBe("true");
  await page.goto(url);
  await expect(side(page)).toBeVisible();
});

test("closed, the left edge peeks the navigation after a rest, and it works", async () => {
  const { page } = world;
  await page.keyboard.press("ControlOrMeta+b");
  await expect(side(page)).toBeHidden();
  await page.mouse.move(700, 450);
  await page.mouse.move(6, 450, { steps: 8 });
  // Hover intent: nothing in the first beat, the panel after 600 ms.
  await page.waitForTimeout(250);
  await expect(side(page)).toBeHidden();
  const peek = page.locator("[data-sidebar-peek]");
  await expect(peek).toHaveAttribute("data-visible", "");
  await expect(side(page)).toBeVisible();
  await page.mouse.move(120, 450, { steps: 4 });
  await page.waitForTimeout(350);
  await shot("peek");
  await side(page).getByRole("button", { name: "docs-site" }).click();
  await expect(page.locator(".ib-lhead h1")).toHaveText("docs-site");
  await page.mouse.move(900, 450, { steps: 6 });
  await expect(peek).not.toHaveAttribute("data-visible", "");
  await expect(side(page)).toBeHidden();
  // The real sidebar stayed closed: the peek is an overlay, not a toggle.
  expect(await cookie(page, "plannotator-inbox-sidebar-open")).toBe("false");
  await page.keyboard.press("ControlOrMeta+b");
  await expect(side(page)).toBeVisible();
  await expect(peek).toHaveCount(0);
});

test("the edge: a click collapses, a drag resizes, past half the minimum it closes and the held pointer reopens it", async () => {
  const { page } = world;
  const edge = page.getByRole("separator", { name: "Sidebar width" });
  await expect(edge).toHaveAttribute("aria-valuenow", String(WIDTH));
  await page.mouse.move(WIDTH, 500);
  await page.mouse.down();
  await page.mouse.move(WIDTH + 68, 500, { steps: 6 });
  await page.mouse.up();
  await expect(edge).toHaveAttribute("aria-valuenow", "300");
  await expect
    .poll(
      async () =>
        await page
          .locator(".ib-listcol")
          .evaluate((el) => el.getBoundingClientRect().left)
    )
    .toBe(300);
  expect(await cookie(page, "plannotator-inbox-sidebar-width")).toBe("300");

  // Below 100 px (half the 200 minimum) it closes mid-drag; back above, it reopens.
  await page.mouse.move(300, 500);
  await page.mouse.down();
  await page.mouse.move(60, 500, { steps: 8 });
  await expect(page.locator(".ib-sb")).toHaveAttribute(
    "data-state",
    "collapsed"
  );
  await page.mouse.move(260, 500, { steps: 8 });
  await expect(page.locator(".ib-sb")).toHaveAttribute(
    "data-state",
    "expanded"
  );
  await page.mouse.up();
  await expect(edge).toHaveAttribute("aria-valuenow", "260");

  // The keyboard: arrows in 10 px steps, Home to the minimum.
  await edge.focus();
  await page.keyboard.press("ArrowRight");
  await expect(edge).toHaveAttribute("aria-valuenow", "270");
  await page.keyboard.press("Home");
  await expect(edge).toHaveAttribute("aria-valuenow", "200");
  await edge.evaluate((el: HTMLElement) => {
    el.blur();
  });

  // A click on the edge collapses.
  await page.mouse.click(200, 500);
  await expect(page.locator(".ib-sb")).toHaveAttribute(
    "data-state",
    "collapsed"
  );
  await expect(side(page)).toBeHidden();
  await page.keyboard.press("ControlOrMeta+b");
  await expect(side(page)).toBeVisible();
  // Back to the record's width for the frames that follow.
  await page.mouse.move(200, 500);
  await page.mouse.down();
  await page.mouse.move(WIDTH, 500, { steps: 4 });
  await page.mouse.up();
  await expect(edge).toHaveAttribute("aria-valuenow", String(WIDTH));
});

test("reduced motion: the toggle lands without travel", async () => {
  const { page } = world;
  const trigger = page
    .locator(".ib-lhead")
    .getByRole("button", { name: "Toggle Sidebar" });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const closing = await sampleWidth(
    page,
    async () => {
      await trigger.click();
    },
    400
  );
  expect(closing.at(-1)?.[1]).toBe(0);
  expect(travel(closing, WIDTH)).toEqual([]);
  const opening = await sampleWidth(
    page,
    async () => {
      await trigger.click();
    },
    400
  );
  expect(opening.at(-1)?.[1]).toBe(WIDTH);
  expect(travel(opening, WIDTH)).toEqual([]);
  await page.emulateMedia({ reducedMotion: "no-preference" });
});

test("a phone width: the sidebar is a sheet the toggle opens, a pick and Escape close it", async () => {
  const { page } = world;
  await page.setViewportSize({ width: 600, height: 900 });
  await expect(page.locator(".ib-sb")).toHaveCount(0);
  await expect(side(page)).toHaveCount(0);
  expect(
    await page
      .locator(".ib-listcol")
      .evaluate((el) => el.getBoundingClientRect().left)
  ).toBe(0);
  await page
    .locator(".ib-lhead")
    .getByRole("button", { name: "Toggle Sidebar" })
    .click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  await expect(
    sheet.getByRole("complementary", { name: "Inbox navigation" })
  ).toBeVisible();
  await page.waitForTimeout(700);
  await shot("narrow-sheet");
  await sheet.getByRole("button", { name: "Settings" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator(".ib-spage h1")).toHaveText("Settings");
  await page.keyboard.press("ControlOrMeta+b");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  // Settings is a focused page on a desktop: the sidebar stays away until the person leaves it.
  await expect(side(page)).toHaveCount(0);
  await page.locator("[data-settings-back]").click();
  await expect(side(page)).toBeVisible();
  expect(world.errors).toEqual([]);
});
