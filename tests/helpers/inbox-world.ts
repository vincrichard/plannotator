/**
 * A temp world for proving an agent connection against a REAL Plannotator
 * Inbox: its own HOME and PLANNOTATOR_DATA_DIR, a project folder, and a
 * `plannotator` on PATH that runs the compiled binary when
 * PLANNOTATOR_INBOX_TEST_BINARY names one (the CI jobs build it with the
 * release flags) and the CLI from source otherwise. The person's Send goes
 * through the route the window posts to. Never touches the real ~/.plannotator:
 * importing this sandboxes the test process's own PLANNOTATOR_DATA_DIR when no
 * bunfig preload did (tests/setup/sandbox-data-dir.ts), every helper refuses
 * the real data directory, and an Inbox is only ever signalled once it is
 * proven to be the one the world started (tests/helpers/inbox-process.ts).
 */
import "../setup/sandbox-data-dir";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { stubHookDistHtml } from "./hook-dist-stub";
import { stepsWhile } from "./in-order";
import {
  inboxEntryOf,
  mustSignalInbox,
  stopProvenInboxes,
} from "./inbox-process";
import type { InboxEntry } from "./inbox-process";
import { assertSandboxedDataDir, refuseRealDataDir } from "./real-data-dir";
import {
  bodyAs,
  fetchAs,
  hasText,
  isListOf,
  isNullable,
  isNumber,
  isOptional,
  isShape,
  isText,
  isTruthy,
  readJsonFile,
  required,
} from "./values";

const { dirname, join, resolve } = nodePath;

export { removeStubbedHtml } from "./hook-dist-stub";

const repoRoot = resolve(import.meta.dir, "..", "..");
const cliEntry = join(repoRoot, "apps", "hook", "server", "index.ts");

export interface InboxWorld {
  root: string;
  home: string;
  dataDir: string;
  project: string;
  /** A folder holding only the `plannotator` wrapper. */
  bin: string;
  /** PATH with the wrapper first. */
  path: string;
  /** Where the transcript goes, when INBOX_PROOF_DIR is set. */
  proof: (line: string) => void;
  /** The Inbox serves phones (PLANNOTATOR_INBOX_PHONES=1); off otherwise, as released. */
  phones: boolean;
}

/** An environment variable's value; set but empty counts as unset. */
const setting = (name: string): string | undefined => {
  const value = process.env[name];
  return hasText(value) ? value : undefined;
};

export const inboxBinary = (): string | undefined =>
  setting("PLANNOTATOR_INBOX_TEST_BINARY");

/**
 * The CLI from source imports the built HTML; the Inbox never serves it.
 * Nothing to stub when the world runs the compiled binary. Returns what to
 * remove after, with `removeStubbedHtml`.
 */
export const stubBuiltHtml = (): string[] => {
  if (inboxBinary() !== undefined) {
    return [];
  }
  return stubHookDistHtml();
};

/** Every Inbox entry each world's registry has named, so a teardown can stop an earlier start too. */
const seen = new WeakMap<InboxWorld, Map<string, InboxEntry>>();

const remember = (w: InboxWorld): void => {
  const entry = inboxEntryOf(w.dataDir);
  if (!entry) {
    return;
  }
  if (!seen.has(w)) {
    seen.set(w, new Map());
  }
  required(seen.get(w)).set(
    `${entry.pid}:${entry.port}:${entry.serverSession}`,
    entry
  );
};

export const createInboxWorld = (
  prefix: string,
  name: string,
  proofSubdir: string,
  options: { phones?: boolean } = {}
): InboxWorld => {
  assertSandboxedDataDir("createInboxWorld");
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  const home = join(root, "home");
  const dataDir = join(home, ".plannotator");
  const project = join(root, "refund-service");
  const bin = join(root, "bin");
  mkdirSync(project, { recursive: true });
  mkdirSync(bin, { recursive: true });
  const binary = inboxBinary();
  const wrapper = join(bin, "plannotator");
  writeFileSync(
    wrapper,
    hasText(binary)
      ? `#!/bin/sh\nexec '${binary}' "$@"\n`
      : `#!/bin/sh\nexec '${process.execPath}' '${cliEntry}' "$@"\n`
  );
  chmodSync(wrapper, 0o755);
  const proofRoot = setting("INBOX_PROOF_DIR");
  const proofFile =
    proofRoot === undefined
      ? null
      : join(proofRoot, proofSubdir, `${name}.txt`);
  if (proofFile !== null) {
    mkdirSync(dirname(proofFile), { recursive: true });
    writeFileSync(
      proofFile,
      `# ${name}\n# Inbox: ${hasText(binary) ? `compiled binary ${binary}` : "CLI from source"}\n\n`
    );
  }
  return {
    root,
    home,
    dataDir,
    project,
    bin,
    path: `${bin}:${dirname(process.execPath)}:${process.env.PATH ?? "/usr/bin:/bin"}`,
    proof: (line) => {
      if (proofFile !== null) {
        appendFileSync(proofFile, `${line}\n`);
      }
    },
    phones: options.phones === true,
  };
};

/** The environment every process of the world runs with (never a browser tab). */
export const worldEnv = (w: InboxWorld): Record<string, string> => {
  refuseRealDataDir(w.dataDir, "worldEnv");
  return {
    HOME: w.home,
    PATH: w.path,
    PLANNOTATOR_DATA_DIR: w.dataDir,
    PLANNOTATOR_BROWSER: "none",
    PLANNOTATOR_BIN: "",
    // Never the hosted relay (tests/setup/feedback-archive-off.ts says why).
    PLANNOTATOR_RELAY_URL:
      setting("PLANNOTATOR_RELAY_URL") ?? "http://127.0.0.1:9",
    // Never GitHub: a release build's daily update check refuses at once.
    PLANNOTATOR_UPDATE_API_URL:
      setting("PLANNOTATOR_UPDATE_API_URL") ??
      "http://127.0.0.1:9/releases/latest",
    // Never the real install script: Update now in a world fails fast unless a test serves one.
    PLANNOTATOR_INSTALL_SCRIPT_URL:
      setting("PLANNOTATOR_INSTALL_SCRIPT_URL") ??
      "http://127.0.0.1:9/install.sh",
    // Phones are hidden until the iPhone app ships; only the phone proofs turn them on.
    PLANNOTATOR_INBOX_PHONES: w.phones ? "1" : "0",
    // Never run a real agent's CLI: a world's PATH holds the person's own (packages/server/inbox-agents.ts).
    PLANNOTATOR_INBOX_CONNECT: "0",
    TMPDIR: tmpdir(),
  };
};

export interface InboxRegistry {
  pid: number;
  port: number;
  url: string;
  token: string;
}

export const registry = (w: InboxWorld): InboxRegistry => {
  refuseRealDataDir(w.dataDir, "registry");
  const value = readJsonFile(
    isShape({ pid: isNumber, port: isNumber, url: isText, token: isText }),
    join(w.dataDir, "inbox", "inbox.json")
  );
  remember(w);
  return value;
};

/** The person runs the Inbox once: `plannotator inbox --background`. */
export const startInbox = (w: InboxWorld): InboxRegistry => {
  assertSandboxedDataDir("startInbox");
  const run = Bun.spawnSync(
    [join(w.bin, "plannotator"), "inbox", "--background"],
    { env: { ...process.env, ...worldEnv(w) }, cwd: w.root }
  );
  if (run.exitCode !== 0) {
    throw new Error(`inbox --background failed: ${run.stderr.toString()}`);
  }
  return registry(w);
};

/**
 * Stop every Inbox the world provably started (SIGKILL; see
 * tests/helpers/inbox-process.ts) and remove the world.
 */
export const destroyInboxWorld = async (w: InboxWorld): Promise<void> => {
  assertSandboxedDataDir("destroyInboxWorld");
  remember(w);
  const targets = [...(seen.get(w)?.values() ?? [])].map((entry) => ({
    entry,
    root: w.root,
  }));
  await stopProvenInboxes(targets, { signal: "SIGKILL" });
  rmSync(w.root, { recursive: true, force: true });
};

/**
 * Kill the world's Inbox (SIGKILL) once it is proven to be the one the world
 * started, and wait for it to exit. Nothing to do when none runs.
 */
export const stopInbox = async (w: InboxWorld): Promise<void> => {
  assertSandboxedDataDir("stopInbox");
  remember(w);
  const entry = inboxEntryOf(w.dataDir);
  if (entry) {
    await stopProvenInboxes([{ entry, root: w.root }], { signal: "SIGKILL" });
  }
};

/**
 * Send `signal` to the world's Inbox, only once it is proven to be the one the
 * world started; throws otherwise (a test that means to signal its own Inbox
 * must never signal anything else). Does not wait. Returns the pid signalled.
 */
export const signalInbox = async (
  w: InboxWorld,
  signal: NodeJS.Signals
): Promise<number> => {
  assertSandboxedDataDir("signalInbox");
  remember(w);
  const signalled = await mustSignalInbox(
    inboxEntryOf(w.dataDir),
    w.root,
    signal
  );
  return signalled.pid;
};

export interface ThreadMessage {
  id: string;
  body: string;
  author: {
    kind: string;
    session?: string | null | undefined;
    host?: string | null | undefined;
    name?: string | null | undefined;
  };
  delivery?:
    | {
        state: string;
        host: string;
        session: string;
        at: string;
      }
    | null
    | undefined;
}

const isThread = isShape({
  subject: isText,
  project: isShape({ root: isText }),
  messages: isListOf(
    isShape({
      id: isText,
      body: isText,
      author: isShape({
        kind: isText,
        session: isOptional(isNullable(isText)),
        host: isOptional(isNullable(isText)),
        name: isOptional(isNullable(isText)),
      }),
      delivery: isOptional(
        isNullable(
          isShape({ state: isText, host: isText, session: isText, at: isText })
        )
      ),
    })
  ),
});

export const thread = async (
  w: InboxWorld,
  threadId: string
): Promise<{
  subject: string;
  project: { root: string };
  messages: ThreadMessage[];
}> => {
  const response = await fetch(
    `http://127.0.0.1:${registry(w).port}/api/inbox/threads/${threadId}`
  );
  const body = await bodyAs(isShape({ thread: isThread }), response);
  return body.thread;
};

/** The threads the window lists, flattened. */
export const listedThreads = async (
  w: InboxWorld
): Promise<
  { thread_id: string; sent: { checked_at: string | null } | null }[]
> => {
  const list = await fetchAs(
    isShape({
      sections: isListOf(
        isShape({
          threads: isListOf(
            isShape({
              thread_id: isText,
              sent: isNullable(isShape({ checked_at: isNullable(isText) })),
            })
          ),
        })
      ),
    }),
    `http://127.0.0.1:${registry(w).port}/api/inbox/threads`
  );
  return list.sections.flatMap((section) => section.threads);
};

/** The person's Send, through the route the window posts to. Returns the reply id. */
export const personSends = async (
  w: InboxWorld,
  messageId: string,
  words: string
): Promise<string> => {
  const { port } = registry(w);
  const health = await fetchAs(
    isShape({ serverSession: isText }),
    `http://127.0.0.1:${port}/api/inbox/health`
  );
  const response = await fetch(
    `http://127.0.0.1:${port}/api/inbox/messages/${messageId}/reply`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({
        serverSession: health.serverSession,
        idempotency_key: `window-${messageId}-${words.length}`,
        words,
      }),
    }
  );
  if (response.status !== 200) {
    throw new Error(
      `Send answered ${response.status}: ${await response.text()}`
    );
  }
  const { reply } = await bodyAs(
    isShape({ reply: isShape({ id: isText, body: isText }) }),
    response
  );
  w.proof(
    `> the person presses Send in the Inbox window on ${messageId}\n${reply.body}\n`
  );
  return reply.id;
};

export const waitFor = async <T>(
  what: string,
  check: () =>
    | T
    | null
    | undefined
    | false
    | Promise<T | null | undefined | false>,
  timeoutMs = 20_000
): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  let expired = false;
  for await (const _step of stepsWhile(() => !expired)) {
    const value = await check();
    if (isTruthy(value)) {
      return value;
    }
    expired = Date.now() > deadline;
    if (!expired) {
      await Bun.sleep(100);
    }
  }
  throw new Error(`timed out waiting for ${what}`);
};

export const QUESTION = [
  "The refund webhook retries forever on a 409.",
  "",
  ":::question",
  "What should the worker do on a Stripe 409?",
  "",
  "- [ ] Retry with the same idempotency key",
  "- [ ] Fail the job and alert",
  ":::",
].join("\n");

export const SUBJECT = "What should the worker do on a Stripe 409?";

/** A promise and the function that settles it: a scripted model turn held open until the test releases it. */
export const gate = (): { promise: Promise<void>; release: () => void } => {
  const opened: PromiseWithResolvers<void> = Promise.withResolvers();
  return { promise: opened.promise, release: opened.resolve };
};
