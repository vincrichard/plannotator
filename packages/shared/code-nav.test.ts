import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import {
  buildRgArgs,
  isCodeNavPathAllowed,
  resolveCodeNav,
  buildSignature,
  classifyMatch,
  classifyMatchDetailed,
  rankLocations,
  parseRgJsonOutput,
  resolveCodeNavHover,
  resetRgCache,
  scanDocComment,
  validateCodeNavRequest,
  extractChangedFiles,
} from "./code-nav";
import type { CodeNavLocation, CodeNavRuntime } from "./code-nav";
import { required, hasValue } from "./project.ts";
import { inOrder } from "./single-flight";

// ---------------------------------------------------------------------------
// classifyMatch
// ---------------------------------------------------------------------------

describe("classifyMatch", () => {
  describe("TypeScript/JavaScript", () => {
    const lang = "typescript";

    test("function declaration", () => {
      expect(classifyMatch("function startServer(", "startServer", lang)).toBe(
        "definition"
      );
    });

    test("async function declaration", () => {
      expect(
        classifyMatch("export async function startServer(", "startServer", lang)
      ).toBe("definition");
    });

    test("export function", () => {
      expect(
        classifyMatch("export function handleRequest(", "handleRequest", lang)
      ).toBe("definition");
    });

    test("const assignment", () => {
      expect(
        classifyMatch("const startServer = async () => {", "startServer", lang)
      ).toBe("definition");
    });

    test("let assignment", () => {
      expect(classifyMatch("let counter = 0;", "counter", lang)).toBe(
        "definition"
      );
    });

    test("class declaration", () => {
      expect(
        classifyMatch("export class ReviewServer {", "ReviewServer", lang)
      ).toBe("definition");
    });

    test("interface declaration", () => {
      expect(
        classifyMatch(
          "export interface CodeNavRequest {",
          "CodeNavRequest",
          lang
        )
      ).toBe("definition");
    });

    test("type declaration", () => {
      expect(
        classifyMatch("type DiffType = 'unified' | 'split';", "DiffType", lang)
      ).toBe("definition");
    });

    test("enum declaration", () => {
      expect(classifyMatch("enum Status {", "Status", lang)).toBe("definition");
    });

    test("method in class/object", () => {
      expect(
        classifyMatch("  async handleRequest(", "handleRequest", lang)
      ).toBe("definition");
    });

    test("plain reference (function call)", () => {
      expect(
        classifyMatch(
          "  const result = startServer(config);",
          "startServer",
          lang
        )
      ).toBe("reference");
    });

    test("bare indented call is not a definition", () => {
      expect(classifyMatch("  startServer(config);", "startServer", lang)).toBe(
        "reference"
      );
    });

    test("indented call in if/return is not a definition", () => {
      expect(
        classifyMatch("    return startServer(config);", "startServer", lang)
      ).toBe("reference");
    });

    test("plain reference (import)", () => {
      expect(
        classifyMatch(
          'import { startServer } from "./server";',
          "startServer",
          lang
        )
      ).toBe("reference");
    });

    test("const with type annotation", () => {
      expect(
        classifyMatch("const runtime: CodeNavRuntime = {", "runtime", lang)
      ).toBe("definition");
    });
  });

  describe("Python", () => {
    const lang = "python";

    test("def function", () => {
      expect(
        classifyMatch("def handle_request(self, req):", "handle_request", lang)
      ).toBe("definition");
    });

    test("class declaration", () => {
      expect(classifyMatch("class ReviewServer:", "ReviewServer", lang)).toBe(
        "definition"
      );
    });

    test("top-level assignment", () => {
      expect(classifyMatch("DEFAULT_PORT = 8080", "DEFAULT_PORT", lang)).toBe(
        "definition"
      );
    });

    test("plain reference", () => {
      expect(
        classifyMatch("  server = ReviewServer()", "ReviewServer", lang)
      ).toBe("reference");
    });
  });

  describe("Go", () => {
    const lang = "go";

    test("func declaration", () => {
      expect(
        classifyMatch(
          "func StartServer(config Config) error {",
          "StartServer",
          lang
        )
      ).toBe("definition");
    });

    test("method declaration", () => {
      expect(
        classifyMatch(
          "func (s *Server) StartServer() error {",
          "StartServer",
          lang
        )
      ).toBe("definition");
    });

    test("type declaration", () => {
      expect(classifyMatch("type Config struct {", "Config", lang)).toBe(
        "definition"
      );
    });

    test("plain reference", () => {
      expect(
        classifyMatch("  err := StartServer(cfg)", "StartServer", lang)
      ).toBe("reference");
    });
  });

  describe("Rust", () => {
    const lang = "rust";

    test("fn declaration", () => {
      expect(
        classifyMatch("fn start_server() -> Result<()> {", "start_server", lang)
      ).toBe("definition");
    });

    test("pub fn declaration", () => {
      expect(
        classifyMatch(
          "pub fn start_server(config: Config) {",
          "start_server",
          lang
        )
      ).toBe("definition");
    });

    test("struct declaration", () => {
      expect(classifyMatch("pub struct Config {", "Config", lang)).toBe(
        "definition"
      );
    });

    test("enum declaration", () => {
      expect(classifyMatch("pub enum Status {", "Status", lang)).toBe(
        "definition"
      );
    });

    test("trait declaration", () => {
      expect(classifyMatch("pub trait Handler {", "Handler", lang)).toBe(
        "definition"
      );
    });

    test("plain reference", () => {
      expect(
        classifyMatch(
          "  let server = start_server(config);",
          "start_server",
          lang
        )
      ).toBe("reference");
    });
  });

  describe("generic fallback", () => {
    test("function keyword (unknown language)", () => {
      expect(classifyMatch("function startServer(", "startServer")).toBe(
        "definition"
      );
    });

    test("class keyword (unknown language)", () => {
      expect(classifyMatch("class MyClass {", "MyClass")).toBe("definition");
    });

    test("const keyword (unknown language)", () => {
      expect(classifyMatch("const PORT = 8080;", "PORT")).toBe("definition");
    });

    test("no definition pattern matches", () => {
      expect(classifyMatch("  startServer(config);", "startServer")).toBe(
        "reference"
      );
    });
  });

  describe("edge cases", () => {
    test("regex metacharacter in symbol ($)", () => {
      expect(
        classifyMatch(
          "const $el = document.querySelector('div');",
          "$el",
          "typescript"
        )
      ).toBe("definition");
    });

    test("regex metacharacter in symbol (.)", () => {
      expect(classifyMatch("  obj.method();", "obj.method")).toBe("reference");
    });
  });
});

// ---------------------------------------------------------------------------
// rankLocations
// ---------------------------------------------------------------------------

const loc = (overrides: Partial<CodeNavLocation>): CodeNavLocation => ({
  kind: "reference",
  confidence: "possible",
  filePath: "src/other.ts",
  line: 1,
  column: 0,
  snippet: "some code",
  ...overrides,
});

describe("rankLocations", () => {
  test("same file ranks first", () => {
    const locations = [
      loc({ filePath: "src/other.ts", line: 10 }),
      loc({ filePath: "src/main.ts", line: 5 }),
    ];
    const result = rankLocations(locations, {
      sourceFilePath: "src/main.ts",
      changedFiles: [],
      isTestFile: false,
    });
    expect(required(result.references[0]).filePath).toBe("src/main.ts");
  });

  test("changed files rank above non-changed", () => {
    const locations = [
      loc({ filePath: "lib/utils.ts" }),
      loc({ filePath: "src/changed.ts" }),
    ];
    const result = rankLocations(locations, {
      sourceFilePath: "src/main.ts",
      changedFiles: ["src/changed.ts"],
      isTestFile: false,
    });
    expect(required(result.references[0]).filePath).toBe("src/changed.ts");
  });

  test("definitions rank above references in same tier", () => {
    const locations = [
      loc({ filePath: "src/a.ts", kind: "reference" }),
      loc({ filePath: "src/a.ts", kind: "definition", confidence: "likely" }),
    ];
    const result = rankLocations(locations, {
      sourceFilePath: "src/main.ts",
      changedFiles: [],
      isTestFile: false,
    });
    expect(result.definitions).toHaveLength(1);
    expect(result.references).toHaveLength(1);
  });

  test("test files demoted when source is not a test", () => {
    const locations = [
      loc({ filePath: "src/__tests__/main.test.ts", kind: "reference" }),
      loc({ filePath: "src/utils.ts", kind: "reference" }),
    ];
    const result = rankLocations(locations, {
      sourceFilePath: "src/main.ts",
      changedFiles: [],
      isTestFile: false,
    });
    expect(required(result.references[0]).filePath).toBe("src/utils.ts");
  });

  test("test files NOT demoted when source is a test", () => {
    const locations = [
      loc({ filePath: "src/__tests__/main.test.ts", kind: "reference" }),
      loc({ filePath: "src/utils.ts", kind: "reference" }),
    ];
    const result = rankLocations(locations, {
      sourceFilePath: "src/__tests__/other.test.ts",
      changedFiles: [],
      isTestFile: true,
    });
    expect(required(result.references[0]).filePath).toBe(
      "src/__tests__/main.test.ts"
    );
  });

  test("caps results", () => {
    const locations = Array.from({ length: 100 }, (_, i) =>
      loc({ filePath: `src/file${i}.ts`, line: i })
    );
    const result = rankLocations(
      locations,
      {
        sourceFilePath: "src/main.ts",
        changedFiles: [],
        isTestFile: false,
      },
      10
    );
    expect(result.references).toHaveLength(10);
    expect(result.capped).toBe(true);
  });

  test("not capped when under limit", () => {
    const locations = [loc({}), loc({})];
    const result = rankLocations(locations, {
      sourceFilePath: "src/main.ts",
      changedFiles: [],
      isTestFile: false,
    });
    expect(result.capped).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// buildRgArgs
// ---------------------------------------------------------------------------

describe("buildRgArgs", () => {
  test("includes --json flag", () => {
    const args = buildRgArgs("mySymbol");
    expect(args).toContain("--json");
  });

  test("ignores the user's ripgrep config and never follows symlinks", () => {
    for (const definitionsOnly of [false, true]) {
      expect(
        buildRgArgs("startServer", "typescript", undefined, definitionsOnly)
      ).toEqual<unknown>(
        expect.arrayContaining(["--no-config", "--no-follow"])
      );
    }
  });

  test("includes --word-regexp", () => {
    const args = buildRgArgs("mySymbol");
    expect(args).toContain("--word-regexp");
  });

  test("includes glob exclusions for node_modules", () => {
    const args = buildRgArgs("mySymbol");
    const nodeModulesIdx = args.indexOf("!node_modules");
    expect(nodeModulesIdx).toBeGreaterThan(-1);
  });

  test("escapes regex metacharacters", () => {
    const args = buildRgArgs("$scope");
    const patternIdx = args.indexOf("--") + 1;
    expect(args[patternIdx]).toContain("\\$scope");
  });

  test("searches from current directory", () => {
    const args = buildRgArgs("x");
    expect(args.at(-1)).toBe(".");
  });

  test("adds --type filter for known language", () => {
    const args = buildRgArgs("x", "typescript");
    const typeIdx = args.indexOf("--type");
    expect(typeIdx).toBeGreaterThan(-1);
    expect(args[typeIdx + 1]).toBe("ts");
  });

  test("no --type filter for unknown language", () => {
    const args = buildRgArgs("x", "brainfuck");
    expect(args).not.toContain("--type");
  });

  test("no --type filter when language is undefined", () => {
    const args = buildRgArgs("x");
    expect(args).not.toContain("--type");
  });
});

// ---------------------------------------------------------------------------
// parseRgJsonOutput
// ---------------------------------------------------------------------------

const rgMatch = (
  filePath: string,
  line: number,
  text: string,
  start = 0
): string =>
  JSON.stringify({
    type: "match",
    data: {
      path: { text: filePath },
      lines: { text },
      line_number: line,
      submatches: [{ start, end: start + 6 }],
    },
  });

const pathOf = (path: string) =>
  required(parseRgJsonOutput(rgMatch(path, 1, "x"), "x").locations[0]).filePath;

const columnOf = (text: string) =>
  required(
    parseRgJsonOutput(rgMatch("a.ts", 1, text), "x", "typescript").locations[0]
  ).column;

describe("parseRgJsonOutput", () => {
  test("parses match lines", () => {
    const lines = [
      JSON.stringify({
        type: "match",
        data: {
          path: { text: "src/server.ts" },
          lines: { text: "export function startServer() {\n" },
          line_number: 42,
          submatches: [{ start: 16, end: 27, match: { text: "startServer" } }],
        },
      }),
      JSON.stringify({ type: "summary", data: {} }),
    ].join("\n");

    const { locations: result } = parseRgJsonOutput(
      lines,
      "startServer",
      "typescript"
    );
    expect(result).toHaveLength(1);
    expect(required(result[0]).filePath).toBe("src/server.ts");
    expect(required(result[0]).line).toBe(42);
    expect(required(result[0]).column).toBe(16);
    expect(required(result[0]).kind).toBe("definition");
    expect(required(result[0]).confidence).toBe("likely");
  });

  test("classifies references correctly", () => {
    const lines = JSON.stringify({
      type: "match",
      data: {
        path: { text: "src/index.ts" },
        lines: { text: "  const s = startServer();\n" },
        line_number: 10,
        submatches: [{ start: 14, end: 25, match: { text: "startServer" } }],
      },
    });

    const { locations: result } = parseRgJsonOutput(
      lines,
      "startServer",
      "typescript"
    );
    expect(required(result[0]).kind).toBe("reference");
    expect(required(result[0]).confidence).toBe("possible");
  });

  test("skips non-JSON lines", () => {
    const { locations: result } = parseRgJsonOutput("not json\n\n", "x");
    expect(result).toHaveLength(0);
  });

  test("strips leading ./ from file paths", () => {
    const line = JSON.stringify({
      type: "match",
      data: {
        path: { text: "./src/server.ts" },
        lines: { text: "  startServer();\n" },
        line_number: 10,
        submatches: [{ start: 2, end: 13, match: { text: "startServer" } }],
      },
    });
    const { locations: result } = parseRgJsonOutput(line, "startServer");
    expect(required(result[0]).filePath).toBe("src/server.ts");
  });

  test("reads Windows paths as repository paths, and keeps a backslash in a POSIX name", () => {
    expect(pathOf(String.raw`.\src\deep\a.ts`)).toBe("src/deep/a.ts");
    expect(pathOf(String.raw`./src/odd\name.ts`)).toBe(
      String.raw`src/odd\name.ts`
    );
    expect(pathOf(String.raw`./.\odd.ts`)).toBe(String.raw`.\odd.ts`);
  });

  test("the column is the symbol's own, in UTF-16 units", () => {
    expect(columnOf("export function x() {}\n")).toBe(16);
    expect(columnOf("x(); export function x() {}\n")).toBe(21);
    expect(columnOf("/* \u00E9\u{1F600} */ ax.x();\n")).toBe(13);
    expect(columnOf("\uFEFFx();\n")).toBe(0);
  });

  test("skips non-match type lines", () => {
    const line = JSON.stringify({
      type: "begin",
      data: { path: { text: "a.ts" } },
    });
    const { locations: result } = parseRgJsonOutput(line, "x");
    expect(result).toHaveLength(0);
  });

  test("truncates long snippets", () => {
    const longLine = "x".repeat(300);
    const line = JSON.stringify({
      type: "match",
      data: {
        path: { text: "a.ts" },
        lines: { text: longLine },
        line_number: 1,
        submatches: [{ start: 0, end: 1 }],
      },
    });
    const { locations: result } = parseRgJsonOutput(line, "x");
    expect(required(result[0]).snippet.length).toBeLessThanOrEqual(201);
  });
});

// ---------------------------------------------------------------------------
// validateCodeNavRequest
// ---------------------------------------------------------------------------

describe("validateCodeNavRequest", () => {
  const valid = {
    symbol: "startServer",
    filePath: "src/server.ts",
    line: 42,
    charStart: 10,
    side: "new" as const,
    language: "typescript",
  };

  test("accepts valid request", () => {
    expect(validateCodeNavRequest(valid)).toBeNull();
  });

  test("rejects null body", () => {
    expect(validateCodeNavRequest(null)).toBe("Invalid request body");
  });

  test("rejects empty symbol", () => {
    expect(validateCodeNavRequest({ ...valid, symbol: "" })).toBe(
      "Missing or empty symbol"
    );
  });

  test("rejects missing filePath", () => {
    expect(validateCodeNavRequest({ ...valid, filePath: "" })).toBe(
      "Missing filePath"
    );
  });

  test("rejects directory traversal", () => {
    expect(
      validateCodeNavRequest({ ...valid, filePath: "../etc/passwd" })
    ).toBe("Invalid filePath");
  });

  test("rejects absolute path", () => {
    expect(validateCodeNavRequest({ ...valid, filePath: "/etc/passwd" })).toBe(
      "Invalid filePath"
    );
  });

  test("rejects invalid side", () => {
    expect(validateCodeNavRequest({ ...valid, side: "both" })).toBe(
      "side must be 'old' or 'new'"
    );
  });
});

// ---------------------------------------------------------------------------
// extractChangedFiles
// ---------------------------------------------------------------------------

describe("extractChangedFiles", () => {
  test("extracts paths from unified diff", () => {
    const patch = `diff --git a/src/server.ts b/src/server.ts
--- a/src/server.ts
+++ b/src/server.ts
@@ -1,3 +1,3 @@
diff --git a/src/utils.ts b/src/utils.ts
--- a/src/utils.ts
+++ b/src/utils.ts`;

    const result = extractChangedFiles(patch);
    expect(result).toEqual(["src/server.ts", "src/utils.ts"]);
  });

  test("extracts both old and new paths for renames", () => {
    const patch = `diff --git a/src/oldName.ts b/src/newName.ts
similarity index 95%
rename from src/oldName.ts
rename to src/newName.ts`;

    const result = extractChangedFiles(patch);
    expect(result).toContain("src/oldName.ts");
    expect(result).toContain("src/newName.ts");
  });

  test("deduplicates when paths are the same", () => {
    const patch = `diff --git a/src/server.ts b/src/server.ts
--- a/src/server.ts
+++ b/src/server.ts`;

    const result = extractChangedFiles(patch);
    expect(result).toEqual(["src/server.ts"]);
  });

  test("returns empty for null patch", () => {
    expect(extractChangedFiles(null)).toEqual([]);
  });

  test("returns empty for empty string", () => {
    expect(extractChangedFiles("")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// classifyMatchDetailed — the kind the classifier used to discard
// ---------------------------------------------------------------------------

const base64 = (text: string) => Buffer.from(text, "latin1").toString("base64");

const match = (path: object, lines: object) =>
  JSON.stringify({
    type: "match",
    data: { path, lines, line_number: 2, submatches: [] },
  });

describe("ripgrep matches that are not UTF-8", () => {
  test("a Latin-1 line is listed as the file reads, and a name that cannot be spelled is left out", () => {
    const output = [
      match({ bytes: base64("caf\u00E9.py") }, { text: "marker()" }),
      match({ text: "./b.py" }, { bytes: base64("marker() # caf\u00E9\n") }),
      match({ text: "./c.py" }, { text: "marker()\n" }),
    ].join("\n");
    expect(
      parseRgJsonOutput(output, "marker", "python").locations.map(
        ({ filePath, line, snippet }) => [filePath, line, snippet]
      )
    ).toEqual([
      ["b.py", 2, "marker() # caf\uFFFD"],
      ["c.py", 2, "marker()"],
    ]);
  });
});

describe("classifyMatchDetailed", () => {
  // One case per kind the tables can produce. A pattern-table edit that
  // silently reclassifies (splitting `const|let|var` the wrong way, dropping
  // go's receiver form) fails here rather than shipping a wrong badge.
  const cases: [string, string, string | undefined, string | null][] = [
    ["export function charge(amount) {", "charge", "typescript", "function"],
    ["const MAX_ATTEMPTS = 3;", "MAX_ATTEMPTS", "typescript", "const"],
    ["let attempts = 0;", "attempts", "typescript", "variable"],
    ["export class Gateway {", "Gateway", "typescript", "class"],
    ["export interface Payment {", "Payment", "typescript", "interface"],
    ["export type Money = number;", "Money", "typescript", "type"],
    ["enum Status {", "Status", "typescript", "enum"],
    ["  private charge(amount: number) {", "charge", "typescript", "method"],
    ["def charge(amount):", "charge", "python", "function"],
    ["class Gateway:", "Gateway", "python", "class"],
    ["MAX_ATTEMPTS = 3", "MAX_ATTEMPTS", "python", "variable"],
    ["func Charge(amount int) error {", "Charge", "go", "function"],
    ["func (g *Gateway) Charge(amount int) error {", "Charge", "go", "method"],
    ["type Gateway struct {", "Gateway", "go", "type"],
    ["pub fn charge(amount: u64) {", "charge", "rust", "function"],
    ["pub struct Gateway {", "Gateway", "rust", "struct"],
    ["pub trait Payable {", "Payable", "rust", "trait"],
    ["pub mod retry;", "retry", "rust", "module"],
    // Generic fallback keeps working for languages with no table.
    ["fn charge(amount) {", "charge", undefined, "function"],
    ["charge(42);", "charge", "typescript", null],
  ];

  for (const [snippet, symbol, language, symbolKind] of cases) {
    test(`${language ?? "generic"}: ${snippet.trim()}`, () => {
      const result = classifyMatchDetailed(snippet, symbol, language);
      expect<string | null>(result.symbolKind).toBe(symbolKind);
      expect(result.kind).toBe(
        symbolKind === null ? "reference" : "definition"
      );
      // The thin wrapper must keep agreeing with the detailed classifier.
      expect(classifyMatch(snippet, symbol, language)).toBe(result.kind);
    });
  }
});

// ---------------------------------------------------------------------------
// scanDocComment — conservative by construction
// ---------------------------------------------------------------------------

describe("scanDocComment", () => {
  test("typescript: JSDoc block directly above the definition", () => {
    const lines = [
      "/**",
      " * Charges the card.",
      " * Idempotent when a key is supplied.",
      " */",
      "export function charge(amount, key) {",
    ];
    expect(scanDocComment(lines, 4, "typescript")).toBe(
      "Charges the card.\nIdempotent when a key is supplied."
    );
  });

  test("typescript: contiguous // run directly above", () => {
    const lines = [
      "// Charges the card.",
      "// Retries on 5xx.",
      "function charge() {}",
    ];
    expect(scanDocComment(lines, 2, "javascript")).toBe(
      "Charges the card.\nRetries on 5xx."
    );
  });

  test("typescript: a plain /* */ block is not documentation", () => {
    const lines = ["/*", " * charge(1)", " */", "function charge() {}"];
    expect(scanDocComment(lines, 3, "typescript")).toBeNull();
  });

  test("python: the docstring below wins over a # run above", () => {
    const lines = [
      "# internal helper",
      "def charge(amount):",
      '    """Charge the card."""',
      "    pass",
    ];
    expect(scanDocComment(lines, 1, "python")).toBe("Charge the card.");
  });

  test("python: decorators between a # run and the def do not break it", () => {
    const lines = [
      "# Charge the card.",
      "@retry(3)",
      "@traced",
      "def charge(amount):",
      "    pass",
    ];
    expect(scanDocComment(lines, 3, "python")).toBe("Charge the card.");
  });

  test("python: multi-line docstring is collected to its closing quotes", () => {
    const lines = [
      "def charge(amount):",
      "    '''",
      "    Charge the card.",
      "    Raises on decline.",
      "    '''",
      "    pass",
    ];
    expect(scanDocComment(lines, 0, "python")).toBe(
      "Charge the card.\nRaises on decline."
    );
  });

  test("go: the godoc run above the declaration", () => {
    const lines = [
      "// Charge bills the card.",
      "func Charge(amount int) error {",
    ];
    expect(scanDocComment(lines, 1, "go")).toBe("Charge bills the card.");
  });

  test("rust: /// run above, looking through #[attr] lines", () => {
    const lines = [
      "/// Charge the card.",
      "#[inline]",
      "#[allow(dead_code)]",
      "pub fn charge(amount: u64) {",
    ];
    expect(scanDocComment(lines, 3, "rust")).toBe("Charge the card.");
  });

  test("rust: a plain // comment is not a doc comment", () => {
    const lines = ["// scratch note", "pub fn charge(amount: u64) {"];
    expect(scanDocComment(lines, 1, "rust")).toBeNull();
  });

  test("a blank line between comment and definition breaks the association", () => {
    const lines = ["// Charges the card.", "", "function charge() {}"];
    expect(scanDocComment(lines, 2, "typescript")).toBeNull();
  });

  test("unknown or absent language never guesses", () => {
    const lines = ["// Charges the card.", "sub charge {"];
    expect(scanDocComment(lines, 1, "perl")).toBeNull();
    expect(scanDocComment(lines, 1, undefined)).toBeNull();
  });

  // Tooling directives are addressed to a linter, never to a reader. Left in,
  // they become the card's doc paragraph — the exact "garbage over nothing"
  // failure this scan exists to prevent, and the most common comment line
  // sitting directly above a definition in a real codebase.
  test("a lone tooling directive is not documentation", () => {
    const cases: [string[], string | undefined][] = [
      [
        ["// eslint-disable-next-line no-console", "function charge() {}"],
        "typescript",
      ],
      [
        [
          "// eslint-disable-line @typescript-eslint/no-explicit-any",
          "function charge() {}",
        ],
        "typescript",
      ],
      [
        [
          "// @ts-expect-error upstream types are wrong",
          "function charge() {}",
        ],
        "typescript",
      ],
      [["// @ts-ignore", "function charge() {}"], "typescript"],
      [["// @ts-nocheck", "function charge() {}"], "typescript"],
      [["// prettier-ignore", "function charge() {}"], "typescript"],
      [
        [
          "// biome-ignore lint/suspicious/noExplicitAny: legacy",
          "function charge() {}",
        ],
        "typescript",
      ],
      [["/* istanbul ignore next */", "function charge() {}"], "typescript"],
      [
        ['/// <reference types="node" />', "function charge() {}"],
        "typescript",
      ],
      [["# noqa: E501", "def charge(amount):", "    pass"], "python"],
      [
        ["# type: ignore[arg-type]", "def charge(amount):", "    pass"],
        "python",
      ],
      [["// istanbul ignore next", "func Charge() {}"], "go"],
    ];
    for (const [lines, language] of cases) {
      expect(
        scanDocComment(
          lines,
          lines.length - (language === "python" ? 2 : 1),
          language
        )
      ).toBeNull();
    }
  });

  test("a directive above real prose is dropped, the prose survives", () => {
    const lines = [
      "// eslint-disable-next-line no-console",
      "// @ts-expect-error",
      "// Charges the card.",
      "// Retries on 5xx.",
      "function charge() {}",
    ];
    expect(scanDocComment(lines, 4, "typescript")).toBe(
      "Charges the card.\nRetries on 5xx."
    );
  });

  test("a directive below the prose is dropped too, and only it", () => {
    // The commonest real position: the directive sits on the line directly
    // above the definition, which is the TRAILING end of the collected run.
    // A leading-only strip would leak it onto the end of the paragraph.
    const lines = [
      "// Charges the card.",
      "// Retries on 5xx.",
      "// eslint-disable-next-line no-console",
      "function charge() {}",
    ];
    expect(scanDocComment(lines, 3, "typescript")).toBe(
      "Charges the card.\nRetries on 5xx."
    );
  });

  test("directives at both ends are dropped, prose between them survives", () => {
    const lines = [
      "// @ts-nocheck",
      "// Charges the card.",
      "// prettier-ignore",
      "function charge() {}",
    ];
    expect(scanDocComment(lines, 3, "typescript")).toBe("Charges the card.");
  });

  test("a directive between two sentences is left alone", () => {
    // Only the ends are trimmed: cutting inside prose would mean deciding
    // what the surrounding sentences meant.
    const lines = [
      "// Charges the card.",
      "// eslint-disable-next-line no-console",
      "// Retries on 5xx.",
      "function charge() {}",
    ];
    expect(scanDocComment(lines, 3, "typescript")).toBe(
      "Charges the card.\neslint-disable-next-line no-console\nRetries on 5xx."
    );
  });

  test("a JSDoc block whose body is only directives yields nothing", () => {
    const lines = [
      "/**",
      " * eslint-disable no-console",
      " * @ts-nocheck",
      " */",
      "function charge() {}",
    ];
    expect(scanDocComment(lines, 4, "typescript")).toBeNull();
  });

  test("prose that merely mentions a directive is untouched", () => {
    // Only a LEADING run of directives is stripped, and only lines that ARE
    // one: a sentence about eslint is still documentation.
    const lines = [
      "// Callers must keep the eslint-disable in sync with this list.",
      "function charge() {}",
    ];
    expect(scanDocComment(lines, 1, "typescript")).toBe(
      "Callers must keep the eslint-disable in sync with this list."
    );
  });

  test("decoration with no letters is rejected", () => {
    const lines = [
      "// ----------------",
      "// ================",
      "function charge() {}",
    ];
    expect(scanDocComment(lines, 2, "typescript")).toBeNull();
  });

  test("caps at 10 lines and marks the truncation", () => {
    const comment = Array.from({ length: 14 }, (_, i) => `// line ${i + 1}`);
    const result = required(
      scanDocComment([...comment, "function charge() {}"], 14, "typescript")
    );
    expect(result).not.toBeNull();
    expect(result.split("\n")).toHaveLength(10);
    expect(result.endsWith("…")).toBe(true);
  });

  test("caps at 600 characters", () => {
    const lines = [`// ${"a".repeat(900)}`, "function charge() {}"];
    const result = required(scanDocComment(lines, 1, "typescript"));
    // 600 + the truncation marker
    expect(result.length).toBe(601);
  });

  test("an out-of-range definition line scans nothing", () => {
    expect(
      scanDocComment(["function charge() {}"], 9, "typescript")
    ).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// buildSignature — bounded read-ahead
// ---------------------------------------------------------------------------

describe("buildSignature", () => {
  test("a balanced line is the signature on its own", () => {
    const lines = ["export function charge(amount, key) {", "  return 1;"];
    expect(buildSignature(lines, 0)).toEqual({
      text: "export function charge(amount, key) {",
      approximate: true,
    });
  });

  test("reads ahead until the parens balance", () => {
    const lines = ["function charge(", "  amount,", ") {"];
    expect(buildSignature(lines, 0)?.text).toBe("function charge( amount, ) {");
  });

  test("stops after two read-ahead lines even when unbalanced", () => {
    const lines = ["function charge(", "  a,", "  b,", "  c,", ") {"];
    // Unbounded read-ahead would swallow the rest of the file.
    expect(buildSignature(lines, 0)?.text).toBe("function charge( a, b,");
  });

  test("caps at 300 characters", () => {
    const result = required(
      buildSignature([`const x = "${"y".repeat(500)}";`], 0)
    );
    // 300 + the truncation marker
    expect(result.text.length).toBe(301);
  });

  test("a blank or missing line has no signature", () => {
    expect(buildSignature(["   "], 0)).toBeNull();
    expect(buildSignature([], 0)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// resolveCodeNavHover
// ---------------------------------------------------------------------------

const stubRuntime = (
  stdout: string,
  files?: Record<string, string>
): CodeNavRuntime => ({
  async runCommand(_command, args) {
    if (args[0] === "--version") {
      return { stdout: "rg 14", stderr: "", exitCode: 0 };
    }
    return await Promise.resolve({ stdout, stderr: "", exitCode: 0 });
  },
  ...(files
    ? {
        readFile: async (path: string) =>
          await Promise.resolve(files[path] ?? null),
      }
    : {}),
});

const HOVER_REQUEST = {
  symbol: "charge",
  filePath: "src/pay.js",
  line: 4,
  charStart: 16,
  side: "new" as const,
  language: "javascript",
};

describe("resolveCodeNavHover", () => {
  test("enriches the top definition from the file the runtime reads", async () => {
    resetRgCache();
    const source = [
      "// Charges the card.",
      "export function charge(amount, key) {",
      "  return 1;",
      "}",
    ].join("\n");
    const runtime = stubRuntime(
      [
        rgMatch("./src/pay.js", 2, "export function charge(amount, key) {", 16),
        rgMatch("./src/checkout.js", 12, "  charge(total);", 2),
        rgMatch("./src/queue.js", 19, "  charge(total);", 2),
      ].join("\n"),
      { "src/pay.js": source }
    );

    const result = await resolveCodeNavHover(
      runtime,
      HOVER_REQUEST,
      { kind: "checkout", cwd: "/repo" },
      []
    );

    expect(result.backend).toBe("search");
    expect(result.source).toBe("search");
    expect(result.symbol).toBe("charge");
    expect(result.definition).not.toBeNull();
    expect(required(result.definition).filePath).toBe("src/pay.js");
    expect(required(result.definition).line).toBe(2);
    expect(required(result.definition).symbolKind).toBe("function");
    expect(required(result.definition).signature).toBe(
      "export function charge(amount, key) {"
    );
    expect(required(result.definition).signatureApproximate).toBe(true);
    expect(required(result.definition).doc).toBe("Charges the card.");
    // Declared in the shape for a later tier, deliberately unpopulated: the
    // card renders the signature, so source lines nothing reads are pure cost.
    expect(required(result.definition).preview).toBeNull();
    expect(required(result.definition).otherCandidateCount).toBe(0);
    expect(result.alternateDefinition).toBeNull();
    expect(result.references).toHaveLength(2);
    expect(result.referenceCount).toBe(2);
    expect(result.capped).toBe(false);
  });

  test("a runtime without readFile keeps the definition and drops the enrichments", async () => {
    resetRgCache();
    const runtime = stubRuntime(
      rgMatch("./src/pay.js", 2, "export function charge(amount, key) {", 16)
    );

    const result = await resolveCodeNavHover(
      runtime,
      HOVER_REQUEST,
      { kind: "checkout", cwd: "/repo" },
      []
    );

    expect(required(result.definition).line).toBe(2);
    expect(required(result.definition).symbolKind).toBe("function");
    expect(required(result.definition).signature).toBeNull();
    expect(required(result.definition).signatureApproximate).toBe(false);
    expect(required(result.definition).doc).toBeNull();
    expect(required(result.definition).preview).toBeNull();
  });

  test("names the runner-up at exactly two candidates, and never beyond", async () => {
    resetRgCache();
    const two = stubRuntime(
      [
        rgMatch("./src/pay.js", 2, "function charge(a) {", 9),
        rgMatch("./src/legacy.js", 31, "function charge(a) {", 9),
      ].join("\n")
    );
    const twoResult = await resolveCodeNavHover(
      two,
      HOVER_REQUEST,
      { kind: "checkout", cwd: "/repo" },
      []
    );
    expect(twoResult.alternateDefinition).toEqual({
      filePath: "src/legacy.js",
      line: 31,
      column: 9,
    });
    expect(required(twoResult.definition).otherCandidateCount).toBe(1);

    resetRgCache();
    const three = stubRuntime(
      [
        rgMatch("./src/pay.js", 2, "function charge(a) {", 9),
        rgMatch("./src/legacy.js", 31, "function charge(a) {", 9),
        rgMatch("./src/old.js", 7, "function charge(a) {", 9),
      ].join("\n")
    );
    const threeResult = await resolveCodeNavHover(
      three,
      HOVER_REQUEST,
      { kind: "checkout", cwd: "/repo" },
      []
    );
    expect(threeResult.definition).not.toBeNull();
    expect(threeResult.alternateDefinition).toBeNull();
    expect(required(threeResult.definition).otherCandidateCount).toBe(2);
  });

  test("references are sampled at five while the count stays honest", async () => {
    resetRgCache();
    const refs = Array.from({ length: 8 }, (_, i) =>
      rgMatch(`./src/f${i}.js`, i + 1, "  charge(total);", 2)
    );
    const runtime = stubRuntime(refs.join("\n"));

    const result = await resolveCodeNavHover(
      runtime,
      HOVER_REQUEST,
      { kind: "checkout", cwd: "/repo" },
      []
    );

    expect(result.definition).toBeNull();
    expect(result.references).toHaveLength(5);
    expect(result.referenceCount).toBe(8);
  });

  test("an unavailable backend answers empty rather than failing", async () => {
    resetRgCache();
    const runtime: CodeNavRuntime = {
      async runCommand() {
        return await Promise.resolve({
          stdout: "",
          stderr: "not found",
          exitCode: 1,
        });
      },
    };

    const result = await resolveCodeNavHover(
      runtime,
      HOVER_REQUEST,
      { kind: "checkout", cwd: "/repo" },
      []
    );

    expect(result.backend).toBe("unavailable");
    expect(result.source).toBe("search");
    expect(result.definition).toBeNull();
    expect(result.references).toEqual([]);
    expect(result.referenceCount).toBe(0);
    resetRgCache();
  });
});

// ---------------------------------------------------------------------------
// Directory exclusions (#1558)
// ---------------------------------------------------------------------------

describe("buildRgArgs directory exclusions (#1558)", () => {
  test("always-ignored names are excluded at any depth (unanchored glob)", () => {
    const args = buildRgArgs("x");
    expect(args).toContain("!node_modules");
    expect(args).not.toContain("!/node_modules");
  });

  test("ambiguous names are excluded only at the search root (anchored glob)", () => {
    const args = buildRgArgs("x");
    for (const dir of ["vendor", "target", "build", "dist", "coverage"]) {
      expect(args).toContain(`!/${dir}`);
      expect(args).not.toContain(`!${dir}`);
    }
  });

  // The anchored glob only ever prunes the SEARCH ROOT, so an origin in a
  // first-party `…/vendor/app/` package needs nothing lifted — and lifting it
  // handed that request the real root `vendor/` tree back (#1559 follow-up).
  test("a deep same-named package does not lift the root-only exclusion", () => {
    const args = buildRgArgs(
      "fetchContent",
      "java",
      "src/main/java/com/example/vendor/app/ExampleService.java"
    );
    expect(args).toContain("!/vendor");
    expect(args).toContain("!node_modules");
    expect(args).toContain("!/target");
  });

  test("an origin that really lives under the root directory lifts it", () => {
    const args = buildRgArgs(
      "fetchContent",
      "java",
      "vendor/third_party/Vendored.java"
    );
    expect(args).not.toContain("!/vendor");
    // Only that one name: the other root-only exclusions stand.
    expect(args).toContain("!/target");
    expect(args).toContain("!node_modules");
  });

  test("the origin-file rule also lifts an always-ignored segment", () => {
    const args = buildRgArgs(
      "x",
      undefined,
      "packages/node_modules/dep/index.js"
    );
    expect(args).not.toContain("!node_modules");
  });
});

// ---------------------------------------------------------------------------
// Real-ripgrep exclusion behavior (#1558)
// ---------------------------------------------------------------------------

const RG_PATH = Bun.which("rg");
const describeRg = hasValue(RG_PATH) ? describe : describe.skip;

const javaSource = (className: string) =>
  [
    `public class ${className} {`,
    `    public String fetchContent() { return "example"; }`,
    "}",
    "",
  ].join("\n");

describeRg("resolveCodeNav against real ripgrep (#1558)", () => {
  const realRuntime: CodeNavRuntime = {
    async runCommand(command, args, options) {
      const proc = Bun.spawn([command, ...args], {
        ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      return { stdout, stderr, exitCode: await proc.exited };
    },
  };

  let root = "";

  beforeAll(async () => {
    root = await mkdtemp(nodePath.join(tmpdir(), "plannotator-code-nav-"));
    // First-party Java package whose path contains a `vendor` segment.
    await Bun.write(
      `${root}/src/main/java/com/example/vendor/app/ExampleService.java`,
      javaSource("ExampleService")
    );
    // Genuine third-party tree at the repo root.
    await Bun.write(
      `${root}/vendor/third_party/Vendored.java`,
      javaSource("Vendored")
    );
    // Dependency output nested below the root.
    await Bun.write(
      `${root}/src/app/node_modules/dep/Dep.java`,
      javaSource("Dep")
    );
    // A neutral first-party file, the third of the QA repro's three.
    await Bun.write(`${root}/src/other/Other.java`, javaSource("Other"));
  });

  afterAll(async () => {
    if (root) {
      await rm(root, { recursive: true, force: true });
    }
  });

  const resolve = async (filePath: string) => {
    resetRgCache();
    return await resolveCodeNav(
      realRuntime,
      {
        symbol: "fetchContent",
        filePath,
        line: 1,
        charStart: 0,
        side: "new",
        language: "java",
      },
      { kind: "checkout", cwd: root },
      []
    );
  };

  const paths = (result: Awaited<ReturnType<typeof resolve>>) =>
    [...result.definitions, ...result.references].map((l) => l.filePath);

  test("finds a symbol in a Java package containing a `vendor` segment", async () => {
    const found = paths(await resolve("src/main/java/com/example/Caller.java"));
    expect(
      found.some((p) =>
        p.includes("com/example/vendor/app/ExampleService.java")
      )
    ).toBe(true);
  });

  test("a root-level vendor/ directory is still excluded", async () => {
    const found = paths(await resolve("src/main/java/com/example/Caller.java"));
    expect(found.some((p) => p.includes("vendor/third_party/"))).toBe(false);
  });

  test("node_modules is excluded at any depth", async () => {
    const found = paths(await resolve("src/main/java/com/example/Caller.java"));
    expect(found.some((p) => p.includes("node_modules"))).toBe(false);
  });

  test("a request from inside an excluded segment can find its own siblings", async () => {
    const found = paths(await resolve("src/app/node_modules/dep/Caller.java"));
    expect(found.some((p) => p.includes("node_modules/dep/Dep.java"))).toBe(
      true
    );
  });

  // The QA repro (#1559 follow-up): three files define the same symbol — a
  // first-party package whose path contains `vendor`, the repo-root `vendor/`
  // tree, and a neutral file. From the package origin the ROOT match was
  // returned, because the origin-file rule lifted the anchored glob.
  test("a first-party `vendor` package does not un-exclude the root vendor tree", async () => {
    const found = paths(
      await resolve("src/main/java/com/example/vendor/app/ExampleService.java")
    );
    expect(
      found.some((p) =>
        p.includes("com/example/vendor/app/ExampleService.java")
      )
    ).toBe(true);
    expect(found.some((p) => p.includes("src/other/"))).toBe(true);
    expect(found.some((p) => p.includes("vendor/third_party/"))).toBe(false);
  });

  test("a file that really lives under root vendor/ still finds its own siblings", async () => {
    const found = paths(await resolve("vendor/third_party/Caller.java"));
    expect(
      found.some((p) => p.includes("vendor/third_party/Vendored.java"))
    ).toBe(true);
    // The exemption is that directory only: node_modules stays excluded.
    expect(found.some((p) => p.includes("node_modules"))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Origin-file exemption is per directory INSTANCE (#1559 follow-up)
// ---------------------------------------------------------------------------

/**
 * The exemption exists so a symbol in a changed file finds its own siblings
 * even under a directory whose NAME looks like tool output. Lifting the glob
 * lifted it tree-wide, so a request from a first-party `…/vendor/app/` package
 * also returned the repo-root `vendor/` third-party tree. The rule is now: a
 * match under an excluded directory is kept only when that same directory is
 * an ancestor of the origin file.
 */
describe("isCodeNavPathAllowed", () => {
  const DEEP_ORIGIN = "src/main/java/com/example/vendor/app/Widget.java";

  test("the root-level excluded tree stays excluded for a deep same-named package", () => {
    expect(
      isCodeNavPathAllowed("vendor/RootVendorFile.java", DEEP_ORIGIN)
    ).toBe(false);
    // …while the origin's own package is untouched (it was never pruned).
    expect(
      isCodeNavPathAllowed(
        "src/main/java/com/example/vendor/app/Other.java",
        DEEP_ORIGIN
      )
    ).toBe(true);
    expect(isCodeNavPathAllowed("src/other/Other.java", DEEP_ORIGIN)).toBe(
      true
    );
  });

  test("a file that really lives under the root directory keeps its siblings", () => {
    const origin = "vendor/RootVendorFile.java";
    expect(isCodeNavPathAllowed("vendor/Sibling.java", origin)).toBe(true);
    expect(isCodeNavPathAllowed("vendor/nested/Deep.java", origin)).toBe(true);
    // A DIFFERENT excluded root is still excluded for it.
    expect(isCodeNavPathAllowed("dist/Built.java", origin)).toBe(false);
  });

  test("always-ignored names are per instance too", () => {
    const origin = "packages/app/node_modules/dep/index.js";
    expect(
      isCodeNavPathAllowed("packages/app/node_modules/dep/other.js", origin)
    ).toBe(true);
    expect(
      isCodeNavPathAllowed("packages/lib/node_modules/dep/index.js", origin)
    ).toBe(false);
    expect(isCodeNavPathAllowed("node_modules/dep/index.js", origin)).toBe(
      false
    );
  });

  test("with no origin, and for ordinary paths, the plain rules apply", () => {
    expect(isCodeNavPathAllowed("vendor/x.java")).toBe(false);
    expect(isCodeNavPathAllowed("src/x.java")).toBe(true);
    // A nested `vendor/` is not root-level, so the anchored rule leaves it.
    expect(isCodeNavPathAllowed("src/vendor/x.java")).toBe(true);
    // A FILE named like an excluded directory is a file, not a directory.
    expect(isCodeNavPathAllowed("src/vendor")).toBe(true);
    expect(isCodeNavPathAllowed("./vendor/x.java")).toBe(false);
    expect(isCodeNavPathAllowed("vendor\\x.java")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Caller-supplied patch as the corpus
// ---------------------------------------------------------------------------

const places = (hits: CodeNavLocation[]) =>
  hits.map((hit) => `${hit.filePath}:${hit.line}`);

/** A checkout whose ripgrep reports `hits` and whose files read as `files`. */
const checkout = (
  hits: [string, number, string][],
  files: Record<string, string>
): CodeNavRuntime => ({
  runCommand: async (_command, args) =>
    await Promise.resolve(
      args[0] === "--version"
        ? { stdout: "", stderr: "", exitCode: 0 }
        : {
            stdout: hits
              .map(([path, line, text]) => rgMatch(path, line, text, 0))
              .join("\n"),
            stderr: "",
            exitCode: 0,
          }
    ),
  readFile: async (path) => await Promise.resolve(files[path] ?? null),
});

const added = (path: string, lines: string[]) =>
  `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}\n`).join("")}`;

const commit = (id: string, hunks: string) =>
  `commit ${id.repeat(40)}\n\n    step\n\ndiff --git a/src/pay.ts b/src/pay.ts\n--- a/src/pay.ts\n+++ b/src/pay.ts\n${hunks}\n`;
const usesCharge = (count: number) =>
  Array.from({ length: count }, () => "charge();");

describe("patch corpus", () => {
  const patch = [
    "diff --git a/src/pay.ts b/src/pay.ts",
    "--- a/src/pay.ts",
    "+++ b/src/pay.ts",
    "@@ -10,3 +10,4 @@",
    " const before = 1;",
    "-export function charge(old: string) {",
    "+// Charges the card.",
    "+export function charge(amount: number) {",
    " }",
    "@@ -40,2 +41,3 @@",
    " recharge(); discharge_all();",
    "+charge(2);",
    " done();",
    "diff --git a/docs/pay.md b/docs/pay.md",
    "--- a/docs/pay.md",
    "+++ b/docs/pay.md",
    "@@ -1 +1 @@",
    "-x",
    "+charge is documented here",
    "",
  ].join("\n");
  const hoverPatch = async (text: string) =>
    await resolveCodeNavHover(
      noCommands,
      request,
      { kind: "patch", patch: text },
      []
    );

  const request = {
    symbol: "charge",
    filePath: "src/pay.ts",
    line: 42,
    charStart: 0,
    side: "new" as const,
    language: "typescript",
  };
  const noCommands: CodeNavRuntime = {
    runCommand: async (command) =>
      await Promise.reject(
        new Error(`${command} must not run for a patch alone`)
      ),
  };

  test("searches the patch's new side in process, as whole words, in files of the requested language", async () => {
    const result = await resolveCodeNav(
      noCommands,
      request,
      { kind: "patch", patch },
      []
    );
    expect(result).toMatchObject({ backend: "search", searchScope: "patch" });
    expect(places(result.definitions)).toEqual(["src/pay.ts:12"]);
    expect(places(result.references)).toEqual(["src/pay.ts:42"]);
    expect(result.definitions[0]).toMatchObject({
      column: 16,
      snippet: "export function charge(amount: number) {",
    });

    const anyLanguage = await resolveCodeNav(
      noCommands,
      requestWithoutLanguage(request),
      { kind: "patch", patch },
      []
    );
    expect(places(anyLanguage.references)).toContain("docs/pay.md:1");
  });

  test("a symbol with regex characters is matched literally", async () => {
    const dollars = patch.replace("+charge(2);", "+$store.charge$(2);");
    const result = await resolveCodeNav(
      noCommands,
      { ...request, symbol: "$store" },
      { kind: "patch", patch: dollars },
      []
    );
    expect(places(result.references)).toEqual(["src/pay.ts:42"]);
  });

  test("hover reads the definition's own hunk and never joins it to the next one", async () => {
    const hoverResult = await hoverPatch(patch);
    expect(hoverResult.definition).toMatchObject({
      line: 12,
      symbolKind: "function",
      signature: "export function charge(amount: number) {",
      doc: "Charges the card.",
    });
    // The signature is cut by the end of the hunk; line 41 is not its next line.
    const cut = patch
      .replace("@@ -10,3 +10,4 @@", "@@ -10,2 +10,3 @@")
      .replace("(amount: number) {\n }\n", "(\n");
    const hoverResult2 = await hoverPatch(cut);
    expect(hoverResult2.definition).toMatchObject({
      line: 12,
      signature: "export function charge(",
    });
  });

  test("a patched file whose reviewed version cannot be read answers from the patch's lines, never from disk", async () => {
    resetRgCache();
    const runtime = checkout(
      [
        ["./src/pay.ts", 12, "charge(drifted);"],
        ["./src/pay.ts", 90, "charge(90);"],
        ["./src/other.ts", 3, "charge(3);"],
      ],
      { "src/pay.ts": "rewritten since\n" }
    );
    const result = await resolveCodeNav(
      runtime,
      request,
      { kind: "patch", patch, checkout: "/repo" },
      ["src/pay.ts"]
    );
    expect(result.searchScope).toBe("head");
    expect(result.definitions.map((hit) => [hit.line, hit.snippet])).toEqual([
      [12, "export function charge(amount: number) {"],
    ]);
    expect(places(result.references)).toEqual([
      "src/pay.ts:42",
      "src/other.ts:3",
    ]);
  });

  test("on Windows too, what is on disk of a patched file is not offered", async () => {
    resetRgCache();
    const runtime = checkout(
      [
        [String.raw`.\src\pay.ts`, 90, "function charge(old) {}"],
        [String.raw`.\src\other.ts`, 3, "charge(3);"],
      ],
      {}
    );
    const result = await resolveCodeNav(
      runtime,
      request,
      { kind: "patch", patch, checkout: "C:/repo" },
      ["src/pay.ts"]
    );
    expect([places(result.definitions), places(result.references)]).toEqual([
      ["src/pay.ts:12"],
      ["src/pay.ts:42", "src/other.ts:3"],
    ]);
  });

  test("a search of the checkout that breaks down leaves the patch's own answer", async () => {
    resetRgCache();
    const runtime: CodeNavRuntime = {
      runCommand: async (_command, args) => {
        if (args[0] === "--version") {
          return { stdout: "", stderr: "", exitCode: 0 };
        }
        return await Promise.reject(new Error("spawn failed"));
      },
    };
    const result = await resolveCodeNav(
      runtime,
      request,
      { kind: "patch", patch, checkout: "/repo" },
      []
    );
    resetRgCache();
    expect(result).toMatchObject({ backend: "search", searchScope: "patch" });
    expect(places(result.definitions)).toEqual(["src/pay.ts:12"]);
  });

  test("a search of the checkout that was killed is no answer about it, whatever it had printed", async () => {
    await inOrder(["search", "check"], async (killed) => {
      resetRgCache();
      const runtime: CodeNavRuntime = {
        runCommand: async (_command, args) =>
          await Promise.resolve(
            args[0] === "--version"
              ? {
                  stdout: "",
                  stderr: "",
                  exitCode: killed === "check" ? 1 : 0,
                  interrupted: killed === "check",
                }
              : {
                  stdout: rgMatch("./src/other.ts", 3, "charge(3);", 0),
                  stderr: "",
                  exitCode: 1,
                  interrupted: true,
                }
          ),
      };
      const inPatch = await resolveCodeNav(
        runtime,
        request,
        { kind: "patch", patch, checkout: "/repo" },
        []
      );
      expect(inPatch).toMatchObject({
        backend: "search",
        searchScope: "patch",
        complete: false,
      });
      expect([places(inPatch.definitions), places(inPatch.references)]).toEqual(
        [["src/pay.ts:12"], ["src/pay.ts:42"]]
      );
      expect(
        await resolveCodeNav(
          runtime,
          request,
          { kind: "checkout", cwd: "/repo" },
          []
        )
      ).toMatchObject({
        backend: "search",
        complete: false,
        definitions: [],
        references: [],
      });
      // Running out of time once does not mean ripgrep is missing from then on.
      const next = await resolveCodeNav(
        checkout([["./src/other.ts", 3, "charge(3);"]], {}),
        request,
        { kind: "patch", patch, checkout: "/repo" },
        []
      );
      expect(next).toMatchObject({ searchScope: "head", complete: true });
    });
    resetRgCache();
  });

  test("a search that could not look for definitions past the uses it lists is not complete", async () => {
    await inOrder(
      [{ exitCode: 0, interrupted: true }, { exitCode: 2 }],
      async (failure) => {
        resetRgCache();
        const uses = Array.from({ length: 101 }, (_, i) =>
          rgMatch("./src/other.ts", i + 1, "charge();", 0)
        ).join("\n");
        const runtime: CodeNavRuntime = {
          runCommand: async (_command, args) =>
            await Promise.resolve({
              stdout: args.includes("--json") ? uses : "",
              stderr: "",
              exitCode: 0,
              ...(args.includes("--regexp") && failure),
            }),
        };
        const inPatch = await resolveCodeNav(
          runtime,
          request,
          { kind: "patch", patch, checkout: "/repo" },
          []
        );
        expect(inPatch).toMatchObject({
          searchScope: "patch",
          complete: false,
          stats: { capped: false },
        });
        expect([
          places(inPatch.definitions),
          places(inPatch.references),
        ]).toEqual([["src/pay.ts:12"], ["src/pay.ts:42"]]);
        // With no patch to answer instead, the uses that were found are still worth showing.
        const { complete, references } = await resolveCodeNav(
          runtime,
          request,
          { kind: "checkout", cwd: "/repo" },
          []
        );
        expect({ complete, references: references.length }).toEqual({
          complete: false,
          references: 50,
        });
      }
    );
    resetRgCache();
  });

  test("without ripgrep a verified checkout still answers from the patch, and says that is all it searched", async () => {
    resetRgCache();
    const runtime: CodeNavRuntime = {
      runCommand: async () =>
        await Promise.resolve({ stdout: "", stderr: "", exitCode: 1 }),
    };
    const result = await resolveCodeNav(
      runtime,
      request,
      { kind: "patch", patch, checkout: "/repo" },
      []
    );
    resetRgCache();
    expect(result).toMatchObject({ backend: "search", searchScope: "patch" });
    expect(places(result.definitions)).toEqual(["src/pay.ts:12"]);
  });

  test("a definition after more uses than are listed is still found, by a click and by hover", async () => {
    await inOrder(
      [
        [
          "in the same file, with nothing left out",
          added("src/pay.ts", [...usesCharge(50), "function charge() {}"]),
          false,
        ],
        [
          "in the same file, with uses left out",
          added("src/pay.ts", [...usesCharge(51), "function charge() {}"]),
          true,
        ],
        [
          "in another file",
          added("src/pay.ts", usesCharge(60)) +
            added("src/z.ts", ["", "function charge() {}"]),
          true,
        ],
      ] as const,
      async ([name, text, capped]) => {
        const result = await resolveCodeNav(
          noCommands,
          request,
          { kind: "patch", patch: text },
          ["src/pay.ts"]
        );
        const hover = await resolveCodeNavHover(
          noCommands,
          request,
          { kind: "patch", patch: text },
          ["src/pay.ts"]
        );
        expect({
          name,
          definitions: result.definitions.length,
          references: result.references.length,
          capped: result.stats.capped,
        }).toEqual({ name, definitions: 1, references: 50, capped });
        expect({
          name,
          signature: hover.definition?.signature,
          capped: hover.capped,
        }).toEqual({ name, signature: "function charge() {}", capped });
      }
    );
  });

  test.if(hasValue(RG_PATH))(
    "searches the same C, C++, TypeScript and JavaScript files as ripgrep",
    async () => {
      const paths = [
        "c",
        "C",
        "h",
        "H",
        "cats",
        "cpp",
        "hpp",
        "cxx",
        "hxx",
        "cc",
        "hh",
        "inl",
        "CPP",
        "INL",
        "ts",
        "tsx",
        "cts",
        "mts",
        "ctsx",
        "js",
        "jsx",
        "cjs",
        "mjs",
        "cjsx",
        "vue",
      ].flatMap((extension) => [
        `${extension}-file.${extension}`,
        `${extension}-in.${extension}.in`,
      ]);
      const root = mkdtempSync(
        nodePath.join(tmpdir(), "plannotator-rg-types-")
      );
      try {
        for (const path of paths) {
          writeFileSync(nodePath.join(root, path), "charge();\n");
        }
        const text = paths.map((path) => added(path, ["charge();"])).join("");
        await inOrder(
          [
            ["c", "c"],
            ["cpp", "cpp"],
            ["typescript", "ts"],
            ["javascript", "js"],
          ] as const,
          async ([language, type]) => {
            const ripgrep = spawnSync(
              "rg",
              ["--no-config", "--files", "--type", type],
              { cwd: root, encoding: "utf-8" }
            )
              .stdout.trim()
              .split("\n");
            const result = await resolveCodeNav(
              noCommands,
              { ...request, language },
              { kind: "patch", patch: text },
              []
            );
            expect({
              language,
              files: result.references.map((hit) => hit.filePath).toSorted(),
            }).toEqual({ language, files: ripgrep.toSorted() });
          }
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  );

  test("a definition from an earlier commit is found at its final line, and one a later commit replaced is not", async () => {
    const define = commit(
      "a",
      "@@ -1 +1,3 @@\n-old\n+// Charges the card.\n+function charge() {}\n+function refund() {}\n"
    );
    const use = commit(
      "b",
      "@@ -0,0 +1 @@\n+import x;\n@@ -3 +4 @@\n-function refund() {}\n+function repay() {}\n@@ -20,0 +22 @@\n+charge(); refund();\n"
    );
    const ask = async (symbol: string) =>
      await resolveCodeNav(
        noCommands,
        { ...request, symbol },
        { kind: "patch", patch: use + define },
        []
      );
    const charge = await ask("charge");
    expect([places(charge.definitions), places(charge.references)]).toEqual([
      ["src/pay.ts:3"],
      ["src/pay.ts:22"],
    ]);
    const askResult = await ask("refund");
    expect(askResult.definitions).toEqual([]);
    const hover = await resolveCodeNavHover(
      noCommands,
      request,
      { kind: "patch", patch: use + define },
      []
    );
    expect(hover.definition).toMatchObject({
      line: 3,
      signature: "function charge() {}",
      doc: "Charges the card.",
    });
  });

  test("searches the same Ruby files as ripgrep", async () => {
    const paths = [
      "lib/a.rb",
      "tasks/d.rake",
      "gui.rbw",
      "a.gemspec",
      ".irbrc",
      "config.ru",
      "Rakefile",
      "bin/config.ru",
    ];
    const text = [...paths, "config.run", "rake", "a.rake.txt"]
      .map((path) => added(path, ["charge()"]))
      .join("");
    const result = await resolveCodeNav(
      noCommands,
      { ...request, language: "ruby" },
      { kind: "patch", patch: text },
      []
    );
    expect(result.references.map((hit) => hit.filePath).toSorted()).toEqual(
      paths.toSorted()
    );
  });

  test("a symbol that starts or is a line break finds nothing and ends", async () => {
    await inOrder(["\n", "\ncharge"], async (symbol) => {
      const resolveCodeNavResult = await resolveCodeNav(
        noCommands,
        { ...request, symbol },
        { kind: "patch", patch },
        []
      );
      expect(resolveCodeNavResult.references).toEqual([]);
    });
  });

  test("lines that start the same for 200 characters are told apart by their hash", async () => {
    const start = `const x = ${" ".repeat(190)}`;
    const {
      references: [hit],
    } = await resolveCodeNav(
      noCommands,
      request,
      {
        kind: "patch",
        patch: added("src/pay.ts", [`${start}other();`, `${start}charge();`]),
      },
      []
    );
    expect(hit).toMatchObject({
      line: 2,
      snippet: `${start}…`,
      lineHash: expect.any(String) as unknown,
    });
  });
});

const requestWithoutLanguage = <T extends { language?: string }>({
  language: _language,
  ...rest
}: T) => rest;
