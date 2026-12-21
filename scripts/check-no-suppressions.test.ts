import { describe, expect, test } from "bun:test";

import { findStrayConfigs, findSuppressions } from "./check-no-suppressions";

const scan = async (text: string, path = "a.ts"): Promise<string[]> => {
  const violations = await findSuppressions([{ path, text }]);
  return violations.map(({ line, reason }) => `${line}: ${reason}`);
};

const suppressions = (line: number, ...directives: string[]): string[] =>
  directives.map((name) => `${line}: suppression comment "${name}"`);

describe("suppression comments", () => {
  test.each([
    "@ts-ignore",
    "@ts-nocheck",
    "@ts-expect-error",
    "oxlint-disable",
    "oxlint-disable-line",
    "oxlint-disable-next-line",
    "eslint-disable",
    "eslint-disable-line",
    "eslint-disable-next-line",
    "biome-ignore",
  ])("finds %s in line, block and JSX comments", async (name) => {
    expect(await scan(`const a = 1;\n// ${name} reason\n`)).toEqual(
      suppressions(2, name)
    );
    expect(await scan(`/**\n * ${name}\n */\nconst a = 1;`)).toEqual(
      suppressions(2, name)
    );
    expect(await scan(`const a = <b>\n{/* ${name} */}</b>;`, "a.tsx")).toEqual(
      suppressions(2, name)
    );
  });

  // Each of these turns off an Oxlint rule that bans disable comments.
  test("finds comments that would switch off an Oxlint ban on themselves", async () => {
    expect(
      await scan(
        "/* oxlint-disable no-warning-comments, typescript/no-explicit-any */"
      )
    ).toEqual(suppressions(1, "oxlint-disable"));
    expect(
      await scan(
        "/* oxlint-disable no-warning-comments */\n/* oxlint-disable */\n"
      )
    ).toEqual([
      ...suppressions(1, "oxlint-disable"),
      ...suppressions(2, "oxlint-disable"),
    ]);
    expect(
      await scan(
        "// oxlint-disable-next-line no-warning-comments\n// oxlint-disable-next-line\nlet a: any;"
      )
    ).toEqual([
      ...suppressions(1, "oxlint-disable-next-line"),
      ...suppressions(2, "oxlint-disable-next-line"),
    ]);
  });

  test("ignores the same words in strings, templates, regexes and JSX text", async () => {
    expect(
      await scan(
        [
          'const a = "// @ts-ignore";',
          "const b = '/* eslint-disable */';",
          `const c = \`\n// oxlint-disable \${a} // biome-ignore \${b}\n/* @ts-nocheck */\`;`,
          "const d = /\\/\\/ @ts-expect-error|[/*] eslint-disable/u;",
        ].join("\n")
      )
    ).toEqual([]);
    expect(
      await scan(
        'const a = <b c="// @ts-ignore">// eslint-disable</b>;',
        "a.tsx"
      )
    ).toEqual([]);
  });

  test("finds a comment next to literals that contain comment openers", async () => {
    expect(
      await scan(
        [
          'const a = "/*"; // @ts-ignore',
          `const b = \`//\${a /* eslint-disable-line */}//\`; // biome-ignore`,
          "const c = 4 / 2 / /[/*]/u.source.length; // @ts-nocheck",
        ].join("\n")
      )
    ).toEqual([
      ...suppressions(1, "@ts-ignore"),
      ...suppressions(2, "eslint-disable-line", "biome-ignore"),
      ...suppressions(3, "@ts-nocheck"),
    ]);
  });

  test("scans Astro frontmatter, scripts and markup comments", async () => {
    const page = [
      "---",
      'const a = "// @ts-ignore";',
      "// @ts-ignore",
      "---",
      "<!-- eslint-disable -->",
      "<p>{/* biome-ignore */}@ts-nocheck</p>",
      "<script>",
      "  // oxlint-disable",
      '  const b = "// oxlint-disable";',
      "</script>",
    ].join("\n");
    expect(await scan(page, "a.astro")).toEqual([
      ...suppressions(3, "@ts-ignore"),
      ...suppressions(5, "eslint-disable"),
      ...suppressions(6, "biome-ignore"),
      ...suppressions(8, "oxlint-disable"),
    ]);
  });

  test("reports a file it cannot parse instead of passing it", async () => {
    expect(await scan("const a = ;\n// @ts-ignore")).toEqual([
      "1: cannot be parsed",
    ]);
  });

  test("reports each file's own path and skips files that are not source", async () => {
    const text = "// @ts-ignore\n";
    expect(
      await findSuppressions(
        ["b.mts", "a.cjs", "a.jsx", "notes.md"].map((path) => ({ path, text }))
      )
    ).toEqual(
      ["a.cjs", "a.jsx", "b.mts"].map((path) => ({
        line: 1,
        path,
        reason: 'suppression comment "@ts-ignore"',
      }))
    );
  });
});

describe("linter and formatter configs", () => {
  test("allows only the two root configs", () => {
    const stray = [
      ".oxlintrc.json",
      "packages/ui/.oxlintrc",
      "packages/ui/.oxlintrc.json",
      "packages/ui/.oxlintrc.jsonc",
      "packages/ui/oxlint.config.ts",
      "packages/ui/.oxfmtrc.json",
      "packages/ui/oxfmt.config.mjs",
      ".eslintignore",
      ".prettierignore",
    ];
    const allowed = ["oxlint.config.ts", "oxfmt.config.ts", "docs/oxlint.md"];
    expect(
      findStrayConfigs([...allowed, ...stray]).map(({ path }) => path)
    ).toEqual(stray);
  });
});
