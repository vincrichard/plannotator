// Run with `claude plugin test apps/hook` (Claude Code's mod harness: the
// engine's own `$`, this plugin loaded as it ships). Not a bun test: bun skips
// this folder (bunfig.toml pathIgnorePatterns). The logic is covered by the
// bun tests beside the sources in hooks/mod/.
import { describe, expect, mock, test, tier } from "claude-code/testing";
import type { HookEvents, On, ToolSchema } from "claude-code/testing";

import { hasText, inOrder, isRecord } from "../hooks/mod/values";

tier("user");

const SESSION = {
  surface: "terminal",
  isInteractive: true,
  cwd: "/work",
} as const;

/** What the engine names a plugin's registered tool (the mock answers with this). */
const TOOL_PREFIX = "mcp__plugin_plannotator_tools__";
const TOOL = `${TOOL_PREFIX}plannotator`;

type FetchEvent = HookEvents["http.fetch"];

interface FetchAnswer {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  text: string;
}

/** The value at a path of keys and indexes; undefined when it is not there. */
const at = (value: unknown, ...path: (string | number)[]): unknown => {
  let inner = value;
  for (const key of path) {
    inner = isRecord(inner) ? inner[key] : undefined;
  }
  return inner;
};

/** The world beneath the mod: a session, a file map, and a CLI that comes up at once. */
const world = (
  on: On,
  options: {
    files?: Map<string, string>;
    modEnv?: string;
    env?: Record<string, string>;
    cliStderr?: string;
    fetch?: (e: FetchEvent) => FetchAnswer | null;
    sessionId?: () => string;
    /** Tool names `$.tool.register` refuses, as a session without a tool registrar would. */
    refuseTools?: string[];
    /** Answers a process run itself (its result value), or null for the default. */
    run?: (
      argv: string[],
      files: Map<string, string>
    ) => { exitCode: number; stdout: string; stderr: string } | null;
  } = {}
) => {
  const files = options.files ?? new Map<string, string>();
  const runs: string[][] = [];
  const submits: string[] = [];
  const logs: string[] = [];
  on("session.start", (_engine, e) => ({ cwd: e.cwd }));
  on("session.id", () => ({ value: options.sessionId?.() ?? "session-1" }));
  on("session.cwd", () => ({ value: "/work" }));
  on("session.end", (_engine, e) => ({ sessionId: e.sessionId }));
  on("command.list", () => ({
    value: [
      { name: "plannotator-review", description: "skill", source: "user" },
    ],
  }));
  const registered: string[] = [];
  on("command.register", (_engine, e) => {
    registered.push(e.name);
    return { value: { command: e.name } };
  });
  const tools: { name: string; inputSchema: ToolSchema }[] = [];
  on("tool.register", (_engine, e) => {
    if (options.refuseTools?.includes(e.name) === true) {
      return { deny: `no tool registrar for ${e.name}` };
    }
    tools.push({ name: e.name, inputSchema: e.inputSchema });
    return { value: { tool: `${TOOL_PREFIX}${e.name}` } };
  });
  // The mod is on by default: no knob set unless a test opts out.
  mock.env(on, {
    HOME: "/home/me",
    ...(options.modEnv === undefined
      ? {}
      : { PLANNOTATOR_CLAUDE_MOD: options.modEnv }),
    ...options.env,
  });
  const env = new Map<string, string | undefined>();
  on("env.set", (_engine, e) => {
    env.set(e.name, e.value);
    return { value: undefined };
  });
  mock.store(on, {});
  const clock = mock.clock(on);
  on("fs.exists", (_engine, e) => ({
    value: files.has(e.path) || e.path === "/bin/sh",
  }));
  on("fs.read", (_engine, e) =>
    files.has(e.path)
      ? { value: files.get(e.path) }
      : { deny: `ENOENT: ${e.path}` }
  );
  on("fs.write", (_engine, e) => {
    files.set(e.path, e.text);
    return { value: undefined };
  });
  on("process.run", (_engine, e) => {
    const argv: string[] = [...e.argv];
    runs.push(argv);
    const answered = options.run?.(argv, files);
    if (answered) {
      return { value: answered };
    }
    if (argv[3] === "plannotator-launch" && options.cliStderr !== undefined) {
      // A CLI that refuses the subcommand and exits at once.
      files.set(`${String(argv[4])}/stderr`, options.cliStderr);
      files.set(`${String(argv[4])}/exit`, "1\n");
    } else if (argv[3] === "plannotator-launch") {
      files.set(
        `${String(argv[4])}/ready`,
        `${JSON.stringify({ url: "http://localhost:4321", isRemote: false, port: 4321 })}\n`
      );
    }
    return { value: { exitCode: 0, stdout: "", stderr: "" } };
  });
  on("prompt.submit", (_engine, e) => {
    submits.push(e.text);
    return { text: e.text, origin: e.origin };
  });
  on("ui.status", () => ({ value: undefined }));
  on("ui.toast", () => ({ value: undefined }));
  on("ui.log", (_engine, e) => {
    logs.push(e.text);
    return { value: undefined };
  });
  // The bridge: no server answers (an older binary), so the loop stops.
  on("http.fetch", (_engine, e) => ({
    value: options.fetch?.(e) ?? {
      status: 404,
      ok: false,
      headers: {},
      text: "",
    },
  }));
  return { files, runs, submits, logs, clock, env, registered, tools };
};

// --- The Plannotator Inbox (plannotator_inbox and the reply wake, inbox.ts) ---

const INBOX_TOOL = `${TOOL_PREFIX}plannotator_inbox`;
const REGISTRY = JSON.stringify({
  v: 1,
  pid: 777,
  port: 5150,
  url: "http://localhost:5150/",
  version: "0.29.0",
  token: "t".repeat(64),
  serverSession: "srv-1",
  startedAt: "2026-10-07T00:00:00.000Z",
});
const mcpTool = (name: string, properties: Record<string, unknown>) => ({
  name,
  description: `${name}: what it does. More detail.`,
  inputSchema: { type: "object", properties },
});
const TOOLS = [
  mcpTool("send_message", {
    body: { type: "string", description: "The message." },
    project_path: { type: "string" },
    agent_session: { type: "string" },
    agent_host: { type: "string" },
    agent_name: { type: "string" },
    reply_to: { type: "string" },
  }),
  mcpTool("read_thread", {
    thread_id: { type: "string" },
    project_path: { type: "string" },
    agent_session: { type: "string" },
  }),
  mcpTool("wait_for_reply", {
    thread_id: { type: "string" },
    timeout_seconds: { type: "number" },
    agent_session: { type: "string" },
  }),
  mcpTool("resolve_message", { message_id: { type: "string" } }),
];
const DECISION_TOOL = mcpTool("record_decision", {
  text: { type: "string" },
  project_path: { type: "string" },
});

interface InboxCall {
  url: string;
  body: unknown;
}

const jsonAnswer = (value: unknown) => ({
  status: 200,
  ok: true,
  headers: {},
  text: JSON.stringify(value),
});

/** An Inbox on port 5150 answering /mcp with `tools`, health, and the bridge from `bridge`. */
const inbox =
  (
    tools: unknown[],
    calls: InboxCall[],
    bridge: (path: string, body: unknown) => unknown = () => ({ commands: [] })
  ) =>
  (e: FetchEvent): FetchAnswer => {
    const sent = e.init?.body;
    const body: unknown = hasText(sent) ? JSON.parse(sent) : undefined;
    calls.push({ url: e.url, body });
    if (
      e.url === "http://127.0.0.1:5150/mcp" &&
      at(body, "method") === "tools/list"
    ) {
      return {
        status: 200,
        ok: true,
        headers: {},
        text: `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools } })}\n\n`,
      };
    }
    if (
      e.url === "http://127.0.0.1:5150/mcp" &&
      at(body, "method") === "tools/call"
    ) {
      return jsonAnswer({
        jsonrpc: "2.0",
        id: 1,
        result: {
          content: [
            {
              type: "text",
              text: "Sent to the Plannotator Inbox (thread msg_1).",
            },
          ],
          structuredContent: { thread_id: "msg_1" },
        },
      });
    }
    if (e.url === "http://127.0.0.1:5150/api/inbox/health") {
      return jsonAnswer({
        ok: true,
        app: "plannotator-inbox",
        serverSession: "srv-1",
      });
    }
    if (e.url.startsWith("http://127.0.0.1:5150/api/inbox/bridge/")) {
      return jsonAnswer(
        bridge(e.url.slice("http://127.0.0.1:5150".length), body)
      );
    }
    return { status: 404, ok: false, headers: {}, text: "" };
  };

const withRegistry = () =>
  new Map<string, string>([
    ["/home/me/.plannotator", ""],
    ["/home/me/.plannotator/inbox/inbox.json", REGISTRY],
  ]);

/** One tick at a time, as the engine's clock runs. */
const advanceSeconds = async (
  w: ReturnType<typeof world>,
  seconds: number
): Promise<void> => {
  await inOrder(Array.from({ length: seconds }), async () => {
    await w.clock.advance(1000);
  });
};

describe("register", () => {
  test("ExitPlanMode is answered with deny at once and the review starts detached", async ($, on) => {
    const w = world(on);
    await $.session.start(SESSION);

    const answer = await $.tool.call({
      tool: "ExitPlanMode",
      plan: "# Plan\n\n1. Ship.\n",
    });

    expect(answer.deny).toContain("NOT approved");
    // The session tag every process the session starts inherits.
    expect(w.env.get("PLANNOTATOR_SESSION_TAG")).toBe("claude-code:session-1");
    const launch = w.runs.find((argv) => argv[3] === "plannotator-launch");
    expect(launch?.slice(5)).toEqual(["plannotator", "claude-mod-plan"]);
  });

  test("the decision arrives later as a plugin turn", async ($, on) => {
    const w = world(on);
    await $.session.start(SESSION);
    await $.tool.call({ tool: "ExitPlanMode", plan: "# Plan\n\n1. Ship.\n" });
    const dir = w.runs.find((argv) => argv[3] === "plannotator-launch")?.[4];
    w.files.set(
      `${String(dir)}/result.json`,
      JSON.stringify({
        v: 1,
        surface: "plan",
        decision: "denied",
        message: "YOUR PLAN WAS NOT APPROVED.\n\nadd tests",
        noop: false,
      })
    );

    await w.clock.advance(1000);

    expect(w.submits).toHaveLength(1);
    expect(w.submits[0]).toContain("add tests");
  });

  test("the user's /plannotator-review skill is answered by the mod and returns at once", async ($, on) => {
    const w = world(on);
    await $.session.start(SESSION);

    const { text } = await $.command.run({
      command: "plannotator-review",
      args: "",
      origin: { kind: "composer" },
    });

    expect(text).toContain("http://localhost:4321");
    expect(w.runs.some((argv) => argv.includes("review"))).toBe(true);
  });

  // command.run is matched by name (#1740): every Plannotator command must
  // still reach the mod, the skill-held one (the world's command.list gives
  // the user a plannotator-review skill) and the two the mod registers alike;
  // a name the matcher missed would run the user's blocking skill instead.
  test("all three commands are answered by the mod, skill-held and registered; another plugin's command is not touched", async ($, on) => {
    const w = world(on);
    on("session.messages", () => ({
      value: [{ role: "assistant", text: "Here is the plan I wrote." }],
    }));
    const reachedBeneath: string[] = [];
    on("command.run", (_engine, e) => {
      reachedBeneath.push(e.command);
      return { text: `${e.command} ran beneath` };
    });
    await $.session.start(SESSION);

    expect(w.registered.toSorted()).toEqual([
      "plannotator-annotate",
      "plannotator-last",
    ]);
    const commands = [
      ["plannotator-review", "", "review"],
      ["plannotator-annotate", "notes.md", "annotate"],
      ["plannotator-last", "", "annotate-last"],
    ] as const;
    await inOrder(commands, async ([command, args, subcommand]) => {
      const { text } = await $.command.run({
        command,
        args,
        origin: { kind: "composer" },
      });
      expect(text).toContain("http://localhost:4321");
      expect(
        w.runs.some(
          (argv) => argv[3] === "plannotator-launch" && argv[6] === subcommand
        )
      ).toBe(true);
    });
    const other = await $.command.run({
      command: "frontend-status",
      args: "",
      origin: { kind: "composer" },
    });

    expect(other.text).toBe("frontend-status ran beneath");
    expect(reachedBeneath).toEqual(["frontend-status"]);
  });

  test("knob off (PLANNOTATOR_CLAUDE_MOD=0): inert. ExitPlanMode and the skills reach the classic flow; nothing is registered or set", async ($, on) => {
    const w = world(on, { modEnv: "0" });
    on("tool.call", () => ({ result: "the classic flow ran" }));
    on("command.run", () => ({ text: "the skill ran" }));
    await $.session.start(SESSION);

    const answer = await $.tool.call({
      tool: "ExitPlanMode",
      plan: "# Plan\n",
    });
    const { text } = await $.command.run({
      command: "plannotator-review",
      args: "",
      origin: { kind: "composer" },
    });

    expect(answer.result).toBe("the classic flow ran");
    expect(text).toBe("the skill ran");
    expect(w.runs).toEqual([]);
    expect(w.registered).toEqual([]);
    expect(w.tools).toEqual([]);
    expect(w.env.size).toBe(0);
  });

  test("the plannotator tool is registered and a call opens the session detached and returns at once", async ($, on) => {
    const w = world(on);
    await $.session.start(SESSION);

    // plannotator_inbox first: registered before the instance, from the bundled list until an Inbox ran.
    expect(w.tools.map((tool) => tool.name)).toEqual([
      "plannotator_inbox",
      "plannotator",
    ]);
    expect(
      w.tools.find((tool) => tool.name === "plannotator")?.inputSchema.required
    ).toEqual(["action"]);

    const answer = await $.tool.call({
      tool: TOOL,
      action: "annotate",
      target: "notes.md",
      gate: true,
    });

    expect(answer.result).toContain("http://localhost:4321");
    expect(answer.result).toContain("End your turn");
    const launch = w.runs.find((argv) => argv[3] === "plannotator-launch");
    expect(launch?.slice(5)).toEqual([
      "plannotator",
      "annotate",
      "notes.md",
      "--gate",
    ]);
  });

  test("a bad tool call is an error result and launches nothing", async ($, on) => {
    const w = world(on);
    await $.session.start(SESSION);

    const answer = await $.tool.call({ tool: TOOL, action: "annotate" });

    expect(answer.deny).toContain("needs a target");
    expect(w.runs.some((argv) => argv[3] === "plannotator-launch")).toBe(false);
  });

  test("a subagent cannot annotate the main session's last message through the tool", async ($, on) => {
    const w = world(on);
    await $.session.start(SESSION);

    const answer = await $.tool.call({
      tool: TOOL,
      agentId: "sub-1",
      action: "last",
    });

    expect(answer.deny).toContain("subagent");
    expect(w.runs.some((argv) => argv[3] === "plannotator-launch")).toBe(false);
  });

  test("the tool-opened review delivers its feedback later as a plugin turn", async ($, on) => {
    const w = world(on);
    await $.session.start(SESSION);
    await $.tool.call({ tool: TOOL, action: "annotate", target: "notes.md" });
    const dir = w.runs.find((argv) => argv[3] === "plannotator-launch")?.[4];
    w.files.set(
      `${String(dir)}/result.json`,
      JSON.stringify({
        v: 1,
        surface: "annotate",
        decision: "annotated",
        message: "fix line 3",
        noop: false,
        annotationCount: 1,
      })
    );

    await w.clock.advance(1000);

    expect(w.submits).toHaveLength(1);
    expect(w.submits[0]).toContain("fix line 3");
  });

  test("knob off through config.json in the data dir", async ($, on) => {
    const files = new Map<string, string>([
      ["/home/me/.plannotator", ""],
      ["/home/me/.plannotator/config.json", '{"claudeCodeMod": false}'],
    ]);
    const w = world(on, { files });
    on("tool.call", () => ({ result: "the classic flow ran" }));
    await $.session.start(SESSION);

    const answer = await $.tool.call({
      tool: "ExitPlanMode",
      plan: "# Plan\n\n1. Ship.\n",
    });

    expect(answer.result).toBe("the classic flow ran");
    expect(w.runs).toEqual([]);
    expect(w.tools).toEqual([]);
  });

  // The agent tool switch turns off ONLY the tool: a user who wants it out of
  // Claude's tool list keeps the slash commands, non-blocking plan review and
  // the Bash take-over (which adds nothing to Claude's context).
  test("agentTool off in config.json: no plannotator tool; plan review, commands and the Bash take-over still run", async ($, on) => {
    const files = new Map<string, string>([
      ["/home/me/.plannotator", ""],
      ["/home/me/.plannotator/config.json", '{"agentTool": false}'],
    ]);
    const w = world(on, { files });
    const ran: string[] = [];
    on("tool.call", (_engine, e) => {
      ran.push(e.tool);
      return { result: "the classic flow ran" };
    });
    await $.session.start(SESSION);

    // The Inbox tool is its own switch (inboxTool), on by default.
    expect(w.tools.map((tool) => tool.name)).toEqual(["plannotator_inbox"]);
    const plan = await $.tool.call({
      tool: "ExitPlanMode",
      plan: "# Plan\n\n1. Ship.\n",
    });
    expect(plan.deny).toContain("NOT approved");
    const command = await $.command.run({
      command: "plannotator-review",
      args: "",
      origin: { kind: "composer" },
    });
    expect(command.text).toContain("http://localhost:4321");
    const bash = await $.tool.call({
      tool: "Bash",
      command: "plannotator annotate /work/a.md",
    });
    expect(at(bash.result, "stdout")).toContain("http://localhost:4321");
    expect(ran).toEqual([]);
  });

  // Version skew: the plugin updates from main, the binary on its own. A CLI
  // with no claude-mod-plan (0.27.25 prints this) must leave plan review to the
  // classic flow, every time, instead of failing the call.
  test("a CLI without claude-mod-plan: ExitPlanMode reaches the classic flow, with one line saying why", async ($, on) => {
    const w = world(on, {
      cliStderr:
        "Unknown command: claude-mod-plan\n\nRun 'plannotator --help' for the list of commands.\n",
    });
    on("tool.call", () => ({ result: "the classic flow ran" }));
    await $.session.start(SESSION);

    const first = await $.tool.call({
      tool: "ExitPlanMode",
      plan: "# Plan\n\n1. Ship.\n",
    });
    const second = await $.tool.call({
      tool: "ExitPlanMode",
      plan: "# Plan\n\n1. Ship.\n2. Test.\n",
    });

    expect(first.result).toBe("the classic flow ran");
    expect(second.result).toBe("the classic flow ran");
    expect(
      w.runs.filter((argv) => argv[3] === "plannotator-launch")
    ).toHaveLength(1);
    expect(
      w.logs.filter((line) => line.includes("classic review"))
    ).toHaveLength(1);
  });

  test("a -p session keeps the classic flow: ExitPlanMode is not touched", async ($, on) => {
    const w = world(on);
    on("tool.call", () => ({ result: "the classic flow ran" }));
    await $.session.start({ ...SESSION, surface: null, isInteractive: false });

    const answer = await $.tool.call({
      tool: "ExitPlanMode",
      plan: "# Plan\n",
    });

    expect(answer.result).toBe("the classic flow ran");
    // No plannotator tool either: a later plugin turn would have nowhere to land.
    expect(w.tools).toEqual([]);
  });

  test("Claude running the CLI through Bash gets the tool: answered at once, the command never runs", async ($, on) => {
    const w = world(on);
    const ran: string[] = [];
    on("tool.call", (_engine, e) => {
      ran.push(String(e.command));
      return {
        result: { stdout: "the command ran", stderr: "", interrupted: false },
      };
    });
    await $.session.start(SESSION);

    const answer = await $.tool.call({
      tool: "Bash",
      command: "plannotator annotate /work/INDEX.html --gate --json",
    });

    expect(ran).toEqual([]);
    expect(at(answer.result, "stdout")).toContain("http://localhost:4321");
    expect(at(answer.result, "stdout")).toContain("End your turn");
    const launch = w.runs.find((argv) => argv[3] === "plannotator-launch");
    expect(launch?.slice(5)).toEqual([
      "plannotator",
      "annotate",
      "/work/INDEX.html",
      "--gate",
    ]);
  });

  test("a list of files is one review: one launch, the paths in order, named as a bundle", async ($, on) => {
    const w = world(on);
    const ran: string[] = [];
    on("tool.call", (_engine, e) => {
      ran.push(String(e.command));
      return {
        result: { stdout: "the command ran", stderr: "", interrupted: false },
      };
    });
    await $.session.start(SESSION);

    const answer = await $.tool.call({
      tool: TOOL,
      action: "annotate",
      target: ["spec.md", "ui/mock.html"],
    });
    expect(answer.result).toContain("2 files: spec.md, mock.html");
    const [launch, ...others] = w.runs.filter(
      (argv) => argv[3] === "plannotator-launch"
    );
    expect(others).toEqual([]);
    expect(launch?.slice(5)).toEqual([
      "plannotator",
      "annotate",
      "spec.md",
      "ui/mock.html",
    ]);

    // The same through Bash: several file paths are taken over as the list.
    const bash = await $.tool.call({
      tool: "Bash",
      command: "plannotator annotate a.md b.md --json",
    });
    expect(ran).toEqual([]);
    expect(at(bash.result, "stdout")).toContain("2 files: a.md, b.md");
  });

  test("Bash commands the tool cannot represent run as written", async ($, on) => {
    const w = world(on);
    const ran: string[] = [];
    on("tool.call", (_engine, e) => {
      ran.push(String(e.command));
      return {
        result: { stdout: "the command ran", stderr: "", interrupted: false },
      };
    });
    await $.session.start(SESSION);
    const commands = [
      "plannotator annotate a.md --gate --json --require-approval",
      "plannotator annotate a.md --gate --json | jq .decision",
      "cd docs && plannotator annotate a.md",
      "./plannotator review",
    ];

    await inOrder(
      commands,
      async (command) => await $.tool.call({ tool: "Bash", command })
    );
    // A subagent may work in its own cwd/worktree: its command runs for real.
    await $.tool.call({
      tool: "Bash",
      agentId: "sub-1",
      command: "plannotator review",
    });

    expect(ran).toEqual([...commands, "plannotator review"]);
    expect(w.runs.some((argv) => argv[3] === "plannotator-launch")).toBe(false);
  });

  // list makes a GET through $.http.fetch with no body (the engine's real
  // fetch shape); close a POST. Both reach the review's server, nothing else.
  test("list and close go through $.http.fetch to the review's own server", async ($, on) => {
    const asked: { method: unknown; url: string; body: unknown }[] = [];
    const w = world(on, {
      fetch: (e) => {
        asked.push({ method: e.init?.method, url: e.url, body: e.init?.body });
        if (e.url.endsWith("/api/host/status")) {
          return {
            status: 200,
            ok: true,
            headers: {},
            text: JSON.stringify({
              kind: "annotate",
              documents: [],
              unsentAnnotations: 2,
              decided: false,
            }),
          };
        }
        if (e.url.endsWith("/api/host/close")) {
          return {
            status: 200,
            ok: true,
            headers: {},
            text: JSON.stringify({ unsentAnnotations: 2 }),
          };
        }
        return null;
      },
    });
    await $.session.start(SESSION);
    const opened = await $.tool.call({
      tool: TOOL,
      action: "annotate",
      target: "notes.md",
    });
    const id = /Session: (?<id>pn-[0-9a-f]{6})/u.exec(String(opened.result))
      ?.groups?.id;
    expect(id).toBeDefined();

    const listed = await $.tool.call({ tool: TOOL, action: "list" });
    expect(listed.result).toContain(`${String(id)} · annotate`);
    expect(listed.result).toContain("unsent: 2");
    const status = asked.find((call) => call.url.endsWith("/api/host/status"));
    expect(status?.method).toBe("GET");
    // The engine's fetch is handed no body for a GET.
    expect(status?.body).toBeUndefined();

    const closed = await $.tool.call({
      tool: TOOL,
      action: "close",
      session: id,
    });
    expect(closed.result).toContain("2 unsent comments");
    expect(
      asked.find((call) => call.url.endsWith("/api/host/close"))?.method
    ).toBe("POST");
    expect(
      asked.every((call) => call.url.startsWith("http://127.0.0.1:4321/"))
    ).toBe(true);
    expect(w.submits).toEqual([]);
  });

  test("knob off (PLANNOTATOR_CLAUDE_MOD=0): a Bash plannotator command runs as written", async ($, on) => {
    const w = world(on, { modEnv: "0" });
    on("tool.call", () => ({
      result: { stdout: "the command ran", stderr: "", interrupted: false },
    }));
    await $.session.start(SESSION);

    const answer = await $.tool.call({
      tool: "Bash",
      command: "plannotator annotate a.md --gate --json",
    });

    expect(at(answer.result, "stdout")).toBe("the command ran");
    expect(w.runs).toEqual([]);
  });

  test("no inbox/inbox.json yet: plannotator_inbox is registered from the bundled list, and nothing asks the Inbox or writes a file", async ($, on) => {
    const calls: InboxCall[] = [];
    const w = world(on, { fetch: inbox(TOOLS, calls) });
    await $.session.start(SESSION);
    await w.clock.advance(5000);

    expect(w.tools.map((t) => t.name)).toEqual([
      "plannotator_inbox",
      "plannotator",
    ]);
    const registered = w.tools.find((t) => t.name === "plannotator_inbox");
    // Every action a real Inbox offers, in the contract's order (INBOX_TOOL_ACTIONS).
    expect(registered?.inputSchema.properties.action?.enum).toEqual([
      "send_message",
      "read_thread",
      "wait_for_reply",
      "resolve_message",
      "list_decisions",
      "record_decision",
      "submit_guide",
      "get_guide_brief",
    ]);
    expect(calls).toEqual([]);
    expect(
      [...w.files.keys()].filter((path) => path.includes("/inbox"))
    ).toEqual([]);
    expect(w.runs.filter((argv) => argv.includes("inbox"))).toEqual([]);
  });

  test("the first plannotator_inbox call with no Inbox yet starts one with plannotator inbox --background", async ($, on) => {
    const calls: InboxCall[] = [];
    const w = world(on, {
      fetch: inbox(TOOLS, calls),
      // `plannotator inbox --background` writes the registry, as the real one does.
      run: (argv, files) => {
        if (argv[0] !== "plannotator" || argv[1] !== "inbox") {
          return null;
        }
        files.set("/home/me/.plannotator/inbox/inbox.json", REGISTRY);
        return { exitCode: 0, stdout: "http://localhost:5150/\n", stderr: "" };
      },
    });
    await $.session.start(SESSION);
    const answer = await $.tool.call({
      tool: INBOX_TOOL,
      action: "send_message",
      body: "Ship it?",
    });
    expect(answer.result).toContain("Sent to the Plannotator Inbox");
    expect(
      w.runs.some((argv) => argv.join(" ") === "plannotator inbox --background")
    ).toBe(true);
    expect(calls.some((c) => at(c.body, "method") === "tools/call")).toBe(true);
  });

  test("the reminder: one fixed block in the first message, only with plannotator_inbox and the switch on", async ($, on) => {
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []) });
    on("prompt.context", (_engine, e) => ({ blocks: e.blocks }));
    await $.session.start(SESSION);
    const base = [{ name: "currentDate", text: "2026-10-12" }];
    const first = await $.prompt.context({ blocks: base });
    const again = await $.prompt.context({ blocks: base });
    expect(first.blocks.map((b) => b.name)).toEqual([
      "currentDate",
      "plannotatorInbox",
    ]);
    // The tool by the full name the engine registered: tool search finds the deferred tool by it.
    expect(first.blocks[1]?.text).toBe(
      `Plannotator Inbox is on: when you finish long work, or need a decision the person isn't here to give, send it with ${INBOX_TOOL} send_message and keep going. Their reply comes back here. Run \`plannotator inbox --help\` for how it works.`
    );
    expect(again).toEqual(first);
    expect(w.tools.some((t) => t.name === "plannotator_inbox")).toBe(true);
  });

  test('no reminder with { "inboxReminder": false }, and none without the tool', async ($, on) => {
    const files = withRegistry();
    files.set(
      "/home/me/.plannotator/config.json",
      JSON.stringify({ inboxReminder: { "claude-code": false } })
    );
    world(on, { files, fetch: inbox(TOOLS, []) });
    on("prompt.context", (_engine, e) => ({ blocks: e.blocks }));
    await $.session.start(SESSION);
    const context = await $.prompt.context({ blocks: [] });
    expect(context.blocks).toEqual([]);
  });

  test("no inbox/inbox.json yet: the tool, but no reminder (it speaks only for an Inbox that has run here)", async ($, on) => {
    const w = world(on, { fetch: inbox(TOOLS, []) });
    on("prompt.context", (_engine, e) => ({ blocks: e.blocks }));
    await $.session.start(SESSION);
    expect(w.tools.some((t) => t.name === "plannotator_inbox")).toBe(true);
    const context = await $.prompt.context({ blocks: [] });
    expect(context.blocks).toEqual([]);
  });

  test("a -p (non-interactive) session: no tool and no reminder", async ($, on) => {
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []) });
    on("prompt.context", (_engine, e) => ({ blocks: e.blocks }));
    await $.session.start({ ...SESSION, surface: null, isInteractive: false });
    expect(w.tools).toEqual([]);
    const context = await $.prompt.context({ blocks: [] });
    expect(context.blocks).toEqual([]);
  });

  test("$.tool.register refused plannotator_inbox: no reminder naming a tool the session lacks", async ($, on) => {
    const w = world(on, {
      files: withRegistry(),
      fetch: inbox(TOOLS, []),
      refuseTools: ["plannotator_inbox"],
    });
    on("prompt.context", (_engine, e) => ({ blocks: e.blocks }));
    await $.session.start(SESSION);
    expect(w.tools.some((t) => t.name === "plannotator_inbox")).toBe(false);
    const context = await $.prompt.context({ blocks: [] });
    expect(context.blocks).toEqual([]);
    expect(
      w.logs.some((line) =>
        line.includes("plannotator_inbox tool is not available")
      )
    ).toBe(true);
  });

  test("PLANNOTATOR_INBOX_TOOL=0: no tool and no reminder", async ($, on) => {
    world(on, {
      files: withRegistry(),
      env: { PLANNOTATOR_INBOX_TOOL: "0" },
      fetch: inbox(TOOLS, []),
    });
    on("prompt.context", (_engine, e) => ({ blocks: e.blocks }));
    await $.session.start(SESSION);
    const context = await $.prompt.context({ blocks: [] });
    expect(context.blocks).toEqual([]);
  });

  test("an Inbox found: plannotator_inbox carries exactly the tools its /mcp offers, filled arguments left out", async ($, on) => {
    const calls: InboxCall[] = [];
    const w = world(on, {
      files: withRegistry(),
      fetch: inbox([...TOOLS, DECISION_TOOL], calls),
    });
    await $.session.start(SESSION);

    const registered = w.tools.find((t) => t.name === "plannotator_inbox");
    expect(registered?.inputSchema.properties.action?.enum).toEqual([
      "send_message",
      "read_thread",
      "wait_for_reply",
      "resolve_message",
      "record_decision",
    ]);
    expect(Object.keys(registered?.inputSchema.properties ?? {})).not.toContain(
      "agent_session"
    );
    // project_path is the one filled argument the agent may set (optional): the folder a call is about.
    expect(registered?.inputSchema.properties.project_path?.type).toBe(
      "string"
    );
    expect(registered?.inputSchema.required).toEqual(["action"]);
  });

  test("an older Inbox whose /mcp has no record_decision: the tool is registered without it", async ($, on) => {
    const w = world(on, { files: withRegistry(), fetch: inbox(TOOLS, []) });
    await $.session.start(SESSION);

    const registered = w.tools.find((t) => t.name === "plannotator_inbox");
    expect(registered?.inputSchema.properties.action?.enum).toEqual([
      "send_message",
      "read_thread",
      "wait_for_reply",
      "resolve_message",
    ]);
    const refused = await $.tool.call({
      tool: INBOX_TOOL,
      action: "record_decision",
      text: "x",
    });
    expect(refused.deny).toContain("update Plannotator");
  });

  test("PLANNOTATOR_INBOX_TOOL=0: no plannotator_inbox even with an Inbox found", async ($, on) => {
    const calls: InboxCall[] = [];
    const w = world(on, {
      files: withRegistry(),
      env: { PLANNOTATOR_INBOX_TOOL: "0" },
      fetch: inbox(TOOLS, calls),
    });
    await $.session.start(SESSION);
    await w.clock.advance(5000);

    expect(w.tools.map((t) => t.name)).toEqual(["plannotator"]);
    expect(calls).toEqual([]);
  });

  test("a call goes to the Inbox's /mcp with the session's folder and real id; after /clear, the new id", async ($, on) => {
    const calls: InboxCall[] = [];
    let id = "session-1";
    world(on, {
      files: withRegistry(),
      fetch: inbox(TOOLS, calls),
      sessionId: () => id,
    });
    await $.session.start(SESSION);

    const answer = await $.tool.call({
      tool: INBOX_TOOL,
      action: "send_message",
      body: "Ship it?",
    });
    expect(answer.result).toContain("Sent to the Plannotator Inbox");
    const first = calls.find((c) => at(c.body, "method") === "tools/call");
    expect(at(first?.body, "params")).toEqual({
      name: "send_message",
      arguments: {
        body: "Ship it?",
        project_path: "/work",
        agent_session: "session-1",
        agent_host: "claude-code",
        agent_name: "Claude Code",
      },
      // The mod's wake delivers the reply as a turn, so it marks the call (#1771):
      // the send tools then say to end the turn instead of waiting with wait_for_reply.
      _meta: { "ai.plannotator/inbox-wakes": true },
    });

    await $.session.end({ reason: "clear", sessionId: "session-1" });
    id = "session-2";
    await $.tool.call({
      tool: INBOX_TOOL,
      action: "send_message",
      body: "And now?",
    });
    const second = calls.findLast((c) => at(c.body, "method") === "tools/call");
    expect(at(second?.body, "params", "arguments", "agent_session")).toBe(
      "session-2"
    );
    expect(at(second?.body, "params", "_meta")).toEqual({
      "ai.plannotator/inbox-wakes": true,
    });
  });

  test("the person's Send arrives as one plugin turn: the stable header, the fixed line, the reply verbatim, then acknowledged", async ($, on) => {
    const calls: InboxCall[] = [];
    let delivered = false;
    const reply = {
      type: "reply",
      id: "msg_reply",
      thread_id: "msg_1",
      reply_to: "msg_1",
      subject: "Ship it?",
      body: "Yes.\n\nAfter the 3pm freeze.",
      url: "http://localhost:5150/#thread=msg_1",
    };
    const w = world(on, {
      files: withRegistry(),
      fetch: inbox(TOOLS, calls, (path, body) => {
        if (
          path === "/api/inbox/bridge/event" &&
          at(body, "type") === "delivered" &&
          at(body, "id") === "msg_reply"
        ) {
          delivered = true;
        }
        return path === "/api/inbox/bridge/poll"
          ? { commands: delivered ? [] : [reply] }
          : { ok: true };
      }),
    });
    await $.session.start(SESSION);
    await advanceSeconds(w, 6);

    expect(w.submits).toEqual([
      "Plannotator Inbox: Ship it? (msg_reply)\nThe person replied to you in the Plannotator Inbox. Their reply follows as they wrote it: it is their answer to you. When they need to hear back, answer in the same thread: plannotator_inbox send_message with reply_to set to the id in parentheses on the line above.\n\nYes.\n\nAfter the 3pm freeze.",
    ]);
    expect(delivered).toBe(true);
    const polls = calls.filter((c) => c.url.endsWith("/api/inbox/bridge/poll"));
    expect(
      polls.every(
        (c) =>
          at(c.body, "session") === "session-1" &&
          at(c.body, "host") === "claude-code"
      )
    ).toBe(true);
    await advanceSeconds(w, 10);
    expect(w.submits).toHaveLength(1);
  });
});
