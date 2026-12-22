import { afterAll, afterEach, describe, expect, test } from "bun:test";

import {
  resetStorageBackend,
  setStorageBackend,
} from "@plannotator/ui/utils/storage";
/**
 * Compact navigator "jump to heading" (DOM_TESTS=1)
 *
 * The compact navigator renders the SAME TableOfContents as the desktop rail,
 * and that component resolves its scroll target from ScrollViewportContext.
 * When the overlay rendered outside App's ScrollViewportProvider the context
 * was null, so every heading tap silently did nothing. This mounts the real
 * app in the compact touch shell and pins that a TOC activation still scrolls
 * the viewport.
 */
import type { StorageBackend } from "@plannotator/ui/utils/storage";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { repeat, act } from "./testing/async";
import {
  stubFetchFn,
  SilentEventSource,
  inertMediaListeners,
} from "./testing/helpers";

const findTrigger = () =>
  document.querySelector<HTMLElement>("#pn-compact-plan-navigator-trigger");

const hasDom = typeof document !== "undefined";

const appModule = hasDom ? await import("./app") : null;
const App = appModule?.default ?? (() => null);

const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;
const originalMatchMedia = hasDom ? window.matchMedia : undefined;
const originalScrollTo = hasDom ? window.scrollTo : undefined;

const PLAN =
  "# Alpha section\n\nFirst body paragraph.\n\n## Beta section\n\nSecond body paragraph.\n";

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

// SAFETY: implements the MediaQueryList surface the shell hooks consume.
// Coarse-pointer matches put the app in its compact touch layout.
const coarseMatchMedia = (query: string): MediaQueryList => ({
  matches: query.includes("pointer: coarse"),
  media: query,
  onchange: null,
  ...inertMediaListeners,
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => true,
});

const planFetch: typeof fetch = stubFetchFn(
  (input: Parameters<typeof fetch>[0]) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    if (rawUrl.startsWith("https://api.github.com/")) {
      return new Response(null, { status: 404 });
    }
    const url = new URL(rawUrl, "http://localhost");
    if (url.pathname === "/api/plan") {
      return Response.json({
        plan: PLAN,
        origin: "codex",
        sharingEnabled: false,
        serverConfig: {},
      });
    }
    if (url.pathname === "/api/ai/capabilities") {
      return Response.json({ available: false, providers: [] });
    }
    if (url.pathname === "/api/draft") {
      return Response.json({ error: "Not found" }, { status: 404 });
    }
    return Response.json({});
  },
  originalFetch
);

let root: Root | null = null;
let host: HTMLElement | null = null;

const settle = async (): Promise<void> => {
  await act(async () => {
    await Bun.sleep(0);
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
    if (originalMatchMedia) {
      window.matchMedia = originalMatchMedia;
    }
    if (originalScrollTo) {
      window.scrollTo = originalScrollTo;
    }
    document.body.replaceChildren();
  }
  memory.clear();
  resetStorageBackend();
});

afterAll(() => {
  resetStorageBackend();
});

describe.if(hasDom)("compact navigator table of contents", () => {
  test("a heading activation scrolls the document viewport", async () => {
    setStorageBackend(memoryBackend);
    seedAnnouncementsSeen();
    window.matchMedia = coarseMatchMedia;
    globalThis.fetch = planFetch;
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
      () => !findTrigger()
    );
    const trigger = findTrigger();
    if (!trigger) {
      throw new Error("compact navigator trigger never rendered");
    }

    await act(() => {
      trigger?.click();
    });
    await settle();

    const tocButton = [
      ...document.querySelectorAll<HTMLButtonElement>(
        'nav[aria-label="Table of contents"] button'
      ),
    ].find((button) => button.textContent?.includes("Beta section"));
    if (!tocButton) {
      throw new Error("compact navigator did not render the plan's headings");
    }

    // The heading has to exist in the document under the overlay, otherwise the
    // no-op being guarded against would be indistinguishable from a miss.
    expect(document.querySelector("[data-block-id]")).not.toBeNull();

    const scrollCalls: unknown[] = [];
    window.scrollTo = (...args: unknown[]) => {
      scrollCalls.push(args);
    };

    await act(() => {
      tocButton.click();
    });

    expect(scrollCalls.length).toBeGreaterThan(0);
  });
});
