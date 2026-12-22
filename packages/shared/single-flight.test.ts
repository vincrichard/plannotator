import { describe, expect, test } from "bun:test";

import { SingleFlight, fromCallback } from "./single-flight";
import { rethrown } from "./testing/helpers";

describe("SingleFlight", () => {
  test("shares concurrent work for the same key without caching the result", async () => {
    const singleFlight = new SingleFlight<number>();
    let resolve: ((value: number) => void) | undefined;
    let calls = 0;
    const operation = async () => {
      calls += 1;
      return await fromCallback<number>((done) => {
        resolve = done;
      });
    };

    const first = singleFlight.run("snapshot-1", operation);
    const second = singleFlight.run("snapshot-1", operation);
    expect(calls).toBe(1);
    resolve?.(42);
    expect(await Promise.all([first, second])).toEqual([42, 42]);

    expect(
      await singleFlight.run("snapshot-1", async () => await Promise.resolve(7))
    ).toBe(7);
    expect(calls).toBe(1);
  });

  test("starts a different key independently and does not clear newer work", async () => {
    const singleFlight = new SingleFlight<string>();
    let resolveOld: ((value: string) => void) | undefined;
    let resolveNew: ((value: string) => void) | undefined;

    const oldWork = singleFlight.run(
      "old",
      async () =>
        await fromCallback((done) => {
          resolveOld = done;
        })
    );
    const newWork = singleFlight.run(
      "new",
      async () =>
        await fromCallback((done) => {
          resolveNew = done;
        })
    );
    const joinedNewWork = singleFlight.run(
      "new",
      async () => await Promise.resolve("unexpected")
    );

    resolveOld?.("old result");
    expect(await oldWork).toBe("old result");
    resolveNew?.("new result");
    expect(await Promise.all([newWork, joinedNewWork])).toEqual([
      "new result",
      "new result",
    ]);
  });

  test("retries after rejection or explicit clearing", async () => {
    const singleFlight = new SingleFlight<string>();
    expect(
      await rethrown(
        singleFlight.run(
          "snapshot",
          async () => await Promise.reject(new Error("failed"))
        )
      )
    ).toThrow("failed");
    expect(
      await singleFlight.run(
        "snapshot",
        async () => await Promise.resolve("retried")
      )
    ).toBe("retried");

    let resolve: ((value: string) => void) | undefined;
    const oldWork = singleFlight.run(
      "snapshot",
      async () =>
        await fromCallback((done) => {
          resolve = done;
        })
    );
    singleFlight.clear();
    expect(
      await singleFlight.run(
        "snapshot",
        async () => await Promise.resolve("replacement")
      )
    ).toBe("replacement");
    resolve?.("old result");
    expect(await oldWork).toBe("old result");
  });
});
