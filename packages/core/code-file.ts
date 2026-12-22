import { hasValue } from "./project.ts";

export const CODE_FILE_REGEX =
  /(?:\.(?<extension>[cm]?[jt]s|[jt]sx|py|rb|go|rs|java|c|cpp|h|hpp|cs|swift|kt|scala|sh|bash|zsh|sql|graphql|json|ya?ml|toml|ini|css|scss|less|xml|tf|lua|r|dart|ex|exs|vue|svelte|astro|zig|proto)|(?:^|\/)(?<filename>Dockerfile|Makefile|Rakefile|Gemfile|Procfile|Vagrantfile|Brewfile|Justfile))$/iu;

export const CODE_PATH_BARE_REGEX =
  /(?:\.{0,2}\/)?(?:[a-zA-Z0-9_@.\-[\]]+\/)+[a-zA-Z0-9_.\-[\]]+\.[a-zA-Z0-9]+(?::\d+(?:-\d+)?)?/gu;

const IMPLAUSIBLE_CHARS = /[{},*?\s]/u;

export const isPlausibleCodeFilePath = (input: string): boolean =>
  !IMPLAUSIBLE_CHARS.test(input);

export interface ParsedCodePath {
  filePath: string;
  line?: number;
  lineEnd?: number;
}

const LINE_SUFFIX_RE = /:(?<start>\d+)(?:-(?<end>\d+))?$/u;

export const parseCodePath = (input: string): ParsedCodePath => {
  const clean = input.replace(/#.*$/u, "");
  const m = LINE_SUFFIX_RE.exec(clean);
  if (!hasValue(m?.[1])) {
    return { filePath: clean };
  }
  let line = Number(m[1]);
  let lineEnd = hasValue(m[2]) ? Number(m[2]) : undefined;
  if (lineEnd !== null && lineEnd !== undefined && lineEnd < line) {
    const tmp = line;
    line = lineEnd;
    lineEnd = tmp;
  }
  return {
    filePath: clean.replace(LINE_SUFFIX_RE, ""),
    line,
    ...(lineEnd === undefined ? {} : { lineEnd }),
  };
};

export const stripLineRef = (input: string): string =>
  input.replace(/#.*$/u, "").replace(LINE_SUFFIX_RE, "");

export const isCodeFilePath = (input: string): boolean => {
  if (!isPlausibleCodeFilePath(input)) {
    return false;
  }
  return (
    CODE_FILE_REGEX.test(stripLineRef(input)) &&
    !input.startsWith("http://") &&
    !input.startsWith("https://")
  );
};

export const isCodeFilePathStrict = (input: string): boolean =>
  input.includes("/") && isCodeFilePath(input);
