/**
 * Plannotator Inbox notifications from the open page (record 6.x, 7.2),
 * proved in a real Chromium against the compiled binary. Agents write through
 * `plannotator inbox mcp` with the MCP SDK's stdio client (scripts/inbox-sim.ts).
 *
 * The browser's own pieces stay real: the permission is Chromium's, granted
 * per origin through the context (`context.grantPermissions`), and every
 * `new Notification(...)` is the real constructor, which an init script
 * subclasses only to record its calls. Two things a headless browser cannot
 * do are set by that script: the person's Allow in the browser's own prompt
 * (the real `requestPermission` runs; the context's grant answers it), whether the tab is in front
 * (`document.visibilityState` and `document.hasFocus()`, which Playwright
 * otherwise reports as always focused), and the banner itself, which the test
 * reads as the recorded title, body and tag.
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 * PNGs of the proved states land in .local/proof/notifications/.
 */

import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { Server } from "node:net";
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
import {
  hasText,
  isNumber,
  isOptional,
  isRecord,
  isShape,
  isText,
  readJsonFile,
  required,
} from "../helpers/values";
import {
  inboxScratch,
  rememberInboxOf,
  removeInboxScratch,
  stopScratchInbox,
} from "./inbox-scratch";

const { join, resolve } = nodePath;

const repo = repoRoot;
const binary = resolve(
  process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, ".local/plannotator")
);
const proofDir = join(
  resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, ".local/proof")),
  "notifications"
);

interface Recorded {
  title: string;
  body: string;
  tag: string;
}

declare global {
  interface Window {
    __notifications: {
      calls: Recorded[];
      instances: Notification[];
      prompts: string[];
    };
    __front: { visible: boolean; focused: boolean };
  }
}

/** Runs in the page before its own code. */
const recordNotifications = (): void => {
  const Real = window.Notification;
  const calls: Recorded[] = [];
  const instances: Notification[] = [];
  class RecordedNotification extends Real {
    constructor(title: string, options: NotificationOptions = {}) {
      super(title, options);
      calls.push({ title, body: options.body ?? "", tag: options.tag ?? "" });
      instances.push(this);
    }
  }
  // The browser's prompt is its own chrome, which a test cannot click: the real
  // request runs, and the context's grant stands in for the person's Allow.
  const prompts: string[] = [];
  const realRequest = Real.requestPermission.bind(Real);
  RecordedNotification.requestPermission = async () => {
    prompts.push(location.origin);
    const { promise, resolve: answer } =
      Promise.withResolvers<NotificationPermission>();
    void realRequest().then(answer);
    const watchPermission = async () => {
      const status = await navigator.permissions.query({
        name: "notifications",
      });
      status.addEventListener("change", () => {
        if (status.state !== "prompt") {
          answer(status.state === "granted" ? "granted" : "denied");
        }
      });
    };
    void watchPermission();
    return await promise;
  };
  window.Notification = RecordedNotification;
  window.__notifications = { calls, instances, prompts };
  const front = { visible: true, focused: true };
  window.__front = front;
  Object.defineProperty(Document.prototype, "visibilityState", {
    configurable: true,
    get: () => (front.visible ? "visible" : "hidden"),
  });
  Document.prototype.hasFocus = () => front.focused;
};

interface World {
  root: string;
  dataDir: string;
  env: Record<string, string>;
  url: string;
  billing: string;
  docs: string;
  agents: SimAgent[];
  context: BrowserContext;
  page: Page;
  errors: string[];
  blockers: Server[];
}

let world: World;
/** The world, or nothing when `beforeAll` failed before it was assembled. */
const builtWorld = (): World | undefined => world;

const registry = (): {
  pid: number;
  port: number;
  serverSession: string;
  url: string;
} =>
  readJsonFile(
    isShape({
      pid: isNumber,
      port: isNumber,
      serverSession: isText,
      url: isText,
    }),
    join(world.dataDir, "inbox", "inbox.json")
  );

const config = () =>
  readJsonFile(
    isShape({ inboxNotifications: isOptional(isRecord) }),
    join(world.dataDir, "config.json")
  );

const startInbox = (): string => {
  const started = spawnSync(binary, ["inbox", "--background"], {
    env: world.env,
    encoding: "utf-8",
    timeout: 60_000,
  });
  // Each start's pid, for the teardown (inbox-scratch.ts): the registry names only the latest.
  rememberInboxOf(world.dataDir);
  expect(started.status, started.stderr).toBe(0);
  return started.stdout.trim();
};

/** Stop the Inbox, hold its port with something else, start it again: it comes up on another port (another origin). */
const moveInbox = async (): Promise<string> => {
  const before = registry();
  await stopScratchInbox(world.dataDir);
  await expect
    .poll(async () => {
      try {
        await fetch(`http://127.0.0.1:${before.port}/api/inbox/health`);
        return "up";
      } catch {
        return "down";
      }
    })
    .toBe("down");
  // Something else on the port: it drops every connection (the old page's stream retrying, among them).
  const blocker = createServer((socket) => {
    socket.on("error", () => {});
    socket.destroy();
  });
  blocker.listen(before.port, "127.0.0.1");
  await once(blocker, "listening");
  world.blockers.push(blocker);
  const url = startInbox();
  expect(new URL(url).port).not.toBe(String(before.port));
  world.url = url;
  return url;
};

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

const agent = async (name: string, host: string): Promise<SimAgent> => {
  const sim = await SimAgent.connect({ binary, env: world.env, name, host });
  world.agents.push(sim);
  return sim;
};

const calls = async (): Promise<Recorded[]> =>
  await world.page.evaluate(() => window.__notifications.calls);

/** Put the tab in front or away, with the events a browser fires when that happens. */
const setFront = async (visible: boolean, focused: boolean): Promise<void> => {
  await world.page.evaluate(
    ([v, f]) => {
      Object.assign(window.__front, { visible: v, focused: f });
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event(f ? "focus" : "blur"));
    },
    [visible, focused] as const
  );
};

/** Every Inbox notification carries this one tag, so the browser shows one at a time. */
const TAG = "plannotator-inbox";
let stoppedThread = "";

/** The page has read the list the agent's write produced: the held list shows it behind "N new" (or on screen). */
const pageSaw = async (threadId: string): Promise<void> => {
  await expect
    .poll(async () => {
      const onScreen = await world.page
        .locator(`[data-thread-id="${threadId}"]`)
        .count();
      const notice = await world.page.locator("[data-inbox-notice]").count();
      return onScreen > 0 || notice > 0;
    })
    .toBe(true);
  // The notification step runs right after that list read; give it a beat to have run.
  await world.page.waitForTimeout(400);
};

/** A message with one question; `line` adds a `Stopped:` or `Holds up:` line. */
const question = (prompt: string, line?: string) =>
  [
    "A short note before I go on.",
    "",
    ":::question",
    prompt,
    ...(hasText(line) ? [line] : []),
    "",
    "- [ ] Yes",
    "- [ ] No",
    ":::",
  ].join("\n");

test.describe.configure({ mode: "serial" });
// Chromium's new headless mode, the browser itself: the headless shell answers
// every notification permission with "denied", so the ask could never show.
test.use({ channel: "chromium" });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch("plannotator-inbox-notify-");
  const dataDir = join(root, "data");
  const home = join(root, "home");
  mkdirSync(home);
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: "light",
  });
  await context.addInitScript(recordNotifications);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  world = {
    root,
    dataDir,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      PLANNOTATOR_DATA_DIR: dataDir,
    },
    url: "",
    billing: scratchProject(join(root, "src"), "billing-svc"),
    docs: scratchProject(join(root, "src"), "docs-site"),
    agents: [],
    context,
    page,
    errors,
    blockers: [],
  };
  const url = startInbox();
  world.url = url;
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
    for (const blocker of world.blockers) {
      blocker.close();
    }
  } finally {
    // Every Inbox this spec started, then its folders (inbox-scratch.ts).
    await removeInboxScratch();
  }
});

test("the ask appears when the first thread arrives, never on first paint", async () => {
  const { page } = world;
  await page.goto(world.url);
  await expect(
    page.getByRole("heading", { name: "No agent has written yet", exact: true })
  ).toBeVisible();
  expect(await page.evaluate(() => Notification.permission)).toBe("default");
  await page.waitForTimeout(500);
  await expect(page.locator("[data-notification-ask]")).toHaveCount(0);

  const claude = await agent("Claude Code", "claude-code");
  const sent = await claude.send({
    project_path: world.billing,
    body: DEMO_MESSAGES.stopped,
  });
  await expect(
    page.locator(`[data-thread-id="${sent.thread_id}"]`)
  ).toBeVisible();
  const ask = page.locator('[data-notification-ask="ask"]');
  await expect(ask).toBeVisible();
  await expect(ask).toContainText(
    "Get a desktop notice when an agent stops on you."
  );
  await expect(ask.getByRole("button", { name: "Turn on" })).toBeVisible();
  // Nothing was raised: the browser has not been asked.
  expect(await calls()).toEqual([]);
  await shot("6.1-ask");

  // A reload paints the list without the ask: it comes back only when something new arrives.
  await page.reload();
  await expect(
    page.locator(`[data-thread-id="${sent.thread_id}"]`)
  ).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.locator("[data-notification-ask]")).toHaveCount(0);
});

test('"Not now" is kept by the Inbox: it holds across a reload and a port change', async () => {
  const { page } = world;
  const opencode = await agent("OpenCode", "opencode");
  const first = await opencode.send({
    project_path: world.docs,
    body: DEMO_MESSAGES.holding,
  });
  await pageSaw(first.thread_id);
  await page
    .locator('[data-notification-ask="ask"]')
    .getByRole("button", { name: "Not now" })
    .click();
  await expect(page.locator("[data-notification-ask]")).toHaveCount(0);
  await expect.poll(() => config().inboxNotifications?.dismissed).toBe(true);

  await page.reload();
  await expect(
    page.locator(`[data-thread-id="${first.thread_id}"]`)
  ).toBeVisible();
  const again = await opencode.send({
    project_path: world.docs,
    body: question("Publish the install page today?"),
  });
  await pageSaw(again.thread_id);
  await expect(page.locator("[data-notification-ask]")).toHaveCount(0);

  // Another port is another origin: nothing the page kept for itself would follow it.
  const before = new URL(page.url()).origin;
  const url = await moveInbox();
  await page.goto(url);
  expect(new URL(page.url()).origin).not.toBe(before);
  await expect(
    page.locator(`[data-thread-id="${first.thread_id}"]`)
  ).toBeVisible();
  const moved = await agent("Codex", "codex");
  const third = await moved.send({
    project_path: world.billing,
    body: question("Rename the retry flag?"),
  });
  await pageSaw(third.thread_id);
  await expect(page.locator("[data-notification-ask]")).toHaveCount(0);
});

test('Settings turns them on; after a port change the line returns once as "moved", and Turn on asks the browser', async () => {
  const { page, context } = world;
  await context.grantPermissions(["notifications"], {
    origin: new URL(world.url).origin,
  });
  await page.getByRole("button", { name: "Settings" }).click();
  const block = page.locator("[data-settings-notifications]");
  await expect(block).toContainText("Allowed in this browser");
  const main = block.getByRole("switch", { name: "Desktop notifications" });
  // On by default, and allowed by the browser: the one notifications switch reads on (the other is the question sound's).
  await expect(main).toHaveAttribute("aria-checked", "true");
  await expect(
    block.getByRole("switch", { name: "Desktop notifications" })
  ).toHaveCount(1);
  await expect(block.getByRole("switch")).toHaveCount(2);
  await main.click();
  await expect(main).toHaveAttribute("aria-checked", "false");
  await expect.poll(() => config().inboxNotifications?.enabled).toBe(false);
  await main.click();
  await expect(main).toHaveAttribute("aria-checked", "true");
  await expect
    .poll(() => config().inboxNotifications)
    .toEqual({
      dismissed: false,
      enabled: true,
      allowedOrigin: new URL(world.url).origin,
    });
  await page.locator(".ib-spage").evaluate((el) => {
    el.scrollTo(0, el.scrollHeight);
  });
  await shot("7.2-settings-notifications");

  // The Inbox moves: this origin has no permission yet, so the line returns, worded for the move.
  const url = await moveInbox();
  await page.goto(url);
  expect(await page.evaluate(() => Notification.permission)).toBe("default");
  const [claude] = world.agents;
  if (!claude) {
    throw new Error("Expected Claude agent");
  }
  const sent = await claude.send({
    project_path: world.billing,
    body: question("Keep the old retry window?"),
  });
  await pageSaw(sent.thread_id);
  const ask = page.locator('[data-notification-ask="moved"]');
  await expect(ask).toContainText("The Inbox moved to a new address.");
  await shot("6.1-moved");

  // Turn on raises the browser's own prompt; the context answers Allow for this origin.
  await ask.getByRole("button", { name: "Turn on" }).click();
  await expect
    .poll(async () => await page.evaluate(() => window.__notifications.prompts))
    .toEqual([new URL(url).origin]);
  await context.grantPermissions(["notifications"], {
    origin: new URL(url).origin,
  });
  await expect(page.locator("[data-notification-ask]")).toHaveCount(0);
  await expect
    .poll(() => config().inboxNotifications?.allowedOrigin)
    .toBe(new URL(url).origin);
});

test("with permission, a Stopped thread raises exactly one notification with the subject", async () => {
  const { page } = world;
  await page.goto(world.url);
  await expect(
    page.locator(".ib-lbody [data-thread-id]").first()
  ).toBeVisible();
  await setFront(false, false);
  const earlier = await calls();
  const before = earlier.length;
  const pi = await agent("Pi", "pi");
  // Two items in one message (a Stopped line and a Holds up line): one notification for the thread.
  const sent = await pi.send({
    project_path: world.billing,
    body: DEMO_MESSAGES.stopped,
  });
  await pageSaw(sent.thread_id);
  const later = await calls();
  const raised = later.slice(before);
  expect(raised).toEqual([
    {
      title: "billing-svc: Pi stopped on you",
      body: "Which way should the worker go on a Stripe 409?",
      tag: TAG,
    },
  ]);
  stoppedThread = sent.thread_id;
  writeFileSync(
    join(proofDir, "6.2-notification.json"),
    `${JSON.stringify(raised[0], null, 2)}\n`
  );
});

test("a second item in the same thread replaces the first, and the title follows the thread's section", async () => {
  const pi = required(world.agents.at(-1));
  const before = await calls();
  const next = await pi.send({
    project_path: world.billing,
    body: question("Also cap the retries at the worker?"),
  });
  expect(next.thread_id).toBe(stoppedThread);
  await expect
    .poll(async () => {
      const raisedSoFar = await calls();
      return raisedSoFar.length;
    })
    .toBe(before.length + 1);
  await world.page.waitForTimeout(400);
  // The new question is a plain one, but the thread is still Stopped on you.
  const later = await calls();
  expect(later.slice(before.length)).toEqual([
    {
      title: "billing-svc: Pi stopped on you",
      body: "Which way should the worker go on a Stripe 409?",
      tag: TAG,
    },
  ]);
});

test("a focused, visible Inbox raises nothing", async () => {
  const { page } = world;
  await setFront(true, true);
  const earlier = await calls();
  const before = earlier.length;
  const codex = await agent("Codex", "codex");
  const sent = await codex.send({
    project_path: world.docs,
    body: question(
      "Ship the install page?",
      "Stopped: the docs deploy waits on this."
    ),
  });
  await pageSaw(sent.thread_id);
  const later = await calls();
  expect(later.length).toBe(before);
  await expect(page.locator("[data-inbox-notice]")).toBeVisible();
  await shot("6.3-focused-silent");
});

test("a click on the notification focuses the tab and opens the thread", async () => {
  const { page } = world;
  await setFront(false, false);
  const codex = required(world.agents.at(-1));
  const sent = await codex.send({
    project_path: world.docs,
    body: question("Move the changelog under docs/?"),
  });
  await expect
    .poll(async () => {
      const raisedSoFar = await calls();
      return raisedSoFar.at(-1)?.title;
    })
    .toBe("docs-site: Codex stopped on you");
  await page.evaluate(() => {
    const latest = window.__notifications.instances.at(-1);
    if (!latest) {
      throw new Error("Missing latest");
    }
    return latest.dispatchEvent(new Event("click"));
  });
  await expect(page).toHaveURL(new RegExp(`#thread=${sent.thread_id}$`, "u"));
  // The thread this agent opened a moment ago (its session's thread), with the new question in it.
  await expect(page.locator("section.ib-pane")).toContainText(
    "Move the changelog under docs/?"
  );
  await shot("6.2-click-opened-thread");
});

test('a burst becomes one notice, "3 waiting in 2 projects", and its click opens the list', async () => {
  const { page } = world;
  // In front and away again: a new burst starts.
  await setFront(true, true);
  await setFront(false, false);
  const earlier = await calls();
  const before = earlier.length;
  const claude = await agent("Claude Code", "claude-code");
  const first = await claude.send({
    project_path: world.docs,
    body: DEMO_MESSAGES.holding,
  });
  // One thread so far: its own banner. A Holds up thread reads "is waiting on you".
  await expect
    .poll(async () => {
      const raisedSoFar = await calls();
      return raisedSoFar.length;
    })
    .toBe(before + 1);
  const afterFirst = await calls();
  expect(afterFirst.at(-1)).toEqual({
    title: "docs-site: Claude Code is waiting on you",
    body: "Detect the installed agents, or ask the reader to pick?",
    tag: TAG,
  });
  const opencode = await agent("OpenCode", "opencode");
  const second = await opencode.send({
    project_path: world.billing,
    body: question("Drop the old refunds table?"),
  });
  await expect
    .poll(async () => {
      const raisedSoFar = await calls();
      return raisedSoFar.length;
    })
    .toBe(before + 2);
  const pi = await agent("Pi", "pi");
  const third = await pi.send({
    project_path: world.billing,
    body: question("Rotate the webhook secret now?"),
  });
  await expect
    .poll(async () => {
      const raisedSoFar = await calls();
      return raisedSoFar.length;
    })
    .toBe(before + 3);
  const afterThird = await calls();
  const raised = afterThird.slice(before);
  // Each replaces the last on the one tag: the browser shows only the summary.
  expect(raised.map((c) => c.tag)).toEqual([TAG, TAG, TAG]);
  expect(raised.slice(1)).toEqual([
    {
      title: "2 waiting in 2 projects",
      body: "docs-site, billing-svc",
      tag: TAG,
    },
    {
      title: "3 waiting in 2 projects",
      body: "docs-site, billing-svc",
      tag: TAG,
    },
  ]);
  writeFileSync(
    join(proofDir, "6.2-burst.json"),
    `${JSON.stringify(raised, null, 2)}\n`
  );

  await page.evaluate(() => {
    const newest = window.__notifications.instances.at(-1);
    if (!newest) {
      throw new Error("Missing latest");
    }
    return newest.dispatchEvent(new Event("click"));
  });
  // The list at rest, as it now is: no thread open, nothing held behind "N new".
  await expect(page).not.toHaveURL(/#thread=/u);
  await expect(page.locator("section.ib-pane")).toHaveCount(0);
  await expect(page.locator("[data-inbox-notice]")).toHaveCount(0);
  for await (const sent of inOrder([first, second, third])) {
    await expect(
      page.locator(`.ib-lbody [data-thread-id="${sent.thread_id}"]`)
    ).toBeVisible();
  }
  await shot("6.2-burst-opened-list");
});

test("the Settings switch off raises nothing", async () => {
  const { page } = world;
  await setFront(true, true);
  await setFront(false, false);
  await page.getByRole("button", { name: "Settings" }).click();
  const block = page.locator("[data-settings-notifications]");
  const main = block.getByRole("switch", { name: "Desktop notifications" });
  await main.click();
  await expect(main).toHaveAttribute("aria-checked", "false");
  await expect.poll(() => config().inboxNotifications?.enabled).toBe(false);
  const earlier = await calls();
  const before = earlier.length;
  const codex = await agent("Codex", "codex");
  const off = await codex.send({
    project_path: world.billing,
    body: question(
      "Pause the nightly import?",
      "Stopped: the import job waits on this."
    ),
  });
  await expect
    .poll(async () => {
      const response = await page.request.get(
        `${world.url}api/inbox/threads/${off.thread_id}`
      );
      return response.status();
    })
    .toBe(200);
  await page.waitForTimeout(800);
  const later = await calls();
  expect(later.length).toBe(before);

  // Back on, the next item in that thread notifies: the switch was the only thing holding it.
  await main.click();
  await expect(main).toHaveAttribute("aria-checked", "true");
  await codex.send({
    project_path: world.billing,
    body: question("And keep the weekly one?"),
  });
  await expect
    .poll(async () => {
      const raisedSoFar = await calls();
      return raisedSoFar.length;
    })
    .toBe(before + 1);
  const afterStop = await calls();
  expect(afterStop.at(-1)).toMatchObject({
    title: "billing-svc: Codex stopped on you",
    tag: TAG,
  });
});

test("no page errors along the way", () => {
  expect(world.errors).toEqual([]);
});
