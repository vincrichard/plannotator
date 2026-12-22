import { afterEach, describe, expect, mock, test } from "bun:test";

import { ThemeProvider } from "@plannotator/ui/components/theme-provider";
import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { act } from "../testing/helpers";
import { ReviewHeaderMenu } from "./review-header-menu";

const hasDom = typeof document !== "undefined";
let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) {
    await act(() => root?.unmount());
  }
  root = null;
  host?.remove();
  host = null;
});

describe("ReviewHeaderMenu compact review actions", () => {
  test.skipIf(!hasDom)(
    "moves destination and terminal actions into the phone menu",
    async () => {
      const onDestinationChange = mock(() => {});
      const onFeedback = mock(() => {});
      host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);

      await act(() =>
        root?.render(
          <ThemeProvider defaultTheme="dark">
            <ReviewHeaderMenu
              onOpenSettings={() => {}}
              onOpenExport={() => {}}
              onCopyAgentInstructions={() => {}}
              onToggleFileTree={() => {}}
              onToggleSidebar={() => {}}
              isFileTreeOpen={false}
              isSidebarOpen={false}
              compactTouchLayout
              compactDestination={{
                value: "platform",
                platform: "github",
                platformLabel: "GitHub",
                onChange: onDestinationChange,
              }}
              compactActions={[
                { id: "exit", label: "Exit review", onSelect: () => {} },
                {
                  id: "feedback",
                  label: "Post comments",
                  subtitle: "2 annotations",
                  onSelect: onFeedback,
                },
                {
                  id: "approve",
                  label: "Approve",
                  onSelect: () => {},
                  disabled: true,
                },
              ]}
              agentInstructionsEnabled={false}
              appVersion="test"
            />
          </ThemeProvider>
        )
      );

      await act(() =>
        host
          ?.querySelector<HTMLButtonElement>('button[aria-label="Options"]')
          ?.click()
      );
      expect(host?.textContent).toContain("Review");
      expect(host?.textContent).toContain("GitHub");
      expect(host?.textContent).toContain("Post comments");
      expect(host?.textContent).toContain("2 annotations");
      expect(
        [...(host?.querySelectorAll("button") ?? [])].find((button) =>
          button.textContent?.includes("Approve")
        )?.disabled
      ).toBe(true);

      const agentButton = [...(host?.querySelectorAll("button") ?? [])].find(
        (button) => button.textContent?.trim() === "Agent"
      );
      await act(() => agentButton?.click());
      expect(onDestinationChange).toHaveBeenCalledWith("agent");

      const feedbackButton = [...(host?.querySelectorAll("button") ?? [])].find(
        (button) => button.textContent?.includes("Post comments")
      );
      await act(() => feedbackButton?.click());
      expect(onFeedback).toHaveBeenCalledTimes(1);
      expect(host?.textContent).not.toContain("Post comments");
    }
  );
});
