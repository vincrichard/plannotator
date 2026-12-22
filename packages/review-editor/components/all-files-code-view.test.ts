import { describe, expect, mock, test } from "bun:test";

import type { AIChatEntry } from "../hooks/use-ai-chat";

void mock.module("../worker-pool", () => ({
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));

const { projectFileAIMarkers } = await import("./all-files-code-view");

const makeMessage = (
  id: string,
  filePath: string,
  overrides: Partial<Omit<AIChatEntry["question"], "lineStart" | "lineEnd">> & {
    lineStart?: number | undefined;
    lineEnd?: number | undefined;
  } = {}
): AIChatEntry => {
  const { lineStart, lineEnd, ...rest } = overrides;
  const hasLineStart = "lineStart" in overrides;
  const hasLineEnd = "lineEnd" in overrides;
  return {
    question: {
      id,
      prompt:
        "Explain why this deliberately long line-scoped question changed.",
      filePath,
      ...(() => {
        if (hasLineStart) {
          if (lineStart === undefined) {
            return {};
          }

          return { lineStart };
        }

        return { lineStart: 3 };
      })(),
      ...(() => {
        if (hasLineEnd) {
          if (lineEnd === undefined) {
            return {};
          }

          return { lineEnd };
        }

        return { lineEnd: 5 };
      })(),
      side: "new",
      createdAt: 1,
      ...rest,
    },
    response: {
      questionId: id,
      text: "Because the behavior changed.",
      isStreaming: false,
      createdAt: 2,
    },
  };
};

describe("projectFileAIMarkers", () => {
  test("projects only line-scoped messages for the requested file", () => {
    const target = makeMessage("target", "src/target.ts");
    const otherFile = makeMessage("other", "src/other.ts");
    const fileScoped = makeMessage("file-scope", "src/target.ts", {
      lineStart: undefined,
      lineEnd: undefined,
    });

    expect(
      projectFileAIMarkers([target, otherFile, fileScoped], "src/target.ts")
    ).toEqual([
      {
        side: "additions",
        lineNumber: 5,
        metadata: {
          annotationId: "target",
          type: "comment",
          kind: "ai-marker",
          questionId: "target",
          promptPreview: "Explain why this deliberately long line-...",
          hasResponse: true,
          isStreaming: false,
        },
      },
    ]);
  });
});
