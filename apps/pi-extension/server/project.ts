/**
 * Project detection — repo info, project name, remote URL parsing.
 * detectProjectName, getRepoInfo, parseRemoteUrl
 */

import { execSync } from "node:child_process";
import path from "node:path";

import { sanitizeTag } from "../generated/project.ts";
import {
  parseRemoteUrl,
  parseRemoteHost,
  getDirName,
} from "../generated/repo.ts";
import type { RepoInfo } from "../generated/repo.ts";
import { hasText } from "../values.ts";

/** Run a git command and return stdout (empty string on error). */
const git = (cmd: string, cwd: string): string => {
  try {
    return execSync(`git ${cmd}`, {
      cwd,
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
  } catch {
    return "";
  }
};

export const detectProjectName = (cwd = process.cwd()): string => {
  try {
    const toplevel = execSync("git rev-parse --show-toplevel", {
      cwd,
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
    const name = path.basename(toplevel);
    return sanitizeTag(name) ?? "_unknown";
  } catch {
    // Not a git repo — fall back to cwd
  }
  try {
    const name = path.basename(cwd);
    return sanitizeTag(name) ?? "_unknown";
  } catch {
    return "_unknown";
  }
};

export const getRepoInfo = (cwd = process.cwd()): RepoInfo | null => {
  const branch = git("rev-parse --abbrev-ref HEAD", cwd);
  const safeBranch = branch && branch !== "HEAD" ? branch : undefined;

  const originUrl = git("remote get-url origin", cwd);
  const orgRepo = parseRemoteUrl(originUrl);
  if (hasText(orgRepo)) {
    const host = parseRemoteHost(originUrl) ?? undefined;
    return {
      display: orgRepo,
      ...(safeBranch === undefined ? {} : { branch: safeBranch }),
      ...(host === undefined ? {} : { host }),
    };
  }

  const topLevel = git("rev-parse --show-toplevel", cwd);
  const repoName = getDirName(topLevel);
  if (hasText(repoName)) {
    return {
      display: repoName,
      ...(safeBranch === undefined ? {} : { branch: safeBranch }),
    };
  }

  const cwdName = getDirName(cwd);
  if (hasText(cwdName)) {
    return { display: cwdName };
  }

  return null;
};
