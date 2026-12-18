/**
 * Code references in `plannotator review --patch-file`, dual-runtime (Bun + Pi).
 *
 * The patch itself is searchable source: a reviewer who clicks or hovers a
 * symbol must get the definition and uses the patch shows, at the line numbers
 * on screen, instead of "requires local access".
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startReviewServer as startBunReviewServer } from "./review";
import { startReviewServer as startPiReviewServer } from "../../apps/pi-extension/server";

const PATCH = [
  "diff --git a/src/pay.ts b/src/pay.ts",
  "--- a/src/pay.ts",
  "+++ b/src/pay.ts",
  "@@ -10,3 +10,5 @@ const unrelated = 1;",
  " const before = 1;",
  "-export const settleInvoice = () => 0;",
  "+// Settles one invoice.",
  "+export function settleInvoice(amount: number) {",
  "+  return amount;",
  " }",
  "diff --git a/src/checkout.ts b/src/checkout.ts",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/src/checkout.ts",
  "@@ -0,0 +1,2 @@",
  "+import { settleInvoice } from './pay';",
  "+export const total = settleInvoice(4);",
  "",
].join("\n");

const REQUEST = { symbol: "settleInvoice", filePath: "src/checkout.ts", line: 2, charStart: 21, side: "new", language: "typescript" };

const dirs: string[] = [];
const ENV_KEYS = ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_PORT", "PLANNOTATOR_REMOTE"];
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-patch-references-"));
  dirs.push(dir);
  return dir;
}

async function freePort(): Promise<string> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const address = probe.address();
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return String(typeof address === "object" && address ? address.port : 0);
}

for (const [runtime, startServer] of [["Bun", startBunReviewServer], ["Pi", startPiReviewServer]] as const) {
  const start = async (extra: Partial<Parameters<typeof startBunReviewServer>[0]> = {}) => {
    process.env.PLANNOTATOR_DATA_DIR = tempDir();
    process.env.PLANNOTATOR_REMOTE = "0";
    if (runtime === "Pi") process.env.PLANNOTATOR_PORT = await freePort();
    return startServer({
      rawPatch: PATCH,
      gitRef: "reading.diff",
      diffType: "static-patch",
      origin: runtime === "Pi" ? "pi" : "claude-code",
      htmlContent: "<html></html>",
      ...extra,
    });
  };
  const post = (url: string, body: unknown) =>
    fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  describe(`static patch references (${runtime})`, () => {
    test("resolve finds the definition and uses the patch shows", async () => {
      const server = await start();
      try {
        const response = await post(`${server.url}/api/code-nav/resolve`, REQUEST);
        expect(response.status).toBe(200);
        const result = await response.json();
        expect(result.backend).toBe("search");
        expect(result.searchScope).toBe("patch");
        expect(result.definitions.map((hit: { filePath: string; line: number }) => [hit.filePath, hit.line])).toEqual([["src/pay.ts", 12]]);
        expect(result.references.map((hit: { filePath: string; line: number }) => [hit.filePath, hit.line])).toEqual([
          ["src/checkout.ts", 1],
          ["src/checkout.ts", 2],
        ]);
      } finally {
        server.stop();
      }
    });

    test("hover describes the definition from the patch", async () => {
      const server = await start();
      try {
        const response = await post(`${server.url}/api/code-nav/hover`, REQUEST);
        expect(response.status).toBe(200);
        const result = await response.json();
        expect(result.definition).toMatchObject({
          filePath: "src/pay.ts",
          line: 12,
          symbolKind: "function",
          signature: "export function settleInvoice(amount: number) {",
          doc: "Settles one invoice.",
        });
        expect(result.referenceCount).toBe(2);
      } finally {
        server.stop();
      }
    });
  });
}
