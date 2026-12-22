import { afterEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { createTestEnvironment } from "../../tests/helpers/environment";
import { closeServer, occupyConsecutivePorts } from "../../tests/helpers/ports";
import { runCliPlanReview } from "./cli-bridge";
import { rejection, required } from "./test-utils";
import { hasText } from "./values";

const envKeys = [
  "PLANNOTATOR_BIN",
  "PLANNOTATOR_PORT",
  "PLANNOTATOR_REMOTE",
  "PLANNOTATOR_SKIP_BROWSER_OPEN",
  "PLANNOTATOR_TEST_CLI_MODE",
] as const;
const environment = createTestEnvironment(
  envKeys,
  "plannotator-opencode-cli-cancel-"
);
const fixturePath = fileURLToPath(
  new URL("fixtures/test-plan-cli.ts", import.meta.url)
);

afterEach(() => {
  environment.restore();
});

const prepareCliEnvironment = async (): Promise<number> => {
  environment.reset();
  const { start, servers } = await occupyConsecutivePorts(1);
  await closeServer(required(servers[0]));
  process.env.PLANNOTATOR_BIN = fixturePath;
  process.env.PLANNOTATOR_PORT = String(start);
  process.env.PLANNOTATOR_REMOTE = "0";
  process.env.PLANNOTATOR_SKIP_BROWSER_OPEN = "1";
  return start;
};

const readyClient = (): {
  client: { app: { log: (entry: { message: string }) => void } };
  ready: Promise<string>;
} => {
  const { promise: ready, resolve: resolveReady } =
    Promise.withResolvers<string>();
  return {
    client: {
      app: {
        log: (entry) => {
          const url = /http:\/\/localhost:\d+/u.exec(entry.message)?.[0];
          if (hasText(url)) {
            resolveReady(url);
          }
        },
      },
    },
    ready,
  };
};

const waitWithTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<T> => {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = Promise.withResolvers<T>();
    timeoutId = setTimeout(() => {
      timeout.reject(new Error("Timed out waiting for CLI fixture"));
    }, timeoutMs);
    return await Promise.race([promise, timeout.promise]);
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
};

const expectRejectedWith = async (
  promise: Promise<unknown>,
  expected: unknown
): Promise<void> => {
  try {
    await promise;
    throw new Error("Expected promise to reject");
  } catch (error) {
    expect(error).toBe(expected);
  }
};

const expectPortReusable = async (port: number): Promise<void> => {
  const replacement = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch: () => new Response("reused"),
  });
  await replacement.stop(true);
};

describe("OpenCode CLI plan-review lifetime", () => {
  test("cancellation terminates the CLI child before returning", async () => {
    const port = await prepareCliEnvironment();
    const observed = readyClient();
    const controller = new AbortController();
    const review = runCliPlanReview({
      client: observed.client,
      planContent: "# CLI cancellation",
      timeoutSeconds: null,
      abortSignal: controller.signal,
    });

    expect(await waitWithTimeout(observed.ready, 3000)).toBe(
      `http://localhost:${port}`
    );
    const abortReason = new DOMException("Cancelled by OpenCode", "AbortError");
    controller.abort(abortReason);
    await expectRejectedWith(review, abortReason);
    await expectPortReusable(port);
  });

  test("a CLI failure after binding still cleans up bridge resources", async () => {
    const port = await prepareCliEnvironment();
    process.env.PLANNOTATOR_TEST_CLI_MODE = "fail-after-ready";
    const review = runCliPlanReview({
      client: { app: { log: () => {} } },
      planContent: "# CLI failure",
      timeoutSeconds: null,
      abortSignal: new AbortController().signal,
    });

    expect(String(await rejection(review))).toContain(
      "fixture failed after binding"
    );
    await expectPortReusable(port);
  });
});
