/**
 * The gestures around hover cards and the References panel that only a full App
 * mount wires together, pinned at source level (the `iframeIsolation` and
 * `live-proxy` suites' precedent). That opening References closes the hover
 * card is covered by `use-reference-panel.test.tsx` and, through a real click,
 * by `tests/e2e/review-patch-file.spec.ts`.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  callArguments,
  normalizeSource,
} from "../../../tests/helpers/source-text";

const APP = path.join(import.meta.dir, "..", "app.tsx");

describe("the gestures that open References", () => {
  test("the Alt+click alias shares the meta/ctrl branch in both diff views", () => {
    // Alt+click is the quiet alias INTO References; the trigger's own key is
    // Cmd/Ctrl, so the two are separate gestures onto one destination. Both
    // still have to dismiss an open card, which the one handler they share
    // (`handleCodeNavRequest`) does.
    for (const view of [
      "components/diff-viewer.tsx",
      "components/all-files-code-view.tsx",
    ]) {
      const source = readFileSync(
        path.join(import.meta.dir, "..", view),
        "utf-8"
      );
      expect(source).toMatch(
        /event\.metaKey \|\| event\.ctrlKey \|\| event\.altKey/u
      );
    }
  });
});

/**
 * The other half of the held-modifier gesture, pinned the same way and for the
 * same reason: the coupling lives in app.tsx, whose only entry point is a full
 * mount. The behavior itself (both transitions reported, with the token the
 * pointer is parked on) is covered in use-token-hover.test.tsx; what can rot
 * here is the App forgetting to wire the callback, or wiring it to something
 * that does not paint, which reads as harmless and silently returns the mode
 * to opening cards on tokens wearing no affordance.
 */
describe("the modifier gate paints the navigable-target affordance", () => {
  test("App passes onModifierGate and the handler toggles pn-token-nav", () => {
    const source = readFileSync(APP, "utf-8");

    expect(source).toContain("onModifierGate: handleModifierGate");

    const start = source.indexOf("const handleModifierGate = useCallback(");
    expect(start).toBeGreaterThan(0);
    const [body] = callArguments(source.slice(start), "useCallback");
    expect(body).toContain("classList.add('pn-token-nav')");
    expect(body).toContain("classList.remove('pn-token-nav')");
  });

  test("both diff views gate the hovered-token class on a hover handler", () => {
    // pn-token-hover carries a `cursor: pointer !important`, so painting it
    // unconditionally promises clickability on every token in a session where
    // hover cards are switched off — and paints it in the portable viewer,
    // which wires no hover handler at all.
    for (const view of [
      "components/diff-viewer.tsx",
      "components/all-files-code-view.tsx",
    ]) {
      const source = readFileSync(
        path.join(import.meta.dir, "..", view),
        "utf-8"
      );
      const start = source.indexOf("const handleTokenEnter =");
      expect(start).toBeGreaterThan(0);
      const body = normalizeSource(
        source.slice(start, source.indexOf("const handleTokenLeave =", start))
      );

      const paint = body.indexOf("classList.add('pn-token-hover')");
      const guard = body.indexOf("onTokenHoverEnter");
      expect(paint).toBeGreaterThan(0);
      // The handler reads the hover prop BEFORE painting: either arm is a
      // guard (`if (onTokenHoverEnter)` / an early return on its absence), and
      // both leave the class unreachable without one.
      expect(guard).toBeGreaterThan(-1);
      expect(guard).toBeLessThan(paint);
    }
  });
});
