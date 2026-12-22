import { afterEach, describe, expect, test } from "bun:test";

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../../test-setup/act";
import { must } from "../../test-setup/assert";
import type { AIProviderOption } from "../../utils/ai-provider";

const hasDom = typeof document !== "undefined";
const barModule = hasDom ? await import("./ai-provider-bar") : null;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  host?.remove();
  root = null;
  host = null;
});

const providerWithEffort: AIProviderOption = {
  id: "codex-sdk",
  name: "codex-sdk",
  models: [
    {
      id: "gpt-6-sol",
      label: "GPT-6-Sol",
      default: true,
      reasoningEfforts: [
        { id: "low", label: "Low" },
        { id: "high", label: "High" },
      ],
    },
  ],
};

describe.if(hasDom)("AIProviderBar select styling", () => {
  test("all select dropdowns style options to match container theme background", async () => {
    const { AIProviderBar } = must(barModule, "barModule");
    const el = document.createElement("div");
    host = el;
    document.body.append(el);
    const r = createRoot(el);
    root = r;
    await actAndFlush(() => {
      r.render(
        <AIProviderBar
          providers={[providerWithEffort]}
          selectedProviderId={providerWithEffort.id}
          selectedModel="gpt-6-sol"
          selectedReasoningEffort="low"
          onProviderChange={() => {}}
          onModelChange={() => {}}
          onReasoningEffortChange={() => {}}
        />
      );
    });

    const selects = el.querySelectorAll<HTMLSelectElement>("select");
    // provider, model, reasoning effort
    expect(selects.length).toBe(3);

    for (const select of selects) {
      expect(select.className).toContain("[&>option]:bg-card");
      expect(select.className).toContain("[&>option]:text-foreground");
    }
  });
});

describe.if(hasDom)('AIProviderBar with "Ask this session"', () => {
  // A server with a session bridge offers only the bridge: there is nothing to
  // choose, so no picker may suggest otherwise (and none can write a cookie).
  test("renders the bridge label and no provider, model or effort picker", async () => {
    const { AIProviderBar } = must(barModule, "barModule");
    const el = document.createElement("div");
    host = el;
    document.body.append(el);
    const r = createRoot(el);
    root = r;
    const bridge: AIProviderOption = {
      id: "session-bridge",
      name: "session-bridge",
      label: "Ask this session · Claude Code",
      models: [],
      sessionBridge: {
        host: "claude-code",
        status: "ready",
        modes: { turn: true, transient: false },
      },
    };
    await actAndFlush(() => {
      r.render(
        <AIProviderBar
          providers={[bridge]}
          selectedProviderId="codex-sdk"
          selectedModel="gpt-6-sol"
          onProviderChange={() => {}}
          onModelChange={() => {}}
          onReasoningEffortChange={() => {}}
        />
      );
    });

    expect(el.querySelectorAll("select").length).toBe(0);
    expect(
      el.querySelector("[data-ai-provider-session-bridge]")?.textContent
    ).toContain("Ask this session · Claude Code");
  });
});

const renderProviderBar = async (
  providers: AIProviderOption[],
  setupHint?: string | null
) => {
  const { AIProviderBar } = must(barModule, "barModule");
  const el = document.createElement("div");
  host = el;
  document.body.append(el);
  const r = createRoot(el);
  root = r;
  await actAndFlush(() => {
    r.render(
      <AIProviderBar
        providers={providers}
        selectedProviderId={null}
        selectedModel={null}
        onProviderChange={() => {}}
        onModelChange={() => {}}
        setupHint={setupHint}
      />
    );
  });
  return el.querySelector("[data-ai-ask-session-setup-hint]");
};
describe.if(hasDom)("AIProviderBar setup hint (#1814)", () => {
  // Sentinel text: what matters is that the line appears in both states and is
  // absent without a hint, not its wording (askSessionSetupHint owns that).
  test("renders under the provider picker and under the empty state", async () => {
    const renderResult = await renderProviderBar(
      [providerWithEffort],
      "HINT-SENTINEL"
    );
    expect(renderResult?.textContent).toBe("HINT-SENTINEL");
    act(() => {
      root?.unmount();
    });
    host?.remove();
    const renderResult2 = await renderProviderBar([], "HINT-SENTINEL");
    expect(renderResult2?.textContent).toBe("HINT-SENTINEL");
  });

  test("renders nothing extra without a hint", async () => {
    expect(await renderProviderBar([providerWithEffort])).toBeNull();
  });
});
