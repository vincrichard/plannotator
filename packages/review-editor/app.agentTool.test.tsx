/**
 * The `plannotator` agent tool switch in code review (DOM_TESTS=1): the
 * one-time "turn it on" offer and the Settings row, from the serverConfig on
 * /api/diff. The plan editor's twin is packages/editor/app.agentTool.test.tsx.
 *
 * Regressions guarded: the offer missing from code review on Pi / OpenCode 2
 * or showing where the server reports no tool host; "Yes, turn it on" not posting
 * `{ agentTool: true }` or not retiring the offer; the Settings row missing
 * from code review, or editable under PLANNOTATOR_AGENT_TOOL.
 */
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";

import { configStore } from "@plannotator/ui/config";
import {
  resetStorageBackend,
  setStorageBackend,
} from "@plannotator/ui/utils/storage";
import type { StorageBackend } from "@plannotator/ui/utils/storage";
import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import {
  repeatWhile,
  StubEventSource,
  missingComponent,
  asyncStub,
  requestText,
  stubFetchFn,
  act,
} from "./testing/helpers";

// Vite-only virtual module (`?worker&inline`): stubbed like app.panelView.test.tsx.
void mock.module("./worker-pool", () => ({
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));

const hasDom = typeof document !== "undefined";

const appModule = hasDom ? await import("./app") : null;
const App = appModule?.default ?? missingComponent;
const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;

const AGENT_TOOL_KEY = "plannotator-announce-agent-tool-seen";
const DIALOG = "[data-agent-tool-announcement-dialog]";
const SETTING_ROW = "[data-agent-tool-setting]";

const memory = new Map<string, string>();
const memoryBackend: StorageBackend = {
  getItem: (key) => memory.get(key) ?? null,
  setItem: (key, value) => {
    void memory.set(key, value);
  },
  removeItem: (key) => {
    void memory.delete(key);
  },
};

const PATCH = [
  "diff --git a/src/parse.ts b/src/parse.ts",
  "index 0000001..0000002 100644",
  "--- a/src/parse.ts",
  "+++ b/src/parse.ts",
  "@@ -1 +1 @@",
  "-a",
  "+b",
  "",
].join("\n");

const diffPayload = (
  origin: string,
  agentTool: Record<string, unknown> | undefined
) => ({
  rawPatch: PATCH,
  gitRef: "HEAD",
  snapshotId: "snap-1",
  origin,
  diffType: "uncommitted",
  hideWhitespace: false,
  gitContext: {
    vcsType: "git",
    defaultBranch: "main",
    currentBranch: "feature/parser",
    diffOptions: [{ id: "uncommitted", label: "Uncommitted" }],
  },
  serverConfig: { ...agentTool },
});

let configPosts: unknown[] = [];

const makeFetch = (
  origin: string,
  agentTool: Record<string, unknown> | undefined
): typeof fetch => {
  // SAFETY: the app only ever calls fetch(input, init).
  const impl = asyncStub((input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    if (rawUrl.startsWith("https://")) {
      return new Response(null, { status: 404 });
    }
    const url = new URL(rawUrl, "http://localhost");
    if (url.pathname === "/api/diff") {
      return Response.json(diffPayload(origin, agentTool));
    }
    if (url.pathname === "/api/diff/fresh") {
      return Response.json({ fresh: true });
    }
    if (url.pathname === "/api/review-discussions") {
      return Response.json({
        supported: false,
        available: false,
        snapshotId: "",
        version: 0,
        threads: [],
      });
    }
    if (url.pathname === "/api/config" && init?.method === "POST") {
      configPosts.push(JSON.parse(requestText(init.body)));
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/ai/capabilities") {
      return Response.json({ available: false, providers: [] });
    }
    if (url.pathname === "/api/draft") {
      return Response.json({ error: "Not found" }, { status: 404 });
    }
    return Response.json({});
  });
  return stubFetchFn(impl);
};

let root: Root | null = null;
let host: HTMLElement | null = null;

const settle = async (): Promise<void> => {
  await act(async () => {
    await Bun.sleep(0);
  });
};

/** Retire every earlier one-time announcement, Ask this session included. */
const seedEarlierChainSeen = (): void => {
  memory.set("plannotator-plan-look-choice-resolved", "true");
  memory.set("plannotator-announce-tui-herdr-seen", "1");
  memory.set("plannotator-announce-ask-session-seen", "1");
  memory.set("plannotator-guide-intro-seen", "2");
  memory.set("plannotator-guide-hint-acked", "true");
  memory.set("plannotator-edit-mode-announcement-seen", "3");
  memory.set("plannotator-token-hover-announcement-seen", "1");
  memory.set("plannotator-review-dest-spotlight-seen", "1");
};

const mount = async (
  origin: string,
  agentTool: Record<string, unknown> | undefined
): Promise<void> => {
  setStorageBackend(memoryBackend);
  configStore.loadFromBackend();
  globalThis.fetch = makeFetch(origin, agentTool);
  // SAFETY: the App only uses EventSource's constructor, handlers, and close.
  globalThis.EventSource = StubEventSource;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(() => {
    root?.render(<App />);
  });
  await repeatWhile(
    40,
    () => !document.body.textContent?.includes("parse.ts"),
    async () => {
      await settle();
    }
  );
  await repeatWhile(
    10,
    () => true,
    async () => {
      await settle();
    }
  );
};

const unmount = async (): Promise<void> => {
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

const buttonIn = (selector: string, label: string): HTMLButtonElement => {
  const button = [
    ...document.querySelectorAll<HTMLButtonElement>(`${selector} button`),
  ].find((candidate) => candidate.textContent?.trim() === label);
  if (!button) {
    throw new Error(`"${label}" did not render`);
  }
  return button;
};

const openSettings = async (): Promise<void> => {
  const options = document.querySelector<HTMLButtonElement>(
    'button[aria-label="Options"]'
  );
  if (!options) {
    throw new Error("Options menu did not render");
  }
  await act(() => {
    options.click();
  });
  const item = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === "Settings"
  );
  if (!item) {
    throw new Error("Settings item did not render");
  }
  await act(() => {
    item.click();
  });
  await settle();
};

const PI_OFF = {
  agentTool: false,
  agentToolConfigured: false,
  agentToolHost: "pi",
  agentToolEnabled: false,
};

afterEach(async () => {
  await unmount();
  globalThis.fetch = originalFetch;
  globalThis.EventSource = originalEventSource;
  memory.clear();
  configPosts = [];
  resetStorageBackend();
});

afterAll(() => {
  resetStorageBackend();
});

describe.if(hasDom)("agent tool switch in code review", () => {
  test("Pi with the tool off: the offer turns it on and the Settings row follows", async () => {
    seedEarlierChainSeen();
    await mount("pi", PI_OFF);
    expect(
      document.querySelector<HTMLElement>(DIALOG)?.dataset.agentToolHost
    ).toBe("pi");

    await act(() => {
      buttonIn(DIALOG, "Yes, turn it on").click();
    });
    await settle();
    expect(configPosts).toEqual([{ agentTool: true }]);
    expect(memory.get(AGENT_TOOL_KEY)).toBe("1");

    await act(() => {
      buttonIn(DIALOG, "Done").click();
    });
    expect(document.querySelector<HTMLElement>(DIALOG)).toBeNull();

    await openSettings();
    expect(
      document
        .querySelector(`${SETTING_ROW} button[role="switch"]`)
        ?.getAttribute("aria-checked")
    ).toBe("true");
  });

  test("no offer and no row where the server reports no tool host", async () => {
    seedEarlierChainSeen();
    await mount("opencode", undefined);
    expect(document.querySelector<HTMLElement>(DIALOG)).toBeNull();
    expect(memory.has(AGENT_TOOL_KEY)).toBe(false);
    await openSettings();
    expect(
      document.querySelectorAll("nav.hidden button").length
    ).toBeGreaterThan(0);
    expect(document.querySelector(SETTING_ROW)).toBeNull();
  });

  test("the Settings row is locked under PLANNOTATOR_AGENT_TOOL, and there is no offer", async () => {
    seedEarlierChainSeen();
    await mount("pi", { ...PI_OFF, agentToolEnv: false });
    expect(document.querySelector<HTMLElement>(DIALOG)).toBeNull();
    await openSettings();
    const toggle = document.querySelector<HTMLButtonElement>(
      `${SETTING_ROW} button[role="switch"]`
    );
    expect(toggle?.disabled).toBe(true);
    expect(document.querySelector(SETTING_ROW)?.textContent).toContain(
      "PLANNOTATOR_AGENT_TOOL"
    );
  });
});
