import nodePath from "node:path";

import { openBrowser } from "@plannotator/server/browser";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";
import { parsePlannotatorToolInput } from "@plannotator/shared/plannotator-tool";
import type { PlannotatorToolInput } from "@plannotator/shared/plannotator-tool";
import { stopT3Workers } from "@plannotator/shared/t3-workers";

import { T3Credentials, loginT3 } from "./auth";
import { callDaemon, daemonStatus, serveDaemon } from "./daemon";
import type { AdapterOptions } from "./daemon";
import { required, hasValue } from "./required.ts";
import { t3Endpoint, T3Client, validateThreadId } from "./t3-client";
import { T3_CLI_USAGE } from "./usage";

const { resolve } = nodePath;

const COMMANDS = [
  "login",
  "logout",
  "annotate",
  "review",
  "last",
  "list",
  "close",
  "status",
  "stop",
  "serve",
] as const;
type Command = (typeof COMMANDS)[number];
interface Invocation {
  command: Command;
  endpoint: URL;
  thread?: string;
  dataDir?: string;
  executable?: string;
  review?: PlannotatorToolInput;
}

const parseFlags = (rest: string[], command: Command) => {
  const flags = new Map<string, string>();
  const targets: string[] = [];
  let gate = false;
  let markdown = false;
  let positionalOnly = false;
  const toggle = (arg: string, enabled: boolean) => {
    if (command !== "annotate") {
      throw new Error(`${arg} is only valid with t3 annotate.`);
    }
    if (enabled) {
      throw new Error(`Repeated ${arg}.`);
    }
    return true;
  };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === undefined) {
      continue;
    }
    if (!positionalOnly && arg === "--") {
      positionalOnly = true;
      continue;
    }
    if (!positionalOnly && (arg === "--gate" || arg === "--markdown")) {
      if (arg === "--gate") {
        gate = toggle(arg, gate);
      } else {
        markdown = toggle(arg, markdown);
      }
    } else if (!positionalOnly && arg.startsWith("--")) {
      if (
        ![
          "--url",
          "--thread",
          "--data-dir",
          "--plannotator",
          "--base",
        ].includes(arg)
      ) {
        throw new Error(`Unknown T3 option: ${arg}.`);
      }
      i += 1;
      const value = rest[i];
      if (!hasValue(value) || value.startsWith("--") || flags.has(arg)) {
        throw new Error(`Missing value or repeated option: ${arg}.`);
      }
      if (arg === "--base" && command !== "review") {
        throw new Error("--base is only valid with t3 review.");
      }
      flags.set(arg, value);
    } else {
      targets.push(arg);
    }
  }
  return { flags, targets, gate, markdown };
};
const parseReview = (
  command: Command,
  { targets, flags, gate, markdown }: ReturnType<typeof parseFlags>
) => {
  let review: PlannotatorToolInput | undefined;
  if (["annotate", "review", "last", "list", "close"].includes(command)) {
    if (
      command !== "annotate" &&
      targets.length > (command === "review" || command === "close" ? 1 : 0)
    ) {
      throw new Error(`Too many targets for t3 ${command}.`);
    }
    const input: Record<string, unknown> = { action: command };
    if (command === "close") {
      input.session = targets.at(0);
    } else if (targets.length) {
      input.target = targets.length === 1 ? targets[0] : targets;
    }
    if (gate) {
      input.gate = true;
    }
    if (markdown || flags.has("--base")) {
      input.options = {
        ...(markdown ? { markdown } : {}),
        ...(flags.has("--base") ? { base: flags.get("--base") } : {}),
      };
    }
    const parsed = parsePlannotatorToolInput(input);
    if (!parsed.ok) {
      throw new Error(parsed.error);
    }
    review = parsed.input;
  } else if (targets.length) {
    throw new Error(`t3 ${command} takes no target.`);
  }
  return review;
};
export const parseT3Args = (args: readonly string[]): Invocation => {
  const [name, ...rest] = args;
  const command = COMMANDS.find((candidate) => candidate === name);
  if (!command) {
    throw new Error(
      `Unknown T3 command: ${name ?? "missing command"}. Run 'plannotator t3 --help'.`
    );
  }
  const parsed = parseFlags(rest, command);
  const { flags } = parsed;
  const url = flags.get("--url");
  if (!hasValue(url)) {
    throw new Error(
      "--url is required; copy the MCP URL from T3 Settings → Connections."
    );
  }
  const thread = flags.get("--thread");
  if ((command === "login" || command === "logout") && hasValue(thread)) {
    throw new Error(
      `${command === "login" ? "Login authorizes" : "Logout forgets"} an environment; it takes no --thread.`
    );
  }
  if (command !== "login" && command !== "logout") {
    if (!hasValue(thread)) {
      throw new Error(
        "--thread is required; use the current T3 conversation's explicit ID."
      );
    }
    validateThreadId(thread);
  }
  const review = parseReview(command, parsed);
  const dataDir = flags.get("--data-dir");
  const executable = flags.get("--plannotator");
  return {
    command,
    endpoint: t3Endpoint(url),
    ...(thread === undefined ? {} : { thread }),
    ...(dataDir === undefined ? {} : { dataDir }),
    ...(executable === undefined ? {} : { executable }),
    ...(review === undefined ? {} : { review }),
  };
};

export const runT3Command = async (
  args: readonly string[],
  selfCommand: readonly string[]
): Promise<void> => {
  if (
    !args.length ||
    args.includes("--help") ||
    args.includes("-h") ||
    args[0] === "help"
  ) {
    console.log(T3_CLI_USAGE);
    return;
  }
  const input = parseT3Args(args);
  const options: AdapterOptions = {
    endpoint: input.endpoint,
    dataDir: hasValue(input.dataDir)
      ? resolve(input.dataDir)
      : getPlannotatorDataDir(),
    command: hasValue(input.executable) ? [input.executable] : selfCommand,
    workerCommand: [...selfCommand, "t3"],
  };
  if (input.command === "login") {
    const credentials = new T3Credentials(options.dataDir, options.endpoint);
    await loginT3(credentials, async (url) => {
      console.error(`Authorize Plannotator in T3: ${url.href}`);
      await openBrowser(url.href);
    });
    const client = await T3Client.connect(options.endpoint, credentials.token);
    await client.close();
    console.log(
      "Plannotator is authorized with T3. Enable the optional Claude hook with install.sh --with-t3 and restart the provider session to connect ordinary Plannotator commands."
    );
  } else if (input.command === "logout") {
    const stopped = await stopT3Workers(options.dataDir, options.endpoint.href);
    const firstStuck = stopped.find(
      (worker) => worker.state === "still_running"
    );
    if (firstStuck) {
      throw new Error(
        `A T3 companion (pid ${firstStuck.entry.pid}) did not stop; the saved grant was kept. Run logout again.`
      );
    }
    const removed = new T3Credentials(
      options.dataDir,
      options.endpoint
    ).forget();
    const workers = stopped.filter(
      (worker) => worker.state === "stopped"
    ).length;
    console.log(
      [
        removed
          ? `Plannotator forgot its T3 authorization for ${options.endpoint.href}.`
          : `Plannotator had no saved T3 authorization for ${options.endpoint.href}.`,
        ...(workers
          ? [
              `Stopped ${workers} T3 companion${workers === 1 ? "" : "s"}; open reviews stay open, and their decisions are kept until you log in again.`,
            ]
          : []),
        "The grant itself stays listed in T3 until you revoke it there. The Claude hook stays installed (install.sh --without-t3 removes it).",
      ].join("\n")
    );
  } else if (input.command === "serve") {
    await serveDaemon(options, required(input.thread));
  } else if (input.command === "status" || input.command === "stop") {
    console.log(
      JSON.stringify(
        await daemonStatus(
          options,
          required(input.thread),
          input.command === "stop"
        )
      )
    );
  } else {
    const answer = await callDaemon(
      options,
      required(input.thread),
      required(input.review)
    );
    if (answer.isError) {
      throw new TypeError(answer.text);
    }
    console.log(answer.text);
  }
};
