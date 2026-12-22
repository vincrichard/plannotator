import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { createTestEnvironment } from "../../tests/helpers/environment";
import PlannotatorPlugin from "./index";
import { invokeHook, objectValue, required } from "./test-utils";

/**
 * OpenCode 1 slash-command interception.
 *
 * The V1 plugin clears `output.parts` IN PLACE before anything reaches the
 * model. Now that the shared markdown stubs carry real instructions ("run the
 * plannotator CLI and relay stdout", for OpenCode 2 hosts on the stale
 * channels), a regression here would leak those instructions to the OpenCode 1
 * model and re-open the #713 class: OpenCode resolves prompt parts over
 * "<body> <arguments>" and auto-attaches any file path it finds, which on a
 * large file blows the context before the annotation UI even opens.
 *
 * Interception lives on the always-built plugin object; `shouldRegisterSubmitPlan`
 * only gates `plugin.tool`, so `workflow: "manual"` must intercept too.
 */

const envKeys = ["PLANNOTATOR_BIN", "PLANNOTATOR_DATA_DIR"] as const;
const environment = createTestEnvironment(
  envKeys,
  "plannotator-oc1-intercept-"
);

afterEach(() => {
  environment.restore();
});

const COMMANDS = [
  "plannotator-review",
  "plannotator-annotate",
  "plannotator-last",
] as const;

type Lookup = () => Promise<unknown>;
interface TestClient {
  app: { log: Lookup; agents: Lookup };
  session: {
    messages: Lookup;
    prompt: (request: unknown) => Promise<unknown>;
    get?: Lookup;
  };
  config: { get: Lookup; providers?: Lookup };
}
const makeClient = (): TestClient => ({
  app: {
    log: async () => await Promise.resolve({}),
    agents: async () => await Promise.resolve({ data: [] }),
  },
  config: { get: async () => await Promise.resolve({ data: {} }) },
  session: {
    messages: async () => await Promise.resolve({ data: [] }),
    prompt: async () => await Promise.resolve({}),
  },
});

const interceptionHandler = async (options: Record<string, unknown>) => {
  const plugin = objectValue(
    await invokeHook(
      PlannotatorPlugin,
      { client: makeClient(), directory: "/project" },
      // "cli" keeps the embedded server out of the test; the CLI spawn then fails
      // fast against the bogus PLANNOTATOR_BIN below and is swallowed by
      // handleCliCommand's own catch.
      { runtime: "cli", ...options }
    )
  );
  return async (input: unknown, output: unknown) => {
    await invokeHook(plugin["command.execute.before"], input, output);
  };
};

describe("OpenCode 1 command interception", () => {
  for (const workflow of ["plan-agent", "manual"] as const) {
    for (const command of COMMANDS) {
      test(`${workflow}: /${command} empties output.parts before the model sees it`, async () => {
        environment.reset();
        process.env.PLANNOTATOR_BIN =
          "/nonexistent/plannotator-interception-test";
        process.env.PLANNOTATOR_DATA_DIR = environment.makeTempDir();

        const handler = await interceptionHandler({ workflow });
        const parts = [
          { type: "text", text: "run the plannotator CLI and relay stdout" },
        ];
        const output = { parts };

        await handler(
          { command, sessionID: "session-1", arguments: "" },
          output
        );

        expect(parts.length).toBe(0);
        // Mutated in place, never reassigned: the caller holds this exact array
        // and ignores anything assigned to output.parts.
        expect(output.parts).toBe(parts);
      });
    }
  }

  // OpenCode runs a model turn for the command's own message whatever the hook
  // does, so feedback sent as a separate prompt ran a SECOND turn that answered
  // the same review again. Failure caught: the feedback leaving the command's
  // own message, or that message being answered by a different agent, model
  // or variant than the separate prompt was.
  const routing = [
    {
      name: "a review agent switch answers on that agent's model and variant",
      outcome: {
        decision: "annotated",
        feedback: "Rename the helper.",
        agentSwitch: "reviewer",
      },
      expected: {
        agent: "reviewer",
        model: { providerID: "acme", modelID: "careful-1", variant: "max" },
      },
    },
    {
      // The old prompt named no agent, so OpenCode's default agent answered on
      // the session's model, whatever the TUI had picked for the command.
      name: "no agent named: OpenCode's default agent on the session's model",
      outcome: { decision: "annotated", feedback: "Rename the helper." },
      expected: {
        agent: "build",
        model: { providerID: "acme", modelID: "everyday-1" },
      },
    },
  ];
  for (const { name, outcome, expected } of routing) {
    test.skipIf(process.platform === "win32")(
      `feedback becomes the command's own message: ${name}`,
      async () => {
        environment.reset();
        const root = environment.makeTempDir();
        process.env.PLANNOTATOR_DATA_DIR = root;
        const binary = path.join(root, "fake-cli.ts");
        writeFileSync(
          binary,
          `#!/usr/bin/env bun
await Bun.stdin.text();
console.log(${JSON.stringify(JSON.stringify(outcome))});
`,
          { mode: 0o755 }
        );
        process.env.PLANNOTATOR_BIN = binary;

        const client = makeClient();
        const sent: unknown[] = [];
        client.session.prompt = async (request: unknown) => {
          sent.push(request);
          return await Promise.resolve({});
        };
        client.session.get = async () =>
          await Promise.resolve({
            data: {
              id: "ses_1",
              model: {
                id: "everyday-1",
                providerID: "acme",
                variant: "default",
              },
            },
          });
        client.app.agents = async () =>
          await Promise.resolve({
            data: [
              { name: "build", mode: "primary" },
              {
                name: "reviewer",
                mode: "primary",
                model: { providerID: "acme", modelID: "careful-1" },
                variant: "max",
              },
            ],
          });
        client.config.providers = async () =>
          await Promise.resolve({
            data: {
              providers: [
                {
                  id: "acme",
                  models: {
                    "careful-1": { variants: { max: {} } },
                    "everyday-1": {},
                  },
                },
              ],
            },
          });
        const plugin = objectValue(
          await invokeHook(
            PlannotatorPlugin,
            { client, directory: root },
            { runtime: "cli" }
          )
        );

        const parts: { type: string; text: string }[] = [
          { type: "text", text: "stub body" },
        ];
        await invokeHook(
          plugin["command.execute.before"],
          { command: "plannotator-review", sessionID: "ses_1", arguments: "" },
          { parts }
        );

        expect(sent).toHaveLength(0);
        expect(parts).toHaveLength(1);
        expect(required(parts[0]).text).toContain("Rename the helper.");

        // OpenCode then builds the command's message from those parts, with the
        // agent and model the TUI picked for the command.
        const tuiPick = {
          agent: "plan",
          model: { providerID: "acme", modelID: "tui-pick", variant: "low" },
        };
        const message = structuredClone(tuiPick);
        await invokeHook(
          plugin["chat.message"],
          { sessionID: "ses_1", agent: "plan" },
          { message, parts: [{ ...parts[0], id: "prt_1" }] }
        );
        const actual: unknown = message;
        expect(actual).toEqual(expected);

        // One-shot: the next message in the session is the user's own.
        const next = structuredClone(tuiPick);
        await invokeHook(
          plugin["chat.message"],
          { sessionID: "ses_1", agent: "plan" },
          { message: next, parts: [{ ...parts[0], id: "prt_2" }] }
        );
        expect(next).toEqual(tuiPick);
      },
      20_000
    );
  }

  test("an unrelated command keeps its parts untouched", async () => {
    environment.reset();
    process.env.PLANNOTATOR_BIN = "/nonexistent/plannotator-interception-test";
    process.env.PLANNOTATOR_DATA_DIR = environment.makeTempDir();

    const handler = await interceptionHandler({ workflow: "plan-agent" });
    const output = {
      parts: [{ type: "text", text: "someone else's command" }],
    };
    await handler(
      { command: "other-command", sessionID: "session-1", arguments: "" },
      output
    );

    expect(output.parts.length).toBe(1);
  });
});

const session = async (root: string) => {
  const binary = path.join(root, "fake-cli.ts");
  // One stub CLI for all three commands, answering each with feedback.
  writeFileSync(
    binary,
    `#!/usr/bin/env bun
await Bun.stdin.text();
const command = process.argv[2];
const feedback = command === "opencode-review" ? "Review feedback." : command === "opencode-annotate-last" ? "Last feedback." : "Annotate feedback.";
console.log(JSON.stringify({ decision: "annotated", feedback }));
`,
    { mode: 0o755 }
  );
  process.env.PLANNOTATOR_BIN = binary;

  // The session as OpenCode stores it: messages carry the agent they were
  // built with (after any chat.message retarget).
  const messages: unknown[] = [];
  let nextId = 0;
  const say = (role: "user" | "assistant", agent: string, text: string) => {
    const id = nextId;
    nextId += 1;
    const info = {
      id: `msg_${String(id).padStart(3, "0")}`,
      role,
      agent,
      model: { providerID: "fake", modelID: `${agent}-model` },
    };
    messages.push({ info, parts: [{ type: "text", text }] });
    return info;
  };
  const client = makeClient();
  client.session.messages = async () =>
    await Promise.resolve({ data: structuredClone(messages) });
  client.session.prompt = async () =>
    await Promise.reject(
      new Error("feedback must ride the command's own message")
    );
  client.session.get = async () =>
    await Promise.resolve({
      data: {
        id: "ses_1",
        version: "1.18.34",
        model: { id: "build-model", providerID: "fake" },
      },
    });
  client.app.agents = async () =>
    await Promise.resolve({
      data: [
        {
          name: "build",
          mode: "primary",
          model: { providerID: "fake", modelID: "build-model" },
        },
        {
          name: "plan",
          mode: "primary",
          model: { providerID: "fake", modelID: "plan-model" },
        },
      ],
    });
  client.config.providers = async () =>
    await Promise.resolve({
      data: {
        providers: [
          { id: "fake", models: { "build-model": {}, "plan-model": {} } },
        ],
      },
    });
  const plugin = objectValue(
    await invokeHook(
      PlannotatorPlugin,
      { client, directory: root },
      { runtime: "cli" }
    )
  );

  /** Run a command the way OpenCode 1 does; returns the agent that answers. */
  const run = async (
    command: string,
    args: string,
    userAgent: string
  ): Promise<string> => {
    const parts: { type: string; text: string }[] = [];
    await invokeHook(
      plugin["command.execute.before"],
      { command, sessionID: "ses_1", arguments: args },
      { parts }
    );
    // OpenCode builds the command's message on the user's agent, then lets
    // chat.message see it before storing it.
    const id = nextId;
    nextId += 1;
    const info = {
      id: `msg_${String(id).padStart(3, "0")}`,
      role: "user",
      agent: userAgent,
      model: { providerID: "fake", modelID: `${userAgent}-model` },
    };
    const messageParts = parts.map((part, index) => ({
      ...part,
      id: `prt_${index}`,
    }));
    await invokeHook(
      plugin["chat.message"],
      { sessionID: "ses_1", agent: userAgent },
      { message: info, parts: messageParts }
    );
    messages.push({ info, parts: messageParts });
    say("assistant", info.agent, `reply to ${command}`);
    return info.agent;
  };
  return { say, run };
};

// 0.28.1 regression: the feedback now rides the command's own message, which
// is retargeted to the feedback's agent. `/plannotator-annotate` reads "the
// agent the user is talking to" from the last user message (#1612), and up to
// 0.28.0 that was the previous command's message, still on the agent the user
// ran it on. Both sequences the 0.28.1 smoke ran are pinned to what 0.28.0 did.
// Failure caught: a follow-up annotate answered by whichever agent answered
// the PREVIOUS command's feedback (sequence B lands on `build`, which can edit
// files, for a user who is on `plan`).
describe("OpenCode 1 follow-up commands keep the user's agent", () => {
  test.skipIf(process.platform === "win32")(
    "A: /plannotator-last on plan's message, then /plannotator-annotate on build",
    async () => {
      environment.reset();
      const root = environment.makeTempDir();
      process.env.PLANNOTATOR_DATA_DIR = root;
      const { say, run } = await session(root);
      say("user", "plan", "typed on plan");
      say("assistant", "plan", "Plan answer");

      // #1612: the writer of the annotated message answers its feedback.
      expect(await run("plannotator-last", "", "build")).toBe("plan");
      // 0.28.0: the user ran this on build, so build answers.
      expect(await run("plannotator-annotate", "notes.md", "build")).toBe(
        "build"
      );
    },
    20_000
  );

  test.skipIf(process.platform === "win32")(
    "B: /plannotator-review on plan with no switch, then /plannotator-annotate on plan",
    async () => {
      environment.reset();
      const root = environment.makeTempDir();
      process.env.PLANNOTATOR_DATA_DIR = root;
      const { say, run } = await session(root);
      say("user", "plan", "typed on plan");
      say("assistant", "plan", "Plan answer");

      // No agent named: OpenCode's default agent answered the review feedback.
      expect(await run("plannotator-review", "", "plan")).toBe("build");
      // 0.28.0: the annotate feedback goes back to plan, never to build.
      expect(await run("plannotator-annotate", "notes.md", "plan")).toBe(
        "plan"
      );
    },
    20_000
  );
});
