import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import nodePath from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";

const marketingRoot = fileURLToPath(new URL(".", import.meta.url));
const hostileWaitlistUrl =
  'https://example.invalid/%3C%2Fscript%3E</ScRiPt ><img id="astro-define-vars-probe" src=x onerror=alert(1)>';

let temporaryRoot = "";
let outputRoot = "";
let buildOutput = "";

const listFiles = async (
  directory: string,
  relative = ""
): Promise<string[]> => {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) => {
      const entryRelative = nodePath.join(relative, entry.name);
      return entry.isDirectory()
        ? await listFiles(nodePath.join(directory, entry.name), entryRelative)
        : [entryRelative];
    })
  );
  return files.flat();
};

const stripAnsi = (value: string): string => stripVTControlCharacters(value);

beforeAll(async () => {
  temporaryRoot = await mkdtemp(
    nodePath.join(marketingRoot, ".astro-security-")
  );
  outputRoot = nodePath.join(temporaryRoot, "dist");

  const configPath = nodePath.join(temporaryRoot, "astro.config.mjs");
  const configUrl = pathToFileURL(
    nodePath.join(marketingRoot, "astro.config.mjs")
  ).href;
  const astroCli = nodePath.join(
    marketingRoot,
    "node_modules/astro/bin/astro.mjs"
  );

  await writeFile(
    configPath,
    `import config from ${JSON.stringify(configUrl)};\n` +
      `export default { ...config, outDir: ${JSON.stringify(outputRoot)} };\n`
  );

  const build = Bun.spawn(
    [
      process.execPath,
      astroCli,
      "build",
      "--config",
      nodePath.relative(marketingRoot, configPath),
    ],
    {
      cwd: marketingRoot,
      env: {
        ...process.env,
        ASTRO_TELEMETRY_DISABLED: "1",
        GITHUB_TOKEN: "",
        GH_TOKEN: "",
        PUBLIC_TURNSTILE_SITEKEY: "",
        PUBLIC_WAITLIST_URL: hostileWaitlistUrl,
      },
      stdout: "pipe",
      stderr: "pipe",
    }
  );

  const [exitCode, stdout, stderr] = await Promise.all([
    build.exited,
    new Response(build.stdout).text(),
    new Response(build.stderr).text(),
  ]);
  buildOutput = stdout + stderr;

  expect(exitCode, buildOutput).toBe(0);
}, 30_000);

afterAll(async () => {
  if (temporaryRoot) {
    await rm(temporaryRoot, { force: true, recursive: true });
  }
});

describe("marketing security build", () => {
  test("escapes define:vars values that contain HTML script terminators", async () => {
    const html = await readFile(
      nodePath.join(outputRoot, "workspaces/index.html"),
      "utf-8"
    );

    expect(html).toContain("astro-define-vars-probe");
    expect(html).toContain("\\u003c/ScRiPt >\\u003cimg");
    expect(html).not.toContain("</ScRiPt >");
    expect(html).not.toContain('<img id="astro-define-vars-probe"');
  });

  test("emits only the expected static-site artifact shape", async () => {
    const files = await listFiles(outputRoot);
    const plainBuildOutput = stripAnsi(buildOutput);

    expect(plainBuildOutput).toContain('output: "static"');
    expect(plainBuildOutput).toContain('mode: "static"');
    expect(files, buildOutput).toContain("index.html");
    expect(files).toContain("code-review/index.html");
    expect(files).toContain("workspaces/index.html");
    expect(files).toContain("rss.xml");
    expect(files).toContain("sitemap-index.xml");
    expect(files.some((file) => file.startsWith("server/"))).toBe(false);
    expect(files.some((file) => file.startsWith("_server-islands/"))).toBe(
      false
    );
    expect(
      files.some((file) => /(?<boundary>^|\/)manifest(?:\.|$)/u.test(file))
    ).toBe(false);
    expect(files.some((file) => /\.(?:cjs|mjs)$/u.test(file))).toBe(false);
  });

  test("indexes live root blog pages without indexing migrated redirects", async () => {
    const sitemap = await readFile(
      nodePath.join(outputRoot, "sitemap-0.xml"),
      "utf-8"
    );

    expect(sitemap).toContain("<loc>https://plannotator.ai/blog/</loc>");
    expect(sitemap).toContain(
      "<loc>https://plannotator.ai/blog/an-interactive-ui-for-the-grill-me-skill/</loc>"
    );
    expect(sitemap).not.toContain(
      "<loc>https://plannotator.ai/blog/annotate-any-web-page-or-html-file/</loc>"
    );
    expect(sitemap).not.toContain(
      "<loc>https://plannotator.ai/blog/sharing-plans-with-your-team/</loc>"
    );
  });
});
