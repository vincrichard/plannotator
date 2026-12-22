import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import nodePath from "node:path";

import type { AgentProvider } from "@plannotator/core/agent-session";
import {
  isLineRangeInPatch,
  parseDiffToFiles,
  splitPatchDiffs,
} from "@plannotator/core/diff-files";
import type { DiffFile } from "@plannotator/core/diff-files";
import { trimFilePatch } from "@plannotator/core/patch-hunks";
import {
  limitDiscussionContext,
  patchAroundAnchor,
  selectedDiffContext,
} from "@plannotator/core/review-discussion-context";
import type {
  ReviewDiscussion,
  ReviewDiscussionAnchor,
  ReviewDiscussionsSnapshot,
} from "@plannotator/core/review-discussions";

import { callFlowInstallOriginAllowed } from "./call-flow-install";
import { validateAnnotationPatch } from "./external-annotation";
import type { PatchBacking } from "./patch-backing";
import { required, hasValue, isRecord } from "./project.ts";
import type { ReadOnlyFork } from "./read-only-fork";

interface StoredThread extends ReviewDiscussion {
  forkId?: string;
  context: string;
  cwd: string;
}
interface Options {
  file: string;
  serverSession: string;
  /** Stable owner identity across restarts; transport requests still require serverSession. */
  storageIdentity?: string;
  provider?: AgentProvider;
  supported?: boolean;
  unavailableReason?: string;
  getUnavailableReason?: () => string | undefined;
  getSnapshotId: () => string;
  /** `patchBacking` is set for a caller-supplied patch only: files in `cwd` are then not the reviewed code. */
  getContext: () => {
    snapshotId: string;
    patch: string;
    cwd: string;
    patchBacking?: PatchBacking;
  };
  isDecided: () => boolean;
  createAgent: (options: {
    cwd: string;
    sessionId?: string;
    onSessionId: (id: string) => void;
  }) => ReadOnlyFork;
}
const BASE = "/api/review-discussions";
const ID = /^[a-zA-Z0-9_-]{1,128}$/u;
const text = (value: unknown, max = 32_000): value is string =>
  typeof value === "string" && !!value.trim() && value.length <= max;
const object = (value: unknown): value is Record<string, unknown> =>
  hasValue(value) && typeof value === "object" && !Array.isArray(value);

const anchorInput = (value: unknown): ReviewDiscussionAnchor | null => {
  if (!object(value)) {
    return null;
  }
  const scope = value.scope ?? "line";
  if (
    typeof scope !== "string" ||
    !["line", "file", "general"].includes(scope)
  ) {
    return null;
  }
  if (typeof value.filePath !== "string" || value.filePath.length > 4096) {
    return null;
  }
  if (
    scope !== "general" &&
    (!value.filePath ||
      value.filePath.startsWith("/") ||
      value.filePath.split(/[\\/]/u).includes(".."))
  ) {
    return null;
  }
  if (value.side !== "old" && value.side !== "new") {
    return null;
  }
  if (
    ![value.lineStart, value.lineEnd].every(
      (n) =>
        typeof n === "number" &&
        Number.isSafeInteger(n) &&
        n >= (scope === "line" ? 1 : 0) &&
        n <= 100_000_000
    )
  ) {
    return null;
  }
  if (Number(value.lineEnd) < Number(value.lineStart)) {
    return null;
  }
  const patch = validateAnnotationPatch("review", value);
  if ("error" in patch) {
    return null;
  }
  // Only location metadata crosses into a regular reviewer comment.
  const { fields } = patch;
  const keys = [
    "filePath",
    "lineStart",
    "lineEnd",
    "side",
    "scope",
    "charStart",
    "charEnd",
    "tokenText",
    "selectedText",
    "prUrl",
    "prNumber",
    "prTitle",
    "prRepo",
    "diffScope",
    "commitSha",
    "commitSubject",
    "gitButlerDiffType",
    "gitButlerDiffLabel",
    "gitButlerBase",
    "gitButlerSnapshotId",
  ];
  return {
    filePath: value.filePath,
    lineStart: Number(value.lineStart),
    lineEnd: Number(value.lineEnd),
    side: value.side,
    ...Object.fromEntries(
      keys.filter((k) => fields[k] !== undefined).map((k) => [k, fields[k]])
    ),
  };
};

/** Paths on one line each, within a size the prompt can spare. */
const listPaths = (paths: string[], max = 2000): string => {
  let size = 0;
  const shown = paths.filter((path) => (size += path.length + 3) <= max);
  return [
    ...shown.map((path) => `- ${path}`),
    ...(shown.length < paths.length
      ? [`- and ${paths.length - shown.length} more`]
      : []),
  ].join("\n");
};

/**
 * Where the reviewed code is, for an agent that would otherwise read whatever
 * its directory holds. `excerpt`: part of the patch follows in the prompt.
 */
const patchSourceNote = (
  backing: PatchBacking,
  excerpt: boolean,
  otherPaths: string[]
): string => {
  const source =
    backing.kind === "none"
      ? `This review shows a caller-supplied patch. Files on disk in the current directory are NOT the reviewed code: do not read them to answer. Answer strictly from ${excerpt ? "the patch below" : "the code included here"} and the parent conversation, and say so when they are not enough.`
      : `This review shows a caller-supplied patch made for the repository at ${backing.root}. The patch may not be applied to the working tree there: ${excerpt ? "where a file on disk differs from the patch below, the patch is the reviewed code." : "a file it changes may be out of date on disk."}`;
  if (!otherPaths.length) {
    return source;
  }
  return `${source}\n${excerpt ? "The patch also changes these files" : "The patch changes these files"}${backing.kind === "none" ? "" : ", so on disk they may not be the reviewed code either"}:\n${listPaths(otherPaths)}`;
};
const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });

/** Session-owned discussion store: ordinary annotation drafts never contain questions. */
export const createReviewDiscussions = (options: Options) => {
  let threads: StoredThread[] = [];
  let version = 0;
  let stopped = false;
  const running = new Map<
    string,
    { controller: AbortController; agent: ReadOnlyFork }
  >();
  try {
    const saved: unknown = JSON.parse(readFileSync(options.file, "utf-8"));
    if (
      !object(saved) ||
      saved.serverSession !==
        (options.storageIdentity ?? options.serverSession) ||
      !Array.isArray(saved.threads)
    ) {
      throw new Error("Invalid discussion store");
    }
    ({ threads } = saved);
    version = Number(saved.version) || 0;
    for (const thread of threads) {
      if (thread.status === "answering") {
        thread.status = "error";
        thread.error =
          "The answer was interrupted. Send a follow-up to continue this discussion.";
      }
    }
  } catch (error) {
    if ((isRecord(error) ? error : {}).code !== "ENOENT") {
      throw error;
    }
  }
  const save = () => {
    mkdirSync(nodePath.dirname(options.file), { recursive: true, mode: 0o700 });
    const temporary = `${options.file}.tmp`;
    writeFileSync(
      temporary,
      JSON.stringify({
        serverSession: options.storageIdentity ?? options.serverSession,
        version: version + 1,
        threads,
      }),
      { mode: 0o600 }
    );
    renameSync(temporary, options.file);
    version += 1;
  };
  const snapshot = (): ReviewDiscussionsSnapshot => {
    const unavailableReason =
      options.getUnavailableReason?.() ?? options.unavailableReason;
    return {
      supported: options.supported !== false,
      available:
        options.supported !== false &&
        !stopped &&
        !hasValue(unavailableReason) &&
        !!options.provider,
      ...(options.provider ? { provider: options.provider } : {}),
      ...(hasValue(unavailableReason) ? { reason: unavailableReason } : {}),
      snapshotId: options.getSnapshotId(),
      version,
      threads: threads.map(({ forkId, context, cwd, ...thread }) => thread),
    };
  };
  const cancel = (id: string) => {
    const job = running.get(id);
    running.delete(id);
    job?.controller.abort(new Error("Answer cancelled"));
    job?.agent.dispose();
  };
  const run = (thread: StoredThread, question: string) => {
    const controller = new AbortController();
    thread.activity = { startedAt: Date.now() };
    version += 1;
    let agent: ReadOnlyFork;
    try {
      agent = options.createAgent({
        cwd: thread.cwd,
        ...(thread.forkId === undefined ? {} : { sessionId: thread.forkId }),
        onSessionId(id) {
          if (controller.signal.aborted) {
            return;
          }
          thread.forkId = id;
          save();
        },
      });
    } catch (error) {
      thread.status = "error";
      thread.error =
        error instanceof Error
          ? error.message
          : "Could not start the discussion fork.";
      save();
      return;
    }
    running.set(thread.id, { controller, agent });
    // An agent-authored opener has not yet been seen by the discussion fork.
    // Older saved threads included the whole patch; retries only need their captured selection.
    const captured = thread.context.includes(
      "\nSelected code from the review:\n"
    )
      ? thread.context.replace(
          /\nReviewed patch(?: \(truncated\))?:\n[\s\S]*?(?=\n\nAgent opening message:\n|$)/u,
          ""
        )
      : thread.context;
    const context = thread.messages
      .slice(1)
      .some((message) => message.role === "assistant")
      ? `Continue the same discussion at ${thread.anchor.filePath || "(whole review)"}:${thread.anchor.lineStart}-${thread.anchor.lineEnd} (${thread.anchor.side}), snapshot ${thread.snapshotId}. Use the reviewed code captured earlier; working files may have changed.`
      : limitDiscussionContext(captured, 16_000);
    const prompt = `${context}\n\nReviewer question:\n${question}\n\nAnswer this question only. Do not edit files, run modifications, submit or approve a review, or start another agent. This is a discussion fork; the parent agent receives change requests only on final review submission. Return a self-contained final answer; internal reasoning and intermediate messages are not displayed. Use Markdown tables and fenced mermaid blocks when they help explain the answer. When asked to draft a reply or change request, put each ready-to-paste draft in a top-level fenced block with language draft (opening line: \`\`\`draft). Put only the draft inside; keep explanations outside. Preserve its Markdown, indentation and line breaks. Use a longer outer fence if the draft contains code fences. The UI provides Copy draft for each block.`;
    const runAnswer = async () => {
      try {
        const { sessionId, text: answer } = await agent.answer(
          prompt,
          controller.signal,
          () => {
            if (controller.signal.aborted || stopped) {
              return;
            }
            const now = Date.now();
            // Polling needs timestamps, not streamed content or a disk write per token.
            if (
              hasValue(required(thread.activity).lastActivityAt) &&
              now - required(required(thread.activity).lastActivityAt) < 1000
            ) {
              return;
            }
            thread.activity = {
              ...required(thread.activity),
              lastActivityAt: now,
            };
            version += 1;
          }
        );

        if (controller.signal.aborted || stopped) {
          return;
        }
        if (!text(answer, 200_000)) {
          throw new Error("The agent returned no final answer.");
        }
        thread.forkId = sessionId;
        thread.messages.push({
          id: crypto.randomUUID(),
          role: "assistant",
          text: answer,
          createdAt: Date.now(),
        });
        thread.status = "answered";
        thread.updatedAt = Date.now();
        save();
      } catch (error) {
        if (controller.signal.aborted || stopped) {
          return;
        }
        thread.status = "error";
        thread.error =
          error instanceof Error
            ? error.message.slice(0, 2000)
            : "The agent could not answer.";
        thread.updatedAt = Date.now();
        try {
          save();
        } catch {
          thread.error =
            "Could not persist the discussion. Keep this review open and retry.";
        }
      } finally {
        if (running.get(thread.id)?.controller === controller) {
          running.delete(thread.id);
        }
        agent.dispose();
      }
    };
    void runAnswer();
  };

  return {
    snapshot,
    acknowledgeConversions(draft: unknown) {
      if (!object(draft) || !Array.isArray(draft.codeAnnotations)) {
        return;
      }
      const ids = new Set(
        draft.codeAnnotations.filter(object).map((a) => a.id)
      );
      let changed = false;
      for (const thread of threads) {
        if (
          thread.annotation &&
          thread.conversionSaved !== true &&
          ids.has(thread.annotation.id)
        ) {
          thread.conversionSaved = true;
          changed = true;
        }
      }
      if (changed) {
        save();
      }
    },
    dispose() {
      stopped = true;
      for (const id of running.keys()) {
        cancel(id);
      }
    },
    async handle(req: Request): Promise<Response | null> {
      const url = new URL(req.url);
      if (url.pathname !== BASE && !url.pathname.startsWith(`${BASE}/`)) {
        return null;
      }
      if (req.method === "GET" && url.pathname === BASE) {
        return Response.json(snapshot(), {
          headers: { "Cache-Control": "no-store" },
        });
      }
      const validateRequest = (): Response | null => {
        if (req.method !== "POST" && req.method !== "PATCH") {
          return fail("Method not allowed", 405);
        }
        if (
          !callFlowInstallOriginAllowed(
            req.headers.get("origin"),
            url.host,
            req.headers.get("sec-fetch-site")
          )
        ) {
          return fail("Cross-origin discussion requests are not allowed", 403);
        }
        if (stopped || options.isDecided()) {
          return fail("This review has ended.", 409);
        }
        // Editing saved discussion state does not require a live agent or current checkout.
        if (req.method === "POST" && !snapshot().available) {
          return fail(
            snapshot().reason ??
              "No supported parent agent session is available.",
            503
          );
        }
        return null;
      };
      const validateRequestResult = validateRequest();
      if (validateRequestResult !== null) {
        return validateRequestResult;
      }

      let body: Record<string, unknown>;
      try {
        const raw = await req.text();
        if (raw.length > 150_000) {
          return fail("Discussion request is too large", 413);
        }
        const parsed: unknown = JSON.parse(raw);
        if (!object(parsed)) {
          return fail("Expected an object");
        }
        body = parsed;
      } catch {
        return fail("Invalid JSON");
      }
      if (body.serverSession !== options.serverSession) {
        return fail("This browser belongs to a different review session.", 409);
      }
      if (stopped || options.isDecided()) {
        return fail("This review has ended.", 409);
      }
      try {
        if (url.pathname === BASE && req.method === "POST") {
          const {
            id: openingId,
            text: openingText,
            codeContext,
            guideContext,
          } = body;
          const openDiscussion = (): Response => {
            const role = body.role === undefined ? "user" : body.role;
            if (role !== "user" && role !== "assistant") {
              return fail("Opening role must be user or assistant");
            }
            if (
              typeof openingId !== "string" ||
              !ID.test(openingId) ||
              !text(openingText)
            ) {
              return fail("A valid id and opening message are required");
            }
            const existing = threads.find((t) => t.id === openingId);
            if (existing) {
              const replayDiscussion = (): Response => {
                if (
                  existing.messages[0]?.role !== role ||
                  existing.messages[0]?.text !== openingText ||
                  existing.snapshotId !== body.snapshotId ||
                  JSON.stringify({
                    ...existing.anchor,
                    fileOccurrence: undefined,
                  }) !== JSON.stringify(anchorInput(body.anchor)) ||
                  (body.fileOccurrence !== undefined &&
                    body.fileOccurrence !== existing.anchor.fileOccurrence)
                ) {
                  return fail(
                    "This request id was already used for a different opening message.",
                    409
                  );
                }
                return Response.json({
                  thread: snapshot().threads.find((t) => t.id === openingId),
                });
              };
              return replayDiscussion();
            }
            if (threads.length >= 100) {
              return fail("This review already has 100 discussions.", 409);
            }
            const anchor = anchorInput(body.anchor);
            if (!anchor) {
              return fail("Invalid discussion location");
            }
            const context = options.getContext();
            if (body.snapshotId !== context.snapshotId) {
              return fail(
                "The reviewed snapshot changed. Select the code again.",
                409
              );
            }
            if (
              codeContext !== undefined &&
              (typeof codeContext !== "string" || codeContext.length > 64_000)
            ) {
              return fail("Invalid code context");
            }
            if (
              body.fileOccurrence !== undefined &&
              !Number.isSafeInteger(body.fileOccurrence)
            ) {
              return fail("Invalid file occurrence");
            }
            if (
              guideContext !== undefined &&
              (typeof guideContext !== "string" || guideContext.length > 8000)
            ) {
              return fail("Invalid guided review context");
            }
            const selectContext = () => {
              const files = parseDiffToFiles(context.patch);
              const excerptOf = (file: DiffFile) =>
                anchor.scope !== "general" && anchor.scope !== "file"
                  ? selectedDiffContext(file.patch, anchor)
                  : "";
              // Several commits of a patch can change one file: the browser says which was asked about, or its excerpt does, else it is the last.
              const sameFile = splitPatchDiffs(files)
                .flat()
                .filter((file) => file.path === anchor.filePath);
              const occurrences = files.filter(
                (file) => file.path === anchor.filePath
              );
              const asked = occurrences[Number(body.fileOccurrence)];
              const file =
                asked ??
                (sameFile.length > 1
                  ? (sameFile.find(
                      (sourceFile) => excerptOf(sourceFile) === codeContext
                    ) ?? sameFile.at(-1))
                  : sameFile[0]);
              if (file && occurrences.length > 1) {
                anchor.fileOccurrence = occurrences.indexOf(file);
              }
              const selected = file ? excerptOf(file) : "";
              const sent = limitDiscussionContext(
                codeContext ?? anchor.selectedText ?? ""
              );
              // The patch shows only part of a selection that leaves its hunk; the browser had the whole file.
              const code =
                file &&
                isLineRangeInPatch(
                  file.patch,
                  anchor.lineStart,
                  anchor.lineEnd,
                  anchor.side
                )
                  ? selected || sent
                  : sent || selected;
              const wholePatch =
                anchor.scope === "general" ? context.patch : "";
              const reviewed = (() => {
                if (context.patchBacking) {
                  if (file) {
                    return trimFilePatch(file.patch);
                  }
                  return wholePatch;
                }
                return "";
              })();
              const otherPaths = [
                ...new Set(files.map((sourceFile) => sourceFile.path)),
              ].filter((path) => path !== file?.path);
              return { code, reviewed, otherPaths, file };
            };
            const { code, reviewed, otherPaths, file } = selectContext();

            const publishDiscussion = (): Response => {
              const now = Date.now();
              const thread: StoredThread = {
                id: openingId,
                anchor,
                cwd: context.cwd,
                snapshotId: context.snapshotId,
                status: role === "assistant" ? "answered" : "answering",
                createdAt: now,
                updatedAt: now,
                messages: [
                  {
                    id: `${openingId}-question`,
                    role,
                    text: openingText,
                    createdAt: now,
                  },
                ],
                context: `Plannotator review discussion.\nSnapshot: ${context.snapshotId}\nLocation: ${anchor.filePath || "(whole review)"}:${anchor.lineStart}-${anchor.lineEnd} (${anchor.side})${context.patchBacking ? `\n${patchSourceNote(context.patchBacking, !!reviewed, otherPaths)}` : ""}${code ? `\nSelected diff/code from the reviewed snapshot:\n${code}` : ""}${hasValue(guideContext) ? `\nGuided review context:\n${limitDiscussionContext(guideContext, 4000)}` : ""}`,
              };
              if (role === "assistant") {
                thread.context += `\n\nAgent opening message:\n${openingText}`;
              }
              // Last, so the prompt's overall limit shortens the patch before anything above it.
              if (reviewed) {
                thread.context += `\n\nPatch under review${file ? ` (${file.path})` : ""}:\n${patchAroundAnchor(reviewed, anchor)}`;
              }
              threads.push(thread);
              try {
                save();
              } catch (error) {
                threads.pop();
                throw error;
              }
              if (role === "user") {
                run(thread, openingText);
              }
              return Response.json(
                { thread: snapshot().threads.find((t) => t.id === thread.id) },
                { status: 201 }
              );
            };
            return publishDiscussion();
          };
          return openDiscussion();
        }
        const changeDiscussion = (): Response => {
          const match =
            /^\/api\/review-discussions\/(?<id>[a-zA-Z0-9_-]{1,128})(?<action>\/messages)?$/u.exec(
              url.pathname
            );
          const thread = match && threads.find((t) => t.id === match[1]);
          if (!thread) {
            return fail("Discussion not found", 404);
          }
          const previous = structuredClone(thread);
          const persist = () => {
            try {
              save();
            } catch (error) {
              for (const key of Object.keys(thread)) {
                Reflect.deleteProperty(thread, key);
              }
              Object.assign(thread, previous);
              throw error;
            }
          };
          if (hasValue(match[2]) && req.method === "POST") {
            const appendMessage = (): Response | null => {
              if (
                typeof body.id !== "string" ||
                !ID.test(body.id) ||
                !text(body.text)
              ) {
                return fail("A valid message id and question are required");
              }
              const existing = thread.messages.find((m) => m.id === body.id);
              if (existing) {
                return existing.text === body.text && existing.role === "user"
                  ? Response.json({
                      thread: snapshot().threads.find(
                        (t) => t.id === thread.id
                      ),
                    })
                  : fail("Message id already used", 409);
              }
              if (
                thread.status === "converted" ||
                thread.status === "resolved"
              ) {
                return fail("This discussion is closed.", 409);
              }
              if (thread.status === "answering") {
                return fail(
                  "Wait for the current answer before sending a follow-up.",
                  409
                );
              }
              if (thread.messages.length >= 200) {
                return fail(
                  "This discussion has reached its message limit.",
                  409
                );
              }
              thread.messages.push({
                id: body.id,
                role: "user",
                text: body.text,
                createdAt: Date.now(),
              });
              thread.status = "answering";
              delete thread.error;
              thread.updatedAt = Date.now();
              persist();
              run(thread, body.text);
              return null;
            };
            const appendMessageResult = appendMessage();
            if (appendMessageResult !== null) {
              return appendMessageResult;
            }
          } else if (!hasValue(match[2]) && req.method === "PATCH") {
            const updateDiscussion = (): Response | null => {
              if (
                ![
                  "resolve",
                  "reopen",
                  "convert",
                  "keep-waiting",
                  "cancel",
                ].includes(String(body.action))
              ) {
                return fail("Unknown discussion action");
              }
              if (body.action === "keep-waiting" || body.action === "cancel") {
                if (
                  thread.status !== "answering" ||
                  body.messageId !== thread.messages.at(-1)?.id
                ) {
                  return fail(
                    "This answer is no longer running. Refresh the discussion.",
                    409
                  );
                }
                if (body.action === "keep-waiting") {
                  thread.activity = {
                    ...required(thread.activity),
                    waitRequestedAt: Date.now(),
                  };
                } else {
                  thread.status = "error";
                  thread.error =
                    "Answer cancelled. Send a follow-up to continue this discussion.";
                  thread.updatedAt = Date.now();
                }
                persist();
                if (body.action === "cancel") {
                  cancel(thread.id);
                }
                return Response.json({
                  thread: snapshot().threads.find((t) => t.id === thread.id),
                });
              }
              if (thread.status === "converted") {
                if (body.action !== "convert") {
                  return fail(
                    "This discussion was converted to a review comment.",
                    409
                  );
                }
                return Response.json({
                  thread: snapshot().threads.find((t) => t.id === thread.id),
                  annotation: thread.annotation,
                });
              }
              if (body.action === "convert") {
                if (!text(body.text)) {
                  return fail(
                    "Write the change request before converting the discussion."
                  );
                }
                if (thread.snapshotId !== options.getSnapshotId()) {
                  return fail(
                    "The reviewed snapshot changed. Return to the original view before requesting this change.",
                    409
                  );
                }
                thread.annotation = {
                  ...thread.anchor,
                  id: `discussion-${thread.id}`,
                  type: "comment",
                  text: body.text,
                  createdAt: Date.now(),
                };
                thread.conversionSaved = false;
                thread.status = "converted";
              } else if (body.action === "resolve") {
                thread.status = "resolved";
              } else {
                if (thread.status !== "resolved") {
                  return fail(
                    "Only resolved discussions can be reopened.",
                    409
                  );
                }
                thread.status = "answered";
              }
              thread.updatedAt = Date.now();
              persist();
              cancel(thread.id);
              return null;
            };
            const updateDiscussionResult = updateDiscussion();
            if (updateDiscussionResult !== null) {
              return updateDiscussionResult;
            }
          } else {
            return fail("Method not allowed", 405);
          }
          const result = required(
            snapshot().threads.find((t) => t.id === thread.id)
          );
          return Response.json({
            thread: result,
            ...(result.annotation ? { annotation: result.annotation } : {}),
          });
        };
        return changeDiscussion();
      } catch (error) {
        return fail(
          error instanceof Error
            ? error.message
            : "Could not save the discussion.",
          500
        );
      }
    },
  };
};
