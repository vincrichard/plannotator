import { WorkerPoolContextProvider, useWorkerPool } from "@pierre/diffs/react";
import type {
  WorkerInitializationRenderOptions,
  WorkerPoolOptions,
} from "@pierre/diffs/react";
// The URL of the emitted worker chunk (relative to this module under the
// relative-base CDN build). NOT `?worker&inline`: inlining would put ~200 KB
// of base64 back into the entry, and NOT a bare `?worker`: Vite would emit
// `new Worker("<absolute cdn url>")`, which browsers reject cross-origin.
import workerUrl from "guide-highlight-worker?worker&url";
import React, { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";

/**
 * Worker-pool highlighting for the portable viewer, mirroring
 * `packages/review-editor/worker-pool.tsx` (same sizing, same `shiki-js`
 * engine, same token transformer) with one difference: the worker script is
 * fetched from guides.show and constructed locally, because a document opened
 * from disk (`file://`) or hosted elsewhere is a different origin from the CDN
 * and a cross-origin `new Worker(url)` throws.
 *
 * How the worker is constructed depends on the browser and the document's
 * origin, and the only reliable way to know is to try. Chrome, for one, lets a
 * `file://` document create a *classic* blob worker and a `data:` module
 * worker but refuses a blob *module* worker (it reports the opaque-origin
 * mismatch as "cross-origin redirects of the top-level worker script"), and
 * that refusal is asynchronous — the constructor succeeds and the worker dies
 * with an `error` event. So each strategy is probed with a one-line script
 * that must post a message back; the most preferred one that answers is used
 * for the real pool. Nothing answers → main-thread highlighting, exactly like the app when
 * its pool never initializes. The worker bundle is import-free
 * (`inlineDynamicImports`; enforced by check-budgets), so it runs unchanged as
 * a classic worker.
 */
interface WorkerStrategy {
  kind: "blob" | "data";
  type: "module" | "classic";
}

// Preference order (probes run concurrently, the first success in this order
// wins): classic first because the bundle needs no module semantics
// (check-budgets asserts it stays import-free) and classic blob workers are
// the most widely permitted; blob before data because a data: URL carries the
// whole bundle as base64.
const STRATEGIES: readonly WorkerStrategy[] = [
  { kind: "blob", type: "classic" },
  { kind: "blob", type: "module" },
  { kind: "data", type: "classic" },
  { kind: "data", type: "module" },
];

const PROBE_TIMEOUT_MS = 1500;

const toWorkerUrl = (source: string, kind: WorkerStrategy["kind"]): string => {
  if (kind === "blob") {
    return URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  }
  const bytes = new TextEncoder().encode(source);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x80_00) {
    binary += String.fromCodePoint(...bytes.subarray(i, i + 0x80_00));
  }
  return `data:text/javascript;base64,${btoa(binary)}`;
};

const workerOptions = (strategy: WorkerStrategy): WorkerOptions | undefined =>
  strategy.type === "module" ? { type: "module" } : undefined;

/** A trivial worker built this way; `done` is true when it starts and answers. `cancel` settles it as false and terminates it. */
const probeStrategy = (
  strategy: WorkerStrategy
): {
  done: Promise<boolean>;
  cancel: () => void;
} => {
  const { resolve, promise: done } = Promise.withResolvers<boolean>();
  let worker: Worker | undefined;
  let settled = false;
  const finish = (ok: boolean) => {
    if (settled) {
      return;
    }
    settled = true;
    clearTimeout(timer);
    worker?.terminate();
    resolve(ok);
  };
  const timer = setTimeout(() => {
    finish(false);
  }, PROBE_TIMEOUT_MS);
  const cancel = () => {
    finish(false);
  };
  try {
    worker = new Worker(
      toWorkerUrl("self.postMessage(1)", strategy.kind),
      workerOptions(strategy)
    );
    worker.addEventListener("message", () => {
      finish(true);
    });
    worker.addEventListener("error", () => {
      finish(false);
    });
  } catch {
    finish(false);
  }
  return { done, cancel };
};

export const preparePortableWorkerFactory = async (): Promise<
  (() => Worker) | null
> => {
  try {
    if (typeof Worker === "undefined" || typeof fetch === "undefined") {
      return null;
    }
    const resolved = new URL(workerUrl, import.meta.url).href;
    const response = await fetch(resolved, { mode: "cors" });
    if (!response.ok) {
      return null;
    }
    const source = await response.text();
    // The probes are independent, so they all start at once; the first that
    // answers in STRATEGIES order wins and the rest are terminated. Worst case
    // is one PROBE_TIMEOUT_MS before the first paint, not one per strategy.
    const probes = STRATEGIES.map(probeStrategy);
    const firstWorking = async (
      i: number
    ): Promise<WorkerStrategy | undefined> => {
      const probe = probes[i];
      if (!probe) {
        return undefined;
      }
      if (await probe.done) {
        return STRATEGIES[i];
      }
      return await firstWorking(i + 1);
    };
    const strategy = await firstWorking(0);
    for (const probe of probes) {
      probe.cancel();
    }
    if (!strategy) {
      return null;
    }
    const url = toWorkerUrl(source, strategy.kind);
    const options = workerOptions(strategy);
    document.documentElement.dataset.pgrWorker = `${strategy.kind}-${strategy.type}`;
    return () => new Worker(url, options);
  } catch {
    return null;
  }
};

const highlighterOptions: WorkerInitializationRenderOptions = {
  preferredHighlighter: "shiki-js",
  useTokenTransformer: true,
  langs: [
    "typescript",
    "tsx",
    "javascript",
    "json",
    "css",
    "html",
    "python",
    "go",
    "rust",
    "sh",
    "yaml",
    "markdown",
  ],
};

// A pool whose workers die after construction never reports failure — the
// initialize round-trip simply never returns — and Pierre renders nothing
// while it waits. If the pool is not initialized by then, the provider is
// dropped and the same tree re-renders on the main thread.
const POOL_READY_TIMEOUT_MS = 4000;

const PoolWatchdog = ({ onDead }: { onDead: () => void }) => {
  const pool = useWorkerPool();
  useEffect(() => {
    if (pool === null || pool === undefined) {
      return () => {
        /* no pool */
      };
    }
    if (pool.isInitialized()) {
      return () => {
        /* already ready */
      };
    }
    let ready = false;
    const timer = setTimeout(() => {
      if (!ready) {
        onDead();
      }
    }, POOL_READY_TIMEOUT_MS);
    const unsubscribe = pool.subscribeToStatChanges((stats) => {
      if (stats.managerState === "initialized") {
        ready = true;
      }
      if (stats.workersFailed) {
        onDead();
      }
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [pool, onDead]);
  return null;
};

export const PortableWorkerPool = ({
  workerFactory,
  children,
}: {
  workerFactory: () => Worker;
  children: ReactNode;
}) => {
  const [dead, setDead] = useState(false);
  const onDead = useCallback(() => {
    console.warn(
      "Plannotator: highlight worker pool never initialized — rendering on the main thread."
    );
    document.documentElement.dataset.pgrHighlighter = "main-thread";
    setDead(true);
  }, []);
  const poolOptions: WorkerPoolOptions = {
    poolSize: Math.min(
      Math.max(1, (globalThis.navigator?.hardwareConcurrency ?? 2) - 1),
      3
    ),
    totalASTLRUCacheSize: 100,
    workerFactory,
  };
  if (dead) {
    return React.createElement(React.Fragment, null, children);
  }
  return (
    <WorkerPoolContextProvider
      poolOptions={poolOptions}
      highlighterOptions={highlighterOptions}
    >
      <PoolWatchdog onDead={onDead} />
      {children}
    </WorkerPoolContextProvider>
  );
};
