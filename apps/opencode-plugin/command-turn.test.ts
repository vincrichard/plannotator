import { describe, expect, mock, test } from "bun:test";

import {
  appendCommandFeedback,
  createCommandTurnClient,
  agentVariantRule,
  CommandMessageAgents,
  resolveFeedbackTarget,
  retargetCommandMessage,
} from "./command-turn";
import { objectValue, required } from "./test-utils";
import { hasText } from "./values";

class FakeSession {
  readonly transport: { sent: unknown[] };
  constructor(transport: { sent: unknown[] }) {
    this.transport = transport;
  }
  // Reads `this`, like the generated SDK class: the proxy must keep it bound.
  async prompt(request: unknown) {
    this.transport.sent.push(request);
    return await Promise.resolve({ data: "sent" });
  }
  async messages() {
    return await Promise.resolve({ data: this.transport.sent });
  }
}

const makeClient = () => {
  const transport = { sent: [] as unknown[] };
  return {
    transport,
    client: {
      session: new FakeSession(transport),
      app: { log: mock((_entry: unknown) => {}) },
    },
  };
};

const prompt = (
  id: string,
  text: string,
  extra: Record<string, unknown> = {}
) => ({ path: { id }, body: { ...extra, parts: [{ type: "text", text }] } });

describe("createCommandTurnClient", () => {
  // Failure caught: feedback for the invoking session reaching OpenCode as its
  // own prompt again, which is what ran a second model turn per command.
  test("records the invoking session's feedback instead of sending it", async () => {
    const { client, transport } = makeClient();
    const turn = createCommandTurnClient(client, "ses_1");

    await turn.client.session.prompt(
      prompt("ses_1", "Fix the header.", { agent: "build" })
    );

    expect(transport.sent).toHaveLength(0);
    expect(turn.take()).toEqual({ text: "Fix the header.", agent: "build" });
    expect(turn.take()).toBeUndefined();
  });

  test("passes through everything that is not this command's feedback", async () => {
    const { client, transport } = makeClient();
    const turn = createCommandTurnClient(client, "ses_1");

    await turn.client.session.prompt(prompt("ses_other", "elsewhere"));
    await turn.client.session.prompt(
      prompt("ses_1", "handoff", { noReply: true })
    );
    await turn.client.session.prompt(prompt("ses_1", "   "));
    // Unrelated members keep working, bound to the real object.
    const listing = await turn.client.session.messages();
    expect(listing.data).toHaveLength(3);
    turn.client.app.log({ level: "info", message: "x" });

    expect(transport.sent).toHaveLength(3);
    expect(client.app.log).toHaveBeenCalledTimes(1);
    expect(turn.take()).toBeUndefined();
  });

  test("without a session id nothing is intercepted", async () => {
    const { client, transport } = makeClient();
    const turn = createCommandTurnClient(client, undefined);

    expect(turn.client).toBe(client);
    await turn.client.session.prompt(prompt("ses_1", "x"));
    expect(transport.sent).toHaveLength(1);
  });

  test("appends to the command's own parts array in place", () => {
    const parts: unknown[] = [];
    appendCommandFeedback(parts, { text: "Feedback" });
    expect(parts).toEqual([{ type: "text", text: "Feedback" }]);
  });
});

// What OpenCode 1 did with the OLD separate feedback prompt
// (`session.prompt({ agent?, parts })`: no model, no variant), transcribed from
// `createUserMessage` in packages/opencode/src/session/prompt.ts @ v1.18.32
// (Agent.defaultInfo from packages/opencode/src/agent/agent.ts). The new path
// must land on exactly this agent/model/variant; only the turn count changes.
interface HostAgent {
  name: string;
  mode: "primary" | "subagent" | "all";
  hidden?: boolean;
  model?: { providerID: string; modelID: string };
  variant?: string;
}
interface Host {
  // object order == GET /agent order in these fixtures
  agents: HostAgent[];
  defaultAgent?: string;
  sessionModel?: { providerID: string; modelID: string };
  // "provider/model" -> offered variants
  variants: Record<string, string[]>;
  hostVersion?: string;
}
const oldPromptMessage = (host: Host, agentName: string | undefined) => {
  const name = hasText(agentName) ? agentName : host.defaultAgent;
  const ag = required(
    hasText(name)
      ? host.agents.find((a) => a.name === name)
      : host.agents.find((a) => a.mode !== "subagent" && a.hidden !== true)
  );
  const model = ag.model ?? required(host.sessionModel);
  const same =
    ag.model &&
    model.providerID === ag.model.providerID &&
    model.modelID === ag.model.modelID;
  const offered = host.variants[`${model.providerID}/${model.modelID}`];
  const variant =
    hasText(ag.variant) &&
    same === true &&
    offered?.includes(ag.variant) === true
      ? ag.variant
      : undefined;
  return {
    agent: ag.name,
    model: {
      providerID: model.providerID,
      modelID: model.modelID,
      ...(hasText(variant) && { variant }),
    },
  };
};

const newCommandMessage = (
  host: Host,
  namedAgent: string | undefined,
  commandMessage: Record<string, unknown>
) => {
  const target = resolveFeedbackTarget({
    ...(namedAgent === undefined ? {} : { namedAgent }),
    agents: host.agents,
    ...(host.defaultAgent === undefined
      ? {}
      : { defaultAgent: host.defaultAgent }),
    ...(host.sessionModel === undefined
      ? {}
      : { sessionModel: host.sessionModel }),
    modelVariants: (model) =>
      host.variants[`${model.providerID}/${model.modelID}`] ?? [],
    ...(host.hostVersion === undefined
      ? {}
      : { hostVersion: host.hostVersion }),
  });
  expect(target).toBeDefined();
  const message = structuredClone(commandMessage);
  const applied = retargetCommandMessage({
    sessionID: "ses_1",
    pending: { text: "Feedback body", target: required(target) },
    hook: { sessionID: "ses_1" },
    message,
    parts: [{ type: "text", text: "Feedback body", id: "prt_1" }],
  });
  expect(applied).toBe(true);
  return message;
};

const HOST: Host = {
  agents: [
    { name: "build", mode: "primary" },
    {
      name: "plan",
      mode: "primary",
      model: { providerID: "acme", modelID: "think-2" },
      variant: "high",
    },
    {
      name: "reviewer",
      mode: "primary",
      model: { providerID: "acme", modelID: "careful-1" },
      variant: "max",
    },
    { name: "writer", mode: "primary", variant: "high" },
    { name: "explore", mode: "subagent" },
    { name: "title", mode: "primary", hidden: true },
  ],
  sessionModel: { providerID: "acme", modelID: "everyday-1" },
  variants: {
    "acme/think-2": ["low", "high"],
    "acme/careful-1": ["low"],
    "acme/everyday-1": ["high"],
  },
};

// The command's own message as OpenCode builds it: the TUI's agent, and the
// model + variant the user picked in the TUI.
const TUI_MESSAGE = {
  agent: "build",
  model: { providerID: "acme", modelID: "tui-pick", variant: "high" },
};

describe("feedback answered by the same agent/model/variant as the old separate prompt", () => {
  const cases: [string, Host, string | undefined, typeof TUI_MESSAGE][] = [
    // Review UI agent switch to an agent with a model and an offered variant.
    [
      "review agent switch: model and variant carried",
      HOST,
      "plan",
      TUI_MESSAGE,
    ],
    // #1612: the annotated message's writer; its variant is not offered by its
    // model, so the old prompt dropped it.
    [
      "annotated-message writer: unoffered variant dropped",
      HOST,
      "reviewer",
      TUI_MESSAGE,
    ],
    // A named agent with no model answers on the session's model, no variant.
    [
      "named agent without a model: session model, no variant",
      HOST,
      "writer",
      TUI_MESSAGE,
    ],
    // No agent named (review feedback without a switch, or an unresolvable /
    // subagent writer): OpenCode's default agent answered.
    [
      "no agent: default agent on the session model",
      HOST,
      undefined,
      { ...TUI_MESSAGE, agent: "plan" },
    ],
    [
      "no agent: configured default_agent",
      { ...HOST, defaultAgent: "plan" },
      undefined,
      TUI_MESSAGE,
    ],
    // Routed agent == the command's agent: the agent's configured model, not
    // the TUI pick.
    [
      "routed agent equals the current agent",
      HOST,
      "plan",
      { ...TUI_MESSAGE, agent: "plan" },
    ],
  ];

  for (const [name, host, named, command] of cases) {
    test(name, () => {
      expect(newCommandMessage(host, named, command)).toEqual(
        oldPromptMessage(host, named)
      );
    });
  }

  test("an unreadable model listing keeps the agent's own configured variant", () => {
    const target = resolveFeedbackTarget({
      namedAgent: "plan",
      agents: HOST.agents,
      modelVariants: () => {},
    });
    expect(target?.variant).toBe("high");
  });

  test("an unknown agent leaves the command's message as OpenCode built it", () => {
    expect(
      resolveFeedbackTarget({ namedAgent: "gone", agents: HOST.agents })
    ).toBeUndefined();
  });
});

describe("retargetCommandMessage", () => {
  const pending = {
    text: "Feedback body",
    target: {
      agent: "plan",
      model: { providerID: "acme", modelID: "think-2" },
    },
  };

  test("never touches another message or another session", () => {
    const cases = [
      {
        hook: { sessionID: "ses_1" },
        parts: [{ type: "text", text: "something the user typed" }],
      },
      {
        hook: { sessionID: "ses_2" },
        parts: [{ type: "text", text: "Feedback body" }],
      },
    ];
    for (const { hook, parts } of cases) {
      const message = structuredClone(TUI_MESSAGE);
      expect(
        retargetCommandMessage({
          sessionID: "ses_1",
          pending,
          hook,
          message,
          parts,
        })
      ).toBe(false);
      expect(message).toEqual(TUI_MESSAGE);
    }
  });

  test("with no resolvable model it keeps the message's model but not its TUI variant", () => {
    const message = structuredClone(TUI_MESSAGE) as Record<string, unknown>;
    retargetCommandMessage({
      sessionID: "ses_1",
      pending: { text: "Feedback body", target: { agent: "build" } },
      hook: { sessionID: "ses_1" },
      message,
      parts: [{ type: "text", text: "Feedback body" }],
    });
    expect(message).toEqual({
      agent: "build",
      model: { providerID: "acme", modelID: "tui-pick" },
    });
  });
});

// OpenCode 1.1.31 to 1.3.17: the user message keeps its variant TOP-LEVEL
// (`info.variant`, from the command's `input.variant`: the TUI pick), and the
// request reads it from there. Transcribed from `createUserMessage` @ v1.1.31
// (`variant: input.variant`), v1.1.53 (agent variant on the agent's own
// model, unchecked), v1.2.0 (agent variant when the message's model offers
// it) and v1.3.14+ (offered AND on the agent's own model, `&& same`); the
// version boundaries come from scanning every v1.x tag.
const olderEraPromptMessage = (
  host: Host & { hostVersion: string },
  agentName: string | undefined
) => {
  const [, minor = Number.NaN, patch = Number.NaN] = host.hostVersion
    .split(".")
    .map(Number);
  const ag = hasText(agentName)
    ? required(host.agents.find((a) => a.name === agentName))
    : required(
        host.agents.find((a) => a.mode !== "subagent" && a.hidden !== true)
      );
  const model = ag.model ?? required(host.sessionModel);
  const offered = host.variants[`${model.providerID}/${model.modelID}`];
  const same = !!ag.model;
  const at = (m: number, p: number) => minor > m || (minor === m && patch >= p);
  let variant: string | undefined;
  if (at(1, 54)) {
    variant =
      hasText(ag.variant) &&
      (!at(3, 14) || same) &&
      offered?.includes(ag.variant) === true
        ? ag.variant
        : undefined;
  } else if (at(1, 49)) {
    // 1.1.49-1.1.53: `agent.variant && agent.model && model === agent.model`.
    variant = hasText(ag.variant) && same ? ag.variant : undefined;
  }
  return {
    agent: ag.name,
    model: { providerID: model.providerID, modelID: model.modelID },
    variant,
  };
};

describe("older OpenCode 1 versions keep the variant top-level", () => {
  const TUI_OLD = {
    agent: "build",
    model: { providerID: "acme", modelID: "tui-pick" },
    variant: "high",
  };
  const cases: [string, string | undefined][] = [
    ["review agent switch (agent model + offered variant)", "plan"],
    // `reviewer`'s variant is not offered by its model: only 1.1.49-1.1.53
    // applied it anyway.
    ["agent model with an unoffered variant", "reviewer"],
    ["named agent without a model", "writer"],
    ["no agent named", undefined],
  ];
  for (const hostVersion of [
    "1.1.31",
    "1.1.48",
    "1.1.49",
    "1.1.53",
    "1.1.54",
    "1.2.10",
    "1.3.13",
    "1.3.14",
    "1.3.17",
  ]) {
    for (const [name, named] of cases) {
      test(`${hostVersion}: ${name}`, () => {
        const host = {
          ...HOST,
          hostVersion,
          // `writer` has a variant and no model: 1.1.54-1.3.13 applied it when
          // the session's model offered it, 1.3.14+ never did.
          variants: { ...HOST.variants, "acme/everyday-1": ["high"] },
        };
        const message = newCommandMessage(host, named, TUI_OLD);
        expect(message).toEqual(olderEraPromptMessage(host, named));
        // Never the TUI's pick, and never a second copy inside the model.
        expect(objectValue(message.model).variant).toBeUndefined();
      });
    }
  }

  test("a top-level variant the old prompt would not have had is removed, not left as the TUI pick", () => {
    const message = newCommandMessage(
      { ...HOST, hostVersion: "1.1.31" },
      "plan",
      TUI_OLD
    );
    expect("variant" in message).toBe(false);
  });
});

describe("default agent when no default_agent is set", () => {
  // OpenCode walks its own registration order (build, plan, general, explore,
  // then config agents); `GET /agent` sorts by name after default/build. They
  // differ once `build` is disabled or hidden.
  test("prefers the built-in order over the listing's name order", () => {
    const agents = [
      // a custom agent, sorted first by name
      { name: "alpha", mode: "primary" },
      { name: "build", mode: "primary", hidden: true },
      { name: "plan", mode: "primary" },
    ];
    expect(
      resolveFeedbackTarget({
        agents,
        sessionModel: required(HOST.sessionModel),
      })?.agent
    ).toBe("plan");
  });

  test("falls back to the listing's order when no built-in is a visible primary", () => {
    const agents = [
      { name: "alpha", mode: "primary" },
      { name: "plan", mode: "subagent" },
      { name: "zeta", mode: "primary" },
    ];
    expect(
      resolveFeedbackTarget({
        agents,
        sessionModel: required(HOST.sessionModel),
      })?.agent
    ).toBe("alpha");
  });
});

describe("agentVariantRule boundaries", () => {
  test("1.1.49 to 1.1.53 apply the agent's variant on its own model without checking the model offers it", () => {
    for (const version of ["1.1.49", "1.1.53"]) {
      expect(agentVariantRule(version)).toBe("agent-model-unchecked");
      const target = resolveFeedbackTarget({
        namedAgent: "reviewer",
        agents: HOST.agents,
        hostVersion: version,
        // the model offers nothing
        modelVariants: () => [],
      });
      expect(target?.variant).toBe("max");
    }
    expect(agentVariantRule("1.1.48")).toBe("none");
    expect(agentVariantRule("1.1.54")).toBe("offered");
  });
});

describe("CommandMessageAgents", () => {
  // Failure caught: the handlers' view of a retargeted command message losing
  // the agent the user ran the command on, or the record leaking onto other
  // messages, or growing without bound.
  test("reports retargeted user messages under the agent they were built with", () => {
    const agents = new CommandMessageAgents();
    agents.record("msg_2", "plan", "build");
    // not retargeted: nothing to restore
    agents.record("msg_3", "build", "build");
    const response = {
      data: [
        { info: { id: "msg_1", role: "user", agent: "build" } },
        { info: { id: "msg_2", role: "user", agent: "build" } },
        { info: { id: "msg_2", role: "assistant", agent: "build" } },
        { info: { id: "msg_3", role: "user", agent: "build" } },
      ],
    };
    const { data } = objectValue(agents.restore(response));
    if (!Array.isArray(data)) {
      throw new TypeError("Expected messages");
    }
    expect(
      data.map((entry: unknown) => objectValue(objectValue(entry).info).agent)
    ).toEqual(["build", "plan", "build", "build"]);
    // the host's response is not mutated
    expect(required(response.data[1]).info.agent).toBe("build");
  });

  test("forgets the oldest record past its bound", () => {
    const agents = new CommandMessageAgents(2);
    agents.record("a", "plan", "build");
    agents.record("b", "plan", "build");
    agents.record("c", "plan", "build");
    expect([
      agents.originalOf("a"),
      agents.originalOf("b"),
      agents.originalOf("c"),
    ]).toEqual([undefined, "plan", "plan"]);
  });
});
