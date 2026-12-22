/**
 * DOM-gated (DOM_TESTS=1) tests for the opt-in runtime install controller.
 * Registered in .github/workflows/test.yml's UI seam-contract + DOM step.
 */
import { afterEach, describe, expect, test } from "bun:test";

import type { CallFlowInstallStatus } from "@plannotator/shared/call-flow-types";
import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import {
  repeatWhile,
  requestUrl,
  stubFetchFn,
  must,
  act,
} from "../testing/helpers";
import { useCallFlowInstall } from "./use-call-flow-install";

const hasDom = typeof document !== "undefined";
const originalFetch = globalThis.fetch;
let host: HTMLDivElement | null = null;
let root: Root | null = null;

const Harness = ({ onInstalled }: { onInstalled: () => Promise<void> }) => {
  const install = useCallFlowInstall(onInstalled, 10);
  return (
    <div>
      <span data-state>{install.status.state}</span>
      <span data-stage>
        {install.status.state === "running" ? install.status.stage : ""}
      </span>
      <span data-error>
        {install.status.state === "error" ? install.status.error : ""}
      </span>
      <button
        type="button"
        onClick={() => {
          install.start();
        }}
      >
        Install
      </button>
    </div>
  );
};

const render = async (onInstalled: () => unknown) => {
  if (!host) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  await act(async () => {
    must(root).render(
      <Harness
        onInstalled={async () => {
          await onInstalled();
        }}
      />
    );
    await Promise.resolve();
  });
};

const clickInstall = async () => {
  await act(async () => {
    host?.querySelector<HTMLButtonElement>("button")?.click();
    await Promise.resolve();
  });
};

const waitForState = async (state: string) => {
  const ready = () =>
    host?.querySelector("[data-state]")?.textContent === state;
  await repeatWhile(
    300,
    () => !ready(),
    async () => {
      await act(async () => {
        await Bun.sleep(5);
      });
    }
  );
  if (ready()) {
    return;
  }
  throw new Error(`Timed out waiting for install state ${state}`);
};

const jsonResponse = (
  payload: CallFlowInstallStatus | { error: string },
  status = 200
): Response =>
  Response.json(payload, {
    status,
    headers: { "content-type": "application/json" },
  });

afterEach(async () => {
  globalThis.fetch = originalFetch;
  if (root) {
    await act(() => root?.unmount());
  }
  root = null;
  host?.remove();
  host = null;
});

describe("useCallFlowInstall", () => {
  test.skipIf(!hasDom)(
    "starts one install, polls only while running, and fires onInstalled on done",
    async () => {
      const requests: { url: string; method: string }[] = [];
      let statusPayload: CallFlowInstallStatus = {
        state: "running",
        stage: "downloading",
        languageIds: ["javascript-typescript"],
      };
      globalThis.fetch = stubFetchFn((input, init) => {
        const url = requestUrl(input);
        requests.push({ url, method: init?.method ?? "GET" });
        if (url.includes("/api/call-flow/install-status")) {
          return jsonResponse(statusPayload);
        }
        return jsonResponse({
          state: "running",
          stage: "downloading",
          languageIds: ["javascript-typescript"],
        });
      });

      let installedCalls = 0;
      await render(() => {
        installedCalls += 1;
      });
      expect(host?.querySelector("[data-state]")?.textContent).toBe("idle");
      // Idle never polls.
      await act(async () => {
        await Bun.sleep(40);
      });
      expect(requests).toHaveLength(0);

      await clickInstall();
      expect(
        requests.filter((request) => request.method === "POST")
      ).toHaveLength(1);
      expect(host?.querySelector("[data-state]")?.textContent).toBe("running");

      // Polling reflects server-side stage progress.
      statusPayload = {
        state: "running",
        stage: "building",
        languageIds: ["javascript-typescript"],
      };
      await repeatWhile(
        300,
        () => host?.querySelector("[data-stage]")?.textContent !== "building",
        async () => {
          await act(async () => {
            await Bun.sleep(5);
          });
        }
      );
      expect(host?.querySelector("[data-stage]")?.textContent).toBe("building");

      statusPayload = { state: "done", languageIds: ["javascript-typescript"] };
      await waitForState("done");
      expect(installedCalls).toBe(1);

      // Polling stops once done: no further status requests arrive.
      const requestsAtDone = requests.length;
      await act(async () => {
        await Bun.sleep(50);
      });
      expect(requests.length).toBe(requestsAtDone);
      expect(installedCalls).toBe(1);
      // The whole flow issued exactly one install POST.
      expect(
        requests.filter((request) => request.method === "POST")
      ).toHaveLength(1);
    }
  );

  test.skipIf(!hasDom)(
    "surfaces a failed start as error and retries with a fresh POST",
    async () => {
      let posts = 0;
      globalThis.fetch = stubFetchFn((input, init) => {
        if ((init?.method ?? "GET") === "POST") {
          posts += 1;
          if (posts === 1) {
            return jsonResponse({
              state: "error",
              error:
                "Call flow requires Node.js 22 or newer, which was not found on PATH.",
              reason: "node-unavailable",
            });
          }
          return jsonResponse({
            state: "done",
            languageIds: ["javascript-typescript"],
          });
        }
        return jsonResponse({
          state: "done",
          languageIds: ["javascript-typescript"],
        });
      });

      let installedCalls = 0;
      await render(() => {
        installedCalls += 1;
      });
      await clickInstall();
      await waitForState("error");
      expect(host?.querySelector("[data-error]")?.textContent).toContain(
        "Node.js 22 or newer"
      );
      expect(installedCalls).toBe(0);

      await clickInstall();
      await waitForState("done");
      expect(posts).toBe(2);
      expect(installedCalls).toBe(1);
    }
  );

  test.skipIf(!hasDom)(
    "retries the read-only advert handoff after a transient failure",
    async () => {
      globalThis.fetch = stubFetchFn(() =>
        jsonResponse({ state: "done", languageIds: ["python"] })
      );
      let reconciliations = 0;
      await render(() => {
        reconciliations += 1;
        if (reconciliations < 3) {
          throw new Error("transient refresh failure");
        }
      });
      await clickInstall();
      await waitForState("done");
      await repeatWhile(
        100,
        () => reconciliations < 3,
        async () => {
          await act(async () => {
            await Bun.sleep(5);
          });
        }
      );
      expect(reconciliations).toBe(3);
    }
  );

  test.skipIf(!hasDom)(
    "stops reconciliation after ten failures and exposes a quiet retry state",
    async () => {
      globalThis.fetch = stubFetchFn(() =>
        jsonResponse({ state: "done", languageIds: ["python"] })
      );
      let reconciliations = 0;
      await render(() => {
        reconciliations += 1;
        throw new Error("store remains incomplete");
      });
      await clickInstall();
      await waitForState("error");
      expect(reconciliations).toBe(10);
      expect(host?.querySelector("[data-error]")?.textContent).toContain(
        "could not be refreshed"
      );
      await act(async () => {
        await Bun.sleep(30);
      });
      expect(reconciliations).toBe(10);
    }
  );

  test.skipIf(!hasDom)(
    "keeps polling after a transient non-2xx status response",
    async () => {
      let polls = 0;
      globalThis.fetch = stubFetchFn((input, init) => {
        if ((init?.method ?? "GET") === "POST") {
          return jsonResponse({
            state: "running",
            stage: "downloading",
            languageIds: ["python"],
          });
        }
        if (requestUrl(input).includes("/api/call-flow/install-status")) {
          polls += 1;
          if (polls === 1) {
            return jsonResponse({ error: "temporary status failure" }, 500);
          }
          return jsonResponse({ state: "done", languageIds: ["python"] });
        }
        return jsonResponse({ state: "done", languageIds: ["python"] });
      });
      let installedCalls = 0;
      await render(() => {
        installedCalls += 1;
      });
      await clickInstall();
      await waitForState("done");
      expect(polls).toBeGreaterThanOrEqual(2);
      expect(installedCalls).toBe(1);
    }
  );
});
