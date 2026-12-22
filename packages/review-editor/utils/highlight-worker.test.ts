import { expect, test } from "bun:test";

import type { WorkerRequest } from "@pierre/diffs/worker";

import { expectRecord } from "../testing/helpers";
import { ReviewHighlightWorker } from "./highlight-worker";

const fixture = () => {
  const sent: WorkerRequest[][] = [];
  const stopped: number[] = [];
  const replies: string[] = [];
  let parked = false;
  const pool = new ReviewHighlightWorker(
    () => {
      const messages: WorkerRequest[] = [];
      const index = sent.push(messages) - 1;
      const worker = Object.assign(new EventTarget(), {
        terminate() {
          stopped.push(index);
        },
        postMessage(request: WorkerRequest) {
          messages.push(request);
          // Simulate a synchronous regexp that never returns.
          if (
            request.type === "file" &&
            request.file.name === "slow.ts" &&
            request.file.lang !== "text"
          ) {
            return;
          }
          queueMicrotask(() => {
            worker.dispatchEvent(
              new MessageEvent("message", {
                data: {
                  id: request.id,
                  type: "success",
                  requestType: request.type,
                },
              })
            );
          });
        },
      });
      return worker;
    },
    () => parked,
    15,
    50
  );
  pool.addEventListener("message", (event) => {
    if (!(event instanceof MessageEvent)) {
      throw new TypeError("Expected message");
    }
    const data = expectRecord(event.data);
    replies.push(`${String(data.type)}-${String(data.id)}`);
  });
  const send = async (request: WorkerRequest) => {
    const { promise, resolve: accept } = Promise.withResolvers<undefined>();
    const resolve = () => {
      accept(undefined);
    };
    const receive = (event: Event) => {
      if (
        !(event instanceof MessageEvent) ||
        expectRecord(event.data).id !== request.id
      ) {
        return;
      }
      pool.removeEventListener("message", receive);
      resolve();
    };
    pool.addEventListener("message", receive);
    pool.postMessage(request, []);
    await promise;
  };
  const start = async () => {
    await send({
      type: "initialize",
      id: "init",
      resolvedThemes: [],
      preferredHighlighter: "shiki-js",
      renderOptions: {
        theme: "pierre-light",
        useTokenTransformer: true,
        lineDiffType: "word",
        maxLineDiffLength: 1000,
        tokenizeMaxLineLength: 1000,
      },
    });
  };
  return {
    pool,
    sent,
    stopped,
    start,
    send,
    replies,
    park(value: boolean) {
      parked = value;
    },
  };
};

test("a stalled highlighter falls back once, recovers its grammar and delivers queued work in order", async () => {
  const f = fixture();
  try {
    await f.start();
    const file = {
      name: "slow.ts",
      contents: "export const original = 1;",
      lang: "typescript" as const,
    };
    const slow = f.send({
      type: "file",
      id: "one",
      file,
      resolvedLanguages: [{ name: "typescript", data: [] }],
    });
    const theme = f.send({
      type: "set-render-options",
      id: "theme",
      resolvedThemes: [],
      renderOptions: {
        theme: "pierre-dark",
        useTokenTransformer: true,
        lineDiffType: "word",
        maxLineDiffLength: 1000,
        tokenizeMaxLineLength: 1000,
      },
    });
    await Promise.all([slow, theme]);
    await f.send({
      type: "file",
      id: "two",
      file: { name: "ok.ts", contents: "let n = 2;" },
    });
    expect(f.stopped).toEqual([0]);
    expect(f.replies).toEqual([
      "success-init",
      "success-one",
      "success-theme",
      "success-two",
    ]);
    expect(f.sent[1]?.[0]).toMatchObject({
      type: "initialize",
      resolvedLanguages: [{ name: "typescript" }],
    });
    expect(f.sent[1]?.[1]).toMatchObject({
      type: "file",
      file: { lang: "text", contents: file.contents },
    });
    expect(file.lang).toBe("typescript");
    expect(f.sent[1]?.[3]).toMatchObject({
      type: "file",
      file: { name: "ok.ts" },
    });
  } finally {
    f.pool.terminate();
  }
});

test("parked reviews stop their worker and resume pending code without spending the render timeout", async () => {
  const f = fixture();
  try {
    await f.start();
    f.park(true);
    const pending = f.send({
      type: "file",
      id: "paused",
      file: { name: "shown.go", contents: "package main", lang: "go" },
    });
    expect(f.stopped).toEqual([0]);
    expect(f.sent[0]).toHaveLength(1);
    f.park(false);
    await pending;
    expect(f.replies).toEqual(["success-init", "success-paused"]);
    expect(f.sent[1]?.[1]).toMatchObject({
      type: "file",
      file: { lang: "go" },
    });
    await Bun.sleep(100);
    expect(f.stopped).toEqual([0, 1]);
    await f.send({
      type: "file",
      id: "after-idle",
      file: { name: "another.go", contents: "package main" },
    });
    expect(f.replies.at(-1)).toBe("success-after-idle");
  } finally {
    f.pool.terminate();
  }
});
