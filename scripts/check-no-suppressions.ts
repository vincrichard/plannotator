import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import nodePath from "node:path";

import type { Node, SourceFile } from "typescript/unstable/ast";
import { SyntaxKind } from "typescript/unstable/ast";
import { API } from "typescript/unstable/async";
import { createVirtualFileSystem } from "typescript/unstable/fs";

/**
 * Fails when a tracked source file silences the linter or the type checker in a
 * comment, or when a second linter or formatter config could loosen the root
 * one. Oxlint cannot do this itself: a disable comment can disable the rule
 * that bans disable comments.
 *
 * Files are parsed by the pinned TypeScript, so the same words inside a string,
 * a template, a regular expression or JSX text are not reported.
 */

export interface SourceText {
  path: string;
  text: string;
}

export interface Violation {
  line: number;
  path: string;
  reason: string;
}

interface Span {
  end: number;
  start: number;
}

interface Region {
  extension: string;
  path: string;
  text: string;
}

const SOURCE_FILE = /\.(?:astro|[cm]?[jt]s|[jt]sx)$/u;
const DIRECTIVE =
  /@ts-(?:expect-error|ignore|nocheck)|(?:eslint|oxlint)-disable(?:-next-line|-line)?|biome-ignore(?:-all|-start|-end)?/gu;

const ROOT_CONFIGS = new Set(["oxfmt.config.ts", "oxlint.config.ts"]);
const TOOL_CONFIG =
  /^(?:\.ox(?:fmt|lint)rc(?:\.jsonc?)?|ox(?:fmt|lint)\.config\..+|\.(?:eslint|prettier)ignore)$/u;

const ASTRO_FRONTMATTER = /^\s*---\r?\n(?<code>[\s\S]*?)\r?\n---/u;
const ASTRO_SCRIPT = /<script\b[^>]*>(?<code>[\s\S]*?)<\/script>/giu;
const ASTRO_MARKUP_COMMENT =
  /<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|(?<!:)\/\/[^\n]*/gu;

/** Tokens whose text may look like a comment without being one. */
const LITERAL_KINDS = new Set<SyntaxKind>([
  SyntaxKind.JsxText,
  SyntaxKind.NoSubstitutionTemplateLiteral,
  SyntaxKind.RegularExpressionLiteral,
  SyntaxKind.StringLiteral,
  SyntaxKind.TemplateHead,
  SyntaxKind.TemplateMiddle,
  SyntaxKind.TemplateTail,
]);

const lineAt = (text: string, offset: number): number =>
  text.slice(0, offset).split("\n").length;

const directivesIn = (path: string, text: string, span: Span): Violation[] =>
  [...text.slice(span.start, span.end).matchAll(DIRECTIVE)].map((match) => ({
    line: lineAt(text, span.start + match.index),
    path,
    reason: `suppression comment "${match[0]}"`,
  }));

/** Blanks everything outside `span`, so offsets and line numbers still match. */
const isolate = (text: string, { end, start }: Span): string =>
  text.slice(0, start).replaceAll(/[^\r\n]/gu, " ") + text.slice(start, end);

const literalSpans = (sourceFile: SourceFile): Span[] => {
  const spans: Span[] = [];
  const visit = (node: Node): void => {
    if (LITERAL_KINDS.has(node.kind)) {
      spans.push({
        end: node.end,
        // JSX text owns its leading whitespace, and never has a comment there.
        start:
          node.kind === SyntaxKind.JsxText
            ? node.pos
            : node.getStart(sourceFile),
      });
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);
  return spans.toSorted((left, right) => left.start - right.start);
};

/** Outside a literal, `//` and `/*` can only open a comment. */
const commentSpans = (text: string, literals: Span[]): Span[] => {
  const comments: Span[] = [];
  const opener = /\/[/*]/gu;
  let next = 0;
  for (
    let match = opener.exec(text);
    match !== null;
    match = opener.exec(text)
  ) {
    const start = match.index;
    while ((literals[next]?.end ?? Infinity) <= start) {
      next += 1;
    }
    const literal = literals[next];
    if (literal !== undefined && literal.start <= start) {
      opener.lastIndex = literal.end;
      continue;
    }
    const closer = match[0] === "/*" ? "*/" : "\n";
    const close = text.indexOf(closer, start + 2);
    const end = close === -1 ? text.length : close + closer.length;
    comments.push({ end, start });
    opener.lastIndex = end;
  }
  return comments;
};

/** Splits an Astro file into its scripts and the comments of its markup. */
const readAstro = ({
  path,
  text,
}: SourceText): { regions: Region[]; violations: Violation[] } => {
  const matches = [
    ASTRO_FRONTMATTER.exec(text),
    ...text.matchAll(ASTRO_SCRIPT),
  ].filter((match) => match !== null);
  const scripts = matches.map((match): Span => {
    const code = match.groups?.code ?? "";
    const start = match.index + match[0].indexOf(code);
    return { end: start + code.length, start };
  });
  let markup = text;
  for (const { end, start } of scripts) {
    const blank = markup.slice(start, end).replaceAll(/[^\r\n]/gu, " ");
    markup = markup.slice(0, start) + blank + markup.slice(end);
  }
  return {
    regions: scripts.map((span) => ({
      extension: ".ts",
      path,
      text: isolate(text, span),
    })),
    violations: [...markup.matchAll(ASTRO_MARKUP_COMMENT)].flatMap((match) =>
      directivesIn(path, markup, {
        end: match.index + match[0].length,
        start: match.index,
      })
    ),
  };
};

const scanRegions = async (regions: Region[]): Promise<Violation[]> => {
  if (regions.length === 0) {
    return [];
  }
  const names = regions.map(({ extension }, index) => `${index}${extension}`);
  const project = "/suppressions/tsconfig.json";
  const files = Object.fromEntries(
    regions.map(({ text }, index) => [`/suppressions/${names[index]}`, text])
  );
  const config = {
    compilerOptions: {
      allowJs: true,
      jsx: "preserve",
      module: "esnext",
      moduleDetection: "force",
      noLib: true,
      noResolve: true,
      target: "esnext",
      types: [],
    },
    files: names,
  };
  const api = new API({
    cwd: "/suppressions",
    fs: createVirtualFileSystem({
      ...files,
      [project]: JSON.stringify(config),
    }),
  });
  try {
    const snapshot = await api.updateSnapshot({ openProjects: [project] });
    const program = snapshot.getProject(project)?.program;
    const results = await Promise.all(
      regions.map(async ({ path, text }, index) => {
        const name = `/suppressions/${names[index]}`;
        const sourceFile = await program?.getSourceFile(name);
        const errors = await program?.getSyntacticDiagnostics(name);
        if (sourceFile === undefined || errors?.length !== 0) {
          // An unparsed file could hide a comment, so it never passes.
          const line = lineAt(text, errors?.[0]?.pos ?? 0);
          return [{ line, path, reason: "cannot be parsed" }];
        }
        return commentSpans(text, literalSpans(sourceFile)).flatMap((span) =>
          directivesIn(path, text, span)
        );
      })
    );
    return results.flat();
  } finally {
    await api.close();
  }
};

const byLocation = (left: Violation, right: Violation): number =>
  left.path.localeCompare(right.path) || left.line - right.line;

export const findSuppressions = async (
  files: SourceText[]
): Promise<Violation[]> => {
  // A comment is part of the raw text, so files without a match need no parse.
  const candidates = files.filter(
    ({ path, text }) => SOURCE_FILE.test(path) && text.search(DIRECTIVE) !== -1
  );
  const astro = candidates
    .filter(({ path }) => nodePath.extname(path) === ".astro")
    .map(readAstro);
  const scripts = candidates
    .filter(({ path }) => nodePath.extname(path) !== ".astro")
    .map(({ path, text }) => ({
      extension: nodePath.extname(path),
      path,
      text,
    }));
  const scanned = await scanRegions([
    ...scripts,
    ...astro.flatMap(({ regions }) => regions),
  ]);
  return [
    ...scanned,
    ...astro.flatMap(({ violations }) => violations),
  ].toSorted(byLocation);
};

export const findStrayConfigs = (paths: string[]): Violation[] =>
  paths
    .filter((path) => !ROOT_CONFIGS.has(path))
    .filter((path) => TOOL_CONFIG.test(nodePath.basename(path)))
    .map((path) => ({
      line: 1,
      path,
      reason: `only the root ${[...ROOT_CONFIGS].join(" and ")} may configure linting and formatting`,
    }));

const trackedFiles = (root: string): string[] => {
  const git = spawnSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (git.status !== 0) {
    throw new Error(`git ls-files failed: ${git.stderr}`);
  }
  // A tracked file deleted from the working tree has nothing to read.
  return git.stdout
    .split("\0")
    .filter((path) => path !== "" && existsSync(nodePath.resolve(root, path)));
};

if (import.meta.main) {
  const root = nodePath.resolve(import.meta.dirname, "..");
  const paths = trackedFiles(root);
  const sources = paths
    .filter((path) => SOURCE_FILE.test(path))
    .map((path) => ({
      path,
      text: readFileSync(nodePath.resolve(root, path), "utf-8"),
    }));
  const violations = [
    ...findStrayConfigs(paths),
    ...(await findSuppressions(sources)),
  ];
  for (const { line, path, reason } of violations) {
    console.error(`${path}:${line}: ${reason}`);
  }
  if (violations.length > 0) {
    console.error(`\n${violations.length} violations. Fix the cause instead.`);
    process.exitCode = 1;
  } else {
    console.log(`No suppressions in ${sources.length} source files.`);
  }
}
