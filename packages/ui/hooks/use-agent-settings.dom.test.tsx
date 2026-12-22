import { afterEach, describe, expect, test } from "bun:test";

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { must } from "../test-setup/assert";
import type { ModelCatalogs } from "./use-model-catalogs";

const hasDom = typeof document !== "undefined";
const hookModule = hasDom ? await import("./use-agent-settings") : null;
const storage = hasDom ? await import("../utils/storage") : null;

type Settings = ReturnType<NonNullable<typeof hookModule>["useAgentSettings"]>;

// A settled Codex catalog that no longer offers the saved model.
const catalogs: ModelCatalogs = {
  claude: { models: [], settled: false },
  codex: {
    models: [
      {
        id: "gpt-6-sol",
        label: "GPT-6 Sol",
        default: true,
        fastMode: true,
        reasoningEfforts: [{ id: "high", label: "High" }],
      },
    ],
    settled: true,
  },
  load: () => {},
};

let latest: Settings | null = null;
const Harness = () => {
  latest = must(hookModule, "hookModule").useAgentSettings(catalogs);
  return null;
};

let root: Root | null = null;
afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  latest = null;
  storage?.resetStorageBackend();
});

describe.if(hasDom)("useAgentSettings Codex setters", () => {
  test("the Fast toggle applies when the saved model was replaced by the catalog default", async () => {
    // Saved pick is a model the catalog dropped; the picker shows gpt-6-sol.
    const memory = new Map<string, string>();
    const store = must(storage, "storage");
    store.setStorageBackend({
      getItem: (k) => memory.get(k) ?? null,
      setItem: (k, v) => {
        void memory.set(k, v);
      },
      removeItem: (k) => {
        void memory.delete(k);
      },
    });
    store.setItem(
      "plannotator.agents",
      JSON.stringify({
        codex: { model: "gpt-5.3-codex", perModel: {} },
        tourCodex: { model: "gpt-5.3-codex", perModel: {} },
      })
    );
    const r = createRoot(document.createElement("div"));
    root = r;
    await actAndFlush(() => {
      r.render(<Harness />);
    });
    expect(must(latest, "latest").codexModel).toBe("gpt-6-sol");
    expect(must(latest, "latest").codexFast).toBe(false);

    await actAndFlush(() => {
      must(latest, "latest").setCodexFast(true);
    });
    // Before the fix the toggle wrote perModel['gpt-5.3-codex'] and did nothing.
    expect(must(latest, "latest").codexFast).toBe(true);
    expect(must(latest, "latest").codexModel).toBe("gpt-6-sol");

    await actAndFlush(() => {
      must(latest, "latest").setTourCodexFast(true);
    });
    expect(must(latest, "latest").tourCodexFast).toBe(true);
  });
});

const codexCatalog = (ids: string[]): ModelCatalogs => ({
  claude: { models: [], settled: false },
  codex: {
    models: ids.map((id, i) => ({
      id,
      label: id,
      ...(i === 0 ? { default: true } : {}),
    })),
    settled: true,
  },
  load: () => {},
});

describe.if(hasDom)("useAgentSettings guide Codex default", () => {
  let current: Settings | null = null;
  const GuideHarness = ({ c }: { c: ModelCatalogs }) => {
    current = must(hookModule, "hookModule").useAgentSettings(c);
    return null;
  };
  const render = async (c: ModelCatalogs, saved?: Record<string, unknown>) => {
    const memory = new Map<string, string>();
    const store = must(storage, "storage");
    store.setStorageBackend({
      getItem: (k) => memory.get(k) ?? null,
      setItem: (k, v) => {
        void memory.set(k, v);
      },
      removeItem: (k) => {
        void memory.delete(k);
      },
    });
    if (saved) {
      store.setItem("plannotator.agents", JSON.stringify(saved));
    }
    const r = createRoot(document.createElement("div"));
    root = r;
    await actAndFlush(() => {
      r.render(<GuideHarness c={c} />);
    });
    return must(current, "current");
  };

  test("a user with no pick gets gpt-6-luna for guides when Codex offers it; review and tour keep Codex default", async () => {
    const s = await render(
      codexCatalog(["gpt-6-astra", "gpt-6-sol", "gpt-6-luna"])
    );
    expect(s.guideCodexModel).toBe("gpt-6-luna");
    expect(s.codexModel).toBe("gpt-6-astra");
    expect(s.tourCodexModel).toBe("gpt-6-astra");
  });

  test("falls back to Codex's own default when gpt-6-luna is not offered", async () => {
    const s = await render(codexCatalog(["gpt-5.6-sol", "gpt-5.5"]));
    expect(s.guideCodexModel).toBe("gpt-5.6-sol");
  });

  test("a saved guide pick wins over the preference", async () => {
    const s = await render(
      codexCatalog(["gpt-6-astra", "gpt-6-sol", "gpt-6-luna"]),
      {
        guideCodex: { model: "gpt-6-sol", perModel: {} },
      }
    );
    expect(s.guideCodexModel).toBe("gpt-6-sol");
  });
});
