import {
  dirnameBrowserPath,
  normalizeBrowserPath,
} from "@plannotator/shared/browser-paths";

import { sortedCopy } from "./sorted-copy";

export {
  dirnameBrowserPath,
  normalizeBrowserPath,
  pathIsInsideDir,
} from "@plannotator/shared/browser-paths";

export interface SourceWatchSubscription {
  query: string;
  dirs: string[];
  key: string;
}

export const buildSourceWatchSubscription = (
  paths: string[]
): SourceWatchSubscription => {
  const normalizedPaths = sortedCopy([
    ...new Set(paths.map(normalizeBrowserPath).filter(Boolean)),
  ]);
  const params = new URLSearchParams();
  for (const path of normalizedPaths) {
    params.append("filePath", path);
  }

  return {
    query: params.toString(),
    dirs: sortedCopy([...new Set(normalizedPaths.map(dirnameBrowserPath))]),
    key: normalizedPaths.join("\n"),
  };
};
