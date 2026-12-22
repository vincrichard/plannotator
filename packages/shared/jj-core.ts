import nodePath from "node:path";

import { hasValue, isRecord } from "./project.ts";
import {
  JJ_TRUNK_REVSET,
  jjCommitRevset,
  jjLineBaseRevset,
  parseJjCommitDiffType,
  parseRemoteBookmark,
  validateFilePath,
} from "./review-core";
import type {
  DiffResult,
  DiffType,
  DiffSide,
  FileBytesRead,
  GitBytesCommandResult,
  GitCommandResult,
  GitContext,
  GitDiffOptions,
  JjEvoLogEntry,
  JjLineBaseResolution,
  JjRevisionInfo,
} from "./review-core";
import { attempts } from "./single-flight";

export {
  JJ_TRUNK_REVSET,
  jjCompareTargetRevset,
  jjLineBaseRevset,
  parseRemoteBookmark,
  type JjEvoLogEntry,
  type JjLineBaseResolution,
  type JjRevisionInfo,
} from "./review-core";

/**
 * Global options every runtime prepends to a `jj` command, so output Plannotator
 * parses never carries ANSI color or goes to a pager, whatever the user's
 * `ui.color` / `ui.paginate` say (#1661). `ui.color = "always"` colors
 * `jj diff --git` even through a pipe; `--color=never` overrides it.
 */
export const JJ_COLOR_FREE_ARGS: readonly string[] = Object.freeze([
  "--color=never",
  "--no-pager",
]);

export interface ReviewJjRuntime {
  runJj: (
    args: string[],
    options?: {
      cwd?: string | undefined;
      timeoutMs?: number | undefined;
      maxOutputBytes?: number | undefined;
    }
  ) => Promise<GitCommandResult>;
  /** `runJj` with undecoded stdout (image previews). Optional: absent means unavailable. */
  runJjBytes?: (
    args: string[],
    options?: {
      cwd?: string | undefined;
      timeoutMs?: number | undefined;
      maxOutputBytes?: number | undefined;
    }
  ) => Promise<GitBytesCommandResult>;
}

// `reachable(@, mutable())` is JJ's definition of the stack being worked on.
// Its root parents are where that line diverged from immutable history. A
// criss-cross history can have several equally valid fork points; requiring
// exactly one prevents timestamp order from silently choosing review content.
const JJ_LINE_BASE_CANDIDATES_REVSET =
  "fork_point(roots(reachable(@, mutable()))-)";
const JJ_LINE_BASE_REVSET = `exactly(${JJ_LINE_BASE_CANDIDATES_REVSET}, 1)`;
const JJ_LINE_BASE_TEMPLATE =
  'json(bookmarks) ++ "\\t" ++ commit_id ++ "\\t" ++ json(description.first_line()) ++ "\\n"';

// `jj git push --change` mints bookmarks under `git.push-bookmark-prefix`
// (default `push-`). They name one change, not a line of work, so they are
// never a useful review base. They reach the fork point in practice: a
// colleague's pushed change bookmark arrives as an untracked remote bookmark,
// which makes its commit immutable and therefore a candidate base, and the
// reviewer would be told they are comparing against `push-vmopwunwxopv@origin`.
const JJ_GENERATED_PUSH_BOOKMARK_PREFIX = "push-";

// `commit_id` renders in full, so an all-zero id is the virtual root commit.
// A repo with no immutable history forks there, and a 40-zero hash means
// nothing to a reviewer, so keep the `trunk()` sentinel for that case.
const JJ_ROOT_COMMIT_ID = /^0+$/u;

export const detectJjWorkspace = async (
  runtime: ReviewJjRuntime,
  cwd?: string
): Promise<string | null> => {
  const result = await runtime.runJj(["workspace", "root"], { cwd });
  return result.exitCode === 0 ? result.stdout.trim() || null : null;
};

const queryJjLineBases = async (
  runtime: ReviewJjRuntime,
  revset: string,
  cwd?: string
) =>
  await runtime.runJj(
    ["log", "--no-graph", "-r", revset, "-T", JJ_LINE_BASE_TEMPLATE],
    { cwd }
  );

const isGeneratedPushBookmark = (target: string): boolean => {
  const name = parseRemoteBookmark(target)?.name ?? target;
  return name.startsWith(JJ_GENERATED_PUSH_BOOKMARK_PREFIX);
};

const parseJjResolvedBookmarks = (value: string): string[] => {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) {
      return [];
    }

    const local: string[] = [];
    const remote: string[] = [];

    for (const bookmark of parsed) {
      if (typeof bookmark === "string") {
        local.push(bookmark);
        continue;
      }

      if (!isRecord(bookmark)) {
        continue;
      }

      const name = typeof bookmark.name === "string" ? bookmark.name : null;
      if (!hasValue(name)) {
        continue;
      }

      const remoteName =
        typeof bookmark.remote === "string" ? bookmark.remote : null;
      if (hasValue(remoteName)) {
        remote.push(`${name}@${remoteName}`);
        continue;
      }

      local.push(name);
    }

    return [...remote, ...local];
  } catch {
    return [];
  }
};

const splitJjTemplateRecords = (stdout: string): string[] =>
  stdout.split(/\n|\\n/gu);

const splitJjTemplateFields = (line: string, expected = 2): string[] | null => {
  const fields = line.includes("\t") ? line.split("\t") : line.split("\\t");
  return fields.length >= expected ? fields : null;
};

const parseSerializedJjString = (value: string): string | null => {
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "string" ? parsed : null;
  } catch {
    return null;
  }
};

const parseJjLineBaseRecords = (stdout: string): JjRevisionInfo[] => {
  const revisions: JjRevisionInfo[] = [];
  for (const record of splitJjTemplateRecords(stdout)) {
    if (!record) {
      continue;
    }
    const fields = splitJjTemplateFields(record, 3);
    if (!fields) {
      continue;
    }
    const [bookmarksField, commitIdField, subjectField] = fields;
    const commitId = commitIdField?.trim();
    if (
      !hasValue(commitId) ||
      bookmarksField === undefined ||
      subjectField === undefined
    ) {
      continue;
    }
    const bookmarks = parseJjResolvedBookmarks(bookmarksField).filter(
      (name) => !isGeneratedPushBookmark(name)
    );
    revisions.push({
      commitId,
      bookmarks,
      subject: parseSerializedJjString(subjectField) ?? "",
    });
  }
  return revisions;
};

const firstErrorLine = (stderr: string): string | undefined => {
  const line = stderr
    .split("\n")
    .find((value) => value.trim().length > 0)
    ?.trim();
  if (!hasValue(line)) {
    return undefined;
  }
  return line.length > 200 ? `${line.slice(0, 200)}...` : line;
};

export const resolveJjLineBase = async (
  runtime: ReviewJjRuntime,
  cwd?: string
): Promise<JjLineBaseResolution> => {
  const result = await queryJjLineBases(runtime, JJ_LINE_BASE_REVSET, cwd);
  if (result.exitCode === 0) {
    const [revision] = parseJjLineBaseRecords(result.stdout);
    if (!revision || JJ_ROOT_COMMIT_ID.test(revision.commitId)) {
      return {
        kind: "unavailable",
        reason: "The line of work starts at the repository root.",
      };
    }
    return { kind: "resolved", revision };
  }

  // `exactly(..., 1)` deliberately rejects both an empty set and a set with
  // several fork points. Query the candidates only after that rejection so
  // the normal path remains one repository lookup.
  const candidatesResult = await queryJjLineBases(
    runtime,
    JJ_LINE_BASE_CANDIDATES_REVSET,
    cwd
  );
  if (candidatesResult.exitCode !== 0) {
    return {
      kind: "unavailable",
      reason:
        firstErrorLine(result.stderr) ??
        "Jujutsu could not resolve a line-of-work base.",
    };
  }

  const candidates = parseJjLineBaseRecords(candidatesResult.stdout).filter(
    (revision) => !JJ_ROOT_COMMIT_ID.test(revision.commitId)
  );
  if (candidates.length > 1) {
    return { kind: "ambiguous", candidates };
  }
  const [onlyCandidate] = candidates;
  if (candidates.length === 1 && onlyCandidate) {
    return { kind: "resolved", revision: onlyCandidate };
  }
  return {
    kind: "unavailable",
    reason: "Jujutsu could not find a line-of-work base.",
  };
};

export const parseJjBookmarkList = (stdout: string): string[] => {
  const seen = new Set<string>();
  const bookmarks: string[] = [];

  for (const rawLine of splitJjTemplateRecords(stdout)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }

    const bookmark = parseSerializedJjString(line);
    if (!hasValue(bookmark) || seen.has(bookmark)) {
      continue;
    }

    seen.add(bookmark);
    bookmarks.push(bookmark);
  }

  return bookmarks;
};

export const parseJjRemoteBookmarkList = (stdout: string): string[] => {
  const seen = new Set<string>();
  const bookmarks: string[] = [];

  for (const rawLine of splitJjTemplateRecords(stdout)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }

    const fields = splitJjTemplateFields(line);
    if (!fields) {
      continue;
    }

    const [nameField, remoteField] = fields;
    if (nameField === undefined || remoteField === undefined) {
      continue;
    }
    const name = parseSerializedJjString(nameField);
    const remote = parseSerializedJjString(remoteField);
    if (!hasValue(name) || !hasValue(remote)) {
      continue;
    }

    const bookmark = `${name}@${remote}`;
    if (seen.has(bookmark)) {
      continue;
    }

    seen.add(bookmark);
    bookmarks.push(bookmark);
  }

  return bookmarks;
};

const listJjCompareTargets = async (
  runtime: ReviewJjRuntime,
  cwd?: string
): Promise<{ local: string[]; remote: string[] }> => {
  const [localResult, remoteResult] = await Promise.all([
    runtime.runJj(
      [
        "bookmark",
        "list",
        "--sort",
        "committer-date-",
        "--sort",
        "name",
        "-T",
        "if(remote, '', if(present, json(name) ++ '\\n', ''))",
      ],
      { cwd }
    ),
    runtime.runJj(
      [
        "bookmark",
        "list",
        "--all-remotes",
        "--sort",
        "committer-date-",
        "--sort",
        "name",
        "-T",
        "if(remote, if(present, json(name) ++ '\\t' ++ json(remote) ++ '\\n', ''), '')",
      ],
      { cwd }
    ),
  ]);

  const local =
    localResult.exitCode === 0 ? parseJjBookmarkList(localResult.stdout) : [];
  const remote =
    remoteResult.exitCode === 0
      ? parseJjRemoteBookmarkList(remoteResult.stdout)
      : [];

  return {
    local,
    remote,
  };
};

/**
 * Returns the evolution log for the current change (`@`), newest-first.
 * Each entry represents a previous state of the same change ID.
 * Returns an empty array if evolog is unavailable or the change has no history.
 */
export const getJjEvoLogEntries = async (
  runtime: ReviewJjRuntime,
  cwd?: string
): Promise<JjEvoLogEntry[]> => {
  // Template uses CommitEvolutionEntry type: each field is accessed via `commit.*`.
  const result = await runtime.runJj(
    [
      "evolog",
      "--no-graph",
      "-r",
      "@",
      "-T",
      'commit.commit_id().short(12) ++ "\t" ++ commit.description().first_line() ++ "\t" ++ commit.author().timestamp().ago() ++ "\n"',
    ],
    { cwd }
  );

  if (result.exitCode !== 0) {
    return [];
  }

  const entries: JjEvoLogEntry[] = [];
  for (const rawLine of result.stdout.split("\n")) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    const tabIdx = line.indexOf("\t");
    if (tabIdx === -1) {
      continue;
    }
    const commitId = line.slice(0, tabIdx);
    const rest = line.slice(tabIdx + 1);
    const tab2 = rest.indexOf("\t");
    const description = tab2 === -1 ? rest : rest.slice(0, tab2);
    const age = tab2 === -1 ? undefined : rest.slice(tab2 + 1);
    if (commitId) {
      entries.push({
        commitId,
        description,
        ...(age === undefined ? {} : { age }),
      });
    }
  }

  return entries;
};

export const getJjContext = async (
  runtime: ReviewJjRuntime,
  cwd?: string
): Promise<GitContext> => {
  const root = await detectJjWorkspace(runtime, cwd);
  const targets = await listJjCompareTargets(runtime, root ?? cwd);
  const jjLineBase = await resolveJjLineBase(runtime, root ?? cwd);
  const defaultTarget =
    jjLineBase.kind === "resolved"
      ? jjLineBase.revision.commitId
      : JJ_TRUNK_REVSET;
  const contextCwd = root ?? cwd;
  const diffAvailability =
    jjLineBase.kind === "resolved"
      ? undefined
      : {
          "jj-line": {
            fallbackDiffType: "jj-current",
            message:
              jjLineBase.kind === "ambiguous"
                ? "Jujutsu found multiple possible line-of-work bases. Showing Current change instead."
                : `${jjLineBase.reason} Showing Current change instead.`,
            ...(jjLineBase.kind === "ambiguous" && {
              candidates: jjLineBase.candidates.map((candidate) => ({
                revision: candidate.commitId,
                labels: candidate.bookmarks,
                subject: candidate.subject,
              })),
            }),
          },
        };

  const evologs = await getJjEvoLogEntries(runtime, root ?? cwd);

  return {
    currentBranch: "",
    defaultBranch: defaultTarget,
    diffOptions: [
      { id: "jj-current", label: "Current change" },
      { id: "jj-last", label: "Last change" },
      { id: "jj-line", label: "Line of work" },
      ...(evologs.length >= 2
        ? [{ id: "jj-evolog", label: "Evolution diff" }]
        : []),
      { id: "jj-all", label: "All files" },
    ],
    worktrees: [],
    availableBranches: targets,
    compareTarget: {
      diffTypes: ["jj-line"],
      fallback: defaultTarget,
      picker: {
        rowLabel: "from revision",
        triggerLabel: "revision",
        triggerTitlePrefix: "Compare against",
        searchPlaceholder: "Search bookmarks...",
        emptyText: "No bookmarks match.",
        localGroupLabel: "Bookmarks",
        remoteGroupLabel: "Remote bookmarks",
      },
    },
    ...(hasValue(contextCwd)
      ? { repository: { displayFallback: nodePath.basename(contextCwd) } }
      : {}),
    ...(diffAvailability ? { diffAvailability } : {}),
    ...(contextCwd === undefined ? {} : { cwd: contextCwd }),
    vcsType: "jj",
    jjLineBase,
    ...(evologs.length >= 2 ? { jjEvologs: evologs } : {}),
  };
};

export const isJjSnapshotDiffType = (diffType: string): boolean =>
  diffType === "jj-current" ||
  diffType === "jj-last" ||
  diffType === "jj-line" ||
  diffType === "jj-evolog" ||
  parseJjCommitDiffType(diffType) !== null;

/**
 * One end of an analysis snapshot, expressed so a merge revision cannot make it
 * ambiguous.
 *
 * `jj diff --from/--to` take exactly ONE revision. The parent shorthands do not
 * guarantee that: `@-` is `parents(@)`, so on a merge revision both `@-` and
 * `parents(@-)` resolve to several revisions and jj rejects the command
 * outright ("resolved to more than one revision") — even though the visible
 * `jj diff -r @` review still renders. Parent hops are therefore never encoded
 * as revsets; they are walked first-parent-first against the repository, which
 * is the same side `getJjFileContentsForDiff` already expands merges on.
 */
export interface JjSnapshotEndpoint {
  /** Revset that must itself resolve to a single revision (`@`, a commit id, …). */
  revset: string;
  /** First-parent hops to walk from `revset`. Zero uses `revset` verbatim. */
  firstParentSteps: number;
}

export const getJjSnapshotRevsets = (
  diffType: DiffType,
  compareTarget: string
): { from: JjSnapshotEndpoint; to: JjSnapshotEndpoint } | null => {
  if (diffType === "jj-current") {
    return {
      from: { revset: "@", firstParentSteps: 1 },
      to: { revset: "@", firstParentSteps: 0 },
    };
  } else if (diffType === "jj-last") {
    return {
      from: { revset: "@", firstParentSteps: 2 },
      to: { revset: "@", firstParentSteps: 1 },
    };
  } else if (diffType === "jj-line") {
    return {
      from: {
        revset: jjLineBaseRevset(
          compareTarget.length > 0 ? compareTarget : JJ_TRUNK_REVSET
        ),
        firstParentSteps: 0,
      },
      to: { revset: "@", firstParentSteps: 0 },
    };
  } else if (diffType === "jj-evolog") {
    return compareTarget.length > 0
      ? {
          from: { revset: compareTarget, firstParentSteps: 0 },
          to: { revset: "@", firstParentSteps: 0 },
        }
      : null;
  }
  {
    const commit = parseJjCommitDiffType(diffType);
    if (!commit) {
      return null;
    }
    const revset = jjCommitRevset(commit.commitId);
    return {
      from: { revset, firstParentSteps: 1 },
      to: { revset, firstParentSteps: 0 },
    };
  }
};

/**
 * The FIRST parent's commit id. jj lists a merge's parents in the order they
 * were given to `jj new`, so index 0 is stable across invocations — unlike
 * `heads()`/`latest()`, which order by graph shape or timestamp.
 */
const resolveJjFirstParentCommitId = async (
  runtime: ReviewJjRuntime,
  revision: string,
  cwd?: string
): Promise<string | null> => {
  const result = await runtime.runJj(
    [
      "--ignore-working-copy",
      "log",
      "--no-graph",
      "-r",
      revision,
      "-T",
      'parents.map(|p| p.commit_id()).join("\n")',
    ],
    { cwd }
  );
  if (result.exitCode !== 0) {
    throw new Error(
      firstErrorLine(result.stderr) ??
        "Jujutsu could not resolve the snapshot revision."
    );
  }
  return (
    result.stdout
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean) ?? null
  );
};

/** Resolve one endpoint to a revision `jj diff` accepts as a single argument. */
export const resolveJjSnapshotEndpoint = async (
  runtime: ReviewJjRuntime,
  endpoint: JjSnapshotEndpoint,
  cwd?: string
): Promise<string> => {
  let revision = endpoint.revset;
  for await (const _step of attempts(endpoint.firstParentSteps)) {
    const parent = await resolveJjFirstParentCommitId(runtime, revision, cwd);
    if (!hasValue(parent)) {
      throw new Error(
        "This Jujutsu revision has no parent revision to compare against."
      );
    }
    revision = parent;
  }
  return revision;
};

/**
 * Whether a jj-commit id is still the CURRENT version of its change:
 * `visible`, `hidden` (rewritten or abandoned; the id still resolves), or
 * `gone` (no longer resolves at all).
 */
const getJjCommitVisibility = async (
  runtime: ReviewJjRuntime,
  commitId: string,
  cwd?: string
): Promise<"visible" | "hidden" | "gone"> => {
  const result = await runtime.runJj(
    [
      "log",
      "--no-graph",
      "-r",
      `${jjCommitRevset(commitId)} & ::visible_heads()`,
      "-T",
      'commit_id ++ "\n"',
    ],
    { cwd }
  );
  if (result.exitCode !== 0) {
    return "gone";
  }
  return result.stdout.trim() ? "visible" : "hidden";
};

/**
 * Point a `jj-commit:<id>` whose revision was rewritten at the change's
 * current version. jj rewrites a mutable revision on every edit — the
 * working copy on every save — so a reviewer who opened `@` from the Commits
 * rail would otherwise keep reading the frozen pre-edit snapshot. Visible,
 * abandoned, and divergent revisions (no single successor) are returned
 * unchanged; any other diff type passes through.
 */
export const canonicalizeJjCommitDiffType = async (
  runtime: ReviewJjRuntime,
  diffType: string,
  cwd?: string
): Promise<string> => {
  const commit = parseJjCommitDiffType(diffType);
  if (!commit) {
    return diffType;
  }
  if (
    (await getJjCommitVisibility(runtime, commit.commitId, cwd)) !== "hidden"
  ) {
    return diffType;
  }
  const change = await runtime.runJj(
    [
      "log",
      "--no-graph",
      "-r",
      jjCommitRevset(commit.commitId),
      "-T",
      "change_id",
    ],
    { cwd }
  );
  const changeId = change.exitCode === 0 ? change.stdout.trim() : "";
  if (!/^[k-z]+$/u.test(changeId)) {
    return diffType;
  }
  const current = await runtime.runJj(
    [
      "log",
      "--no-graph",
      "-r",
      `change_id(${changeId})`,
      "-T",
      'commit_id ++ "\n"',
    ],
    { cwd }
  );
  const ids =
    current.exitCode === 0
      ? current.stdout
          .split("\n")
          .map((id) => id.trim())
          .filter(Boolean)
      : [];
  const [currentId] = ids;
  return ids.length === 1 &&
    currentId !== undefined &&
    /^[0-9a-f]+$/u.test(currentId)
    ? `jj-commit:${currentId}`
    : diffType;
};

const hasReviewableGitDiffChunk = (chunk: string): boolean => {
  if (/^@@@? /mu.test(chunk)) {
    return true;
  }
  return /^(?:new file mode|deleted file mode|old mode|new mode|rename from|rename to|copy from|copy to|GIT binary patch|Binary files |similarity index|dissimilarity index)/mu.test(
    chunk
  );
};

const dropHunklessGitDiffChunks = (patch: string): string => {
  if (!patch.includes("diff --git ")) {
    return patch;
  }

  const chunks = patch.split(/^diff --git /mu);
  const prefix = chunks.shift() ?? "";
  const filtered = chunks
    .filter(hasReviewableGitDiffChunk)
    .map((chunk) => `diff --git ${chunk}`)
    .join("");

  return `${prefix}${filtered}`;
};

/**
 * `jj-commit:<commit id>` — one revision against its FIRST parent, the same
 * shape as git's `commit:<sha>`. Not `jj diff -r`: on a merge that renders the
 * revision against the auto-merge of all its parents, a different changeset
 * from the first-parent one the Commits rail walks. A revision whose only
 * parent is the virtual root diffs against root's empty tree.
 */
const runJjCommitDiff = async (
  runtime: ReviewJjRuntime,
  commitId: string,
  cwd?: string,
  options?: GitDiffOptions
): Promise<DiffResult> => {
  const revset = jjCommitRevset(commitId);
  const header = await runtime.runJj(
    [
      "log",
      "--no-graph",
      "-r",
      revset,
      "-T",
      'change_id.short(8) ++ "\t" ++ json(description.first_line()) ++ "\t" ++ parents.map(|p| p.commit_id()).join(",") ++ "\n"',
    ],
    { cwd }
  );
  const fields =
    header.exitCode === 0 ? header.stdout.trim().split("\t") : null;
  const [changeId, subjectField, parentIds] = fields ?? [];
  if (
    changeId === undefined ||
    subjectField === undefined ||
    parentIds === undefined
  ) {
    return {
      patch: "",
      label: `Commit ${commitId.slice(0, 12)}`,
      error:
        firstErrorLine(header.stderr) ??
        "Jujutsu could not resolve this revision.",
    };
  }
  const subject = parseSerializedJjString(subjectField) ?? "";
  const label = subject
    ? `Commit ${changeId} — ${subject}`
    : `Commit ${changeId}`;
  const parent = parentIds
    .split(",")
    .map((id) => id.trim())
    .find(Boolean);
  const from =
    hasValue(parent) && !JJ_ROOT_COMMIT_ID.test(parent)
      ? jjCommitRevset(parent)
      : "root()";

  const whitespaceArgs = options?.hideWhitespace === true ? ["-w"] : [];
  const result = await runtime.runJj(
    ["diff", "--git", ...whitespaceArgs, "--from", from, "--to", revset],
    { cwd }
  );
  if (result.exitCode !== 0) {
    const error = firstErrorLine(result.stderr);
    return { patch: "", label, ...(error === undefined ? {} : { error }) };
  }
  const patch =
    options?.hideWhitespace === true
      ? dropHunklessGitDiffChunks(result.stdout)
      : result.stdout;
  return { patch, label };
};

export const getJjDiffArgs = (
  diffType: DiffType,
  compareTarget: string,
  options?: GitDiffOptions
): { args: string[]; label: string } | null => {
  const whitespaceArgs = options?.hideWhitespace === true ? ["-w"] : [];

  if (diffType === "jj-current") {
    return {
      args: ["diff", "--git", ...whitespaceArgs, "-r", "@"],
      label: "Current change",
    };
  } else if (diffType === "jj-last") {
    return {
      args: ["diff", "--git", ...whitespaceArgs, "-r", "@-"],
      label: "Last change",
    };
  } else if (diffType === "jj-line") {
    return {
      args: [
        "diff",
        "--git",
        ...whitespaceArgs,
        "--from",
        jjLineBaseRevset(compareTarget),
        "--to",
        "@",
      ],
      // A frozen full commit id would render as 40+ hex chars in the
      // header label; show the short form like jj itself does.
      label: `Line of work vs ${/^[0-9a-f]{40,64}$/u.test(compareTarget) ? compareTarget.slice(0, 12) : compareTarget}`,
    };
  } else if (diffType === "jj-evolog") {
    // compareTarget is the short commit ID of an older evolog entry.
    // Diff from that historical state to the current working copy.
    return {
      args: [
        "diff",
        "--git",
        ...whitespaceArgs,
        "--from",
        compareTarget,
        "--to",
        "@",
      ],
      label: `Evolution diff from ${compareTarget.slice(0, 8)}`,
    };
  } else if (diffType === "jj-all") {
    return {
      args: [
        "diff",
        "--git",
        ...whitespaceArgs,
        "--from",
        "root()",
        "--to",
        "@",
      ],
      label: "All files",
    };
  }

  return null;
};

export const runJjDiff = async (
  runtime: ReviewJjRuntime,
  diffType: DiffType,
  defaultBranch: string,
  cwd?: string,
  options?: GitDiffOptions
): Promise<DiffResult> => {
  const commit = parseJjCommitDiffType(diffType);
  if (commit) {
    return await runJjCommitDiff(runtime, commit.commitId, cwd, options);
  }

  let compareTarget =
    defaultBranch.length > 0 ? defaultBranch : JJ_TRUNK_REVSET;

  // For evolog diffs, when no explicit base is provided, default to the
  // second evolog entry (the previous state of the current change).
  if (diffType === "jj-evolog" && defaultBranch.length === 0) {
    const evologs = await getJjEvoLogEntries(runtime, cwd);
    const [, previousEvolog] = evologs;
    if (!previousEvolog) {
      return {
        patch: "",
        label: "Evolution diff",
        error: "No previous evolution found",
      };
    }
    compareTarget = previousEvolog.commitId;
  }

  const args = getJjDiffArgs(diffType, compareTarget, options);
  if (!args) {
    return { patch: "", label: "Unknown diff type" };
  }

  const result = await runtime.runJj(args.args, { cwd });
  if (result.exitCode !== 0) {
    const error = firstErrorLine(result.stderr);
    return {
      patch: "",
      label: args.label,
      ...(error === undefined ? {} : { error }),
    };
  }

  const patch =
    options?.hideWhitespace === true
      ? dropHunklessGitDiffChunks(result.stdout)
      : result.stdout;
  return { patch, label: args.label };
};

// --- Diff staleness fingerprint ---------------------------------------------
// jj snapshots the working copy on every command invocation, so `@`'s commit
// id reflects the CURRENT file state — a working-copy edit changes it. That
// makes commit ids a complete content fingerprint for every jj mode. `null`
// means "cannot fingerprint" (callers treat as always-fresh).
export const getJjDiffFingerprint = async (
  runtime: ReviewJjRuntime,
  diffType: DiffType,
  defaultBranch: string,
  cwd?: string
): Promise<string | null> => {
  const idOf = async (rev: string): Promise<string | null> => {
    const result = await runtime.runJj(
      ["log", "-r", rev, "--no-graph", "-T", "commit_id"],
      { cwd }
    );
    return result.exitCode === 0 ? result.stdout.trim() || null : null;
  };

  try {
    if (diffType === "jj-current" || diffType === "jj-all") {
      const id = await idOf("@");
      return hasValue(id) ? `jj:${diffType}:${id}` : null;
    } else if (diffType === "jj-last") {
      const id = await idOf("@-");
      return hasValue(id) ? `jj:${diffType}:${id}` : null;
    } else if (diffType === "jj-line") {
      const compareTarget =
        defaultBranch.length > 0 ? defaultBranch : JJ_TRUNK_REVSET;
      const current = await idOf("@");
      const base = await idOf(jjLineBaseRevset(compareTarget));
      return hasValue(current) && hasValue(base)
        ? `jj:${diffType}:${base}:${current}`
        : null;
    } else if (diffType === "jj-evolog") {
      // Evolog diffs render `--from <historical entry> --to @`: the
      // historical end is immutable, but @ is the LIVE working copy — every
      // edit moves it and changes the patch. Fingerprint BOTH ends.
      const current = await idOf("@");
      if (!hasValue(current)) {
        return null;
      }
      if (defaultBranch.length > 0) {
        return `jj:${diffType}:${defaultBranch}:${current}`;
      }
      const evologs = await getJjEvoLogEntries(runtime, cwd);
      const [, previousEvolog] = evologs;
      return previousEvolog
        ? `jj:${diffType}:auto:${previousEvolog.commitId}:${current}`
        : null;
    }
    {
      // jj-commit: the id's content never changes, but jj REWRITES a
      // mutable revision on every edit (the working copy on every snapshot,
      // which this very query triggers) and the old id keeps resolving as a
      // hidden commit. So the fingerprint tracks visibility: a rewritten
      // revision reads stale, and Refresh lands on its successor
      // (canonicalizeJjCommitDiffType).
      const commit = parseJjCommitDiffType(diffType);
      if (!commit) {
        return null;
      }
      const state = await getJjCommitVisibility(runtime, commit.commitId, cwd);
      return `jj:jj-commit:${commit.commitId}:${state}`;
    }
  } catch {
    return null;
  }
};

interface JjSideRevs {
  cwd?: string | undefined;
  old: { rev: string; path: string } | null;
  new: { rev: string; path: string } | null;
}

const resolveJjParent = async (
  runtime: ReviewJjRuntime,
  rev: string,
  cwd?: string
): Promise<string | null> => {
  const result = await runtime.runJj(
    [
      "log",
      "-r",
      rev,
      "--no-graph",
      "-T",
      "parents.map(|p| p.change_id()).join(' ')",
      "--limit",
      "1",
    ],
    { cwd }
  );
  const parent = result.stdout.trim().split(/\s+/u).find(Boolean);
  return result.exitCode === 0 && hasValue(parent) ? parent : null;
};
const side = (rev: string, path: string) => ({ rev, path });

/**
 * Which revision each side of a changed file is, per jj diff type: one table
 * behind both the text reader (hunk expansion) and the byte reader (image
 * previews). Null for an unknown diff type.
 */
const resolveJjSideRevs = async (
  runtime: ReviewJjRuntime,
  diffType: DiffType,
  defaultBranch: string,
  filePath: string,
  oldPath?: string,
  cwd?: string
): Promise<JjSideRevs | null> => {
  validateFilePath(filePath);
  if (hasValue(oldPath)) {
    validateFilePath(oldPath);
  }

  const oldFilePath =
    oldPath === undefined || oldPath.length === 0 ? filePath : oldPath;
  const root = await detectJjWorkspace(runtime, cwd);
  const fileCwd = root ?? cwd;

  if (diffType === "jj-current") {
    return {
      cwd: fileCwd,
      old: side("@-", oldFilePath),
      new: side("@", filePath),
    };
  } else if (diffType === "jj-last") {
    const parentRev = await resolveJjParent(runtime, "@-", fileCwd);
    return {
      cwd: fileCwd,
      old: hasValue(parentRev) ? side(parentRev, oldFilePath) : null,
      new: side("@-", filePath),
    };
  } else if (diffType === "jj-line") {
    const compareTarget =
      defaultBranch.length > 0 ? defaultBranch : JJ_TRUNK_REVSET;
    return {
      cwd: fileCwd,
      old: side(jjLineBaseRevset(compareTarget), oldFilePath),
      new: side("@", filePath),
    };
  } else if (diffType === "jj-evolog") {
    // defaultBranch carries the evolog commit ID of the historical state.
    const evologRev = defaultBranch.length > 0 ? defaultBranch : "@-";
    return {
      cwd: fileCwd,
      old: side(evologRev, oldFilePath),
      new: side("@", filePath),
    };
  } else if (diffType === "jj-all") {
    return { cwd: fileCwd, old: null, new: side("@", filePath) };
  }
  {
    const commit = parseJjCommitDiffType(diffType);
    if (!commit) {
      return null;
    }
    const revset = jjCommitRevset(commit.commitId);
    // First parent, matching runJjCommitDiff. The virtual root's empty tree
    // (a revision with no real parent) reads as an absent old side.
    const parent = await resolveJjFirstParentCommitId(
      runtime,
      revset,
      fileCwd
    ).catch(() => null);
    return {
      cwd: fileCwd,
      old:
        hasValue(parent) && !JJ_ROOT_COMMIT_ID.test(parent)
          ? side(jjCommitRevset(parent), oldFilePath)
          : null,
      new: side(revset, filePath),
    };
  }
};

/**
 * A jj fileset naming exactly one repository-relative path. A bare path after
 * `--` is a fileset EXPRESSION, so a file named `a|b.png` would show `a` and
 * `b.png` (and `~`, `&`, `(`, globs and pattern prefixes likewise): a path
 * that came out of a diff, or out of a Markdown file the review shows, must
 * never be read as one. `root-file:"…"` is the literal path from the
 * workspace root, with `\` and `"` escaped and control characters written as
 * `\xHH` (jj's string-literal escapes).
 */
export const jjRootFileFileset = (path: string): string => {
  const escaped = Array.from(path, (ch) => {
    if (ch === "\\" || ch === '"') {
      return `\\${ch}`;
    }
    if ((ch.codePointAt(0) ?? 0) >= 32 && ch !== "\u007F") {
      return ch;
    }
    return `\\x${(ch[0]?.codePointAt(0) ?? Number.NaN).toString(16).padStart(2, "0")}`;
  }).join("");
  return `root-file:"${escaped}"`;
};

const jjFileContent = async (
  runtime: ReviewJjRuntime,
  rev: string,
  filePath: string,
  cwd?: string
): Promise<string | null> => {
  const result = await runtime.runJj(
    ["file", "show", "-r", rev, "--", jjRootFileFileset(filePath)],
    { cwd }
  );
  return result.exitCode === 0 ? result.stdout : null;
};

export const getJjFileContentsForDiff = async (
  runtime: ReviewJjRuntime,
  diffType: DiffType,
  defaultBranch: string,
  filePath: string,
  oldPath?: string,
  cwd?: string
): Promise<{ oldContent: string | null; newContent: string | null }> => {
  const revs = await resolveJjSideRevs(
    runtime,
    diffType,
    defaultBranch,
    filePath,
    oldPath,
    cwd
  );
  if (!revs) {
    return { oldContent: null, newContent: null };
  }
  return {
    oldContent: revs.old
      ? await jjFileContent(runtime, revs.old.rev, revs.old.path, revs.cwd)
      : null,
    newContent: revs.new
      ? await jjFileContent(runtime, revs.new.rev, revs.new.path, revs.cwd)
      : null,
  };
};

/** One side of a jj diff as raw bytes for the image preview, capped at `maxBytes`. */
export const getJjFileBytesForDiff = async (
  runtime: ReviewJjRuntime,
  diffType: DiffType,
  defaultBranch: string,
  filePath: string,
  oldPath: string | undefined,
  sideValue: DiffSide,
  maxBytes: number,
  cwd?: string
): Promise<FileBytesRead> => {
  if (!runtime.runJjBytes) {
    return { kind: "unavailable" };
  }
  const revs = await resolveJjSideRevs(
    runtime,
    diffType,
    defaultBranch,
    filePath,
    oldPath,
    cwd
  );
  if (!revs) {
    return { kind: "unavailable" };
  }
  const source = sideValue === "old" ? revs.old : revs.new;
  if (!source) {
    return { kind: "missing" };
  }
  // jj has no cheap size probe, so the byte cap is the gate: one byte over
  // the limit truncates the read and reports it as too large.
  const result = await runtime.runJjBytes(
    ["file", "show", "-r", source.rev, "--", jjRootFileFileset(source.path)],
    { cwd: revs.cwd, maxOutputBytes: maxBytes }
  );
  if (result.truncated === true) {
    return { kind: "too-large", size: maxBytes + 1 };
  }
  // `jj file show` exits 0 with no output when the fileset matches nothing.
  if (result.exitCode !== 0 || result.stdout.byteLength === 0) {
    return { kind: "missing" };
  }
  return { kind: "ok", bytes: result.stdout };
};

export const selectDefaultJjCompareTarget = async (
  runtime: ReviewJjRuntime,
  cwd?: string
): Promise<string> => {
  const resolution = await resolveJjLineBase(runtime, cwd);
  return resolution.kind === "resolved"
    ? resolution.revision.commitId
    : JJ_TRUNK_REVSET;
};
