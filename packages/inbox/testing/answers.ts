/** The real Inbox's answers, read back as the tests look at them. */
import type {
  InboxListRow,
  InboxListSection,
  InboxMessageWire,
  InboxQuestion,
} from "@plannotator/core/inbox-types";

import {
  isObject,
  isText,
  listOf,
  nullable,
  optional,
  shapeOf,
} from "./helpers";
import { askJson } from "./inbox-process";

const isQuestion = (value: unknown): value is InboxQuestion =>
  isObject(value) &&
  isText(value.key) &&
  isText(value.prompt) &&
  isText(value.state);

const isMessage = (value: unknown): value is InboxMessageWire =>
  isObject(value) &&
  isText(value.id) &&
  isText(value.body) &&
  isObject(value.author) &&
  optional(listOf(isQuestion))(value.questions);

const isRow = (value: unknown): value is InboxListRow =>
  isObject(value) && isText(value.thread_id) && isObject(value.project);

const isSection = (value: unknown): value is InboxListSection =>
  isObject(value) && isText(value.id) && listOf(isRow)(value.threads);

interface ServedThread {
  resolved_at: string | null;
  messages: InboxMessageWire[];
}

/** A thread as the server has it now. */
export const readThread = async (
  port: number,
  threadId: string
): Promise<ServedThread> => {
  const { thread } = await askJson(
    port,
    `/api/inbox/threads/${threadId}`,
    shapeOf<{ thread: ServedThread }>({
      thread: shapeOf<ServedThread>({
        resolved_at: nullable(isText),
        messages: listOf(isMessage),
      }),
    })
  );
  return thread;
};

/** The section of the server's list a thread is in now. */
export const sectionOnServer = async (
  port: number,
  threadId: string
): Promise<string | undefined> => {
  const { sections } = await askJson(
    port,
    "/api/inbox/threads",
    shapeOf<{ sections: InboxListSection[] }>({ sections: listOf(isSection) })
  );
  return sections.find((s) => s.threads.some((t) => t.thread_id === threadId))
    ?.id;
};
