import { describe, expect, test } from "bun:test";

import type {
  DiffResult,
  DiffType,
  GitContext,
  ReviewGitRuntime,
} from "./review-core";
import { rethrown } from "./testing/helpers";
import {
  createGitProvider,
  createVcsApi,
  resolveInitialDiffType,
} from "./vcs-core";
import type { VcsProvider } from "./vcs-core";

const context = (overrides: Partial<GitContext>): GitContext => ({
  currentBranch: "feature",
  defaultBranch: "main",
  diffOptions: [
    { id: "uncommitted", label: "Uncommitted changes" },
    { id: "merge-base", label: "Committed changes" },
  ],
  worktrees: [],
  availableBranches: { local: [], remote: [] },
  vcsType: "git",
  ...overrides,
});

const provider = (
  id: NonNullable<GitContext["vcsType"]> | "custom",
  detected: boolean | (() => boolean),
  ownedTypes: string[],
  contextOverrides: Partial<GitContext> = {},
  root?: string
): VcsProvider => {
  const isDetected = () =>
    typeof detected === "function" ? detected() : detected;
  return {
    id,
    async detect() {
      return await Promise.resolve(isDetected());
    },
    async getRoot() {
      return await Promise.resolve(isDetected() ? (root ?? "/repo") : null);
    },
    ownsDiffType(diffType: string) {
      return ownedTypes.includes(diffType);
    },
    async getContext() {
      return await Promise.resolve(
        context({
          ...(id === "custom" ? {} : { vcsType: id }),
          ...contextOverrides,
        })
      );
    },
    async runDiff(
      diffType: DiffType,
      defaultBranch: string
    ): Promise<DiffResult> {
      return await Promise.resolve({
        patch: `${id}:${diffType}:${defaultBranch}`,
        label: `${id}:${defaultBranch}`,
      });
    },
    async getFileContents() {
      return await Promise.resolve({ oldContent: id, newContent: id });
    },
  };
};

const gitRuntime: ReviewGitRuntime = {
  async getFileInfo() {
    return await Promise.resolve(null);
  },
  async readLink() {
    return await Promise.resolve(null);
  },
  async runGit() {
    return await Promise.resolve({ stdout: "", stderr: "", exitCode: 0 });
  },
  async readTextFile() {
    return await Promise.resolve(null);
  },
};

const stageFile = async () => {};

const unstageFile = async () => {};

describe("createVcsApi", () => {
  test("detects the first matching provider so jj wins colocated workspaces", async () => {
    const jj = provider("jj", true, ["jj-current"], {}, "/repo");
    const git = provider("git", true, ["uncommitted"], {}, "/repo");
    const api = createVcsApi([jj, git]);

    expect(await api.detectVcs("/repo")).toBe(jj);
    expect(await api.getVcsContext("/repo")).toMatchObject({
      vcsType: "jj",
    });
  });

  test("selects GitButler ahead of Git without changing JJ precedence", async () => {
    const jj = provider("jj", false, ["jj-current"], {}, "/repo");
    const gitButler = provider(
      "gitbutler",
      true,
      ["gitbutler:workspace"],
      {},
      "/repo"
    );
    const git = provider("git", true, ["uncommitted"], {}, "/repo");
    const api = createVcsApi([jj, gitButler, git]);

    expect(await api.detectVcs("/repo")).toBe(gitButler);
    expect(await api.getVcsContext("/repo")).toMatchObject({
      vcsType: "gitbutler",
    });

    const colocatedJj = provider("jj", true, ["jj-current"], {}, "/repo");
    const jjApi = createVcsApi([colocatedJj, gitButler, git]);
    expect(await jjApi.detectVcs("/repo")).toBe(colocatedJj);
    expect(api.vcsOwnsDiffType("gitbutler", "gitbutler:workspace")).toBe(true);
    expect(api.vcsOwnsDiffType("gitbutler", "uncommitted")).toBe(false);
  });

  test("re-detects Git to GitButler to Git transitions in a long-lived runtime", async () => {
    let gitButlerActive = false;
    const gitButler = provider(
      "gitbutler",
      () => gitButlerActive,
      ["gitbutler:workspace"],
      { diffOptions: [{ id: "gitbutler:workspace", label: "Workspace" }] },
      "/repo"
    );
    const git = provider(
      "git",
      true,
      ["uncommitted"],
      {
        diffOptions: [{ id: "uncommitted", label: "Uncommitted" }],
      },
      "/repo"
    );
    const api = createVcsApi([gitButler, git]);
    const prepare = async () =>
      await api.prepareLocalReviewDiff({
        cwd: "/repo",
        configuredDiffType: "since-base",
      });

    expect(await prepare()).toMatchObject({
      gitContext: { vcsType: "git" },
    });
    gitButlerActive = true;
    expect(await prepare()).toMatchObject({
      gitContext: { vcsType: "gitbutler" },
      diffType: "gitbutler:workspace",
    });
    gitButlerActive = false;
    expect(await prepare()).toMatchObject({
      gitContext: { vcsType: "git" },
    });
  });

  test("detects the nearest VCS root so nested Git repos beat outer JJ workspaces", async () => {
    const jj = provider("jj", true, ["jj-current"], { cwd: "/repo" }, "/repo");
    const git = provider(
      "git",
      true,
      ["uncommitted"],
      { cwd: "/repo/packages/tool" },
      "/repo/packages/tool"
    );
    const api = createVcsApi([jj, git]);

    expect(await api.detectVcs("/repo/packages/tool")).toBe(git);
    expect(await api.getVcsContext("/repo/packages/tool")).toMatchObject({
      vcsType: "git",
    });
  });

  test("detects the nearest VCS root so nested JJ workspaces beat outer Git repos", async () => {
    const jj = provider(
      "jj",
      true,
      ["jj-current"],
      { cwd: "/repo/packages/tool" },
      "/repo/packages/tool"
    );
    const git = provider(
      "git",
      true,
      ["uncommitted"],
      { cwd: "/repo" },
      "/repo"
    );
    const api = createVcsApi([jj, git]);

    expect(await api.detectVcs("/repo/packages/tool")).toBe(jj);
    expect(await api.getVcsContext("/repo/packages/tool")).toMatchObject({
      vcsType: "jj",
    });
  });

  test("continues probing providers when root detection throws", async () => {
    const brokenGit = {
      ...provider("git", true, ["uncommitted"]),
      async getRoot() {
        return await Promise.reject(new Error("git failed"));
      },
    };
    const p4 = provider("p4", true, ["p4-default"], {}, "/repo");
    const api = createVcsApi([brokenGit, p4]);

    expect(await api.detectVcs("/repo")).toBe(p4);
    expect(await api.getVcsContext("/repo")).toMatchObject({
      vcsType: "p4",
    });
  });

  test("detectManagedVcs returns null instead of falling back when no provider detects a workspace", async () => {
    const git = provider("git", false, ["uncommitted"]);
    const api = createVcsApi([git]);

    expect(await api.detectManagedVcs("/not-a-repo")).toBeNull();
    expect(await api.detectVcs("/not-a-repo")).toBe(git);
  });

  test("detectManagedVcs respects forced VCS selection without throwing", async () => {
    const jj = provider("jj", true, ["jj-current"], {}, "/repo");
    const git = provider("git", false, ["uncommitted"]);
    const api = createVcsApi([jj, git]);

    expect(await api.detectManagedVcs("/repo", "git")).toBeNull();
    expect(await api.detectManagedVcs("/repo", "jj")).toBe(jj);
  });

  test("detectManagedVcs returns null when forced provider detection throws", async () => {
    const git = {
      ...provider("git", true, ["uncommitted"]),
      async detect() {
        return await Promise.reject(new Error("git failed"));
      },
    };
    const api = createVcsApi([git]);

    expect(await api.detectManagedVcs("/repo", "git")).toBeNull();
  });

  test("routes operations by diff type before falling back to detection", async () => {
    const jj = provider("jj", false, ["jj-current"]);
    const git = provider("git", true, ["uncommitted"]);
    const api = createVcsApi([jj, git]);

    expect(
      await api.runVcsDiff("jj-current", "trunk()", "/repo")
    ).toMatchObject({
      patch: "jj:jj-current:trunk()",
    });
    expect(await api.runVcsDiff("uncommitted", "main", "/repo")).toMatchObject({
      patch: "git:uncommitted:main",
    });
  });

  test("limits Git staging to working-tree diff modes", async () => {
    const git = createVcsApi([createGitProvider(gitRuntime)]);

    expect(await git.canStageFiles("uncommitted", "/repo")).toBe(true);
    expect(await git.canStageFiles("unstaged", "/repo")).toBe(true);
    expect(await git.canStageFiles("worktree:/repo:uncommitted", "/repo")).toBe(
      true
    );
    expect(await git.canStageFiles("staged", "/repo")).toBe(false);
    expect(await git.canStageFiles("branch", "/repo")).toBe(false);
    expect(await git.canStageFiles("merge-base", "/repo")).toBe(false);
    // Historical commit diffs have nothing stageable — plain and worktree forms.
    expect(await git.canStageFiles("commit:abc1234", "/repo")).toBe(false);
    expect(
      await git.canStageFiles("worktree:/repo:commit:abc1234", "/repo")
    ).toBe(false);
  });

  test("the git provider owns commit:<sha> diff types", () => {
    const git = createGitProvider(gitRuntime);
    expect(git.ownsDiffType("commit:abc1234")).toBe(true);
    expect(git.ownsDiffType("worktree:/repo:commit:abc1234")).toBe(true);
  });

  test("requires providers to explicitly opt into staging", async () => {
    const api = createVcsApi([
      {
        ...provider("custom", true, ["custom-diff"]),
        stageFile,
        unstageFile,
      },
    ]);

    expect(await api.canStageFiles("custom-diff", "/repo")).toBe(false);
    expect(
      await rethrown(api.stageFile("custom-diff", "tracked.txt", "/repo"))
    ).toThrow("Staging not available for custom");
    expect(
      await rethrown(api.unstageFile("custom-diff", "tracked.txt", "/repo"))
    ).toThrow("Unstaging not available for custom");
  });

  test("prepares JJ local reviews by ignoring Git-shaped requested options", async () => {
    const jj = provider("jj", true, ["jj-current", "jj-line"], {
      defaultBranch: "trunk()",
      diffOptions: [
        { id: "jj-current", label: "Current change" },
        { id: "jj-line", label: "Line of work" },
      ],
      vcsType: "jj",
    });
    const git = provider("git", true, ["merge-base", "uncommitted"]);
    const api = createVcsApi([jj, git]);

    expect(
      await api.prepareLocalReviewDiff({
        cwd: "/repo",
        requestedDiffType: "merge-base",
        requestedBase: "main",
        configuredDiffType: "unstaged",
      })
    ).toMatchObject({
      diffType: "jj-current",
      base: "trunk()",
      rawPatch: "jj:jj-current:trunk()",
    });
  });

  test("prepares local reviews by preserving valid requested diff types for the detected VCS", async () => {
    const jj = provider("jj", true, ["jj-current", "jj-line"], {
      defaultBranch: "trunk()",
      diffOptions: [
        { id: "jj-current", label: "Current change" },
        { id: "jj-line", label: "Line of work" },
      ],
      vcsType: "jj",
    });
    const api = createVcsApi([jj]);

    expect(
      await api.prepareLocalReviewDiff({
        cwd: "/repo",
        requestedDiffType: "jj-line",
        requestedBase: "feature@origin",
        configuredDiffType: "unstaged",
      })
    ).toMatchObject({
      diffType: "jj-line",
      base: "feature@origin",
      rawPatch: "jj:jj-line:feature@origin",
    });
  });

  test("falls back from an unavailable provider mode without changing the requested preference", async () => {
    const jj = provider("jj", true, ["jj-current", "jj-line"], {
      defaultBranch: "trunk()",
      diffOptions: [
        { id: "jj-current", label: "Current change" },
        { id: "jj-line", label: "Line of work" },
      ],
      diffAvailability: {
        "jj-line": {
          fallbackDiffType: "jj-current",
          message: "Choose a line-of-work base.",
          candidates: [
            { revision: "abc", labels: ["left"], subject: "Left base" },
          ],
        },
      },
      vcsType: "jj",
    });
    const api = createVcsApi([jj]);

    expect(
      await api.prepareLocalReviewDiff({
        cwd: "/repo",
        requestedDiffType: "jj-line",
        configuredDiffType: "jj-current",
      })
    ).toMatchObject({
      diffType: "jj-current",
      rawPatch: "jj:jj-current:trunk()",
      gitContext: {
        diffFallback: {
          requestedDiffType: "jj-line",
          effectiveDiffType: "jj-current",
          message: "Choose a line-of-work base.",
        },
      },
    });
  });

  test("uses provider context captured atomically with the prepared patch", async () => {
    const initialContext = context({
      vcsType: "gitbutler",
      defaultBranch: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      diffOptions: [{ id: "gitbutler:workspace", label: "Workspace" }],
    });
    const patchContext = context({
      vcsType: "gitbutler",
      defaultBranch: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      diffOptions: [{ id: "gitbutler:workspace", label: "Workspace" }],
    });
    const gitButler: VcsProvider = {
      ...provider("gitbutler", true, ["gitbutler:workspace"]),
      async getContext() {
        return await Promise.resolve(initialContext);
      },
      async runDiff() {
        return await Promise.resolve({
          patch: "atomic patch",
          label: "Workspace",
          gitContext: patchContext,
          fingerprint: "atomic fingerprint",
        });
      },
    };
    const api = createVcsApi([gitButler]);

    expect(
      await api.prepareLocalReviewDiff({
        cwd: "/repo",
        configuredDiffType: "since-base",
      })
    ).toMatchObject({
      gitContext: patchContext,
      base: patchContext.defaultBranch,
      rawPatch: "atomic patch",
      fingerprint: "atomic fingerprint",
    });
  });

  test("prepares Git local reviews by honoring valid requested base and ignoring JJ diff modes", async () => {
    const git = provider("git", true, ["uncommitted", "merge-base"]);
    const api = createVcsApi([git]);

    expect(
      await api.prepareLocalReviewDiff({
        cwd: "/repo",
        requestedDiffType: "jj-line",
        requestedBase: "develop",
        configuredDiffType: "merge-base",
      })
    ).toMatchObject({
      diffType: "merge-base",
      base: "develop",
      rawPatch: "git:merge-base:develop",
    });
  });

  test("can force Git for local review startup in colocated JJ workspaces", async () => {
    const jj = provider("jj", true, ["jj-current"], {
      defaultBranch: "trunk()",
      diffOptions: [{ id: "jj-current", label: "Current change" }],
      vcsType: "jj",
    });
    const git = provider("git", true, ["uncommitted", "merge-base"]);
    const api = createVcsApi([jj, git]);

    expect(
      await api.prepareLocalReviewDiff({
        cwd: "/repo",
        vcsType: "git",
        configuredDiffType: "merge-base",
      })
    ).toMatchObject({
      gitContext: { vcsType: "git" },
      diffType: "merge-base",
      base: "main",
      rawPatch: "git:merge-base:main",
    });
  });

  test("can force GitButler and ignores Git-shaped saved defaults and bases", async () => {
    const gitButler = provider("gitbutler", true, ["gitbutler:workspace"], {
      defaultBranch: "abc1234",
      diffOptions: [{ id: "gitbutler:workspace", label: "Workspace" }],
      vcsType: "gitbutler",
    });
    const git = provider("git", true, ["uncommitted", "merge-base"]);
    const api = createVcsApi([gitButler, git]);

    expect(
      await api.prepareLocalReviewDiff({
        cwd: "/repo",
        vcsType: "gitbutler",
        requestedDiffType: "merge-base",
        requestedBase: "main",
        configuredDiffType: "unstaged",
      })
    ).toMatchObject({
      gitContext: { vcsType: "gitbutler" },
      diffType: "gitbutler:workspace",
      base: "abc1234",
      rawPatch: "gitbutler:gitbutler:workspace:abc1234",
    });
  });

  test("reports a clear error when forced Git is unavailable", async () => {
    const jj = provider("jj", true, ["jj-current"], {
      defaultBranch: "trunk()",
      diffOptions: [{ id: "jj-current", label: "Current change" }],
      vcsType: "jj",
    });
    const git = provider("git", false, ["uncommitted", "merge-base"]);
    const api = createVcsApi([jj, git]);

    expect(
      await rethrown(
        api.prepareLocalReviewDiff({
          cwd: "/repo",
          vcsType: "git",
          configuredDiffType: "merge-base",
        })
      )
    ).toThrow("Git workspace not found.");
  });

  test("refreshes context and remote defaults with the forced VCS", async () => {
    const jj = provider("jj", true, ["jj-current"], {
      defaultBranch: "trunk()",
      diffOptions: [{ id: "jj-current", label: "Current change" }],
      vcsType: "jj",
    });
    const git = {
      ...provider("git", true, ["uncommitted", "merge-base"]),
      detectRemoteDefaultCompareTarget: async () =>
        await Promise.resolve("origin/main"),
    };
    const api = createVcsApi([jj, git]);

    expect(await api.getVcsContext("/repo", "git")).toMatchObject({
      vcsType: "git",
      defaultBranch: "main",
    });
    expect(await api.detectRemoteDefaultCompareTarget("/repo", "git")).toBe(
      "origin/main"
    );
  });
});

describe("resolveInitialDiffType", () => {
  test("preserves configured Git diff modes when available", () => {
    expect(resolveInitialDiffType(context({}), "merge-base")).toBe(
      "merge-base"
    );
  });

  test("uses p4-default for P4 contexts", () => {
    expect(
      resolveInitialDiffType(context({ vcsType: "p4" }), "merge-base")
    ).toBe("p4-default");
  });

  test("ignores saved Git defaults for jj contexts", () => {
    const jjContext = context({
      defaultBranch: "trunk()",
      diffOptions: [
        { id: "jj-current", label: "Current change" },
        { id: "jj-line", label: "Line of work" },
        { id: "jj-all", label: "All files" },
      ],
      vcsType: "jj",
    });

    expect(resolveInitialDiffType(jjContext, "all")).toBe("jj-current");
    expect(resolveInitialDiffType(jjContext, "merge-base")).toBe("jj-current");
    expect(resolveInitialDiffType(jjContext, "unstaged")).toBe("jj-current");
  });

  test("falls back to the first available option for unknown non-jj modes", () => {
    expect(resolveInitialDiffType(context({}), "jj-current")).toBe(
      "uncommitted"
    );
  });
});
