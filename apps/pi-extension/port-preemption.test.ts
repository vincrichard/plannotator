import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

import { normalizeSource } from "../../tests/helpers/source-text.ts";
import { startServerWithSelfPreemption } from "./plannotator-browser.ts";
import { settled } from "./test-support.ts";

const portInUse = () => new Error("Port 19432 in use after 5 retries");

// #1159: a fixed-port (remote mode) session whose tab was closed without a
// decision keeps its server listening in this long-lived pi process, so the
// next command's bind fails with "Port N in use after 5 retries". Starting a
// server self-preempts: on a port-in-use failure it stops every tracked
// browser session and retries once. These tests drive the injectable
// stopPrevious seam (the default consults the module's live session registry)
// so they stay hermetic and ordering-independent from the registry-backed
// tests in plannotator-browser.test.ts.
describe("startServerWithSelfPreemption", () => {
  test("passes through a successful start without touching tracked sessions", async () => {
    let stops = 0;
    const result = await startServerWithSelfPreemption(
      async () => await Promise.resolve("ok"),
      () => {
        stops += 1;
        return true;
      }
    );
    expect(result).toBe("ok");
    expect(stops).toBe(0);
  });

  test("stops tracked sessions and retries once on port-in-use", async () => {
    let stops = 0;
    let attempts = 0;
    const result = await startServerWithSelfPreemption(
      async () => {
        attempts += 1;
        if (attempts === 1) {
          throw portInUse();
        }
        return await Promise.resolve("second");
      },
      () => {
        stops += 1;
        return true;
      }
    );
    expect(result).toBe("second");
    expect(attempts).toBe(2);
    expect(stops).toBe(1);
  });

  test("rethrows port-in-use after a single attempt when no session is tracked", async () => {
    let attempts = 0;
    expect(
      await settled(
        startServerWithSelfPreemption(
          async () => {
            attempts += 1;
            return await Promise.reject(portInUse());
          },
          () => false
        )
      )
    ).toThrow("Port 19432 in use after 5 retries");
    expect(attempts).toBe(1);
  });

  test("also preempts on explicit-range exhaustion", async () => {
    let stops = 0;
    let attempts = 0;
    const result = await startServerWithSelfPreemption(
      async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("Port selection 19432-19442 exhausted");
        }
        return await Promise.resolve("second");
      },
      () => {
        stops += 1;
        return true;
      }
    );
    expect(result).toBe("second");
    expect(stops).toBe(1);
  });

  test("rethrows non-port errors without stopping tracked sessions", async () => {
    let stops = 0;
    expect(
      await settled(
        startServerWithSelfPreemption(
          async () => await Promise.reject(new Error("File not found")),
          () => {
            stops += 1;
            return true;
          }
        )
      )
    ).toThrow("File not found");
    expect(stops).toBe(0);
  });

  test("rethrows the second failure when the port is held by another process", async () => {
    let attempts = 0;
    expect(
      await settled(
        startServerWithSelfPreemption(
          async () => {
            attempts += 1;
            return await Promise.reject(portInUse());
          },
          () => true
        )
      )
    ).toThrow("Port 19432 in use after 5 retries");
    expect(attempts).toBe(2);
  });
});

// Every fixed-port server start in plannotator-browser.ts must go through the
// self-preemption wrapper; an unwrapped call site would wedge that surface
// forever once a session is abandoned (#1159). Source scan pins all four.
describe("self-preemption call sites", () => {
  test("all four server starts in plannotator-browser.ts are wrapped", () => {
    const src = normalizeSource(
      readFileSync(
        path.join(import.meta.dir, "plannotator-browser.ts"),
        "utf-8"
      )
    );
    const count = (needle: string) =>
      src.split(normalizeSource(needle)).length - 1;
    expect(
      count(
        "await startServerWithSelfPreemption(async () => await startPlanReviewServer("
      )
    ).toBe(2);
    expect(
      count(
        "await startServerWithSelfPreemption(async () => await startReviewServer("
      )
    ).toBe(1);
    expect(
      count(
        "await startServerWithSelfPreemption(async () => await startAnnotateServer("
      )
    ).toBe(1);
  });
});

// The Node servers must also drain browser keep-alive sockets on stop so a
// stopped session's connections die immediately instead of at the browser's
// whim (parity with Bun's server.stop(), which closes idle connections).
describe("pi server stop() drains connections", () => {
  const serverFiles = [
    "server-annotate.ts",
    "server-plan.ts",
    "server-review.ts",
  ];

  for (const file of serverFiles) {
    test(`${file} calls closeAllConnections after close`, () => {
      const src = readFileSync(
        path.join(import.meta.dir, "server", file),
        "utf-8"
      );
      const closeIdx = src.indexOf("server.close();");
      const drainIdx = src.indexOf("server.closeAllConnections?.();");
      expect(closeIdx).toBeGreaterThan(-1);
      expect(drainIdx).toBeGreaterThan(closeIdx);
    });
  }
});
