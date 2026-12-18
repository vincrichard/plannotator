/**
 * Code references in `plannotator review --patch-file`, dual-runtime (Bun + Pi).
 *
 * The patch itself is searchable source: a reviewer who clicks or hovers a
 * symbol must get the definition and uses the patch shows, at the line numbers
 * on screen, instead of "requires local access".
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

const hasRipgrep = spawnSync("rg", ["--version"]).status === 0;

/** A repository with a patch made for it, left unapplied unless `applied`. */
function repoWithPatch(applied: boolean) {
  const root = tempDir();
  const git = (...args: string[]) => {
    const result = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: root, encoding: "utf8" });
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout;
  };
  const filler = Array.from({ length: 30 }, (_, i) => `// filler ${i}\n`).join("");
  mkdirSync(join(root, "src"));
  const write = (path: string, text: string) => writeFileSync(join(root, path), text);
  git("init", "-q");
  write("src/pay.ts", `export function charge(old: string) {\n}\n${filler}export const late = charge("x");\n`);
  write("src/unchanged.ts", "import { charge } from './pay';\nexport const other = charge(2);\n");
  write("src/removed.ts", "charge(3);\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  const reviewedPay = `// Added above.\n// Charges the card.\nexport function charge(amount: number) {\n}\n${filler}export const late = charge("x");\n`;
  write("src/pay.ts", reviewedPay);
  write("src/added.ts", "export const fresh = charge(4);\n");
  rmSync(join(root, "src/removed.ts"));
  git("add", "-A");
  const patch = git("diff", "--cached", "HEAD");
  if (!applied) {
    git("reset", "-q", "--hard");
    git("clean", "-fdq");
  }
  return { root, patch, reviewedPay };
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

    for (const applied of [false, true]) {
      test.if(hasRipgrep)(`with a checkout where the patch is ${applied ? "applied" : "not applied"}, finds it all at the reviewed lines`, async () => {
        const { root, patch } = repoWithPatch(applied);
        const server = await start({ rawPatch: patch, patchBacking: { kind: "checkout", root } });
        const request = { symbol: "charge", filePath: "src/pay.ts", line: 3, charStart: 16, side: "new", language: "typescript" };
        try {
          const result = await (await post(`${server.url}/api/code-nav/resolve`, request)).json();
          const places = (hits: { filePath: string; line: number }[]) => hits.map((hit) => `${hit.filePath}:${hit.line}`).sort();
          expect(result.searchScope).toBe("head");
          // One definition: the one under review, never the one it replaces.
          expect(places(result.definitions)).toEqual(["src/pay.ts:3"]);
          expect(places(result.references)).toEqual([
            "src/added.ts:1", // only in the patch
            "src/pay.ts:35", // outside the hunks, moved by the patch
            "src/unchanged.ts:1", // only in the repository
            "src/unchanged.ts:2",
          ]);
          const hover = await (await post(`${server.url}/api/code-nav/hover`, request)).json();
          expect(hover.alternateDefinition).toBeNull();
          expect(hover.definition).toMatchObject({
            line: 3, signature: "export function charge(amount: number) {", doc: "Added above.\nCharges the card.",
          });
        } finally {
          server.stop();
        }
      });
    }

    test("a checkout serves reviewed and unchanged files, and turns nothing else on", async () => {
      const { root, patch, reviewedPay } = repoWithPatch(false);
      const outside = tempDir();
      writeFileSync(join(outside, "secret.ts"), "secret\n");
      symlinkSync(outside, join(root, "linked"));
      const server = await start({ rawPatch: patch, patchBacking: { kind: "checkout", root } });
      const get = (path: string) => fetch(`${server.url}${path}`);
      try {
        const { snapshotId, agentCwd, gitContext, sourceKind } = await (await get("/api/diff")).json();
        expect({ agentCwd, gitContext, sourceKind }).toEqual({ agentCwd: undefined, gitContext: undefined, sourceKind: "patch" });

        const pay = await (await get(`/api/file-content?path=src/pay.ts&snapshot=${encodeURIComponent(snapshotId)}`)).json();
        expect(pay.newContent).toBe(reviewedPay);
        expect(pay.oldContent).toStartWith("export function charge(old: string)");
        const unchanged = await (await get("/api/file-content?path=src/unchanged.ts")).json();
        expect(unchanged.newContent).toContain("charge(2)");
        expect(unchanged.oldContent).toBe(unchanged.newContent);
        expect((await (await get("/api/code-nav/file?path=src/pay.ts")).json()).content).toBe(reviewedPay);

        expect(await (await get("/api/file-content?path=linked/secret.ts")).json()).toEqual({ oldContent: null, newContent: null });
        expect((await get("/api/code-nav/file?path=linked/secret.ts")).status).toBe(404);
        expect((await get("/api/code-nav/file?path=src/removed.ts")).status).toBe(404);
        expect((await get("/api/file-content?path=../secret.ts")).status).toBe(400);
        expect((await get("/api/code-nav/file?path=../secret.ts")).status).toBe(400);
        expect((await get("/api/file-content?path=src/pay.ts&snapshot=another")).status).toBe(409);

        expect((await post(`${server.url}/api/git-add`, { filePath: "src/pay.ts" })).status).toBe(400);
        expect((await post(`${server.url}/api/open-in`, { filePath: "src/pay.ts", base: null, appId: "reveal" })).status).toBe(400);
      } finally {
        server.stop();
      }
    });

    test("without a checkout there is no file to read", async () => {
      const server = await start();
      try {
        expect((await fetch(`${server.url}/api/code-nav/file?path=src/pay.ts`)).status).toBe(400);
        expect((await fetch(`${server.url}/api/file-content?path=src/pay.ts`)).status).toBe(400);
      } finally {
        server.stop();
      }
    });
  });
}
