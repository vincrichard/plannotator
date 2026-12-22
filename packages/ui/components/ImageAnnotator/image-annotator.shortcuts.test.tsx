import { afterEach, describe, expect, test } from "bun:test";

import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../../test-setup/act";
import { ImageAnnotator } from "./index";

const hasDom = typeof document !== "undefined";
let root: Root | null = null;
let host: HTMLDivElement | null = null;

const selectedTool = (title: string): boolean => {
  const button = host?.querySelector<HTMLButtonElement>(
    `button[title="${title}"]`
  );
  if (!button) {
    throw new Error(`missing ${title} tool button`);
  }
  return button.className.includes("bg-primary");
};

afterEach(async () => {
  if (root) {
    await actAndFlush(() => {
      root?.unmount();
    });
  }
  root = null;
  host?.remove();
  host = null;
});

describe("ImageAnnotator shortcut ownership", () => {
  test.skipIf(!hasDom)(
    "keeps tool digits out of the attachment name input",
    async () => {
      host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
      await actAndFlush(() => {
        root?.render(
          <ImageAnnotator
            imageSrc="data:image/png;base64,"
            isOpen
            initialName="v"
            onAccept={async () => {}}
            onClose={() => {}}
          />
        );
      });

      const input = host.querySelector<HTMLInputElement>(
        'input[placeholder="Image name..."]'
      );
      if (!input) {
        throw new Error("image name input did not render");
      }
      expect(selectedTool("Pen (1)")).toBe(true);

      await actAndFlush(() => {
        input.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "2",
            code: "Digit2",
            bubbles: true,
            cancelable: true,
          })
        );
      });
      expect(selectedTool("Pen (1)")).toBe(true);
      expect(selectedTool("Arrow (2)")).toBe(false);

      await actAndFlush(() => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "2",
            code: "Digit2",
            bubbles: true,
            cancelable: true,
          })
        );
      });
      expect(selectedTool("Pen (1)")).toBe(false);
      expect(selectedTool("Arrow (2)")).toBe(true);
    }
  );
});
