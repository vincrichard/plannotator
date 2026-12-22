import { afterEach, beforeEach, describe, expect, test } from "bun:test";
/**
 * Schema materialization for the Codex output-schema flag, across all three
 * review surfaces.
 *
 * Run: bun test packages/server/codex-command-builders.test.ts
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import nodePath from "node:path";

import { inOrder } from "@plannotator/ai/types";

import { createTestEnvironment } from "../../tests/helpers/environment";
// Imported statically and BEFORE any PLANNOTATOR_DATA_DIR is set: these modules
// used to capture the data directory at import, so changing the env var later
// left every derived path (and the materialized schema) in the old location.
import { buildCodexCommand, CODEX_REVIEW_SCHEMA } from "./codex-review";
import {
  buildGuideCodexCommand,
  GUIDE_SCHEMA_JSON,
} from "./guide/guide-review";
import { defined } from "./test-values";
import { buildTourCodexCommand, TOUR_SCHEMA_JSON } from "./tour/tour-review";

const { join } = nodePath;

const env = createTestEnvironment(
  ["PLANNOTATOR_DATA_DIR"],
  "plannotator-codex-builders-"
);

const OPTIONS = {
  cwd: "/tmp/project",
  outputPath: "/tmp/output.json",
  prompt: "Review these changes.",
};

beforeEach(() => {
  env.reset();
  process.env.PLANNOTATOR_DATA_DIR = env.makeTempDir();
});

afterEach(() => {
  env.restore();
});

/** The path passed to `--output-schema`. */
const schemaPath = (command: string[]): string => {
  const index = command.indexOf("--output-schema");
  expect(index).toBeGreaterThanOrEqual(0);
  return defined(command[index + 1]);
};

describe("Codex command builders", () => {
  test("use the current automatic approval flag for every review surface", async () => {
    const commands = await Promise.all([
      buildCodexCommand(OPTIONS),
      buildGuideCodexCommand(OPTIONS),
      buildTourCodexCommand(OPTIONS),
    ]);

    for (const command of commands) {
      expect(command).toContain("--approve-for-me");
      expect(command).not.toContain("--full-auto");
    }
  });

  test("materialize each schema under PLANNOTATOR_DATA_DIR set after import", async () => {
    const dataDir = defined(process.env.PLANNOTATOR_DATA_DIR);
    const surfaces = [
      [await buildCodexCommand(OPTIONS), "codex-review-schema.json"],
      [await buildGuideCodexCommand(OPTIONS), "guide-schema.json"],
      [await buildTourCodexCommand(OPTIONS), "tour-schema.json"],
    ] as const;

    for (const [command, fileName] of surfaces) {
      const expected = join(dataDir, fileName);
      expect(schemaPath(command)).toBe(expected);
      expect(existsSync(expected)).toBe(true);
      expect(readFileSync(expected, "utf-8")).toContain('"type":"object"');
    }
  });

  test("re-materialize the schema after PLANNOTATOR_DATA_DIR changes", async () => {
    const first = defined(process.env.PLANNOTATOR_DATA_DIR);
    expect(schemaPath(await buildCodexCommand(OPTIONS))).toBe(
      join(first, "codex-review-schema.json")
    );

    const second = env.makeTempDir();
    process.env.PLANNOTATOR_DATA_DIR = second;
    const schema = schemaPath(await buildCodexCommand(OPTIONS));

    expect(schema).toBe(join(second, "codex-review-schema.json"));
    expect(existsSync(schema)).toBe(true);
  });

  test("overwrite a stale schema file left by an older binary", async () => {
    // A schema written by an older version persists in the data dir forever
    // (nothing prunes it). An existence check would keep serving those stale
    // bytes; every process must refresh the file with its own schema once.
    const dataDir = defined(process.env.PLANNOTATOR_DATA_DIR);
    const stale = '{"stale":"written by an older binary"}';
    const surfaces = [
      [buildCodexCommand, "codex-review-schema.json", CODEX_REVIEW_SCHEMA],
      [buildGuideCodexCommand, "guide-schema.json", GUIDE_SCHEMA_JSON],
      [buildTourCodexCommand, "tour-schema.json", TOUR_SCHEMA_JSON],
    ] as const;

    for await (const [build, fileName, currentSchema] of inOrder(surfaces)) {
      const path = join(dataDir, fileName);
      writeFileSync(path, stale);

      const command = await build(OPTIONS);

      expect(schemaPath(command)).toBe(path);
      expect(readFileSync(path, "utf-8")).toBe(currentSchema);
    }
  });
});
