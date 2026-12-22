import { afterAll, afterEach, describe, expect, test } from "bun:test";

import { AnnotationType } from "@plannotator/ui/types";
import {
  resetStorageBackend,
  setStorageBackend,
} from "@plannotator/ui/utils/storage";
/**
 * Editing a word the reviewer did not annotate must not cost them every
 * cross-block highlight.
 *
 * `applyEditedDocument` re-anchors annotations against the new parse by looking
 * for a block whose content CONTAINS the quote — which no single block ever
 * does for a quote spanning two of them — so every cross-block annotation has
 * its stored positions stripped on every edit-mode commit, whether or not the
 * edit touched it. Text search is then the only path left, and until block
 * boundaries were normalized on both sides it could not bridge one either: a
 * one-word edit in an unannotated list item silently unpainted every
 * cross-block comment and toasted "n annotations no longer match the text".
 *
 * Mounts the real App so the edit session, the remap and the repaint are the
 * shipped ones.
 *
 * Requires DOM (happy-dom) — runs under DOM_TESTS=1.
 */
import type { StorageBackend } from "@plannotator/ui/utils/storage";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { repeat, act } from "./testing/async";
import { stubFetchFn, SilentEventSource } from "./testing/helpers";
import { editorViewFor } from "./testing/values";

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
  "# Edit mode target",
  "",
  "Alpha paragraph one ends at ALPHAEND.",
  "",
  "Beta paragraph two opens at BETASTART.",
  "",
  "- First list item about logging behaviour",
  "- Second list item about retry",
].join("\n");

const CROSS_BLOCK_QUOTE =
  "Alpha paragraph one ends at ALPHAEND.\n\nBeta paragraph two opens at BETASTART.";

/** A recovered draft holding one comment that spans the two paragraphs. The
 *  positions are absent on purpose: that is the state an edit-mode commit
 *  leaves every cross-block annotation in, so the restore path under test is
 *  the text search either way. */
const DRAFT = {
  annotations: [
    {
      id: "annCrossBlock",
      blockId: "",
      startOffset: 0,
      endOffset: CROSS_BLOCK_QUOTE.length,
      type: AnnotationType.COMMENT,
      text: "these two paragraphs disagree",
      originalText: CROSS_BLOCK_QUOTE,
      createdA: 1,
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

/** The App defers every highlight repaint behind a `setTimeout(…, 100)`, so a
 *  run of zero-delay macrotasks is not enough to see one land. */
const settleRepaint = async (): Promise<void> => {
  await repeat(6, async () => {
    await settle(60);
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
  await repeat(20, async () => {
    await settle();
  });
};

const findButton = (label: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === label
  );

/** Everything painted for one annotation, in document order. */
const paintedText = (id: string): string =>
  [
    ...document.querySelectorAll<HTMLElement>(
      `[data-bind-id="${id}"], [data-highlight-id="${id}"]`
    ),
  ]
    .map((el) => el.textContent ?? "")
    .join("");

const pressModE = (target: EventTarget): void => {
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "e",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    })
  );
};

/** CodeMirror's EditorView, via the DOM back-reference EditorView.findFromDOM
 *  reads (@codemirror/view is not a dependency of this package). */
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

describe.if(hasDom)("edit mode and cross-block highlights", () => {
  test("a word edited outside every annotated span keeps them painted", async () => {
    await mount({
      plan: PLAN,
      origin: "claude-code",
      mode: "annotate",
      filePath: "/tmp/edit-cross-block.md",
      sharingEnabled: false,
      serverConfig: {},
    });

    const restore = findButton("Restore");
    if (!restore) {
      throw new Error("Draft recovery dialog did not offer Restore");
    }
    await act(() => {
      restore.click();
    });
    await settleRepaint();

    expect(paintedText("annCrossBlock")).toContain("ALPHAEND");
    expect(paintedText("annCrossBlock")).toContain("BETASTART");

    await act(() => {
      pressModE(document.body);
    });
    const view = editorView();
    const source = view.state.doc.toString();
    const at = source.indexOf("logging");
    expect(at).toBeGreaterThan(-1);
    await act(() => {
      view.dispatch({
        changes: { from: at, to: at + "logging".length, insert: "tracing" },
      });
    });
    await repeat(10, async () => {
      await settle();
    });

    const content = document.querySelector<HTMLElement>(
      ".cm-editor .cm-content"
    );
    if (!content) {
      throw new Error("CodeMirror content DOM went away mid-session");
    }
    await act(() => {
      pressModE(content);
    });
    await settleRepaint();

    // The edit landed, and the untouched comment is still painted over both
    // paragraphs rather than listed in the panel with no highlight.
    expect(document.body.textContent).toContain("tracing behaviour");
    expect(paintedText("annCrossBlock")).toContain("ALPHAEND");
    expect(paintedText("annCrossBlock")).toContain("BETASTART");
  });
});
