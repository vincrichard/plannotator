import { hasValue } from "./project.ts";

export interface RepoInfo {
  /** Display string (e.g., "backnotprop/plannotator" or "my-project") */
  display: string;
  /** Current git branch (if in a git repo) */
  branch?: string;
  /** Host of the git remote (e.g., "github.com", "gitlab.com"). Populated */
  /** only when the remote URL is parseable; absent for directory-only fallbacks. */
  host?: string;
}

/**
 * Parse org/repo from a git remote URL
 *
 * Handles:
 * - SSH: git@github.com:org/repo.git
 * - HTTPS: https://github.com/org/repo.git
 * - SSH with port: ssh://git@github.com:22/org/repo.git
 * - GitLab subgroups: git@gitlab.com:group/subgroup/project.git
 */
export const parseRemoteUrl = (url: string): string | null => {
  if (!url) {
    return null;
  }

  // SSH with port: ssh://git@host:22/path.git — strip scheme+host+port
  const sshPortMatch = /^ssh:\/\/[^/]+(?::\d+)?\/(?<path>.+?)(?:\.git)?$/u.exec(
    url
  );
  if (hasValue(sshPortMatch?.[1])) {
    return sshPortMatch[1];
  }

  // SSH format: git@host:path.git — capture full path after ':'
  // Reject URLs with :// scheme (HTTPS with non-standard ports like :8443)
  if (!url.includes("://")) {
    const sshMatch = /:(?<path>[^/][^:]*?)(?:\.git)?$/u.exec(url);
    if (hasValue(sshMatch?.[1])) {
      return sshMatch[1];
    }
  }

  // HTTPS format: https://host/path.git — capture full path after host
  const httpsMatch = /^https?:\/\/[^/]+\/(?<path>.+?)(?:\.git)?$/u.exec(url);
  if (hasValue(httpsMatch?.[1])) {
    return httpsMatch[1];
  }

  return null;
};

/**
 * Parse the host from a git remote URL. Returns null when the shape
 * doesn't match a known remote form. Used to identify the forge
 * (github.com, gitlab.com, self-hosted) so inline mention / issue
 * refs can link to the correct destination instead of assuming GitHub.
 */
export const parseRemoteHost = (url: string): string | null => {
  if (!url) {
    return null;
  }
  // ssh://git@host:port/path
  const sshPort = /^ssh:\/\/(?:[^@/]+@)?(?<host>[^:/?#]+)/iu.exec(url);
  if (hasValue(sshPort?.[1])) {
    return sshPort[1];
  }
  // git@host:path
  if (!url.includes("://")) {
    const ssh = /^[^@\s]+@(?<host>[^:\s]+):/u.exec(url);
    if (hasValue(ssh?.[1])) {
      return ssh[1];
    }
  }
  // https://[user[:token]@]host/path — userinfo is not part of the host
  const https = /^https?:\/\/(?:[^@/]+@)?(?<host>[^/:?#]+)/iu.exec(url);
  if (hasValue(https?.[1])) {
    return https[1];
  }
  return null;
};

/**
 * Get directory name from path
 */
export const getDirName = (path: string): string | null => {
  if (!path) {
    return null;
  }
  const trimmed = path.trim().replace(/\/+$/u, "");
  const parts = trimmed.split("/");
  const name = parts.at(-1);
  return hasValue(name) ? name : null;
};
