import { execFile, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  copyFile,
  mkdtemp,
  realpath,
  rm,
  stat,
  utimes,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { turnSessionId } from "@plannotator/core/agent-session";

import { required, hasValue, isRecord } from "./project.ts";
import type { GitContext } from "./review-core";
import { fromCallback } from "./single-flight";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Use only the explicitly launching session, never the newest session on disk. */
export const reviewTurnSession = (
  env: NodeJS.ProcessEnv = process.env
): string | undefined => turnSessionId(env);

const git = async (
  cwd: string,
  args: string[],
  index?: string
): Promise<string> => {
  const stdout = await fromCallback<string>((resolve, reject) => {
    execFile(
      "git",
      ["--no-pager", "-c", "color.ui=false", ...args],
      {
        cwd,
        timeout: 20_000,
        maxBuffer: 1024 * 1024,
        env: {
          ...process.env,
          ...(hasValue(index) && { GIT_INDEX_FILE: index }),
        },
      },
      (error, output) => {
        if (error) {
          reject(error);
        } else {
          resolve(output);
        }
      }
    );
  });
  return stdout.replace(/\r?\n$/u, "");
};

const ref = async (cwd: string, name: string): Promise<string | null> => {
  try {
    return await git(cwd, ["rev-parse", "--verify", "--quiet", name]);
  } catch {
    return null;
  }
};

const location = async (cwd: string, session: string) => {
  if (!UUID.test(session)) {
    throw new Error("Invalid review turn session");
  }
  let root: string;
  try {
    root = await realpath(await git(cwd, ["rev-parse", "--show-toplevel"]));
  } catch {
    return null;
  }
  // Linked worktrees share refs, but must not share turn snapshots.
  const key = createHash("sha256").update(`${root}\0${session}`).digest("hex");
  const prefix = `refs/plannotator/turns/${key}`;
  return {
    root,
    before: `${prefix}/before`,
    latest: `${prefix}/latest`,
    stopped: `${prefix}/stopped`,
    previous: `${prefix}/previous`,
    legacy: `${prefix}/legacy`,
    bounded: `${prefix}/bounded`,
  };
};

export const readReviewTurn = async (
  cwd: string,
  session: string
): Promise<string | null> => {
  const loc = await location(cwd, session);
  return loc ? await ref(loc.root, `${loc.latest}^{commit}`) : null;
};

/** Keep every advertised turn readable until this review closes, even after Git GC. */
export const createReviewTurnPins = () => {
  // shortcut: abrupt process death can leave pins; add lease cleanup if stale pins accumulate.
  const prefix = `refs/plannotator/reviews/${randomUUID()}`;
  const refs = new Map<string, Set<string>>();
  let disposed = false;
  const dispose = () => {
    disposed = true;
    process.removeListener("exit", dispose);
    for (const [cwd, names] of refs) {
      try {
        execFileSync("git", ["update-ref", "--stdin"], {
          cwd,
          timeout: 20_000,
          input: `${[...names].map((name) => `delete ${name}`).join("\n")}\n`,
          stdio: ["pipe", "ignore", "ignore"],
        });
      } catch {
        /* Retaining an owned pin is safer than deleting another review's ref. */
      }
    }
    refs.clear();
  };
  return {
    retain(context: GitContext | undefined) {
      if (
        disposed ||
        !context ||
        (context.vcsType && context.vcsType !== "git")
      ) {
        return;
      }
      const cwd = context.root ?? context.cwd;
      if (!hasValue(cwd)) {
        return;
      }
      for (const option of context.diffOptions) {
        if (option.label !== "Last turn changes") {
          continue;
        }
        const sha = /^commit:(?<sha>[a-f0-9]{40}|[a-f0-9]{64})$/u.exec(
          option.id
        )?.[1];
        if (!hasValue(sha)) {
          continue;
        }
        const name = `${prefix}/${createHash("sha256").update(cwd).digest("hex")}/${sha}`;
        if (refs.get(cwd)?.has(name) === true) {
          continue;
        }
        execFileSync("git", ["update-ref", name, sha, ""], {
          cwd,
          timeout: 20_000,
          stdio: "ignore",
        });
        if (refs.size === 0) {
          process.once("exit", dispose);
        }
        const names = refs.get(cwd) ?? new Set<string>();
        names.add(name);
        refs.set(cwd, names);
      }
    },
    dispose,
  };
};

const updateRefs = async (cwd: string, commands: string[]) => {
  await fromCallback((resolve, reject) => {
    const child = execFile(
      "git",
      ["update-ref", "--stdin"],
      { cwd, timeout: 20_000 },
      (error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      }
    );
    required(child.stdin).on("error", reject);
    required(child.stdin).end(`${commands.join("\n")}\n`);
  });
};

const snapshotTree = async (cwd: string): Promise<string> => {
  const dir = await mkdtemp(nodePath.join(tmpdir(), "plannotator-turn-"));
  try {
    const index = nodePath.join(dir, "index");
    const sourceIndex = nodePath.resolve(
      cwd,
      await git(cwd, ["rev-parse", "--git-path", "index"])
    );
    try {
      const times = await stat(sourceIndex);
      await copyFile(sourceIndex, index);
      // Git uses the index timestamp to detect same-size edits with unchanged file stats.
      await utimes(index, times.atime, times.mtime);
    } catch (error) {
      if ((isRecord(error) ? error : {}).code !== "ENOENT") {
        throw error;
      }
      const head = await ref(cwd, "HEAD");
      await git(
        cwd,
        ["read-tree", ...(hasValue(head) ? [head] : ["--empty"])],
        index
      );
    }
    await git(cwd, ["add", "-A", "--", "."], index);
    return await git(cwd, ["write-tree"], index);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const commit = async (
  cwd: string,
  tree: string,
  parent: string | null,
  message: string
) =>
  await git(cwd, [
    "-c",
    "user.name=Plannotator",
    "-c",
    "user.email=snapshot@plannotator.invalid",
    "commit-tree",
    tree,
    ...(hasValue(parent) ? ["-p", parent] : []),
    "-m",
    message,
  ]);

/** Private refs and a temporary index leave HEAD, the real index and working files untouched. */
export const captureReviewTurn = async (
  phase: "start" | "review" | "stop",
  cwd: string,
  session: string,
  turnId?: string
): Promise<void> => {
  if (
    turnId !== undefined &&
    (!turnId || turnId.length > 200 || /[\r\n\0]/u.test(turnId))
  ) {
    throw new Error("Invalid review turn id");
  }
  const loc = await location(cwd, session);
  if (!loc) {
    return;
  }
  const before = await ref(loc.root, loc.before);
  if (phase === "start") {
    const startTurn = async () => {
      if (
        hasValue(before) &&
        hasValue(turnId) &&
        (await git(loc.root, ["show", "-s", "--format=%s", before])) === turnId
      ) {
        return;
      }
      // A failed new capture must not make the next stop use an older baseline.
      if (hasValue(before)) {
        await git(loc.root, ["update-ref", "-d", loc.before, before]);
      }
      const tree = await snapshotTree(loc.root);
      const previous = await ref(loc.root, loc.latest);
      const sha = await commit(
        loc.root,
        tree,
        null,
        turnId ?? `User turn ${randomUUID()}`
      );
      const commands = [
        `create ${loc.before} ${sha}`,
        `update ${loc.bounded} ${sha}`,
        `verify ${loc.latest} ${previous ?? "0".repeat(sha.length)}`,
      ];
      // Rollback needs one prior result, not an ancestry chain of every user turn.
      if (hasValue(previous)) {
        commands.push(`update ${loc.previous} ${previous}`);
      } else if (hasValue(await ref(loc.root, loc.previous))) {
        commands.push(`delete ${loc.previous}`);
      }
      const stopped = await ref(loc.root, loc.stopped);
      if (hasValue(stopped)) {
        commands.push(`delete ${loc.stopped} ${stopped}`);
      }
      // Pre-pin review servers may still use these SHAs; preserve the old chain once on upgrade.
      if (
        hasValue(previous) &&
        !hasValue(await ref(loc.root, loc.bounded)) &&
        !hasValue(await ref(loc.root, loc.legacy))
      ) {
        commands.push(`create ${loc.legacy} ${previous}`);
      }
      await updateRefs(loc.root, commands);
    };
    await startTurn();

    return;
  }
  if (!hasValue(before)) {
    return;
  }
  if (phase === "review" && (await ref(loc.root, loc.stopped)) === before) {
    return;
  }
  if (
    hasValue(turnId) &&
    (await git(loc.root, ["show", "-s", "--format=%s", before])) !== turnId
  ) {
    return;
  }
  const tree = await snapshotTree(loc.root);
  const latest = await ref(loc.root, loc.latest);
  const beforeTree = await ref(loc.root, `${before}^{tree}`);
  const nextTurn = async () => {
    let next = latest;
    if (tree !== beforeTree) {
      if (
        !hasValue(latest) ||
        (await ref(loc.root, `${latest}^`)) !== before ||
        (await ref(loc.root, `${latest}^{tree}`)) !== tree
      ) {
        next = await commit(loc.root, tree, before, "Last turn changes");
      }
    } else if (
      hasValue(latest) &&
      (await ref(loc.root, `${latest}^`)) === before
    ) {
      // A turn can be previewed mid-edit and then revert everything it changed.
      next =
        (await ref(loc.root, `${before}^`)) ??
        (await ref(loc.root, loc.previous));
    }
    return next;
  };
  const next = await nextTurn();

  // Compare-and-swap refuses an overlapping newer turn; it cannot publish this stale capture.
  const commands = [`verify ${loc.before} ${before}`];
  if (next === latest) {
    commands.push(
      `verify ${loc.latest} ${latest ?? "0".repeat(before.length)}`
    );
  } else {
    commands.push(
      hasValue(next)
        ? `update ${loc.latest} ${next} ${latest ?? "0".repeat(before.length)}`
        : `delete ${loc.latest} ${latest}`
    );
  }
  // Stop can re-enter after another hook requests more work in the same turn.
  if (phase === "stop") {
    commands.push(`update ${loc.stopped} ${before}`);
  }
  await updateRefs(loc.root, commands);
};
