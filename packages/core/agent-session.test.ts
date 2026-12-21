import { expect, test } from "bun:test";

import { turnSessionId } from "./agent-session";

const outer = "11111111-1111-4111-8111-111111111111";
const inner = "22222222-2222-4222-8222-222222222222";

test("last-turn capture follows the innermost launching agent", () => {
  expect(
    turnSessionId({
      ANTIGRAVITY_CONVERSATION_ID: inner,
      CLAUDE_CODE_SESSION_ID: outer,
    })
  ).toBe(inner);
  expect(turnSessionId({ CODEX_THREAD_ID: outer })).toBe(outer);
  // OpenCode ids are not UUIDs, so an OpenCode launch inside Claude must not borrow Claude's session.
  expect(
    turnSessionId({
      OPENCODE_SESSION_ID: "ses_abc",
      CLAUDE_CODE_SESSION_ID: outer,
    })
  ).toBeUndefined();
  expect(
    turnSessionId({
      PLANNOTATOR_DISCUSSION_SESSION_ID: inner,
      CODEX_THREAD_ID: outer,
    })
  ).toBe(inner);
  expect(
    turnSessionId({ ANTIGRAVITY_CONVERSATION_ID: "--last" })
  ).toBeUndefined();
});
