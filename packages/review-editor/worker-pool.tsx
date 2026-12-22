import { WorkerPoolContextProvider, useWorkerPool } from "@pierre/diffs/react";
import type {
  WorkerInitializationRenderOptions,
  WorkerPoolOptions,
} from "@pierre/diffs/react";

import "./utils/sbatch-language";
// Vite-inlined worker (base64 blob) — required by the single-file HTML build:
// the review UI ships as one self-contained file, so there is no separate
// asset URL to load a worker script from.
import * as inlineWorker from "@pierre/diffs/worker/worker.js?worker&inline";
import React, { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { ReviewHighlightWorker } from "./utils/highlight-worker";
import { noop } from "./utils/values";

const createWorker = ({ default: DiffsWorker }: typeof inlineWorker) =>
  new DiffsWorker();

/**
 * Worker-pool syntax highlighting (diffshub parity). Without a pool, Pierre
 * tokenizes on the main thread — profiled at >2s of `findNextMatchSync`
 * during a few seconds of scrolling, the dominant cause of scroll chop.
 *
 * One worker per review. Many independent review windows may stay open.
 * `shiki-js` (pure JS regex engine) instead of `shiki-wasm`: the win is
 * moving tokenization OFF the main thread, and the JS engine avoids having
 * to smuggle a .wasm asset into the single-file bundle.
 */
const poolOptions: WorkerPoolOptions = {
  poolSize: 1,
  totalASTLRUCacheSize: 24,
  workerFactory: () =>
    new ReviewHighlightWorker(() => createWorker(inlineWorker)),
};

const highlighterOptions: WorkerInitializationRenderOptions = {
  preferredHighlighter: "shiki-js",
  // Wrap tokens with `data-char` so token-level interactions work (Cmd+click
  // code navigation, token hover). Highlighting runs in the worker, and the
  // worker's render options — NOT the per-component onToken*/useTokenTransformer
  // options — decide whether the token transformer runs. Without this, tokens
  // render highlighted but un-interactable and code-nav silently no-ops.
  useTokenTransformer: true,
  // Pierre resolves bundled grammars on demand for the actual filenames.
  langs: [],
};

export const ReviewWorkerPoolProvider = ({
  children,
}: {
  children: ReactNode;
}) => (
  <WorkerPoolContextProvider
    poolOptions={poolOptions}
    highlighterOptions={highlighterOptions}
  >
    {children}
  </WorkerPoolContextProvider>
);

// If the pool never reaches 'initialized' (e.g. worker spawn blocked), stop
// waiting and render anyway: Pierre paints code as plaintext immediately and
// applies highlights asynchronously, so a dead pool degrades to unhighlighted
// content — never a blank view.
const POOL_READY_TIMEOUT_MS = 5000;

/**
 * True once the pool finished initializing (or when no pool exists — callers
 * fall back to main-thread rendering). diffshub gates its viewer mount on
 * this so the first tokenization wave never races pool startup.
 */
export const useIsWorkerPoolReadyOrDisabled = (): boolean => {
  const workerPool = useWorkerPool();
  const [isReady, setIsReady] = useState(
    () => workerPool?.isInitialized() ?? true
  );
  const isReadyRef = useRef(isReady);
  useEffect(() => {
    if (workerPool === null || workerPool === undefined) {
      return noop;
    }
    const timeout = setTimeout(() => {
      if (!isReadyRef.current) {
        console.warn(
          "Plannotator: highlight worker pool not ready after 5s — rendering without waiting."
        );
        isReadyRef.current = true;
        setIsReady(true);
      }
    }, POOL_READY_TIMEOUT_MS);
    // The callback fires immediately with the current state.
    const unsubscribe = workerPool.subscribeToStatChanges((stats) => {
      const ready = stats.managerState === "initialized";
      if (ready && !isReadyRef.current) {
        isReadyRef.current = ready;
        setIsReady(ready);
      }
    });
    return () => {
      clearTimeout(timeout);
      unsubscribe();
    };
  }, [workerPool]);
  return workerPool === null || workerPool === undefined ? true : isReady;
};

// The pool is long-lived and shared; multiple surfaces (all-files view,
// single-file panels) sync the same theme pair. Dedup so each render pass
// issues at most one setRenderOptions round-trip.
let lastSyncedTheme = "";

/**
 * Keeps the worker pool's theme pair in step with the UI theme (diffshub's
 * useWorkerDiffTheme). Component options alone don't reach the workers.
 */
export const useWorkerPoolThemeSync = (
  theme: { dark: string; light: string } | undefined
): void => {
  const workerPool = useWorkerPool();
  const dark = theme?.dark;
  const light = theme?.light;
  useEffect(() => {
    if (
      workerPool === null ||
      workerPool === undefined ||
      dark === null ||
      dark === undefined ||
      light === null ||
      light === undefined
    ) {
      return;
    }
    const key = `${dark}\0${light}`;
    if (key === lastSyncedTheme) {
      return;
    }
    lastSyncedTheme = key;
    workerPool
      .setRenderOptions({ theme: { dark, light } })
      .catch((error_: unknown) => {
        // Un-poison the dedup so a later render retries — otherwise one failed
        // round-trip would pin the pool to the wrong theme for the session.
        if (lastSyncedTheme === key) {
          lastSyncedTheme = "";
        }
        console.warn(
          "Plannotator: failed to sync highlight theme to worker pool",
          error_
        );
      });
  }, [workerPool, dark, light]);
};
