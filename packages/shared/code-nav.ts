/**
 * Search-based code navigation — shared types and pure logic.
 *
 * Runtime-agnostic: both Bun and Node servers provide their own
 * CodeNavRuntime implementation to run subprocess commands.
 */

import { quoteSourceLine } from "@plannotator/core/source-line";
import type { SourceLineQuote } from "@plannotator/core/source-line";

import { readPatchSectionFiles, readPatchSections } from "./patch-backing";
import { shownLines } from "./patch-sections";
import type { PatchSection } from "./patch-sections";
import { hasValue, isRecord } from "./project.ts";
import type { ReviewGitRuntime } from "./review-core";

const validateFilePath = (filePath: string): void => {
  if (filePath.includes("..") || filePath.startsWith("/")) {
    throw new Error("Invalid file path");
  }
};

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface CodeNavRequest {
  symbol: string;
  filePath: string;
  line: number;
  charStart: number;
  side: "old" | "new";
  language?: string;
}

export interface CodeNavLocation extends SourceLineQuote {
  kind: "definition" | "reference";
  confidence: "likely" | "possible";
  filePath: string;
  line: number;
  /** Where the symbol starts in the line: 0-based, in UTF-16 units, a leading BOM not counted. */
  column: number;
}

export interface CodeNavResponse {
  backend: "search" | "unavailable";
  complete: boolean;
  definitions: CodeNavLocation[];
  references: CodeNavLocation[];
  stats: { elapsedMs: number; capped: boolean };
  /** "patch": only the lines shown in a caller-supplied patch were searched. */
  searchScope: "head" | "patch";
  /**
   * Files a search of the checkout left out, when there are any: the patch only
   * moves, copies or changes the mode of them, so it neither shows a line of
   * them nor says which version they hold.
   */
  unsearchedFiles?: number;
}

/** What a lookup searches. */
export type CodeNavCorpus =
  | { kind: "checkout"; cwd: string }
  /**
   * A caller-supplied patch. `checkout` is a repository verified to hold its
   * base (`resolvePatchBacking`), where the patch may or may not be applied.
   */
  | { kind: "patch"; patch: string; checkout?: string };

export interface CodeNavRuntime {
  runCommand: (
    command: string,
    args: string[],
    options?: { cwd?: string; timeoutMs?: number }
    /** `interrupted`: it was killed, by its timeout or anything else, so its output and exit code say nothing. */
  ) => Promise<{
    stdout: string;
    stderr: string;
    exitCode: number;
    interrupted?: boolean;
  }>;
  /**
   * Read one repo-relative file for hover enrichment. Optional so the vendored
   * type stays backward compatible and `/resolve` callers never provide it —
   * without it hover degrades to the definition location plus references.
   *
   * Implementations must return `null` (never throw) for a missing or
   * unreadable file, and for one larger than CODE_NAV_MAX_FILE_BYTES — the
   * ceiling rg itself searches under (`--max-filesize 1M`). They must not
   * follow a symlink or leave `cwd`: `readContainedText` does all of this.
   */
  readFile?: (
    path: string,
    options?: { cwd?: string }
  ) => Promise<string | null>;
  /**
   * Reads the files a caller-supplied patch changes at their reviewed version.
   * Without it those files are searched in the patch's own lines only.
   */
  git?: ReviewGitRuntime;
}

/**
 * What a definition regex matched. Tier 0 reads it off the pattern that fired;
 * later tiers fill it from an AST or an index.
 */
export type SymbolKind =
  | "function"
  | "method"
  | "class"
  | "interface"
  | "type"
  | "enum"
  | "const"
  | "variable"
  | "struct"
  | "trait"
  | "module";

export interface CodeNavHoverLocation {
  filePath: string;
  line: number;
  column: number;
}

export interface CodeNavHoverDefinition extends CodeNavHoverLocation {
  confidence: "likely" | "possible";
  /** Tier 0: from the matched def-regex. Tier 1+: AST / SCIP. */
  symbolKind: SymbolKind | null;
  /** Tier 0: the matched line plus a short read-ahead. Tier 1+: exact. */
  signature: string | null;
  /** True in Tier 0 — the card renders a "matched line" cue. */
  signatureApproximate: boolean;
  /** Tier 0: heuristic comment scan. Tier 1+: the real doc node. */
  doc: string | null;
  preview: { startLine: number; lines: string[] } | null;
  /** Ranked definitions beyond this one, within the search caps. */
  otherCandidateCount: number;
}

export interface CodeNavHoverReference {
  filePath: string;
  line: number;
  column: number;
  snippet: string;
}

export interface CodeNavHoverResponse {
  backend: "search" | "unavailable";
  /** Tier 1 widens this to 'syntax', Tier 2 to 'index'. */
  source: "search";
  symbol: string;
  definition: CodeNavHoverDefinition | null;
  /**
   * The runner-up definition, present only when the search found EXACTLY two
   * candidates. Three or more means the top match is too weak to name a second
   * on the card, and the extras belong in the References panel.
   */
  alternateDefinition: CodeNavHoverLocation | null;
  references: CodeNavHoverReference[];
  referenceCount: number;
  capped: boolean;
  stats: { elapsedMs: number };
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * Directory exclusions are split in two (#1558).
 *
 * A ripgrep glob with no slash matches a path SEGMENT at any depth, so
 * `--glob !vendor` prunes every directory named `vendor` anywhere in the tree
 * — including a first-party Java package such as
 * `src/main/java/com/example/vendor/app/`, whose symbols then resolve to
 * "No results". The same trap applies to `target` (Maven's build dir, but also
 * an ordinary package/module name) and to `build` / `dist` / `coverage`, which
 * are common nested directories in monorepos and in source trees alike.
 *
 * ALWAYS_IGNORED names can only ever be tool output, so they stay excluded at
 * any depth. ROOT_ONLY names are ambiguous and are excluded only at the search
 * root (`--glob !/vendor`, anchored like a gitignore rule); nested copies that
 * really are build output are already skipped by ripgrep's default .gitignore
 * handling.
 */
const CODE_NAV_ALWAYS_IGNORED_DIRS = [
  "node_modules",
  ".git",
  ".next",
  "__pycache__",
  ".turbo",
  ".cache",
  ".venv",
  ".pytest_cache",
];

const CODE_NAV_ROOT_ONLY_IGNORED_DIRS = [
  "vendor",
  "target",
  "build",
  "dist",
  "coverage",
];

const RG_TYPE_MAP: Record<string, string> = {
  typescript: "ts",
  javascript: "js",
  python: "py",
  go: "go",
  rust: "rust",
  java: "java",
  ruby: "ruby",
  cpp: "cpp",
  c: "c",
};

/** The file names ripgrep's type filter above admits (`rg --type-list`, case included), for lines searched in process. */
const LANGUAGE_FILES: Record<string, RegExp> = {
  typescript: /\.(?:[cm]?ts|tsx)$/u,
  javascript: /\.(?:[cm]?js|jsx|vue)$/u,
  python: /\.pyi?$/u,
  go: /\.go$/u,
  rust: /\.rs$/u,
  java: /\.(?:java|jspx?|properties)$/u,
  ruby: /(?:\.(?:rbw?|rake|gemspec)|(?:^|\/)(?:Gemfile|Rakefile|\.irbrc|config\.ru))$/u,
  cpp: /\.(?:(?:[ChH]|[ch]pp|[ch]xx|cc|hh)(?:\.in)?|inl)$/u,
  c: /\.(?:[chH](?:\.in)?|cats)$/u,
};

// ---------------------------------------------------------------------------
// Definition patterns
// ---------------------------------------------------------------------------

/**
 * Each pattern carries the kind it proves. Alternations that used to span
 * several kinds (`const|let|var`, `interface|type`, go's optional receiver)
 * are split one-per-kind: the union of the patterns is unchanged, so
 * definition-vs-reference classification is identical, but a match now also
 * names WHAT was defined.
 */
interface DefinitionPattern {
  pattern: string;
  kind: SymbolKind;
}

interface DefinitionPatternSet {
  languages: string[];
  patterns: DefinitionPattern[];
}

const DEFINITION_PATTERNS: DefinitionPatternSet[] = [
  {
    languages: ["typescript", "javascript"],
    patterns: [
      {
        pattern: String.raw`(?:export\s+)?(?:async\s+)?function\s+SYMBOL\b`,
        kind: "function",
      },
      {
        pattern: String.raw`(?:export\s+)?const\s+SYMBOL\s*[=:]`,
        kind: "const",
      },
      {
        pattern: String.raw`(?:export\s+)?(?:let|var)\s+SYMBOL\s*[=:]`,
        kind: "variable",
      },
      { pattern: String.raw`(?:export\s+)?class\s+SYMBOL\b`, kind: "class" },
      {
        pattern: String.raw`(?:export\s+)?interface\s+SYMBOL\b`,
        kind: "interface",
      },
      { pattern: String.raw`(?:export\s+)?type\s+SYMBOL\b`, kind: "type" },
      { pattern: String.raw`(?:export\s+)?enum\s+SYMBOL\b`, kind: "enum" },
      {
        pattern: String.raw`^\s+(?:(?:async|static|readonly|get|set|private|protected|public)\s+)+SYMBOL\s*[(<:]`,
        kind: "method",
      },
    ],
  },
  {
    languages: ["python"],
    patterns: [
      { pattern: String.raw`(?:^|\s)def\s+SYMBOL\s*\(`, kind: "function" },
      { pattern: String.raw`(?:^|\s)class\s+SYMBOL\b`, kind: "class" },
      { pattern: String.raw`^SYMBOL\s*=`, kind: "variable" },
    ],
  },
  {
    languages: ["go"],
    patterns: [
      { pattern: String.raw`func\s+\([^)]+\)\s+SYMBOL\s*\(`, kind: "method" },
      { pattern: String.raw`func\s+SYMBOL\s*\(`, kind: "function" },
      { pattern: String.raw`type\s+SYMBOL\s`, kind: "type" },
      { pattern: String.raw`var\s+SYMBOL\s`, kind: "variable" },
    ],
  },
  {
    languages: ["rust"],
    patterns: [
      {
        pattern: String.raw`(?:pub(?:\([^)]*\))?\s+)?fn\s+SYMBOL\b`,
        kind: "function",
      },
      {
        pattern: String.raw`(?:pub(?:\([^)]*\))?\s+)?struct\s+SYMBOL\b`,
        kind: "struct",
      },
      {
        pattern: String.raw`(?:pub(?:\([^)]*\))?\s+)?enum\s+SYMBOL\b`,
        kind: "enum",
      },
      {
        pattern: String.raw`(?:pub(?:\([^)]*\))?\s+)?trait\s+SYMBOL\b`,
        kind: "trait",
      },
      {
        pattern: String.raw`(?:pub(?:\([^)]*\))?\s+)?type\s+SYMBOL\b`,
        kind: "type",
      },
      {
        pattern: String.raw`(?:pub(?:\([^)]*\))?\s+)?mod\s+SYMBOL\b`,
        kind: "module",
      },
    ],
  },
];

const GENERIC_DEFINITION_PATTERNS: DefinitionPattern[] = [
  {
    pattern: String.raw`(?:function|def|func|fn)\s+SYMBOL\b`,
    kind: "function",
  },
  { pattern: String.raw`class\s+SYMBOL\b`, kind: "class" },
  { pattern: String.raw`struct\s+SYMBOL\b`, kind: "struct" },
  { pattern: String.raw`enum\s+SYMBOL\b`, kind: "enum" },
  { pattern: String.raw`trait\s+SYMBOL\b`, kind: "trait" },
  { pattern: String.raw`interface\s+SYMBOL\b`, kind: "interface" },
  { pattern: String.raw`type\s+SYMBOL\b`, kind: "type" },
  { pattern: String.raw`const\s+SYMBOL\s*[=:]`, kind: "const" },
  { pattern: String.raw`(?:let|var|val)\s+SYMBOL\s*[=:]`, kind: "variable" },
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const escapeRegex = (str: string): string =>
  str.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");

const sameDirectory = (a: string, b: string): boolean => {
  const dirA = a.lastIndexOf("/");
  const dirB = b.lastIndexOf("/");
  if (dirA === -1 && dirB === -1) {
    return true;
  }
  return a.slice(0, dirA) === b.slice(0, dirB);
};

const isTestFile = (filePath: string): boolean =>
  /(?:test|spec|__tests__|_test\.|\.test\.|\.spec\.)/iu.test(filePath);

// ---------------------------------------------------------------------------
// rg argument construction
// ---------------------------------------------------------------------------

/** Ordered path segments, `/` and `\` alike, with `.` and empties dropped. */
const splitPath = (filePath: string): string[] =>
  filePath
    .split(/[/\\]/u)
    .filter((segment) => segment.length > 0 && segment !== ".");

/** Path segments of a repo-relative file path, `/` and `\` alike. */
const pathSegments = (filePath: string): Set<string> =>
  new Set(splitPath(filePath));

/** Do `segments[0..i]` name the same directory the origin sits under? */
const isAncestorOfOrigin = (
  segments: string[],
  origin: string[],
  i: number
): boolean => {
  if (origin.length <= i + 1) {
    return false;
  }
  for (let j = 0; j <= i; j += 1) {
    if (origin[j] !== segments[j]) {
      return false;
    }
  }
  return true;
};

/**
 * Is `matchPath` allowed for a request that came from `originFilePath`?
 *
 * The origin-file exemption (#1558) lifts a directory exclusion so a symbol in
 * a changed file can always find its own siblings. Lifting the GLOB, though,
 * lifts it for the whole tree: a request from
 * `src/main/java/com/example/vendor/app/Widget.java` also started returning
 * matches from the repo-ROOT `vendor/`, which is exactly the third-party tree
 * the exclusion exists for (#1559 follow-up).
 *
 * So the exemption is narrowed to the directory INSTANCE the origin lives in:
 * a match under an excluded directory is kept only when that same directory is
 * an ancestor of the origin file. Root-only names are additionally only
 * considered at the search root, which is where `--glob !/vendor` prunes.
 */
export const isCodeNavPathAllowed = (
  matchPath: string,
  originFilePath?: string
): boolean => {
  const segments = splitPath(matchPath);
  const origin = hasValue(originFilePath) ? splitPath(originFilePath) : [];
  // Only directory segments can be excluded; the last segment is the file.
  for (let i = 0; i < segments.length - 1; i += 1) {
    const name = segments[i];
    if (name === undefined) {
      continue;
    }
    const excluded =
      CODE_NAV_ALWAYS_IGNORED_DIRS.includes(name) ||
      (i === 0 && CODE_NAV_ROOT_ONLY_IGNORED_DIRS.includes(name));
    if (!excluded) {
      continue;
    }
    if (!isAncestorOfOrigin(segments, origin, i)) {
      return false;
    }
  }
  return true;
};

/** Locations of each kind kept per file. */
const MAX_MATCHES_PER_FILE = 50;

/** Lines ripgrep reports per file: one that reaches it has more than is kept of one kind or the other, so no cut goes unseen. */
const RG_MAX_COUNT = 2 * MAX_MATCHES_PER_FILE + 1;

let lastMatchers: {
  symbol: string;
  language?: string | undefined;
  matchers: { matcher: RegExp; kind: SymbolKind }[];
} | null = null;

/** Compiled once per lookup: every line that names the symbol is classified. */
const definitionMatchers = (symbol: string, language?: string) => {
  if (
    !lastMatchers ||
    lastMatchers.symbol !== symbol ||
    lastMatchers.language !== language
  ) {
    const escaped = escapeRegex(symbol);
    const own = hasValue(language)
      ? DEFINITION_PATTERNS.find((set) => set.languages.includes(language))
          ?.patterns
      : undefined;
    lastMatchers = {
      symbol,
      language,
      matchers: [...(own ?? []), ...GENERIC_DEFINITION_PATTERNS].map(
        ({ pattern, kind }) => ({
          // A function, so a `$&` in the symbol is not a replacement pattern.
          matcher: new RegExp(
            pattern.replace("SYMBOL", () => escaped),
            "u"
          ),
          kind,
        })
      ),
    };
  }
  return lastMatchers.matchers;
};

export const buildRgArgs = (
  symbol: string,
  language?: string,
  /**
   * Repo-relative path the request originated from. Belt and braces for
   * #1558: a segment the origin file itself lives under is never excluded for
   * that request, so a symbol in a changed file can always find its own
   * siblings even if the directory name looks like tool output.
   */
  originFilePath?: string,
  /** Find only lines that look like a definition of the symbol. */
  definitionsOnly = false
): string[] => {
  const args: string[] = [
    // A user's own ripgrep config could follow symlinks out of the repository, or change what a type means.
    "--no-config",
    "--no-follow",
    "--json",
    "--line-number",
    "--column",
    "--max-count",
    String(RG_MAX_COUNT),
    "--max-filesize",
    "1M",
    "--no-messages",
  ];

  const originSegments = hasValue(originFilePath)
    ? pathSegments(originFilePath)
    : new Set<string>();
  // Which directory the origin file sits at the TOP of, if any. A root-only
  // glob prunes the search root alone, so only an origin that actually lives
  // under that root directory needs the exclusion lifted — a first-party
  // package deeper in the tree (`src/…/vendor/app/`) was never pruned by it,
  // and lifting it for that request un-excluded the real `vendor/` (#1559).
  const originRoot = hasValue(originFilePath)
    ? (splitPath(originFilePath)[0] ?? "")
    : "";

  for (const dir of CODE_NAV_ALWAYS_IGNORED_DIRS) {
    if (originSegments.has(dir)) {
      continue;
    }
    args.push("--glob", `!${dir}`);
  }

  for (const dir of CODE_NAV_ROOT_ONLY_IGNORED_DIRS) {
    if (originRoot === dir) {
      continue;
    }
    // Leading slash anchors the glob to the search root, so only a top-level
    // `vendor/` (etc.) is pruned — not a same-named package deeper in the tree.
    args.push("--glob", `!/${dir}`);
  }

  if (hasValue(language)) {
    const rgType = RG_TYPE_MAP[language];
    if (hasValue(rgType)) {
      args.push("--type", rgType);
    }
  }

  if (definitionsOnly) {
    for (const { matcher } of definitionMatchers(symbol, language)) {
      args.push("--regexp", matcher.source);
    }
    args.push("--", ".");
  } else {
    args.push("--word-regexp", "--", escapeRegex(symbol), ".");
  }

  return args;
};

// ---------------------------------------------------------------------------
// rg JSON output parsing
// ---------------------------------------------------------------------------

/** ripgrep's spelling of text, or of base64 bytes where they are not UTF-8. */
type RgText = { text: string } | { bytes: string };

interface RgMatchData {
  path: RgText;
  lines: RgText;
  line_number: number;
}

/** Locations of each kind kept from a whole search. */
const PARSE_CAP = 500;

let lastWord: { symbol: string; matcher: RegExp } | null = null;

/** The symbol as a whole word, as ripgrep's `--word-regexp` sees one. */
const wordMatcher = (symbol: string): RegExp => {
  if (lastWord?.symbol !== symbol) {
    const word = String.raw`[\p{Alphabetic}\p{M}\p{Nd}\p{Pc}]`;
    lastWord = {
      symbol,
      matcher: new RegExp(`(?<!${word})${escapeRegex(symbol)}(?!${word})`, "u"),
    };
  }
  return lastWord.matcher;
};

/** What a line says about the symbol, and where: the name being defined, else its first use. */
const matchLine = (line: string, symbol: string, language?: string) => {
  for (const { matcher, kind } of definitionMatchers(symbol, language)) {
    const match = matcher.exec(line);
    // Patterns end in the symbol and at most a `=`, `:`, `(`, `<` or space, so its last occurrence is the name.
    if (match) {
      return {
        kind: "definition" as const,
        symbolKind: kind,
        column: match.index + match[0].lastIndexOf(symbol),
      };
    }
  }
  const column =
    wordMatcher(symbol).exec(line)?.index ?? Math.max(0, line.indexOf(symbol));
  return { kind: "reference" as const, symbolKind: null, column };
};

/** The column comes from the line alone, so it is the same whichever search found it. */
const toLocation = (
  filePath: string,
  line: number,
  text: string,
  symbol: string,
  language?: string
): CodeNavLocation => {
  const source = text.replace(/^\uFEFF/u, "").trimEnd();
  const { kind, column } = matchLine(source, symbol, language);
  return {
    kind,
    confidence: kind === "definition" ? "likely" : "possible",
    filePath,
    line,
    column,
    ...quoteSourceLine(source),
  };
};

/**
 * ripgrep's spelling of a path under `.`, as the rest of the app spells it. It
 * starts every path with the platform's own separator, which is what tells a
 * Windows path from a POSIX name with a backslash in it.
 */
const repoPath = (path: string): string => {
  if (path.startsWith(".\\")) {
    return path.slice(2).replaceAll("\\", "/");
  }
  return path.startsWith("./") ? path.slice(2) : path;
};

/**
 * Same decision as {@link classifyMatch}, but it also reports WHICH pattern
 * fired. The kind is free information the classifier already computed and
 * used to throw away; the hover card renders it as a badge.
 */
export const classifyMatchDetailed = (
  snippet: string,
  symbol: string,
  language?: string
): { kind: "definition" | "reference"; symbolKind: SymbolKind | null } => {
  const { kind, symbolKind } = matchLine(snippet, symbol, language);
  return { kind, symbolKind };
};

export const parseRgJsonOutput = (
  stdout: string,
  symbol: string,
  language?: string,
  /** Hits in other files are dropped before they count toward the cap. */
  isWanted: (filePath: string) => boolean = () => true
): { locations: CodeNavLocation[]; capped: boolean } => {
  const locations: CodeNavLocation[] = [];
  const total = { definition: 0, reference: 0 };
  const perFile = new Map<string, { definition: number; reference: number }>();
  let capped = false;
  const lines = stdout.split("\n");

  for (const line of lines) {
    if (!line.trim()) {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }

    if (
      !isRecord(parsed) ||
      parsed.type !== "match" ||
      !isMatchData(parsed.data)
    ) {
      continue;
    }

    const d = parsed.data;
    // A name that is not UTF-8 cannot be asked for, here or by the browser.
    if (!("text" in d.path)) {
      continue;
    }
    const filePath = repoPath(d.path.text);

    if (!isWanted(filePath)) {
      continue;
    }
    // Decoded as the file itself is when it is opened, so the line is found there.
    const text =
      "text" in d.lines
        ? d.lines.text
        : Buffer.from(d.lines.bytes, "base64").toString("utf-8");
    const { kind } = classifyMatchDetailed(text.trimEnd(), symbol, language);
    const file = perFile.get(filePath) ?? { definition: 0, reference: 0 };
    perFile.set(filePath, file);
    if (file[kind] >= MAX_MATCHES_PER_FILE) {
      capped = true;
      continue;
    }
    if (total[kind] >= PARSE_CAP) {
      capped = true;
      // Every further line costs time, and a search can report hundreds of thousands.
      break;
    }
    file[kind] += 1;
    total[kind] += 1;
    locations.push(toLocation(filePath, d.line_number, text, symbol, language));
  }

  return { locations, capped };
};

// ---------------------------------------------------------------------------
// Match classification
// ---------------------------------------------------------------------------

export const classifyMatch = (
  snippet: string,
  symbol: string,
  language?: string
): "definition" | "reference" =>
  classifyMatchDetailed(snippet, symbol, language).kind;

// ---------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------

export const rankLocations = (
  locations: CodeNavLocation[],
  context: {
    sourceFilePath: string;
    changedFiles: string[];
    isTestFile: boolean;
  },
  cap = 50
): {
  definitions: CodeNavLocation[];
  references: CodeNavLocation[];
  capped: boolean;
} => {
  const changedSet = new Set(context.changedFiles);

  const score = (loc: CodeNavLocation): number => {
    let s = 0;

    if (loc.filePath === context.sourceFilePath) {
      s += 1000;
    } else if (changedSet.has(loc.filePath)) {
      s += 500;
    } else if (sameDirectory(loc.filePath, context.sourceFilePath)) {
      s += 200;
    }

    if (isTestFile(loc.filePath) && !context.isTestFile) {
      s -= 300;
    }

    if (loc.kind === "definition") {
      s += 100;
    }
    if (loc.confidence === "likely") {
      s += 50;
    }

    return s;
  };

  const sorted = locations.toSorted((a, b) => score(b) - score(a));
  // Each kind has its own cap, so many uses never push out the definition.
  const definitions = sorted.filter((l) => l.kind === "definition");
  const references = sorted.filter((l) => l.kind === "reference");
  return {
    definitions: definitions.slice(0, cap),
    references: references.slice(0, cap),
    capped: definitions.length > cap || references.length > cap,
  };
};

// ---------------------------------------------------------------------------
// Changed files extraction from unified diff patch
// ---------------------------------------------------------------------------

export const extractChangedFiles = (patch: string | null): string[] => {
  if (!hasValue(patch)) {
    return [];
  }
  const set = new Set<string>();
  const re = /^diff --git a\/(?<before>.+?) b\/(?<after>.+)$/gmu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(patch)) !== null) {
    if (m[1] !== undefined) {
      set.add(m[1]);
    }
    if (m[2] !== undefined) {
      set.add(m[2]);
    }
  }
  return [...set];
};

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export const validateCodeNavRequest = (body: unknown): string | null => {
  if (!isRecord(body)) {
    return "Invalid request body";
  }
  const b = body;

  if (typeof b.symbol !== "string" || !b.symbol.trim()) {
    return "Missing or empty symbol";
  }
  if (typeof b.filePath !== "string" || !b.filePath.trim()) {
    return "Missing filePath";
  }
  try {
    validateFilePath(b.filePath);
  } catch {
    return "Invalid filePath";
  }
  if (b.side !== "old" && b.side !== "new") {
    return "side must be 'old' or 'new'";
  }

  return null;
};

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

let rgAvailable: boolean | null = null;

interface RgSearch {
  status: "ok" | "failed" | "unavailable";
  locations: CodeNavLocation[];
  /** The search itself left hits out, before any ranking. */
  capped: boolean;
}
const key = (location: CodeNavLocation) =>
  `${location.line}:${location.filePath}`;

const searchCheckout = async (
  runtime: CodeNavRuntime,
  request: CodeNavRequest,
  cwd: string,
  timeoutMs: number,
  isWanted: (filePath: string) => boolean = () => true
): Promise<RgSearch> => {
  if (rgAvailable === null) {
    const check = await runtime.runCommand("rg", ["--version"], {
      cwd,
      timeoutMs: 2000,
    });
    // A check that ran out of time is no answer to remember.
    if (check.interrupted === true) {
      return { status: "failed", locations: [], capped: false };
    }
    rgAvailable = check.exitCode === 0;
  }
  if (!rgAvailable) {
    return { status: "unavailable", locations: [], capped: false };
  }

  const deadline = Date.now() + timeoutMs;
  const search = async (definitionsOnly: boolean) => {
    const args = buildRgArgs(
      request.symbol,
      request.language,
      request.filePath,
      definitionsOnly
    );
    const result = await runtime.runCommand("rg", args, {
      cwd,
      timeoutMs: Math.max(1, deadline - Date.now()),
    });
    // Exit code 1 = no matches (normal); anything above it is an error.
    if (result.interrupted === true || result.exitCode > 1) {
      return null;
    }
    return parseRgJsonOutput(
      result.stdout,
      request.symbol,
      request.language,
      (path) => isCodeNavPathAllowed(path, request.filePath) && isWanted(path)
    );
  };

  const found = await search(false);
  if (!found) {
    return { status: "failed", locations: [], capped: false };
  }
  // Uses that were cut short may have hidden a definition after them.
  if (!found.capped) {
    return { status: "ok", ...found };
  }
  const definitions = await search(true);
  if (!definitions) {
    return { status: "failed", ...found };
  }

  const known = new Set(found.locations.map(key));
  const more = definitions.locations.filter(
    (location) => location.kind === "definition" && !known.has(key(location))
  );
  return {
    status: "ok",
    locations: [...found.locations, ...more],
    capped: true,
  };
};

/** Source lines holding a location, and its index in them. */
type LinesAt = (
  loc: CodeNavLocation
) => Promise<{ lines: string[]; index: number } | null>;

interface CorpusSearch extends RgSearch {
  /** False when a search of the checkout did not finish or left files out, so there may be hits nobody looked at. */
  complete: boolean;
  unsearchedFiles?: number;
  searchScope: CodeNavResponse["searchScope"];
  linesAt: LinesAt;
}

/** A slice of a string keeps all of it in memory, and a hit must not keep its file. */
const detached = (text: string) =>
  Buffer.from(text, "utf16le").toString("utf16le");

/** Every line of `text` that names the symbol, without splitting the rest into lines. */
const searchText = (
  text: string,
  firstLine: number,
  filePath: string,
  request: CodeNavRequest
): { locations: CodeNavLocation[]; capped: boolean } => {
  const { symbol, language } = request;
  const word = wordMatcher(symbol);
  const found: Record<"definition" | "reference", CodeNavLocation[]> = {
    definition: [],
    reference: [],
  };
  let capped = false;
  let line = firstLine;
  let counted = 0;
  for (let at = text.indexOf(symbol); at !== -1;) {
    const start = text.lastIndexOf("\n", at - 1) + 1;
    const newline = text.indexOf("\n", at);
    const end = newline === -1 ? text.length : newline;
    for (
      let i = text.indexOf("\n", counted);
      i !== -1 && i < start;
      i = text.indexOf("\n", i + 1)
    ) {
      line += 1;
    }
    counted = start;
    const source = text.slice(start, end);
    if (word.test(source)) {
      const hit = toLocation(filePath, line, source, symbol, language);
      const kept = found[hit.kind];
      if (kept.length < MAX_MATCHES_PER_FILE) {
        kept.push({ ...hit, snippet: detached(hit.snippet) });
      } else {
        capped = true;
      }
    }
    at = text.indexOf(symbol, Math.max(end, at + 1));
  }
  return { locations: [...found.definition, ...found.reference], capped };
};

/** Only the lines around it without a gap: the next ones the patch shows are not next to it in the file. */
const shownLinesAt = (
  section: PatchSection | undefined,
  loc: CodeNavLocation
): { lines: string[]; index: number } | null => {
  const run =
    section &&
    shownLines(section).find(
      ({ start, lines }) => loc.line >= start && loc.line < start + lines.length
    );
  return run ? { lines: run.lines, index: loc.line - run.start } : null;
};

/** Mirrors rg's own `--max-filesize 1M`: never read what rg would not search. */
export const CODE_NAV_MAX_FILE_BYTES = 1024 * 1024;

const readSourceLines = async (
  runtime: CodeNavRuntime,
  filePath: string,
  cwd: string
): Promise<string[] | null> => {
  if (!runtime.readFile) {
    return null;
  }
  try {
    validateFilePath(filePath);
  } catch {
    return null;
  }
  let content: string | null = null;
  try {
    content = await runtime.readFile(filePath, { cwd });
  } catch {
    return null;
  }
  if (content === null || content.length > CODE_NAV_MAX_FILE_BYTES) {
    return null;
  }
  return content.split("\n");
};

const diskLinesAt = async (
  runtime: CodeNavRuntime,
  loc: CodeNavLocation,
  cwd: string
) => {
  const lines = await readSourceLines(runtime, loc.filePath, cwd);
  return lines && { lines, index: loc.line - 1 };
};

/**
 * Searches the code a caller-supplied patch leads to: the new side of its own
 * lines, plus the rest of a verified checkout.
 *
 * The checkout may hold a patched file before or after the patch, or moved on
 * since, so what is on disk there can be moved or replaced code. A patched file
 * is therefore searched in its reviewed version, read by the patch's own blob
 * ids, or in the patch's own lines when that version cannot be verified;
 * ripgrep speaks only for the files the patch leaves alone.
 */
const searchPatch = async (
  runtime: CodeNavRuntime,
  request: CodeNavRequest,
  corpus: Extract<CodeNavCorpus, { kind: "patch" }>,
  timeoutMs: number
): Promise<CorpusSearch> => {
  const { checkout, patch } = corpus;
  const sections = readPatchSections(patch);
  const named = hasValue(request.language)
    ? LANGUAGE_FILES[request.language]
    : undefined;
  // A file that lost its name to a later one is gone, though it still speaks for the names it had before.
  const wanted = [...sections.owners].flatMap(([path, section]) =>
    path === section.file.path &&
    section.file.status !== "deleted" &&
    (!named || named.test(path)) &&
    isCodeNavPathAllowed(path, request.filePath)
      ? [section]
      : []
  );

  // Whatever goes wrong on disk, the patch can still answer for itself.
  const onDisk: RgSearch = hasValue(checkout)
    ? await searchCheckout(
        runtime,
        request,
        checkout,
        timeoutMs,
        (path) => !sections.owners.has(path)
      ).catch(() => ({ status: "failed", locations: [], capped: false }))
    : { status: "unavailable", locations: [], capped: false };
  const locations: CodeNavLocation[] = [];
  let capped = false;
  const add = (found: Pick<RgSearch, "locations" | "capped">) => {
    locations.push(...found.locations);
    capped ||= found.capped;
  };
  const searchShown = (section: PatchSection) => {
    for (const { start, lines } of shownLines(section)) {
      add(searchText(lines.join("\n"), start, section.file.path, request));
    }
  };

  // Without ripgrep the patch's own lines are still a complete answer about the patch.
  if (!hasValue(checkout) || onDisk.status !== "ok") {
    for (const symbol of wanted) {
      searchShown(symbol);
    }
    return {
      status: "ok",
      complete: onDisk.status !== "failed",
      locations,
      capped,
      searchScope: "patch",
      linesAt: async (loc) =>
        await Promise.resolve(
          shownLinesAt(sections.owners.get(loc.filePath), loc)
        ),
    };
  }

  const { git } = runtime;
  const versions = (files: PatchSection[]) =>
    git
      ? readPatchSectionFiles(
          git,
          checkout,
          sections,
          files,
          CODE_NAV_MAX_FILE_BYTES,
          request.symbol
        )
      : [];
  let unsearchedFiles = 0;
  const searchUnread = (section: PatchSection) => {
    searchShown(section);
    if (section.sameContent && !shownLines(section).length) {
      unsearchedFiles += 1;
    }
  };
  if (!git) {
    for (const symbol of wanted) {
      searchUnread(symbol);
    }
  }
  for await (const { section, file } of versions(wanted)) {
    if (file.newContent === null) {
      searchUnread(section);
    } else {
      add(searchText(file.newContent, 1, section.file.path, request));
    }
  }
  add(onDisk);

  return {
    status: "ok",
    complete: !unsearchedFiles,
    unsearchedFiles,
    locations,
    capped,
    searchScope: "head",
    async linesAt(loc) {
      const section = sections.owners.get(loc.filePath);
      if (!section) {
        return await diskLinesAt(runtime, loc, checkout);
      }
      // Read again rather than kept: only the chosen definition is ever needed.
      for await (const { file } of versions([section])) {
        if (file.newContent !== null) {
          return { lines: file.newContent.split("\n"), index: loc.line - 1 };
        }
      }
      return shownLinesAt(section, loc);
    },
  };
};

const locate = async (
  runtime: CodeNavRuntime,
  request: CodeNavRequest,
  corpus: CodeNavCorpus,
  changedFiles: string[],
  timeoutMs: number
): Promise<{ response: CodeNavResponse; linesAt: LinesAt }> => {
  const start = Date.now();
  const searchHead = async (cwd: string): Promise<CorpusSearch> => {
    const found = await searchCheckout(runtime, request, cwd, timeoutMs);
    return {
      ...found,
      complete: found.status !== "failed",
      searchScope: "head",
      linesAt: async (loc) => await diskLinesAt(runtime, loc, cwd),
    };
  };
  const search =
    corpus.kind === "patch"
      ? await searchPatch(runtime, request, corpus, timeoutMs)
      : await searchHead(corpus.cwd);

  const ranked = rankLocations(search.locations, {
    sourceFilePath: request.filePath,
    changedFiles,
    isTestFile: isTestFile(request.filePath),
  });

  return {
    response: {
      backend: search.status === "unavailable" ? "unavailable" : "search",
      complete: search.complete,
      definitions: ranked.definitions,
      references: ranked.references,
      searchScope: search.searchScope,
      ...(hasValue(search.unsearchedFiles)
        ? { unsearchedFiles: search.unsearchedFiles }
        : {}),
      stats: {
        elapsedMs: Date.now() - start,
        capped: ranked.capped || search.capped,
      },
    },
    linesAt: search.linesAt,
  };
};

const RESOLVE_TIMEOUT_MS = 5000;

export const resolveCodeNav = async (
  runtime: CodeNavRuntime,
  request: CodeNavRequest,
  corpus: CodeNavCorpus,
  changedFiles: string[]
): Promise<CodeNavResponse> => {
  const locateResult = await locate(
    runtime,
    request,
    corpus,
    changedFiles,
    RESOLVE_TIMEOUT_MS
  );
  return locateResult.response;
};

export const resetRgCache = (): void => {
  rgAvailable = null;
};

// ---------------------------------------------------------------------------
// Hover enrichment (Tier 0)
// ---------------------------------------------------------------------------

/** A hover answer that arrives after this is worse than no answer at all, so it waits less than a click. */
const HOVER_RG_TIMEOUT_MS = 3000;
const HOVER_REFERENCE_LIMIT = 5;
const SIGNATURE_MAX_CHARS = 300;
const SIGNATURE_READ_AHEAD_LINES = 2;
const DOC_MAX_LINES = 10;
const DOC_MAX_CHARS = 600;

const parenBalance = (text: string): number => {
  let depth = 0;
  for (const ch of text) {
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
    }
  }
  return depth;
};

/**
 * The matched definition line, extended by a short balanced-paren read-ahead
 * when the signature obviously continues. Always approximate in Tier 0: it is
 * a line of source, not a parsed declaration.
 */
export const buildSignature = (
  lines: string[],
  defLineIdx: number
): { text: string; approximate: true } | null => {
  const first = lines[defLineIdx];
  if (first === undefined) {
    return null;
  }

  let text = first.trim();
  if (!text) {
    return null;
  }

  for (
    let ahead = 1;
    ahead <= SIGNATURE_READ_AHEAD_LINES && parenBalance(text) > 0;
    ahead += 1
  ) {
    const next = lines[defLineIdx + ahead];
    if (next === undefined) {
      break;
    }
    text = `${text} ${next.trim()}`.trim();
  }

  if (text.length > SIGNATURE_MAX_CHARS) {
    text = `${text.slice(0, SIGNATURE_MAX_CHARS).trimEnd()}…`;
  }
  return { text, approximate: true };
};

/** Contiguous run of line comments directly above the def, skipping `skip` lines. */
const scanLineCommentRun = (
  lines: string[],
  defLineIdx: number,
  prefixes: string[],
  skip: (trimmed: string) => boolean
): string[] => {
  let i = defLineIdx - 1;
  while (i >= 0) {
    const line = lines[i];
    if (line === undefined || !skip(line.trim())) {
      break;
    }
    i -= 1;
  }

  const collected: string[] = [];
  while (i >= 0 && collected.length < DOC_MAX_LINES + 1) {
    const line = lines[i];
    if (line === undefined) {
      break;
    }
    const trimmed = line.trim();
    const prefix = prefixes.find((p) => trimmed.startsWith(p));
    // A blank line (or anything that is not a comment) breaks the association.
    if (!hasValue(prefix)) {
      break;
    }
    collected.unshift(trimmed.slice(prefix.length).trim());
    i -= 1;
  }
  return collected;
};

const scanJsDocComment = (lines: string[], defLineIdx: number): string[] => {
  const above = lines[defLineIdx - 1];
  if (above === undefined) {
    return [];
  }

  if (above.trim().endsWith("*/")) {
    const block: string[] = [];
    let j = defLineIdx - 1;
    while (j >= 0 && block.length <= DOC_MAX_LINES + 2) {
      const line = lines[j];
      if (line === undefined) {
        break;
      }
      block.unshift(line);
      if (line.trim().startsWith("/*")) {
        break;
      }
      j -= 1;
    }
    // Only a real doc block (`/** … */`) counts; a plain `/* … */` is as
    // likely to be commented-out code as documentation.
    if (j < 0 || block[0]?.trim().startsWith("/**") !== true) {
      return [];
    }
    return block.map((line) =>
      line
        .trim()
        .replace(/^\/\*\*+/u, "")
        .replace(/\*\/$/u, "")
        .replace(/^\*+/u, "")
        .trim()
    );
  }

  return scanLineCommentRun(lines, defLineIdx, ["//"], () => false);
};

const scanPythonDocstring = (lines: string[], defLineIdx: number): string[] => {
  const defLine = lines[defLineIdx] ?? "";
  if (/^\s*(?:async\s+)?(?:def|class)\b/u.test(defLine)) {
    let i = defLineIdx + 1;
    while (i < lines.length && lines[i]?.trim() === "") {
      i += 1;
    }
    const opening = lines[i]?.trim() ?? "";
    const quote = (() => {
      if (opening.startsWith('"""')) {
        return '"""';
      }
      if (opening.startsWith("'''")) {
        return "'''";
      }
      return null;
    })();
    if (quote) {
      const head = opening.slice(quote.length);
      if (head.endsWith(quote)) {
        return [head.slice(0, -quote.length)];
      }
      const collected = [head];
      for (
        let j = i + 1;
        j < lines.length && collected.length <= DOC_MAX_LINES;
        j += 1
      ) {
        const line = lines[j];
        if (line === undefined) {
          break;
        }
        const closeAt = line.indexOf(quote);
        if (closeAt !== -1) {
          collected.push(line.slice(0, closeAt));
          break;
        }
        collected.push(line);
      }
      return collected;
    }
  }
  // No docstring: fall back to a `#` run above, looking through decorators.
  return scanLineCommentRun(lines, defLineIdx, ["#"], (t) => t.startsWith("@"));
};

/**
 * Lines a linter, formatter or type checker addresses to a tool, never to a
 * reader. A comment run that opens with these is machine bookkeeping that
 * happens to sit above a definition, and rendering it as documentation is
 * exactly the "garbage over nothing" failure the scan exists to avoid.
 */
const TOOLING_DIRECTIVE_PREFIXES = [
  "eslint-disable",
  "@ts-expect-error",
  "@ts-ignore",
  "@ts-nocheck",
  "prettier-ignore",
  "biome-ignore",
  "istanbul ignore",
  "noqa",
  "type: ignore",
];

const isToolingDirective = (line: string): boolean => {
  if (TOOLING_DIRECTIVE_PREFIXES.some((p) => line.startsWith(p))) {
    return true;
  }
  // Triple-slash directives survive `//` stripping as `/ <reference … />`.
  return /^\/*\s*<reference\b/u.test(line);
};
const isDroppable = (line: string): boolean => {
  const trimmed = line.trim();
  return trimmed === "" || isToolingDirective(trimmed);
};

/**
 * Drop directives from BOTH ENDS of the run, never from the middle.
 *
 * Both ends, because the commonest real position for a directive is the line
 * immediately above the definition — which is the TRAILING end of the run as
 * collected — and a leading-only strip would leak it onto the end of the
 * paragraph. Never the middle, because a directive surrounded by prose sits
 * inside documentation whose shape we would have to interpret to cut safely.
 */
const stripEdgeDirectives = (lines: string[]): string[] => {
  let start = 0;
  while (start < lines.length) {
    const line = lines[start];
    if (line === undefined || !isDroppable(line)) {
      break;
    }
    start += 1;
  }

  let end = lines.length;
  while (end > start) {
    const line = lines[end - 1];
    if (line === undefined || !isDroppable(line)) {
      break;
    }
    end -= 1;
  }

  return lines.slice(start, end);
};

const finishDoc = (collectedLines: string[]): string | null => {
  const collected = stripEdgeDirectives(collectedLines);
  const kept = collected.map((l) => l.trim()).filter((l) => l.length > 0);
  if (kept.length === 0) {
    return null;
  }
  // Rule bars, boxes and other decoration carry no letters. Returning nothing
  // always beats returning garbage.
  if (!kept.some((l) => /[A-Za-z]/u.test(l))) {
    return null;
  }

  let truncated = kept.length > DOC_MAX_LINES;
  let text = kept.slice(0, DOC_MAX_LINES).join("\n");
  if (text.length > DOC_MAX_CHARS) {
    text = text.slice(0, DOC_MAX_CHARS).trimEnd();
    truncated = true;
  }
  return truncated ? `${text}…` : text;
};

/**
 * Heuristic doc-comment scan around a definition line. Per-language and
 * deliberately narrow: an unknown language returns null rather than guessing,
 * and so does anything that scans to decoration or to tooling directives.
 *
 * Only the five languages `DEFINITION_PATTERNS` covers are scanned at all.
 * That is accepted, not an oversight: a generic "comment characters above the
 * line" rule reads shell here-docs, SQL banners and C preprocessor lines as
 * prose, and a wrong doc paragraph on the card is worse than none. Widening
 * this set means adding a language's real comment rules, not loosening these.
 */
export const scanDocComment = (
  lines: string[],
  defLineIdx: number,
  language?: string
): string | null => {
  if (defLineIdx < 0 || defLineIdx >= lines.length) {
    return null;
  }

  if (language === "typescript" || language === "javascript") {
    return finishDoc(scanJsDocComment(lines, defLineIdx));
  } else if (language === "python") {
    return finishDoc(scanPythonDocstring(lines, defLineIdx));
  } else if (language === "go") {
    // godoc convention: the comment run directly above the declaration.
    return finishDoc(
      scanLineCommentRun(lines, defLineIdx, ["//"], () => false)
    );
  } else if (language === "rust") {
    return finishDoc(
      scanLineCommentRun(lines, defLineIdx, ["///", "//!"], (t) =>
        t.startsWith("#[")
      )
    );
  }

  return null;
};

/**
 * The hover answer: the search pipeline `/resolve` already runs, plus the
 * three cheap enrichments the card needs. Every enrichment degrades to null on
 * its own — a definition location with no readable file still makes a card.
 */
export const resolveCodeNavHover = async (
  runtime: CodeNavRuntime,
  request: CodeNavRequest,
  corpus: CodeNavCorpus,
  changedFiles: string[]
): Promise<CodeNavHoverResponse> => {
  const { response: resolved, linesAt } = await locate(
    runtime,
    request,
    corpus,
    changedFiles,
    HOVER_RG_TIMEOUT_MS
  );

  const base = {
    source: "search" as const,
    symbol: request.symbol,
    stats: { elapsedMs: resolved.stats.elapsedMs },
  };

  if (resolved.backend === "unavailable") {
    return {
      ...base,
      backend: "unavailable",
      definition: null,
      alternateDefinition: null,
      references: [],
      referenceCount: 0,
      capped: false,
    };
  }

  const references: CodeNavHoverReference[] = resolved.references
    .slice(0, HOVER_REFERENCE_LIMIT)
    .map(({ filePath, line, column, snippet }) => ({
      filePath,
      line,
      column,
      snippet,
    }));

  const [top, runnerUp] = resolved.definitions;
  let definition: CodeNavHoverDefinition | null = null;

  if (top) {
    const source = await linesAt(top);
    const signature = source
      ? buildSignature(source.lines, source.index)
      : null;

    definition = {
      filePath: top.filePath,
      line: top.line,
      column: top.column,
      confidence: top.confidence,
      symbolKind: classifyMatchDetailed(
        top.snippet,
        request.symbol,
        request.language
      ).symbolKind,
      signature: signature?.text ?? null,
      signatureApproximate: signature !== null,
      doc: source
        ? scanDocComment(source.lines, source.index, request.language)
        : null,
      // Declared for a later tier, populated when a consumer exists: the card
      // renders the signature, so shipping source lines nothing reads is cost.
      preview: null,
      otherCandidateCount: Math.max(0, resolved.definitions.length - 1),
    };
  }

  return {
    ...base,
    backend: "search",
    definition,
    // Exactly two candidates: name the runner-up. Three or more and the top
    // match is too weak to name a second, so the extras stay in the panel.
    alternateDefinition:
      resolved.definitions.length === 2 && runnerUp
        ? {
            filePath: runnerUp.filePath,
            line: runnerUp.line,
            column: runnerUp.column,
          }
        : null,
    references,
    referenceCount: resolved.references.length,
    capped: resolved.stats.capped,
  };
};

const isRgText = (v: unknown): v is RgText =>
  isRecord(v) && (typeof v.text === "string" || typeof v.bytes === "string");
const isMatchData = (v: unknown): v is RgMatchData =>
  isRecord(v) &&
  isRgText(v.path) &&
  isRgText(v.lines) &&
  typeof v.line_number === "number";
