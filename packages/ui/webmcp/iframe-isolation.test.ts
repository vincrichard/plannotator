/**
 * Security invariants pinned at source level (the `live-proxy` suites'
 * precedent): Plannotator's provider never runs inside a frame it does not
 * own, and neither annotate iframe ever delegates the `tools` permission.
 *
 *  - The srcdoc viewer keeps `sandbox="allow-scripts"` and no `allow`
 *    attribute, so the framed page has an opaque origin and the WebMCP
 *    `tools` policy (default allowlist 'self') denies it.
 *  - The live-app iframe (cross-origin by port) gets no `allow="tools"`
 *    either; phase 3 revisits that deliberately, never by accident.
 *  - The bridge script that runs inside the annotated page, and the proxy
 *    core that assembles it, contain no reference to the WebMCP entry point.
 *  - Nothing under components/html-viewer imports the engine.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import nodePath from "node:path";

import { normalizeSource } from "../../../tests/helpers/source-text";

const UI = nodePath.join(import.meta.dir, "..");
const REPO = nodePath.join(UI, "..", "..");
const read = (path: string) => readFileSync(path, "utf-8");

describe("iframe isolation", () => {
  test('the srcdoc iframe keeps sandbox="allow-scripts" and neither iframe delegates tools', () => {
    const source = read(
      nodePath.join(UI, "components/html-viewer/html-viewer.tsx")
    );
    const iframeStart = source.indexOf("<iframe");
    expect(iframeStart).toBeGreaterThan(0);
    const iframe = source.slice(iframeStart, source.indexOf("/>", iframeStart));
    expect(normalizeSource(iframe)).toContain(
      "sandbox={hasText(src)?undefined:'allow-scripts'.concat(hostNavigates?'allow-popups':'')}"
    );
    expect(iframe).not.toMatch(/\ballow\s*[:=]/u);
    // Only one iframe element in the viewer: the srcdoc/src branches share it.
    expect(source.indexOf("<iframe", iframeStart + 1)).toBe(-1);
    expect(source).not.toMatch(/allow\s*[:=]\s*["'`][^"'`]*tools/u);
  });

  test("the in-page bridge and the proxy core never spell the WebMCP entry point", () => {
    for (const file of [
      nodePath.join(UI, "components/html-viewer/bridge-script.ts"),
      nodePath.join(REPO, "packages/shared/live-proxy-core.ts"),
    ]) {
      expect(read(file)).not.toContain("modelContext");
    }
  });

  test("nothing under components/html-viewer imports the engine", () => {
    const dir = nodePath.join(UI, "components/html-viewer");
    for (const name of readdirSync(dir)) {
      if (!/\.(?:ts|tsx)$/u.test(name)) {
        continue;
      }
      const source = read(nodePath.join(dir, name));
      expect(source).not.toMatch(/from ['"][^'"]*webmcp/u);
    }
  });

  test("document.modelContext is spelled in exactly one engine file", () => {
    const dir = nodePath.join(UI, "webmcp");
    const offenders = readdirSync(dir).filter((name) => {
      if (!/\.tsx?$/u.test(name) || /\.test\.tsx?$/u.test(name)) {
        return false;
      }
      return /(?<part1>['"])modelContext\1/u.test(
        read(nodePath.join(dir, name))
      );
    });
    expect(offenders).toEqual(["model-context.ts"]);
  });
});
