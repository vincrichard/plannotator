/**
 * Seam test: AITransport override (setAITransport / resetAITransport).
 *
 * Contract:
 *  - After setAITransport(fake), useAIChat.ask() routes the session + query
 *    calls through the fake transport — NOT through /api/ai/*.
 *  - resetAITransport() restores the default.
 *
 * Requires DOM — runs under bun test (preloaded via bunfig.toml).
 *
 * IMPORTANT: function references are captured at module-load time (top-level)
 * so they remain valid even when configure.test.ts's mock.module() replaces
 * the module exports later during test execution.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { setTimeout as delay } from "node:timers/promises";

import type { AIContext } from "@plannotator/core";
import { requireRecord } from "@plannotator/core/project";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { requestUrl, stubFetch, must } from "../test-setup/assert";
import * as useAIChatModule from "./use-ai-chat";
import type { AITransport } from "./use-ai-chat";

// Capture real function references at import time.
const { setAITransport } = useAIChatModule;
const { resetAITransport } = useAIChatModule;
const { useAIChat } = useAIChatModule;

const hasDom = typeof document !== "undefined";

afterEach(() => {
  resetAITransport();
  if (hasDom) {
    document.body.innerHTML = "";
  }
});

type HookResult = ReturnType<typeof useAIChat>;

const Harness = ({
  resultRef,
  context,
}: {
  resultRef: { current: HookResult | null };
  context: AIContext | null;
}) => {
  const result = useAIChat({ context });
  React.useLayoutEffect(() => {
    resultRef.current = result;
  });
  return null;
};

const TEST_CONTEXT: AIContext = {
  mode: "plan-review",
  plan: { plan: "Test plan content" },
};

const makeSseResponse = (textDelta: string): Response => {
  const body = `data: {"type":"text_delta","delta":"${textDelta}"}\ndata: [DONE]\n\n`;
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
};

const makeAbortableSseResponse = (signal: AbortSignal): Response =>
  new Response(
    new ReadableStream({
      start(controller) {
        signal.addEventListener(
          "abort",
          () => {
            controller.error(new DOMException("aborted", "AbortError"));
          },
          { once: true }
        );
      },
    }),
    {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    }
  );

const mountHook = async (
  context: AIContext | null
): Promise<{
  result: { readonly current: HookResult };
  unmount: () => Promise<void>;
}> => {
  const host = document.createElement("div");
  document.body.append(host);
  const resultRef: { current: HookResult | null } = { current: null };
  const root = createRoot(host);
  await actAndFlush(() => {
    root.render(<Harness resultRef={resultRef} context={context} />);
  });
  return {
    result: {
      get current(): HookResult {
        return must(resultRef.current, "useAIChat result");
      },
    },
    unmount: async () => {
      await actAndFlush(() => {
        root.unmount();
      });
      host.remove();
    },
  };
};

const expectResetAbortsActiveTurn = async (
  resetKind: "session" | "thread"
): Promise<void> => {
  const abortBodies: unknown[] = [];
  const { promise: queryStarted, resolve: complete } =
    Promise.withResolvers<undefined>();
  const resolveQueryStarted = () => {
    complete(undefined);
  };

  const fakeTransport: AITransport = {
    session: async () =>
      await Promise.resolve(
        Response.json(
          { sessionId: "fake-session-reset" },
          {
            status: 200,
          }
        )
      ),
    query: async (_body, signal) => {
      resolveQueryStarted();
      return await Promise.resolve(makeAbortableSseResponse(signal));
    },
    abort: async (body) => {
      abortBodies.push(body);
      await Promise.resolve();
    },
    permission: () => {},
  };

  setAITransport(fakeTransport);

  const session = await mountHook(TEST_CONTEXT);
  let askPromise: Promise<void> = Promise.resolve();

  await actAndFlush(() => {
    askPromise = session.result.current.ask({ prompt: "slow question" });
  });
  await queryStarted;

  await actAndFlush(() => {
    if (resetKind === "session") {
      session.result.current.resetSession();
    } else {
      session.result.current.resetThread();
    }
  });

  await act(async () => {
    await delay(0);
  });
  await askPromise;

  expect(abortBodies).toEqual([{ sessionId: "fake-session-reset" }]);

  await session.unmount();
};

describe("AITransport seam", () => {
  test.skipIf(!hasDom)(
    "fake session + query are called when useAIChat.ask() is invoked",
    async () => {
      const sessionBodies: unknown[] = [];
      const queryBodies: unknown[] = [];

      const fakeTransport: AITransport = {
        session: async (body, _signal) => {
          sessionBodies.push(body);
          return await Promise.resolve(
            Response.json(
              { sessionId: "fake-session-001" },
              {
                status: 200,
              }
            )
          );
        },
        query: async (body, _signal) => {
          queryBodies.push(body);
          return await Promise.resolve(makeSseResponse("hello"));
        },
        abort: async () => {},
        permission: () => {},
      };

      setAITransport(fakeTransport);

      const session = await mountHook(TEST_CONTEXT);

      await act(async () => {
        await session.result.current.ask({
          prompt: "What is this plan about?",
        });
      });

      // Allow SSE reader to drain
      await act(async () => {
        await delay(50);
      });

      expect(sessionBodies.length).toBeGreaterThanOrEqual(1);
      expect(queryBodies.length).toBeGreaterThanOrEqual(1);
      const qb = requireRecord(queryBodies[0]);
      expect(qb.sessionId).toBe("fake-session-001");

      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "resetAITransport restores the default (does not call the fake)",
    async () => {
      const fakeCalls: string[] = [];
      const fake: AITransport = {
        session: async () => {
          fakeCalls.push("session");
          return await Promise.resolve(new Response("{}", { status: 200 }));
        },
        query: async () => {
          fakeCalls.push("query");
          return await Promise.resolve(new Response("", { status: 200 }));
        },
        abort: async () => {
          fakeCalls.push("abort");
          await Promise.resolve();
        },
        permission: () => {
          fakeCalls.push("permission");
        },
      };

      setAITransport(fake);
      resetAITransport();

      // After reset, the default transport issues a real fetch to /api/ai/session.
      const fetchCalls: string[] = [];
      const realFetch = globalThis.fetch;
      globalThis.fetch = stubFetch(async (input: RequestInfo | URL) => {
        fetchCalls.push(requestUrl(input));
        return await Promise.resolve(
          Response.json(
            { sessionId: "real-session" },
            {
              status: 200,
            }
          )
        );
      });

      const session = await mountHook(TEST_CONTEXT);

      await actAndFlush(() => {
        // Fire-and-forget: we just want to trigger the session creation path.
        session.result.current.ask({ prompt: "test" }).catch(() => {});
      });

      // Give the async session call a tick to fire.
      await act(async () => {
        await delay(50);
      });

      globalThis.fetch = realFetch;

      // Fake was NOT called; the default made a fetch to /api/ai/session.
      expect(fakeCalls).toHaveLength(0);
      expect(fetchCalls.some((u) => u.includes("/api/ai/session"))).toBe(true);

      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "resetSession aborts the active server turn",
    async () => {
      await expectResetAbortsActiveTurn("session");
    }
  );

  test.skipIf(!hasDom)(
    "resetThread aborts the active server turn",
    async () => {
      await expectResetAbortsActiveTurn("thread");
    }
  );
});
