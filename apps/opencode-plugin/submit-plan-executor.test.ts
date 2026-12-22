import { afterEach, describe, expect, mock, test } from "bun:test";
import { existsSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { DEFAULT_PLAN_ANSWERED_PROMPT } from "@plannotator/shared/prompts";

import { getPlanBackingPath } from "./plan-edits";
import { executeSubmitPlan } from "./submit-plan-executor";
import { runInOrder, rejection } from "./test-utils";
import { normalizeWorkflowOptions } from "./workflow";

const originalDataDir = process.env.PLANNOTATOR_DATA_DIR;
const tempDirs: string[] = [];

afterEach(() => {
  if (originalDataDir === undefined) {
    delete process.env.PLANNOTATOR_DATA_DIR;
  } else {
    process.env.PLANNOTATOR_DATA_DIR = originalDataDir;
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const prepareDataDir = (): void => {
  const dir = mkdtempSync(path.join(tmpdir(), "plannotator-submit-plan-"));
  tempDirs.push(dir);
  process.env.PLANNOTATOR_DATA_DIR = dir;
};

const run = async (answersOnly?: boolean) =>
  await executeSubmitPlan(
    {
      edits: [{ start: 1, content: "# Plan\n\nShip it" }],
      invokingAgent: "plan",
      sessionId: "session-answers",
      directory: "/workspace/example",
      workflowOptions: normalizeWorkflowOptions(undefined),
    },
    {
      reviewPlan: async () =>
        await Promise.resolve({
          approved: false,
          feedback: "## Answers to your questions",
          ...(answersOnly === undefined ? {} : { answersOnly }),
        }),
      resolveTargetAgent: async () => {},
      sendApprovalHandoff: async () => {},
    }
  );

describe("executeSubmitPlan", () => {
  test("supports hosts without cancellation signals", async () => {
    prepareDataDir();
    const reviewPlan = mock(
      async () =>
        await Promise.resolve({
          approved: false,
          feedback: "Add tests",
        })
    );

    const result = await executeSubmitPlan(
      {
        edits: [{ start: 1, content: "# Plan\n\nShip it" }],
        invokingAgent: "plan",
        sessionId: "session-1",
        directory: "/workspace/example",
        workflowOptions: normalizeWorkflowOptions(undefined),
      },
      {
        reviewPlan,
        resolveTargetAgent: async () => {},
        sendApprovalHandoff: async () => {},
      }
    );

    const backingPath = getPlanBackingPath("example");
    expect(readFileSync(backingPath, "utf-8")).toBe("# Plan\n\nShip it");
    expect(result).toContain("Add tests");
    expect(result).toContain("1| # Plan\n2| \n3| Ship it");
    expect(reviewPlan).toHaveBeenCalledTimes(1);
    expect(reviewPlan).toHaveBeenCalledWith({
      planContent: "# Plan\n\nShip it",
      abortSignal: undefined,
    });
  });

  test("an answers-only deny uses the plan.answered prompt, not the denied one", async () => {
    // What regresses: the agent is told its plan "was not approved" when the
    // reviewer only answered its questions.
    prepareDataDir();

    const answered = await run(true);
    const answeredOpening = DEFAULT_PLAN_ANSWERED_PROMPT.slice(
      0,
      DEFAULT_PLAN_ANSWERED_PROMPT.indexOf("\n")
    );
    expect(answered.startsWith(answeredOpening)).toBe(true);
    expect(answered).not.toContain("YOUR PLAN WAS NOT APPROVED");
    expect(answered).toContain("submit_plan");
    expect(answered).toContain("## Answers to your questions");
    // The line-numbered plan still follows, for the targeted-edit resubmit.
    expect(answered).toContain("1| # Plan");

    await runInOrder([undefined, false], async (flag) => {
      const denied = await run(flag);
      expect(denied.startsWith("YOUR PLAN WAS NOT APPROVED.")).toBe(true);
    });
  });

  test("cleans up approved plans and sends implementation handoff", async () => {
    prepareDataDir();
    const sendApprovalHandoff = mock(async () => {});

    const result = await executeSubmitPlan(
      {
        edits: [{ start: 1, content: "# Approved" }],
        invokingAgent: "plan",
        sessionId: "session-2",
        abortSignal: new AbortController().signal,
        directory: "/workspace/example",
        workflowOptions: normalizeWorkflowOptions(undefined),
      },
      {
        reviewPlan: async () =>
          await Promise.resolve({ approved: true, agentSwitch: "build" }),
        resolveTargetAgent: async () => await Promise.resolve("build"),
        sendApprovalHandoff,
      }
    );

    expect(existsSync(getPlanBackingPath("example"))).toBe(false);
    expect(sendApprovalHandoff).toHaveBeenCalledWith({
      sessionId: "session-2",
      targetAgent: "build",
      text: "Proceed with implementation",
    });
    expect(result).toBe("Plan approved!");
  });

  test("preserves backing state when review startup fails", async () => {
    prepareDataDir();

    const result = await executeSubmitPlan(
      {
        edits: [{ start: 1, content: "# Retry later" }],
        invokingAgent: "plan",
        sessionId: "session-3",
        abortSignal: new AbortController().signal,
        directory: "/workspace/example",
        workflowOptions: normalizeWorkflowOptions(undefined),
      },
      {
        reviewPlan: async () =>
          await Promise.reject(new Error("browser unavailable")),
        resolveTargetAgent: async () => {},
        sendApprovalHandoff: async () => {},
      }
    );

    expect(result).toBe(
      "[Plannotator] Failed to open plan review: browser unavailable"
    );
    expect(readFileSync(getPlanBackingPath("example"), "utf-8")).toBe(
      "# Retry later"
    );
  });

  test("rethrows the host abort reason instead of formatting it as startup failure", async () => {
    prepareDataDir();
    const controller = new AbortController();
    const reason = new DOMException("Cancelled by OpenCode", "AbortError");

    const execution = executeSubmitPlan(
      {
        edits: [{ start: 1, content: "# Cancelled" }],
        invokingAgent: "plan",
        sessionId: "session-4",
        abortSignal: controller.signal,
        directory: "/workspace/example",
        workflowOptions: normalizeWorkflowOptions(undefined),
      },
      {
        reviewPlan: async () => {
          controller.abort(reason);
          return await Promise.reject(reason);
        },
        resolveTargetAgent: async () => {},
        sendApprovalHandoff: async () => {},
      }
    );

    expect(await rejection(execution)).toBe(reason);
  });
});
