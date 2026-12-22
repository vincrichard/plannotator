/** Durable local-review snapshots. Browser state stays beside the owner's checkpoint. */
import {
  lstatSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";

import { hasValue, isRecord, requireRecord } from "@plannotator/core/project";
import type { ReviewProgressSnapshot } from "@plannotator/shared/review-progress";

import type { DiffType, GitContext } from "./vcs";

const { dirname, isAbsolute, join } = nodePath;

export interface ReviewCheckpoint {
  v: 1;
  id: string;
  payload: Record<string, unknown> & {
    rawPatch: string;
    gitRef: string;
    snapshotId: string;
    diffType: DiffType;
    base: string;
    gitContext: GitContext;
    hideWhitespace: boolean;
  };
  fileIdentities?: Record<string, string>;
  progress: ReviewProgressSnapshot | null;
  viewedState: { viewedFiles: string[]; suppressedFiles: string[] };
  files: Record<
    string,
    { oldContent: string | null; newContent: string | null }
  >;
}

const write = (file: string, value: unknown) => {
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(value), {
      mode: 0o600,
      flag: "wx",
    });
    renameSync(temporary, file);
  } finally {
    try {
      unlinkSync(temporary);
    } catch {
      /* Nothing to do. */
    }
  }
};

const read = (file: string): unknown => {
  try {
    const stat = lstatSync(file);
    if (
      !stat.isFile() ||
      stat.mode % 64 !== 0 ||
      (process.getuid && stat.uid !== process.getuid()) ||
      stat.size > 64 * 1024 * 1024
    ) {
      throw new Error("Unsafe review checkpoint file");
    }
    return JSON.parse(readFileSync(file, "utf-8"));
  } catch (error) {
    if (
      (error instanceof Error && "code" in error ? error : undefined)?.code ===
      "ENOENT"
    ) {
      return null;
    }
    throw error;
  }
};

export const reviewCheckpointStore = () => {
  const path = process.env.PLANNOTATOR_REVIEW_CHECKPOINT;
  const id = process.env.PLANNOTATOR_REVIEW_ID;
  if (!hasValue(path) && !hasValue(id)) {
    return null;
  }
  if (
    !hasValue(path) ||
    !isAbsolute(path) ||
    !hasValue(id) ||
    !/^[a-f0-9]{32}$/u.test(id)
  ) {
    throw new Error("Invalid durable review identity");
  }
  const directory = dirname(path);
  const stat = lstatSync(directory);
  if (
    !stat.isDirectory() ||
    stat.mode % 64 !== 0 ||
    (process.getuid && stat.uid !== process.getuid())
  ) {
    throw new Error(
      "Review checkpoint directory must be private and owned by this user"
    );
  }
  const saved = read(path);
  if (saved !== null && (!isCheckpoint(saved) || saved.id !== id)) {
    throw new Error("Invalid review checkpoint");
  }
  return {
    id,
    saved,
    save(value: Omit<ReviewCheckpoint, "v" | "id">) {
      const record = { v: 1, id, ...value };
      if (Buffer.byteLength(JSON.stringify(record)) > 64 * 1024 * 1024) {
        throw new Error(
          "Review checkpoint exceeds 64 MiB; keep the review running"
        );
      }
      write(path, record);
    },
    clear() {
      try {
        unlinkSync(path);
      } catch (error) {
        if (
          (error instanceof Error && "code" in error ? error : undefined)
            ?.code !== "ENOENT"
        ) {
          throw error;
        }
      }
    },
    drafts() {
      const data = read(join(directory, "composer-drafts.json"));
      if (data === null) {
        return { drafts: {}, revision: 0 };
      }
      const { drafts, revision } = requireRecord(data);
      if (typeof revision !== "number") {
        throw new TypeError("Invalid draft revision");
      }
      return { drafts, revision };
    },
    saveDrafts(drafts: unknown, revision: number) {
      write(join(directory, "composer-drafts.json"), { drafts, revision });
    },
    lastActivity() {
      const activity = read(join(directory, "activity.json"));
      return isRecord(activity) ? Number(activity.last_activity_at) || 0 : 0;
    },
    activity() {
      write(join(directory, "activity.json"), {
        last_activity_at: Date.now() / 1000,
      });
    },
  };
};

const namedModes: ReadonlySet<string> = new Set<DiffType>([
  "since-base",
  "local-vs-remote",
  "uncommitted",
  "staged",
  "unstaged",
  "last-commit",
  "jj-current",
  "jj-last",
  "jj-line",
  "jj-all",
  "jj-evolog",
  "branch",
  "merge-base",
  "all",
  "static-patch",
  "p4-default",
]);
export const isRepoMode = (value: unknown): value is DiffType =>
  typeof value === "string" &&
  (namedModes.has(value) ||
    /^(?:commit|jj-commit|worktree|gitbutler|p4-changelist):/u.test(value));
const stringMap = (value: unknown) =>
  isRecord(value) &&
  Object.values(value).every((entry) => typeof entry === "string");
const strings = (value: unknown) =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");
const gitContextShape = (value: unknown) =>
  isRecord(value) &&
  typeof value.defaultBranch === "string" &&
  typeof value.currentBranch === "string" &&
  Array.isArray(value.diffOptions) &&
  Array.isArray(value.worktrees) &&
  isRecord(value.availableBranches) &&
  strings(value.availableBranches.local) &&
  strings(value.availableBranches.remote);
const isPayload = (value: unknown): value is ReviewCheckpoint["payload"] =>
  isRecord(value) &&
  typeof value.rawPatch === "string" &&
  typeof value.snapshotId === "string" &&
  typeof value.gitRef === "string" &&
  typeof value.base === "string" &&
  isRepoMode(value.diffType) &&
  typeof value.hideWhitespace === "boolean" &&
  gitContextShape(value.gitContext);
export const checkpointPayload = (value: unknown) => {
  if (!isPayload(value)) {
    throw new TypeError("Invalid checkpoint payload");
  }
  return value;
};
const textOrNull = (value: unknown) =>
  typeof value === "string" || value === null;
export const isCheckpointFile = (
  value: unknown
): value is ReviewCheckpoint["files"][string] =>
  isRecord(value) &&
  textOrNull(value.oldContent) &&
  textOrNull(value.newContent);
const isCheckpoint = (value: unknown): value is ReviewCheckpoint =>
  isRecord(value) &&
  value.v === 1 &&
  typeof value.id === "string" &&
  isPayload(value.payload) &&
  isRecord(value.files) &&
  Object.values(value.files).every(isCheckpointFile) &&
  isRecord(value.viewedState) &&
  strings(value.viewedState.viewedFiles) &&
  strings(value.viewedState.suppressedFiles) &&
  (value.fileIdentities === undefined || stringMap(value.fileIdentities)) &&
  (value.progress === null ||
    (isRecord(value.progress) &&
      typeof value.progress.key === "string" &&
      stringMap(value.progress.fingerprints)));
