/**
 * Light and dark in the Inbox (owner's request, 2026-10-12): a toggle at the
 * far right of the sidebar's Settings row flips what is shown, the rest of the
 * row still opens Settings, and Settings' Theme row goes back to matching the
 * system. The whole window (InboxApp) over a REAL Inbox server in a temp data
 * dir (tests/helpers/inbox-dom-server.ts), so the choice is proved where it is
 * kept: the `plannotator-theme` cookie and config.json `theme`, the value plan
 * review reads.
 *
 * Every test sets its own start: the cookie and the store (configStore.init,
 * which never writes to the server), config.json on disk (the server reads it
 * on every request), the OS preference, and the Inbox's once-per-page
 * adoption of config.json (resetInboxThemeForTests). No test depends on
 * another's end state.
 *
 * The root's mode is the `light` class on <html> (ThemeProvider's
 * applyThemeClasses); dark is its absence.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from the test.yml DOM list.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { settle, until } from "./testing/act";
import {
  NoDom,
  SilentEventSource,
  bodyText,
  findAs,
  hasDom,
  isObject,
  isUnknown,
  mediaAnswers,
  must,
  optional,
  parseJson,
  parseObject,
  readGlobal,
  setGlobal,
  setPageUrl,
  shapeOf,
  stubFetch,
  urlOf,
} from "./testing/helpers";
import { askInbox, bootInbox } from "./testing/inbox-process";
import type { InboxProcess } from "./testing/inbox-process";

const appModule = hasDom ? await import("./app") : null;
const InboxApp = appModule?.InboxApp ?? NoDom;
const themeModule = hasDom ? await import("./theme") : null;
const settingsModule = hasDom
  ? await import("@plannotator/ui/config/settings")
  : null;
const configModule = hasDom ? await import("@plannotator/ui/config") : null;

interface Theme {
  mode?: "light" | "dark" | "system";
  light?: string;
  dark?: string;
}

let inbox: InboxProcess<unknown> | null = null;
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedEventSource: unknown;
let savedMatchMedia: typeof window.matchMedia;
/** What this computer prefers, as the stubbed `matchMedia` answers it. */
let osLight = false;
let reducedMotion = false;
/** While set, the window's settings read waits for it (a page whose first read has not answered yet). */
let settingsGate: Promise<undefined> | null = null;

const loopback = async (target: string, method = "GET", body?: string) =>
  await askInbox(must(inbox).port, target, method, body);

const configPath = () => path.join(must(inbox).dataDir, "config.json");

/** config.json `theme` on disk, the value plan review reads. */
const themeOnDisk = (): Theme | undefined => {
  if (!existsSync(configPath())) {
    return undefined;
  }
  const { theme } = parseJson(
    readFileSync(configPath(), "utf-8"),
    shapeOf<{ theme: Theme | undefined }>({ theme: optional(isObject) })
  );
  return theme;
};

/** Put config.json `theme` on disk as another Plannotator window would, keeping the file's other keys. */
const writeThemeOnDisk = (theme: Theme | undefined) => {
  const current = existsSync(configPath())
    ? parseObject(readFileSync(configPath(), "utf-8"))
    : {};
  if (theme) {
    current.theme = theme;
  } else {
    delete current.theme;
  }
  writeFileSync(configPath(), JSON.stringify(current, null, 2));
};

/**
 * The page's own start: the cookie and the store say `mode` with the default
 * palettes (written through init, which never posts to the server), and the
 * Inbox has not read its settings yet.
 */
const startPage = (mode: "light" | "dark" | "system") => {
  must(themeModule).resetInboxThemeForTests();
  must(configModule).configStore.init({
    theme: { mode, light: "plannotator", dark: "plannotator" },
  });
};

beforeAll(async () => {
  if (!hasDom) {
    return;
  }
  // A page on localhost, as the Inbox is served: about:blank keeps no readable cookies.
  setPageUrl("http://localhost:4000/");
  inbox = await bootInbox({ name: "theme", world: isUnknown });
});

afterAll(async () => {
  if (!hasDom) {
    return;
  }
  await inbox?.stop();
  inbox = null;
});

beforeEach(() => {
  if (!hasDom) {
    return;
  }
  osLight = false;
  reducedMotion = false;
  settingsGate = null;
  savedFetch = globalThis.fetch;
  globalThis.fetch = stubFetch(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = urlOf(input);
      const method = init?.method ?? "GET";
      if (
        target === "/api/inbox/settings" &&
        method === "GET" &&
        settingsGate
      ) {
        await settingsGate;
      }
      const answer = await loopback(target, method, bodyText(init));
      return new Response(answer.text, {
        status: answer.status,
        headers: { "Content-Type": "application/json" },
      });
    }
  );
  savedEventSource = readGlobal("EventSource");
  setGlobal("EventSource", SilentEventSource);
  savedMatchMedia = window.matchMedia;
  window.matchMedia = mediaAnswers((query) => {
    if (query.includes("prefers-color-scheme: light")) {
      return osLight;
    }
    return query.includes("prefers-reduced-motion: reduce") && reducedMotion;
  });
  window.location.hash = "";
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
  setGlobal("EventSource", savedEventSource);
  window.matchMedia = savedMatchMedia;
});

const renderApp = async (hash = "") => {
  window.location.hash = hash;
  host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(must(host));
    root.render(<InboxApp />);
  });
  await settle();
  return host;
};

/** A reload: the window torn down and drawn again from what was kept. */
const reload = async (hash = "") => {
  act(() => root?.unmount());
  host?.remove();
  return await renderApp(hash);
};

const shownLight = () => document.documentElement.classList.contains("light");
const toggle = (el: ParentNode) =>
  findAs(el, ".ib-setrow .ib-theme-tg", HTMLButtonElement);
const settingsRow = (el: ParentNode) =>
  findAs(el, ".ib-setrow .ib-nav", HTMLButtonElement);

test.skipIf(!hasDom)(
  "a theme chosen in plan review (config.json) is the one the Inbox opens on",
  async () => {
    startPage("system");
    writeThemeOnDisk({ mode: "light" });
    const el = await renderApp();
    await until(shownLight, "the light theme from config.json");
    expect(toggle(el).getAttribute("aria-label")).toBe("Switch to dark mode");
  }
);

test.skipIf(!hasDom)(
  "the toggle flips light and dark, keeps the choice across a reload and never opens Settings; the row does",
  async () => {
    startPage("dark");
    writeThemeOnDisk(undefined);
    reducedMotion = true;
    const el = await renderApp();
    expect(shownLight()).toBe(false);
    expect(toggle(el).getAttribute("aria-label")).toBe("Switch to light mode");

    act(() => {
      toggle(el).click();
    });
    expect(shownLight()).toBe(true);
    // Under reduced motion the switch lands without the colour crossfade.
    expect(
      document.documentElement.classList.contains("ib-theme-instant")
    ).toBe(true);
    expect(toggle(el).getAttribute("aria-label")).toBe("Switch to dark mode");
    expect(window.location.hash).toBe("");
    expect(el.querySelector('[aria-label="Settings"]')).toBeNull();
    // Kept where plan review reads it: the cookie at once, config.json after the store's write-back.
    expect(must(settingsModule).readThemePairCookies()?.mode).toBe("light");
    await until(
      () => themeOnDisk()?.mode === "light",
      "config.json to say light"
    );

    const again = await reload();
    expect(shownLight()).toBe(true);
    act(() => {
      toggle(again).click();
    });
    expect(shownLight()).toBe(false);
    expect(window.location.hash).toBe("");
    await until(
      () => themeOnDisk()?.mode === "dark",
      "config.json to say dark"
    );

    act(() => {
      settingsRow(again).click();
    });
    await until(
      () => window.location.hash === "#settings",
      "the Settings page"
    );
    expect(again.querySelector('[aria-label="Settings"]')).not.toBeNull();
  }
);

test.skipIf(!hasDom)(
  "Settings' Match system goes back to following this computer",
  async () => {
    startPage("dark");
    writeThemeOnDisk({ mode: "dark" });
    osLight = true;
    const el = await renderApp("#settings");
    await until(
      () => el.querySelector('[data-settings-theme="dark"]') !== null,
      "the Appearance block on Dark"
    );
    expect(shownLight()).toBe(false);

    const system = must(
      [
        ...el.querySelectorAll<HTMLInputElement>(
          '[data-settings-theme] input[type="radio"]'
        ),
      ].find((r) => r.value === "system")
    );
    act(() => {
      system.click();
    });
    // This computer prefers light, so light it is, and the choice is "system", not light.
    expect(shownLight()).toBe(true);
    expect(
      el.querySelector<HTMLElement>("[data-settings-theme]")?.dataset
        .settingsTheme
    ).toBe("system");
    expect(must(settingsModule).readThemePairCookies()?.mode).toBe("system");
    await until(
      () => themeOnDisk()?.mode === "system",
      "config.json to say system"
    );
  }
);

test.skipIf(!hasDom)(
  "a tab opened before a palette changed in plan review flips the mode only, never writing its old palettes back",
  async () => {
    startPage("dark");
    writeThemeOnDisk({
      mode: "dark",
      light: "plannotator",
      dark: "plannotator",
    });
    const el = await renderApp();
    await settle();
    expect(shownLight()).toBe(false);
    // Meanwhile, in plan review, the person picks palettes; this tab still holds the old pair.
    writeThemeOnDisk({ mode: "dark", light: "adwaita", dark: "tokyo-night" });

    act(() => {
      toggle(el).click();
    });
    expect(shownLight()).toBe(true);
    await until(
      () => themeOnDisk()?.mode === "light",
      "config.json to say light"
    );
    expect(themeOnDisk()).toEqual({
      mode: "light",
      light: "adwaita",
      dark: "tokyo-night",
    });
  }
);

test.skipIf(!hasDom)(
  "a click before the first settings read wins over config.json",
  async () => {
    startPage("light");
    writeThemeOnDisk({ mode: "light", light: "adwaita", dark: "tokyo-night" });
    const { promise, resolve: release } = Promise.withResolvers<undefined>();
    settingsGate = promise;
    const el = await renderApp();
    expect(shownLight()).toBe(true);

    act(() => {
      toggle(el).click();
    });
    expect(shownLight()).toBe(false);
    // The settings read answers only now, still saying light: the click stands.
    release();
    await settle();
    expect(shownLight()).toBe(false);
    await until(
      () => themeOnDisk()?.mode === "dark",
      "config.json to say dark"
    );
    // The page had no palettes of its own to speak of (cookie defaults), and wrote none.
    expect(themeOnDisk()).toEqual({
      mode: "dark",
      light: "adwaita",
      dark: "tokyo-night",
    });
    expect(shownLight()).toBe(false);
  }
);
