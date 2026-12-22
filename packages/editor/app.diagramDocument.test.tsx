/**
 * Whole-file diagram sources in the annotate surface (DOM-gated).
 *
 * `plannotator annotate flow.mmd` serves the file's RAW text with
 * `renderAs: "mermaid"`. The document surface must then be the diagram engine's
 * block — the same one a ```mermaid fence produces — and NOT the markdown
 * parse of that text (which would render "flowchart TD / A[Start] --> B" as
 * paragraphs). The `.dot` case is the Graphviz half of the same contract.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";

import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { repeat, act } from "./testing/async";
import {
  markAnnouncementsSeen,
  stubFetchFn,
  SilentEventSource,
} from "./testing/helpers";

const hasDom = typeof document !== "undefined";

if (hasDom) {
  markAnnouncementsSeen();
}

const appModule = hasDom ? await import("./app") : null;
const App = appModule?.default ?? (() => null);
const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;

const MERMAID = "flowchart TD\n  A[Start] --> B{Choice}\n  B --> C[Done]\n";
const DOT = "digraph G {\n  a -> b;\n}\n";

let root: Root | null = null;
let host: HTMLElement | null = null;

const planFetch = (plan: Record<string, unknown>): typeof fetch =>
  stubFetchFn((input: Parameters<typeof fetch>[0]) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    if (rawUrl.startsWith("https://api.github.com/")) {
      return new Response(null, { status: 404 });
    }
    const url = new URL(rawUrl, "http://localhost");
    if (url.pathname === "/api/plan") {
      return Response.json(plan);
    }
    if (url.pathname === "/api/ai/capabilities") {
      return Response.json({ available: false, providers: [] });
    }
    if (url.pathname === "/api/draft") {
      return Response.json({ error: "Not found" }, { status: 404 });
    }
    return Response.json({});
  }, originalFetch);

const settle = async (): Promise<void> => {
  await act(async () => {
    await Bun.sleep(0);
  });
};

const mount = async (plan: Record<string, unknown>): Promise<void> => {
  globalThis.fetch = planFetch(plan);
  // SAFETY: the App only uses EventSource's constructor, handlers, and close.
  globalThis.EventSource = SilentEventSource;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(() => {
    root?.render(<App />);
  });
  await repeat(
    30,
    async () => {
      await settle();
    },
    () => !document.querySelector("[data-diagram-block]")
  );
};

const diagramBlock = (): HTMLElement | null =>
  document.querySelector<HTMLElement>("[data-diagram-block]");

const describeDom = hasDom ? describe : describe.skip;

describeDom("annotate: whole-file diagram sources", () => {
  afterEach(async () => {
    await act(() => {
      root?.unmount();
    });
    root = null;
    host?.remove();
    host = null;
    globalThis.fetch = originalFetch;
    globalThis.EventSource = originalEventSource;
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
    globalThis.EventSource = originalEventSource;
  });

  test("a .mmd session renders the Mermaid engine's block, carrying the file's raw source", async () => {
    await mount({
      plan: MERMAID,
      origin: "claude-code",
      mode: "annotate",
      filePath: "/tmp/flow.mmd",
      renderAs: "mermaid",
      sharingEnabled: false,
      serverConfig: {},
    });

    const block = diagramBlock();
    expect(block).not.toBeNull();
    expect(block?.dataset.diagramBlock).toBe("mermaid");
    // The source travels intact to the engine (rendered here as the pending
    // fence, since Mermaid itself does not run under happy-dom).
    expect(host?.textContent).toContain("A[Start] --> B{Choice}");
  });

  test("a .dot session renders the Graphviz engine's block", async () => {
    await mount({
      plan: DOT,
      origin: "claude-code",
      mode: "annotate",
      filePath: "/tmp/graph.dot",
      renderAs: "graphviz",
      sharingEnabled: false,
      serverConfig: {},
    });
    expect(diagramBlock()?.dataset.diagramBlock).toBe("graphviz");
  });

  test("the same text with renderAs markdown is NOT a diagram (the regression this replaces)", async () => {
    await mount({
      plan: MERMAID,
      origin: "claude-code",
      mode: "annotate",
      filePath: "/tmp/flow.txt",
      renderAs: "markdown",
      sharingEnabled: false,
      serverConfig: {},
    });
    // Give the diagram path the same number of ticks before concluding absence.
    await repeat(10, async () => {
      await settle();
    });
    expect(diagramBlock()).toBeNull();
  });
});
