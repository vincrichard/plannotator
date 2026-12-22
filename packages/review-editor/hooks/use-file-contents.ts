import { useMemo, useState } from "react";

import { readFileContent } from "../utils/api-responses";
import { consume, noop, hasText } from "../utils/values";
import { useOnChange } from "./use-on-change";

/** Both sides of one file as the server read them for the current diff. */
export interface ReviewFileContents {
  /** The file these contents belong to; a consumer ignores them for any other path. */
  forPath: string;
  old: string | null;
  new: string | null;
}

export interface UseFileContentsOptions {
  filePath: string;
  oldPath?: string;
  /** Base branch override (branch / merge-base modes). */
  reviewBase?: string;
  /** Opaque diff snapshot; the server rejects a lookup from another view. */
  reviewSnapshotId?: string;
  /** False when there is no source behind the diff (static patch review):
   *  nothing is fetched and `loading` is false. */
  enabled: boolean;
  /** Explicit retry after a failed or stale lookup. */
  reloadToken?: number;
}

export interface UseFileContentsResult {
  fileContents: ReviewFileContents | null;
  /** True from the start of a fetch until it settles. */
  loading: boolean;
  /** The server refused the lookup because the diff snapshot it was asked
   *  about is no longer the one it serves (409): refresh the diff. */
  stale: boolean;
}

/**
 * Fetch both sides of a file through `/api/file-content` for the active diff.
 * Refetches when the file, base or snapshot changes and aborts the previous
 * request. A failure (or a server without the file) leaves `fileContents`
 * null: callers fall back to the patch alone.
 */
export const useFileContents = ({
  filePath,
  oldPath,
  reviewBase,
  reviewSnapshotId,
  enabled,
  reloadToken,
}: UseFileContentsOptions): UseFileContentsResult => {
  const [fileContents, setFileContents] = useState<ReviewFileContents | null>(
    null
  );
  const [loading, setLoading] = useState(enabled);
  const [stale, setStale] = useState(false);

  useOnChange(
    useMemo(
      () => [
        filePath,
        oldPath,
        reviewBase,
        reviewSnapshotId,
        enabled,
        reloadToken,
      ],
      [filePath, oldPath, reviewBase, reviewSnapshotId, enabled, reloadToken]
    ),
    () => {
      const controller = new AbortController();
      setFileContents(null);
      setLoading(enabled);
      setStale(false);
      // Nothing to expand into: the patch is the whole content of the session.
      if (!enabled) {
        return noop;
      }
      const params = new URLSearchParams({ path: filePath });
      if (hasText(oldPath)) {
        params.set("oldPath", oldPath);
      }
      if (hasText(reviewBase)) {
        params.set("base", reviewBase);
      }
      if (hasText(reviewSnapshotId)) {
        params.set("snapshot", reviewSnapshotId);
      }
      void consume(
        fetch(`/api/file-content?${params}`, {
          signal: controller.signal,
        }).then(async (res) => {
          if (res.status === 409 && !controller.signal.aborted) {
            setStale(true);
          }
          return res.ok ? await readFileContent(res) : null;
        }),
        (
          data: {
            oldContent: string | null;
            newContent: string | null;
          } | null
        ) => {
          if (
            !controller.signal.aborted &&
            data &&
            ((data.oldContent !== null && data.oldContent !== undefined) ||
              (data.newContent !== null && data.newContent !== undefined))
          ) {
            setFileContents({
              forPath: filePath,
              old: data.oldContent,
              new: data.newContent,
            });
          }
        }
      )
        // Silent fallback — no expansion in demo mode
        .catch(noop)
        .finally(() => {
          if (!controller.signal.aborted) {
            setLoading(false);
          }
        });
      return () => {
        controller.abort();
      };
    }
  );

  return { fileContents, loading, stale };
};
