import { afterEach, describe, expect, test } from "bun:test";

import { normalizeGoalSetupBundle } from "@plannotator/shared/goal-setup";

import { FAVICON_PNG_BYTES } from "../core/favicon";
import { startGoalSetupServer } from "./goal-setup";
import type { GoalSetupServerResult } from "./goal-setup";
import { defined, rows, fields } from "./test-values";

let server: GoalSetupServerResult | null = null;

afterEach(() => {
  server?.stop();
  server = null;
});

describe("goal setup server", () => {
  test("serves interview bundle and resolves submitted answers", async () => {
    const bundle = normalizeGoalSetupBundle({
      stage: "interview",
      title: "Goal setup",
      questions: [{ id: "scope", prompt: "Scope?" }],
    });

    server = await startGoalSetupServer({
      bundle,
      htmlContent: "<html></html>",
      origin: "claude-code",
    });

    const plan = await fetch(`${server.url}/api/goal-setup`).then(async (res) =>
      fields(await res.json())
    );
    expect(plan.mode).toBe("goal-setup");
    expect(defined(rows(fields(plan.goalSetup).questions)[0]).id).toBe("scope");

    const faviconResponse = await fetch(`${server.url}/favicon.png`);
    expect(faviconResponse.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await faviconResponse.arrayBuffer())).toEqual(
      FAVICON_PNG_BYTES
    );

    const decision = server.waitForDecision();
    const submitted = await fetch(`${server.url}/api/goal-setup/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        answers: [
          {
            questionId: "scope",
            selectedOptionIds: [],
            customAnswer: "",
            answer: "UI, server, and skill text.",
            completed: true,
          },
        ],
      }),
    }).then(async (res) => fields(await res.json()));

    expect(submitted.ok).toBe(true);
    const result = await decision;
    expect(result.result?.stage).toBe("interview");
    if (result.result?.stage !== "interview") {
      throw new Error("expected interview");
    }
    expect(defined(result.result.answers[0]).answer).toBe(
      "UI, server, and skill text."
    );
  });
});
