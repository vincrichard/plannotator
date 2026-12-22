/**
 * `plannotator inbox --tailscale` and PLANNOTATOR_INBOX_TAILSCALE as
 * processes: the real CLI (the compiled binary when
 * PLANNOTATOR_INBOX_TEST_BINARY names one) in a temp world, with a fake
 * `tailscale` on PATH that keeps its serve config in a file and logs every
 * call, the way the phones gate and the review --tailscale tests fake it. A
 * request "through serve" goes to the loopback port the mapping points at,
 * with the Host and `Tailscale-User-Login` serve would send. The real
 * `tailscale` never runs and ~/.plannotator is never touched.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";

import { isPidAlive } from "@plannotator/shared/inbox/registry";

import {
  createInboxWorld,
  destroyInboxWorld,
  registry,
  removeStubbedHtml,
  signalInbox,
  stubBuiltHtml,
  waitFor,
  worldEnv,
} from "../../../tests/helpers/inbox-world";
import type { InboxWorld } from "../../../tests/helpers/inbox-world";
import { hasText, inOrder } from "../hooks/mod/values";
import { at, readRecord, recordFrom, textOf } from "../testing/helpers";

const MAGIC = "studio.tail0000.ts.net";
const OWNER = "owner@example.com";

const codeOf = async (response: Response): Promise<[number, unknown]> => {
  const { code } = await recordFrom(response);
  return [response.status, code];
};

const statusOf = async (answer: Promise<Response>): Promise<number> => {
  const { status } = await answer;
  return status;
};

/** A JSON object whose values are all strings. */
const textFields = (record: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(record).map(([key, value]) => [key, textOf(value)])
  );

/** The fake CLI: `status --json`, `serve status --json`, `serve --bg --https=P <target>`, `serve --https=P off`. */
const FAKE = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const [state, log] = process.argv.slice(2, 4);
const args = process.argv.slice(4);
appendFileSync(log, args.join(" ") + "\\n");
const serve = existsSync(state) ? JSON.parse(readFileSync(state, "utf8")) : {};
const out = (text) => { process.stdout.write(text); process.exit(0); };
if (args.includes("funnel")) { process.stderr.write("never funnel\\n"); process.exit(9); }
if (args[0] === "status") out(JSON.stringify({ Self: { DNSName: "${MAGIC}.", UserID: 1 }, User: { "1": { LoginName: "${OWNER}" } } }));
if (args[0] === "serve" && args[1] === "status") {
  const ports = Object.keys(serve);
  if (ports.length === 0) out("{}");
  out(JSON.stringify({
    TCP: Object.fromEntries(ports.map((p) => [p, { HTTPS: true }])),
    Web: Object.fromEntries(ports.map((p) => ["${MAGIC}:" + p, { Handlers: { "/": { Proxy: serve[p] } } }])),
  }));
}
const port = /--https=(\\d+)/.exec(args.join(" "))?.[1];
if (args[0] === "serve" && port && args.includes("off")) { delete serve[port]; writeFileSync(state, JSON.stringify(serve)); out(""); }
if (args[0] === "serve" && port && args.includes("--bg")) {
  serve[port] = args.at(-1);
  writeFileSync(state, JSON.stringify(serve));
  out("Available within your tailnet:\\n\\nhttps://${MAGIC}:" + port + "/\\n|-- proxy " + args.at(-1) + "\\n");
}
process.stderr.write("unexpected: " + args.join(" ") + "\\n");
process.exit(2);
`;

describe("plannotator inbox --tailscale (processes, a fake tailscale on PATH)", () => {
  let w: InboxWorld;
  /** Holds `w` once it is made, so a failed setup has nothing to destroy. */
  const worlds: InboxWorld[] = [];
  let stubs: string[] = [];
  let state = "";
  let log = "";

  const mappings = (): Record<string, string> =>
    existsSync(state) ? textFields(readRecord(state)) : {};
  const run = (args: string[], env: Record<string, string> = {}) => {
    const result = Bun.spawnSync(
      [nodePath.join(w.bin, "plannotator"), "inbox", ...args],
      { env: { ...process.env, ...worldEnv(w), ...env }, cwd: w.root }
    );
    return {
      code: result.exitCode,
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
    };
  };
  const throughServe = async (
    path: string,
    init: {
      method?: string;
      login?: string | null;
      headers?: Record<string, string>;
      body?: string;
    } = {}
  ) => {
    const { port } = registry(w);
    const target = mappings()[String(port)];
    if (!hasText(target)) {
      throw new Error("no mapping");
    }
    const headers: Record<string, string> = {
      Host: `${MAGIC}:${port}`,
      ...init.headers,
    };
    const login = init.login === undefined ? OWNER : init.login;
    if (login !== null) {
      headers["Tailscale-User-Login"] = login;
    }
    return await fetch(`${target}${path}`, {
      method: init.method ?? "GET",
      headers,
      ...(init.body === undefined ? {} : { body: init.body }),
    });
  };
  const stop = async (signal: "SIGTERM" | "route") => {
    const entry = registry(w);
    await (signal === "SIGTERM"
      ? signalInbox(w, "SIGTERM")
      : fetch(`http://127.0.0.1:${entry.port}/api/inbox/control/stop`, {
          method: "POST",
          headers: { Authorization: `Bearer ${entry.token}` },
        }));
    await waitFor("the Inbox to exit", () => !isPidAlive(entry.pid));
  };

  beforeAll(() => {
    stubs = stubBuiltHtml();
    w = createInboxWorld(
      "plannotator-inbox-tailscale-cli-",
      "tailscale-cli",
      "tailscale-cli"
    );
    worlds.push(w);
    state = nodePath.join(w.root, "serve.json");
    log = nodePath.join(w.root, "tailscale-calls.txt");
    writeFileSync(nodePath.join(w.root, "fake-tailscale.mjs"), FAKE);
    writeFileSync(
      nodePath.join(w.bin, "tailscale"),
      `#!/bin/sh\nexec '${process.execPath}' '${nodePath.join(w.root, "fake-tailscale.mjs")}' '${state}' '${log}' "$@"\n`
    );
    chmodSync(nodePath.join(w.bin, "tailscale"), 0o755);
  });

  afterAll(async () => {
    await Promise.all(worlds.map(destroyInboxWorld));
    removeStubbedHtml(stubs);
  });

  test("PLANNOTATOR_INBOX_TAILSCALE=1: an agent's --background start publishes; only the owner gets in; the connection surface stays local; SIGTERM takes the mapping down", async () => {
    const started = run(["--background"], { PLANNOTATOR_INBOX_TAILSCALE: "1" });
    expect(started.code).toBe(0);
    const entry = registry(w);
    // Stdout stays the local URL alone; the tailnet goes to stderr.
    expect(started.stdout).toBe(`${entry.url}\n`);
    expect(started.stderr).toContain(
      `Over your tailnet: https://${MAGIC}:${entry.port}/`
    );

    const target = mappings()[String(entry.port)];
    expect(target).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
    expect(target).not.toBe(`http://127.0.0.1:${entry.port}`);
    expect(readFileSync(log, "utf-8")).not.toContain("funnel");

    expect(await statusOf(throughServe("/api/inbox/threads"))).toBe(200);
    expect(
      await codeOf(
        await throughServe("/api/inbox/threads", { login: "guest@example.com" })
      )
    ).toEqual([403, "tailnet_identity_refused"]);
    expect(
      await codeOf(await throughServe("/api/inbox/threads", { login: null }))
    ).toEqual([403, "tailnet_identity_required"]);
    const bearer = {
      Authorization: `Bearer ${entry.token}`,
      "Content-Type": "application/json",
    };
    const localOnly = [
      "/mcp",
      "/api/inbox/bridge/poll",
      "/api/inbox/control/stop",
    ];
    await inOrder(localOnly, async (path) => {
      expect([
        path,
        ...(await codeOf(
          await throughServe(path, {
            method: "POST",
            headers: { ...bearer, Host: `127.0.0.1:${entry.port}` },
            body: "{}",
          })
        )),
      ]).toEqual([path, 403, "forbidden_host"]);
      expect([
        path,
        ...(await codeOf(
          await throughServe(path, {
            method: "POST",
            headers: bearer,
            body: "{}",
          })
        )),
      ]).toEqual([path, 403, "local_only"]);
    });
    // Loopback is unchanged.
    expect(
      await statusOf(fetch(`http://127.0.0.1:${entry.port}/api/inbox/threads`))
    ).toBe(200);

    await stop("SIGTERM");
    expect(mappings()).toEqual({});
  });

  test("--tailscale against a running Inbox asks it to publish for this run; the stop route (uninstall --purge) takes the mapping down", async () => {
    const started = run(["--background"]);
    expect(started.code).toBe(0);
    expect(mappings()).toEqual({});
    const before = registry(w);

    const asked = run(["--background", "--tailscale"]);
    expect(asked.code).toBe(0);
    expect(asked.stdout).toBe(`${before.url}\n`);
    expect(asked.stderr).toContain(
      `Over your tailnet: https://${MAGIC}:${before.port}/ (only ${OWNER})`
    );
    expect(asked.stderr).toContain("Published for this run");
    // The same Inbox, not a second one.
    expect(registry(w).pid).toBe(before.pid);
    expect(await statusOf(throughServe("/api/inbox/threads"))).toBe(200);
    // config.json was not changed by the flag.
    const config = nodePath.join(w.dataDir, "config.json");
    expect(
      existsSync(config) ? readRecord(config).inboxTailscale : undefined
    ).toBeUndefined();

    await stop("route");
    expect(mappings()).toEqual({});
  });

  test("Tailscale missing never stops the Inbox: it starts locally and says why", async () => {
    // A PATH of one folder holding only the world's wrapper and a link to bun:
    // no tailscale at all, even where bun and tailscale share a directory.
    const bare = nodePath.join(w.root, "no-tailscale");
    mkdirSync(bare, { recursive: true });
    writeFileSync(
      nodePath.join(bare, "plannotator"),
      readFileSync(nodePath.join(w.bin, "plannotator"))
    );
    chmodSync(nodePath.join(bare, "plannotator"), 0o755);
    symlinkSync(process.execPath, nodePath.join(bare, "bun"));
    const PATH = bare;
    expect(Bun.which("tailscale", { PATH })).toBeNull();
    const env = { ...worldEnv(w), PATH };
    const result = Bun.spawnSync(
      [
        nodePath.join(bare, "plannotator"),
        "inbox",
        "--background",
        "--tailscale",
      ],
      { env: { ...process.env, ...env }, cwd: w.root }
    );
    expect(result.exitCode).toBe(0);
    expect(result.stderr.toString()).toContain(
      "Not published over your tailnet"
    );
    expect(result.stderr.toString()).toContain(
      "`tailscale` CLI not found on PATH"
    );
    const entry = registry(w);
    expect(
      await statusOf(fetch(`http://127.0.0.1:${entry.port}/api/inbox/health`))
    ).toBe(200);
    expect(
      textOf(
        at(
          readRecord(nodePath.join(w.dataDir, "inbox", "inbox.json")),
          "tailscale",
          "error"
        )
      )
    ).toContain("not found on PATH");
    await stop("SIGTERM");
  });
});
