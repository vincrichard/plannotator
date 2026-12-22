export const CODE_FILE_REGEX =
  /(?:\.([cm]?[jt]s|[jt]sx|py|rb|go|rs|java|c|cpp|h|hpp|cs|swift|kt|scala|sh|bash|zsh|sql|graphql|json|ya?ml|toml|ini|css|scss|less|xml|tf|lua|r|dart|ex|exs|vue|svelte|astro|zig|proto)|(?:^|\/)(Dockerfile|Makefile|Rakefile|Gemfile|Procfile|Vagrantfile|Brewfile|Justfile))$/iu;

export const CODE_PATH_BARE_REGEX =
  /(?:\.{0,2}\/)?(?:[a-zA-Z0-9_@.\-\[\]]+\/)+[a-zA-Z0-9_.\-\[\]]+\.[a-zA-Z0-9]+(?::\d+(?:-\d+)?)?/gu;

const IMPLAUSIBLE_CHARS = /[{},*?\s]/u;

export const isPlausibleCodeFilePath = (input: string): boolean =>
  !IMPLAUSIBLE_CHARS.test(input);

export interface ParsedCodePath {
  filePath: string;
  line?: number;
  lineEnd?: number;
}

const LINE_SUFFIX_RE = /:(\d+)(?:-(\d+))?$/u;

export const parseCodePath = (input: string): ParsedCodePath => {
  const clean = input.replace(/#.*$/u, "");
  const m = LINE_SUFFIX_RE.exec(clean);
  if (!m?.[1]) {
    return { filePath: clean };
  }
  let line = Number.parseInt(m[1], 10);
  let lineEnd = m[2] ? Number.parseInt(m[2], 10) : undefined;
  if (lineEnd != null && lineEnd < line) {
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
