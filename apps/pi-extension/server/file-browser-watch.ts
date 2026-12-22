import { existsSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";

import { createFileBrowserWatchRegistry } from "../generated/file-browser-watch-core.ts";
import type {
  FileBrowserChangeEvent,
  FileBrowserWatchRegistry,
  FileBrowserWatchTarget,
  WatchEntryHandle,
} from "../generated/file-browser-watch-core.ts";
import { isFileBrowserExcludedPath } from "../generated/reference-common.ts";
import { resolveUserPath } from "../generated/resolve-file.ts";
import { getGitMetadataWatchPaths } from "../generated/workspace-status.ts";
import { json } from "./helpers.ts";

export { createExactFileWatchListener } from "../generated/file-browser-watch-core.ts";

// The watcher engine (deferred warmup, reconnect grace, native recursive
// backend) lives in the vendored file-browser-watch-core (#1313). This module
// keeps only the Pi transport: request parsing, the node:http SSE response,
// and heartbeats.

const HEARTBEAT_MS = 30_000;

const serialize = (event: FileBrowserChangeEvent): string =>
  `data: ${JSON.stringify(event)}\n\n`;

const registry: FileBrowserWatchRegistry<ServerResponse> =
  createFileBrowserWatchRegistry<ServerResponse>({
    send: (subscriber, event) => {
      try {
        subscriber.write(serialize(event));
        return true;
      } catch {
        return false;
      }
    },
    getGitMetadataWatchPaths,
  });

/** Immediate teardown of every live watcher. Server stop and tests. */
export const closeAllFileBrowserWatchers = (): void => {
  registry.closeAll();
};

/** Tests only. See FileBrowserWatchRegistry.diagnostics/configureForTests. */
export const __fileBrowserWatchTestHooks = {
  diagnostics: () => registry.diagnostics(),
  configure: (
    overrides: Parameters<
      FileBrowserWatchRegistry<ServerResponse>["configureForTests"]
    >[0]
  ) => {
    registry.configureForTests(overrides);
  },
};

export const isFileBrowserWatchIgnoredPath = (
  file: string,
  root: string
): boolean => {
  const rel = path.relative(root, file).replaceAll("\\", "/");
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    return false;
  }
  return isFileBrowserExcludedPath(rel);
};

const isValidDirectory = (dirPath: string): boolean => {
  try {
    return existsSync(dirPath) && statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
};

const isValidFileTarget = (filePath: string): boolean => {
  if (!filePath) {
    return false;
  }
  try {
    if (existsSync(filePath)) {
      return !statSync(filePath).isDirectory();
    }
    return isValidDirectory(path.dirname(filePath));
  } catch {
    return false;
  }
};

export const handleFileBrowserStreamRequest = (
  req: IncomingMessage,
  res: ServerResponse,
  url: URL
): boolean => {
  if (url.pathname !== "/api/reference/files/stream" || req.method !== "GET") {
    return false;
  }

  const rawDirPaths = url.searchParams.getAll("dirPath");
  const rawFilePaths = url.searchParams.getAll("filePath");
  if (rawDirPaths.length > 0 === rawFilePaths.length > 0) {
    json(res, { error: "Provide exactly one of dirPath or filePath" }, 400);
    return true;
  }

  const targets = new Map<
    string,
    FileBrowserWatchTarget & { clientDirPath: string }
  >();
  if (rawDirPaths.length > 0) {
    for (const rawDirPath of rawDirPaths) {
      const dirPath = resolveUserPath(rawDirPath);
      if (!isValidDirectory(dirPath)) {
        json(res, { error: "Invalid directory path" }, 400);
        return true;
      }
      const key = `dir:${dirPath}`;
      if (!targets.has(key)) {
        targets.set(key, {
          key,
          watchPath: dirPath,
          clientDirPath: rawDirPath,
          watchGit: true,
          ignored: (file) => isFileBrowserWatchIgnoredPath(file, dirPath),
        });
      }
    }
  } else {
    for (const rawFilePath of rawFilePaths) {
      const filePath = resolveUserPath(rawFilePath);
      if (!isValidFileTarget(filePath)) {
        json(res, { error: "Invalid file path" }, 400);
        return true;
      }
      const key = `file:${filePath}`;
      if (!targets.has(key)) {
        const parentPath = path.dirname(filePath);
        targets.set(key, {
          key,
          watchPath: parentPath,
          clientDirPath: path.dirname(rawFilePath),
          watchGit: false,
          exactFilePath: filePath,
        });
      }
    }
  }

  const subscriptions: {
    handle: WatchEntryHandle;
    clientDirPath: string;
  }[] = [...targets.values()].map((target) => ({
    handle: registry.ensure(target),
    clientDirPath: target.clientDirPath,
  }));
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.setTimeout(0);
  for (const { handle, clientDirPath } of subscriptions) {
    res.write(
      serialize({
        type: "ready",
        dirPath: clientDirPath,
        reason: "initial",
        timestamp: Date.now(),
      })
    );
    registry.attach(handle, res, clientDirPath);
  }

  const heartbeat = setInterval(() => {
    try {
      res.write(": heartbeat\n\n");
    } catch {
      for (const { handle } of subscriptions) {
        registry.release(handle, res);
      }
      clearInterval(heartbeat);
    }
  }, HEARTBEAT_MS);

  res.on("close", () => {
    clearInterval(heartbeat);
    for (const { handle } of subscriptions) {
      registry.release(handle, res);
    }
  });
  return true;
};
