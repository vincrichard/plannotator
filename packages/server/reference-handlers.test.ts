import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { hasValue } from "@plannotator/core/project";
import { readPlanFile } from "@plannotator/shared/doc-resolve";
import { z } from "zod";

import {
  handleDoc,
  handleDocExists,
  handleFileBrowserFiles,
} from "./reference-handlers";
import { defined } from "./test-values";

const { join, resolve } = nodePath;

const tempDirs: string[] = [];

const makeTempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

const writeTempFile = (
  root: string,
  relativePath: string,
  content = "x"
): string => {
  const full = join(root, relativePath);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
  return full;
};

const git = (cwd: string, ...args: string[]): void => {
  const result = spawnSync("git", args, { cwd, encoding: "utf-8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
};

const flattenTree = (nodes: unknown[]): string[] => {
  const paths: string[] = [];
  for (const raw of nodes) {
    const node = z
      .looseObject({
        type: z.string(),
        path: z.string().optional(),
        children: z.unknown().array().optional(),
      })
      .parse(raw);
    if (node.type === "file") {
      paths.push(defined(node.path));
    } else {
      paths.push(...flattenTree(node.children ?? []));
    }
  }
  return paths;
};

const postDocExists = async (
  body: unknown,
  options: { rootPath?: string; rootPaths?: string[] }
) => {
  const res = await handleDocExists(
    new Request("http://localhost/api/doc/exists", {
      method: "POST",
      body: JSON.stringify(body),
    }),
    options
  );
  return z
    .object({
      results: z.record(
        z.string(),
        z.union([
          z.object({ status: z.literal("found"), resolved: z.string() }),
          z.object({ status: z.literal("missing") }),
        ])
      ),
    })
    .parse(await res.json());
};

const getDoc = async (
  path: string,
  options: {
    base?: string;
    rootPaths?: string[];
    sourceSaveFilePath?: string;
    doc?: boolean;
  }
) => {
  const url = new URL("http://localhost/api/doc");
  url.searchParams.set("path", path);
  if (hasValue(options.base)) {
    url.searchParams.set("base", options.base);
  }
  if (options.doc === true) {
    url.searchParams.set("doc", "1");
  }
  return await handleDoc(new Request(url.toString()), {
    ...(options.rootPaths === undefined
      ? {}
      : { rootPaths: options.rootPaths }),
    ...(options.sourceSaveFilePath === undefined
      ? {}
      : { sourceSaveFilePath: options.sourceSaveFilePath }),
  });
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("handleDocExists", () => {
  test("does not reveal absolute files outside the allowed root", async () => {
    const root = makeTempDir("plannotator-doc-exists-root-");
    const outside = makeTempDir("plannotator-doc-exists-outside-");
    const secret = writeTempFile(outside, "secret.ts", "secret");

    const data = await postDocExists({ paths: [secret] }, { rootPath: root });

    expect(data.results[secret]).toEqual({ status: "missing" });
  });

  test("allows absolute files inside the allowed root", async () => {
    const root = makeTempDir("plannotator-doc-exists-root-");
    const file = writeTempFile(root, "src/app.ts", "app");

    const data = await postDocExists({ paths: [file] }, { rootPath: root });

    expect(data.results[file]).toEqual({ status: "found", resolved: file });
  });

  test("ignores an out-of-root base directory", async () => {
    const root = makeTempDir("plannotator-doc-exists-root-");
    const outside = makeTempDir("plannotator-doc-exists-outside-");
    writeTempFile(outside, "secret.ts", "secret");

    const data = await postDocExists(
      { base: outside, paths: ["secret.ts"] },
      { rootPath: root }
    );

    expect(data.results["secret.ts"]).toEqual({ status: "missing" });
  });

  test("resolves relative paths from an in-root base directory", async () => {
    const root = makeTempDir("plannotator-doc-exists-root-");
    const app = writeTempFile(root, "src/app.ts", "app");
    const base = resolve(root, "docs/nested");
    mkdirSync(base, { recursive: true });

    const data = await postDocExists(
      { base, paths: ["../../src/app.ts"] },
      { rootPath: root }
    );

    expect(data.results["../../src/app.ts"]).toEqual({
      status: "found",
      resolved: app,
    });
  });

  test("single-file annotate can validate repo paths outside the source file directory", async () => {
    const root = makeTempDir("plannotator-doc-exists-root-");
    const app = writeTempFile(root, "src/app.ts", "app");
    const sourceDir = join(root, "docs");
    mkdirSync(sourceDir, { recursive: true });

    const data = await postDocExists(
      { base: sourceDir, paths: ["src/app.ts"] },
      { rootPaths: [root, sourceDir] }
    );

    expect(data.results["src/app.ts"]).toEqual({
      status: "found",
      resolved: app,
    });
  });

  test("does not read a document through an out-of-root base directory", async () => {
    const root = makeTempDir("plannotator-doc-root-");
    const outside = makeTempDir("plannotator-doc-outside-");
    writeTempFile(outside, "secret.md", "secret");

    const res = await getDoc("secret.md", { base: outside, rootPaths: [root] });

    expect(res.status).toBe(404);
  });

  test("single-file source document returns current source-save metadata", async () => {
    const root = makeTempDir("plannotator-doc-root-");
    const source = writeTempFile(root, "docs/source.md", "source\n");

    const res = await getDoc(source, {
      rootPaths: [root],
      sourceSaveFilePath: source,
    });
    const data = z
      .looseObject({
        markdown: z.string().optional(),
        sourceSave: z
          .looseObject({
            enabled: z.boolean(),
            scope: z.string().optional(),
            path: z.string().optional(),
            hash: z.string().optional(),
          })
          .optional(),
      })
      .parse(await res.json());

    expect(res.status).toBe(200);
    expect(data.markdown).toBe("source\n");
    expect(data.sourceSave?.enabled).toBe(true);
    expect(data.sourceSave?.scope).toBe("single-file");
    expect(data.sourceSave?.path).toBe(realpathSync(source));
    expect(data.sourceSave?.hash).toStartWith("sha256:");
  });

  test("single-file source-save metadata is not added to other linked documents", async () => {
    const root = makeTempDir("plannotator-doc-root-");
    const source = writeTempFile(root, "docs/source.md", "source\n");
    const linked = writeTempFile(root, "docs/linked.md", "linked\n");

    const res = await getDoc(linked, {
      rootPaths: [root],
      sourceSaveFilePath: source,
    });
    const data = z
      .looseObject({
        markdown: z.string().optional(),
        sourceSave: z.unknown().optional(),
      })
      .parse(await res.json());

    expect(res.status).toBe(200);
    expect(data.markdown).toBe("linked\n");
    expect(data.sourceSave).toBeUndefined();
  });
});

describe("handleFileBrowserFiles", () => {
  test("returns git workspace status and keeps deleted tracked files in the tree", async () => {
    const root = makeTempDir("plannotator-files-root-");
    git(root, "init", "-b", "main");
    git(root, "config", "user.email", "test@test");
    git(root, "config", "user.name", "Test");
    writeTempFile(root, "docs/plan.md", "one\ntwo\n");
    writeTempFile(root, "docs/gone.md", "remove me\n");
    git(root, "add", "-A");
    git(root, "commit", "-m", "init");

    writeTempFile(root, "docs/plan.md", "one\nTWO\nthree\n");
    unlinkSync(join(root, "docs/gone.md"));
    writeTempFile(root, "docs/new.md", "new\n");

    const url = new URL("http://localhost/api/reference/files");
    url.searchParams.set("dirPath", join(root, "docs"));
    const res = await handleFileBrowserFiles(new Request(url.toString()));
    const data = treePayload.parse(await res.json());
    const realDocs = realpathSync(join(root, "docs"));

    expect(res.status).toBe(200);
    expect(flattenTree(data.tree).toSorted()).toEqual([
      "gone.md",
      "new.md",
      "plan.md",
    ]);
    expect(data.workspaceStatus.totals.files).toBe(3);
    expect(data.workspaceStatus.files[join(realDocs, "gone.md")]?.status).toBe(
      "deleted"
    );
    expect(data.workspaceStatus.files[join(realDocs, "new.md")]?.status).toBe(
      "untracked"
    );
    expect(
      data.workspaceStatus.files[join(realDocs, "plan.md")]?.additions
    ).toBe(2);
  });

  test("does not reintroduce git changes from excluded folders", async () => {
    const root = makeTempDir("plannotator-files-excluded-");
    git(root, "init", "-b", "main");
    git(root, "config", "user.email", "test@test");
    git(root, "config", "user.name", "Test");
    writeTempFile(root, "docs/visible.md", "visible\n");
    writeTempFile(root, "dist/generated.md", "before\n");
    git(root, "add", "-A");
    git(root, "commit", "-m", "init");

    writeTempFile(root, "dist/generated.md", "after\n");
    writeTempFile(root, "packages/app/node_modules/pkg/readme.md", "hidden\n");

    const url = new URL("http://localhost/api/reference/files");
    url.searchParams.set("dirPath", root);
    const res = await handleFileBrowserFiles(new Request(url.toString()));
    const data = treePayload.parse(await res.json());

    expect(res.status).toBe(200);
    expect(flattenTree(data.tree).toSorted()).toEqual(["docs/visible.md"]);
    expect(data.workspaceStatus.totals.files).toBe(0);
    expect(data.workspaceStatus.files).toEqual({});
  });

  test("caps large folder walks", async () => {
    const root = makeTempDir("plannotator-files-cap-");
    writeTempFile(root, "docs/a.md", "a\n");
    writeTempFile(root, "docs/b.md", "b\n");
    writeTempFile(root, "docs/c.md", "c\n");
    const previousLimit = process.env.PLANNOTATOR_FILE_BROWSER_MAX_FILES;
    process.env.PLANNOTATOR_FILE_BROWSER_MAX_FILES = "2";

    try {
      const url = new URL("http://localhost/api/reference/files");
      url.searchParams.set("dirPath", root);
      const res = await handleFileBrowserFiles(new Request(url.toString()));
      const data = z
        .looseObject({
          tree: z.unknown().array(),
          truncated: z.boolean(),
          fileLimit: z.number(),
        })
        .parse(await res.json());

      expect(res.status).toBe(200);
      expect(flattenTree(data.tree)).toHaveLength(2);
      expect(data.truncated).toBe(true);
      expect(data.fileLimit).toBe(2);
    } finally {
      if (previousLimit === undefined) {
        delete process.env.PLANNOTATOR_FILE_BROWSER_MAX_FILES;
      } else {
        process.env.PLANNOTATOR_FILE_BROWSER_MAX_FILES = previousLimit;
      }
    }
  });
});

describe("annotatable plain-text files (#1029)", () => {
  test("file browser lists config formats but not source code or .env", async () => {
    const root = makeTempDir("plannotator-files-annotatable-");
    writeTempFile(root, "docs/plan.md", "# plan\n");
    writeTempFile(root, "config.yaml", "key: value\n");
    writeTempFile(root, "settings.toml", "[table]\n");
    writeTempFile(root, "data.csv", "a,b\n1,2\n");
    writeTempFile(root, ".env.example", "API_KEY=\n");
    writeTempFile(root, ".env", "API_KEY=secret\n");
    writeTempFile(root, "app.ts", "export {};\n");

    const url = new URL("http://localhost/api/reference/files");
    url.searchParams.set("dirPath", root);
    const res = await handleFileBrowserFiles(new Request(url.toString()));
    const data = z
      .looseObject({ tree: z.unknown().array() })
      .parse(await res.json());

    expect(res.status).toBe(200);
    expect(flattenTree(data.tree).toSorted()).toEqual([
      ".env.example",
      "config.yaml",
      "data.csv",
      "docs/plan.md",
      "settings.toml",
    ]);
  });

  test("doc=1 serves a .yaml file as an annotatable markdown document", async () => {
    const root = makeTempDir("plannotator-doc-yaml-");
    const file = writeTempFile(root, "config.yaml", "key: value\n");

    const res = await getDoc(file, { rootPaths: [root], doc: true });
    const data = z
      .looseObject({
        markdown: z.string().optional(),
        codeFile: z.boolean().optional(),
        renderAs: z.string().optional(),
      })
      .parse(await res.json());

    expect(res.status).toBe(200);
    expect(data.codeFile).toBeUndefined();
    expect(data.markdown).toBe("key: value\n");
    expect(data.renderAs).toBe("markdown");
  });

  test("without doc=1, a .yaml path keeps the code-file popout response", async () => {
    const root = makeTempDir("plannotator-doc-yaml-code-");
    writeTempFile(root, "config.yaml", "key: value\n");

    const res = await getDoc("config.yaml", { rootPaths: [root] });
    const data = z
      .looseObject({
        codeFile: z.boolean().optional(),
        contents: z.string().optional(),
      })
      .parse(await res.json());

    expect(res.status).toBe(200);
    expect(data.codeFile).toBe(true);
    expect(data.contents).toBe("key: value\n");
  });

  test("non-code annotatable extensions serve as markdown without doc=1", async () => {
    const root = makeTempDir("plannotator-doc-csv-");
    writeTempFile(root, "data.csv", "a,b\n1,2\n");

    const res = await getDoc("data.csv", { rootPaths: [root] });
    const data = z
      .looseObject({
        markdown: z.string().optional(),
        codeFile: z.boolean().optional(),
      })
      .parse(await res.json());

    expect(res.status).toBe(200);
    expect(data.codeFile).toBeUndefined();
    expect(data.markdown).toBe("a,b\n1,2\n");
  });
});

describe("annotatable document size cap", () => {
  test("doc=1 rejects an oversized file with 413", async () => {
    const root = makeTempDir("plannotator-doc-cap-");
    const big = join(root, "huge.yaml");
    writeFileSync(big, `key: ${"x".repeat(2 * 1024 * 1024 + 1)}\n`);

    const res = await getDoc(big, { rootPaths: [root], doc: true });
    const data = z
      .looseObject({ error: z.string().optional() })
      .parse(await res.json());

    expect(res.status).toBe(413);
    expect(data.error).toBe("File too large (max 2MB)");
  });

  test("markdown fallback rejects an oversized .md with 413", async () => {
    const root = makeTempDir("plannotator-md-cap-");
    writeFileSync(
      join(root, "huge.md"),
      `# big\n${"x".repeat(2 * 1024 * 1024 + 1)}\n`
    );

    const res = await getDoc("huge.md", { rootPaths: [root] });
    const data = z
      .looseObject({ error: z.string().optional() })
      .parse(await res.json());

    expect(res.status).toBe(413);
    expect(data.error).toBe("File too large (max 2MB)");
  });

  test("base-relative branch rejects an oversized relative doc with 413", async () => {
    const root = makeTempDir("plannotator-base-cap-");
    writeFileSync(join(root, "big.txt"), "x".repeat(2 * 1024 * 1024 + 1));

    const res = await getDoc("big.txt", { rootPaths: [root], base: root });
    const data = z
      .looseObject({ error: z.string().optional() })
      .parse(await res.json());

    expect(res.status).toBe(413);
    expect(data.error).toBe("File too large (max 2MB)");
  });
});

const makeEscapeFixture = (): { root: string; outside: string } => {
  const root = makeTempDir("plannotator-symlink-root-");
  const outside = makeTempDir("plannotator-symlink-outside-");
  writeTempFile(outside, "secret.md", "SECRET-MD\n");
  writeTempFile(outside, "secret.html", "<p>SECRET-HTML</p>");
  writeTempFile(outside, "secret.ts", "// SECRET-TS\n");
  writeTempFile(outside, "deep.md", "SECRET-DEEP\n");
  writeTempFile(root, "sibling.md", "sibling\n");
  symlinkSync(join(outside, "secret.md"), join(root, "link.md"));
  symlinkSync(join(outside, "secret.html"), join(root, "link.html"));
  symlinkSync(join(outside, "secret.ts"), join(root, "link.ts"));
  symlinkSync(outside, join(root, "linkdir"));
  return { root, outside };
};

// Each branch resolves its own path, so a symlink escaping the root has to be
// denied on all six. A single-vector test passes against a fix that missed one.
describe("symlink containment", () => {
  const escapeVectors: {
    branch: string;
    path: (root: string) => string;
    withBase?: boolean;
  }[] = [
    { branch: "base-relative document", path: () => "link.md", withBase: true },
    { branch: "markdown resolver, bare name", path: () => "link.md" },
    {
      branch: "markdown resolver, absolute path",
      path: (root) => join(root, "link.md"),
    },
    { branch: "raw HTML", path: () => "link.html" },
    { branch: "code file", path: () => "link.ts" },
    { branch: "symlinked directory", path: () => "linkdir/deep.md" },
  ];

  for (const vector of escapeVectors) {
    test(`denies an escaping symlink via the ${vector.branch} branch`, async () => {
      const { root } = makeEscapeFixture();

      const res = await getDoc(vector.path(root), {
        rootPaths: [root],
        ...(vector.withBase === true ? { base: root } : {}),
      });

      expect(res.status).toBe(403);
      expect(await res.text()).not.toContain("SECRET");
    });
  }

  test("ordinary in-root siblings are still served", async () => {
    const { root } = makeEscapeFixture();

    const res = await getDoc("sibling.md", { rootPaths: [root] });
    const data = z
      .looseObject({ markdown: z.string().optional() })
      .parse(await res.json());

    expect(res.status).toBe(200);
    expect(data.markdown).toBe("sibling\n");
  });

  test("doc/exists reports an escaping symlink as missing, not found", async () => {
    const { root } = makeEscapeFixture();

    const data = await postDocExists(
      { paths: ["link.ts"] },
      { rootPath: root }
    );

    expect(data.results["link.ts"]).toEqual({ status: "missing" });
  });

  test("refuses a base directory that reaches outside the root through a symlink", async () => {
    const { root } = makeEscapeFixture();

    const res = await getDoc("deep.md", {
      rootPaths: [root],
      base: join(root, "linkdir"),
    });

    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("SECRET");
  });

  test("answers 403 for an escaping absolute path whether or not it exists", async () => {
    const { root, outside } = makeEscapeFixture();

    const existing = await getDoc(join(outside, "secret.md"), {
      rootPaths: [root],
    });
    const absent = await getDoc(join(outside, "absent.md"), {
      rootPaths: [root],
    });

    expect(existing.status).toBe(403);
    expect(absent.status).toBe(403);
  });
});

// A root addressed through a symlink is searched under both its spellings, so
// the one file it finds twice must stay one match.
describe("symlinked root", () => {
  test("serves a bare filename from a root given as a symlink", async () => {
    const real = makeTempDir("plannotator-symroot-real-");
    const parent = makeTempDir("plannotator-symroot-parent-");
    const link = join(parent, "docs");
    writeTempFile(real, "note.md", "note\n");
    symlinkSync(real, link);

    const res = await getDoc("note.md", { rootPaths: [link] });
    const data = z
      .looseObject({ markdown: z.string().optional() })
      .parse(await res.json());

    expect(res.status).toBe(200);
    expect(data.markdown).toBe("note\n");
  });
});

describe("ambiguous resolution", () => {
  test.each<{ name: string; file: string; request: string; error: string }>([
    {
      name: "code paths report the code shape",
      file: "dup.ts",
      request: "dup.ts",
      error: "Ambiguous path 'dup.ts'",
    },
    {
      name: "document names report the count shape",
      file: "dup.md",
      request: "dup.md",
      error: "Ambiguous filename 'dup.md': found 2 matches",
    },
  ])("$name", async ({ file, request, error }) => {
    const root = makeTempDir("plannotator-ambiguous-");
    writeTempFile(root, join("a", file), "a");
    writeTempFile(root, join("b", file), "b");

    const res = await getDoc(request, { rootPaths: [root] });
    const data = z
      .looseObject({
        error: z.string().optional(),
        matches: z.string().array().optional(),
      })
      .parse(await res.json());

    expect(res.status).toBe(400);
    expect(data.error).toBe(error);
    expect([...defined(data.matches)].toSorted()).toEqual([
      join("a", file),
      join("b", file),
    ]);
  });
});

describe("raw HTML size cap", () => {
  test("rejects an oversized .html with 413 whether or not a base is given", async () => {
    const root = makeTempDir("plannotator-html-cap-");
    writeFileSync(
      join(root, "huge.html"),
      `<p>${"x".repeat(2 * 1024 * 1024 + 1)}</p>`
    );

    const withoutBase = await getDoc("huge.html", { rootPaths: [root] });
    const withBase = await getDoc("huge.html", {
      rootPaths: [root],
      base: root,
    });

    expect(withoutBase.status).toBe(413);
    expect(withBase.status).toBe(413);
    expect(
      z
        .looseObject({ error: z.string().optional() })
        .parse(await withBase.json()).error
    ).toBe("File too large (max 2MB)");
  });
});

const getPlanDoc = async (
  path: string,
  base: string,
  rootPaths: string[],
  planFile: ReturnType<typeof readPlanFile>
) => {
  const url = new URL("http://localhost/api/doc");
  url.searchParams.set("path", path);
  url.searchParams.set("base", base);
  return await handleDoc(new Request(url.toString()), {
    rootPaths,
    planFile,
  });
};

const setup = () => {
  const root = makeTempDir("plannotator-plan-doc-root-");
  const planDir = realpathSync(makeTempDir("plannotator-plan-doc-plans-"));
  const plan =
    "# Plan\n\n[evidence](evidence.md) and [design](docs/design.md)\n";
  writeTempFile(planDir, "plan.md", plan);
  writeTempFile(planDir, "evidence.md", "# Evidence\n");
  writeTempFile(planDir, "other-plan.md", "# Other\n");
  writeTempFile(root, "docs/design.md", "# Design\n");
  const planFile = readPlanFile(join(planDir, "plan.md"), plan);
  return { root, planDir, planFile };
};

describe("handleDoc with a plan file", () => {
  test("serves a document the plan links beside it", async () => {
    const { root, planDir, planFile } = setup();
    const res = await getPlanDoc("evidence.md", planDir, [root], planFile);

    expect(res.status).toBe(200);
    expect(
      z.looseObject({ markdown: z.string().optional() }).parse(await res.json())
        .markdown
    ).toContain("# Evidence");
  });

  test("does not serve a plan-directory file the plan does not link", async () => {
    const { root, planDir, planFile } = setup();
    const res = await getPlanDoc("other-plan.md", planDir, [root], planFile);

    expect(res.status).not.toBe(200);
  });

  test("still resolves project documents against the roots", async () => {
    const { root, planDir, planFile } = setup();
    const res = await getPlanDoc("docs/design.md", planDir, [root], planFile);

    expect(res.status).toBe(200);
    expect(
      z.looseObject({ markdown: z.string().optional() }).parse(await res.json())
        .markdown
    ).toContain("# Design");
  });

  test("a plan directory inside the project keeps the project-root fallback for HTML", async () => {
    const root = realpathSync(makeTempDir("plannotator-plan-doc-inrepo-"));
    const planDir = join(root, "plans");
    const plan = "# Plan\n\n[report](report.html)\n";
    writeTempFile(planDir, "plan.md", plan);
    writeTempFile(root, "report.html", "<h1>Report</h1>");
    const planFile = readPlanFile(join(planDir, "plan.md"), plan);
    const res = await getPlanDoc("report.html", planDir, [root], planFile);

    expect(res.status).toBe(200);
    expect(
      z.looseObject({ filepath: z.string().optional() }).parse(await res.json())
        .filepath
    ).toBe(join(root, "report.html"));
  });

  test("a query suffix on a linked name cannot reach an unlinked sibling", async () => {
    const { root, planDir, planFile } = setup();
    const res = await getPlanDoc(
      "evidence.md?/../other-plan.md",
      planDir,
      [root],
      planFile
    );

    const body = z
      .looseObject({ markdown: z.string().optional() })
      .parse(await res.json());
    expect(body.markdown ?? "").not.toContain("# Other");
  });
});

const treePayload = z.looseObject({
  tree: z.unknown().array(),
  workspaceStatus: z.looseObject({
    totals: z.looseObject({ files: z.number() }),
    files: z.record(
      z.string(),
      z.looseObject({ status: z.string(), additions: z.number().optional() })
    ),
  }),
});
