import { afterAll, afterEach, describe, expect, test } from "bun:test";

import {
  resetStorageBackend,
  setStorageBackend,
} from "@plannotator/ui/utils/storage";
/**
 * Permission-mode first-run scope (DOM_TESTS=1)
 *
 * The permission mode decides what happens to Claude Code's permissions after
 * a plan is APPROVED, so the one-time chooser belongs to plan review only. It
 * used to fire in every non-goal-setup Claude Code session, which put an
 * unrelated blocking dialog in front of annotate and archive reviewers.
 */
import type { StorageBackend } from "@plannotator/ui/utils/storage";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { repeat, act } from "./testing/async";
import { stubFetchFn, SilentEventSource } from "./testing/helpers";

const hasDom = typeof document !== "undefined";

const appModule = hasDom ? await import("./app") : null;
const App = appModule?.default ?? (() => null);

const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;

// Deliberate copy pin: the dialog's own heading is how this test identifies it.
const DIALOG_HEADING = "New: Permission Mode Preservation";

const memory = new Map<string, string>();
const memoryBackend: StorageBackend = {
  getItem: (key) => memory.get(key) ?? null,
  setItem: (key, value) => {
    memory.set(key, value);
  },
  removeItem: (key) => {
    memory.delete(key);
  },
};

const seedAnnouncementsSeen = (): void => {
  memory.set("plannotator-look-feel-announcement-seen", "2");
  memory.set("plannotator-announce-tui-herdr-seen", "1");
  memory.set("plannotator-vim-mode-announcement-seen", "2");
  memory.set("plannotator-plan-ai-announcement-seen", "1");
};

const fetchForPlan = (plan: Record<string, unknown>): typeof fetch =>
  stubFetchFn((input: Parameters<typeof fetch>[0]) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    if (rawUrl.startsWith("https://api.github.com/")) {
      return new Response(null, { status: 404 });
    }
    const url = new URL(rawUrl, "http://localhost");
    if (url.pathname === "/api/plan") {
      return Response.json(plan);
    }
    if (url.pathname === "/api/archive/plans") {
      return Response.json({ plans: [] });
    }
    if (url.pathname === "/api/ai/capabilities") {
      return Response.json({ available: false, providers: [] });
    }
    if (url.pathname === "/api/draft") {
      return Response.json({ error: "Not found" }, { status: 404 });
    }
    return Response.json({});
  }, originalFetch);

let root: Root | null = null;
let host: HTMLElement | null = null;

const settle = async (): Promise<void> => {
  await act(async () => {
    await Bun.sleep(0);
  });
};

const mount = async (plan: Record<string, unknown>): Promise<void> => {
  setStorageBackend(memoryBackend);
  seedAnnouncementsSeen();
  globalThis.fetch = fetchForPlan(plan);
  // SAFETY: the App only uses EventSource's constructor, handlers, and close.
  globalThis.EventSource = SilentEventSource;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(() => {
    root?.render(<App />);
  });
  await repeat(10, async () => {
    await settle();
  });
};

afterEach(async () => {
  if (root) {
    await act(() => root?.unmount());
  }
  root = null;
  host?.remove();
  host = null;
  globalThis.fetch = originalFetch;
  globalThis.EventSource = originalEventSource;
  if (hasDom) {
    document.body.replaceChildren();
  }
  memory.clear();
  resetStorageBackend();
});

afterAll(() => {
  resetStorageBackend();
});

describe.if(hasDom)("permission mode first-run chooser", () => {
  test("an unconfigured Claude Code plan review still offers it", async () => {
    await mount({
      plan: "# Plan\n\nBody.\n",
      origin: "claude-code",
      sharingEnabled: false,
      serverConfig: {},
    });

    expect(document.body.textContent).toContain(DIALOG_HEADING);
  });

  test("an annotate session never offers it", async () => {
    await mount({
      plan: "# Notes\n\nBody.\n",
      origin: "claude-code",
      mode: "annotate",
      filePath: "/tmp/notes.md",
      sharingEnabled: false,
      serverConfig: {},
    });

    expect(document.body.textContent).not.toContain(DIALOG_HEADING);
  });

  test("an archive session never offers it", async () => {
    await mount({
      plan: "",
      origin: "claude-code",
      mode: "archive",
      archivePlans: [],
      sharingEnabled: false,
      serverConfig: {},
    });

    expect(document.body.textContent).not.toContain(DIALOG_HEADING);
  });
});
