import { afterEach, describe, expect, test } from "bun:test";

import type { SourceSaveCapability } from "@plannotator/core/source-save";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { repeat, act } from "./testing/async";
import {
  markAnnouncementsSeen,
  SilentEventSource,
  inertMediaListeners,
} from "./testing/helpers";

const hasDom = typeof document !== "undefined";

if (hasDom) {
  markAnnouncementsSeen();
}

const storageModule = hasDom
  ? await import("@plannotator/ui/utils/storage")
  : null;
const fileTreeModule = hasDom
  ? await import("@plannotator/ui/hooks/use-file-browser")
  : null;
const appModule = hasDom ? await import("./app") : null;
const App = appModule?.default ?? (() => null);
const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;
const originalMatchMedia = hasDom ? window.matchMedia : undefined;

interface PlanResponse {
  readonly plan: string;
  readonly origin: "codex";
  readonly mode: "archive" | "annotate" | "annotate-folder";
  readonly filePath?: string;
  readonly sourceSave?: SourceSaveCapability;
  readonly gate?: boolean;
  readonly projectRoot?: string;
  readonly archivePlans?: readonly [
    {
      readonly filename: string;
      readonly status: "approved";
      readonly timestamp: string;
      readonly title: string;
    },
  ];
  readonly sharingEnabled: false;
  readonly serverConfig: Record<string, never>;
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let requestedRoutes: string[] = [];
let aiCapabilitiesAvailable = false;
let documentLoadGate: Promise<void> | null = null;

const noteSettings = new Map<string, string>();

const configureNotesApps = (): void => {
  storageModule?.setStorageBackend({
    getItem: (key) => noteSettings.get(key) ?? null,
    setItem: (key, value) => {
      noteSettings.set(key, value);
    },
    removeItem: (key) => {
      noteSettings.delete(key);
    },
  });
  noteSettings.set("plannotator-obsidian-enabled", "true");
  noteSettings.set("plannotator-obsidian-vault", "TestVault");
  noteSettings.set("plannotator-bear-enabled", "true");
  noteSettings.set("plannotator-octarine-enabled", "true");
  noteSettings.set("plannotator-octarine-workspace", "TestWorkspace");
  noteSettings.set("plannotator-default-notes-app", "obsidian");
};

const useCompactTouchMedia = (): void => {
  if (!hasDom) {
    return;
  }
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

const useSingleFileTree = (): void => {
  fileTreeModule?.setFileTreeBackend({
    loadTree: async () =>
      await Promise.resolve(
        Response.json({
          tree: [{ name: "alpha.md", path: "alpha.md", type: "file" }],
        })
      ),
    loadVaultTree: async () =>
      await Promise.resolve(
        Response.json({ error: "Unavailable" }, { status: 404 })
      ),
    watchTrees: () => {},
  });
};

const findButton = (label: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === label
  );

const findButtonContaining = (label: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find((button) =>
    button.textContent?.includes(label)
  );

const responseFor = (planResponse: PlanResponse): typeof fetch =>
  Object.assign(
    async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1]
    ) => {
      const rawUrl = input instanceof Request ? input.url : String(input);
      const method =
        input instanceof Request ? input.method : (init?.method ?? "GET");
      if (rawUrl.startsWith("https://api.github.com/")) {
        return new Response(null, { status: 404 });
      }

      const url = new URL(rawUrl, "http://localhost");
      requestedRoutes.push(`${method} ${url.pathname}`);
      if (url.pathname === "/api/plan") {
        return Response.json(planResponse);
      }
      if (url.pathname === "/api/archive/plans") {
        return Response.json({ plans: planResponse.archivePlans ?? [] });
      }
      if (url.pathname === "/api/archive/plan") {
        return Response.json({
          markdown: planResponse.plan,
          filepath: "saved.md",
        });
      }
      if (url.pathname === "/api/ai/capabilities") {
        return Response.json(
          aiCapabilitiesAvailable
            ? {
                available: true,
                defaultProvider: "codex",
                providers: [{ id: "codex", name: "Codex", models: [] }],
              }
            : { available: false, providers: [] }
        );
      }
      if (url.pathname === "/api/open-in/apps") {
        return Response.json({
          available: true,
          apps: [
            {
              id: "reveal",
              label: "Finder",
              kind: "file-manager",
              icon: "finder",
            },
          ],
        });
      }
      if (url.pathname === "/api/draft") {
        return Response.json({ error: "Not found" }, { status: 404 });
      }
      if (url.pathname === "/api/doc") {
        await documentLoadGate;
        const filepath = url.searchParams.get("path");
        return Response.json({
          markdown: "# Selected file\n\nLoaded from the compact navigator.",
          filepath,
          renderAs: "markdown",
        });
      }
      if (url.pathname === "/api/save-notes") {
        return Response.json({
          results: {
            obsidian: { success: true },
            bear: { success: true },
            octarine: { success: true },
          },
        });
      }
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect }
  );

const mountApp = async (planResponse: PlanResponse): Promise<void> => {
  requestedRoutes = [];
  globalThis.fetch = responseFor(planResponse);
  // SAFETY: the App only uses EventSource's constructor, handlers, and close;
  // this test double implements those browser-facing members without I/O.
  globalThis.EventSource = SilentEventSource;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(() => {
    root?.render(<App />);
  });

  const expectedTitle =
    /^#\s+(?<title>.+)$/mu.exec(planResponse.plan)?.[1] ?? planResponse.plan;
  await repeat(
    20,
    async () => {
      await act(async () => {
        await Bun.sleep(0);
      });
    },
    () => !document.body.textContent?.includes(expectedTitle)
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
  if (hasDom && originalMatchMedia) {
    window.matchMedia = originalMatchMedia;
  }
  noteSettings.clear();
  aiCapabilitiesAvailable = false;
  documentLoadGate = null;
  storageModule?.resetStorageBackend();
  fileTreeModule?.resetFileTreeBackend();
  if (hasDom) {
    document.body.replaceChildren();
  }
});

describe.if(hasDom)("App document permissions", () => {
  test("standalone archive renders Markdown without mutation entry points", async () => {
    configureNotesApps();
    await mountApp({
      plan: "# Archived document\n\n```typescript\nconst archived = true;\n```",
      origin: "codex",
      mode: "archive",
      archivePlans: [
        {
          filename: "saved.md",
          status: "approved",
          timestamp: "2026-07-31T00:00:00.000Z",
          title: "Archived document",
        },
      ],
      sharingEnabled: false,
      serverConfig: {},
    });

    expect(document.body.textContent).toContain("Archived document");
    expect(
      document.querySelector('button[title="Add global comment"]')
    ).toBeNull();
    expect(document.querySelector('button[title="Attachments"]')).toBeNull();

    const codeBlock = document
      .querySelector<HTMLElement>("pre")
      ?.closest<HTMLElement>("[data-block-id]");
    const code = codeBlock?.querySelector("code");
    if (!codeBlock || !code) {
      throw new Error("Archived fenced code block did not render");
    }
    // Text, NOT innerHTML: `applyHighlight` writes plain text first and swaps in
    // Shiki markup once the grammar attaches, so the fence's MARKUP legitimately
    // changes on its own schedule and an innerHTML comparison races that swap.
    // What this test is actually asserting is that the click/hover opened no
    // mutation entry point, which is exactly what the text plus the absence of an
    // annotation `<mark>` says (a code-block annotation is one whole-fence
    // `<mark data-bind-id>`, per code-block-mark.ts).
    const renderedCodeText = code.textContent;
    await act(() => {
      codeBlock.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      codeBlock.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(document.querySelector(".annotation-toolbar")).toBeNull();
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.querySelector("[data-quick-label-picker]")).toBeNull();
    expect(code.querySelector("mark")).toBeNull();
    expect(code.textContent).toBe(renderedCodeText);

    const optionsButton = document.querySelector<HTMLButtonElement>(
      'button[title="Options"]'
    );
    if (!optionsButton) {
      throw new Error("Options menu trigger did not render");
    }
    await act(() => {
      optionsButton.click();
    });
    expect(findButton("Save to Obsidian")).toBeUndefined();
    expect(findButton("Save to Bear")).toBeUndefined();
    expect(findButton("Save to Octarine")).toBeUndefined();

    await act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "s",
          metaKey: true,
        })
      );
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "s",
          ctrlKey: true,
        })
      );
    });
    expect(requestedRoutes).not.toContain("POST /api/save-notes");

    await act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          metaKey: true,
        })
      );
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          ctrlKey: true,
        })
      );
    });
    expect(requestedRoutes).not.toContain("POST /api/approve");
    expect(requestedRoutes).not.toContain("POST /api/deny");

    const exportButton = findButton("Export");
    if (!exportButton) {
      throw new Error("Export menu item did not render");
    }
    await act(() => {
      exportButton.click();
    });
    expect(findButton("Notes")).toBeUndefined();
  });

  test("normal annotate remains writable", async () => {
    configureNotesApps();
    await mountApp({
      plan: "# Writable document",
      origin: "codex",
      mode: "annotate",
      filePath: "/tmp/writable.md",
      sharingEnabled: false,
      serverConfig: {},
    });

    expect(document.body.textContent).toContain("Writable document");
    expect(
      document.querySelector("[data-pn-compact-plan-completion]")
    ).toBeNull();
    expect(
      document.querySelector('button[title="Add global comment"]')
    ).not.toBeNull();
    expect(
      document.querySelector('button[title="Attachments"]')
    ).not.toBeNull();

    const optionsButton = document.querySelector<HTMLButtonElement>(
      'button[title="Options"]'
    );
    if (!optionsButton) {
      throw new Error("Options menu trigger did not render");
    }
    await act(() => {
      optionsButton.click();
    });
    expect(findButton("Save to Obsidian")).not.toBeUndefined();
    expect(findButton("Save to Bear")).not.toBeUndefined();
    expect(findButton("Save to Octarine")).not.toBeUndefined();

    requestedRoutes = [];
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "s",
          metaKey: true,
        })
      );
      await Bun.sleep(0);
    });
    expect(requestedRoutes).toContain("POST /api/save-notes");
  });

  test("compact touch presents a reading-first file surface without mutating desktop preferences", async () => {
    configureNotesApps();
    noteSettings.set("plannotator-input-method", "pinpoint");
    aiCapabilitiesAvailable = true;
    useCompactTouchMedia();
    await mountApp({
      plan: "# Mobile document\n\nA paragraph to annotate and edit.",
      origin: "codex",
      mode: "annotate",
      filePath: "/repo/docs/mobile.md",
      sourceSave: {
        enabled: true,
        kind: "local-text-file",
        scope: "single-file",
        path: "/repo/docs/mobile.md",
        basename: "mobile.md",
        language: "markdown",
        hash: "sha256:mobile",
        mtimeMs: 1000,
        size: 52,
        eol: "lf",
      },
      gate: true,
      sharingEnabled: false,
      serverConfig: {},
    });

    expect(
      document.querySelector("[data-pn-compact-document-title]")?.textContent
    ).toBe("mobile.md");
    expect(
      document.querySelector("[data-pn-compact-annotate-entry]")?.textContent
    ).toContain("Pinpoint");
    for (const label of [
      "Wide",
      "Focus",
      "Edit",
      "Markup",
      "Comment",
      "Redline",
      "Label",
    ]) {
      expect(findButton(label)).toBeUndefined();
    }

    const annotateEntry = document.querySelector<HTMLButtonElement>(
      "[data-pn-compact-annotate-entry]"
    );
    if (!annotateEntry) {
      throw new Error("Compact annotation entry did not render");
    }
    await act(() => {
      annotateEntry.click();
    });
    expect(findButtonContaining("Select text")).not.toBeUndefined();
    expect(findButtonContaining("Pinpoint")).not.toBeUndefined();

    await act(() => findButtonContaining("Select text")?.click());
    expect(
      document.querySelector("[data-pn-compact-annotate-entry]")?.textContent
    ).toContain("Select text");
    expect(noteSettings.get("plannotator-input-method")).toBe("pinpoint");

    const optionsButton = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Options"]'
    );
    if (!optionsButton) {
      throw new Error("Options menu trigger did not render");
    }
    await act(() => {
      optionsButton.click();
    });
    await repeat(
      20,
      async () => {
        await act(async () => {
          await Bun.sleep(0);
        });
      },
      () => !findButtonContaining("Ask AI")
    );
    expect(findButtonContaining("Annotations")).not.toBeUndefined();
    expect(findButtonContaining("Ask AI")).not.toBeUndefined();
    expect(findButtonContaining("Review and finish")).not.toBeUndefined();
    expect(findButton("Close session")).toBeUndefined();
    expect(findButton("Approve")).toBeUndefined();
    expect(findButtonContaining("Edit document")).not.toBeUndefined();

    await act(() => findButtonContaining("Annotations")?.click());
    expect(
      document
        .querySelector('[data-pn-compact-plan-stage="true"]')
        ?.getAttribute("aria-label")
    ).toBe("Annotations");
    expect(document.body.textContent).toContain("No annotations yet");
    const closeAnnotations = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Close Annotations"]'
    );
    if (!closeAnnotations) {
      throw new Error("Compact Annotations close control did not render");
    }
    await act(() => {
      closeAnnotations.click();
    });
    expect(
      document.querySelector('[data-pn-compact-plan-stage="true"]')
    ).toBeNull();

    await act(() => {
      optionsButton.click();
    });
    await act(() => findButtonContaining("Ask AI")?.click());
    expect(
      document
        .querySelector('[data-pn-compact-plan-stage="true"]')
        ?.getAttribute("aria-label")
    ).toBe("Ask AI");
    expect(
      document.querySelector<HTMLElement>(
        'textarea[placeholder="Ask about this document..."]'
      )?.dataset.pnMobileEditable
    ).toBe("true");
    const closeAI = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Close Ask AI"]'
    );
    if (!closeAI) {
      throw new Error("Compact Ask AI close control did not render");
    }
    await act(() => {
      closeAI.click();
    });

    const completion = document.querySelector(
      "[data-pn-compact-plan-completion]"
    );
    expect(completion?.textContent).toContain("Ready to finish?");
    const reviewTrigger = document.querySelector<HTMLButtonElement>(
      "#pn-compact-plan-review-trigger"
    );
    if (!reviewTrigger) {
      throw new Error("End-of-document review trigger did not render");
    }
    await act(() => {
      reviewTrigger.click();
    });
    expect(
      document
        .querySelector('[data-pn-compact-plan-stage="true"]')
        ?.getAttribute("aria-label")
    ).toBe("Review");
    expect(findButton("Close session")).not.toBeUndefined();
    expect(findButton("Approve")).not.toBeUndefined();
    const closeReview = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Close Review"]'
    );
    if (!closeReview) {
      throw new Error("Compact Review close control did not render");
    }
    await act(() => {
      closeReview.click();
    });

    await act(() => {
      optionsButton.click();
    });
    await act(() => findButtonContaining("Edit document")?.click());
    const editControls = document.querySelector(
      "[data-pn-compact-edit-controls]"
    );
    expect(editControls?.textContent).toContain("Editing mobile.md");
    expect(findButton("Saved")).not.toBeUndefined();
    expect(findButton("Done")).not.toBeUndefined();
    expect(
      document.querySelector("[data-pn-compact-plan-completion]")
    ).toBeNull();
  });

  test("compact review sends the incumbent approval request", async () => {
    configureNotesApps();
    useCompactTouchMedia();
    await mountApp({
      plan: "# Mobile decision\n\nReview this plan.",
      origin: "codex",
      mode: "annotate",
      filePath: "/repo/docs/decision.md",
      gate: true,
      sharingEnabled: false,
      serverConfig: {},
    });

    const reviewTrigger = document.querySelector<HTMLButtonElement>(
      "#pn-compact-plan-review-trigger"
    );
    if (!reviewTrigger) {
      throw new Error("Compact review trigger did not render");
    }
    await act(() => {
      reviewTrigger.click();
    });
    const approve = findButton("Approve");
    if (!approve) {
      throw new Error("Compact review did not expose Approve");
    }
    requestedRoutes = [];
    await act(async () => {
      approve.click();
      await Bun.sleep(0);
    });
    expect(requestedRoutes).toContain("POST /api/approve");
  });

  test("compact folder selection closes the navigator after the async document activation", async () => {
    configureNotesApps();
    useCompactTouchMedia();
    useSingleFileTree();
    await mountApp({
      plan: "",
      origin: "codex",
      mode: "annotate-folder",
      filePath: "/repo",
      projectRoot: "/repo",
      sharingEnabled: false,
      serverConfig: {},
    });

    await repeat(
      20,
      async () => {
        await act(async () => {
          await Bun.sleep(0);
        });
      },
      () => !findButton("Choose a file")
    );
    const chooseFile = findButton("Choose a file");
    if (!chooseFile) {
      throw new Error("Folder arrival did not expose Choose a file");
    }
    await act(() => {
      chooseFile.click();
    });

    await repeat(
      20,
      async () => {
        await act(async () => {
          await Bun.sleep(0);
        });
      },
      () => !findButtonContaining("alpha")
    );
    const alphaFile = findButtonContaining("alpha");
    if (!alphaFile) {
      throw new Error("Folder tree did not load alpha.md");
    }
    expect(document.querySelector("[data-pn-plan-navigator]")).not.toBeNull();

    const { promise, resolve: releaseDocumentLoad } =
      Promise.withResolvers<undefined>();
    documentLoadGate = promise;
    await act(async () => {
      alphaFile.click();
      await Bun.sleep(0);
    });

    const pendingNavigator = document.querySelector<HTMLElement>(
      "[data-pn-plan-navigator]"
    );
    expect(pendingNavigator).not.toBeNull();
    expect(pendingNavigator?.textContent).toContain("Opening alpha.md…");
    expect(alphaFile.disabled).toBe(true);
    expect(alphaFile.getAttribute("aria-busy")).toBe("true");

    await act(async () => {
      releaseDocumentLoad(undefined);
      await Bun.sleep(0);
    });

    expect(document.querySelector("[data-pn-plan-navigator]")).toBeNull();
    expect(document.body.textContent).toContain("Selected file");
    expect(
      document.querySelector("[data-pn-compact-document-title]")?.textContent
    ).toBe("alpha.md");
  });
});
