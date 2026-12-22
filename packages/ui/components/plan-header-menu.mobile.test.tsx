import { afterEach, describe, expect, test } from "bun:test";

import React from "react";
import { createRoot } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { must } from "../test-setup/assert";
import { PlanHeaderMenu } from "./plan-header-menu";
import { ThemeProvider } from "./theme-provider";

const hasDom = typeof document !== "undefined" && typeof window !== "undefined";

afterEach(() => {
  if (hasDom) {
    document.body.innerHTML = "";
  }
});

const baseProps = {
  appVersion: "0.0.0",
  onOpenSettings: () => {},
  onOpenExport: () => {},
  onCopyAgentInstructions: () => {},
  onDownloadAnnotations: () => {},
  onPrint: () => {},
  onCopyShareLink: () => {},
  onOpenImport: () => {},
  onSaveToObsidian: () => {},
  onSaveToBear: () => {},
  onSaveToOctarine: () => {},
  sharingEnabled: false,
  isApiMode: true,
  agentInstructionsEnabled: false,
  obsidianConfigured: false,
  bearConfigured: false,
  octarineConfigured: false,
};

describe.if(hasDom)("PlanHeaderMenu compact actions", () => {
  test("moves compact review surfaces and edit entry into Options", async () => {
    const selected: string[] = [];
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);

    await actAndFlush(() => {
      root.render(
        <ThemeProvider defaultTheme="dark">
          <PlanHeaderMenu
            {...baseProps}
            compactTouchLayout
            compactSessionActions={[
              {
                id: "annotations",
                label: "Annotations",
                onSelect: () => {
                  selected.push("annotations");
                },
              },
              {
                id: "ai",
                label: "Ask AI",
                onSelect: () => {
                  selected.push("ai");
                },
              },
              {
                id: "review",
                label: "Review and finish",
                onSelect: () => {
                  selected.push("review");
                },
              },
            ]}
            compactDocumentActions={[
              {
                id: "edit",
                label: "Edit document",
                onSelect: () => {
                  selected.push("edit");
                },
              },
            ]}
          />
        </ThemeProvider>
      );
    });

    const trigger = must(
      host.querySelector<HTMLButtonElement>('button[aria-label="Options"]'),
      "Options button"
    );
    expect(trigger.dataset.pnTouchTarget).not.toBeNull();
    expect(trigger.id).toBe("pn-compact-plan-options-trigger");
    await actAndFlush(() => {
      trigger.click();
    });

    expect(host.textContent).toContain("Review");
    expect(host.textContent).toContain("Annotations");
    expect(host.textContent).toContain("Ask AI");
    expect(host.textContent).toContain("Review and finish");
    expect(host.textContent).toContain("Document");
    expect(host.textContent).toContain("Edit document");

    const edit = must(
      [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
        button.textContent?.includes("Edit document")
      ),
      "Edit document button"
    );
    await actAndFlush(() => {
      edit.click();
    });
    expect(selected).toEqual(["edit"]);
    expect(host.textContent).not.toContain("Edit document");
    await actAndFlush(() => {
      root.unmount();
    });
  });

  test("keeps compact-only decisions out of the desktop menu", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);

    await actAndFlush(() => {
      root.render(
        <ThemeProvider defaultTheme="dark">
          <PlanHeaderMenu
            {...baseProps}
            compactSessionActions={[
              { id: "approve", label: "Approve", onSelect: () => {} },
            ]}
          />
        </ThemeProvider>
      );
    });
    await actAndFlush(() => {
      must(
        host.querySelector<HTMLButtonElement>('button[aria-label="Options"]'),
        "Options button"
      ).click();
    });

    expect(host.textContent).not.toContain("Approve");
    expect(host.textContent).toContain("Settings");
    await actAndFlush(() => {
      root.unmount();
    });
  });
});
