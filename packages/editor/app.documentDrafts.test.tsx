import { afterAll, afterEach, describe, expect, test } from "bun:test";

import { AnnotationType } from "@plannotator/ui/types";
import {
  resetStorageBackend,
  setStorageBackend,
} from "@plannotator/ui/utils/storage";
/**
 * A linked document's saved comments come back when it is opened
 * (per-document draft copies, hooks/use-document-drafts.ts).
 *
 * Requires DOM (happy-dom) — runs under DOM_TESTS=1.
 */
import type { StorageBackend } from "@plannotator/ui/utils/storage";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { repeat, act } from "./testing/async";
import { stubFetchFn, SilentEventSource } from "./testing/helpers";
import { rows, stringValue, jsonObject } from "./testing/values";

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

const ROOT_PATH = "/tmp/docdrafts/index.md";
const LINKED_PATH = "/tmp/docdrafts/other.md";

const SAVED_COMMENT = {
  id: "saved-on-other",
  blockId: "",
  startOffset: 0,
  endOffset: 10,
  type: AnnotationType.COMMENT,
  text: "SAVED_COMMENT_SENTINEL",
  originalText: "Other body",
  createdA: 1,
};

/** A comment on the ROOT document, recovered from the session draft. */
const ROOT_COMMENT = {
  id: "root-comment",
  blockId: "",
  startOffset: 0,
  endOffset: 3,
  type: AnnotationType.COMMENT,
  text: "ROOT_COMMENT_SENTINEL",
  originalText: "See",
  createdA: 1,
};

interface Recorded {
  method: string;
  path: string;
  search: string;
  body?: string | undefined;
}
const requests: Recorded[] = [];

/** What GET /api/draft/document answers in the current test. */
let documentCopy: { status: number; body: unknown } = {
  status: 200,
  body: { found: true, annotations: [SAVED_COMMENT], globalAttachments: [] },
};

const fakeFetch: typeof fetch = stubFetchFn(
  (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    if (rawUrl.startsWith("https://api.github.com/")) {
      return new Response(null, { status: 404 });
    }
    const url = new URL(rawUrl, "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    requests.push({
      method,
      path: url.pathname,
      search: url.search,
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    if (url.pathname === "/api/plan") {
      return Response.json({
        plan: "# Index\n\nSee [the other doc](other.md) for details.\n",
        origin: "claude-code",
        mode: "annotate",
        filePath: ROOT_PATH,
        documentDrafts: true,
        sharingEnabled: false,
        serverConfig: {},
      });
    }
    if (url.pathname === "/api/doc") {
      return Response.json({
        markdown: "# Other\n\nOther body text.\n",
        filepath: LINKED_PATH,
        renderAs: "markdown",
      });
    }
    if (url.pathname === "/api/draft/document" && method === "GET") {
      return Response.json(documentCopy.body, { status: documentCopy.status });
    }
    if (url.pathname === "/api/draft" && method === "GET") {
      return Response.json({
        annotations: [ROOT_COMMENT],
        globalAttachments: [],
        draftGeneration: 1,
        ts: 1,
      });
    }
    if (url.pathname === "/api/archive/plans") {
      return Response.json({ plans: [] });
    }
    if (url.pathname === "/api/ai/capabilities") {
      return Response.json({ available: false, providers: [] });
    }
    return Response.json({ ok: true });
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

const mount = async (): Promise<void> => {
  setStorageBackend(memoryBackend);
  seedAnnouncementsSeen();
  globalThis.fetch = fakeFetch;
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
  requests.length = 0;
  resetStorageBackend();
});

afterAll(() => {
  resetStorageBackend();
});

const findButton = (label: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === label
  );

/** Restore the root's comment from the session draft, then open the linked document. */
const restoreRootThenOpenLinked = async (): Promise<number> => {
  await mount();
  const restore = findButton("Restore");
  if (!restore) {
    throw new Error("Draft recovery dialog did not offer Restore");
  }
  await act(() => {
    restore.click();
  });
  await repeat(6, async () => {
    await settle(60);
  });
  const link = [...document.querySelectorAll("a")].find((a) =>
    a.textContent?.includes("the other doc")
  );
  if (!link) {
    throw new Error("linked document link not rendered");
  }
  const before = requests.length;
  await act(() => {
    link.click();
  });
  // Past the 500ms debounce of both draft writers.
  await repeat(14, async () => {
    await settle(60);
  });
  return before;
};

const documentWrites = (since = 0) =>
  requests
    .slice(since)
    .filter((r) => r.path === "/api/draft/document" && r.method === "POST")
    .map((r) => ({
      documents: rows(jsonObject(r.body ?? "{}").documents).map((doc) => ({
        path: stringValue(doc.path),
        annotations: rows(doc.annotations).map((a) => ({
          id: stringValue(a.id),
        })),
      })),
    }));

describe.if(hasDom)("per-document draft copies", () => {
  test("opening a linked document merges its saved comments in, and the session draft stays the root's", async () => {
    documentCopy = {
      status: 200,
      body: {
        found: true,
        annotations: [SAVED_COMMENT],
        globalAttachments: [],
      },
    };
    const since = await restoreRootThenOpenLinked();

    const read = requests.find(
      (r) => r.path === "/api/draft/document" && r.method === "GET"
    );
    expect(read?.search).toContain(encodeURIComponent(LINKED_PATH));
    // The saved comment is now the open document's (listed in the panel).
    expect(document.body.textContent).toContain("SAVED_COMMENT_SENTINEL");

    // While the linked document is open, the session draft still carries the
    // ROOT's comment and never the linked document's.
    const sessionSaves = requests
      .slice(since)
      .filter((r) => r.path === "/api/draft" && r.method === "POST");
    expect(sessionSaves.length).toBeGreaterThan(0);
    for (const save of sessionSaves) {
      expect(save.body ?? "").toContain("ROOT_COMMENT_SENTINEL");
      expect(save.body ?? "").not.toContain("SAVED_COMMENT_SENTINEL");
    }
    // The merged copy is never written back empty (or at all: it is unchanged).
    for (const write of documentWrites()) {
      for (const doc of write.documents) {
        if (doc.path === LINKED_PATH) {
          expect(doc.annotations.length).toBeGreaterThan(0);
        }
      }
    }
  });

  test("a change on the open linked document is written to its path copy", async () => {
    documentCopy = {
      status: 200,
      body: {
        found: true,
        annotations: [SAVED_COMMENT],
        globalAttachments: [],
      },
    };
    await restoreRootThenOpenLinked();
    const before = requests.length;

    const remove = document.querySelector<HTMLButtonElement>(
      'button[title="Delete annotation"]'
    );
    if (!remove) {
      throw new Error("merged comment has no Delete control");
    }
    await act(() => {
      remove.click();
    });
    await repeat(12, async () => {
      await settle(60);
    });

    const writes = documentWrites(before)
      .flatMap((w) => w.documents)
      .filter((d) => d.path === LINKED_PATH);
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.at(-1)?.annotations).toEqual([]);
  });

  test("comments on a document the server keeps no copy for ride the session draft", async () => {
    // An Obsidian vault document, or a symlink alias of the root: 403.
    documentCopy = { status: 403, body: { error: "Path not allowed" } };
    await mount();
    const link = [...document.querySelectorAll("a")].find((a) =>
      a.textContent?.includes("the other doc")
    );
    if (!link) {
      throw new Error("linked document link not rendered");
    }
    await act(() => {
      link.click();
    });
    await repeat(6, async () => {
      await settle(60);
    });
    // Restoring while the linked document is open puts the comment on it.
    const restore = findButton("Restore");
    if (!restore) {
      throw new Error("Draft recovery dialog did not offer Restore");
    }
    await act(() => {
      restore.click();
    });
    await repeat(14, async () => {
      await settle(60);
    });

    const sessionSaves = requests.filter(
      (r) => r.path === "/api/draft" && r.method === "POST"
    );
    expect(sessionSaves.at(-1)?.body ?? "").toContain("ROOT_COMMENT_SENTINEL");
    expect(documentWrites()).toEqual([]);
  });
});
