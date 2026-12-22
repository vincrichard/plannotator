import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import nodePath from "node:path";

import {
  checked,
  isListOf,
  isOptional,
  isShape,
  isText,
} from "./helpers/values";

const { join, relative, resolve } = nodePath;

/**
 * Bun reads only the bunfig.toml in the directory `bun test` runs from. Without
 * a package-level copy, `bun test` inside a package skips the root preloads and
 * tests write drafts, history, and feedback into the contributor's real
 * ~/.plannotator. Catches a package that gains tests without a bunfig, or a
 * package bunfig that drifts from the root preload list.
 */
const repoRoot = resolve(import.meta.dir, "..");

const isBunfig = isShape({
  test: isOptional(isShape({ preload: isOptional(isListOf(isText)) })),
});

const readPreload = (bunfigPath: string): string[] => {
  const parsed = checked(
    isBunfig,
    Bun.TOML.parse(readFileSync(bunfigPath, "utf-8"))
  );
  return parsed.test?.preload ?? [];
};

const hasTestFiles = (dir: string): boolean => {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist" || entry.startsWith(".")) {
      continue;
    }
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (hasTestFiles(full)) {
        return true;
      }
    } else if (/\.test\.tsx?$/u.test(entry)) {
      return true;
    }
  }
  return false;
};

const rootPreload = readPreload(join(repoRoot, "bunfig.toml")).map((p) =>
  resolve(repoRoot, p)
);

/**
 * Other folders people run `bun test` from: the CLI's tests (apps/hook/server,
 * which start real Inboxes), the repo-level tests, and the scripts' tests.
 * The Inbox test helpers also sandbox on import (tests/setup/sandbox-data-dir.ts),
 * so a folder missing from here is not a hole, only a slower failure.
 */
const extraDirs = ["apps/hook/server", "tests", "scripts"].map((dir) =>
  join(repoRoot, dir)
);

const packageDirs = [
  ...["apps", "packages"].flatMap((group) =>
    readdirSync(join(repoRoot, group))
      .map((name) => join(repoRoot, group, name))
      .filter((dir) => statSync(dir).isDirectory() && hasTestFiles(dir))
  ),
  ...extraDirs,
];

describe("package-directory bunfig.toml", () => {
  test("root preload sandboxes the data dir", () => {
    expect(rootPreload).toContain(
      resolve(repoRoot, "tests/setup/feedback-archive-off.ts")
    );
  });

  for (const dir of packageDirs) {
    const label = relative(repoRoot, dir);
    test(`${label} mirrors the root test preloads`, () => {
      const bunfig = join(dir, "bunfig.toml");
      expect(existsSync(bunfig)).toBe(true);
      expect(readPreload(bunfig).map((p) => resolve(dir, p))).toEqual(
        rootPreload
      );
    });
  }
});
