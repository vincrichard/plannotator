import { describe, expect, test } from "bun:test";

import type { CommentAskAIHandler } from "@plannotator/ui/components/comment-popover";

import { buildContextualAIHandlers } from "./review-state-context";

const onAskAIForComment: CommentAskAIHandler = () => {};

const onAskAIForDescription: CommentAskAIHandler = () => {};

describe("buildContextualAIHandlers", () => {
  const handlers = { onAskAIForDescription, onAskAIForComment };

  test("omits contextual Ask AI actions when AI is unavailable", () => {
    expect(buildContextualAIHandlers(false, handlers)).toEqual({});
  });

  test("provides contextual Ask AI actions when AI is available", () => {
    expect(buildContextualAIHandlers(true, handlers)).toEqual(handlers);
  });
});
