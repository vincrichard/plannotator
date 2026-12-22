/**
 * `plannotator inbox` as a process: an Inbox whose data folder is removed
 * (an e2e's temp dir, cleaned up while the Inbox it started still runs) exits
 * on its own instead of running on headless, with or without `--tailscale`
 * (a fake `tailscale` inside the world, removed with it), and never makes the
 * folder again. The CLI from source, or the compiled binary when
 * PLANNOTATOR_INBOX_TEST_BINARY names one. Temp worlds only; the real
 * `tailscale` never runs; only the pids these tests started are signalled.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs";
import nodePath from "node:path";

import { INBOX_DATA_CHECK_MS } from "@plannotator/server/inbox";
import { isPidAlive } from "@plannotator/shared/inbox/registry";

import {
  inboxEntryOf,
  stopProvenInboxes,
} from "../../../tests/helpers/inbox-process";
import type { InboxEntry } from "../../../tests/helpers/inbox-process";
import {
  createInboxWorld,
  registry,
  removeStubbedHtml,
  stubBuiltHtml,
  worldEnv,
} from "../../../tests/helpers/inbox-world";
import type { InboxWorld } from "../../../tests/helpers/inbox-world";
import { at, holdsWithin, textOf } from "../testing/helpers";

const worlds: InboxWorld[] = [];
/** Each Inbox started, with its world: killed after only when still provably that Inbox (its data folder may be gone). */
const started: { entry: InboxEntry; root: string }[] = [];
let stubs: string[] = [];

afterEach(async () => {
  await stopProvenInboxes(started.splice(0), { signal: "SIGKILL" });
  for (const w of worlds.splice(0)) {
    rmSync(w.root, { recursive: true, force: true });
  }
  removeStubbedHtml(stubs.splice(0));
});

/** `tailscale` as a script in the world: the owner, an empty serve config, serve on and off. Removed with the world. */
const fakeTailscale = (w: InboxWorld): void => {
  const script = [
    "#!/bin/sh",
    'case "$1 $2" in',
    `  "status --json") echo '{"Self":{"DNSName":"box.tail0000.ts.net.","UserID":1},"User":{"1":{"LoginName":"owner@example.com"}}}'; exit 0;;`,
    `  "serve status") echo '{}'; exit 0;;`,
    "esac",
    `for a in "$@"; do case "$a" in --https=*) P="\${a#--https=}";; esac; done`,
    'case "$*" in *--bg*) echo "https://box.tail0000.ts.net:$P/"; exit 0;; *off*) exit 0;; esac',
    "exit 2",
  ].join("\n");
  writeFileSync(nodePath.join(w.bin, "tailscale"), `${script}\n`);
  chmodSync(nodePath.join(w.bin, "tailscale"), 0o755);
};

const startBackground = (w: InboxWorld, args: string[]): number => {
  const run = Bun.spawnSync(
    [nodePath.join(w.bin, "plannotator"), "inbox", "--background", ...args],
    {
      env: { ...process.env, ...worldEnv(w), PLANNOTATOR_INBOX_TAILSCALE: "" },
      cwd: w.root,
    }
  );
  expect(run.exitCode, run.stderr.toString()).toBe(0);
  const { pid } = registry(w);
  const entry = inboxEntryOf(w.dataDir);
  if (entry) {
    started.push({ entry, root: w.root });
  }
  return pid;
};

const exitsWithin = async (pid: number, ms: number): Promise<boolean> =>
  await holdsWithin(() => !isPidAlive(pid), ms, 100);

const RUNS: { command: string; args: string[] }[] = [
  { command: "inbox --background", args: [] },
  { command: "inbox --background --tailscale", args: ["--tailscale"] },
];

describe("plannotator inbox: the data folder removed while it runs", () => {
  test.each(RUNS)(
    "$command: the Inbox exits within two checks and the folder stays removed",
    async ({ args }) => {
      stubs = stubBuiltHtml();
      const w = createInboxWorld(
        "plannotator-inbox-data-gone-",
        "data-gone",
        "data-gone"
      );
      worlds.push(w);
      if (args.includes("--tailscale")) {
        fakeTailscale(w);
      }
      const pid = startBackground(w, args);
      expect(isPidAlive(pid)).toBe(true);
      if (args.includes("--tailscale")) {
        expect(textOf(at(registry(w), "tailscale", "url"))).toContain(
          "box.tail0000.ts.net"
        );
      }

      rmSync(w.root, { recursive: true, force: true });
      // Two misses in a row, plus slack for a loaded machine.
      expect(await exitsWithin(pid, 3 * INBOX_DATA_CHECK_MS)).toBe(true);
      expect(existsSync(w.root)).toBe(false);
    },
    60_000
  );
});
