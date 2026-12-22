/**
 * Code references in `plannotator review --patch-file`, dual-runtime (Bun + Pi).
 *
 * The patch itself is searchable source: a reviewer who clicks or hovers a
 * symbol must get the definition and uses the patch shows, at the line numbers
 * on screen, instead of "requires local access".
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { inOrder, fromCallback } from "@plannotator/ai/types";
import {
  parseDiffToFiles,
  patchFileOwners,
} from "@plannotator/core/diff-files";
import { resolvePatchBacking } from "@plannotator/shared/patch-backing";
import { z } from "zod";

import { startReviewServer as startPiReviewServer } from "../../apps/pi-extension/server";
import { runtime as gitRuntime } from "./git";
import { startReviewServer as startBunReviewServer } from "./review";
import { defined, rows, textValue, fields } from "./test-values";

const { join } = nodePath;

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

const REQUEST = {
  symbol: "settleInvoice",
  filePath: "src/checkout.ts",
  line: 2,
  charStart: 21,
  side: "new",
  language: "typescript",
};

const dirs: string[] = [];
const ENV_KEYS = [
  "RIPGREP_CONFIG_PATH",
  "PLANNOTATOR_DATA_DIR",
  "PLANNOTATOR_PORT",
  "PLANNOTATOR_REMOTE",
];
const savedEnv = Object.fromEntries(
  ENV_KEYS.map((key) => [key, process.env[key]])
);

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) {
      Reflect.deleteProperty(process.env, key);
    } else {
      process.env[key] = value;
    }
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-patch-references-"));
  dirs.push(dir);
  return dir;
};

const hasRipgrep = spawnSync("rg", ["--version"]).status === 0;

/** A repository with a patch made for it, left unapplied unless `applied`. */
const repoWithPatch = (applied: boolean) => {
  const root = tempDir();
  const git = (...args: string[]) => {
    const result = spawnSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        ...args,
      ],
      { cwd: root, encoding: "utf-8" }
    );
    if (result.status !== 0) {
      throw new Error(result.stderr);
    }
    return result.stdout;
  };
  const filler = Array.from({ length: 30 }, (_, i) => `// filler ${i}\n`).join(
    ""
  );
  mkdirSync(join(root, "src"));
  const write = (path: string, text: string) => {
    writeFileSync(join(root, path), text);
  };
  git("init", "-q");
  write(
    "src/pay.ts",
    `export function charge(old: string) {\n}\n${filler}export const late = charge("x");\n`
  );
  write(
    "src/unchanged.ts",
    "import { charge } from './pay';\nexport const other = charge(2);\n"
  );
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
};

/** A repository whose files are `base`, and the diff git makes of `change`, left unapplied. */
const repoAndDiff = (
  base: Record<string, string>,
  change: (
    git: (...args: string[]) => string,
    write: (path: string, text: string) => void
  ) => string
) => {
  const root = tempDir();
  const git = (...args: string[]) => {
    const result = spawnSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        ...args,
      ],
      { cwd: root, encoding: "utf-8", maxBuffer: 1e8 }
    );
    if (result.status !== 0) {
      throw new Error(result.stderr);
    }
    return result.stdout;
  };
  const write = (path: string, text: string) => {
    writeFileSync(join(root, path), text);
  };
  git("init", "-q");
  for (const [path, text] of Object.entries(base)) {
    write(path, text);
  }
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  const start = git("rev-parse", "HEAD").trim();
  const patch = change(git, write);
  git("reset", "-q", "--hard", start);
  git("clean", "-fdq");
  return { root, patch, git, write };
};

const freePort = async (): Promise<string> => {
  const probe = createServer();
  await fromCallback((resolve) => {
    probe.listen(0, "127.0.0.1", resolve);
  });
  const address = probe.address();
  await fromCallback((resolve) => {
    probe.close(() => {
      resolve();
    });
  });
  return String(typeof address === "object" && address ? address.port : 0);
};

const lines = (first: string, last: string) =>
  `${first}();\n${"step();\n".repeat(20)}${last}();\n`;

const expected = (scope: string) => ({
  ghostOriginal: [[], null, true, 0, scope],
  ghostRenamed: [[], null, true, 0, scope],
  ghostMoved: [[], null, true, 0, scope],
  brandNewA: [["a.ts:1"], "function brandNewA() {}", true, 0, scope],
  brandNewB: [["b.ts:1"], "function brandNewB() {}", true, 0, scope],
});

// Each commit as [author, its changes]; the series holds only the ones `me` wrote.
const seriesWithoutColleague = (
  base: Record<string, string>,
  series: string[],
  commits: [
    string,
    (
      git: (...args: string[]) => string,
      write: (path: string, text: string) => void
    ) => void,
  ][]
) => {
  const made = repoAndDiff(base, (git, write) => {
    for (const [author, change] of commits) {
      change(git, write);
      git("add", "-A");
      git(
        "commit",
        "-qm",
        "change",
        `--author=${author} <${author}@example.invalid>`
      );
    }
    git("tag", "tip");
    return git(...series, "-M", "--author=me@", "-2");
  });
  // The versions of the commits left out are only in the history of these.
  made.git("reset", "-q", "--hard", "tip");
  return made;
};

const move = (
  git: (...args: string[]) => string,
  write: (path: string, text: string) => void
) => {
  write("a.ts", "after();\n");
  git("mv", "old.ts", "moved.ts");
  git("mv", "notes.md", "moved.md");
  git("update-index", "--chmod=+x", "tool.ts");
};

const uses = (symbol: string, count: number) => `${symbol}();\n`.repeat(count);

const places = (hits: { filePath: string; line: number }[]) =>
  hits.map((hit) => `${hit.filePath}:${hit.line}`).toSorted();

const post = async (url: string, body: unknown) =>
  await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

for (const [runtime, startServer] of [
  ["Bun", startBunReviewServer],
  ["Pi", startPiReviewServer],
] as const) {
  const start = async (
    extra: Partial<
      Pick<
        Parameters<typeof startBunReviewServer>[0],
        "rawPatch" | "patchBacking"
      >
    > = {}
  ) => {
    process.env.PLANNOTATOR_DATA_DIR = tempDir();
    process.env.PLANNOTATOR_REMOTE = "0";
    if (runtime === "Pi") {
      process.env.PLANNOTATOR_PORT = await freePort();
    }
    return await startServer({
      rawPatch: PATCH,
      gitRef: "reading.diff",
      diffType: "static-patch",
      origin: runtime === "Pi" ? "pi" : "claude-code",
      htmlContent: "<html></html>",
      ...extra,
    });
  };
  const askReferences = async (root: string, patch: string, from = root) => {
    const server = await start({
      rawPatch: patch,
      patchBacking: await resolvePatchBacking(gitRuntime, patch, from),
    });
    try {
      const response20 = await post(`${server.url}/api/code-nav/resolve`, {
        symbol: "marker",
        filePath: "a.ts",
        line: 1,
        charStart: 0,
        side: "new",
        language: "typescript",
      });
      const {
        definitions,
        references,
        complete,
        unsearchedFiles,
        searchScope,
      } = fields(await response20.json());
      const hits = [...rows(definitions), ...rows(references)].map(
        (hit) => `${String(hit.filePath)}:${String(hit.line)}`
      );
      return { hits, complete, unsearchedFiles, searchScope };
    } finally {
      server.stop();
    }
  };

  /** Every hit for `symbol` as "path:line kind text", from a review of `patch` in the repository at `root`. */
  const review = async (
    root: string,
    patch: string,
    check: (
      find: (symbol: string) => Promise<string[]>,
      read: (path: string) => Promise<Record<string, unknown>>,
      hover: (symbol: string) => Promise<Record<string, unknown>>
    ) => Promise<void>
  ) => {
    const patchBacking = await resolvePatchBacking(gitRuntime, patch, root);
    expect(patchBacking.kind).toBe("checkout");
    const server = await start({ rawPatch: patch, patchBacking });
    const ask = async (route: string, symbol: string) => {
      const response = await post(`${server.url}/api/code-nav/${route}`, {
        symbol,
        filePath: "a.ts",
        line: 1,
        charStart: 0,
        side: "new",
        language: "typescript",
      });
      expect(response.status).toBe(200);
      return fields(await response.json());
    };
    try {
      await check(
        async (symbol) => {
          const { definitions, references } = await ask("resolve", symbol);
          return [...rows(definitions), ...rows(references)].map(
            (hit) =>
              `${String(hit.filePath)}:${String(hit.line)} ${String(hit.kind)} ${String(hit.snippet)}`
          );
        },
        async (path) => {
          const response26 = await fetch(
            `${server.url}/api/file-content?path=${path}`
          );
          return fields(await response26.json());
        },
        async (symbol) => await ask("hover", symbol)
      );
    } finally {
      server.stop();
    }
  };

  describe(`static patch references (${runtime})`, () => {
    test("resolve finds the definition and uses the patch shows", async () => {
      const server = await start();
      try {
        const response = await post(
          `${server.url}/api/code-nav/resolve`,
          REQUEST
        );
        expect(response.status).toBe(200);
        const result = fields(await response.json());
        expect(result.backend).toBe("search");
        expect(result.searchScope).toBe("patch");
        expect(
          rows(result.definitions).map((hit) => [hit.filePath, hit.line])
        ).toEqual([["src/pay.ts", 12]]);
        expect(
          rows(result.references).map((hit) => [hit.filePath, hit.line])
        ).toEqual([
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
        const response = await post(
          `${server.url}/api/code-nav/hover`,
          REQUEST
        );
        expect(response.status).toBe(200);
        const result = fields(await response.json());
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
      test.if(hasRipgrep)(
        `with a checkout where the patch is ${applied ? "applied" : "not applied"}, finds it all at the reviewed lines`,
        async () => {
          const { root, patch } = repoWithPatch(applied);
          const server = await start({
            rawPatch: patch,
            patchBacking: { kind: "checkout", root },
          });
          const request = {
            symbol: "charge",
            filePath: "src/pay.ts",
            line: 3,
            charStart: 16,
            side: "new",
            language: "typescript",
          };
          try {
            const response2 = await post(
              `${server.url}/api/code-nav/resolve`,
              request
            );
            const result = fields(await response2.json());
            expect(result.searchScope).toBe("head");
            // One definition: the one under review, never the one it replaces.
            expect(
              places(
                z
                  .array(z.object({ filePath: z.string(), line: z.number() }))
                  .parse(result.definitions)
              )
            ).toEqual(["src/pay.ts:3"]);
            expect(
              places(
                z
                  .array(z.object({ filePath: z.string(), line: z.number() }))
                  .parse(result.references)
              )
            ).toEqual([
              // only in the patch
              "src/added.ts:1",
              // outside the hunks, moved by the patch
              "src/pay.ts:35",
              // only in the repository
              "src/unchanged.ts:1",
              "src/unchanged.ts:2",
            ]);
            const response3 = await post(
              `${server.url}/api/code-nav/hover`,
              request
            );
            const hover = fields(await response3.json());
            expect(hover.alternateDefinition).toBeNull();
            expect(hover.definition).toMatchObject({
              line: 3,
              signature: "export function charge(amount: number) {",
              doc: "Added above.\nCharges the card.",
            });
          } finally {
            server.stop();
          }
        }
      );
    }

    test("a checkout serves reviewed and unchanged files, and turns nothing else on", async () => {
      const { root, patch, reviewedPay } = repoWithPatch(false);
      const outside = tempDir();
      writeFileSync(join(outside, "secret.ts"), "secret\n");
      symlinkSync(outside, join(root, "linked"));
      const server = await start({
        rawPatch: patch,
        patchBacking: { kind: "checkout", root },
      });
      const get = async (path: string) => await fetch(`${server.url}${path}`);
      try {
        const response4 = await get("/api/diff");
        const { snapshotId, agentCwd, gitContext, sourceKind } = fields(
          await response4.json()
        );
        expect({ agentCwd, gitContext, sourceKind }).toEqual({
          agentCwd: undefined,
          gitContext: undefined,
          sourceKind: "patch",
        });

        const response5 = await get(
          `/api/file-content?path=src/pay.ts&snapshot=${encodeURIComponent(textValue(snapshotId))}`
        );
        const pay = fields(await response5.json());
        expect(pay.newContent).toBe(reviewedPay);
        expect(pay.oldContent).toStartWith(
          "export function charge(old: string)"
        );
        const response6 = await get("/api/file-content?path=src/unchanged.ts");
        const unchanged = fields(await response6.json());
        expect(unchanged.newContent).toContain("charge(2)");
        expect(unchanged.oldContent).toBe(unchanged.newContent);
        const response7 = await get("/api/code-nav/file?path=src/pay.ts");
        const payload = fields(await response7.json());
        expect(payload.content).toBe(reviewedPay);

        const response8 = await get("/api/file-content?path=linked/secret.ts");
        expect(await response8.json()).toEqual({
          oldContent: null,
          newContent: null,
        });
        const response9 = await get("/api/code-nav/file?path=linked/secret.ts");
        expect(response9.status).toBe(404);
        const response10 = await get("/api/code-nav/file?path=src/removed.ts");
        expect(response10.status).toBe(404);
        const response11 = await get("/api/file-content?path=../secret.ts");
        expect(response11.status).toBe(400);
        const response12 = await get("/api/code-nav/file?path=../secret.ts");
        expect(response12.status).toBe(400);
        const response13 = await get(
          "/api/file-content?path=src/pay.ts&snapshot=another"
        );
        expect(response13.status).toBe(409);

        const response14 = await post(`${server.url}/api/git-add`, {
          filePath: "src/pay.ts",
        });
        expect(response14.status).toBe(400);
        const response15 = await post(`${server.url}/api/open-in`, {
          filePath: "src/pay.ts",
          base: null,
          appId: "reveal",
        });
        expect(response15.status).toBe(400);
      } finally {
        server.stop();
      }
    });

    test.if(hasRipgrep)(
      "code an unapplied patch deletes is not offered, and what follows has its reviewed line",
      async () => {
        for await (const context of inOrder(["-U0", "-U3"])) {
          const { root, patch } = repoAndDiff(
            { "a.ts": "function gone() {}\nkeep();\nfunction last() {}\n" },
            (git, write) => {
              write("a.ts", "keep();\n");
              return git("diff", context);
            }
          );
          await review(root, patch, async (find, _read, hover) => {
            expect(await find("gone")).toEqual([]);
            expect(await find("last")).toEqual([]);
            expect(await find("keep")).toEqual(["a.ts:1 reference keep();"]);
            const result2 = await hover("gone");
            expect(result2.definition).toBeNull();
          });
        }
      }
    );

    test.if(hasRipgrep)(
      "a checkout that moved on, and a byte order mark, never bring back the replaced definition",
      async () => {
        for await (const mark of inOrder(["", "\uFEFF"])) {
          const filler = "// filler\n".repeat(20);
          const { root, patch, git, write } = repoAndDiff(
            { "a.ts": `${mark}function marker(old) {}\n${filler}marker(1);\n` },
            (runGit, writeFixture) => {
              writeFixture(
                "a.ts",
                `${mark}function marker(fresh) {}\n${filler}marker(1);\n`
              );
              return runGit("diff");
            }
          );
          write(
            "a.ts",
            `${mark}// above\n// above\nfunction marker(old) {}\n${filler}marker(1);\n`
          );
          git("commit", "-qam", "later");
          await review(root, patch, async (find, _read, hover) => {
            expect(await find("marker")).toEqual([
              "a.ts:1 definition function marker(fresh) {}",
              "a.ts:22 reference marker(1);",
            ]);
            const result3 = await hover("marker");
            expect(fields(result3.definition).signature).toBe(
              "function marker(fresh) {}"
            );
          });
        }
      }
    );

    test.if(hasRipgrep)(
      "a tracked file replaced by a symlink shows nothing of its target",
      async () => {
        const { root, patch } = repoAndDiff(
          { "a.ts": "const before = 1;\n" },
          (git, write) => {
            write("a.ts", "const marker = 1;\n");
            return git("diff");
          }
        );
        const outside = join(tempDir(), "outside.ts");
        writeFileSync(
          outside,
          "const before = 1;\nmarker('OUTSIDE');\nfunction OUTSIDE() {}\n"
        );
        rmSync(join(root, "a.ts"));
        symlinkSync(outside, join(root, "a.ts"));
        await review(root, patch, async (find, read, hover) => {
          expect(await find("marker")).toEqual([
            "a.ts:1 definition const marker = 1;",
          ]);
          expect(await find("OUTSIDE")).toEqual([]);
          const result4 = await hover("OUTSIDE");
          expect(result4.definition).toBeNull();
          const result5 = await read("a.ts");
          expect(result5.newContent).toBe("const marker = 1;\n");
        });
      }
    );

    test.if(hasRipgrep)(
      "a twice-changed file is searched in its last version, and one only moved or copied not at all",
      async () => {
        const { root, patch } = repoAndDiff(
          {
            "a.ts": "function marker(a) {}\n",
            "prev.ts": "marker(0);\n",
            "original.ts": "marker(7);\n",
          },
          (git, write) => {
            write("a.ts", "function marker(b) {}\n");
            git("mv", "prev.ts", "next.ts");
            write("copied.ts", "marker(7);\n");
            git("add", "-A");
            git("commit", "-q", "-m", "one");
            write("a.ts", "\nfunction marker(c) {}\n");
            git("commit", "-qam", "two");
            return git(
              "format-patch",
              "--stdout",
              "-C",
              "--find-copies-harder",
              "-2"
            );
          }
        );
        expect(patch).toContain("copy from original.ts");
        await review(root, patch, async (find, read, hover) => {
          const result6 = await find("marker");
          expect(result6.toSorted()).toEqual([
            "a.ts:2 definition function marker(c) {}",
            "original.ts:1 reference marker(7);",
          ]);
          const result7 = await hover("marker");
          expect(fields(result7.definition).signature).toBe(
            "function marker(c) {}"
          );
          expect(await read("a.ts")).toEqual({
            oldContent: "function marker(b) {}\n",
            newContent: "\nfunction marker(c) {}\n",
          });
          for await (const path of inOrder([
            "next.ts",
            "prev.ts",
            "copied.ts",
          ])) {
            expect(await read(path)).toEqual({
              oldContent: null,
              newContent: null,
            });
          }
          const result8 = await read("original.ts");
          expect(result8.newContent).toBe("marker(7);\n");
        });
      }
    );

    test.if(hasRipgrep)(
      "a definition after more uses than ripgrep lists is still found in a file the patch leaves alone",
      async () => {
        const { root, patch } = repoAndDiff(
          {
            "a.ts": "const before = 1;\n",
            "all.ts": `${uses("fits", 50)}export function fits() {}\n`,
            "cut.ts": `${uses("late", 51)}export function late() {}\n`,
            "far.ts": `${uses("deep", 400)}/* é */ export function deep() {}\n`,
          },
          (git, write) => {
            write("a.ts", "const after = 1;\n");
            return git("diff");
          }
        );
        const server = await start({
          rawPatch: patch,
          patchBacking: await resolvePatchBacking(gitRuntime, patch, root),
        });
        try {
          const answers = await Promise.all(
            ["fits", "late", "deep"].map(async (symbol) => {
              const response16 = await post(
                `${server.url}/api/code-nav/resolve`,
                {
                  symbol,
                  filePath: "a.ts",
                  line: 1,
                  charStart: 0,
                  side: "new",
                  language: "typescript",
                }
              );
              const { definitions, references, stats } = fields(
                await response16.json()
              );
              return [
                rows(definitions).map(
                  (hit: Record<string, unknown>) =>
                    `${String(hit.filePath)}:${String(hit.line)}:${String(hit.column)}`
                ),
                rows(references).length,
                fields(stats).capped,
              ];
            })
          );
          expect(answers).toEqual([
            [["all.ts:51:16"], 50, false],
            [["cut.ts:52:16"], 50, true],
            [["far.ts:401:24"], 50, true],
          ]);
        } finally {
          server.stop();
        }
      }
    );

    test.if(hasRipgrep)(
      "a ripgrep config that follows symlinks leaks nothing from outside the repository",
      async () => {
        const outside = tempDir();
        writeFileSync(
          join(outside, "secret.ts"),
          "export function marker() {}\n"
        );
        writeFileSync(join(outside, "ripgreprc"), "--follow\n");
        const { root, patch } = repoAndDiff(
          { "a.ts": "const before = 1;\n", "b.ts": "marker(1);\n" },
          (git, write) => {
            write("a.ts", "const after = 1;\n");
            return git("diff");
          }
        );
        symlinkSync(join(outside, "secret.ts"), join(root, "link.ts"));
        process.env.RIPGREP_CONFIG_PATH = join(outside, "ripgreprc");
        await review(root, patch, async (find) => {
          expect(await find("marker")).toEqual(["b.ts:1 reference marker(1);"]);
        });
      }
    );

    test.if(hasRipgrep)(
      "the same line has the same column in a patched file and in one ripgrep searched",
      async () => {
        const line = "/* \u00E9\u{1F600} */ export function marker() {}\n";
        const { root, patch } = repoAndDiff(
          { "a.ts": "before\n", "b.ts": line },
          (git, write) => {
            write("a.ts", line);
            return git("diff");
          }
        );
        const server = await start({
          rawPatch: patch,
          patchBacking: await resolvePatchBacking(gitRuntime, patch, root),
        });
        try {
          const response17 = await post(`${server.url}/api/code-nav/resolve`, {
            symbol: "marker",
            filePath: "a.ts",
            line: 1,
            charStart: 0,
            side: "new",
            language: "typescript",
          });
          const { definitions } = fields(await response17.json());
          expect(
            rows(definitions).map((hit: Record<string, unknown>) => [
              hit.filePath,
              hit.column,
            ])
          ).toEqual([
            ["a.ts", line.indexOf("marker")],
            ["b.ts", line.indexOf("marker")],
          ]);
        } finally {
          server.stop();
        }
      }
    );

    test.if(hasRipgrep)(
      "a file that is not UTF-8 is searched with the rest",
      async () => {
        const { root, patch } = repoAndDiff(
          { "a.py": "def marker(): return 0\n", "b.py": "" },
          (git, write) => {
            write("a.py", "def marker(): return 1\n");
            return git("diff");
          }
        );
        writeFileSync(
          join(root, "b.py"),
          Buffer.from("# coding: latin-1\nmarker() # caf\u00E9\n", "latin1")
        );
        const server = await start({
          rawPatch: patch,
          patchBacking: await resolvePatchBacking(gitRuntime, patch, root),
        });
        try {
          const ask = {
            symbol: "marker",
            filePath: "a.py",
            line: 1,
            charStart: 4,
            side: "new",
            language: "python",
          };
          const resolved = await post(
            `${server.url}/api/code-nav/resolve`,
            ask
          );
          expect(resolved.status).toBe(200);
          const { definitions, references, searchScope } = fields(
            await resolved.json()
          );
          expect(searchScope).toBe("head");
          expect(
            rows(definitions).map(
              (hit: Record<string, unknown>) =>
                `${String(hit.filePath)}:${String(hit.line)}`
            )
          ).toEqual(["a.py:1"]);
          expect(
            rows(references).map((hit: Record<string, unknown>) => [
              hit.filePath,
              hit.line,
              hit.snippet,
            ])
          ).toEqual([["b.py", 2, "marker() # caf\uFFFD"]]);
          const hover = await post(`${server.url}/api/code-nav/hover`, ask);
          const payload2 = fields(await hover.json());
          expect([hover.status, fields(payload2.definition).filePath]).toEqual([
            200,
            "a.py",
          ]);
        } finally {
          server.stop();
        }
      }
    );

    test("a file is read whatever the next mail's message looks like, by both routes", async () => {
      const { root, patch } = repoAndDiff(
        { "a.ts": "before();\n", "b.ts": "function old() {}\n" },
        (git, write) => {
          write("b.ts", "function reviewed() {}\n");
          git("commit", "-qam", "edit");
          write("a.ts", "after();\n");
          git(
            "commit",
            "-qam",
            "change\n\nBinary files are no longer read.\n@@ -1 +1 @@ is how a hunk starts."
          );
          return git("format-patch", "--stdout", "-M", "-2");
        }
      );
      const server = await start({
        rawPatch: patch,
        patchBacking: await resolvePatchBacking(gitRuntime, patch, root),
      });
      try {
        const reviewed = "function reviewed() {}\n";
        const response18 = await fetch(
          `${server.url}/api/file-content?path=b.ts`
        );
        expect(await response18.json()).toEqual({
          oldContent: "function old() {}\n",
          newContent: reviewed,
        });
        const response19 = await fetch(
          `${server.url}/api/code-nav/file?path=b.ts`
        );
        expect(await response19.json()).toEqual({ content: reviewed });
      } finally {
        server.stop();
      }
    });

    test.if(hasRipgrep)(
      "a file that was binary before a later commit's text opens by both routes, where its references are",
      async () => {
        const tail = `${"// padding\n".repeat(15)}function widget() {}\n`;
        const { root, patch } = repoAndDiff(
          { "a.ts": "before();\n", "b.ts": "binary\0old\n" },
          (git, write) => {
            write("a.ts", "after();\n");
            for (const word of ["first", "second"]) {
              write("b.ts", `// ${word}\n${tail}`);
              git("commit", "-qam", word);
            }
            return git("format-patch", "--stdout", "-2");
          }
        );
        expect(patch).toContain("GIT binary patch");
        await review(root, patch, async (find, read) => {
          expect(await find("widget")).toEqual([
            "b.ts:17 definition function widget() {}",
          ]);
          const result9 = await read("b.ts");
          expect(result9.newContent).toBe(`// second\n${tail}`);
        });
      }
    );

    test.if(hasRipgrep)(
      "a moved file is not searched in any version of its old name",
      async () => {
        const { root, git, write } = repoAndDiff(
          { "a.ts": "before();\n", "old.ts": "function reviewed() {}\n" },
          (runGit, writeFixture) => {
            runGit("checkout", "-qb", "reviewed");
            runGit("mv", "old.ts", "new.ts");
            writeFixture("a.ts", "after();\n");
            runGit("commit", "-qam", "reviewed");
            runGit("checkout", "-qb", "parallel", "HEAD~1");
            return "";
          }
        );
        write("old.ts", "function unrelated() {}\n");
        git("commit", "-qam", "parallel");
        await review(
          root,
          git("diff", "-M", "reviewed~1", "reviewed"),
          async (find) => {
            expect(await find("unrelated")).toEqual([]);
            expect(await find("reviewed")).toEqual([]);
          }
        );
      }
    );

    for (const [killed, stub] of [
      ["", '[ "$1" = --version ] || kill -TERM $$'],
      // Enough uses for a second search, of definitions only.
      [
        " while it looks for definitions past the uses it listed",
        `for arg; do [ "$arg" = --regexp ] && kill -TERM $$; done\nexec '${Bun.which("rg")}' "$@"`,
      ],
    ] as const) {
      test.if(process.platform !== "win32" && hasRipgrep)(
        `a ripgrep that is killed${killed} leaves the patch's own answer, marked as not complete`,
        async () => {
          const { root, patch } = repoAndDiff(
            {
              "a.ts": "before();\n",
              "unchanged.ts": `${"after();\n".repeat(150)}function after() {}\n`,
            },
            (git, write) => {
              write("a.ts", "function after() {}\n");
              return git("diff");
            }
          );
          const bin = tempDir();
          writeFileSync(join(bin, "rg"), `#!/bin/sh\n${stub}\n`, {
            mode: 0o700,
          });
          // In a process of its own: Bun looks programs up in the PATH it was started with.
          const script = `
        const { startReviewServer } = await import(${JSON.stringify(join(import.meta.dir, runtime === "Pi" ? "../../apps/pi-extension/server" : "./review"))});
        const server = await startReviewServer({ rawPatch: ${JSON.stringify(patch)}, gitRef: "reading.diff", diffType: "static-patch", origin: "pi", htmlContent: "<html></html>",
          patchBacking: ${JSON.stringify(await resolvePatchBacking(gitRuntime, patch, root))} });
        const body = { symbol: "after", filePath: "a.ts", line: 1, charStart: 9, side: "new", language: "typescript" };
        const response = await fetch(server.url + "/api/code-nav/resolve", { method: "POST", body: JSON.stringify(body) });
        console.log("ANSWER " + await response.text());
        server.stop();
        process.exit(0);`;
          const child = Bun.spawn([process.execPath, "-e", script], {
            env: {
              ...process.env,
              PATH: `${bin}:${process.env.PATH}`,
              PLANNOTATOR_DATA_DIR: tempDir(),
              PLANNOTATOR_REMOTE: "0",
              PLANNOTATOR_PORT: await freePort(),
              PLANNOTATOR_UPDATE_CHECK: "0",
              PLANNOTATOR_AI: "disabled",
            },
            stdout: "pipe",
            stderr: "pipe",
          });
          const [stdout, stderr] = await Promise.all([
            new Response(child.stdout).text(),
            new Response(child.stderr).text(),
          ]);
          const answer = fields(
            JSON.parse(
              /^ANSWER (?<capture1>.*)$/mu.exec(stdout)?.[1] ??
                JSON.stringify({ stdout, stderr })
            )
          );
          expect(answer).toMatchObject({
            backend: "search",
            searchScope: "patch",
            complete: false,
            references: [],
            stats: { capped: false },
          });
          expect(
            rows(answer.definitions).map(
              (hit: Record<string, unknown>) =>
                `${String(hit.filePath)}:${String(hit.line)}`
            )
          ).toEqual(["a.ts:1"]);
        },
        30_000
      );
    }

    test.if(hasRipgrep)(
      "a hunk that points outside its file, or a file over the limit, costs only that file",
      async () => {
        const { root, patch } = repoAndDiff(
          { "a.ts": "const before = 1;\n" },
          (git, write) => {
            write("a.ts", "const marker = 1;\n");
            write("big.ts", `${"x".repeat(5 * 1024 * 1024)}\n`);
            git("add", "-A");
            return git("diff", "--cached");
          }
        );
        const malformed =
          "diff --git a/b.ts b/b.ts\nnew file mode 100644\nindex 0000000..abcdef1\n--- /dev/null\n+++ b/b.ts\n@@ -1000000,0 +1000001 @@\n+marker\n";
        await review(root, patch + malformed, async (find, read) => {
          expect(await find("marker")).toContain(
            "a.ts:1 definition const marker = 1;"
          );
          const nothing = { oldContent: null, newContent: null };
          expect([await read("b.ts"), await read("big.ts")]).toEqual([
            nothing,
            nothing,
          ]);
        });
      },
      20_000
    );

    test.if(hasRipgrep)(
      "files the patch only moves, copies or changes the mode of are counted, unless an earlier commit wrote them",
      async () => {
        const files = {
          "a.ts": "before();\n",
          "old.ts": "function marker() {}\n",
          "tool.ts": "marker(1);\n",
          "notes.md": "marker\n",
          "used.ts": "marker(2);\n",
        };

        const only = repoAndDiff(files, (git, write) => {
          move(git, write);
          git("add", "a.ts");
          return git("diff", "--cached", "-M");
        });
        // Nothing is guessed from disk; the Markdown file is of another language than the one searched.
        expect(await askReferences(only.root, only.patch)).toEqual({
          hits: ["used.ts:1"],
          complete: false,
          unsearchedFiles: 2,
          searchScope: "head",
        });
        // A search of the patch alone already says that is all it covers.
        expect(await askReferences(only.root, only.patch, tempDir())).toEqual({
          hits: [],
          complete: true,
          unsearchedFiles: undefined,
          searchScope: "patch",
        });

        const edited = repoAndDiff(files, (git, write) => {
          write("old.ts", "// Marks.\nfunction marker() {}\n");
          write("tool.ts", "marker(1);\nmarker(3);\n");
          git("commit", "-qam", "edit");
          move(git, write);
          git("add", "a.ts");
          git("commit", "-qm", "move");
          return git("format-patch", "--stdout", "-M", "-2");
        });
        expect(await askReferences(edited.root, edited.patch)).toEqual({
          hits: ["moved.ts:2", "tool.ts:1", "tool.ts:2", "used.ts:1"],
          complete: true,
          unsearchedFiles: undefined,
          searchScope: "head",
        });
      }
    );

    test.if(hasRipgrep)(
      "definitions are found under a file's current name, however `git log` prints the commits",
      async () => {
        const short = [
          "-c",
          "core.abbrev=6",
          "log",
          "-p",
          "--abbrev-commit",
          "-2",
        ];
        for await (const log of inOrder([
          ["log", "-p", "--oneline", "-2"],
          ["log", "-p", "--oneline", "--decorate=short", "-2"],
          short,
        ])) {
          const { root, patch } = repoAndDiff(
            { "a.ts": "before();\n", "other.ts": "unrelated();\n" },
            (git, write) => {
              write("a.ts", "function marker() {}\n");
              git("commit", "-qam", "edit");
              git("mv", "a.ts", "moved.ts");
              git("commit", "-qm", "move");
              return git(...log);
            }
          );
          const server = await start({
            rawPatch: patch,
            patchBacking: await resolvePatchBacking(gitRuntime, patch, root),
          });
          try {
            const response21 = await post(
              `${server.url}/api/code-nav/resolve`,
              {
                symbol: "marker",
                filePath: "moved.ts",
                line: 1,
                charStart: 9,
                side: "new",
                language: "typescript",
              }
            );
            const { definitions, unsearchedFiles = 0 } = fields(
              await response21.json()
            );
            expect({
              log,
              found: rows(definitions).map(
                (hit: Record<string, unknown>) =>
                  `${String(hit.filePath)}:${String(hit.line)}`
              ),
              unsearchedFiles,
            }).toEqual({ log, found: ["moved.ts:1"], unsearchedFiles: 0 });
          } finally {
            server.stop();
          }
        }
      },
      20_000
    );

    for (const [name, days, log, edited] of [
      ["`git log -p` with a rebased commit's older date", [5, 3, 10], ["-3"]],
      [
        "`git log -p` of a rename with an edit, its date after the new file's,",
        [3, 2],
        ["-2"],
        "function original() {}\nextra();\n",
      ],
    ] as const) {
      test.if(hasRipgrep)(
        `${name} does not give a new file's code to the one that had its name`,
        async () => {
          const { root, patch } = repoAndDiff(
            { "a.ts": "function original() {}\n", "z.ts": "before();\n" },
            (git, write) => {
              const changes = [
                () => {
                  git("mv", "a.ts", "impl.ts");
                  if (edited) {
                    write("impl.ts", edited);
                  }
                },
                () => {
                  write("a.ts", "function brandNew() {}\n");
                },
                () => {
                  write("z.ts", "after();\n");
                },
              ];
              for (const [i, day] of days.entries()) {
                defined(defined(changes)[i])();
                // Only content that was there before ties a patch to its repository.
                if (i === days.length - 1) {
                  defined(defined(changes)[2])();
                }
                git("add", "-A");
                git(
                  "commit",
                  "-qm",
                  `change ${i}`,
                  `--date=2026-01-${String(day).padStart(2, "0")}T10:00:00Z`
                );
              }
              return git("log", "-p", "-M", ...log);
            }
          );
          await review(root, patch, async (find) => {
            expect(await find("brandNew")).toEqual([
              "a.ts:1 definition function brandNew() {}",
            ]);
          });
        }
      );
    }

    test.if(hasRipgrep)(
      "a `git log --author` that leaves out commits in between shows no code of a file that was renamed since",
      async () => {
        const padding = "step();\n".repeat(20);
        const { root, patch, git } = repoAndDiff(
          { "shared.ts": "v0();\n" },
          (runGit, write) => {
            const commit = (author: string) => {
              runGit("add", "-A");
              runGit(
                "commit",
                "-qm",
                "change",
                `--author=${author} <${author}@example.invalid>`
              );
            };
            write("a.ts", `function firstDraft() {}\n${padding}`);
            write("shared.ts", "v1();\n");
            commit("me");
            write("a.ts", `function reviewed() {}\n${padding}`);
            write("shared.ts", "v2();\n");
            commit("colleague");
            runGit("mv", "a.ts", "impl.ts");
            write("impl.ts", `function reviewed() {}\n${padding}extra();\n`);
            write("shared.ts", "v3();\n");
            commit("me");
            runGit("tag", "tip");
            return runGit("log", "-p", "-M", "--author=me@", "-2");
          }
        );
        expect(patch.match(/^commit /gmu)).toHaveLength(2);
        // The versions of the commits left out are only in the history of these.
        git("reset", "-q", "--hard", "tip");
        await review(root, patch, async (find, read) => {
          expect(await find("firstDraft")).toEqual([]);
          expect(await find("reviewed")).toEqual([
            "impl.ts:1 definition function reviewed() {}",
          ]);
          const result10 = await read("shared.ts");
          expect(result10.newContent).toBe("v3();\n");
        });
      }
    );

    for (const series of [
      ["log", "-p"],
      ["format-patch", "--stdout"],
    ]) {
      test.if(hasRipgrep)(
        `a \`git ${series[0]} --author\` without the edit in between shows a deleted file as deleted`,
        async () => {
          const { root, patch } = seriesWithoutColleague(
            { "shared.ts": "const version = 0;\n" },
            series,
            [
              [
                "me",
                (_, write) => {
                  write("temp.ts", "function deadDraft() {}\n");
                  write("shared.ts", "const version = 1;\n");
                },
              ],
              [
                "colleague",
                (_, write) => {
                  write("temp.ts", "function rewritten() {}\n");
                  write("shared.ts", "const version = 2;\n");
                },
              ],
              [
                "me",
                (git, write) => {
                  git("rm", "-q", "temp.ts");
                  write("shared.ts", "const version = 3;\n");
                },
              ],
            ]
          );
          expect(
            patch.match(/^(?:new|deleted) file mode/gmu)?.toSorted()
          ).toEqual(["deleted file mode", "new file mode"]);
          expect(
            patchFileOwners(parseDiffToFiles(patch)).get("temp.ts")?.status
          ).toBe("deleted");
          await review(root, patch, async (find, read) => {
            expect(await find("deadDraft")).toEqual([]);
            const result11 = await read("shared.ts");
            expect(result11.newContent).toBe("const version = 3;\n");
          });
        }
      );
    }

    for (const series of [
      ["log", "-p"],
      ["format-patch", "--stdout"],
    ]) {
      test.if(hasRipgrep)(
        `a \`git ${series[0]} --author\` without the commit that brings a deleted file back shows it, and the newest version beside it`,
        async () => {
          const { root, patch } = seriesWithoutColleague(
            { "shared.ts": "const v = 0;\n", "script.sh": "#!/bin/sh\nrun\n" },
            series,
            [
              [
                "me",
                (git, write) => {
                  git("rm", "-q", "script.sh");
                  write("shared.ts", "const v = 1;\n");
                },
              ],
              [
                "colleague",
                (_, write) => {
                  write("script.sh", "#!/bin/sh\nrun again\n");
                  write("shared.ts", "const v = 2;\n");
                },
              ],
              // With file modes off, `git add -A` keeps the one set here.
              [
                "me",
                (git, write) => {
                  git("config", "core.fileMode", "false");
                  git("update-index", "--chmod=+x", "script.sh");
                  write("shared.ts", "const v = 3;\n");
                },
              ],
            ]
          );
          expect(
            patch.match(/^(?:deleted file mode|new mode) .*$/gmu)?.toSorted()
          ).toEqual(["deleted file mode 100644", "new mode 100755"]);
          expect(
            patchFileOwners(parseDiffToFiles(patch)).get("script.sh")?.status
          ).toBe("modified");
          await review(root, patch, async (_find, read) => {
            const result12 = await read("shared.ts");
            expect(result12.newContent).toBe("const v = 3;\n");
          });
        }
      );

      test.if(hasRipgrep)(
        `a \`git ${series[0]} --author\` without the commit that deletes renamed files shows only the new files under their names`,
        async () => {
          const padding = "step();\n".repeat(20);
          const { root, patch, git } = seriesWithoutColleague(
            {
              "old.ts": `function ghostOriginal() {}\n${padding}`,
              "pure.ts": `function ghostMoved() {}\n${padding}`,
            },
            series,
            [
              [
                "me",
                (runGit, write) => {
                  runGit("mv", "old.ts", "a.ts");
                  write("a.ts", `function ghostRenamed() {}\n${padding}`);
                  runGit("mv", "pure.ts", "b.ts");
                },
              ],
              [
                "colleague",
                (runGit) => {
                  runGit("rm", "-q", "a.ts", "b.ts");
                },
              ],
              [
                "me",
                (_, write) => {
                  write("a.ts", "function brandNewA() {}\n");
                  write("b.ts", "function brandNewB() {}\n");
                },
              ],
            ]
          );
          expect(
            patch.match(/^(?:rename to|new file mode) .*$/gmu)?.toSorted()
          ).toEqual([
            "new file mode 100644",
            "new file mode 100644",
            "rename to a.ts",
            "rename to b.ts",
          ]);
          const answers = async (from: string) => {
            const server = await start({
              rawPatch: patch,
              patchBacking: await resolvePatchBacking(gitRuntime, patch, from),
            });
            try {
              const found: Record<string, unknown> = {};
              for await (const symbol of inOrder([
                "ghostOriginal",
                "ghostRenamed",
                "ghostMoved",
                "brandNewA",
                "brandNewB",
              ])) {
                const localASK = {
                  symbol,
                  filePath: "a.ts",
                  line: 1,
                  charStart: 9,
                  side: "new",
                  language: "typescript",
                };
                const response22 = await post(
                  `${server.url}/api/code-nav/resolve`,
                  localASK
                );
                const {
                  definitions,
                  references,
                  complete,
                  unsearchedFiles = 0,
                  searchScope,
                } = fields(await response22.json());
                const response23 = await post(
                  `${server.url}/api/code-nav/hover`,
                  localASK
                );
                const { definition } = fields(await response23.json());
                found[symbol] = [
                  [...rows(definitions), ...rows(references)].map(
                    (hit: Record<string, unknown>) =>
                      `${String(hit.filePath)}:${String(hit.line)}`
                  ),
                  definition === null
                    ? null
                    : (fields(definition).signature ?? null),
                  complete,
                  unsearchedFiles,
                  searchScope,
                ];
              }
              return found;
            } finally {
              server.stop();
            }
          };
          expect(await answers(tempDir())).toEqual(expected("patch"));
          expect(await answers(root)).toEqual(expected("head"));
          // Not applied: the files are on disk under the names they gave up.
          git("reset", "-q", "--hard", "tip~3");
          expect(await answers(root)).toEqual(expected("head"));
        },
        20_000
      );
    }

    for (const [verb, takeAway, edited] of [
      [
        "renamed",
        ["mv", "a.ts", "impl.ts"],
        ["impl.ts:1 definition function oldEdited() {}"],
      ],
      ["deleted", ["rm", "-q", "a.ts"], []],
    ] as const) {
      test.if(hasRipgrep)(
        `a \`git log --author\` shows the new file under a name that a colleague ${verb}`,
        async () => {
          const padding = "step();\n".repeat(20);
          const { root, patch } = seriesWithoutColleague(
            { "a.ts": `function start() {}\n${padding}` },
            ["log", "-p"],
            [
              [
                "me",
                (_, write) => {
                  write("a.ts", `function oldEdited() {}\n${padding}`);
                },
              ],
              [
                "colleague",
                (git) => {
                  git(...takeAway);
                },
              ],
              [
                "me",
                (_, write) => {
                  write("a.ts", "function brandNew() {}\n");
                },
              ],
            ]
          );
          expect(patch.match(/^commit /gmu)).toHaveLength(2);
          expect(
            patchFileOwners(parseDiffToFiles(patch)).get("a.ts")?.patch
          ).toContain("+function brandNew() {}");
          await review(root, patch, async (find, read) => {
            expect(await find("brandNew")).toEqual([
              "a.ts:1 definition function brandNew() {}",
            ]);
            expect(await find("oldEdited")).toEqual([...edited]);
            const result13 = await read("a.ts");
            expect(result13.newContent).toBe("function brandNew() {}\n");
          });
        }
      );
    }

    test.if(hasRipgrep)(
      "a `git log` of two merged branches shows the version of the newer commit",
      async () => {
        const { root, patch } = repoAndDiff(
          { "a.ts": lines("a", "a"), "z.ts": lines("z", "z") },
          (git, write) => {
            git("checkout", "-qb", "mainline");
            write("a.ts", lines("a", "mainline"));
            write("z.ts", lines("mainline", "z"));
            git("commit", "-qam", "mainline");
            git("checkout", "-qb", "feature", "HEAD~1");
            write("b.ts", lines("a", "copied"));
            write("z.ts", lines("z", "feature"));
            git("add", "-A");
            git("commit", "-qm", "feature");
            // The first parent comes first when both were committed in the same second.
            git("merge", "-qm", "merge", "mainline");
            return git("log", "-p", "-C", "-C", "-3");
          }
        );
        expect(patch.match(/^ {4}\w+$|^copy from .*$/gmu)).toEqual([
          "    merge",
          "    feature",
          "copy from a.ts",
          "    mainline",
        ]);
        await review(root, patch, async (find, read) => {
          const result14 = await read("z.ts");
          expect(result14.newContent).toBe(lines("z", "feature"));
          expect(await find("feature")).toEqual([
            "z.ts:22 reference feature();",
          ]);
          expect(await find("mainline")).toEqual([
            "a.ts:22 reference mainline();",
          ]);
        });
      }
    );

    test("without a checkout there is no file to read", async () => {
      const server = await start();
      try {
        const response24 = await fetch(
          `${server.url}/api/code-nav/file?path=src/pay.ts`
        );
        expect(response24.status).toBe(400);
        const response25 = await fetch(
          `${server.url}/api/file-content?path=src/pay.ts`
        );
        expect(response25.status).toBe(400);
      } finally {
        server.stop();
      }
    });
  });
}
