/**
 * The localhost-proxy launcher (plannotator/mobile.py) refuses to start against
 * any Plannotator version but the one it pins, and the proxy caches only UI
 * bundles whose hash is in plannotator/server/bundles.json. Catches a build
 * installed without updating those pins.
 *
 * The version comes from the installed binary: `-references.NN` exists only in
 * the `--define __CLI_VERSION__` of its compile command, never in this repo, and
 * `plannotator --version` is what mobile.py itself compares.
 *
 * Skipped where there is no proxy checkout (CI). PLANNOTATOR_PROXY_DIR names one
 * explicitly, and then a missing checkout fails.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dir, "..");
const envProxyDir = process.env.PLANNOTATOR_PROXY_DIR;
const proxyDir =
  envProxyDir !== undefined && envProxyDir.length > 0
    ? envProxyDir
    : [
        path.resolve(root, "../../localhost-proxy"),
        path.join(homedir(), "dev/localhost-proxy"),
      ].find((dir) => existsSync(dir));
/** The page compiled into the binary, so the one the proxy receives. */
const reviewHtml = path.join(root, "apps/hook/dist/review.html");

type Bundles = Record<"versions" | "script" | "style", string[]>;
type AssetTag = "script" | "style";

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const parseBundles = (raw: string): Bundles => {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null) {
    throw new TypeError("Expected bundles.json to be a JSON object");
  }
  const entries = new Map<string, unknown>(Object.entries(parsed));
  const versions = entries.get("versions");
  const script = entries.get("script");
  const style = entries.get("style");
  if (
    !isStringArray(versions) ||
    !isStringArray(script) ||
    !isStringArray(style)
  ) {
    throw new TypeError(
      "Expected bundles.json to contain string[] fields: versions, script, style"
    );
  }
  return { script, style, versions };
};

const sha = (body: string): string =>
  createHash("sha256").update(body).digest("hex");

const mobilePyFixture = (version: string): string =>
  `if version != 'plannotator ${version}':\n    raise RuntimeError('Verified for Plannotator ${version}. Re-test before using a different version.')`;

const versionDrift = (
  version: string,
  mobilePy: string,
  bundles: Bundles
): string[] => {
  const pins = [
    ...new Set(
      Array.from(
        mobilePy.matchAll(
          /\bplannotator (?<version>\d+\.\d+\.\d+(?:-\w+(?:\.\w+)*)?)/giu
        ),
        (match) => match.groups?.version
      ).filter((pin): pin is string => pin !== undefined)
    ),
  ];
  const drift: string[] = [];
  if (pins.length !== 1 || pins[0] !== version) {
    const pinnedText = pins.length > 0 ? pins.join(", ") : "no version";
    drift.push(
      `plannotator/mobile.py: expected ${version}, pins ${pinnedText}`
    );
  }
  if (!bundles.versions.includes(version)) {
    drift.push(
      `plannotator/server/bundles.json "versions": expected ${version}, latest is ${bundles.versions.at(-1)}`
    );
  }
  return drift;
};

/** Same tag pattern and hash as extractBundles in the proxy's plannotator/server/assets.mjs. */
const bundleDrift = (html: string, bundles: Bundles): string[] => {
  const assets: { tag: AssetTag; hash: string }[] = [];
  for (const match of html.matchAll(
    /<(?<tag>script|style)\b(?<attrs>[^>]*)>(?<body>[\s\S]*?)<\/\k<tag>\s*>/giu
  )) {
    const rawTag = match.groups?.tag?.toLowerCase();
    const body = match.groups?.body;
    if ((rawTag === "script" || rawTag === "style") && body !== undefined) {
      assets.push({ hash: sha(body), tag: rawTag });
    }
  }
  const drift: string[] = [];
  for (const tag of ["script", "style"] as const) {
    const built = assets.filter((asset) => asset.tag === tag);
    if (built.length === 0) {
      drift.push(`review.html has no inline <${tag}>; rebuild it`);
    }
    for (const { hash } of built) {
      if (!bundles[tag].includes(hash)) {
        drift.push(
          `plannotator/server/bundles.json "${tag}": expected ${hash}, latest is ${bundles[tag].at(-1)}`
        );
      }
    }
  }
  return drift;
};

const assertCurrent = (drift: string[]): void => {
  if (drift.length > 0) {
    throw new Error(
      `localhost-proxy does not match this Plannotator build. Update it in ${proxyDir}:\n- ${drift.join("\n- ")}`
    );
  }
};

const readProxy = (dir: string, file: string): string =>
  readFileSync(path.join(dir, "plannotator", file), "utf-8");

const readBundles = (dir: string): Bundles =>
  parseBundles(readProxy(dir, "server/bundles.json"));

describe("localhost-proxy checkout", () => {
  test.skipIf(proxyDir === undefined)(
    "pins the installed Plannotator version",
    () => {
      if (proxyDir === undefined) {
        return;
      }
      const output = Bun.spawnSync(["plannotator", "--version"])
        .stdout.toString()
        .trim();
      assertCurrent(
        versionDrift(
          output.replace(/^plannotator /u, ""),
          readProxy(proxyDir, "mobile.py"),
          readBundles(proxyDir)
        )
      );
    }
  );

  test.skipIf(proxyDir === undefined || !existsSync(reviewHtml))(
    "pins the built review UI bundles",
    () => {
      if (proxyDir === undefined) {
        return;
      }
      assertCurrent(
        bundleDrift(readFileSync(reviewHtml, "utf-8"), readBundles(proxyDir))
      );
    }
  );
});

describe("drift detection", () => {
  const html =
    '<script type="module" crossorigin>app()</script><style rel="stylesheet">a{}</style>';
  const current: Bundles = {
    script: [sha("app()")],
    style: [sha("a{}")],
    versions: ["1.0.0-references.53", "1.0.0-references.54"],
  };

  test("accepts matching pins", () => {
    expect(
      versionDrift(
        "1.0.0-references.54",
        mobilePyFixture("1.0.0-references.54"),
        current
      )
    ).toEqual([]);
    expect(bundleDrift(html, current)).toEqual([]);
  });

  test("reports a proxy left on the previous version", () => {
    const stale = { ...current, versions: ["1.0.0-references.53"] };
    expect(
      versionDrift(
        "1.0.0-references.54",
        mobilePyFixture("1.0.0-references.53"),
        stale
      )
    ).toEqual([
      "plannotator/mobile.py: expected 1.0.0-references.54, pins 1.0.0-references.53",
      'plannotator/server/bundles.json "versions": expected 1.0.0-references.54, latest is 1.0.0-references.53',
    ]);
  });

  test("reports a half-updated mobile.py", () => {
    const mixed =
      mobilePyFixture("1.0.0-references.54") +
      mobilePyFixture("1.0.0-references.53");
    expect(versionDrift("1.0.0-references.54", mixed, current)).toHaveLength(1);
  });

  test("reports a rebuilt bundle even when the version did not change", () => {
    expect(bundleDrift(html.replace("app()", "app(2)"), current)).toEqual([
      `plannotator/server/bundles.json "script": expected ${sha("app(2)")}, latest is ${sha("app()")}`,
    ]);
  });

  test("reports a page with no bundles instead of passing it", () => {
    expect(bundleDrift("<!doctype html>", current)).toHaveLength(2);
  });
});
