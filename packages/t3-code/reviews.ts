import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";

import { runPullSessionBridgeClient } from "@plannotator/ai/session-bridge-pull-client";
import {
  classifyHostCloseAnswer,
  readHostStatusAnswer,
} from "@plannotator/shared/host-control";
import type { HostHttpAnswer } from "@plannotator/shared/host-control";
import {
  parsePlannotatorToolInput,
  plannotatorToolArgs,
  plannotatorToolOpenedText,
  plannotatorToolListText,
  plannotatorToolCloseText,
  plannotatorUnknownSessionText,
  plannotatorTargetSubject,
} from "@plannotator/shared/plannotator-tool";
import type {
  PlannotatorToolInput,
  PlannotatorSessionSummary,
  PlannotatorCloseOutcome,
} from "@plannotator/shared/plannotator-tool";
import * as z from "zod";

import { privateWrite } from "./auth";
import { hostResultSchema, t3Decision } from "./decision";
import type { T3Delivery } from "./delivery";
import { T3DeliveryRefused } from "./delivery";
import { required, hasValue, inOrder, attempts, isRecord } from "./required";
import type { T3SessionBridge } from "./session-bridge";
import { T3_TERMINAL, pause } from "./t3-client";
import type { T3ThreadRead } from "./t3-client";

const { join } = nodePath;

/**
 * The assistant message `last` opens: the newest one from a run that has
 * finished. A run still going is the one that called `last` (its "opening it
 * now" text) or one not done writing, so its messages are skipped.
 */
export const lastFinishedAssistantMessage = (
  snapshot: T3ThreadRead,
  threadId: string
): T3ThreadRead["items"][number] | undefined => {
  const unfinished = new Set(
    snapshot.recentRuns
      .filter((run) => !T3_TERMINAL.has(run.status))
      .map((run) => run.runId)
  );
  if (hasValue(snapshot.thread.activeRunId)) {
    unfinished.add(snapshot.thread.activeRunId);
  }
  return snapshot.items.findLast(
    (item) =>
      item.type === "assistant_message" &&
      item.sourceThreadId === threadId &&
      item.visibility !== "inherited" &&
      item.visibility !== "synthetic" &&
      hasValue(item.text) &&
      !(hasValue(item.runId) && unfinished.has(item.runId))
  );
};

/** A launch with no ready line this long after it was made is abandoned (the opening window is 30 s). */
export const T3_OPEN_ABANDONED_MS = 60_000;
/** How long a delivered review's folder is kept (Claude may still Read its feedback.md). */
export const T3_REVIEW_KEEP_MS = 24 * 60 * 60_000;
/** How long a review that failed or was refused keeps its folder (decision and logs, for a person). */
export const T3_FAILED_REVIEW_KEEP_MS = 7 * 24 * 60 * 60_000;

const processAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isRecord(error) && error.code === "EPERM";
  }
};

const targetSchema = z.union([z.string(), z.array(z.string())]);
const reviewSchema = z.looseObject({
  id: z.string(),
  kind: z.enum(["annotate", "review", "last"]),
  subject: z.string(),
  gate: z.boolean().optional(),
  target: targetSchema.optional(),
  createdAt: z.number(),
  token: z.string(),
  settledAt: z.number().optional(),
  pid: z.number().optional(),
  port: z.number().optional(),
  url: z.string().optional(),
  delivered: z.boolean().optional(),
  failure: z.string().optional(),
  retryAt: z.number().optional(),
  retryCount: z.number().optional(),
  deliveryError: z.string().optional(),
});
type Review = z.infer<typeof reviewSchema>;
const readySchema = z.object({
  port: z.number().int().min(1).max(65_535),
  isRemote: z.literal(false),
  url: z.string().optional(),
  target: targetSchema.optional(),
});

export class T3Reviews {
  private readonly reviews = new Map<string, Review>();
  private readonly bridges = new Map<string, AbortController>();
  private readonly sending = new Set<string>();
  private opening = 0;
  private timer: ReturnType<typeof setInterval> | undefined;

  private readonly notify: (message: string) => void = console.error;
  private readonly delivery: T3Delivery;
  private readonly bridge: T3SessionBridge;
  private readonly dataDir: string;
  private readonly cwd: string;
  private readonly command: readonly string[];
  readonly directory: string;
  constructor(
    directory: string,
    command: readonly string[],
    cwd: string,
    dataDir: string,
    bridge: T3SessionBridge,
    delivery: T3Delivery,
    notify: (message: string) => void = console.error
  ) {
    this.notify = notify;
    this.delivery = delivery;
    this.bridge = bridge;
    this.dataDir = dataDir;
    this.cwd = cwd;
    this.command = command;
    this.directory = directory;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.prune();
    for (const id of readdirSync(directory)) {
      if (!/^pn-[0-9a-f]{6}$/u.test(id)) {
        continue;
      }
      try {
        const review = reviewSchema.parse(
          JSON.parse(readFileSync(join(directory, id, "launch.json"), "utf-8"))
        );
        if (
          review.id === id &&
          !(review.delivered === true) &&
          !hasValue(review.failure)
        ) {
          this.reviews.set(id, review);
        }
      } catch {
        /* An incomplete launch has no review to adopt. */
      }
    }
  }

  /**
   * Forget settled reviews (on worker start and idle exit). A settled
   * record's bridge token is dropped at once; its folder (feedback.md that
   * Claude was told to Read, the decision, cli.log) goes after
   * T3_REVIEW_KEEP_MS, or T3_FAILED_REVIEW_KEEP_MS when it never settled cleanly.
   */
  prune(now = Date.now()): void {
    for (const id of readdirSync(this.directory)) {
      if (!/^pn-[0-9a-f]{6}$/u.test(id) || this.reviews.has(id)) {
        continue;
      }
      const folder = join(this.directory, id);
      try {
        const path = join(folder, "launch.json");
        const review = reviewSchema.parse(
          JSON.parse(readFileSync(path, "utf-8"))
        );
        if (
          review.id !== id ||
          !(review.delivered === true || hasValue(review.failure))
        ) {
          continue;
        }
        const settledAt = review.settledAt ?? statSync(path).mtimeMs;
        if (
          now - settledAt >
          (review.delivered === true
            ? T3_REVIEW_KEEP_MS
            : T3_FAILED_REVIEW_KEEP_MS)
        ) {
          rmSync(folder, { recursive: true, force: true });
        } else if (review.token) {
          privateWrite(path, { ...review, token: "", settledAt });
        }
      } catch {
        /* Unreadable: leave it for a person to look at. */
      }
    }
  }

  start(): void {
    this.timer = setInterval(() => {
      this.tick();
    }, 1000);
    this.tick();
  }

  private path(review: Review, file: string): string {
    return join(this.directory, review.id, file);
  }
  private save(review: Review): void {
    privateWrite(this.path(review, "launch.json"), review);
  }

  private ready(review: Review): void {
    if (hasValue(review.port)) {
      return;
    }
    const path = this.path(review, "ready.jsonl");
    if (!existsSync(path)) {
      return;
    }
    for (const line of readFileSync(path, "utf-8").trim().split("\n")) {
      try {
        const value = readySchema.parse(JSON.parse(line));
        review.port = value.port;
        if (value.url === undefined) {
          delete review.url;
        } else {
          review.url = value.url;
        }
        if (value.target === undefined) {
          delete review.target;
        } else {
          review.target = value.target;
        }
        review.subject =
          plannotatorTargetSubject(
            review.kind === "review" ? "review" : "annotate",
            value.target
          ) ?? review.subject;
        this.save(review);
        break;
      } catch {
        /* A ready file can end in a partially written line. */
      }
    }
  }

  private async attach(review: Review): Promise<void> {
    if (!hasValue(review.port) || this.bridges.has(review.id)) {
      return;
    }
    const abort = new AbortController();
    this.bridges.set(review.id, abort);
    try {
      await runPullSessionBridgeClient({
        baseUrl: `http://127.0.0.1:${review.port}`,
        token: review.token,
        bridge: this.bridge,
        signal: abort.signal,
        log: this.notify,
      });
    } catch (error) {
      this.notify(String(error));
    }
  }

  private async deliver(review: Review, resultPath: string): Promise<void> {
    try {
      await this.settle(review, resultPath);
    } catch (error) {
      if (error instanceof T3DeliveryRefused) {
        // Retrying can never send it; keep the record and say why.
        review.deliveryError = error.message;
        this.finish(review, { failure: error.message });
        this.notify(
          `T3 delivery refused for ${review.id}: ${error.message} The decision stays in ${resultPath}.`
        );
        return;
      }
      review.deliveryError = String(error);
      review.retryCount = (review.retryCount ?? 0) + 1;
      review.retryAt =
        Date.now() +
        Math.min(60_000, 1000 * 2 ** Math.min(review.retryCount, 6));
      this.save(review);
      this.notify(`T3 delivery pending for ${review.id}: ${String(error)}`);
    } finally {
      this.sending.delete(review.id);
    }
  }
  get pendingCount() {
    return this.reviews.size;
  }
  tick(): void {
    for (const review of this.reviews.values()) {
      if (review.delivered === true || hasValue(review.failure)) {
        continue;
      }
      try {
        this.ready(review);
        const resultPath = this.path(review, "result.json");
        if (existsSync(resultPath)) {
          this.bridges.get(review.id)?.abort();
          if (
            !this.sending.has(review.id) &&
            (review.retryAt ?? 0) <= Date.now()
          ) {
            this.sending.add(review.id);
            void this.deliver(review, resultPath);
          }
        } else if (
          !this.openingIds.has(review.id) &&
          T3Reviews.abandoned(review) &&
          !existsSync(resultPath)
        ) {
          // Nothing will ever arrive: the review server stopped without a
          // decision (killed, crashed or a reboot), or a launch never came up
          // (a worker killed while opening it). The worker stops waiting, so
          // it can go idle, and no later worker inherits the record.
          this.bridges.get(review.id)?.abort();
          const failure = hasValue(review.port)
            ? "The review server stopped without a decision; its draft is kept."
            : "The review never finished opening.";
          this.finish(review, { failure });
          this.notify(
            `T3 review ${review.id}: ${failure} See ${this.path(review, "cli.log")}`
          );
        } else {
          void this.attach(review);
        }
      } catch (error) {
        this.notify(`T3 review ${review.id}: ${String(error)}`);
      }
    }
  }

  private async settle(review: Review, path: string): Promise<void> {
    const result = hostResultSchema.parse(
      JSON.parse(readFileSync(path, "utf-8")) as unknown
    );
    const decision = t3Decision(result, {
      kind: review.kind,
      subject: review.subject,
      sessionId: review.id,
      ...(review.target === undefined ? {} : { target: review.target }),
      ...(review.gate === undefined ? {} : { gate: review.gate }),
      directory: join(this.directory, review.id),
    });
    if (decision.action === "send") {
      // Written before the send, so the file Claude is told to Read exists.
      if (decision.overflow) {
        writeFileSync(decision.overflow.path, decision.overflow.text, {
          mode: 0o600,
        });
      }
      await this.delivery.send(
        decision.text,
        `plannotator-review:${review.id}`
      );
    } else {
      this.notify(decision.text);
    }
    this.finish(review, { delivered: true });
  }

  /**
   * Settle a record for good: nothing waits on it any more, and its bridge
   * token (useless once settled) is dropped from launch.json.
   */
  private finish(
    review: Review,
    outcome: { delivered: true } | { failure: string }
  ): void {
    Object.assign(review, outcome, { token: "", settledAt: Date.now() });
    this.save(review);
    this.reviews.delete(review.id);
  }

  /** A launch nobody will ever finish: its server is gone, or it never came up. */
  private static abandoned(review: Review): boolean {
    if (hasValue(review.port)) {
      return hasValue(review.pid) && !processAlive(review.pid);
    }
    // No ready line yet: give it the opening window (30 s) and some slack.
    return (
      !hasValue(review.pid) ||
      !processAlive(review.pid) ||
      Date.now() - review.createdAt > T3_OPEN_ABANDONED_MS
    );
  }

  async call(value: unknown): Promise<string> {
    const parsed = parsePlannotatorToolInput(value);
    if (!parsed.ok) {
      throw new Error(parsed.error);
    }
    const { input } = parsed;
    if (input.action === "list") {
      return await this.list();
    }
    if (input.action === "close") {
      return await this.close(required(input.session));
    }
    return await this.open({ ...input, action: input.action });
  }

  private async open(
    input: PlannotatorToolInput & { action: Review["kind"] }
  ): Promise<string> {
    this.opening += 1;
    try {
      return await this.openReview(input);
    } finally {
      this.opening -= 1;
    }
  }

  /** Reviews this worker is opening right now (not yet abandoned, whatever their age). */
  private readonly openingIds = new Set<string>();

  private async openReview(
    input: PlannotatorToolInput & { action: Review["kind"] }
  ): Promise<string> {
    let stdin: string | undefined;
    if (input.action === "last") {
      const snapshot = await this.bridge.thread.itemsAfter(undefined);
      const last = lastFinishedAssistantMessage(
        snapshot,
        this.bridge.thread.id
      );
      if (!last) {
        throw new Error(
          "This T3 thread has no finished assistant message to annotate."
        );
      }
      stdin = await this.bridge.thread.fullText(last);
    }
    let id: string;
    do {
      id = `pn-${randomBytes(3).toString("hex")}`;
    } while (existsSync(join(this.directory, id)));
    const review: Review = {
      id,
      kind: input.action,
      subject:
        input.action === "last"
          ? "your last message"
          : (plannotatorTargetSubject(input.action, input.target) ??
            "local changes"),
      ...(input.gate === true ? { gate: true } : {}),
      createdAt: Date.now(),
      token: randomBytes(32).toString("base64url"),
    };
    mkdirSync(join(this.directory, id), { mode: 0o700 });
    this.save(review);
    const args =
      input.action === "last"
        ? ["annotate-last", "--stdin", "--json"]
        : [input.action, ...plannotatorToolArgs(input), "--json"];
    const log = openSync(this.path(review, "cli.log"), "a", 0o600);
    this.openingIds.add(id);
    try {
      const [executable, ...prefix] = this.command;
      if (!hasValue(executable)) {
        throw new Error("Missing Plannotator command.");
      }
      const child = spawn(executable, [...prefix, ...args], {
        cwd: this.cwd,
        detached: true,
        stdio: [stdin === undefined ? "ignore" : "pipe", log, log],
        env: {
          ...process.env,
          PLANNOTATOR_DATA_DIR: this.dataDir,
          PLANNOTATOR_CWD: this.cwd,
          PLANNOTATOR_ORIGIN: "claude-code",
          PLANNOTATOR_REMOTE: "0",
          PLANNOTATOR_READY_FILE: this.path(review, "ready.jsonl"),
          PLANNOTATOR_HOST_RESULT_FILE: this.path(review, "result.json"),
          PLANNOTATOR_HOST_REVIEW_ID: id,
          PLANNOTATOR_SESSION_BRIDGE_TOKEN: review.token,
          PLANNOTATOR_SESSION_BRIDGE_HOST: "t3",
          PLANNOTATOR_SESSION_BRIDGE_MODES: "turn",
        },
      });
      let exited = false;
      let failure: Error | undefined;
      child.once("error", (error) => {
        failure = error;
      });
      child.once("exit", () => {
        exited = true;
      });
      child.stdin?.end(stdin);
      child.unref();
      if (child.pid !== undefined) {
        review.pid = child.pid;
      }
      this.save(review);
      this.reviews.set(id, review);
      const deadline = Date.now() + 30_000;
      for await (const _attempt of attempts(
        () => !hasValue(review.port) && Date.now() < deadline
      )) {
        this.ready(review);
        if (failure || exited) {
          throw (
            failure ??
            new Error(
              `Plannotator exited before opening. See ${this.path(review, "cli.log")}`
            )
          );
        }
        if (!hasValue(review.port)) {
          await pause(100);
        }
      }
      if (!hasValue(review.port)) {
        child.kill();
        throw new Error(
          `Plannotator did not open within 30 seconds. See ${this.path(review, "cli.log")}`
        );
      }
      void this.attach(review);
      return plannotatorToolOpenedText(
        review.subject,
        review.url,
        review.gate === true,
        id,
        review.target
      );
    } catch (error) {
      this.finish(review, { failure: String(error) });
      throw error;
    } finally {
      this.openingIds.delete(id);
      closeSync(log);
    }
  }

  private static async control(
    review: Review,
    path: string,
    method = "GET"
  ): Promise<HostHttpAnswer> {
    if (!hasValue(review.port)) {
      throw new Error("The review is still starting.");
    }
    const response = await fetch(`http://127.0.0.1:${review.port}${path}`, {
      method,
      headers: { authorization: `Bearer ${review.token}` },
      signal: AbortSignal.timeout(5000),
    });
    return { status: response.status, text: await response.text() };
  }

  async list(): Promise<string> {
    const sessions = await Promise.all(
      [...this.reviews.values()].map(
        async (review): Promise<PlannotatorSessionSummary> => {
          const status = readHostStatusAnswer(
            await T3Reviews.control(review, "/api/host/status").catch(
              () => null
            )
          );
          const activeState = hasValue(review.port) ? "open" : "starting";
          return {
            id: review.id,
            kind: review.kind,
            subject: review.subject,
            ...(review.url === undefined ? {} : { url: review.url }),
            ageMs: Date.now() - review.createdAt,
            state: existsSync(this.path(review, "result.json"))
              ? "decided"
              : activeState,
            unsent: status?.unsent ?? null,
          };
        }
      )
    );
    const errors = [...this.reviews.values()]
      .filter((review) => hasValue(review.deliveryError))
      .map(
        (review) => `Delivery pending for ${review.id}: ${review.deliveryError}`
      );
    return [plannotatorToolListText(sessions), ...errors].join("\n");
  }

  async close(id: string): Promise<string> {
    const reviews =
      id === "all"
        ? [...this.reviews.values()]
        : [this.reviews.get(id)].filter((item): item is Review => !!item);
    if (id !== "all" && reviews.length === 0) {
      return plannotatorUnknownSessionText(id);
    }
    const outcomes: PlannotatorCloseOutcome[] = [];
    for await (const review of inOrder(reviews)) {
      try {
        const result = classifyHostCloseAnswer(
          await T3Reviews.control(review, "/api/host/close", "POST")
        );
        if (result.kind === "closed") {
          outcomes.push({
            id: review.id,
            subject: review.subject,
            closed: true,
            unsent: result.unsent,
          });
        } else if (result.kind === "decided") {
          outcomes.push({
            id: review.id,
            subject: review.subject,
            closed: false,
            reason: "decided",
          });
        } else {
          outcomes.push({
            id: review.id,
            subject: review.subject,
            closed: false,
            reason: "failed",
            detail: `Plannotator close: ${result.kind}`,
          });
        }
      } catch (error) {
        outcomes.push({
          id: review.id,
          subject: review.subject,
          closed: false,
          reason: "failed",
          detail: String(error),
        });
      }
    }
    return plannotatorToolCloseText(outcomes);
  }

  /** Nothing open and nothing waiting to be delivered: the worker may exit. */
  idle(): boolean {
    return (
      this.reviews.size === 0 && this.sending.size === 0 && this.opening === 0
    );
  }

  dispose(): void {
    clearInterval(this.timer);
    for (const abort of this.bridges.values()) {
      abort.abort();
    }
  }
}
