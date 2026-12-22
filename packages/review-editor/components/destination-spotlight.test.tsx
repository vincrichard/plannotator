import { afterEach, describe, expect, test } from "bun:test";

import React, { useRef } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { act } from "../testing/helpers";
import { DestinationSpotlight } from "./destination-spotlight";

const hasDom = typeof document !== "undefined";
let root: Root | null = null;
let host: HTMLElement | null = null;

const Harness = () => {
  const targetRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        type="button"
        ref={(node) => {
          targetRef.current = node;
          if (node) {
            node.getBoundingClientRect = () => ({
              x: 320,
              y: 12,
              top: 12,
              right: 378,
              bottom: 56,
              left: 320,
              width: 58,
              height: 44,
              toJSON: () => ({}),
            });
          }
        }}
      >
        GitHub
      </button>
      <DestinationSpotlight
        targetRef={targetRef}
        platformLabel="GitHub"
        mrLabel="PR"
        compactTouchLayout
        onDismiss={() => {}}
      />
    </>
  );
};

afterEach(async () => {
  if (root) {
    await act(() => root?.unmount());
  }
  root = null;
  host?.remove();
  host = null;
  if (hasDom) {
    document.body.innerHTML = "";
  }
});

describe("DestinationSpotlight", () => {
  test.skipIf(!hasDom)(
    "uses a concise visible-viewport surface on compact touch layouts",
    async () => {
      host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
      await act(() => root?.render(<Harness />));

      expect(
        document.querySelector(".pn-visible-viewport-overlay")
      ).not.toBeNull();
      expect(document.body.textContent).toContain("Choose where reviews go");
      expect(document.body.textContent).not.toContain("double-tap");
      const gotIt = [...document.querySelectorAll("button")].find(
        (button) => button.textContent === "Got it"
      );
      expect(gotIt?.dataset.pnTouchTarget !== undefined).toBe(true);
    }
  );
});
