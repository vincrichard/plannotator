import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { normalizeSource } from "../../../tests/helpers/source-text";

/**
 * Adapter-wall invariant: every reference to Pierre's experimental
 * `@pierre/diffs/edit` entry must live in exactly one module,
 * packages/review-editor/edit/pierre-edit-adapter.ts, so an upstream rename is
 * a one-file fix. App code imports the adapter, never the entry.
 */
const REPO_ROOT = path.join(import.meta.dir, "..", "..", "..");
const SCAN_ROOTS = ["packages", "apps"];
const ALLOWED = "packages/review-editor/edit/pierre-edit-adapter.ts";
const SKIP_DIRS = new Set(["node_modules", "dist", ".git", "vendor", "legacy"]);

const walk = function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) {
      continue;
    }
    const full = path.join(dir, entry);
    const stat = statSync(full, { throwIfNoEntry: false });
    if (!stat) {
      continue;
    }
    if (stat.isDirectory()) {
      yield* walk(full);
    } else if (/\.(?<extension>ts|tsx|js|jsx|mjs)$/u.test(entry)) {
      yield full;
    }
  }
};

describe("pierre edit adapter wall", () => {
  test("only pierre-edit-adapter.ts references @pierre/diffs/edit", () => {
    const offenders: string[] = [];
    for (const root of SCAN_ROOTS) {
      for (const file of walk(path.join(REPO_ROOT, root))) {
        const rel = path.relative(REPO_ROOT, file);
        if (rel === ALLOWED || rel.endsWith("adapter-wall.test.ts")) {
          continue;
        }
        const content = readFileSync(file, "utf-8");
        if (content.includes("@pierre/diffs/edit")) {
          offenders.push(rel);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  test("the adapter itself only imports the edit entry lazily or as types", () => {
    const content = readFileSync(path.join(REPO_ROOT, ALLOWED), "utf-8");
    // Static VALUE imports of the edit entry would defeat the lazy chunk.
    // `import type` and `typeof import(...)` are type-only; the single
    // runtime reference must be a dynamic import().
    const staticValueImport =
      /^import\s+(?!type\b)[^;]*from\s+['"]@pierre\/diffs\/edit['"]/mu;
    expect(staticValueImport.test(content)).toBe(false);
    expect(
      normalizeSource(content).includes("import('@pierre/diffs/edit')")
    ).toBe(true);
  });
});
