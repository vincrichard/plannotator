import { afterEach, describe, expect, test } from "bun:test";

import React, { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { requestUrl, stubFetch, at } from "../test-setup/assert";
import type { AgentCapabilities } from "../types";
import { useModelCatalogs } from "./use-model-catalogs";
import type { ModelCatalogs } from "./use-model-catalogs";

const hasDom = typeof document !== "undefined";
const hookModule = hasDom ? await import("./use-model-catalogs") : null;

const capabilities: AgentCapabilities = {
  mode: "review",
  available: true,
  providers: [
    { id: "claude", name: "Claude Code", available: true },
    { id: "codex", name: "Codex CLI", available: true },
  ],
};

const Harness = ({ engine }: { engine: string }) => {
  const catalogs = useModelCatalogs(capabilities);
  const { load } = catalogs;
  useEffect(() => {
    load(engine);
  }, [load, engine]);
  return null;
};

const realFetch = globalThis.fetch;
let root: Root | null = null;

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  globalThis.fetch = realFetch;
  hookModule?.__resetModelCatalogsForTests();
});

describe.if(hasDom)("useModelCatalogs", () => {
  test("fetches only the catalog of the engine a surface asks for", async () => {
    // Every catalog fetch spawns that CLI server-side, so a Claude launcher
    // must never start `codex app-server` (or the other way round).
    const urls: string[] = [];
    globalThis.fetch = stubFetch(async (input: RequestInfo | URL) => {
      urls.push(requestUrl(input));
      return await Promise.resolve(
        Response.json({ available: true, providers: [] })
      );
    });

    const r = createRoot(document.createElement("div"));
    root = r;
    await actAndFlush(() => {
      r.render(<Harness engine="claude" />);
    });
    await actAndFlush(() => {
      r.render(<Harness engine="cursor" />);
    });
    expect(urls).toEqual(["/api/ai/capabilities?activate=claude-agent-sdk"]);
  });

  test("carries the server's list source and tool version to the launchers' hint", async () => {
    const seen: ModelCatalogs[] = [];
    const Probe = () => {
      const catalogs = useModelCatalogs(capabilities);
      const { load } = catalogs;
      seen.push(catalogs);
      useEffect(() => {
        load("codex");
      }, [load]);
      return null;
    };
    globalThis.fetch = stubFetch(
      async () =>
        await Promise.resolve(
          Response.json({
            available: true,
            providers: [
              {
                id: "codex-sdk",
                models: [{ id: "gpt-6-sol", label: "GPT-6-Sol" }],
                modelsSource: "discovered",
                toolVersion: "0.155.1",
              },
            ],
          })
        )
    );

    const r = createRoot(document.createElement("div"));
    root = r;
    await actAndFlush(() => {
      r.render(<Probe />);
    });
    const last = at(seen, seen.length - 1);
    const { codex } = last;
    expect(codex.settled).toBe(true);
    expect(codex.modelsSource).toBe("discovered");
    expect(codex.toolVersion).toBe("0.155.1");
    // Claude was never loaded: no source claimed for it.
    expect(last.claude.toolVersion).toBeUndefined();
  });
});
