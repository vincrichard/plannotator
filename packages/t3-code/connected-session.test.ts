import { expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { simpleShellCommandWords } from "@plannotator/shared/plannotator-tool";
import * as z from "zod";

import { T3Credentials } from "./auth";
import { daemonDirectory, daemonStatus } from "./daemon";
import type { AdapterOptions } from "./daemon";
import { claudeToolItemId } from "./hook-routing";
import { rejection, required, hasValue, attempts, inOrder } from "./required";
import { pause } from "./t3-client";
import type { T3TimelineItem } from "./t3-client";

const { join, resolve } = nodePath;

const eventually = async (
  check: () => boolean | Promise<boolean>,
  timeout = 15_000
): Promise<void> => {
  const deadline = Date.now() + timeout;
  for await (const _attempt of attempts(() => Date.now() < deadline)) {
    if (await check()) {
      return;
    }
    await pause(100);
  }
  throw new Error("The connected-session check did not settle.");
};

test.skipIf(!hasValue(process.env.T3_TEST_EXECUTABLE))(
  "unchanged agent command through the hook, no provider MCP or Inbox, detached Ask and recoverable decisions",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "plannotator-t3-connected-"));
    const project = join(root, "project");
    mkdirSync(project);
    Bun.spawnSync(["git", "init", "-q"], { cwd: project });
    writeFileSync(
      join(project, "notes.md"),
      "# Connected session\n\nReview this sentence.\n"
    );
    const dataDir = join(root, "data");
    const calls: { name: string; args: Record<string, unknown> }[] = [];
    const messages = new Map<string, T3TimelineItem[]>();
    const receipts = new Map<string, Record<string, unknown>>();
    const toolResult = (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      const thread = String(args.threadId);
      const items = messages.get(thread) ?? [];
      let output: Record<string, unknown>;
      if (name === "t3_project_read") {
        output = { workspaceRoot: project };
      } else if (name === "t3_project_list") {
        output = {
          projects: [{ id: "project", workspaceRoot: project }],
          nextCursor: null,
        };
      } else if (name === "t3_thread_list") {
        output = {
          threads: [{ threadId: "thread-b" }, { threadId: "thread-a" }],
          nextCursor: null,
        };
      } else if (name === "t3_thread_send") {
        expect(args.mode).toBe("queue");
        const key = `${thread}:${String(args.clientRequestId)}`;
        if (!receipts.has(key)) {
          const run = `run-${items.length}`;
          const message = `message-${items.length}`;
          const position = items.length;
          const base = {
            sourceThreadId: thread,
            visibility: "local" as const,
            runId: run,
            status: "completed",
            textTruncated: false,
          };
          items.push(
            {
              ...base,
              position,
              itemId: `item-${position}`,
              messageId: message,
              type: "user_message",
              text: String(args.message),
            },
            {
              ...base,
              position: position + 1,
              itemId: `item-${position + 1}`,
              messageId: null,
              type: "assistant_message",
              text: "Scripted T3 answer",
            }
          );
          messages.set(thread, items);
          receipts.set(key, {
            threadId: thread,
            runId: run,
            messageId: message,
            status: "queued",
            delivery: "queued",
          });
        }
        output = required(receipts.get(key));
      } else if (name === "t3_thread_wait") {
        output = {
          threadId: thread,
          runId: args.runId,
          status: "completed",
          timedOut: false,
        };
      } else {
        const nativeCall: T3TimelineItem = {
          itemId: claudeToolItemId("toolu_OpeningReview"),
          sourceThreadId: thread,
          visibility: "local",
          type: "command_execution",
          status: "running",
          position: 0,
          messageId: null,
          runId: "native-run",
          text: "$ plannotator annotate notes.md --gate",
          textTruncated: false,
        };
        const routingItems =
          args.view === "activity" &&
          args.itemId === nativeCall.itemId &&
          thread === "thread-a"
            ? [nativeCall]
            : items;
        const filtered = hasValue(args.itemId)
          ? routingItems.filter((item) => item.itemId === args.itemId)
          : items.filter(
              (item) =>
                args.afterPosition === undefined ||
                item.position > Number(args.afterPosition)
            );
        output = {
          thread: {
            threadId: thread,
            projectId: "project",
            status: "idle",
            activeRunId: null,
            latestRunId: items.at(-1)?.runId ?? null,
            worktreePath: null,
            itemCount: items.length,
            archived: false,
            pendingRequestCount: 0,
          },
          recentRuns: [...new Set(items.map((item) => item.runId))].map(
            (runId) => ({
              runId,
              status: "completed",
              startedAt: new Date().toISOString(),
              completedAt: new Date().toISOString(),
            })
          ),
          items: filtered.slice(0, Number(args.limit ?? 100)),
          nextPosition: null,
          hasMore: false,
        };
      }
      return output;
    };
    const t3 = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        if (request.method === "GET") {
          return new Response("Method not allowed", { status: 405 });
        }
        if (request.method === "DELETE") {
          return new Response(null, { status: 200 });
        }
        if (request.headers.get("authorization") !== "Bearer test-access") {
          return new Response("Unauthorized", { status: 401 });
        }
        const rpc = z
          .object({
            id: z.number().optional(),
            method: z.string(),
            params: z
              .object({
                name: z.string().optional(),
                arguments: z.record(z.string(), z.unknown()).optional(),
              })
              .optional(),
          })
          .parse(await request.json());
        if (rpc.id === undefined) {
          return new Response(null, { status: 202 });
        }
        let result: unknown;
        if (rpc.method === "initialize") {
          result = {
            protocolVersion: "2025-11-25",
            capabilities: { tools: {} },
            serverInfo: { name: "scripted-t3", version: "test" },
          };
        } else if (rpc.method === "tools/list") {
          result = {
            tools: [
              "t3_thread_read",
              "t3_project_read",
              "t3_thread_send",
              "t3_thread_wait",
            ].map((name) => ({ name, inputSchema: { type: "object" } })),
          };
        } else {
          const name = required(required(rpc.params).name);
          const args = required(required(rpc.params).arguments);
          const output = toolResult(name, args);
          result = {
            content: [{ type: "text", text: JSON.stringify(output) }],
            structuredContent: output,
          };
        }
        return Response.json({ jsonrpc: "2.0", id: rpc.id, result });
      },
    });
    const cliCommand = [resolve(required(process.env.T3_TEST_EXECUTABLE))];
    const options: AdapterOptions = {
      endpoint: new URL(`http://127.0.0.1:${t3.port}/mcp`),
      dataDir,
      command: cliCommand,
      workerCommand: [...cliCommand, "t3"],
    };
    const store = new T3Credentials(dataDir, options.endpoint);
    store.save({
      endpoint: options.endpoint.href,
      epoch: "test-grant",
      tokens: { access_token: "test-access", token_type: "Bearer" },
    });
    // Workers started here exit 4 s after their last review settles (production: 10 min).
    const childEnv = {
      ...process.env,
      PLANNOTATOR_BROWSER: "/usr/bin/true",
      PLANNOTATOR_GLIMPSE: "0",
      PLANNOTATOR_T3_WORKER_IDLE_MS: "4000",
    };
    const runHook = async (entrypoint: string) => {
      const hook = Bun.spawn([...cliCommand, "t3-hook"], {
        cwd: project,
        env: {
          ...childEnv,
          PLANNOTATOR_DATA_DIR: dataDir,
          CLAUDE_CODE_ENTRYPOINT: entrypoint,
        },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
      await hook.stdin.write(
        JSON.stringify({
          hook_event_name: "PreToolUse",
          tool_name: "Bash",
          tool_use_id: "toolu_OpeningReview",
          session_id: "native-session",
          cwd: project,
          tool_input: {
            command: "plannotator annotate notes.md --gate",
            description: "Open the review",
            timeout: 120_000,
          },
        })
      );
      await hook.stdin.end();
      const [stdout, stderr, code] = await Promise.all([
        new Response(hook.stdout).text(),
        new Response(hook.stderr).text(),
        hook.exited,
      ]);
      return { stdout, stderr, code };
    };
    const cli = async (input: Record<string, unknown>) => {
      const args = [String(input.action)];
      if (typeof input.target === "string") {
        args.push(input.target);
      }
      if (input.action === "close") {
        args.push(String(input.session));
      }
      args.push("--url", options.endpoint.href, "--data-dir", dataDir);
      if (hasValue(input.t3_thread_id)) {
        args.push("--thread", z.string().parse(input.t3_thread_id));
      }
      if (hasValue(input.gate)) {
        args.push("--gate");
      }
      const child = Bun.spawn([...options.command, "t3", ...args], {
        cwd: project,
        env: childEnv,
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      if (code !== 0) {
        throw new Error(stderr);
      }
      return stdout;
    };
    try {
      expect(await rejection(cli({ action: "list" }))).toThrow(
        "--thread is required"
      );
      expect(existsSync(join(dataDir, "inbox"))).toBe(false);
      // An interactive Claude session (not T3's Agent SDK) is answered before T3 is contacted.
      const interactive = await runHook("cli");
      expect(interactive).toEqual({ stdout: "{}\n", stderr: "", code: 0 });
      expect(calls).toHaveLength(0);
      const hook = await runHook("sdk-ts");
      expect(hook.code).toBe(0);
      expect(hook.stderr).toBe("");
      const { hookSpecificOutput: updated } = z
        .object({
          hookSpecificOutput: z.looseObject({
            updatedInput: z.looseObject({ command: z.string() }),
          }),
        })
        .parse(JSON.parse(hook.stdout));
      expect(updated.permissionDecision).toBeUndefined();
      expect(updated.updatedInput.description).toBe("Open the review");
      expect(updated.updatedInput.command).not.toContain("--url");
      expect(updated.updatedInput.command).not.toContain("--thread");
      const launch = Bun.spawn(
        required(simpleShellCommandWords(updated.updatedInput.command)),
        { cwd: project, env: childEnv, stdout: "pipe", stderr: "pipe" }
      );
      const opened = await new Response(launch.stdout).text();
      expect(await new Response(launch.stderr).text()).toBe("");
      expect(await launch.exited).toBe(0);
      const [, id] = required(/Session: (?<id>pn-[0-9a-f]{6})/u.exec(opened));
      const [, url] = required(
        /in Plannotator: (?<url>http:\/\/\S+)/u.exec(opened)
      );
      expect(opened).toContain(join(project, "notes.md"));
      expect(
        await cli({ t3_thread_id: "thread-b", action: "list" })
      ).not.toContain(required(id));
      expect(await cli({ t3_thread_id: "thread-a", action: "list" })).toContain(
        required(id)
      );
      const registry = z
        .object({ port: z.number(), token: z.string() })
        .parse(
          JSON.parse(
            readFileSync(
              join(daemonDirectory(options, "thread-a"), "daemon.json"),
              "utf-8"
            )
          )
        );
      const response1 = await fetch(
        `http://127.0.0.1:${registry.port}/review`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${registry.token}`,
            origin: "https://evil.example",
            "content-type": "application/json",
          },
          body: "{}",
        }
      );
      expect(response1.status).toBe(403);
      await eventually(async () => {
        const response = await fetch(`${url}/api/ai/capabilities`);
        const capability = z
          .object({
            providers: z
              .array(
                z.object({
                  sessionBridge: z
                    .object({ host: z.string(), status: z.string() })
                    .optional(),
                })
              )
              .optional(),
          })
          .parse(await response.json());
        return (
          capability.providers?.some(
            (provider) =>
              provider.sessionBridge?.host === "t3" &&
              provider.sessionBridge.status === "ready"
          ) === true
        );
      });
      const sessionResponse = await fetch(`${url}/api/ai/session`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          context: {
            mode: "annotate",
            annotate: {
              filePath: join(project, "notes.md"),
              markdown: "# Notes",
            },
          },
          providerId: "session-bridge",
        }),
      });
      const created = z
        .object({ sessionId: z.string() })
        .parse(await sessionResponse.json());
      const answer = await fetch(`${url}/api/ai/query`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sessionId: created.sessionId,
          prompt: "Explain this note.",
        }),
      });
      expect(await answer.text()).toContain("Scripted T3 answer");
      // The command has exited. A stopped worker leaves the review alive; the next CLI adopts it.
      await daemonStatus(options, "thread-a", true);
      await eventually(
        async () =>
          !z
            .object({ running: z.boolean() })
            .parse(await daemonStatus(options, "thread-a")).running
      );
      expect(await cli({ t3_thread_id: "thread-a", action: "list" })).toContain(
        required(id)
      );
      const response4 = await fetch(`${url}/api/approve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ feedback: "", annotations: [] }),
      });
      expect(response4.status).toBe(200);
      await eventually(() =>
        (messages.get("thread-a") ?? []).some(
          (item) => item.text?.includes(`(${id}) — Approved.`) === true
        )
      );
      const decision = (messages.get("thread-a") ?? []).find(
        (item) => item.text?.includes(`(${id}) — Approved.`) === true
      );
      expect(decision?.text).toContain(`Target: ${join(project, "notes.md")}`);
      const closeOpened = await cli({
        t3_thread_id: "thread-a",
        action: "annotate",
        target: "notes.md",
      });
      const [, closeId] = required(
        /Session: (?<id>pn-[0-9a-f]{6})/u.exec(closeOpened)
      );
      const [, closeUrl] = required(
        /in Plannotator: (?<url>http:\/\/\S+)/u.exec(closeOpened)
      );
      const response5 = await fetch(`${closeUrl}/api/draft`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          annotations: [
            {
              id: "draft-comment",
              type: "comment",
              text: "Keep this draft",
              originalText: "sentence",
              createdAt: Date.now(),
            },
          ],
          globalAttachments: [],
          draftGeneration: 1,
          ts: Date.now(),
        }),
      });
      expect(response5.status).toBe(200);
      expect(
        await cli({
          t3_thread_id: "thread-a",
          action: "close",
          session: closeId,
        })
      ).toContain("1 unsent comment saved as a draft");
      await pause(1500);
      expect(
        (messages.get("thread-a") ?? []).some(
          (item) => item.text?.includes(`(${closeId})`) === true
        )
      ).toBe(false);
      const reviewOpened = await cli({
        t3_thread_id: "thread-a",
        action: "review",
      });
      const [, reviewId] = required(
        /Session: (?<id>pn-[0-9a-f]{6})/u.exec(reviewOpened)
      );
      const [, reviewUrl] = required(
        /in Plannotator: (?<url>http:\/\/\S+)/u.exec(reviewOpened)
      );
      // Feedback far over T3's 120,000-character message cap: written to the
      // review's feedback.md and named in a short message (it used to retry forever).
      const longFeedback = `T3 code feedback\n${"Consider this line. ".repeat(8000)}`;
      expect(longFeedback.length).toBeGreaterThan(120_000);
      const response6 = await fetch(`${reviewUrl}/api/feedback`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          approved: false,
          feedback: longFeedback,
          annotations: [],
        }),
      });
      expect(response6.status).toBe(200);
      await eventually(() =>
        (messages.get("thread-a") ?? []).some(
          (item) =>
            item.text?.includes(`(${reviewId}) — Changes requested.`) === true
        )
      );
      const reviewDecision = required(
        required(
          (messages.get("thread-a") ?? []).find(
            (item) => item.text?.includes(`(${reviewId})`) === true
          )
        ).text
      );
      expect(reviewDecision.length).toBeLessThan(120_000);
      const [, feedbackFile] = required(
        /Read all of it with the Read tool before you continue: (?<path>\S+feedback\.md)/u.exec(
          reviewDecision
        )
      );
      expect(readFileSync(required(feedbackFile), "utf-8")).toContain(
        "T3 code feedback"
      );
      expect(
        readFileSync(required(feedbackFile), "utf-8").length
      ).toBeGreaterThan(120_000);
      const lastOpened = await cli({
        t3_thread_id: "thread-a",
        action: "last",
      });
      const [, lastId] = required(
        /Session: (?<id>pn-[0-9a-f]{6})/u.exec(lastOpened)
      );
      const [, lastUrl] = required(
        /in Plannotator: (?<url>http:\/\/\S+)/u.exec(lastOpened)
      );
      const lastPlan = await fetch(`${lastUrl}/api/plan`);
      expect(
        z.object({ plan: z.string() }).parse(await lastPlan.json()).plan
      ).toBe("Scripted T3 answer");
      const response9 = await fetch(`${lastUrl}/api/feedback`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          feedback: "Shorten the last reply",
          annotations: [],
        }),
      });
      expect(response9.status).toBe(200);
      await eventually(() =>
        (messages.get("thread-a") ?? []).some(
          (item) =>
            item.text?.includes(`(${lastId})`) === true &&
            item.text.includes("Shorten the last reply")
        )
      );
      expect(existsSync(join(dataDir, "inbox"))).toBe(false);
      expect(messages.get("thread-b") ?? []).toHaveLength(0);
      expect(
        calls.filter(
          (call) =>
            call.name === "t3_thread_send" &&
            String(call.args.message).includes("Explain this note.")
        )
      ).toHaveLength(1);
      // Nothing open and nothing to deliver: the worker exits by itself, and the next command starts a new one.
      await eventually(
        async () =>
          !z
            .object({ running: z.boolean() })
            .parse(await daemonStatus(options, "thread-a")).running,
        20_000
      );
      expect(
        existsSync(join(daemonDirectory(options, "thread-a"), "daemon.json"))
      ).toBe(false);
      expect(await cli({ t3_thread_id: "thread-a", action: "list" })).toContain(
        "No open Plannotator reviews"
      );
      expect(
        z
          .object({ running: z.boolean() })
          .parse(await daemonStatus(options, "thread-a")).running
      ).toBe(true);
      // Logout stops the endpoint's workers and forgets the grant.
      const logout = Bun.spawn(
        [
          ...cliCommand,
          "t3",
          "logout",
          "--url",
          options.endpoint.href,
          "--data-dir",
          dataDir,
        ],
        { cwd: project, env: childEnv, stdout: "pipe", stderr: "pipe" }
      );
      const [loggedOut, , logoutCode] = await Promise.all([
        new Response(logout.stdout).text(),
        new Response(logout.stderr).text(),
        logout.exited,
      ]);
      expect(logoutCode).toBe(0);
      expect(loggedOut).toContain("forgot its T3 authorization");
      expect(existsSync(store.path)).toBe(false);
      expect(
        z
          .object({ running: z.boolean() })
          .parse(await daemonStatus(options, "thread-a")).running
      ).toBe(false);
    } finally {
      for await (const thread of inOrder(["thread-a", "thread-b"])) {
        await daemonStatus(options, thread, true).catch(() => {});
      }
      await pause(300);
      await t3.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  },
  120_000
);
