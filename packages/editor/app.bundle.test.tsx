import { afterAll, afterEach, describe, expect, test } from "bun:test";

import { AnnotationType } from "@plannotator/ui/types";
import {
  resetStorageBackend,
  setStorageBackend,
} from "@plannotator/ui/utils/storage";
/**
 * A review of several files (annotate-bundle) in the editor: the first file
 * opens by itself, the switcher and the file list follow the given order
 * (never sorted), Next moves to the following file, and one Send Feedback
 * carries one section per file in bundle order with each comment once.
 *
 * Requires DOM (happy-dom) — runs under DOM_TESTS=1.
 */
import type { StorageBackend } from "@plannotator/ui/utils/storage";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { hasText } from "./has-text";
import { sortedCopy } from "./sorted-copy";
import { act } from "./testing/async";
import { SilentEventSource, must, stubFetchFn } from "./testing/helpers";
import { rows, stringValue, editorViewFor, jsonObject } from "./testing/values";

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

const ROOT = "/tmp/bundle-review";
// Given in this order on purpose: sorted by name, alpha would come first.
const BETA = `${ROOT}/docs/beta.md`;
const ALPHA = `${ROOT}/alpha.md`;
const TEXT: Record<string, string> = {
  [BETA]: "# Beta\n\nBeta body text.\n",
  [ALPHA]: "# Alpha\n\nAlpha body text.\n",
};

/** A saved comment on each file, merged in when the file opens. */
const savedComment = (path: string) => ({
  id: `saved-${path.endsWith("beta.md") ? "beta" : "alpha"}`,
  blockId: "",
  startOffset: 0,
  endOffset: 4,
  type: AnnotationType.COMMENT,
  text: path.endsWith("beta.md")
    ? "BETA_COMMENT_SENTINEL"
    : "ALPHA_COMMENT_SENTINEL",
  originalText: path.endsWith("beta.md") ? "Beta" : "Alpha",
  createdA: 1,
});

interface Recorded {
  method: string;
  path: string;
  search: URLSearchParams;
  body?: string | undefined;
}
const requests: Recorded[] = [];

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
      search: url.searchParams,
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    if (url.pathname === "/api/plan") {
      return Response.json({
        plan: "",
        origin: "claude-code",
        mode: "annotate-bundle",
        bundle: [
          { path: BETA, renderAs: "markdown" },
          { path: ALPHA, renderAs: "markdown" },
        ],
        filePath: ROOT,
        projectRoot: ROOT,
        documentDrafts: true,
        sharingEnabled: false,
        serverConfig: {},
      });
    }
    if (url.pathname === "/api/doc") {
      const path = url.searchParams.get("path") ?? "";
      return Response.json({
        markdown: TEXT[path] ?? "",
        filepath: path,
        renderAs: "markdown",
      });
    }
    if (url.pathname === "/api/draft/document" && method === "GET") {
      const path = url.searchParams.get("path") ?? "";
      return Response.json({
        found: true,
        annotations: [savedComment(path)],
        globalAttachments: [],
      });
    }
    if (url.pathname === "/api/draft" && method === "GET") {
      return Response.json({ found: false }, { status: 404 });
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

const waitFor = async (check: () => boolean, label: string): Promise<void> => {
  const poll = async (attempt: number): Promise<void> => {
    if (attempt === 60) {
      throw new Error(`timed out waiting for ${label}`);
    }
    if (check()) {
      return;
    }
    await settle(25);
    await poll(attempt + 1);
  };
  await poll(0);
};

const switcherText = () =>
  document.querySelector("[data-bundle-switcher]")?.textContent ?? "";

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
  await waitFor(
    () => switcherText().includes("1 of 2"),
    "the first file to open"
  );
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

const docRequests = () =>
  requests
    .filter((r) => r.path === "/api/doc")
    .map((r) => r.search.get("path"));

// --- Edit Mode against a real annotate server -------------------------------
//
// The capability comes from the server (`sourceSave` on /api/doc), so these
// tests run the real Bun annotate server in bundle mode over temp files, as a
// child process (testing/annotate-bundle-server.ts) under a temp
// PLANNOTATOR_DATA_DIR, and route the page's requests to it.

interface RealBundle {
  dir: string;
  first: string;
  second: string;
  stop: () => Promise<void>;
}

const startRealBundle = async (): Promise<RealBundle> => {
  const { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } =
    await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { default: path } = await import("node:path");
  const dir = realpathSync(
    mkdtempSync(path.join(tmpdir(), "plannotator-bundle-edit-"))
  );
  mkdirSync(path.join(dir, "work/docs"), { recursive: true });
  const first = path.join(dir, "work/docs/first.md");
  const second = path.join(dir, "work/second.md");
  writeFileSync(first, "# First\n\nFirst body text.\n");
  writeFileSync(second, "# Second\n\nSecond body text.\n");
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (
      value !== undefined &&
      !key.startsWith("PLANNOTATOR_") &&
      key !== "DOM_TESTS"
    ) {
      env[key] = value;
    }
  }
  env.PLANNOTATOR_DATA_DIR = path.join(dir, "data");
  env.PLANNOTATOR_REMOTE = "0";
  env.PLANNOTATOR_AI = "disabled";
  env.PLANNOTATOR_FEEDBACK_HISTORY = "0";
  const child = Bun.spawn(
    [
      process.execPath,
      path.join(import.meta.dir, "testing/annotate-bundle-server.ts"),
      path.join(dir, "work"),
      first,
      second,
    ],
    { env, stdout: "pipe", stderr: "inherit" }
  );
  const reader = child.stdout.getReader();
  let buffered = "";
  const readLine = async (): Promise<void> => {
    if (buffered.includes("\n")) {
      return;
    }
    const { value, done } = await reader.read();
    if (done) {
      throw new Error("the annotate server exited before it was ready");
    }
    buffered += new TextDecoder().decode(value);
    await readLine();
  };
  await readLine();
  reader.releaseLock();
  const server = {
    url: stringValue(jsonObject(buffered.slice(0, buffered.indexOf("\n"))).url),
  };
  globalThis.fetch = stubFetchFn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = input instanceof Request ? input.url : String(input);
      if (rawUrl.startsWith("https://")) {
        return new Response(null, { status: 404 });
      }
      const url = new URL(rawUrl, "http://localhost");
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" ? init.body : undefined;
      requests.push({
        method,
        path: url.pathname,
        search: url.searchParams,
        body,
      });
      // Bun's own fetch: happy-dom replaces the global one.
      const answer = await Bun.fetch(
        `${server.url}${url.pathname}${url.search}`,
        {
          method,
          ...(hasText(body)
            ? { headers: { "Content-Type": "application/json" }, body }
            : {}),
        }
      );
      return new Response(await answer.text(), {
        status: answer.status,
        headers: {
          "Content-Type":
            answer.headers.get("Content-Type") ?? "application/json",
        },
      });
    }
  );
  return {
    dir,
    first,
    second,
    stop: async () => {
      child.kill("SIGTERM");
      await child.exited;
      rmSync(dir, { recursive: true, force: true });
    },
  };
};

const mountAgainstRealServer = async (): Promise<void> => {
  setStorageBackend(memoryBackend);
  seedAnnouncementsSeen();
  // SAFETY: the App only uses EventSource's constructor, handlers, and close.
  globalThis.EventSource = SilentEventSource;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(() => {
    root?.render(<App />);
  });
  await waitFor(
    () => switcherText().includes("1 of 2"),
    "the first file to open"
  );
};

const findButton = (label: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === label
  );

/** The Save control carries a width-reserving "Saving" ghost span in front of its live label. */
const saveButton = (): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find((button) =>
    button.textContent?.startsWith("Saving")
  );

/** The mounted CodeMirror view, from its DOM back-reference (see app.editModeShortcut.test.tsx). */
const editorView = (): {
  state: { doc: { toString: () => string } };
  dispatch: (spec: unknown) => void;
} => {
  const content = document.querySelector<HTMLElement>(".cm-editor .cm-content");
  if (!content) {
    throw new Error("CodeMirror content DOM did not render");
  }
  const view = editorViewFor(content);
  return view;
};

describe.if(hasDom)("annotate bundle Edit Mode", () => {
  let bundle: RealBundle | null = null;

  afterEach(async () => {
    if (root) {
      await act(() => root?.unmount());
    }
    root = null;
    await bundle?.stop();
    bundle = null;
  });

  test("Edit Mode is offered on a bundle file and saves back to that file", async () => {
    bundle = await startRealBundle();
    const { readFileSync } = await import("node:fs");
    await mountAgainstRealServer();

    await waitFor(
      () => !!findButton("Edit"),
      "Edit Mode to be offered on the first file"
    );
    await act(() => {
      must(findButton("Edit")).click();
    });
    await waitFor(() => !!document.querySelector(".cm-editor"), "the editor");

    const view = editorView();
    await act(() => {
      view.dispatch({
        changes: {
          from: view.state.doc.toString().trimEnd().length,
          insert: " Edited.",
        },
      });
    });
    await waitFor(
      () =>
        saveButton()?.textContent?.includes("Save") === true &&
        !(saveButton()?.disabled === true),
      "the Save control"
    );
    await act(() => {
      must(saveButton()).click();
    });
    await waitFor(
      () => readFileSync(must(bundle).first, "utf-8").includes("Edited."),
      "the save to reach the file"
    );
    expect(readFileSync(bundle.first, "utf-8")).toBe(
      "# First\n\nFirst body text. Edited.\n"
    );
    expect(readFileSync(bundle.second, "utf-8")).toBe(
      "# Second\n\nSecond body text.\n"
    );
    const saveRequest = requests.find((r) => r.path === "/api/source/save");
    expect(jsonObject(saveRequest?.body ?? "{}").path).toBe(bundle.first);
  });

  test("its switcher sibling is editable too", async () => {
    bundle = await startRealBundle();
    await mountAgainstRealServer();
    await act(() => {
      must(
        document.querySelector<HTMLButtonElement>('[aria-label="Next file"]')
      ).click();
    });
    await waitFor(() => switcherText().includes("2 of 2"), "the second file");
    await waitFor(
      () => !!findButton("Edit"),
      "Edit Mode to be offered on the second file"
    );
  });
});

describe.if(hasDom)("annotate bundle", () => {
  test("the first file opens by itself; the switcher and the file list keep the given order", async () => {
    await mount();
    expect(docRequests()[0]).toBe(BETA);
    expect(switcherText()).toContain("beta.md");
    expect(
      document
        .querySelector('[aria-label="Previous file"]')
        ?.hasAttribute("disabled")
    ).toBe(true);

    // The Files tab lists exactly the bundle, unsorted (beta before alpha),
    // labelled relative to the files' common directory.
    const items = [
      ...document.querySelectorAll<HTMLElement>(".file-tree-item"),
    ].map((el) => el.getAttribute("title"));
    expect(items).toEqual(["docs/beta.md", "alpha.md"]);
    // The bundle's directory is never walked as a folder.
    expect(requests.some((r) => r.path === "/api/reference/files")).toBe(false);
    // A bundle file has no in-document Close pill (it led to the folder's
    // empty "choose a file" state); the switcher moves between the files.
    const closePills = [...document.querySelectorAll("button")].filter(
      (button) =>
        button.textContent?.trim() === "Close" &&
        button.className.includes("text-[9px]")
    );
    expect(closePills).toHaveLength(0);
  });

  test("Next opens the following file, and one Send Feedback has one section per file in bundle order", async () => {
    await mount();
    await act(() => {
      must(
        document.querySelector<HTMLButtonElement>('[aria-label="Next file"]')
      ).click();
    });
    await waitFor(() => switcherText().includes("2 of 2"), "the second file");
    expect(switcherText()).toContain("alpha.md");
    expect(docRequests()).toContain(ALPHA);
    // Both files' saved comments are in the session now.
    await waitFor(
      () =>
        document
          .querySelector("[data-decision-primary]")
          ?.textContent?.includes("Send Feedback") === true,
      "Send Feedback"
    );

    await act(() => {
      must(
        document.querySelector<HTMLButtonElement>("[data-decision-primary]")
      ).click();
    });
    await waitFor(
      () => requests.some((r) => r.path === "/api/feedback"),
      "the decision"
    );
    const parsed = jsonObject(
      must(requests.find((r) => r.path === "/api/feedback")).body ?? "{}"
    );
    const body = {
      feedback: stringValue(parsed.feedback),
      annotations: rows(parsed.annotations),
    };

    // One section per file, in the order given (beta, then alpha), each comment once.
    const betaAt = body.feedback.indexOf(`## ${BETA}`);
    const alphaAt = body.feedback.indexOf(`## ${ALPHA}`);
    expect(betaAt).toBeGreaterThan(-1);
    expect(alphaAt).toBeGreaterThan(betaAt);
    expect(body.feedback.split("BETA_COMMENT_SENTINEL")).toHaveLength(2);
    expect(body.feedback.split("ALPHA_COMMENT_SENTINEL")).toHaveLength(2);
    expect(
      sortedCopy(
        body.annotations.map((a) => [a.id, a.documentPath]),
        (a, b) => stringValue(a[0]).localeCompare(stringValue(b[0]))
      )
    ).toEqual([
      ["saved-alpha", ALPHA],
      ["saved-beta", BETA],
    ]);
  });
});
