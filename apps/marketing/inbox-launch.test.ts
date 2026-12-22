// The Plannotator Inbox page, post and images ship behind one switch,
// INBOX_LAUNCHED in src/lib/inbox-launch.ts, committed on since launch. This
// builds the real site as committed: the page, the post and the images are
// built, the Nav and the Footer link the page, the sitemap and the listings
// carry both, no comma in any h1, h2, h3 or button, and every image resolves.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import nodePath from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const marketingRoot = fileURLToPath(new URL(".", import.meta.url));
const switchFile = nodePath.join(marketingRoot, "src/lib/inbox-launch.ts");
const postPath = "blog/the-age-of-the-inbox/index.html";

let temporaryRoot = "";
const dist = { on: "" };

const build = async (name: "on"): Promise<string> => {
  const outDir = nodePath.join(temporaryRoot, name);
  const configPath = nodePath.join(temporaryRoot, `astro.${name}.config.mjs`);
  const configUrl = pathToFileURL(
    nodePath.join(marketingRoot, "astro.config.mjs")
  ).href;
  await writeFile(
    configPath,
    `import config from ${JSON.stringify(configUrl)};\n` +
      `export default { ...config, outDir: ${JSON.stringify(outDir)} };\n`
  );
  const proc = Bun.spawn(
    [
      process.execPath,
      nodePath.join(marketingRoot, "node_modules/astro/bin/astro.mjs"),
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
      },
      stdout: "pipe",
      stderr: "pipe",
    }
  );
  const [code, out, err] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  expect(code, out + err).toBe(0);
  return outDir;
};

const read = async (root: string, path: string) =>
  await readFile(nodePath.join(root, path), "utf-8");
const text = (html: string) =>
  html
    .replaceAll(/<[^>]*>/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim();
const inboxLinks = (html: string) =>
  html.match(/<a\b[^>]*href="\/inbox\/"[^>]*>[\s\S]*?<\/a>/gu) ?? [];
const files = (root: string) => [
  ...new Bun.Glob("**/*").scanSync({ cwd: root }),
];

beforeAll(async () => {
  temporaryRoot = await mkdtemp(
    nodePath.join(marketingRoot, ".astro-inbox-launch-")
  );
  dist.on = await build("on");
}, 120_000);

afterAll(async () => {
  if (temporaryRoot) {
    await rm(temporaryRoot, { force: true, recursive: true });
  }
});

describe("Plannotator Inbox launch switch", () => {
  test("the switch is committed on", async () => {
    expect(await readFile(switchFile, "utf-8")).toContain(
      "export const INBOX_LAUNCHED = true;"
    );
  });

  test("on: the page, the post and the images are built and linked", async () => {
    expect(files(nodePath.join(dist.on, "assets/inbox")).length).toBe(33);
    const home = inboxLinks(await read(dist.on, "index.html")).map(text);
    // Nav, the announcement bar (src/components/landing/announce-bar.astro), Footer.
    expect(home).toHaveLength(3);
    expect([home[0], home[2]]).toEqual(["Inbox", "Inbox"]);
    expect(home[1]).toContain("See the Inbox");
    const inbox = await read(dist.on, "inbox/index.html");
    expect(inboxLinks(inbox)[0]).toContain("text-foreground font-medium");
    expect(inbox).toContain("<title>Plannotator Inbox</title>");
    const og =
      '<meta property="og:image" content="https://plannotator.ai/assets/inbox/inbox-og.jpg">';
    expect(inbox).toContain(og);
    expect(await read(dist.on, postPath)).toContain(og);
    expect(await read(dist.on, "rss.xml")).toContain(
      "/blog/the-age-of-the-inbox/"
    );
    expect(await read(dist.on, "blog/index.html")).toContain(
      "/blog/the-age-of-the-inbox/"
    );
    const sitemap = await read(dist.on, "sitemap-0.xml");
    expect(sitemap).toContain("<loc>https://plannotator.ai/inbox/</loc>");
    expect(sitemap).toContain(
      "<loc>https://plannotator.ai/blog/the-age-of-the-inbox/</loc>"
    );
  });

  test("on: no comma in any h1 h2 h3 or button on the page and the post", async () => {
    const pages = ["inbox/index.html", postPath];
    const contents = await Promise.all(
      pages.map(async (path) => await read(dist.on, path))
    );
    for (const [index, html] of contents.entries()) {
      const path = pages[index];
      const elements =
        html.match(/<(?<tag>h1|h2|h3|button)\b[^>]*>[\s\S]*?<\/\1>/gu) ?? [];
      expect(elements.length).toBeGreaterThan(0);
      for (const element of elements) {
        const label =
          /^<[^>]*aria-label="(?<label>[^"]*)"/u.exec(element)?.[1] ?? "";
        expect(`${text(element)} ${label}`, path).not.toContain(",");
      }
    }
  });

  // "Copy install prompt" copies the text inlined in the page; /inbox/prompt.md
  // serves the file. Both come from src/lib/inbox-prompt.md and must not drift.
  // ASCII only because S3 serves .md as text/markdown without a charset.
  test("on: the install prompt is served and inlined from one source", async () => {
    const source = await readFile(
      nodePath.join(marketingRoot, "src/lib/inbox-prompt.md"),
      "utf-8"
    );
    expect(source).toMatch(/^[\t\n\u0020-\u007E]*$/u);
    expect(await read(dist.on, "inbox/prompt.md")).toBe(source);
    const inbox = await read(dist.on, "inbox/index.html");
    const inlined =
      /<script type="application\/json" id="ib-install-prompt">(?<prompt>[\s\S]*?)<\/script>/u.exec(
        inbox
      )?.[1];
    expect(
      typeof inlined === "string" && inlined.length > 0 && JSON.parse(inlined)
    ).toBe(source);
  });

  test("on: every image on the page and the post resolves", async () => {
    const pages = ["inbox/index.html", postPath];
    const contents = await Promise.all(
      pages.map(async (path) => await read(dist.on, path))
    );
    for (const [index, html] of contents.entries()) {
      const path = pages[index];
      const urls = new Set<string>();
      for (const [, attr, value] of html.matchAll(
        /\b(?<attribute>src|srcset|data-lightbox-dark|data-lightbox-light|content)="(?<value>[^"]*)"/gu
      )) {
        if (value === undefined) {
          continue;
        }
        if (attr === "content" && !value.includes("/assets/")) {
          continue;
        }
        for (const part of attr === "srcset" ? value.split(",") : [value]) {
          const [url] = part.trim().split(/\s+/u);
          if (
            typeof url === "string" &&
            url.length > 0 &&
            (url.startsWith("/") || url.startsWith("https://plannotator.ai/"))
          ) {
            urls.add(url.replace("https://plannotator.ai", ""));
          }
        }
      }
      expect(urls.size).toBeGreaterThan(path === postPath ? 3 : 30);
      for (const url of urls) {
        if (/\.(?<imageExtension>webp|png|jpe?g|svg)$/u.test(url)) {
          expect(
            existsSync(nodePath.join(dist.on, url)),
            `${path}: ${url}`
          ).toBe(true);
        }
      }
    }
  });
});
