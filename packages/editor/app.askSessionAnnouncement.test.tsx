import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { repeat, forEachSerial, act } from "./testing/async";
import { SilentEventSource, inertMediaListeners } from "./testing/helpers";

const hasDom = typeof document !== "undefined";

const storageModule = hasDom
  ? await import("@plannotator/ui/utils/storage")
  : null;
const appModule = hasDom ? await import("./app") : null;
const App = appModule?.default ?? (() => null);

const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;
const originalMatchMedia = hasDom ? window.matchMedia : undefined;

const ASK_KEY = "plannotator-announce-ask-session-seen";
const TERMINAL_TOOLS_KEY = "plannotator-announce-tui-herdr-seen";
const LOOK_AND_FEEL_KEY = "plannotator-plan-look-choice-resolved";
const PERMISSION_MODE_KEY = "plannotator-permission-mode-configured";
const DIALOG = "[data-ask-session-announcement-dialog]";
const TERMINAL_TOOLS_DIALOG = "[data-terminal-tools-announcement-dialog]";

const memory = new Map<string, string>();
const memoryBackend = {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => {
    memory.set(key, value);
  },
  removeItem: (key: string) => {
    memory.delete(key);
  },
};

interface Session {
  readonly origin: string;
  readonly mode?: "archive";
  /** What /api/ai/capabilities answers. */
  readonly ai: "bridge" | "gone" | "providers" | "off";
}

const sessionBridge = (host: string, status: "ready" | "gone") => ({
  id: "session-bridge",
  name: "session-bridge",
  label: "Ask this session",
  capabilities: {},
  models: [],
  sessionBridge: { host, status, modes: { turn: true, transient: false } },
});
const SDK_PROVIDER = {
  id: "claude-agent-sdk",
  name: "claude-agent-sdk",
  capabilities: {},
  models: [],
};

let decisions: string[] = [];
/** When set, /api/ai/capabilities waits for it before answering. */
let capabilitiesGate: Promise<void> | null = null;
let root: Root | null = null;
let host: HTMLElement | null = null;

const stubFetch = (session: Session): typeof fetch =>
  Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const rawUrl = input instanceof Request ? input.url : String(input);
      if (rawUrl.startsWith("https://")) {
        return new Response(null, { status: 404 });
      }
      const url = new URL(rawUrl, "http://localhost");
      if (url.pathname === "/api/plan") {
        return Response.json({
          plan: "# Session document\n\nA paragraph to review.",
          origin: session.origin,
          sharingEnabled: false,
          serverConfig: {},
          ...(session.mode === "archive"
            ? {
                mode: "archive",
                archivePlans: [
                  {
                    filename: "saved.md",
                    status: "approved",
                    timestamp: "2026-07-31T00:00:00.000Z",
                    title: "Session document",
                  },
                ],
              }
            : {}),
        });
      }
      if (url.pathname === "/api/archive/plans") {
        return Response.json({ plans: [] });
      }
      if (url.pathname === "/api/ai/capabilities") {
        if (capabilitiesGate) {
          await capabilitiesGate;
        }
        if (session.ai === "off") {
          return Response.json({ available: false, providers: [] });
        }
        const getProviders = () => {
          if (session.ai === "bridge") {
            return [sessionBridge(session.origin, "ready")];
          }
          if (session.ai === "gone") {
            return [sessionBridge(session.origin, "gone")];
          }
          return [SDK_PROVIDER];
        };
        const providers = getProviders();
        return Response.json({
          available: true,
          providers,
          defaultProvider: null,
        });
      }
      if (url.pathname === "/api/approve" || url.pathname === "/api/deny") {
        decisions.push(url.pathname);
        return Response.json({ ok: true });
      }
      if (url.pathname === "/api/draft") {
        return Response.json({ error: "Not found" }, { status: 404 });
      }
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect }
  );

const useCompactTouchMedia = (): void => {
  window.matchMedia = (query: string): MediaQueryList => ({
    matches: query.includes("max-width") || query.includes("pointer: coarse"),
    media: query,
    onchange: null,
    ...inertMediaListeners,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
  });
};

const settle = async (): Promise<void> => {
  await act(async () => {
    await Bun.sleep(0);
  });
};

const mountApp = async (session: Session): Promise<void> => {
  globalThis.fetch = stubFetch(session);
  // SAFETY: the App only uses EventSource's constructor, handlers, and close.
  globalThis.EventSource = SilentEventSource;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(() => {
    root?.render(<App />);
  });
  await repeat(
    20,
    async () => {
      await settle();
    },
    () => !document.body.textContent?.includes("Session document")
  );
  // Capabilities land after the plan; give them a few ticks.
  await repeat(10, async () => {
    await settle();
  });
};

const unmountApp = async (): Promise<void> => {
  if (root) {
    await act(() => root?.unmount());
  }
  root = null;
  host?.remove();
  host = null;
  if (hasDom) {
    document.body.replaceChildren();
  }
};

const gotIt = (selector: string): HTMLButtonElement => {
  const button = [
    ...document.querySelectorAll<HTMLButtonElement>(`${selector} button`),
  ].find((candidate) => candidate.textContent?.trim() === "Got it");
  if (!button) {
    throw new Error("Dismiss action did not render");
  }
  return button;
};

/** A browser that has already answered every earlier first-run dialog. */
const seedEarlierChainSeen = (): void => {
  memory.set(LOOK_AND_FEEL_KEY, "true");
  memory.set(PERMISSION_MODE_KEY, "true");
  memory.set(TERMINAL_TOOLS_KEY, "1");
};

describe.if(hasDom)("Ask this session announcement in the plan editor", () => {
  beforeEach(() => {
    memory.clear();
    decisions = [];
    capabilitiesGate = null;
    storageModule?.setStorageBackend(memoryBackend);
  });

  afterEach(async () => {
    await unmountApp();
    globalThis.fetch = originalFetch;
    globalThis.EventSource = originalEventSource;
    if (originalMatchMedia) {
      window.matchMedia = originalMatchMedia;
    }
    storageModule?.resetStorageBackend();
    memory.clear();
  });

  test("a connected Claude Code session sees it once, then never again", async () => {
    seedEarlierChainSeen();
    await mountApp({ origin: "claude-code", ai: "bridge" });

    expect(
      document.querySelector<HTMLElement>(DIALOG)?.dataset.askSessionAgent
    ).toBe("claude-code");
    expect(
      document.querySelector(`${DIALOG} [data-ask-session-status="connected"]`)
    ).not.toBeNull();
    expect(memory.has(ASK_KEY)).toBe(false);

    await act(() => {
      gotIt(DIALOG).click();
    });
    expect(document.querySelector<HTMLElement>(DIALOG)).toBeNull();
    expect(memory.get(ASK_KEY)).toBe("1");

    await unmountApp();
    await mountApp({ origin: "claude-code", ai: "bridge" });
    expect(document.querySelector<HTMLElement>(DIALOG)).toBeNull();
  });

  test("names the connected host", async () => {
    seedEarlierChainSeen();
    await mountApp({ origin: "pi", ai: "bridge" });
    expect(
      document.querySelector<HTMLElement>(DIALOG)?.dataset.askSessionAgent
    ).toBe("pi");
  });

  test("a session that is not connected never sees it and never spends it", async () => {
    // A Claude Code session without the bridge (mod off, remote, older CLI),
    // a bridge whose session is gone, and another host entirely.
    const sessions: Session[] = [
      { origin: "claude-code", ai: "providers" },
      { origin: "pi", ai: "gone" },
      { origin: "codex", ai: "providers" },
    ];
    await forEachSerial(sessions, async (session) => {
      seedEarlierChainSeen();
      await mountApp(session);
      expect(document.querySelector<HTMLElement>(DIALOG)).toBeNull();
      expect(memory.has(ASK_KEY)).toBe(false);
      await unmountApp();
    });
  });

  test("a reader who starts working before the session answers is not interrupted", async () => {
    seedEarlierChainSeen();
    const { promise, resolve: answerCapabilities } =
      Promise.withResolvers<undefined>();
    capabilitiesGate = promise;
    await mountApp({ origin: "claude-code", ai: "bridge" });
    expect(document.querySelector<HTMLElement>(DIALOG)).toBeNull();

    // The reader's first click, and only then the capabilities answer.
    await act(() => {
      document.body.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true })
      );
    });
    await act(() => {
      answerCapabilities(undefined);
    });
    await repeat(10, async () => {
      await settle();
    });

    expect(document.querySelector<HTMLElement>(DIALOG)).toBeNull();
    // Deferred, not spent: a later load may show it.
    expect(memory.has(ASK_KEY)).toBe(false);
  });

  test("with Ask AI turned off it waits for a session that has it", async () => {
    seedEarlierChainSeen();
    await mountApp({ origin: "claude-code", ai: "off" });

    expect(document.querySelector<HTMLElement>(DIALOG)).toBeNull();
    expect(memory.has(ASK_KEY)).toBe(false);
  });

  test("follows the terminal-tools announcement on the next load, never the same one", async () => {
    memory.set(LOOK_AND_FEEL_KEY, "true");
    memory.set(PERMISSION_MODE_KEY, "true");
    await mountApp({ origin: "claude-code", ai: "bridge" });

    // The terminal-tools announcement owns this load.
    expect(document.querySelector(TERMINAL_TOOLS_DIALOG)).not.toBeNull();
    expect(document.querySelector<HTMLElement>(DIALOG)).toBeNull();

    await act(() => {
      gotIt(TERMINAL_TOOLS_DIALOG).click();
    });
    await settle();
    // Not back to back on the same load.
    expect(document.querySelector<HTMLElement>(DIALOG)).toBeNull();
    expect(memory.has(ASK_KEY)).toBe(false);

    await unmountApp();
    await mountApp({ origin: "claude-code", ai: "bridge" });
    expect(document.querySelector(TERMINAL_TOOLS_DIALOG)).toBeNull();
    expect(document.querySelector<HTMLElement>(DIALOG)).not.toBeNull();
  });

  test("defers behind the look-and-feel chooser without spending the announcement", async () => {
    memory.set(TERMINAL_TOOLS_KEY, "1");
    memory.set(PERMISSION_MODE_KEY, "true");
    await mountApp({ origin: "claude-code", ai: "bridge" });

    expect(
      document.querySelector('[aria-labelledby="plan-look-choice-title"]')
    ).not.toBeNull();
    expect(document.querySelector<HTMLElement>(DIALOG)).toBeNull();
    expect(memory.has(ASK_KEY)).toBe(false);
  });

  test("defers behind Claude Code's permission-mode setup without spending the announcement", async () => {
    memory.set(LOOK_AND_FEEL_KEY, "true");
    memory.set(TERMINAL_TOOLS_KEY, "1");
    await mountApp({ origin: "claude-code", ai: "bridge" });

    // The setup flow's heading (a structural landmark, not copy under test).
    expect(document.body.textContent).toContain(
      "New: Permission Mode Preservation"
    );
    expect(document.querySelector<HTMLElement>(DIALOG)).toBeNull();
    expect(memory.has(ASK_KEY)).toBe(false);
  });

  test("stays out of archive browsing and the compact touch shell", async () => {
    seedEarlierChainSeen();
    await mountApp({ origin: "claude-code", ai: "bridge", mode: "archive" });
    expect(document.querySelector<HTMLElement>(DIALOG)).toBeNull();
    await unmountApp();

    useCompactTouchMedia();
    await mountApp({ origin: "claude-code", ai: "bridge" });
    expect(document.querySelector<HTMLElement>(DIALOG)).toBeNull();
    expect(memory.has(ASK_KEY)).toBe(false);
  });

  test("Mod+Enter over the announcement does not decide the plan behind it", async () => {
    seedEarlierChainSeen();
    await mountApp({ origin: "claude-code", ai: "bridge" });
    expect(document.querySelector<HTMLElement>(DIALOG)).not.toBeNull();

    await act(() => {
      gotIt(DIALOG).dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          metaKey: true,
          bubbles: true,
        })
      );
      gotIt(DIALOG).dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          ctrlKey: true,
          bubbles: true,
        })
      );
    });
    await settle();

    expect(decisions).toEqual([]);
    expect(document.querySelector<HTMLElement>(DIALOG)).not.toBeNull();
  });
});
