import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import nodePath from "node:path";

const contractIn = (path: string) => {
  const text = readFileSync(path, "utf-8");
  const start = text.indexOf("// --- CONTRACT");
  expect(start).toBeGreaterThan(-1);
  return text.slice(start);
};

// The mod cannot import packages/shared, so inbox-contract.ts is a copy of the
// Inbox connection contract. The failure this guards: the two drift, and the
// mod builds a plannotator_inbox tool, polls a route or words a wake that the
// Inbox server and the other connections no longer share.
describe("Inbox connection contract copy", () => {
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
        "inbox",
        "connection.ts"
      )
    );
    const mine = contractIn(
      nodePath.join(import.meta.dir, "inbox-contract.ts")
    );
    expect(mine).toBe(shared);
  });
});
