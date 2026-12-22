import { hasValue } from "./project.ts";
/**
 * Pure, browser-safe diff-type vocabulary and parsers shared by every review
 * runtime: the `DiffType` union plus the helpers that read a diff-type id
 * (commit and worktree prefixes, JJ revsets). Moved here from
 * packages/shared/review-core.ts so browser consumers (and the guide prompt
 * builder in ./review-prompt.ts) can use them; review-core re-exports every
 * name, so existing imports are unchanged. Zero dependencies.
 */
export const JJ_TRUNK_REVSET = "trunk()";

export type DiffType =
  | "since-base"
  | "local-vs-remote"
  | "uncommitted"
  | "staged"
  | "unstaged"
  | "last-commit"
  | "jj-current"
  | "jj-last"
  | "jj-line"
  | "jj-all"
  | "jj-evolog"
  | "branch"
  | "merge-base"
  | "all"
  | `commit:${string}`
  | `jj-commit:${string}`
  | `worktree:${string}`
  | `gitbutler:${string}`
  | "static-patch"
  | "p4-default"
  | `p4-changelist:${string}`;

export const parseRemoteBookmark = (
  target: string
): { name: string; remote: string } | null => {
  const at = target.lastIndexOf("@");
  if (at <= 0 || at === target.length - 1) {
    return null;
  }
  return { name: target.slice(0, at), remote: target.slice(at + 1) };
};

// A full `commit_id`: 40 hex digits for a SHA-1 repo, 64 for SHA-256. Matching
// the full length only is deliberate, so an ordinary bookmark whose name
// happens to be hex (`cafebabe`) is still treated as a bookmark.
const JJ_FULL_COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

export const jjCompareTargetRevset = (target: string): string => {
  const remoteBookmark = parseRemoteBookmark(target);
  if (remoteBookmark) {
    return `remote_bookmarks(exact:${quoteJjString(remoteBookmark.name)}, exact:${quoteJjString(remoteBookmark.remote)})`;
  }

  // The resolved line base is a bare commit id whenever its fork point carries
  // no usable bookmark. It has no separators, so it would otherwise read as a
  // local bookmark name and build `bookmarks(exact:"<sha>")`, which resolves to
  // no revisions at all and makes the whole Line of work diff fail.
  if (JJ_FULL_COMMIT_ID.test(target)) {
    return target;
  }

  const localBookmark = parseJjBookmarkName(target);
  return hasValue(localBookmark)
    ? `bookmarks(exact:${quoteJjString(localBookmark)})`
    : target;
};

export const jjLineBaseRevset = (target: string): string => {
  const compareTarget = jjCompareTargetRevset(target);
  return `heads(::@ & ::(${compareTarget}))`;
};

const parseJjBookmarkName = (target: string): string | null => {
  if (!target || target.startsWith("@") || /[()\s]/u.test(target)) {
    return null;
  }
  return target;
};

const quoteJjString = (value: string): string => JSON.stringify(value);

// LOCKSTEP: packages/review-editor/app.tsx's activeWorktreePath memo
// hand-parses worktree: diffTypes with a COPY of this list. Adding a
// subtype here without updating that copy makes the client derive a
// different worktreePath than the server stamped on guide/tour jobs,
// silently breaking their context matching. Real fix (cleanup PR):
// extract the pure parser to a browser-safe module.
const WORKTREE_SUB_TYPES = new Set([
  "since-base",
  "local-vs-remote",
  "uncommitted",
  "staged",
  "unstaged",
  "last-commit",
  "branch",
  "merge-base",
  "all",
]);

/** Bare hex object name (full or abbreviated) — the only sha shape accepted
 * from clients before it reaches a git argv position. */
export const BARE_HEX_SHA_RE = /^[0-9a-f]{4,64}$/iu;

/**
 * Parse a `commit:<sha>` diff type — a single historical commit reviewed
 * against its first parent. The sha must be plain hex (full or abbreviated):
 * it flows from a client request into git argv positions, so anything that
 * isn't a bare object name is rejected here rather than trusted downstream
 * (`--end-of-options` already prevents flag smuggling; this keeps revspec
 * operators like `..`/`^{}` out too, so the diff is always one commit).
 */
export const parseCommitDiffType = (
  diffType: string
): { sha: string } | null => {
  if (!diffType.startsWith("commit:")) {
    return null;
  }
  const sha = diffType.slice("commit:".length);
  return BARE_HEX_SHA_RE.test(sha) ? { sha } : null;
};

/**
 * Parse a `jj-commit:<commit id>` diff type — the Jujutsu counterpart of
 * `commit:<sha>`, opened from the Commits panel in a jj session: one revision
 * against its first parent. A separate family (not `commit:`) because
 * providers claim diff types by prefix and the git provider owns `commit:`; a
 * pure jj repo has no git work tree that provider could run in. Same bare-hex
 * rule as the git family, and the id only ever reaches jj wrapped in
 * `commit_id(...)` (jjCommitRevset), so a bookmark whose name happens to be
 * hex can never shadow the revision.
 */
export const parseJjCommitDiffType = (
  diffType: string
): { commitId: string } | null => {
  if (!diffType.startsWith("jj-commit:")) {
    return null;
  }
  const commitId = diffType.slice("jj-commit:".length);
  return BARE_HEX_SHA_RE.test(commitId) ? { commitId } : null;
};

/** The revset naming exactly one jj revision by commit id (see parseJjCommitDiffType). */
export const jjCommitRevset = (commitId: string): string =>
  `commit_id(${commitId})`;

/**
 * The commit a commit-family diff type (`commit:<sha>` or
 * `jj-commit:<commit id>`, optionally worktree-composed) shows, else null —
 * the one place server code asks "is this a single-commit detour?".
 */
export const commitFamilyId = (diffType: string): string | null => {
  const effective = parseWorktreeDiffType(diffType)?.subType ?? diffType;
  return (
    parseCommitDiffType(effective)?.sha ??
    parseJjCommitDiffType(effective)?.commitId ??
    null
  );
};
const finalize = (path: string, subType: string) =>
  path === "" ? null : { path, subType };

export const parseWorktreeDiffType = (
  diffType: string
): { path: string; subType: string } | null => {
  if (!diffType.startsWith("worktree:")) {
    return null;
  }

  const rest = diffType.slice("worktree:".length);
  // `worktree:<path>:commit:<sha>` — the sub-type itself contains a colon, so
  // it can't be recognized by the single lastIndexOf(':') split below. Split
  // on the LAST ':commit:' occurrence (a path that itself ends in ':commit'
  // followed by a hex segment would be misread — accepted pathological edge).
  // An empty worktree path is never valid: it would resolve to an empty cwd,
  // and Bun.spawn({ cwd: "" }) silently runs git in the SERVER's own directory
  // rather than the target repo — leaking an unrelated checkout's diff. Treat a
  // missing path as unparseable so callers fall back to their real cwd.

  const commitIdx = rest.lastIndexOf(":commit:");
  if (commitIdx !== -1) {
    const maybeCommit = rest.slice(commitIdx + 1);
    if (parseCommitDiffType(maybeCommit)) {
      return finalize(rest.slice(0, commitIdx), maybeCommit);
    }
  }
  const lastColon = rest.lastIndexOf(":");
  if (lastColon !== -1) {
    const maybeSub = rest.slice(lastColon + 1);
    if (WORKTREE_SUB_TYPES.has(maybeSub)) {
      return finalize(rest.slice(0, lastColon), maybeSub);
    }
  }

  return finalize(rest, "uncommitted");
};
