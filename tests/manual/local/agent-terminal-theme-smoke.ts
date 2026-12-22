#!/usr/bin/env bun
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import nodePath from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { inOrder, stepsWhile } from "../../helpers/in-order";
import {
  bodyAs,
  checked,
  hasText,
  isAnything,
  isListOf,
  isNullable,
  isNumber,
  isOptional,
  isRecord,
  isShape,
  isText,
  parseAs,
  required,
} from "../../helpers/values";
import type { Guard } from "../../helpers/values";

type Mode = "dark" | "light";

interface Options {
  all?: boolean;
  mode?: Mode;
  themes?: string[];
  url?: string;
}

interface ThemeInfo {
  id: string;
  modeSupport: string;
}

interface ThemeResult {
  theme: string;
  support: string;
  expected: string;
  actual: string;
  appBg?: string;
  codeBg?: string;
  terminalBg: string;
  luminance: number | null;
  ok: boolean;
  reason: string;
}

type Rgb = readonly [number, number, number];

const isCdpMessage = isShape({
  error: isAnything,
  id: isOptional(isNumber),
  method: isOptional(isText),
  params: isAnything,
  result: isAnything,
});
const isVersion = isShape({ webSocketDebuggerUrl: isText });
const isCreatedTarget = isShape({ targetId: isText });
const isTargets = isListOf(
  isShape({ id: isText, webSocketDebuggerUrl: isOptional(isText) })
);
const isEvaluation = isShape({
  exceptionDetails: isAnything,
  result: isShape({ value: isAnything }),
});
const isSnapshot = isShape({
  appBg: isText,
  codeBg: isText,
  htmlClass: isText,
  shellBg: isText,
  shellVar: isText,
});

class CdpClient {
  private id = 0;
  private readonly pending = new Map<
    number,
    { reject: (error: Error) => void; resolve: (result: unknown) => void }
  >();
  private readonly events = new Map<string, ((params: unknown) => void)[]>();
  private readonly ws: WebSocket;

  constructor(url: string) {
    this.ws = new WebSocket(url);
  }

  async connect(): Promise<void> {
    const opened = Promise.withResolvers<boolean>();
    this.ws.addEventListener(
      "open",
      () => {
        opened.resolve(true);
      },
      {
        once: true,
      }
    );
    this.ws.addEventListener(
      "error",
      () => {
        opened.reject(new Error("Could not open the Chrome websocket"));
      },
      { once: true }
    );
    await opened.promise;
    this.ws.addEventListener("message", (event) => {
      this.receive(String(event.data));
    });
  }

  private receive(data: string): void {
    const message = parseAs(isCdpMessage, data);
    const pending =
      message.id === undefined ? undefined : this.pending.get(message.id);
    if (message.id !== undefined && pending) {
      this.pending.delete(message.id);
      if (isRecord(message.error)) {
        pending.reject(new Error(JSON.stringify(message.error)));
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (hasText(message.method)) {
      const waiters = this.events.get(message.method) ?? [];
      this.events.set(message.method, []);
      for (const resolve of waiters) {
        resolve(message.params);
      }
    }
  }

  async send(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<unknown> {
    this.id += 1;
    const { id } = this;
    const answer = Promise.withResolvers<unknown>();
    this.pending.set(id, answer);
    this.ws.send(JSON.stringify({ id, method, params }));
    return await answer.promise;
  }

  async waitEvent(method: string, timeoutMs = 10_000): Promise<unknown> {
    const event = Promise.withResolvers<unknown>();
    const timer = setTimeout(() => {
      event.reject(new Error(`Timed out waiting for ${method}`));
    }, timeoutMs);
    const waiters = this.events.get(method) ?? [];
    waiters.push((params) => {
      clearTimeout(timer);
      event.resolve(params);
    });
    this.events.set(method, waiters);
    return await event.promise;
  }

  close(): void {
    this.ws.close();
  }
}

const DEFAULT_URL = "http://127.0.0.1:54146/";
const DEFAULT_THEMES = [
  "plannotator",
  "catppuccin",
  "simple",
  "claude-plus",
  "adwaita",
  "andromeeda",
  "rose-pine",
  "tokyo-night",
];

const parseMode = (value: string): Mode => {
  if (value !== "dark" && value !== "light") {
    throw new Error("--mode must be dark or light");
  }
  return value;
};

const parseArgs = (argv: readonly string[]): Options => {
  const parsed: Options = {};
  for (const arg of argv) {
    if (arg === "--all") {
      parsed.all = true;
    } else if (arg.startsWith("--url=")) {
      parsed.url = arg.slice("--url=".length);
    } else if (arg.startsWith("--mode=")) {
      parsed.mode = parseMode(arg.slice("--mode=".length));
    } else if (arg.startsWith("--themes=")) {
      parsed.themes = arg.slice("--themes=".length).split(",");
    }
  }
  return parsed;
};

const readThemeRegistry = (filePath: string): ThemeInfo[] => {
  const source = fs.readFileSync(filePath, "utf-8");
  const pattern =
    /id: ["'](?<id>[^"']+)["'][\s\S]*?modeSupport: ["'](?<modeSupport>[^"']+)["']/gu;
  return [...source.matchAll(pattern)].map((match) => ({
    id: required(match.groups?.id, "theme id"),
    modeSupport: required(match.groups?.modeSupport, "theme mode support"),
  }));
};

const findChrome = (): string | null => {
  if (hasText(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const candidates = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
};

const getFreePort = async (): Promise<number> => {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  server.close();
  await once(server, "close");
  if (typeof address !== "object" || address === null) {
    throw new Error("Could not allocate a port");
  }
  return address.port;
};

const fetchJson = async <T>(guard: Guard<T>, target: string): Promise<T> => {
  const response = await fetch(target);
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}: ${target}`);
  }
  return await bodyAs(guard, response);
};

const waitForJson = async <T>(guard: Guard<T>, target: string): Promise<T> => {
  let lastError: unknown;
  for await (const _attempt of stepsWhile((step) => step < 100)) {
    try {
      return await fetchJson(guard, target);
    } catch (error) {
      lastError = error;
      await delay(100);
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`Timed out waiting for ${target}`);
};

const navigate = async (page: CdpClient, targetUrl: string): Promise<void> => {
  const loaded = page
    .waitEvent("Page.loadEventFired", 15_000)
    .catch(() => null);
  await page.send("Page.navigate", { url: targetUrl });
  await loaded;
};

const reload = async (page: CdpClient): Promise<void> => {
  const loaded = page
    .waitEvent("Page.loadEventFired", 15_000)
    .catch(() => null);
  await page.send("Page.reload", { ignoreCache: true });
  await loaded;
};

const evaluate = async (
  page: CdpClient,
  expression: string
): Promise<unknown> => {
  const evaluation = checked(
    isEvaluation,
    await page.send("Runtime.evaluate", {
      awaitPromise: true,
      expression,
      returnByValue: true,
    })
  );
  const { exceptionDetails } = evaluation;
  if (isRecord(exceptionDetails)) {
    const { text } = exceptionDetails;
    throw new Error(
      isText(text) && hasText(text) ? text : "Runtime.evaluate failed"
    );
  }
  return evaluation.result.value;
};

const waitForSnapshot = async (page: CdpClient) => {
  for await (const _attempt of stepsWhile((step) => step < 30)) {
    const snapshot = checked(
      isNullable(isSnapshot),
      await evaluate(
        page,
        `(() => {
      const root = document.documentElement;
      const aside = document.querySelector('[data-annotate-agent-terminal="true"]');
      const shell = aside?.querySelector('.webtui-shell');
      const shellHost = shell?.parentElement;
      if (!aside || !shellHost) return null;
      const rootStyle = getComputedStyle(root);
      const shellStyle = getComputedStyle(shellHost);
      return {
        htmlClass: root.className,
        appBg: rootStyle.getPropertyValue('--background').trim(),
        codeBg: rootStyle.getPropertyValue('--code-bg').trim(),
        shellVar: shellStyle.getPropertyValue('--webtui-background').trim(),
        shellBg: shellStyle.backgroundColor,
      };
    })()`
      )
    );
    if (snapshot) {
      return snapshot;
    }
    await delay(300);
  }
  return null;
};

const setThemeCookies = async (
  page: CdpClient,
  themeId: string,
  mode: Mode
): Promise<void> => {
  await evaluate(
    page,
    `(() => {
    document.cookie = 'plannotator-theme=${mode}; path=/; max-age=31536000; SameSite=Lax';
    document.cookie = 'plannotator-color-theme=${themeId}; path=/; max-age=31536000; SameSite=Lax';
  })()`
  );
};

const stopAgent = async (page: CdpClient): Promise<void> => {
  await evaluate(
    page,
    `(() => {
    const button = [...document.querySelectorAll('button')]
      .find((candidate) => candidate.textContent.trim().includes('Stop'));
    button?.click();
  })()`
  ).catch(() => null);
  await delay(700);
};

const expectedMode = (mode: Mode, modeSupport: string): Mode => {
  if (modeSupport === "dark-only") {
    return "dark";
  }
  if (modeSupport === "light-only") {
    return "light";
  }
  return mode;
};

const parseRgb = (value: string): Rgb => {
  const channels =
    /rgba?\(\s*(?<red>[\d.]+)(?:,|\s)\s*(?<green>[\d.]+)(?:,|\s)\s*(?<blue>[\d.]+)/iu.exec(
      value
    )?.groups;
  if (!channels) {
    return [0, 0, 0];
  }
  return [Number(channels.red), Number(channels.green), Number(channels.blue)];
};

const linearChannel = (channel: number): number => {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

const relativeLuminance = ([red, green, blue]: Rgb): number =>
  0.2126 * linearChannel(red) +
  0.7152 * linearChannel(green) +
  0.0722 * linearChannel(blue);

const failureReason = (
  actualMode: Mode,
  classMatchesMode: boolean,
  bgMatchesMode: boolean,
  luminance: number
): string => {
  if (!classMatchesMode) {
    return `html class resolved to ${actualMode}`;
  }
  return bgMatchesMode
    ? ""
    : `terminal background is ${luminance < 0.5 ? "dark" : "light"}`;
};

const measureTheme = async ({
  mode,
  modeSupport,
  page,
  themeId,
}: {
  mode: Mode;
  modeSupport: string;
  page: CdpClient;
  themeId: string;
}): Promise<ThemeResult> => {
  await setThemeCookies(page, themeId, mode);
  await reload(page);
  await delay(900);

  const openResult = await evaluate(
    page,
    `(() => {
    if (document.querySelector('[data-annotate-agent-terminal="true"]')) return 'already-open';
    const button = [...document.querySelectorAll('button')]
      .find((candidate) => candidate.title === 'Agent' || candidate.textContent.trim() === 'Agent');
    if (!button) return 'missing-agent-button';
    button.click();
    return 'opened';
  })()`
  );

  await delay(300);
  const startResult = await evaluate(
    page,
    `(() => {
    const button = [...document.querySelectorAll('button')]
      .find((candidate) => candidate.textContent.trim().includes('Start'));
    if (!button) return 'missing-start-button';
    if (button.disabled) return 'start-disabled';
    button.click();
    return 'started';
  })()`
  );

  const snapshot = await waitForSnapshot(page);
  await stopAgent(page);

  const expected = expectedMode(mode, modeSupport);
  if (!snapshot) {
    return {
      actual: "missing",
      expected,
      luminance: null,
      ok: false,
      reason: `terminal did not mount (${String(openResult)}, ${String(startResult)})`,
      support: modeSupport,
      terminalBg: "missing",
      theme: themeId,
    };
  }

  const actualMode = snapshot.htmlClass.includes(" light") ? "light" : "dark";
  const luminance = relativeLuminance(parseRgb(snapshot.shellBg));
  const bgMatchesMode =
    expected === "light" ? luminance >= 0.5 : luminance < 0.5;
  const classMatchesMode = actualMode === expected;

  return {
    actual: actualMode,
    appBg: snapshot.appBg,
    codeBg: snapshot.codeBg,
    expected,
    luminance: Number(luminance.toFixed(3)),
    ok: classMatchesMode && bgMatchesMode,
    reason: failureReason(
      actualMode,
      classMatchesMode,
      bgMatchesMode,
      luminance
    ),
    support: modeSupport,
    terminalBg: snapshot.shellBg,
    theme: themeId,
  };
};

const printResults = (
  url: string,
  requestedMode: Mode,
  results: readonly ThemeResult[]
): void => {
  console.log(`Agent terminal theme smoke`);
  console.log(`URL: ${url}`);
  console.log(`Requested mode: ${requestedMode}`);
  console.log("");
  for (const result of results) {
    const status = result.ok ? "PASS" : "FAIL";
    console.log(
      [
        status.padEnd(4),
        result.theme.padEnd(18),
        `support=${result.support}`.padEnd(18),
        `expected=${result.expected}`.padEnd(15),
        `actual=${result.actual}`.padEnd(13),
        `terminal=${result.terminalBg}`.padEnd(28),
        `lum=${result.luminance ?? "n/a"}`,
        result.reason ? `- ${result.reason}` : "",
      ]
        .filter(Boolean)
        .join("  ")
    );
  }
  const failures = results.filter((result) => !result.ok);
  console.log("");
  console.log(
    `${results.length - failures.length} passed, ${failures.length} failed`
  );
};

const openPage = async (
  browser: CdpClient,
  debuggerOrigin: string
): Promise<CdpClient> => {
  await browser.connect();
  const { targetId } = checked(
    isCreatedTarget,
    await browser.send("Target.createTarget", { url: "about:blank" })
  );
  const targets = await fetchJson(isTargets, `${debuggerOrigin}/json/list`);
  const target = targets.find((item) => item.id === targetId);
  if (!hasText(target?.webSocketDebuggerUrl)) {
    throw new Error("Could not find Chrome target websocket.");
  }
  return new CdpClient(target.webSocketDebuggerUrl);
};

const measureThemes = async (
  page: CdpClient,
  themes: readonly string[],
  themeRegistry: readonly ThemeInfo[],
  mode: Mode
): Promise<ThemeResult[]> => {
  const results: ThemeResult[] = [];
  for await (const themeId of inOrder(themes)) {
    const themeInfo = themeRegistry.find((theme) => theme.id === themeId);
    results.push(
      themeInfo
        ? await measureTheme({
            mode,
            modeSupport: themeInfo.modeSupport,
            page,
            themeId,
          })
        : {
            actual: "unknown",
            expected: "unknown",
            luminance: null,
            ok: false,
            reason: "theme not found in BUILT_IN_THEMES",
            support: "unknown",
            terminalBg: "unknown",
            theme: themeId,
          }
    );
  }
  return results;
};

const args = parseArgs(process.argv.slice(2));
const themeRegistry = readThemeRegistry(
  nodePath.resolve(
    import.meta.dirname,
    "../../..",
    "packages/ui/utils/theme-registry.ts"
  )
);
const url = args.url ?? DEFAULT_URL;
const requestedMode = args.mode ?? "light";
const themes =
  args.all === true
    ? themeRegistry.map((theme) => theme.id)
    : (args.themes ?? DEFAULT_THEMES);

const chromePath = findChrome();
if (!hasText(chromePath)) {
  console.error("Could not find Chrome. Set CHROME_PATH=/path/to/chrome.");
  process.exit(1);
}

const port = await getFreePort();
const profileDir = fs.mkdtempSync(
  nodePath.join(os.tmpdir(), "plannotator-terminal-theme-smoke-")
);
const chrome = spawn(
  chromePath,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=2200,1300",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    "about:blank",
  ],
  { stdio: "ignore" }
);

const debuggerOrigin = `http://127.0.0.1:${port}`;
let browser: CdpClient | undefined;
let page: CdpClient | undefined;
try {
  const version = await waitForJson(
    isVersion,
    `${debuggerOrigin}/json/version`
  );
  browser = new CdpClient(version.webSocketDebuggerUrl);
  page = await openPage(browser, debuggerOrigin);
  await page.connect();
  await page.send("Page.enable");
  await page.send("Runtime.enable");
  await page.send("Emulation.setDeviceMetricsOverride", {
    deviceScaleFactor: 1,
    height: 1300,
    mobile: false,
    width: 2200,
  });

  await navigate(page, url);

  const results = await measureThemes(
    page,
    themes,
    themeRegistry,
    requestedMode
  );
  printResults(url, requestedMode, results);
  process.exitCode = results.some((result) => !result.ok) ? 1 : 0;
} finally {
  page?.close();
  browser?.close();
  chrome.kill("SIGTERM");
  await delay(250);
  fs.rmSync(profileDir, { force: true, recursive: true });
}
