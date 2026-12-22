/**
 * Source-level pin: every decision the review app posts to /api/feedback
 * carries `draftGeneration`. The server tombstones the draft (and, in PR mode,
 * its stable target key) at that generation; a decision without it leaves no
 * tombstone, so a late autosave could revive a submitted draft. The
 * platform-path status post after Post Comments once omitted it.
 *
 * Same idiom as auto-viewed-call-sites.test.ts: which call sites pass the field
 * is only visible in the source.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

import { callArguments } from "../../../tests/helpers/source-text";

const APP = readFileSync(path.join(import.meta.dir, "..", "app.tsx"), "utf-8");

test("every /api/feedback post carries draftGeneration", () => {
  const calls = callArguments(APP, "fetch").filter((args) =>
    args.startsWith("'/api/feedback',")
  );
  // Sanity: the regex finds the agent-path and platform-path posts.
  expect(calls.length).toBeGreaterThanOrEqual(3);
  for (const body of calls) {
    expect(body).toContain("draftGeneration:getDraftGeneration()");
  }
});
