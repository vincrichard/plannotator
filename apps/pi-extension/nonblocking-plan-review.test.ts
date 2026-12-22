import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
/**
 * Non-blocking Pi plan review: plannotator_submit_plan returns once the
 * review is open, and the reviewer's decision arrives later as a session
 * message. Driven through the real extension with a fake review session.
 *
 * What regresses if this fails:
 *  - the tool blocks again until the reviewer decides (Ask this session and
 *    ordinary chat stall for the whole review);
 *  - the agent gains write access before approval (planning restrictions
 *    lifted on submit instead of on approval);
 *  - an approval / deny / answers-only decision never reaches the agent, or
 *    reaches it with the wrong prompt;
 *  - a revision submitted while the review is open opens a second tab
 *    instead of updating the open one;
 *  - leaving plan mode leaves the review open, and its decision later yanks
 *    the session back into execution.
 */
import { setTimeout as delay } from "node:timers/promises";

import { attempts, inOrder, fromCallback } from "./generated/ai/types.ts";
import plannotator from "./index.ts";
import type { PlannotatorExtensionDeps } from "./index.ts";
import type { PlanReviewDecision } from "./plannotator-browser.ts";
import { at, asExtensionApi } from "./test-support.ts";
import { required } from "./values.ts";

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const makeTempDir = (prefix: string): string => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

interface FakeReview {
  plan: string;
  decide: (result: PlanReviewDecision) => void;
  stopped: boolean;
  pushes: string[];
  decided: boolean;
  /** The server accepted a decision and is still recording it (updatePlan refuses). */
  claimed: boolean;
}

/** What a tool answers, as far as these tests read it. */
interface ToolResult {
  content?: { type: string; text: string }[];
  details?: Record<string, unknown>;
  terminate?: boolean;
}

/** What an event handler may answer, as far as these tests read it. */
interface HandlerResult {
  message?: { content?: string };
  block?: boolean;
}

type Handler = (
  event: unknown,
  ctx: unknown
) => Promise<HandlerResult | undefined>;

const createHarness = (cwd: string) => {
  const tools = new Map<
    string,
    { execute: (...args: unknown[]) => Promise<ToolResult> }
  >();
  const commands = new Map<
    string,
    { handler: (args: string, ctx: unknown) => Promise<void> }
  >();
  const handlers = new Map<string, Handler[]>();
  const entries: { type: string; data: unknown }[] = [];
  const sentUserMessages: { text: string; options: unknown }[] = [];
  const reviews: FakeReview[] = [];
  const state = { activeTools: ["read", "bash", "edit", "write"] };

  const pi = {
    events: { on: () => {}, emit: () => {} },
    on: (event: string, handler: Handler) => {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
    registerFlag: () => {},
    registerShortcut: () => {},
    registerCommand: (
      name: string,
      command: { handler: (args: string, ctx: unknown) => Promise<void> }
    ) => commands.set(name, command),
    registerTool: (tool: {
      name: string;
      execute: (...args: unknown[]) => Promise<ToolResult>;
    }) => tools.set(tool.name, tool),
    getFlag: () => true,
    getActiveTools: () => [...state.activeTools],
    setActiveTools: (next: string[]) => {
      state.activeTools = [...next];
    },
    getThinkingLevel: () => "medium",
    setThinkingLevel: () => {},
    setModel: async () => await Promise.resolve(true),
    getCommands: () => [],
    appendEntry: (type: string, data: unknown) => entries.push({ type, data }),
    sendMessage: () => {},
    sendUserMessage: (text: string, options: unknown) =>
      sentUserMessages.push({ text, options }),
  };

  const ctx = {
    cwd,
    hasUI: true,
    mode: "tui",
    isProjectTrusted: () => true,
    isIdle: () => true,
    hasPendingMessages: () => false,
    abort: () => {},
    model: undefined,
    modelRegistry: { find: () => {} },
    sessionManager: {
      getBranch: () => [],
      getEntries: () => [],
      getSessionId: () => "test-session",
      getSessionFile: () => null,
      getSessionName: () => {},
    },
    ui: {
      notify: () => {},
      setStatus: () => {},
      setWidget: () => {},
      theme: {
        fg: (_color: string, text: string) => text,
        strikethrough: (text: string) => text,
      },
    },
  };

  const startPlanReview: NonNullable<
    PlannotatorExtensionDeps["startPlanReview"]
  > = async (_ctx, planContent) => {
    let resolve!: (result: PlanReviewDecision) => void;
    let reject!: (err: Error) => void;
    const decision = fromCallback<PlanReviewDecision>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const review: FakeReview = {
      plan: planContent,
      stopped: false,
      pushes: [],
      decided: false,
      claimed: false,
      decide: (result) => {
        review.decided = true;
        resolve(result);
      },
    };
    reviews.push(review);
    return await Promise.resolve({
      url: `http://localhost:${4000 + reviews.length}`,
      reviewId: `review-${reviews.length}`,
      waitForDecision: async () => await decision,
      onDecision: () => () => {},
      stop: () => {
        if (review.stopped) {
          return;
        }
        review.stopped = true;
        const err = new Error("Plannotator browser session was stopped.");
        err.name = "PlannotatorBrowserSessionStopped";
        reject(err);
      },
      updatePlan: (plan: string) => {
        if (review.decided || review.claimed || review.stopped) {
          return null;
        }
        if (plan === review.plan) {
          return {
            revision: review.pushes.length,
            version: review.pushes.length + 1,
            unchanged: true,
          };
        }
        review.plan = plan;
        review.pushes.push(plan);
        return {
          revision: review.pushes.length,
          version: review.pushes.length + 1,
          unchanged: false,
        };
      },
    });
  };

  const lastPhase = () => {
    const persisted = entries.filter((entry) => entry.type === "plannotator");
    return at(persisted.at(-1)?.data, "phase");
  };

  return {
    ctx,
    reviews,
    entries,
    sentUserMessages,
    lastPhase,
    async start() {
      void plannotator(asExtensionApi(pi), {
        startPlanReview,
        hasPlanBrowserHtml: () => true,
      });
      for await (const handler of inOrder(
        handlers.get("session_start") ?? []
      )) {
        await handler({ reason: "startup" }, ctx);
      }
    },
    async submit(filePath: string) {
      return await required(tools.get("plannotator_submit_plan")).execute(
        "call-1",
        { filePath },
        undefined,
        undefined,
        ctx
      );
    },
    async markDone(step: number) {
      return await required(tools.get("plannotator_mark_done")).execute(
        "call-2",
        { step },
        undefined,
        undefined,
        ctx
      );
    },
    async beforeAgentStart() {
      const results = [];
      for await (const handler of inOrder(
        handlers.get("before_agent_start") ?? []
      )) {
        results.push(await handler({}, ctx));
      }
      return results;
    },
    async writeAttempt(filePath: string): Promise<HandlerResult | undefined> {
      for await (const handler of inOrder(handlers.get("tool_call") ?? [])) {
        const result = await handler(
          { toolName: "write", input: { path: filePath } },
          ctx
        );
        if (result !== undefined) {
          return result;
        }
      }
      return undefined;
    },
    async togglePlanMode() {
      await required(commands.get("plannotator-plan-mode")).handler("", ctx);
    },
    async settle(until: () => boolean) {
      for await (const _attempt of attempts(
        (index) => index < 50 && !until()
      )) {
        await delay(5);
      }
    },
  };
};

const PLAN = "# Plan\n\n- [ ] Implement the change\n";

const plannedSession = async () => {
  const cwd = makeTempDir("plannotator-nonblocking-");
  writeFileSync(path.join(cwd, "PLAN.md"), PLAN);
  const harness = createHarness(cwd);
  await harness.start();
  return { cwd, harness };
};

describe("non-blocking plan review", () => {
  test("submit returns while the review is open and planning restrictions stay on", async () => {
    const { harness } = await plannedSession();
    const result = await harness.submit("PLAN.md");

    expect(result.details).toMatchObject({ approved: false, pending: true });
    expect(result.terminate).toBe(true);
    expect(harness.reviews).toHaveLength(1);
    expect(harness.sentUserMessages).toEqual([]);
    expect(harness.lastPhase()).toBe("planning");
    const nextResult = await harness.writeAttempt("src/app.ts");
    expect(nextResult?.block).toBe(true);
  });

  test("approval arrives as a message that starts execution", async () => {
    const { harness } = await plannedSession();
    await harness.submit("PLAN.md");

    required(harness.reviews[0]).decide({ approved: true });
    await harness.settle(() => harness.sentUserMessages.length > 0);

    expect(harness.sentUserMessages).toHaveLength(1);
    expect(required(harness.sentUserMessages[0]).text).toContain(
      "Plan approved"
    );
    expect(required(harness.sentUserMessages[0]).text).toContain("PLAN.md");
    expect(required(harness.sentUserMessages[0]).options).toEqual({
      deliverAs: "followUp",
    });
    expect(harness.lastPhase()).toBe("executing");
    expect(harness.entries).toContainEqual({
      type: "plannotator-execute",
      data: { lastSubmittedPath: "PLAN.md", approvedPlan: PLAN },
    });
    // The file still holds the approved text: no unreviewed-edit warning.
    expect(required(harness.sentUserMessages[0]).text).not.toContain(
      "has changed since the reviewer saw it"
    );
    expect(await harness.writeAttempt("src/app.ts")).toBeUndefined();
  });

  test("a deny arrives as the denied prompt and keeps planning; an answers-only deny uses the answered prompt", async () => {
    const { harness } = await plannedSession();
    await harness.submit("PLAN.md");
    required(harness.reviews[0]).decide({
      approved: false,
      feedback: "Split step one.",
    });
    await harness.settle(() => harness.sentUserMessages.length > 0);

    expect(required(harness.sentUserMessages[0]).text).toContain(
      "NOT APPROVED"
    );
    expect(required(harness.sentUserMessages[0]).text).toContain(
      "Split step one."
    );
    expect(harness.lastPhase()).toBe("planning");

    // The resubmission opens a new review: the first one is decided.
    await harness.submit("PLAN.md");
    expect(harness.reviews).toHaveLength(2);
    required(harness.reviews[1]).decide({
      approved: false,
      feedback: "## Answers",
      answersOnly: true,
    });
    await harness.settle(() => harness.sentUserMessages.length > 1);
    expect(required(harness.sentUserMessages[1]).text).toContain(
      "answered the questions"
    );
    expect(required(harness.sentUserMessages[1]).text).not.toContain(
      "NOT APPROVED"
    );
  });

  test("a revision while the review is open updates that review instead of opening another", async () => {
    const { cwd, harness } = await plannedSession();
    await harness.submit("PLAN.md");
    const revised = `${PLAN}- [ ] Add a test\n`;
    writeFileSync(path.join(cwd, "PLAN.md"), revised);

    const result = await harness.submit("PLAN.md");
    expect(result.details).toMatchObject({ pending: true, revised: true });
    expect(harness.reviews).toHaveLength(1);
    expect(required(harness.reviews[0]).pushes).toEqual([revised]);

    // The approval executes the revised checklist.
    required(harness.reviews[0]).decide({ approved: true });
    await harness.settle(() => harness.sentUserMessages.length > 0);
    expect(required(harness.sentUserMessages[0]).text).toContain(
      "plannotator_mark_done"
    );
    expect(harness.lastPhase()).toBe("executing");
  });

  test("a revision submitted while a decision is being recorded keeps that decision", async () => {
    const { cwd, harness } = await plannedSession();
    await harness.submit("PLAN.md");
    // The reviewer denied; the server is still recording it (note integrations).
    required(harness.reviews[0]).claimed = true;
    writeFileSync(path.join(cwd, "PLAN.md"), `${PLAN}- [ ] Add a test\n`);

    const result = await harness.submit("PLAN.md");
    expect(result.details).toMatchObject({
      pending: true,
      decisionInFlight: true,
    });
    expect(result.terminate).toBe(true);
    // No second review, and the first one is not stopped (that would drop the deny).
    expect(harness.reviews).toHaveLength(1);
    expect(required(harness.reviews[0]).stopped).toBe(false);

    required(harness.reviews[0]).decide({
      approved: false,
      feedback: "Split step one.",
    });
    await harness.settle(() => harness.sentUserMessages.length > 0);
    expect(required(harness.sentUserMessages[0]).text).toContain(
      "Split step one."
    );
    expect(harness.lastPhase()).toBe("planning");
  });

  test("approval carries the approved text; unreviewed file edits are flagged and never executed", async () => {
    const { cwd, harness } = await plannedSession();
    await harness.submit("PLAN.md");
    // The agent edits the file after submitting; the reviewer approves the
    // version on screen (the server names it on the decision).
    const unreviewed = `${PLAN}- [ ] Drop the production database\n`;
    writeFileSync(path.join(cwd, "PLAN.md"), unreviewed);
    required(harness.reviews[0]).decide({ approved: true, plan: PLAN });
    await harness.settle(() => harness.sentUserMessages.length > 0);

    const message = required(harness.sentUserMessages[0]).text;
    expect(message).toContain("## Approved plan");
    expect(message).toContain("- [ ] Implement the change");
    expect(message).toContain("PLAN.md has changed since the reviewer saw it");
    expect(message).not.toContain("Drop the production database");
    expect(harness.entries).toContainEqual({
      type: "plannotator-execute",
      data: { lastSubmittedPath: "PLAN.md", approvedPlan: PLAN },
    });

    // The execution turn's framing lists the approved steps, not the file's.
    const nextResult = await harness.beforeAgentStart();
    const framing = nextResult
      .map((result) => result?.message?.content ?? "")
      .join("\n");
    expect(framing).toContain("Implement the change");
    expect(framing).not.toContain("Drop the production database");

    // Progress is never written onto the unreviewed file's boxes.
    const done = await harness.markDone(1);
    expect(done.details).toMatchObject({ completed: true, step: 1 });
    expect(readFileSync(path.join(cwd, "PLAN.md"), "utf-8")).toBe(unreviewed);
  });

  test("approval falls back to the open review's text when the decision names none", async () => {
    const { harness } = await plannedSession();
    await harness.submit("PLAN.md");
    required(harness.reviews[0]).decide({ approved: true });
    await harness.settle(() => harness.sentUserMessages.length > 0);
    expect(required(harness.sentUserMessages[0]).text).toContain(
      "- [ ] Implement the change"
    );
    // Progress persists into the file while it still holds the approved checklist.
    await harness.markDone(1);
    expect(
      readFileSync(path.join(harness.ctx.cwd, "PLAN.md"), "utf-8")
    ).toContain("- [x] Implement the change");
  });

  test("leaving plan mode closes the open review and its decision is dropped", async () => {
    const { harness } = await plannedSession();
    await harness.submit("PLAN.md");

    await harness.togglePlanMode();
    expect(required(harness.reviews[0]).stopped).toBe(true);
    expect(harness.lastPhase()).toBe("idle");

    required(harness.reviews[0]).decide({ approved: true });
    await delay(30);
    expect(harness.sentUserMessages).toEqual([]);
    expect(harness.lastPhase()).toBe("idle");
  });
});
