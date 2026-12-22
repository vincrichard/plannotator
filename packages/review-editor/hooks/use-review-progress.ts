import {
  currentServerSession,
  noteServerSessionMismatch,
} from "@plannotator/ui/utils/server-session";
import { useLayoutEffect, useCallback, useMemo, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { toast } from "sonner";

import { readObject } from "../utils/api-responses";
import { consume, withCleanup, isRecord, hasText } from "../utils/values";
import { useOnChange } from "./use-on-change";

interface ProgressData {
  available: boolean;
  key: string;
  fingerprints: Record<string, string>;
  viewedFiles: string[];
  suppressedFiles: string[];
}

const unsupportedProgress = (): ProgressData => ({
  available: false,
  key: "",
  fingerprints: {},
  viewedFiles: [],
  suppressedFiles: [],
});
const isString = (v: unknown): v is string => typeof v === "string";

const readProgress = async (response: Response): Promise<ProgressData> => {
  const data = await readObject(response);
  if (data.available !== true) {
    return unsupportedProgress();
  }
  const { key, viewedFiles, suppressedFiles, fingerprints } = data;
  if (
    typeof key !== "string" ||
    !isRecord(fingerprints) ||
    !Array.isArray(viewedFiles) ||
    !Array.isArray(suppressedFiles)
  ) {
    throw new Error("Invalid review progress");
  }

  return {
    available: true,
    key,
    viewedFiles: viewedFiles.filter(isString),
    suppressedFiles: suppressedFiles.filter(isString),
    fingerprints: Object.fromEntries(
      Object.entries(fingerprints).filter((pair): pair is [string, string] =>
        isString(pair[1])
      )
    ),
  };
};
type ProgressStatus = "loading" | "ready" | "unsupported" | "error";

const PROGRESS_TIMEOUT_MS = 5000;
/** The server refuses more than 5000 changes per POST; stay well under it. */
const MAX_CHANGES_PER_REQUEST = 1000;

/** Persist explicit mutations, never hydrated state. Requests are serialized so
 * a quick check/uncheck cannot arrive in reverse order. Each captures its own
 * snapshot; neither late loads nor late writes may affect a different review.
 */
export const useReviewProgress = ({
  snapshotId,
  contextKey,
  enabled,
  setViewedFiles,
  setSuppressedFiles,
}: {
  snapshotId?: string;
  contextKey: string;
  enabled: boolean;
  setViewedFiles: (files: Set<string>) => void;
  setSuppressedFiles: Dispatch<SetStateAction<Set<string>>>;
}) => {
  const snapshot = useMemo<{
    contextKey: string;
    id: string | undefined;
    data: ProgressData | null;
    edits: Map<string, boolean>;
    pending: Map<string, { viewed: boolean }>;
    loading: Promise<void>;
    loadVersion: number;
    status: ProgressStatus;
  }>(
    () => ({
      contextKey,
      id: enabled ? snapshotId : undefined,
      data: null,
      edits: new Map<string, boolean>(),
      pending: new Map<string, { viewed: boolean }>(),
      loading: Promise.resolve(),
      loadVersion: 0,
      status: enabled && hasText(snapshotId) ? "loading" : "unsupported",
    }),
    [snapshotId, contextKey, enabled]
  );
  const active = useRef(snapshot);
  useLayoutEffect(() => {
    active.current = snapshot;
  });
  const writes = useRef(Promise.resolve());
  const [loaded, setLoaded] = useState<{
    snapshot: typeof snapshot;
    status: ProgressStatus;
  } | null>(null);
  const loadedContext = useRef(contextKey);
  // One toast per failure streak: a success re-arms it, so a later, separate
  // failure is reported again instead of being swallowed for the page lifetime.
  const warned = useRef(false);
  const warn = useCallback(() => {
    if (warned.current) {
      return;
    }
    warned.current = true;
    toast.error("Could not save or restore viewed-file progress");
  }, []);
  const recovered = useCallback(() => {
    warned.current = false;
  }, []);

  const save = useCallback(
    (target: typeof snapshot, pending: typeof snapshot.pending) => {
      const { data } = target;
      if (!hasText(target.id) || data?.available !== true) {
        return;
      }
      const edits = new Map(pending);
      const changes = [...edits].flatMap(([path, { viewed }]) =>
        Object.hasOwn(data.fingerprints, path)
          ? [{ path, viewed, fingerprint: data.fingerprints[path] }]
          : []
      );
      if (!changes.length) {
        return;
      }
      const url = `/api/review-progress?snapshot=${encodeURIComponent(target.id)}`;
      for (
        let start = 0;
        start < changes.length;
        start += MAX_CHANGES_PER_REQUEST
      ) {
        const chunk = changes.slice(start, start + MAX_CHANGES_PER_REQUEST);
        const body = JSON.stringify({ key: data.key, changes: chunk });
        const nonce = currentServerSession();
        const settle = () => {
          for (const { path } of chunk) {
            if (target.pending.get(path) === edits.get(path)) {
              target.pending.delete(path);
            }
          }
        };
        writes.current = consume(writes.current, async () => {
          const response = await fetch(url, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(hasText(nonce) && { "X-Plannotator-Session": nonce }),
            },
            body,
            keepalive: true,
            signal: AbortSignal.timeout(PROGRESS_TIMEOUT_MS),
          });
          if (await noteServerSessionMismatch(response)) {
            throw new Error("Review session changed");
          }
          if (response.status === 400) {
            // The server rejected the update itself (not a transient failure):
            // retrying the same edits could never succeed, so drop them.
            settle();
            throw new Error("Progress update rejected");
          }
          if (!response.ok) {
            throw new Error("Progress save failed");
          }
          settle();
          recovered();
        }).catch(warn);
      }
    },
    [warn, recovered]
  );

  const load = useCallback(
    (target: typeof snapshot) => {
      if (!hasText(target.id)) {
        return;
      }
      target.loadVersion += 1;
      const version = target.loadVersion;
      target.status = "loading";
      setLoaded({ snapshot: target, status: "loading" });
      // Keep current state until a successful load. Failed/unsupported endpoints
      // retain the draft fallback, and a later mutation or flush retries errors.
      target.loading = consume(
        fetch(
          `/api/review-progress?snapshot=${encodeURIComponent(target.id)}`,
          {
            signal: AbortSignal.timeout(PROGRESS_TIMEOUT_MS),
          }
        ).then(async (response) => {
          if (response.status === 404) {
            return unsupportedProgress();
          }
          if (!response.ok) {
            throw new Error("Progress load failed");
          }
          return await readProgress(response);
        }),
        (data) => {
          if (active.current !== target || target.loadVersion !== version) {
            return;
          }
          target.data = data;
          target.status = data.available ? "ready" : "unsupported";
          recovered();
          setLoaded({ snapshot: target, status: target.status });
          if (!data.available) {
            return;
          }
          const viewed = new Set(data.viewedFiles);
          for (const [path, checked] of target.edits) {
            if (checked) {
              viewed.add(path);
            } else {
              viewed.delete(path);
            }
          }
          setViewedFiles(viewed);
          const sameContext = loadedContext.current === contextKey;
          loadedContext.current = contextKey;
          setSuppressedFiles((previous) => {
            // An explicit "come back to this" survives an in-session refresh,
            // even when changed content invalidates the durable viewed mark.
            const suppressed = new Set(
              sameContext
                ? [...previous, ...data.suppressedFiles]
                : data.suppressedFiles
            );
            for (const [path, checked] of target.edits) {
              if (checked) {
                suppressed.delete(path);
              } else {
                suppressed.add(path);
              }
            }
            return suppressed;
          });
          save(target, target.pending);
        }
      ).catch(() => {
        if (active.current !== target || target.loadVersion !== version) {
          return;
        }
        target.status = "error";
        setLoaded({ snapshot: target, status: "error" });
        warn();
      });
    },
    [contextKey, setViewedFiles, setSuppressedFiles, save, warn, recovered]
  );

  useOnChange(
    useMemo(() => [snapshot, load], [snapshot, load]),
    () => {
      load(snapshot);
      return () => {
        snapshot.loadVersion += 1;
      };
    }
  );

  const persistViewed = useCallback(
    (paths: string[], viewed: boolean) => {
      const target = active.current;
      const edits = new Map(paths.map((path) => [path, { viewed }]));
      for (const [path, edit] of edits) {
        target.edits.set(path, viewed);
        target.pending.set(path, edit);
      }
      if (target.status === "error") {
        load(target);
      } else {
        save(target, edits);
      }
    },
    [save, load]
  );

  const flush = useCallback(async () => {
    const target = active.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expired = false;
    await withCleanup(
      async () => {
        const { promise: deadline, resolve: accept } =
          Promise.withResolvers<undefined>();
        const resolve = () => {
          accept(undefined);
        };
        // Bound the entire queue even when multiple writes stall.
        timer = setTimeout(() => {
          expired = true;
          warn();
          resolve();
        }, PROGRESS_TIMEOUT_MS);
        await Promise.race([
          (async () => {
            if (target.status === "error") {
              load(target);
            }
            await target.loading;
            await writes.current;
            // A failed POST keeps its pending edits for one retry within this
            // flush's budget. Existing writes remain ordered and snapshot-bound.
            if (!expired) {
              save(target, target.pending);
            }
            await writes.current;
          })(),
          deadline,
        ]);
      },
      () => {
        clearTimeout(timer);
      }
    );
  }, [load, save, warn]);

  return {
    status: loaded?.snapshot === snapshot ? loaded.status : snapshot.status,
    persistViewed,
    flush,
  };
};
