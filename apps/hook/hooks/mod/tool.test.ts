import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import nodePath from "node:path";

const contractIn = (path: string) => {
  const text = readFileSync(path, "utf-8");
  const start = text.indexOf("// --- CONTRACT");
  expect(start).toBeGreaterThan(-1);
  return text.slice(start);
};

// The mod cannot import packages/shared, so tool.ts is a copy of the shared
// contract. The failure this guards: the two drift, and Claude Code offers a
// tool whose schema, validation or wording differs from what Pi and OpenCode
// register from the shared file.
describe("plannotator tool contract copy", () => {
  test("the contract section is byte for byte the shared one", () => {
    const shared = contractIn(
      nodePath.join(
        import.meta.dir,
        "..",
        "..",
        "..",
        "..",
        "packages",
        "shared",
        "plannotator-tool.ts"
      )
    );
    const mine = contractIn(nodePath.join(import.meta.dir, "tool.ts"));
    expect(mine).toBe(shared);
  });
});
