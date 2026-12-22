import { afterAll, afterEach, describe, expect, test } from "bun:test";

import { AnnotationType } from "@plannotator/ui/types";
import {
  resetStorageBackend,
  setStorageBackend,
} from "@plannotator/ui/utils/storage";
/**
 * A markdown restore that fails closed has to say so on screen.
 *
 * The verification (#1509) removes a highlight whose stored positions resolved
 * onto the wrong text, and the text-search rescue can then come up empty — the
 * annotation stays in the panel, still exports, and has nothing highlighted in
 * the document. Until now the only trace was a console warning: the "Unanchored"
 * chip the panel already renders was wired to the HTML surface alone, so a
 * markdown reviewer saw a comment that simply pointed at nothing.
 *
 * Requires DOM (happy-dom) — runs under DOM_TESTS=1.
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

const PLAN = [
  "# Unanchored target",
  "",
  "Alpha paragraph one ends at ALPHAEND.",
  "",
  "Beta paragraph two opens at BETASTART.",
].join("\n");

/** Two comments recovered from a draft. `annDrifted` carries positions that
 *  still resolve — onto the first paragraph — while its quote is nowhere in the
 *  document, which is exactly the fail-closed case: verification rejects the
 *  restore and the text search cannot rescue it. `annLive` is an ordinary
 *  comment whose quote is present, so the same pass anchors it. */
const DRAFT = {
  annotations: [
    {
      id: "annDrifted",
      blockId: "",
      startOffset: 0,
      endOffset: 34,
      type: AnnotationType.COMMENT,
      text: "this line no longer exists",
      originalText: "A sentence removed in an earlier revision.",
      createdA: 1,
      startMeta: { parentTagName: "P", parentIndex: 0, textOffset: 0 },
      endMeta: { parentTagName: "P", parentIndex: 0, textOffset: 5 },
    },
    {
      id: "annLive",
      blockId: "",
      startOffset: 0,
      endOffset: 8,
      type: AnnotationType.COMMENT,
      text: "still fine",
      originalText: "ALPHAEND",
      createdA: 2,
    },
  ],
  globalAttachments: [],
  ts: 1,
};

const fetchForPlan = (plan: Record<string, unknown>): typeof fetch =>
  stubFetchFn(
    (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1]
    ) => {
      const rawUrl = input instanceof Request ? input.url : String(input);
      if (rawUrl.startsWith("https://api.github.com/")) {
        return new Response(null, { status: 404 });
      }
      const url = new URL(rawUrl, "http://localhost");
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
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
        if (method === "GET") {
          return Response.json(DRAFT);
        }
        return Response.json({ ok: true });
      }
      return Response.json({});
    },
    originalFetch
  );

let root: Root | null = null;
let host: HTMLElement | null = null;

const settle = async (ms = 0): Promise<void> => {
  await act(async () => {
    await Bun.sleep(ms);
  });
};

/** Highlight repaints are deferred behind a `setTimeout(…, 100)`. */
const settleRepaint = async (): Promise<void> => {
  await repeat(6, async () => {
    await settle(60);
  });
};

const mount = async (): Promise<void> => {
  setStorageBackend(memoryBackend);
  seedAnnouncementsSeen();
  globalThis.fetch = fetchForPlan({
    plan: PLAN,
    origin: "claude-code",
    mode: "annotate",
    filePath: "/tmp/unanchored.md",
    sharingEnabled: false,
    serverConfig: {},
  });
  // SAFETY: the App only uses EventSource's constructor, handlers, and close.
  globalThis.EventSource = SilentEventSource;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(() => {
    root?.render(<App />);
  });
  await repeat(20, async () => {
    await settle();
  });
};

const findButton = (label: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === label
  );

const chipCount = (): number =>
  document.querySelectorAll("[data-annotation-unanchored]").length;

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

describe.if(hasDom)("markdown unanchored chip", () => {
  test("marks only the comment the restore could not anchor", async () => {
    await mount();
    expect(chipCount()).toBe(0);

    const restore = findButton("Restore");
    if (!restore) {
      throw new Error("Draft recovery dialog did not offer Restore");
    }
    await act(() => {
      restore.click();
    });
    await settleRepaint();

    // Both comments are listed; exactly one of them is chipped.
    expect(document.body.textContent).toContain("this line no longer exists");
    expect(document.body.textContent).toContain("still fine");
    expect(chipCount()).toBe(1);
    // Deliberate copy pin: the chip's word is the whole signal.
    expect(
      document.querySelector("[data-annotation-unanchored]")?.textContent
    ).toContain("Unanchored");
    // The comment that did anchor is painted and unchipped.
    expect(
      document.querySelector(
        '[data-bind-id="annLive"], [data-highlight-id="annLive"]'
      )
    ).not.toBeNull();
  });
});
