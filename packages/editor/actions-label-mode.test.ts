import { describe, expect, test } from "bun:test";

import {
  actionsLabelModeForWidth,
  watchActionWidth,
} from "./actions-label-mode";

describe("action-label responsive measurement", () => {
  test("maps exact thresholds without overlap", () => {
    expect(actionsLabelModeForWidth(800)).toBe("full");
    expect(actionsLabelModeForWidth(799.99)).toBe("short");
    expect(actionsLabelModeForWidth(680)).toBe("short");
    expect(actionsLabelModeForWidth(679.99)).toBe("icon");
  });

  test("uses the border box for both initial and observer-triggered measurements", () => {
    let width = 800;
    const element = { getBoundingClientRect: () => ({ width }) };
    const modes: string[] = [];
    let disconnected = false;
    let notified = false;
    const disconnect = watchActionWidth(
      element,
      (mode) => {
        modes.push(mode);
      },
      (onResize) => ({
        observe(target, options) {
          notified = true;
          expect(target).toBe(element);
          expect(options).toEqual({ box: "border-box" });
          expect(modes).toEqual(["full"]);
          const entry = {
            target,
            contentRect: { width: 900 },
            borderBoxSize: [{ inlineSize: 679, blockSize: 0 }],
          };
          onResize([entry]);
          expect(modes).toEqual(["full", "icon"]);
          width = 700;
          onResize([{ ...entry, borderBoxSize: [] }]);
          expect(modes).toEqual(["full", "icon", "short"]);
        },
        disconnect() {
          disconnected = true;
        },
      })
    );
    expect(notified).toBe(true);
    disconnect();
    expect(disconnected).toBe(true);
  });
});
