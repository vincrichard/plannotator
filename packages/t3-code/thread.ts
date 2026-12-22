import * as z from "zod";

import { attempts } from "./required";
import type { T3Rpc } from "./t3-client";

const timelineItem = z.looseObject({
  position: z.number().int().nonnegative(),
  itemId: z.string(),
  messageId: z.string().nullable(),
  runId: z.string().nullable(),
  sourceThreadId: z.string(),
  type: z.string(),
  visibility: z.enum(["local", "inherited", "synthetic"]).optional(),
  status: z.string(),
  text: z.string().nullable(),
  textTruncated: z.boolean(),
  nextTextOffset: z.number().nullable().optional(),
});

const threadRead = z.object({
  thread: z.looseObject({
    threadId: z.string(),
    projectId: z.string(),
    status: z.string(),
    activeRunId: z.string().nullable(),
    latestRunId: z.string().nullable(),
    itemCount: z.number().int().nonnegative(),
    worktreePath: z.string().nullable(),
    archived: z.boolean(),
    pendingRequestCount: z.number(),
  }),
  recentRuns: z.array(
    z.looseObject({
      runId: z.string(),
      status: z.string(),
      startedAt: z.string().nullable(),
    })
  ),
  items: z.array(timelineItem),
  nextPosition: z.number().nullable(),
  hasMore: z.boolean(),
});

export const sentMessage = z.object({
  threadId: z.string(),
  messageId: z.string(),
  runId: z.string(),
  status: z.string(),
  delivery: z.enum(["started", "queued", "steered", "restarted"]),
});

export type T3ThreadRead = z.infer<typeof threadRead>;
export type T3TimelineItem = z.infer<typeof timelineItem>;
export type T3SentMessage = z.infer<typeof sentMessage>;
export const validateThreadId = (id: string) => {
  if (
    !id.trim() ||
    id.length > 256 ||
    /(?:\s|[^\u0020-\u{10FFFF}])/u.test(id)
  ) {
    throw new Error("An explicit T3 thread ID is required.");
  }
};
export class T3Thread {
  readonly id: string;
  readonly rpc: T3Rpc;
  constructor(rpc: T3Rpc, id: string) {
    this.id = id;
    this.rpc = rpc;
    validateThreadId(id);
  }

  async read(
    args: Record<string, unknown> = {},
    signal?: AbortSignal
  ): Promise<T3ThreadRead> {
    const result = threadRead.parse(
      await this.rpc.call(
        "t3_thread_read",
        {
          view: "messages",
          limit: 100,
          runLimit: 50,
          maxCharsPerItem: 50_000,
          ...args,
          threadId: this.id,
        },
        signal
      )
    );
    if (result.thread.threadId !== this.id) {
      throw new Error(
        "T3 returned a different thread; the connection was refused."
      );
    }
    return result;
  }

  async send(
    text: string,
    requestId: string,
    signal?: AbortSignal
  ): Promise<T3SentMessage> {
    if (!text.trim() || text.length > 120_000) {
      throw new Error("T3 messages must contain 1–120,000 characters.");
    }
    const result = sentMessage.parse(
      await this.rpc.call(
        "t3_thread_send",
        {
          threadId: this.id,
          message: text,
          mode: "queue",
          clientRequestId: requestId,
        },
        signal
      )
    );
    if (
      result.threadId !== this.id ||
      result.delivery === "steered" ||
      result.delivery === "restarted"
    ) {
      throw new Error("T3 did not queue the message into the selected thread.");
    }
    return result;
  }

  async runStatus(runId: string, signal?: AbortSignal): Promise<string> {
    const result = z
      .object({
        threadId: z.string(),
        runId: z.string().nullable(),
        status: z.string(),
      })
      .parse(
        await this.rpc.call(
          "t3_thread_wait",
          { threadId: this.id, runId, timeoutMs: 0 },
          signal
        )
      );
    if (result.threadId !== this.id || result.runId !== runId) {
      throw new Error("T3 returned a different question run.");
    }
    return result.status;
  }

  async itemsAfter(
    position: number | undefined,
    signal?: AbortSignal
  ): Promise<T3ThreadRead> {
    let page = await this.read(
      position === undefined ? {} : { afterPosition: position },
      signal
    );
    const result = { ...page, items: [...page.items] };
    for await (const count of attempts(() => page.hasMore)) {
      if (count >= 100 || page.nextPosition === null) {
        throw new Error("T3 timeline pagination did not settle.");
      }
      const cursor = page.nextPosition;
      page = await this.read({ afterPosition: cursor }, signal);
      if (page.hasMore && page.nextPosition === cursor) {
        throw new Error("T3 timeline cursor did not advance.");
      }
      result.items.push(...page.items);
    }
    return result;
  }

  async fullText(item: T3TimelineItem, signal?: AbortSignal): Promise<string> {
    let text = item.text ?? "";
    let current = item;
    for await (const _attempt of attempts(() => current.textTruncated)) {
      if (
        current.nextTextOffset === null ||
        current.nextTextOffset === undefined ||
        text.length > 2_000_000
      ) {
        throw new Error("T3 answer exceeds the supported read limit.");
      }
      const offset = current.nextTextOffset;
      const page = await this.read(
        { itemId: item.itemId, textOffset: offset },
        signal
      );
      const next = page.items.find((part) => part.itemId === item.itemId);
      if (
        !next ||
        (next.textTruncated &&
          (next.nextTextOffset === null ||
            next.nextTextOffset === undefined ||
            next.nextTextOffset <= offset))
      ) {
        throw new Error("T3 truncated answer cursor did not advance.");
      }
      text += next.text ?? "";
      current = next;
    }
    return text;
  }
}
