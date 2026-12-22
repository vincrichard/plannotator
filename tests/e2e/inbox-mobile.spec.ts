/**
 * The Inbox window on a phone (reached over the tailnet with `plannotator
 * inbox --tailscale`), proved in WebKit with the iPhone 15's descriptor and
 * in Chromium with the Pixel 7's, against the compiled binary under a temp
 * PLANNOTATOR_DATA_DIR. One screen at a time, like a mail app:
 *
 * - no screen scrolls sideways or draws past the window (the list, the
 *   project's list, a thread, an open file, the sheet, Decisions, Settings);
 * - the list's rows and the thread's headers hold their parts without one
 *   box over another (the report: the time and the agent's mark overlapped);
 * - the primary actions are at least 44 px and the reply box is 16 px text,
 *   so iOS never zooms the page when it takes focus;
 * - a row opens the thread over the whole window, Back (or the browser's
 *   own back, the iOS swipe) returns to the list where it was scrolled, and
 *   a file opens over the thread with Back to it.
 *
 * And a desktop window keeps its two panes. Build the binary first (see
 * inbox.spec.ts), then `bun run test:e2e:inbox`. PNGs land in
 * .local/proof/mobile/.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import nodePath from "node:path";

import { chromium, devices, expect, test, webkit } from "@playwright/test";
import type {
  Browser,
  BrowserContext,
  BrowserContextOptions,
  Page,
} from "@playwright/test";

import {
  DEMO_MESSAGES,
  SimAgent,
  scratchProject,
} from "../../scripts/inbox-sim";
import { inOrder, stepsWhile } from "../helpers/in-order";
import { repoRoot } from "../helpers/repo-root";
import {
  fetchAs,
  isListOf,
  isNumber,
  isShape,
  isText,
  readJsonFile,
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
  "mobile"
);

declare global {
  interface Window {
    /** Whether the list was on screen, frame by frame. */
    __listFrames: boolean[];
  }
}

interface World {
  root: string;
  dataDir: string;
  url: string;
  billing: string;
  threads: {
    stopped: string;
    long: string;
    attach: string;
    holding: string;
    tokens: string;
  };
  agents: SimAgent[];
}

let world: World;
/** The world, or nothing when `beforeAll` failed before it was assembled. */
const builtWorld = (): World | undefined => world;

const LONG_URL =
  "https://hooks.example.com/stripe/v1/refunds/reconcile/billing-svc/production/us-east-1/account-0001-placeholder-0002-placeholder-0003?sig=9f8e7d6c5b4a3928170615243342516071829304a5b6c7d8e9f0&replay=true";
// (Made-up strings, nothing like a real key: a secret scanner must never mistake them for one.)
const LONG_KEY = `example_key_${"a1B2c3D4e5F6g7H8".repeat(5)}`;
const LONG_TOKEN = `example_token_${"0123456789abcdef".repeat(6)}`;
const LONG_ID = `idem_01HZX9QW3E5R7T9Y1U3I5O7P9A1S3D5F7G9H1J3K5L7Z9X1C3V5B7N9M1Q3W5E7R9T1Y3U5I7O9P1A3S5D7F9G1H3J5K7L9`;

/** The question card and its eyebrow's tags stay inside the thread's column. */
const cardFits = async (page: Page): Promise<string[]> =>
  await page.evaluate(() => {
    const out: string[] = [];
    const pbody = document.querySelector("section.ib-pane .ib-pbody");
    if (!pbody) {
      throw new Error("Missing section.ib-pane .ib-pbody");
    }
    const body = pbody.getBoundingClientRect();
    for (const card of document.querySelectorAll(
      "section.ib-pane [data-question-key]"
    )) {
      const box = card.getBoundingClientRect();
      if (box.right > body.right + 1) {
        out.push(
          `the card ends at ${Math.round(box.right)}, past the column at ${Math.round(body.right)}`
        );
      }
      for (const part of card.querySelectorAll("*")) {
        const r = part.getBoundingClientRect();
        if (r.width === 0) {
          continue;
        }
        if (r.right > box.right + 1) {
          out.push(
            `${part.tagName.toLowerCase()} "${(part.textContent ?? "").trim().slice(0, 30)}" leaves the card (${Math.round(r.right)} > ${Math.round(box.right)})`
          );
        }
      }
    }
    return out;
  });

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch("plannotator-inbox-mobile-e2e-");
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const trap = join(root, "trap");
  mkdirSync(home);
  mkdirSync(trap);
  // Nothing here may reach the real tailscale CLI.
  writeFileSync(
    join(trap, "tailscale"),
    '#!/bin/sh\necho "inbox-mobile: tailscale must not run" >&2\nexit 97\n'
  );
  chmodSync(join(trap, "tailscale"), 0o755);
  const env = {
    PATH: `${trap}:${process.env.PATH ?? ""}`,
    HOME: home,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: "none",
    PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9",
  };
  expect(env.PLANNOTATOR_DATA_DIR.startsWith(root)).toBe(true);
  const started = spawnSync(binary, ["inbox", "--background"], {
    env,
    encoding: "utf-8",
    timeout: 60_000,
  });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  const port = () =>
    readJsonFile(
      isShape({ port: isNumber }),
      join(dataDir, "inbox", "inbox.json")
    ).port;

  const billing = scratchProject(join(root, "src"), "billing-svc");
  const docs = scratchProject(
    join(root, "src"),
    "payments-reconciliation-service-v2"
  );
  mkdirSync(join(billing, "docs"));
  writeFileSync(
    join(billing, "docs", "retry-policy.md"),
    "# Retry policy\n\nFailed refunds are retried with exponential backoff, five times at most.\n"
  );
  writeFileSync(
    join(billing, "docs", "on-call.md"),
    "# On-call\n\nThe on-call is paged once per refund, not once per attempt.\n"
  );
  // One agent session per thread: a session's unnamed messages join its own thread.
  const agents: SimAgent[] = [];
  const agent = async (name: string, host: string) => {
    const made = await SimAgent.connect({ binary, env, name, host });
    agents.push(made);
    return made;
  };
  const pi = await agent("Pi", "pi");
  // A settled decision, for the Decisions page with one open.
  await pi.recordDecision({
    project_path: billing,
    text: "Retry a Stripe 409 with the same idempotency key",
    reason:
      "Stripe deduplicates on the key, so a retry can never charge twice.",
    idempotency_key: "mobile-decision",
  });
  const long = await pi.send({
    project_path: docs,
    thread: "nightly-reconciliation-of-stripe-payouts-against-the-ledger",
    subject:
      "Nightly reconciliation: payouts that do not match the ledger and what to do with them",
    body: "Starting the nightly reconciliation work. I will post progress here.",
  });
  let last = long.message_id;
  for await (const i of inOrder([1, 2, 3])) {
    const reply = await fetch(
      `http://127.0.0.1:${port()}/api/inbox/messages/${last}/reply`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotency_key: `mobile-${i}`,
          words: `Keep going, and tell me when batch ${i} matches.`,
          questions: [],
        }),
      }
    );
    expect(reply.status).toBe(200);
    const sent = await pi.send({
      project_path: docs,
      reply_to: last,
      body: `Batch ${i} done: ${120 * i} payouts checked, ${i} mismatches, all timing.`,
    });
    last = sent.message_id;
  }
  const attachAgent = await agent("Claude Code", "claude-code");
  const attach = await attachAgent.send({
    project_path: billing,
    subject: "The retry policy, written down",
    body: "The policy is attached.",
    attachments: ["docs/retry-policy.md", "docs/on-call.md"],
  });
  const holdingAgent = await agent("OpenCode", "opencode");
  const holding = await holdingAgent.send({
    project_path: docs,
    subject:
      "Install page: detect the installed agents or ask the reader which one they use",
    body: DEMO_MESSAGES.holding,
  });
  // What an agent pastes: a long URL, a key in inline code, a bare token, and a choice that is one long ID.
  const tokensAgent = await agent("Claude Code", "claude-code");
  const tokens = await tokensAgent.send({
    project_path: billing,
    subject: "Webhook URL and key rotation",
    body: [
      `The webhook endpoint is ${LONG_URL}`,
      "",
      `Rotate the key \`${LONG_KEY}\` before Friday.`,
      "",
      `Raw token: ${LONG_TOKEN}`,
      "",
      ":::question",
      "Which idempotency key format should the retry worker use?",
      "Stopped: the retry worker cannot ship without this.",
      "Holds up: the retry worker; the admin retry view; the nightly export.",
      "",
      `- [ ] ${LONG_ID}`,
      "- [ ] A random UUID per attempt",
      ":::",
    ].join("\n"),
  });
  const stoppedAgent = await agent("Claude Code", "claude-code");
  const stopped = await stoppedAgent.send({
    project_path: billing,
    subject:
      "Stripe 409 on the retry worker: which way should it go before I ship it",
    body: DEMO_MESSAGES.stopped,
  });
  // Enough rows that the list scrolls on a phone.
  for await (const i of inOrder([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])) {
    const newsAgent = await agent("OpenCode", "opencode");
    await newsAgent.send({
      project_path: docs,
      subject: `Docs build ${i} finished`,
      body: DEMO_MESSAGES.news,
    });
  }
  world = {
    root,
    dataDir,
    url,
    billing,
    threads: {
      stopped: stopped.thread_id,
      long: long.thread_id,
      attach: attach.thread_id,
      holding: holding.thread_id,
      tokens: tokens.thread_id,
    },
    agents,
  };
});

test.afterAll(async () => {
  try {
    if (builtWorld()) {
      await Promise.all(
        world.agents.map(async (a) => {
          await a.close().catch(() => {});
        })
      );
    }
  } finally {
    // Stops only the Inbox this spec provably started, even when beforeAll failed half way (inbox-scratch.ts).
    await removeInboxScratch();
  }
});

/** The projects the running Inbox holds. */
const listProjects = async () =>
  await fetchAs(
    isShape({ projects: isListOf(isShape({ id: isText, name: isText })) }),
    new URL("/api/inbox/projects", world.url)
  );

/** How many of the page's own slide-in animations run on an element (called in the page). */
const slides = (el: Element) =>
  el
    .getAnimations()
    .filter((a) => a instanceof CSSAnimation && a.animationName === "ib-push")
    .length;

/** What sticks out sideways: the page itself, any box past the window, any container that scrolls sideways. */
const sideways = async (page: Page): Promise<string[]> =>
  await page.evaluate(() => {
    const W = window.innerWidth;
    const out: string[] = [];
    const scroller = document.scrollingElement;
    if (!scroller) {
      throw new Error("Missing scrollingElement");
    }
    if (scroller.scrollWidth > W + 1) {
      out.push(`the page is ${scroller.scrollWidth}px wide in a ${W}px window`);
    }
    const note = (el: Element, what: string) =>
      out.push(
        `${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 2).join(".")} ${what}`
      );
    for (const el of document.querySelectorAll(".pn-inbox *")) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") {
        continue;
      }
      // A code block may scroll its own long lines; nothing else scrolls sideways.
      if (el.closest("pre, code, table, [data-code-view], .ib-cmd")) {
        continue;
      }
      if (
        (style.overflowX === "auto" || style.overflowX === "scroll") &&
        el.scrollWidth > el.clientWidth + 1 &&
        el.clientWidth > 0
      ) {
        note(el, `scrolls sideways (${el.scrollWidth} in ${el.clientWidth})`);
      }
    }
    for (const el of document.querySelectorAll(
      ".ib-listcol, section.ib-pane, .ib-view, .ib-dpage, .ib-spage, .ib-phead, .ib-lhead, .ib-pfoot, .ib-vhead"
    )) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") {
        continue;
      }
      const r = el.getBoundingClientRect();
      if (r.width === 0) {
        continue;
      }
      if (r.left < -1 || r.right > W + 1) {
        note(
          el,
          `spans ${Math.round(r.left)} to ${Math.round(r.right)} in a ${W}px window`
        );
      }
    }
    return out;
  });

/** Pairs of parts drawn over each other inside each row or header matched by `selector`, and parts cut off by it. */
const overlaps = async (
  page: Page,
  selector: string,
  parts: string
): Promise<string[]> =>
  await page.evaluate(
    (find) => {
      const out: string[] = [];
      const labels = new Map<Element, string>();
      const label = (el: Element) => labels.get(el) ?? "";
      for (const row of document.querySelectorAll(find.selector)) {
        const style = getComputedStyle(row);
        if (style.display === "none" || style.visibility === "hidden") {
          continue;
        }
        const box = row.getBoundingClientRect();
        if (box.width === 0) {
          continue;
        }
        const items = [...row.querySelectorAll(find.parts)].filter((el) => {
          const r = el.getBoundingClientRect();
          return (
            r.width > 0 &&
            r.height > 0 &&
            getComputedStyle(el).visibility !== "hidden"
          );
        });
        for (const el of items) {
          labels.set(
            el,
            `${[...el.classList].join(".") || el.tagName.toLowerCase()} "${(el.textContent ?? "").trim().slice(0, 24)}"`
          );
          const r = el.getBoundingClientRect();
          if (r.left < box.left - 1 || r.right > box.right + 1) {
            out.push(`${label(el)} leaves its row`);
          }
        }
        for (let i = 0; i < items.length; i += 1) {
          const a = items[i];
          if (!a) {
            continue;
          }
          for (let j = i + 1; j < items.length; j += 1) {
            const b = items[j];
            if (!b || a.contains(b) || b.contains(a)) {
              continue;
            }
            const ra = a.getBoundingClientRect();
            const rb = b.getBoundingClientRect();
            const x = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
            const y = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
            if (x > 1 && y > 1) {
              out.push(`${label(a)} over ${label(b)}`);
            }
          }
        }
      }
      return out;
    },
    { selector, parts }
  );

/** The primary actions on screen smaller than a thumb (44 by 44). */
const smallTargets = async (page: Page, selector: string): Promise<string[]> =>
  await page.locator(selector).evaluateAll((els) =>
    els
      .filter(
        (el) =>
          getComputedStyle(el).display !== "none" &&
          getComputedStyle(el).visibility !== "hidden"
      )
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && (r.width < 44 || r.height < 44))
      .map(
        ({ el, r }) =>
          `${el.getAttribute("aria-label") ?? (el.textContent ?? "").trim().slice(0, 24)} is ${Math.round(r.width)}x${Math.round(r.height)}`
      )
  );

/**
 * Controls whose hit area is shorter than a thumb (44 px): a tap 21 px above
 * or below the middle must still land on the control (or inside it). The
 * look may stay small; only where a tap lands is measured. Returns how many
 * were measured, so a test can tell "all fine" from "none found".
 */
const shortHitAreas = async (
  page: Page,
  selector: string
): Promise<{ measured: number; short: string[] }> =>
  await page.locator(selector).evaluateAll((els) => {
    const short: string[] = [];
    let measured = 0;
    for (const el of els) {
      if (
        el.getBoundingClientRect().width === 0 ||
        getComputedStyle(el).visibility === "hidden"
      ) {
        continue;
      }
      el.scrollIntoView({ block: "center", inline: "nearest" });
      const r = el.getBoundingClientRect();
      measured += 1;
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      for (const dy of [-21, 21]) {
        const hit = document.elementFromPoint(x, y + dy);
        if (!hit || !(hit === el || el.contains(hit))) {
          short.push(
            `${el.getAttribute("aria-label") ?? (el.textContent ?? "").trim().slice(0, 24)} (${Math.round(r.width)}x${Math.round(r.height)}): a tap ${dy} px from its middle lands on ${hit ? `${hit.tagName.toLowerCase()}.${[...hit.classList].slice(0, 2).join(".")}` : "nothing"}`
          );
        }
      }
    }
    return { measured, short };
  });

const ROW_PARTS =
  ".ib-mk, .ib-p, .ib-t, .ib-m2, .ib-badge, .ib-key, .ib-c, .ib-att";

const PHONES = [
  {
    name: "iPhone 15 (WebKit)",
    device: devices["iPhone 15"],
    browserName: "webkit" as const,
  },
  {
    name: "Pixel 7 (Chromium)",
    device: devices["Pixel 7"],
    browserName: "chromium" as const,
  },
];

const onAPhone = (phone: (typeof PHONES)[number]) => () => {
  // The descriptor's context options (viewport, scale, touch, mobile, user agent); its browser is launched below.
  const { defaultBrowserType: _browser, ...device } = phone.device;
  let browser: Browser | null = null;
  let contexts: BrowserContext[] = [];
  // A describe group cannot pick a browser through test.use (it forces a new worker), so it launches its own.
  test.beforeAll(async () => {
    // The config's launch options are Chromium flags (--use-mock-keychain, --password-store=basic), and the
    // runner applies them to every launch. WebKit on Linux exits on flags it does not know, so it launches with none.
    browser =
      phone.browserName === "webkit"
        ? await webkit.launch({ args: [] })
        : await chromium.launch();
  });
  test.afterEach(async () => {
    await Promise.all(
      contexts.map(async (c) => {
        await c.close();
      })
    );
    contexts = [];
  });
  test.afterAll(async () => {
    await browser?.close();
  });
  const open = async (): Promise<Page> => {
    const context = await required(browser).newContext(device);
    contexts.push(context);
    return await context.newPage();
  };
  const tag = phone.browserName;

  const shot = async (page: Page, name: string): Promise<void> => {
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(proofDir, `${tag}-${name}.png`) });
  };

  test("the list: mail rows, nothing sideways, nothing over anything, a thumb-sized trigger", async () => {
    const page = await open();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(world.url);
    await expect(page.locator(".ib-mrow").first()).toBeVisible();
    await shot(page, "1-list");
    expect(await sideways(page)).toEqual([]);
    expect(await overlaps(page, ".ib-mrow", ROW_PARTS)).toEqual([]);
    // Each row: who and when on the first line, the subject under it, the time at the right edge.
    const row = page.locator(
      `.ib-mrow[data-thread-id="${world.threads.stopped}"]`
    );
    await expect(row.locator(".ib-m2")).toHaveText(
      "Stripe 409 on the retry worker: which way should it go before I ship it"
    );
    const [rowBox, timeBox, subjectBox] = await Promise.all([
      row.boundingBox(),
      row.locator(".ib-t").boundingBox(),
      row.locator(".ib-m2").boundingBox(),
    ]);
    expect(required(timeBox).x + required(timeBox).width).toBeGreaterThan(
      required(rowBox).x + required(rowBox).width - 24
    );
    expect(required(subjectBox).y).toBeGreaterThan(required(timeBox).y);
    expect(
      await smallTargets(page, ".ib-mrow, .ib-lhead .ib-sb-trigger")
    ).toEqual([]);

    // One project's list: the same rows (the wide row's columns once left the subject no room).
    const { projects } = await listProjects();
    await page.goto(
      `${world.url}#project=${required(projects.find((p) => p.name === "billing-svc")).id}`
    );
    await expect(page.locator(".ib-lhead h1")).toHaveText("billing-svc");
    await expect(page.locator(".ib-mrow").first()).toBeVisible();
    await expect(page.locator(".ib-row")).toHaveCount(0);
    await shot(page, "2-project");
    expect(await sideways(page)).toEqual([]);
    expect(
      await overlaps(
        page,
        ".ib-mrow, .ib-lhead",
        `${ROW_PARTS}, h1, .ib-sb-trigger`
      )
    ).toEqual([]);

    // The navigation is a sheet.
    await page.locator(".ib-lhead .ib-sb-trigger").click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await shot(page, "3-sheet");
    expect(
      await smallTargets(
        page,
        '[role="dialog"] .ib-nav, [role="dialog"] .ib-proj'
      )
    ).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("a thread takes the window, Back and the browser back return to the list where it was", async () => {
    const page = await open();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(world.url);
    const list = page.locator(".ib-lbody");
    await expect(page.locator(".ib-mrow").first()).toBeVisible();
    for await (const id of inOrder([
      world.threads.stopped,
      world.threads.tokens,
      world.threads.holding,
    ])) {
      await expect(
        page.locator(`.ib-mrow[data-thread-id="${id}"]`)
      ).toBeVisible();
    }
    const pane = page.locator("section.ib-pane");
    // Scrolled down to a row whose section opening it does not change, it opens its thread; Back returns to the list scrolled where it was.
    const holdingRow = page.locator(
      `.ib-mrow[data-thread-id="${world.threads.holding}"]`
    );
    await holdingRow.evaluate((row) => {
      const el = row.closest(".ib-lbody");
      if (!el) {
        throw new Error("Missing .ib-lbody");
      }
      el.scrollTop +=
        row.getBoundingClientRect().top - el.getBoundingClientRect().top - 48;
    });
    const scrolled = await list.evaluate((el) => el.scrollTop);
    expect(scrolled).toBeGreaterThan(0);
    await holdingRow.click();
    await expect(pane).toBeVisible();
    await expect(page.locator(".ib-listcol")).toBeHidden();
    await page.locator("[data-phone-back]").click();
    await expect(page.locator(".ib-listcol")).toBeVisible();
    expect(await list.evaluate((el) => el.scrollTop)).toBe(scrolled);
    expect(await page.evaluate(() => window.location.hash)).toBe("");

    await list.evaluate((el) => {
      el.scrollTo({ top: 0 });
    });
    await page
      .locator(`.ib-mrow[data-thread-id="${world.threads.stopped}"]`)
      .click();
    await expect(
      pane.getByRole("heading", { name: /Stripe 409/u })
    ).toBeVisible();
    // One screen: the thread spans the window and the list is gone from view.
    const viewport = required(page.viewportSize());
    const paneBox = required(await pane.boundingBox());
    expect(paneBox.x).toBeLessThan(1);
    expect(paneBox.width).toBeGreaterThan(viewport.width - 2);
    await expect(page.locator(".ib-listcol")).toBeHidden();
    await shot(page, "4-thread");
    expect(await sideways(page)).toEqual([]);
    expect(
      await overlaps(
        page,
        ".ib-phead",
        ".ib-pback, .ib-phsubj[data-on], .ib-iconbtn, .ib-ptool"
      )
    ).toEqual([]);
    expect(
      await overlaps(page, ".ib-sender", ".ib-mk, .ib-whobox, .ib-tm")
    ).toEqual([]);
    const back = pane.getByRole("button", { name: "Back to Inbox" });
    await expect(back).toBeVisible();
    await expect(back).toHaveText("Inbox");
    expect(
      await smallTargets(
        page,
        "[data-phone-back], .ib-phead .ib-iconbtn, .ib-pfoot .ib-btn"
      )
    ).toEqual([]);

    // A pick, then the reply box: 16 px text, above the foot's 44 px actions.
    await pane.getByText("Retry with the same idempotency key").click();
    await pane
      .locator(".ib-pfoot")
      .getByRole("button", { name: "Edit the reply" })
      .click();
    const box = pane.getByRole("textbox", { name: "Reply to Claude Code" });
    await expect(box).toBeVisible();
    expect(
      await box.evaluate((el) =>
        Number(getComputedStyle(el).fontSize.replace(/px$/u, ""))
      )
    ).toBeGreaterThanOrEqual(16);
    await shot(page, "5-reply");
    expect(await sideways(page)).toEqual([]);
    expect(await smallTargets(page, ".ib-pfoot .ib-btn")).toEqual([]);
    await pane
      .locator(".ib-pfoot")
      .getByRole("button", { name: "Cancel" })
      .click();

    // Back: the list, and the address of the list (the history is the stack it looks like).
    await back.click();
    await expect(page.locator(".ib-listcol")).toBeVisible();
    await expect(pane).toHaveCount(0);
    expect(await page.evaluate(() => window.location.hash)).toBe("");

    // The browser's own back (the iOS swipe, Android's back) does the same.
    // (A thread with an open question: the ones read without one are folded under Quiet by now.)
    await page
      .locator(`.ib-mrow[data-thread-id="${world.threads.holding}"]`)
      .click();
    await expect(page.locator("section.ib-pane")).toBeVisible();
    await page.goBack();
    await expect(page.locator(".ib-listcol")).toBeVisible();
    await expect(page.locator("section.ib-pane")).toHaveCount(0);
  });

  test("a long thread folds on a phone without a line running past the window", async () => {
    const page = await open();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${world.url}#thread=${world.threads.long}`);
    const pane = page.locator("section.ib-pane");
    await expect(pane.locator(".ib-fline").first()).toBeVisible();
    await shot(page, "6-long");
    expect(await sideways(page)).toEqual([]);
    expect(
      await overlaps(
        page,
        ".ib-fline",
        ".ib-mk, .ib-fl-nm, .ib-fl-sn, .ib-fl-tm, .ib-fl-chip"
      )
    ).toEqual([]);
    await pane.locator("[data-expand-all]").click();
    await expect(pane.locator(".ib-fline")).toHaveCount(0);
    expect(await sideways(page)).toEqual([]);
    expect(
      await overlaps(page, ".ib-sender", ".ib-mk, .ib-whobox, .ib-tm")
    ).toEqual([]);
  });

  test("a file opens over the thread, its comments are a sheet, and Back returns to the thread", async () => {
    const page = await open();
    // Motion on: the thread slides in when it opens over the list, and not again when the file over it closes.
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(world.url);
    await expect(page.locator(".ib-mrow").first()).toBeVisible();
    await page.evaluate(
      (id) => (window.location.hash = `#thread=${id}`),
      world.threads.attach
    );
    const pane = page.locator("section.ib-pane");
    await expect(
      pane.getByRole("heading", { name: "The retry policy, written down" })
    ).toBeVisible();
    expect(await pane.evaluate(slides)).toBe(1);
    await page.waitForTimeout(400);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await pane.locator(".ib-att-t", { hasText: "retry-policy.md" }).click();
    const view = page.locator("section.ib-view");
    await expect(
      view.getByText("Failed refunds are retried with exponential backoff")
    ).toBeVisible();
    const viewport = required(page.viewportSize());
    const viewBox = required(await view.boundingBox());
    expect(viewBox.x).toBeLessThan(1);
    expect(viewBox.width).toBeGreaterThan(viewport.width - 2);
    await expect(pane).toBeHidden();
    // The desktop's Full screen and close give way to Back; the annotations panel waits behind Comments.
    await expect(view.getByRole("button", { name: "Full screen" })).toHaveCount(
      0
    );
    await expect(view.locator(".ib-apanel")).toBeHidden();
    await shot(page, "7-file");
    expect(await sideways(page)).toEqual([]);
    expect(
      await overlaps(page, ".ib-vhead", ".ib-pback, .ib-fn, .ib-btn")
    ).toEqual([]);
    expect(
      await smallTargets(
        page,
        ".ib-vhead [data-phone-back], .ib-vhead .ib-btn, .ib-vfoot .ib-btn"
      )
    ).toEqual([]);
    await view.locator("[data-annotations-sheet]").click();
    const sheet = view.getByRole("region", { name: "Comments" });
    await expect(sheet).toBeVisible();
    // A sheet up from the bar under the file, over the file, under the header.
    const sheetBox = required(await sheet.boundingBox());
    const fileBox = required(await view.locator(".ib-vbody").boundingBox());
    expect(
      Math.abs(sheetBox.y + sheetBox.height - (fileBox.y + fileBox.height))
    ).toBeLessThan(2);
    expect(sheetBox.y).toBeGreaterThan(
      required(await view.locator(".ib-vhead").boundingBox()).height
    );
    await shot(page, "8-file-comments");
    expect(await sideways(page)).toEqual([]);
    await sheet.getByRole("button", { name: "Close the comments" }).click();
    await expect(sheet).toBeHidden();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await view.getByRole("button", { name: "Back to the thread" }).click();
    await expect(page.locator("section.ib-view")).toHaveCount(0);
    await expect(pane).toBeVisible();
    expect(await pane.evaluate(slides)).toBe(0);
    expect(await page.evaluate(() => window.location.hash)).toBe(
      `#thread=${world.threads.attach}`
    );
  });

  test("stepping to the next file keeps Back one press to the thread, then one to the list", async () => {
    const page = await open();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(world.url);
    await expect(page.locator(".ib-mrow").first()).toBeVisible();
    // Opened from the list (a push), then a file (a push), then the next file (a replace).
    await page.evaluate(
      (id) => (window.location.hash = `#thread=${id}`),
      world.threads.attach
    );
    const pane = page.locator("section.ib-pane");
    await expect(
      pane.getByRole("heading", { name: "The retry policy, written down" })
    ).toBeVisible();
    await pane.locator(".ib-att-t", { hasText: "retry-policy.md" }).click();
    const view = page.locator("section.ib-view");
    await expect(
      view.getByText("Failed refunds are retried with exponential backoff")
    ).toBeVisible();
    await view.getByRole("button", { name: /^Next attachment/u }).click();
    await expect(
      view.getByText("The on-call is paged once per refund")
    ).toBeVisible();
    expect(
      await page.evaluate(() => {
        const state: unknown = window.history.state;
        return typeof state === "object" && state !== null && "ibFrom" in state
          ? state.ibFrom
          : undefined;
      })
    ).toBe(`#thread=${world.threads.attach}`);
    await view.getByRole("button", { name: "Back to the thread" }).click();
    await expect(page.locator("section.ib-view")).toHaveCount(0);
    await expect(pane).toBeVisible();
    expect(await page.evaluate(() => window.location.hash)).toBe(
      `#thread=${world.threads.attach}`
    );
    await pane.getByRole("button", { name: "Back to Inbox" }).click();
    await expect(page.locator(".ib-listcol")).toBeVisible();
    expect(await page.evaluate(() => window.location.hash)).toBe("");
  });

  test("a long URL, a key, a bare token and an option that is one long ID wrap: nothing scrolls sideways, the card and its tags fit, down to an iPhone SE", async () => {
    const page = await open();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${world.url}#thread=${world.threads.tokens}`);
    const pane = page.locator("section.ib-pane");
    await expect(
      pane.getByRole("heading", { name: "Webhook URL and key rotation" })
    ).toBeVisible();
    await expect(pane.getByText(LONG_ID)).toBeVisible();
    await shot(page, "11-long-tokens");
    expect(await sideways(page)).toEqual([]);
    expect(await cardFits(page)).toEqual([]);
    // The iPhone SE's 320 px.
    await page.setViewportSize({ width: 320, height: 568 });
    await page.waitForTimeout(200);
    await shot(page, "12-long-tokens-se");
    expect(await sideways(page)).toEqual([]);
    expect(await cardFits(page)).toEqual([]);
  });

  test("a double tap on Back, or two Escapes, go back once and stay in the Inbox", async () => {
    const page = await open();
    await page.goto(world.url);
    const pane = page.locator("section.ib-pane");
    const inbox = new URL(world.url).origin;
    for await (const leave of inOrder(["double tap", "two escapes"] as const)) {
      await page
        .locator(`.ib-mrow[data-thread-id="${world.threads.holding}"]`)
        .click();
      await expect(pane).toBeVisible();
      if (leave === "double tap") {
        await page.locator("[data-phone-back]").dblclick();
      } else {
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
      }
      await page.waitForTimeout(600);
      // Still the Inbox (one Back, not two out of it), on its list.
      expect(new URL(page.url()).origin, leave).toBe(inbox);
      await expect(page.locator(".ib-listcol")).toBeVisible();
      await expect(pane).toHaveCount(0);
      // A second tap that lands after the list is back hits the list's menu button, which opens the navigation: close it.
      if (await page.getByRole("dialog").isVisible()) {
        await page.keyboard.press("Escape");
      }
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }
  });

  test("a pinch-zoom to 2x is the person reading closer, not a keyboard: the window keeps its height", async () => {
    test.skip(
      phone.browserName !== "chromium",
      "page scale is set through Chromium's DevTools protocol"
    );
    const page = await open();
    await page.goto(`${world.url}#thread=${world.threads.stopped}`);
    await expect(page.locator("section.ib-pane")).toBeVisible();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
    await page.waitForTimeout(400);
    const state = await page.evaluate(() => {
      const visual = window.visualViewport;
      if (!visual) {
        throw new Error("Missing visualViewport");
      }
      const viewport = window.visualViewport;
      if (!viewport) {
        throw new Error("Missing visualViewport");
      }
      const root = document.querySelector(".pn-inbox");
      if (!root) {
        throw new Error("Missing .pn-inbox");
      }
      return {
        scale: visual.scale,
        covered: window.innerHeight - viewport.height,
        vvh: document.documentElement.style.getPropertyValue("--ib-vvh"),
        height: root.getBoundingClientRect().height,
        innerHeight: window.innerHeight,
      };
    });
    expect(state.scale).toBeCloseTo(2);
    // Half the window is out of the zoomed view, which the keyboard rule once took for a keyboard.
    expect(state.covered).toBeGreaterThan(80);
    expect(state.vvh).toBe("");
    expect(state.height).toBe(state.innerHeight);
  });

  test("small controls keep their look and take a thumb: Keep open, Records a decision, the file's toolstrip, Global comment and Copy file", async () => {
    const page = await open();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${world.url}#thread=${world.threads.stopped}`);
    const pane = page.locator("section.ib-pane");
    await expect(
      pane.getByRole("heading", { name: /Stripe 409/u })
    ).toBeVisible();
    // The question card's "Records a decision" (ui's QuestionBlock): its look is ui's, its hit area 44 px tall.
    const decision = await shortHitAreas(
      page,
      ".ib-body [data-question-decision-toggle], .ib-body [data-question-decision-open]"
    );
    expect(decision.measured).toBeGreaterThan(0);
    expect(decision.short).toEqual([]);
    // One of the two questions picked: the reply box's chip offers Keep open for the other.
    await pane.getByText("Retry with the same idempotency key").click();
    await pane
      .locator(".ib-pfoot")
      .getByRole("button", { name: "Edit the reply" })
      .click();
    const chip = pane.locator(".ib-skipchip").first();
    await expect(chip).toBeVisible();
    const keep = chip.getByRole("button", { name: "Keep open" });
    // The look is unchanged (a 22 px button inside a 26 px chip); the tap lands on it 21 px above and below its middle.
    expect(required(await keep.boundingBox()).height).toBeLessThan(30);
    const skip = await shortHitAreas(page, ".ib-skipchip button");
    expect(skip.measured).toBeGreaterThan(0);
    expect(skip.short).toEqual([]);
    await keep.click();
    await expect(chip.getByRole("button", { name: /^Skip/u })).toBeVisible();
    await pane
      .locator(".ib-pfoot")
      .getByRole("button", { name: "Cancel" })
      .click();

    // An open file: ui's toolstrip and the viewer's Global comment and Copy file.
    await page.goto(`${world.url}#thread=${world.threads.attach}`);
    await pane.locator(".ib-att-t", { hasText: "retry-policy.md" }).click();
    const view = page.locator("section.ib-view");
    await expect(
      view.getByText("Failed refunds are retried with exponential backoff")
    ).toBeVisible();
    const tools = await shortHitAreas(
      page,
      ".ib-phone .ib-toolstrip button, .ib-phone [data-sticky-actions] button"
    );
    expect(tools.measured).toBeGreaterThanOrEqual(4);
    expect(tools.short).toEqual([]);
    // The keyboard's focus ring on a toolstrip button lies inside its clip (4 px out at the sides, 8 above and
    // below). Reached with Tab so the browser draws it; checked in Chromium (WebKit's Tab skips buttons by default).
    if (phone.browserName === "chromium") {
      for await (const _step of stepsWhile((i) => i < 60)) {
        if (
          await page.evaluate(
            () => !!document.activeElement?.closest(".ib-toolstrip")
          )
        ) {
          break;
        }
        await page.keyboard.press("Tab");
      }
      const ring = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el) {
          throw new Error("Missing activeElement");
        }
        const style = getComputedStyle(el);
        return {
          inStrip: !!el.closest(".ib-toolstrip"),
          visible: el.matches(":focus-visible"),
          style: style.outlineStyle,
          reach:
            Number(style.outlineWidth.replace(/px$/u, "")) +
            Number(style.outlineOffset.replace(/px$/u, "")),
          clip: style.clipPath,
        };
      });
      expect(ring.inStrip).toBe(true);
      expect(ring.visible).toBe(true);
      expect(ring.style).not.toBe("none");
      expect(ring.reach).toBeLessThanOrEqual(4);
      expect(ring.clip).toContain("-8px -4px");
      await shot(page, "13b-toolstrip-focus");
    }
    await shot(page, "13-file-targets");
  });

  test("the Mark read toast is one line with Undo, above the reply foot", async () => {
    const page = await open();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${world.url}#thread=${world.threads.holding}`);
    const pane = page.locator("section.ib-pane");
    await expect(
      pane.getByRole("heading", { name: /Install page/u })
    ).toBeVisible();
    const read = pane.locator(".ib-phead .ib-hbtn");
    await expect(read).toHaveAttribute("aria-pressed", "false");
    await read.click();
    const toast = page.locator("[data-inbox-toast]");
    await expect(toast).toBeVisible();
    await expect(toast.getByRole("button", { name: "Undo" })).toBeVisible();
    await shot(page, "14-toast");
    const [toastBox, footBox, lines] = await Promise.all([
      toast.boundingBox(),
      pane.locator(".ib-pfoot").boundingBox(),
      // The text's line boxes (one rect per line).
      toast.locator(".ib-tline").evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return new Set(
          [...range.getClientRects()].map((r) => Math.round(r.top))
        ).size;
      }),
    ]);
    // One line (44 px, not the 171 px of three wrapped lines), clear of the foot.
    expect(required(toastBox).height).toBeLessThanOrEqual(48);
    expect(lines).toBe(1);
    expect(
      required(toastBox).y + required(toastBox).height
    ).toBeLessThanOrEqual(required(footBox).y);
    // The thread's banner says the rest; Undo puts it back.
    await expect(pane.locator("[data-read-line]")).toBeVisible();
    await toast.getByRole("button", { name: "Undo" }).click();
    await expect(read).toHaveAttribute("aria-pressed", "false");

    // With the reply box open the foot is much taller: the toast still sits above it.
    await pane
      .locator(".ib-pfoot")
      .getByRole("button", { name: /^(?:Reply|Edit the reply)$/u })
      .click();
    await expect(pane.locator(".ib-pfoot textarea")).toBeVisible();
    await read.click();
    await expect(toast).toBeVisible();
    const [tallFoot, tallToast] = await Promise.all([
      pane.locator(".ib-pfoot").boundingBox(),
      toast.boundingBox(),
    ]);
    expect(required(tallFoot).height).toBeGreaterThan(120);
    expect(
      required(tallToast).y + required(tallToast).height
    ).toBeLessThanOrEqual(required(tallFoot).y);
    await shot(page, "14b-toast-reply-open");
    await toast.getByRole("button", { name: "Undo" }).click();
    await expect(read).toHaveAttribute("aria-pressed", "false");
  });

  test("Decisions and Settings fit the window", async () => {
    const page = await open();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${world.url}#settings`);
    await expect(page.locator(".ib-spage h1")).toHaveText("Settings");
    await shot(page, "9-settings");
    expect(await sideways(page)).toEqual([]);
    await page.goto(`${world.url}#decisions=`);
    await expect(page.locator(".ib-dh h1")).toHaveText("Decisions");
    await shot(page, "10-decisions");
    expect(await sideways(page)).toEqual([]);
  });
};

for (const phone of PHONES) {
  test.describe(phone.name, onAPhone(phone));
}

const SIDEWAYS_PHONES = [
  {
    name: "iPhone 15 landscape (WebKit)",
    device: devices["iPhone 15 landscape"],
    browserName: "webkit" as const,
  },
  {
    name: "Pixel 7 landscape (Chromium)",
    device: devices["Pixel 7 landscape"],
    browserName: "chromium" as const,
  },
];

const onItsSide = (side: (typeof SIDEWAYS_PHONES)[number]) => () => {
  const { defaultBrowserType: _browser, ...device } = side.device;
  test("an open file's stepping bar and reply strip share one row, so the comments sheet has the room", async () => {
    // (WebKit launches without the config's Chromium flags, which Linux WebKit exits on.)
    const browser =
      side.browserName === "webkit"
        ? await webkit.launch({ args: [] })
        : await chromium.launch();
    try {
      const context = await browser.newContext(device);
      const page = await context.newPage();
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`${world.url}#thread=${world.threads.attach}`);
      await page
        .locator("section.ib-pane .ib-att-t", { hasText: "retry-policy.md" })
        .click();
      const view = page.locator("section.ib-view");
      await expect(
        view.getByText("Failed refunds are retried with exponential backoff")
      ).toBeVisible();
      const foot = view.locator("[data-view-foot]");
      const [footBox, stepBox, stripBox] = await Promise.all([
        foot.boundingBox(),
        foot.locator("[data-attachment-stepper]").boundingBox(),
        foot.locator("[data-view-strip]").boundingBox(),
      ]);
      // One row: the stepper and the strip side by side, the foot a thumb's height and its padding (it was two rows, about 95 px).
      expect(Math.abs(required(stepBox).y - required(stripBox).y)).toBeLessThan(
        4
      );
      expect(required(stripBox).x).toBeGreaterThanOrEqual(
        required(stepBox).x + required(stepBox).width
      );
      expect(required(footBox).height).toBeLessThanOrEqual(60);
      expect(await sideways(page)).toEqual([]);
      expect(
        await overlaps(
          page,
          "[data-view-foot]",
          ".ib-stepbig, .ib-stepmid, .ib-rchip, .ib-vfoot-row .ib-sp, .ib-vfoot-row .ib-btn"
        )
      ).toEqual([]);
      expect(
        await smallTargets(
          page,
          "[data-view-foot] .ib-stepbig, [data-view-foot] .ib-stepmid, [data-view-foot] .ib-btn"
        )
      ).toEqual([]);
      // Previous and Next keep their names for a screen reader.
      await expect(
        foot.getByRole("button", { name: /^Next attachment/u })
      ).toBeVisible();
      await view.locator("[data-annotations-sheet]").click();
      const sheet = view.getByRole("region", { name: "Comments" });
      await expect(sheet).toBeVisible();
      await page.screenshot({
        path: join(proofDir, `${side.browserName}-15-landscape-comments.png`),
      });
      // The sheet's list (under its own title bar) shows well over the 55 px it had.
      const [sheetBox, headBox] = await Promise.all([
        sheet.boundingBox(),
        sheet.locator(".ib-sheet-h").boundingBox(),
      ]);
      expect(
        required(sheetBox).height - required(headBox).height
      ).toBeGreaterThan(140);
    } finally {
      await browser.close();
    }
  });
};

for (const side of SIDEWAYS_PHONES) {
  test.describe(side.name, onItsSide(side));
}

/**
 * Windows too narrow for the list beside the thread, but not phones: an iPad
 * in portrait (810 by 1080, touch) and a 900 px desktop window. The thread
 * covers the list (it would be squeezed to 200 to 290 px beside it), keeps
 * the desktop chrome, and leads with the way back to the list; an open file
 * covers the thread. Wide windows are the desktop layout as it was (the
 * desktop tests below, and a pixel comparison against main in the PR).
 */
interface NarrowWindow {
  name: string;
  browserName: "chromium" | "webkit";
  options: BrowserContextOptions & { defaultBrowserType?: string };
}
const NARROW_WINDOWS: NarrowWindow[] = [
  {
    name: "iPad portrait (WebKit)",
    browserName: "webkit" as const,
    options: {
      ...devices["iPad (gen 7)"],
      viewport: { width: 810, height: 1080 },
    },
  },
  {
    name: "900 px desktop window (Chromium)",
    browserName: "chromium" as const,
    options: { viewport: { width: 900, height: 800 } },
  },
];

const inANarrowWindow = (narrow: (typeof NARROW_WINDOWS)[number]) => () => {
  const { defaultBrowserType: _browser, ...options } = narrow.options;
  const tag = `${narrow.browserName}-narrow`;
  test("a thread covers the list with room to read, Back returns to the list, and a file covers the thread", async () => {
    const browser =
      narrow.browserName === "webkit"
        ? await webkit.launch({ args: [] })
        : await chromium.launch();
    try {
      const context = await browser.newContext(options);
      const page = await context.newPage();
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(world.url);
      // The desktop chrome: the docked sidebar and the wide rows (not a phone's).
      await expect(
        page.locator(".ib-lbody [data-thread-id]").first()
      ).toBeVisible();
      await expect(page.locator(".ib-mrow")).toHaveCount(0);
      await expect(
        page.getByRole("complementary", { name: "Inbox navigation" })
      ).toBeVisible();
      await page.screenshot({ path: join(proofDir, `${tag}-1-list.png`) });

      await page
        .locator(`.ib-lbody [data-thread-id="${world.threads.stopped}"]`)
        .click();
      const pane = page.locator("section.ib-pane");
      await expect(
        pane.getByRole("heading", { name: /Stripe 409/u })
      ).toBeVisible();
      await expect(page.locator(".ib-listcol")).toBeHidden();
      const [paneBox, mainBox] = await Promise.all([
        pane.boundingBox(),
        page.locator(".ib-main").boundingBox(),
      ]);
      expect(required(paneBox).width).toBeGreaterThanOrEqual(480);
      expect(
        Math.abs(required(paneBox).width - required(mainBox).width)
      ).toBeLessThan(2);
      await page.screenshot({ path: join(proofDir, `${tag}-2-thread.png`) });
      expect(await sideways(page)).toEqual([]);
      expect(
        await overlaps(page, ".ib-sender", ".ib-mk, .ib-whobox, .ib-tm")
      ).toEqual([]);
      expect(
        await overlaps(
          page,
          ".ib-phead",
          ".ib-pback, .ib-hbtn, .ib-phsubj[data-on], .ib-ptool"
        )
      ).toEqual([]);
      expect(await cardFits(page)).toEqual([]);
      // A pick: the foot gains "Not sent" and the skip chip, and wraps rather than running past the pane.
      await pane.getByText("Retry with the same idempotency key").click();
      await expect(pane.locator(".ib-pfoot .ib-skipchip")).toBeVisible();
      const foot = await pane.locator(".ib-pfoot").evaluate((el) => {
        const box = el.getBoundingClientRect();
        return [...el.querySelectorAll("button, .ib-skipchip")]
          .filter((b) => b.getBoundingClientRect().width > 0)
          .map((b) => b.getBoundingClientRect().right - box.right)
          .filter((past) => past > 1);
      });
      expect(foot).toEqual([]);
      // The desktop header, led by the way back (no phone header, no close beside it).
      const back = pane.getByRole("button", { name: "Back to Inbox" });
      await expect(back).toBeVisible();
      await expect(
        pane.getByRole("button", { name: "Close the thread" })
      ).toHaveCount(0);
      await expect(page.locator("[data-phone-back]")).toHaveCount(0);
      await back.click();
      await expect(page.locator(".ib-listcol")).toBeVisible();
      await expect(pane).toHaveCount(0);
      // The thread covered the list, so ‹ Inbox was the browser's Back (an iPad's swipe back agrees with it):
      // Forward reopens the thread, and no entry was added.
      expect(await page.evaluate(() => window.location.hash)).toBe("");
      await page.goForward();
      await expect(
        pane.getByRole("heading", { name: /Stripe 409/u })
      ).toBeVisible();

      // An open decision covers the Decisions list (460 px beside it would leave the decision 120 to 210 px).
      const { projects } = await listProjects();
      // (A hash change, not page.goto: WebKit's goto to the same document can wait for a load that never comes.)
      await page.evaluate(
        (hash) => (window.location.hash = hash),
        `#decisions=${required(projects.find((p) => p.name === "billing-svc")).id}`
      );
      await page
        .locator(".ib-dpage button", {
          hasText: "Retry a Stripe 409 with the same idempotency key",
        })
        .filter({ visible: true })
        .first()
        .click();
      const dpane = page.locator("section.ib-dpane");
      await expect(
        dpane.getByRole("heading", {
          name: "Retry a Stripe 409 with the same idempotency key",
        })
      ).toBeVisible();
      await expect(page.locator(".ib-dpage")).toBeHidden();
      const [dpaneBox, dmainBox] = await Promise.all([
        dpane.boundingBox(),
        page.locator(".ib-main").boundingBox(),
      ]);
      expect(
        Math.abs(required(dpaneBox).width - required(dmainBox).width)
      ).toBeLessThan(2);
      await page.screenshot({
        path: join(proofDir, `${tag}-4-decision.png`),
      });
      expect(await sideways(page)).toEqual([]);
      expect(
        await overlaps(
          page,
          "section.ib-dpane .ib-phead",
          ".ib-pback, .ib-dstate"
        )
      ).toEqual([]);
      await expect(
        dpane.getByRole("button", { name: "Close the decision" })
      ).toHaveCount(0);
      await dpane.getByRole("button", { name: "Back to Decisions" }).click();
      await expect(page.locator(".ib-dpage")).toBeVisible();
      await expect(dpane).toHaveCount(0);

      // A file covers the thread, full screen, with its desktop close and Back to the thread.
      await page.evaluate(
        (hash) => (window.location.hash = hash),
        `#thread=${world.threads.attach}`
      );
      await pane.locator(".ib-att-t", { hasText: "retry-policy.md" }).click();
      const view = page.locator("section.ib-view");
      await expect(
        view.getByText("Failed refunds are retried with exponential backoff")
      ).toBeVisible();
      await expect(pane).toBeHidden();
      const viewBox = required(await view.boundingBox());
      expect(viewBox.x).toBeLessThan(1);
      expect(viewBox.width).toBeGreaterThan(
        required(page.viewportSize()).width - 2
      );
      // Full screen is all the window can do here, so there is no toggle.
      await expect(
        view.getByRole("button", { name: /full screen/iu })
      ).toHaveCount(0);
      await expect(view.locator(".ib-apanel")).toBeVisible();
      await page.screenshot({ path: join(proofDir, `${tag}-3-file.png`) });
      expect(await sideways(page)).toEqual([]);
      expect(
        await overlaps(
          page,
          ".ib-vhead",
          ".ib-fn, .ib-from, .ib-btn, .ib-iconbtn"
        )
      ).toEqual([]);
      expect(
        await overlaps(page, "[data-view-strip]", ".ib-l, .ib-rchip, .ib-btn")
      ).toEqual([]);
      // Closing the file reopens the docked sidebar on a spring: the thread covers the list from the first
      // frame, never drawn squeezed beside it while the sidebar opens (motion on, so the spring runs).
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.evaluate(() => {
        const frames: boolean[] = [];
        window.__listFrames = frames;
        const start = performance.now();
        const tick = () => {
          const list = document.querySelector(".ib-listcol");
          frames.push(
            !!list &&
              getComputedStyle(list).visibility !== "hidden" &&
              list.getBoundingClientRect().width > 0
          );
          if (performance.now() - start < 900) {
            requestAnimationFrame(tick);
          }
        };
        requestAnimationFrame(tick);
      });
      await view.getByRole("button", { name: "Back to the thread" }).click();
      await expect(view).toHaveCount(0);
      await expect(pane).toBeVisible();
      await page.waitForTimeout(1000);
      const frames = await page.evaluate(() => window.__listFrames);
      expect(frames.length).toBeGreaterThan(10);
      expect(frames.filter(Boolean)).toEqual([]);
    } finally {
      await browser.close();
    }
  });
};

for (const narrow of NARROW_WINDOWS) {
  test.describe(narrow.name, inANarrowWindow(narrow));
}

test.describe("a desktop window", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test("long URLs, keys, tokens and IDs never scroll the thread sideways at desktop widths either", async ({
    page,
  }) => {
    // (Under about 1092 px the thread covers the list instead of being squeezed beside it: the narrow-window tests above.)
    for await (const width of inOrder([1440, 1280, 1024, 900])) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${world.url}#thread=${world.threads.tokens}`);
      await expect(
        page.locator("section.ib-pane").getByText(LONG_ID)
      ).toBeVisible();
      expect(await sideways(page), `at ${width}px`).toEqual([]);
      expect(await cardFits(page), `at ${width}px`).toEqual([]);
    }
  });
  test("closing a thread is a new history entry, as it always was: the browser's Back reopens it", async ({
    page,
  }) => {
    await page.goto(world.url);
    await page
      .locator(`.ib-lbody [data-thread-id="${world.threads.holding}"]`)
      .click();
    const pane = page.locator("section.ib-pane");
    await expect(pane).toBeVisible();
    await pane.getByRole("button", { name: "Close the thread" }).click();
    await expect(pane).toHaveCount(0);
    await page.goBack();
    await expect(pane).toBeVisible();
    expect(await page.evaluate(() => window.location.hash)).toBe(
      `#thread=${world.threads.holding}`
    );
  });

  test("a pick with a question left unanswered: the foot keeps Send and Keep open whole at 1280 and 1440 (it ran past the pane in 0.28.16)", async ({
    page,
  }) => {
    for await (const width of inOrder([1280, 1440])) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${world.url}#thread=${world.threads.stopped}`);
      const pane = page.locator("section.ib-pane");
      await expect(
        pane.getByRole("heading", { name: /Stripe 409/u })
      ).toBeVisible();
      // Beside the list, not stacked.
      await expect(page.locator(".ib-listcol.ib-narrow")).toBeVisible();
      await pane.getByText("Retry with the same idempotency key").click();
      const foot = pane.locator(".ib-pfoot");
      const send = foot.getByRole("button", { name: "Send", exact: true });
      const keep = foot.getByRole("button", { name: "Keep open" });
      await expect(send).toBeVisible();
      await expect(keep).toBeVisible();
      const [paneBox, footBox, sendBox, keepBox, chipBox, notSent] =
        await Promise.all([
          pane.boundingBox(),
          foot.boundingBox(),
          send.boundingBox(),
          keep.boundingBox(),
          foot.locator(".ib-skipchip").boundingBox(),
          foot.getByText("Not sent", { exact: true }).boundingBox(),
        ]);
      const right = Math.min(
        required(paneBox).x + required(paneBox).width,
        width
      );
      for (const [name, box] of [
        ["Send", sendBox],
        ["Keep open", keepBox],
        ["the skip chip", chipBox],
      ] as const) {
        expect(required(box).x, `${name} at ${width}px`).toBeGreaterThanOrEqual(
          required(footBox).x
        );
        expect(
          required(box).x + required(box).width,
          `${name} at ${width}px`
        ).toBeLessThanOrEqual(right);
        expect(
          required(box).y + required(box).height,
          `${name} at ${width}px`
        ).toBeLessThanOrEqual(required(footBox).y + required(footBox).height);
      }
      // "Not sent" stays one line (it was squeezed to two).
      expect(required(notSent).height, `at ${width}px`).toBeLessThan(24);
      // A tap on Keep open lands on it.
      await keep.click();
      await expect(foot.getByRole("button", { name: /^Skip/u })).toBeVisible();
      await page.screenshot({
        path: join(proofDir, `desktop-${width}-foot.png`),
      });
      // Back to skipping, for the next width.
      await foot.getByRole("button", { name: /^Skip/u }).click();
      await expect(keep).toBeVisible();
    }
  });

  test("at 1000 px the thread covers the list: focus goes to ‹ Inbox and back to its row, and ‹ Inbox and Escape are the browser Back", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1000, height: 800 });
    await page.goto(world.url);
    const row = page.locator(
      `.ib-lbody [data-thread-id="${world.threads.stopped}"]`
    );
    await row.click();
    const pane = page.locator("section.ib-pane");
    await expect(
      pane.getByRole("heading", { name: /Stripe 409/u })
    ).toBeVisible();
    await expect(page.locator(".ib-listcol")).toBeHidden();
    // The row clicked is under the thread now: focus moves to the way back.
    const back = pane.locator("[data-stack-back]");
    await expect(back).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator(".ib-listcol")).toBeVisible();
    await expect(pane).toHaveCount(0);
    // Back on the list, focus is on the row of the thread just closed.
    await expect(row).toBeFocused();
    // ‹ Inbox went back in history (no new entry): Forward reopens the thread.
    expect(await page.evaluate(() => window.location.hash)).toBe("");
    await page.goForward();
    await expect(
      pane.getByRole("heading", { name: /Stripe 409/u })
    ).toBeVisible();
    // Escape is the same Back.
    await page.keyboard.press("Escape");
    await expect(page.locator(".ib-listcol")).toBeVisible();
    expect(await page.evaluate(() => window.location.hash)).toBe("");
    await page.goForward();
    await expect(
      pane.getByRole("heading", { name: /Stripe 409/u })
    ).toBeVisible();
  });

  test("at 900 px an open decision covers its list: focus goes to ‹ Decisions and back to its row, and ‹ Decisions is the browser Back", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 800 });
    await page.goto(world.url);
    await expect(
      page.locator(".ib-lbody [data-thread-id]").first()
    ).toBeVisible();
    const { projects } = await listProjects();
    const project = required(projects.find((p) => p.name === "billing-svc")).id;
    await page.evaluate(
      (hash) => (window.location.hash = hash),
      `#decisions=${project}`
    );
    const row = page
      .locator(".ib-dpage button[data-decision-id]", {
        hasText: "Retry a Stripe 409 with the same idempotency key",
      })
      .filter({ visible: true })
      .first();
    const id = required(await row.getAttribute("data-decision-id"));
    await row.click();
    const dpane = page.locator("section.ib-dpane");
    await expect(
      dpane.getByRole("heading", {
        name: "Retry a Stripe 409 with the same idempotency key",
      })
    ).toBeVisible();
    await expect(page.locator(".ib-dpage")).toBeHidden();
    // The row clicked is under the decision now: focus moves to the way back.
    await expect(dpane.locator("[data-stack-back]")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator(".ib-dpage")).toBeVisible();
    await expect(dpane).toHaveCount(0);
    // Back on the list, focus is on the decision's row.
    await expect(
      page
        .locator(`.ib-dpage [data-decision-id="${id}"]`)
        .filter({ visible: true })
        .first()
    ).toBeFocused();
    // ‹ Decisions went back in history (no new entry): Forward reopens the decision.
    expect(await page.evaluate(() => window.location.hash)).toBe(
      `#decisions=${project}`
    );
    await page.goForward();
    await expect(
      dpane.getByRole("heading", {
        name: "Retry a Stripe 409 with the same idempotency key",
      })
    ).toBeVisible();
  });

  test("at 900 px, a window that shrinks into stacking with a list row focused never drops focus to the page", async ({
    page,
  }) => {
    const rowOf = (id: string) =>
      page.locator(`.ib-lbody [data-thread-id="${id}"]`);
    const onPage = async () =>
      await page.evaluate(() => document.activeElement === document.body);
    // The list alone: the row stays where it is, and keeps the focus.
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.goto(world.url);
    await rowOf(world.threads.holding).focus();
    await page.setViewportSize({ width: 900, height: 800 });
    await expect(rowOf(world.threads.holding)).toBeFocused();

    // A thread beside the list, focus on another row: shrinking puts the thread over the list and hides that
    // row, so focus goes to ‹ Inbox, and Back returns it to the row that had it.
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.evaluate(
      (hash) => (window.location.hash = hash),
      `#thread=${world.threads.stopped}`
    );
    const pane = page.locator("section.ib-pane");
    await expect(
      pane.getByRole("heading", { name: /Stripe 409/u })
    ).toBeVisible();
    await expect(page.locator(".ib-listcol")).toBeVisible();
    await rowOf(world.threads.holding).focus();
    await page.setViewportSize({ width: 900, height: 800 });
    await expect(page.locator(".ib-listcol")).toBeHidden();
    expect(await onPage()).toBe(false);
    await expect(pane.locator("[data-stack-back]")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator(".ib-listcol")).toBeVisible();
    await expect(rowOf(world.threads.holding)).toBeFocused();

    // And back out: a stacked thread whose ‹ Inbox has focus, then a wider window, puts focus on its row beside it.
    await rowOf(world.threads.stopped).click();
    await expect(pane.locator("[data-stack-back]")).toBeFocused();
    await page.setViewportSize({ width: 1100, height: 800 });
    await expect(page.locator(".ib-listcol")).toBeVisible();
    expect(await onPage()).toBe(false);
    await expect(rowOf(world.threads.stopped)).toBeFocused();

    // The same for a decision open beside its list (1280), focus on its row: shrinking puts the decision over
    // the list, focus goes to ‹ Decisions, and Back returns it to the row; growing back out returns it too.
    await page.setViewportSize({ width: 1280, height: 800 });
    const { projects } = await listProjects();
    await page.evaluate(
      (hash) => (window.location.hash = hash),
      `#decisions=${required(projects.find((p) => p.name === "billing-svc")).id}`
    );
    const decisionRow = page
      .locator(".ib-dpage button[data-decision-id]", {
        hasText: "Retry a Stripe 409 with the same idempotency key",
      })
      .filter({ visible: true })
      .first();
    await decisionRow.click();
    const dpane = page.locator("section.ib-dpane");
    await expect(
      dpane.getByRole("heading", {
        name: "Retry a Stripe 409 with the same idempotency key",
      })
    ).toBeVisible();
    await expect(page.locator(".ib-dpage")).toBeVisible();
    await decisionRow.focus();
    await expect(decisionRow).toBeFocused();
    await page.setViewportSize({ width: 900, height: 800 });
    await expect(page.locator(".ib-dpage")).toBeHidden();
    expect(await onPage()).toBe(false);
    await expect(dpane.locator("[data-stack-back]")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator(".ib-dpage")).toBeVisible();
    await expect(dpane).toHaveCount(0);
    await expect(decisionRow).toBeFocused();
    await decisionRow.click();
    await expect(dpane.locator("[data-stack-back]")).toBeFocused();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.locator(".ib-dpage")).toBeVisible();
    expect(await onPage()).toBe(false);
    await expect(decisionRow).toBeFocused();
  });

  test("an iPad on its side (1080 px) keeps the list beside a 468 px thread, as main does", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1080, height: 810 });
    await page.goto(`${world.url}#thread=${world.threads.stopped}`);
    const pane = page.locator("section.ib-pane");
    await expect(
      pane.getByRole("heading", { name: /Stripe 409/u })
    ).toBeVisible();
    await expect(page.locator(".ib-listcol.ib-narrow")).toBeVisible();
    expect(Math.round(required(await pane.boundingBox()).width)).toBe(
      1080 - 232 - 380
    );
    await expect(
      pane.getByRole("button", { name: "Close the thread" })
    ).toBeVisible();
    expect(
      await page.evaluate(() => {
        const root = document.querySelector<HTMLElement>(".pn-inbox");
        if (!root) {
          throw new Error("Missing .pn-inbox");
        }
        return root.dataset.stack ?? null;
      })
    ).toBeNull();
  });

  test("a window just wide enough keeps the list beside the thread, which keeps 480 px", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.goto(`${world.url}#thread=${world.threads.stopped}`);
    const pane = page.locator("section.ib-pane");
    await expect(
      pane.getByRole("heading", { name: /Stripe 409/u })
    ).toBeVisible();
    await expect(page.locator(".ib-listcol.ib-narrow")).toBeVisible();
    expect(required(await pane.boundingBox()).width).toBeGreaterThanOrEqual(
      480
    );
    await expect(
      pane.getByRole("button", { name: "Close the thread" })
    ).toBeVisible();
    await expect(
      pane.getByRole("button", { name: "Back to Inbox" })
    ).toHaveCount(0);
    expect(
      await page.evaluate(() => {
        const root = document.querySelector<HTMLElement>(".pn-inbox");
        if (!root) {
          throw new Error("Missing .pn-inbox");
        }
        return "stack" in root.dataset;
      })
    ).toBe(false);
  });

  test("keeps the list beside the thread, with its close and no Back", async ({
    page,
  }) => {
    await page.goto(`${world.url}#thread=${world.threads.stopped}`);
    const pane = page.locator("section.ib-pane");
    await expect(
      pane.getByRole("heading", { name: /Stripe 409/u })
    ).toBeVisible();
    await expect(page.locator(".ib-listcol.ib-narrow")).toBeVisible();
    expect(
      required(await page.locator(".ib-listcol").boundingBox()).width
    ).toBe(380);
    await expect(
      pane.getByRole("button", { name: "Close the thread" })
    ).toBeVisible();
    await expect(page.locator("[data-phone-back]")).toHaveCount(0);
    await expect(page.locator(".ib-mrow")).toHaveCount(0);
    await expect(page.locator(".ib-nrow").first()).toBeVisible();
  });
});
