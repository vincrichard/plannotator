import * as z from "zod";

import { attempts, inOrder } from "./required";
import type { T3Rpc } from "./t3-client";

const projectsPage = z.object({
  projects: z.array(z.object({ id: z.string(), workspaceRoot: z.string() })),
  nextCursor: z.number().nullable(),
});
const threadsPage = z.object({
  threads: z.array(z.object({ threadId: z.string() })),
  nextCursor: z.number().nullable(),
});
const activityPage = z.object({
  thread: z.object({
    threadId: z.string(),
    projectId: z.string(),
    worktreePath: z.string().nullable(),
    archived: z.boolean(),
  }),
  items: z.array(
    z.object({
      itemId: z.string(),
      sourceThreadId: z.string(),
      visibility: z.string(),
      status: z.string(),
    })
  ),
});

export interface HookThread {
  thread: string;
  cwd: string;
}

/** T3 preserves Claude's native tool-use ID in the public activity item ID. */
export const claudeToolItemId = (toolId: string): string => {
  if (!/^toolu_[A-Za-z0-9_-]+$/u.test(toolId) || toolId.length > 256) {
    throw new Error("Invalid Claude tool-call identity.");
  }
  return `turn-item:provider:claudeAgent:native-item:${encodeURIComponent(toolId)}`;
};

const checkOwner = async (
  rpc: T3Rpc,
  project: z.infer<typeof projectsPage>["projects"][number],
  candidate: { threadId: string },
  itemId: string,
  signal?: AbortSignal
): Promise<HookThread | undefined> => {
  let raw: unknown;
  try {
    raw = await rpc.call(
      "t3_thread_read",
      {
        threadId: candidate.threadId,
        view: "activity",
        itemId,
        limit: 1,
      },
      signal
    );
  } catch (error) {
    if (signal?.aborted === true) {
      throw error;
    }
    return undefined;
  }
  const activity = activityPage.parse(raw);
  if (
    activity.thread.threadId !== candidate.threadId ||
    activity.thread.projectId !== project.id ||
    activity.thread.archived
  ) {
    return undefined;
  }
  const ownsCall = activity.items.some(
    (item) =>
      item.itemId === itemId &&
      item.sourceThreadId === candidate.threadId &&
      item.visibility === "local" &&
      item.status === "running"
  );
  if (ownsCall) {
    return {
      thread: candidate.threadId,
      cwd: activity.thread.worktreePath ?? project.workspaceRoot,
    };
  }
  return undefined;
};
export const findHookThread = async (
  rpc: T3Rpc,
  toolId: string,
  signal?: AbortSignal
): Promise<HookThread | undefined> => {
  const itemId = claudeToolItemId(toolId);
  const matches: HookThread[] = [];
  let projectCursor: number | undefined;
  for await (const projectPages of attempts((index) => index < 100)) {
    const projects = projectsPage.parse(
      await rpc.call(
        "t3_project_list",
        {
          limit: 100,
          ...(projectCursor === undefined ? {} : { cursor: projectCursor }),
        },
        signal
      )
    );
    for await (const project of inOrder(projects.projects)) {
      let threadCursor: number | undefined;
      for await (const threadPages of attempts((index) => index < 100)) {
        const threads = threadsPage.parse(
          await rpc.call(
            "t3_thread_list",
            {
              projectId: project.id,
              statuses: [
                "running",
                "waiting",
                "starting",
                "preparing",
                "queued",
              ],
              includeSubagents: true,
              limit: 100,
              ...(threadCursor === undefined ? {} : { cursor: threadCursor }),
            },
            signal
          )
        );
        for await (const candidate of inOrder(threads.threads)) {
          const match = await checkOwner(
            rpc,
            project,
            candidate,
            itemId,
            signal
          );
          if (match) {
            matches.push(match);
          }
        }
        if (threads.nextCursor === null) {
          break;
        }
        if (threads.nextCursor === threadCursor || threadPages === 99) {
          throw new Error("T3 thread discovery did not settle.");
        }
        threadCursor = threads.nextCursor;
      }
    }
    if (projects.nextCursor === null) {
      break;
    }
    if (projects.nextCursor === projectCursor || projectPages === 99) {
      throw new Error("T3 project discovery did not settle.");
    }
    projectCursor = projects.nextCursor;
  }
  if (matches.length > 1) {
    throw new Error(
      "More than one T3 conversation owns this tool call; automatic connection was refused."
    );
  }
  return matches[0];
};
