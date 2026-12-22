#!/usr/bin/env node

import { readFileSync } from "node:fs";
import nodePath from "node:path";

const { resolve } = nodePath;

const JSON_VERSION_PATHS = [
  "package.json",
  "apps/opencode-plugin/package.json",
  "apps/pi-extension/package.json",
  "apps/hook/.claude-plugin/plugin.json",
  "apps/copilot/plugin.json",
  "packages/server/package.json",
];
const OPENPACKAGE_PATH = "openpackage.yml";
const VERSION_PATTERN =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/u;

/** @param {string[]} argv - Command line arguments. */
const parseArguments = (argv) => {
  let root = process.cwd();
  let tag;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const value = argv[index + 1];

    if (argument === "--root" && value !== undefined && value !== "") {
      root = resolve(value);
      index += 1;
      continue;
    }
    if (argument === "--tag" && value !== undefined && value !== "") {
      tag = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown or incomplete argument: ${argument}`);
  }

  return { root, tag };
};

/** @param {string} root - Repository root.
 * @param {string} relativePath - Path relative to the root. */
const readJsonVersion = (root, relativePath) => {
  /** @type {unknown} */
  const parsed = JSON.parse(readFileSync(resolve(root, relativePath), "utf-8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${relativePath} must contain a JSON object`);
  }

  /** @type {unknown} */
  const version = Object.getOwnPropertyDescriptor(parsed, "version")?.value;
  if (typeof version !== "string") {
    throw new TypeError(`${relativePath} must contain a string version field`);
  }
  return version;
};

/** @param {string} root - Repository root. */
const readOpenpackageVersion = (root) => {
  const contents = readFileSync(resolve(root, OPENPACKAGE_PATH), "utf-8");
  const matches = [
    ...contents.matchAll(/^version:\s*(?<version>[^\s#]+)\s*(?:#.*)?$/gmu),
  ];
  const version = matches[0]?.[1];
  if (matches.length !== 1 || version === undefined || version === "") {
    throw new Error(
      `${OPENPACKAGE_PATH} must contain exactly one top-level version field`
    );
  }
  return version;
};

/** @param {{root:string,tag:string|undefined}} options - Inputs for this operation. */
const checkReleaseVersion = ({ root, tag }) => {
  const versions = [
    ...JSON_VERSION_PATHS.map((relativePath) => ({
      relativePath,
      version: readJsonVersion(root, relativePath),
    })),
    {
      relativePath: OPENPACKAGE_PATH,
      version: readOpenpackageVersion(root),
    },
  ];
  const expectedVersion = versions[0]?.version ?? "";

  if (!VERSION_PATTERN.test(expectedVersion)) {
    throw new Error(
      `Invalid release version in package.json: ${expectedVersion}`
    );
  }

  const mismatches = versions.filter(
    ({ version }) => version !== expectedVersion
  );
  if (mismatches.length > 0) {
    const details = versions
      .map(({ relativePath, version }) => `  ${relativePath}: ${version}`)
      .join("\n");
    throw new Error(`Release-coupled versions do not match:\n${details}`);
  }

  if (tag !== undefined && tag !== `v${expectedVersion}`) {
    throw new Error(
      `Release tag ${tag} does not match manifest version v${expectedVersion}`
    );
  }

  return expectedVersion;
};

try {
  const version = checkReleaseVersion(parseArguments(process.argv.slice(2)));
  console.log(`Release version is consistent: v${version}`);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exitCode = 1;
}
