#!/usr/bin/env node
import childProcess from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const sourceEntry = fileURLToPath(
  new URL("../apps/hook/server/index.ts", import.meta.url)
);

if (!fs.existsSync(sourceEntry)) {
  console.error(`Could not find Plannotator source entry at ${sourceEntry}`);
  process.exit(1);
}

const result = childProcess.spawnSync(
  "bun",
  [sourceEntry, ...process.argv.slice(2)],
  {
    cwd: process.cwd(),
    stdio: "inherit",
  }
);

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}

process.exit(typeof result.status === "number" ? result.status : 0);
