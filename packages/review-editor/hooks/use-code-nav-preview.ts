import { parsePatchHunks } from "@plannotator/shared/patch-hunks";
import { useMemo, useState } from "react";

import type { DiffFile } from "../types";
import { unchangedReferenceFile } from "../utils/reference-preview";
import { useFileContents } from "./use-file-contents";

/** Mounted per path/snapshot by the References panel; never caches working-tree bytes. */
export const useCodeNavPreview = (
  filePath: string,
  changedFile: DiffFile | undefined,
  reviewBase?: string,
  snapshotId?: string
) => {
  const [reloadToken, setReloadToken] = useState(0);
  const { fileContents, loading, stale } = useFileContents({
    filePath,
    ...(changedFile?.oldPath === undefined
      ? {}
      : { oldPath: changedFile.oldPath }),
    ...(reviewBase === undefined ? {} : { reviewBase }),
    ...(snapshotId === undefined ? {} : { reviewSnapshotId: snapshotId }),
    enabled: true,
    reloadToken,
  });
  // A file moved, copied or given another mode has nothing in its patch to show either.
  const wholeFile = useMemo(() => {
    if (changedFile && parsePatchHunks(changedFile.patch).length) {
      return null;
    }
    if (
      !fileContents ||
      fileContents.new === null ||
      fileContents.new === undefined ||
      fileContents.old !== fileContents.new
    ) {
      return null;
    }
    if (fileContents.new.includes("\0")) {
      return null;
    }
    return unchangedReferenceFile(filePath, fileContents.new);
  }, [filePath, changedFile, fileContents]);
  const file = wholeFile ?? changedFile ?? null;

  return {
    file,
    /** `file` is every line of the file as context, not a change. */
    isWholeFile: !!wholeFile,
    retry: () => {
      setReloadToken((token) => token + 1);
    },
    fileContents,
    loading,
    error: (() => {
      if (stale) {
        return "The review snapshot is stale. Refresh the review to load this file.";
      }

      if (!loading && !file) {
        return "This file is unavailable or differs from the selected review. Refresh or choose another diff.";
      }

      return null;
    })(),
  };
};
