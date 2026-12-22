/**
 * The Commits view in a jj session (DOM_TESTS=1): the same detour contract
 * git sessions have, over the jj diff family.
 *
 * Regressions each test guards:
 *  - The Commits segment is missing in a jj session (the reported bug: a jj
 *    repo colocated with .git picks the jj provider first, and the view was
 *    gated to `vcsType === 'git'`).
 *  - Entering the view auto-opens the top row as `jj-commit:<id>` — never
 *    git's `commit:<sha>`, which the git provider owns and a jj session's
 *    server rejects — and leaving it to Tree restores the jj diff the
 *    session was on.
 *  - A reload that lands on a jj-commit diff snaps back to the session
 *    default once, exactly like a git commit diff.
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
  requestObject,
  stubFetchFn,
  must,
  act,
} from "./testing/helpers";

// Vite-only virtual module (`?worker&inline`), stubbed like app.panelView.test.tsx.
void mock.module("./worker-pool", () => ({
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));

const hasDom = typeof document !== "undefined";

const appModule = hasDom ? await import("./app") : null;
const App = appModule?.default ?? missingComponent;
const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;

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

const patchFor = (path: string) =>
  [
    `diff --git a/${path} b/${path}`,
    "index 0000001..0000002 100644",
    `--- a/${path}`,
    `+++ b/${path}`,
    "@@ -1 +1 @@",
    "-a",
    "+b",
    "",
  ].join("\n");

const HEAD_ID = "1".repeat(40);
const PARENT_ID = "2".repeat(40);

const JJ_CONTEXT = {
  vcsType: "jj",
  currentBranch: "",
  defaultBranch: "trunk()",
  diffOptions: [
    { id: "jj-current", label: "Current change" },
    { id: "jj-last", label: "Last change" },
    { id: "jj-line", label: "Line of work" },
    { id: "jj-all", label: "All files" },
  ],
  worktrees: [],
};

const COMMITS_PAGE = {
  commits: [
    {
      sha: HEAD_ID,
      shortSha: "kmqzsnwp",
      subject: "wire the parser",
      author: "Rail Test",
      authorEmail: "r@example.invalid",
      committedAt: Date.now(),
      isHead: true,
      isPastBase: false,
    },
    {
      sha: PARENT_ID,
      shortSha: "vvsznypo",
      subject: "base",
      author: "Rail Test",
      authorEmail: "r@example.invalid",
      committedAt: Date.now(),
      isHead: false,
      isPastBase: true,
    },
  ],
  hasMore: false,
  base: "main@origin",
};

let switchRequests: { diffType: string; base?: string }[] = [];

const makeFetch = (initialDiffType: string): typeof fetch => {
  // SAFETY: the app only ever calls fetch(input, init); the double implements
  // that call signature and not `fetch.preconnect`.
  const impl = asyncStub((input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    if (rawUrl.startsWith("https://")) {
      return new Response(null, { status: 404 });
    }
    const url = new URL(rawUrl, "http://localhost");
    if (url.pathname === "/api/diff") {
      return Response.json({
        rawPatch: patchFor("src/current.ts"),
        gitRef: "Current change",
        snapshotId: "snap-1",
        origin: "claude-code",
        diffType: initialDiffType,
        base: "trunk()",
        hideWhitespace: false,
        gitContext: JJ_CONTEXT,
      });
    }
    if (url.pathname === "/api/diff/switch") {
      const payload = requestObject(init?.body);
      if (typeof payload.diffType !== "string") {
        throw new TypeError("Expected diff type");
      }
      const body = {
        diffType: payload.diffType,
        ...(typeof payload.base === "string" ? { base: payload.base } : {}),
      };
      switchRequests.push(body);
      const isCommit = body.diffType.startsWith("jj-commit:");
      return Response.json({
        rawPatch: patchFor(isCommit ? "src/parser.ts" : "src/current.ts"),
        gitRef: isCommit
          ? "Commit kmqzsnwp — wire the parser"
          : "Current change",
        snapshotId: `snap-${switchRequests.length + 1}`,
        diffType: body.diffType,
        base: "trunk()",
        hideWhitespace: false,
        ...(isCommit && {
          commitInfo: {
            sha: HEAD_ID,
            shortSha: "kmqzsnwp",
            subject: "wire the parser",
            body: "",
            author: "Rail Test",
            authorEmail: "r@example.invalid",
            committedAt: Date.now(),
          },
        }),
      });
    }
    if (url.pathname === "/api/commits") {
      return Response.json(COMMITS_PAGE);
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

const panelSegment = (label: string): HTMLButtonElement | undefined => {
  const group = document.querySelector<HTMLElement>(
    'fieldset[aria-label="Panel view"]'
  );
  return [...(group?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (el) => el.textContent?.trim() === label
  );
};

const settle = async (): Promise<void> => {
  await act(async () => {
    await Bun.sleep(0);
  });
};

const waitFor = async (check: () => boolean, what: string): Promise<void> => {
  await repeatWhile(
    60,
    () => !check(),
    async () => {
      await settle();
    }
  );
  if (!check()) {
    throw new Error(`timed out waiting for ${what}`);
  }
};

const seedUnrelatedAnnouncementsSeen = (): void => {
  memory.set("plannotator-plan-look-choice-resolved", "true");
  memory.set("plannotator-announce-tui-herdr-seen", "1");
  memory.set("plannotator-guide-intro-seen", "2");
  memory.set("plannotator-guide-hint-acked", "true");
  memory.set("plannotator-edit-mode-announcement-seen", "3");
  memory.set("plannotator-token-hover-announcement-seen", "1");
  memory.set("plannotator-review-dest-spotlight-seen", "1");
};

const mount = async (initialDiffType = "jj-current"): Promise<void> => {
  setStorageBackend(memoryBackend);
  seedUnrelatedAnnouncementsSeen();
  configStore.loadFromBackend();
  switchRequests = [];
  globalThis.fetch = makeFetch(initialDiffType);
  // SAFETY: the App only uses EventSource's constructor, handlers, and close.
  globalThis.EventSource = StubEventSource;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(() => {
    root?.render(<App />);
  });
  await waitFor(() => !!panelSegment("Tree"), "the panel view toggle");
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
  memory.clear();
  resetStorageBackend();
  if (hasDom) {
    document.body.replaceChildren();
  }
});

afterAll(() => {
  resetStorageBackend();
});

describe.if(hasDom)("Commits view in a jj session", () => {
  test("offers Commits, opens the top row as jj-commit, and restores the jj diff on exit", async () => {
    await mount();
    // jj has no git status sections; the Commits segment is the new one.
    expect(panelSegment("Git status")).toBeUndefined();
    const commits = panelSegment("Commits");
    expect(commits).toBeDefined();

    await act(() => {
      must(commits).click();
    });
    await waitFor(() => switchRequests.length > 0, "the auto-select switch");
    expect(switchRequests[0]?.diffType).toBe(`jj-commit:${HEAD_ID}`);
    // The working copy row carries jj's own badge.
    await waitFor(
      () => document.body.textContent?.includes("wire the parser") ?? false,
      "the rail"
    );
    const badges = [...document.querySelectorAll("span")].map((el) =>
      el.textContent?.trim()
    );
    expect(badges).toContain("@");
    expect(badges).not.toContain("HEAD");

    await act(() => {
      must(panelSegment("Tree")).click();
    });
    await waitFor(() => switchRequests.length > 1, "the restore switch");
    expect(switchRequests[1]?.diffType).toBe("jj-current");
  });

  test("a reload that lands on a jj-commit diff snaps back to the session default", async () => {
    await mount(`jj-commit:${HEAD_ID}`);
    await waitFor(() => switchRequests.length > 0, "the snap-back switch");
    // The persisted default (a git type) is not offered here, so the jj
    // session's first option is where the review resumes.
    expect(switchRequests[0]?.diffType).toBe("jj-current");
  });
});
