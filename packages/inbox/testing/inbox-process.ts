/**
 * A real Inbox for the window's DOM tests, in its own process
 * (tests/helpers/inbox-dom-server.ts): happy-dom's Response cannot be served
 * from the test's. Its data dir is a scratch folder, never the person's.
 */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  bodyText,
  isNumber,
  parseJson,
  shapeOf,
  stubFetch,
  urlOf,
} from "./helpers";
import type { Guard } from "./helpers";

const SERVER_SCRIPT = path.resolve(
  import.meta.dir,
  "../../../tests/helpers/inbox-dom-server.ts"
);

export interface Answer {
  status: number;
  text: string;
}

/** One request to a real Inbox over askInbox (happy-dom's own fetch would resolve against its page). */
export const askInbox = async (
  port: number,
  target: string,
  method = "GET",
  body?: string,
  headers: Record<string, string> = {}
): Promise<Answer> => {
  const { promise, resolve, reject } = Promise.withResolvers<Answer>();
  const req = request(
    {
      host: "127.0.0.1",
      port,
      path: target,
      method,
      headers: {
        "Content-Type": "application/json",
        Host: `127.0.0.1:${port}`,
        ...headers,
      },
    },
    (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      res.on("end", () => {
        resolve({
          status: res.statusCode ?? 0,
          text: Buffer.concat(chunks).toString("utf-8"),
        });
      });
    }
  );
  req.on("error", reject);
  if (body !== undefined && body !== "") {
    req.write(body);
  }
  req.end();
  return await promise;
};

/** What the Inbox at `port` answers a GET with, read as the test expects it. */
export const askJson = async <T>(
  port: number,
  target: string,
  guard: Guard<T>
): Promise<T> => {
  const { text } = await askInbox(port, target);
  return parseJson(text, guard);
};

/** What the page's fetch hands the window: the real Inbox's answer. */
export const passThrough = async (
  port: number,
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> => {
  const answer = await askInbox(
    port,
    urlOf(input),
    init?.method ?? "GET",
    bodyText(init)
  );
  return new Response(answer.text, {
    status: answer.status,
    headers: { "Content-Type": "application/json" },
  });
};

export const fetchFrom = (port: () => number): typeof fetch =>
  stubFetch(async (input, init) => await passThrough(port(), input, init));

interface InboxProcessOptions<W> {
  /** Names the scratch folder. */
  name: string;
  /** How many projects to seed (one per test). */
  tests?: number;
  /** The server script's fourth argument, the extra seed. */
  seed?: string;
  world: Guard<W>;
  env?: Record<string, string>;
  /** Put a `tailscale` that always fails first on PATH, so the real one is never run. */
  fakeTailscale?: boolean;
  stderr?: "inherit" | "ignore";
}

export interface InboxProcess<W> {
  port: number;
  dataDir: string;
  projectsDir: string;
  worlds: W[];
  /** One line to the server, and the line it answers. */
  ask: (line: string) => Promise<string>;
  /** End the server and remove its folder. */
  stop: () => Promise<void>;
}

export const bootInbox = async <W>({
  name,
  tests = 1,
  seed,
  world,
  env = {},
  fakeTailscale = true,
  stderr = "inherit",
}: InboxProcessOptions<W>): Promise<InboxProcess<W>> => {
  const dir = realpathSync(
    mkdtempSync(path.join(tmpdir(), `plannotator-inbox-${name}-dom-`))
  );
  const dataDir = path.join(dir, "data");
  const projectsDir = path.join(dir, "projects");
  const bin = path.join(dir, "bin");
  if (fakeTailscale) {
    mkdirSync(bin);
    writeFileSync(path.join(bin, "tailscale"), "#!/bin/sh\nexit 1\n");
    chmodSync(path.join(bin, "tailscale"), 0o755);
  }
  const child = Bun.spawn(
    [
      "bun",
      SERVER_SCRIPT,
      dataDir,
      projectsDir,
      String(tests),
      ...(seed === undefined ? [] : [seed]),
    ],
    {
      env: {
        ...process.env,
        DOM_TESTS: "0",
        PLANNOTATOR_DATA_DIR: dataDir,
        HOME: dir,
        ...(fakeTailscale ? { PATH: `${bin}:${process.env.PATH}` } : {}),
        ...env,
      },
      stdin: "pipe",
      stdout: "pipe",
      stderr,
    }
  );
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  const readLine = async (soFar = ""): Promise<string> => {
    if (soFar.includes("\n")) {
      return soFar.trim();
    }
    const { value, done } = await reader.read();
    if (done) {
      throw new Error("the Inbox stopped");
    }
    return await readLine(soFar + decoder.decode(value, { stream: true }));
  };
  const stop = async (): Promise<void> => {
    reader.releaseLock();
    child.kill();
    await child.exited;
    rmSync(dir, { recursive: true, force: true });
  };
  const isStart = shapeOf<{ port: number; worlds: W[] }>({
    port: isNumber,
    worlds: (value): value is W[] => Array.isArray(value) && value.every(world),
  });
  const { port, worlds } = parseJson(await readLine(), isStart);
  return {
    port,
    dataDir,
    projectsDir,
    worlds,
    ask: async (line) => {
      await child.stdin.write(`${line}\n`);
      await child.stdin.flush();
      return await readLine();
    },
    stop,
  };
};
