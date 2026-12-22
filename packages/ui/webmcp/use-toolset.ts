/**
 * React hook: attach a named toolset to the document's registry.
 *
 * Zero footprint without WebMCP: `resolveModelContext` runs once per mount
 * and, when it returns null, the hook builds nothing, registers nothing and
 * owns no effect body. Handlers read through refs, so a re-render never
 * touches `registerTool`; only `deps` (surface membership inputs) rebuild the
 * tool list, and the registry reconciles by name so an unchanged descriptor
 * merely swaps its handler in place.
 */
import { useState, useLayoutEffect, useEffect, useMemo, useRef } from "react";

import { resolveModelContext } from "./model-context";
import type { ModelContextLike } from "./model-context";
import { getWebMcpPolicy } from "./policy";
import { getRegistryFor } from "./toolset";
import type { ToolSpec, ToolsetHooks } from "./toolset";

export interface UseToolsetOptions {
  /** Stable set id (one per surface). */
  id: string;
  /** Registers while true; false aborts every controller of the set. Default true. */
  active?: boolean;
  /** Builds the tool list; only invoked when a provider exists and the set is active. */
  build: () => ToolSpec<never>[];
  /** Inputs whose change should rebuild the list (surface, read-only, submitted, folder). */
  deps: readonly unknown[];
  hooks: ToolsetHooks;
  /** Test seam: inject a fake ModelContext instead of resolving `document`. */
  context?: ModelContextLike | null;
}

export interface UseToolsetResult {
  /** `document.modelContext` exists in this browser. */
  available: boolean;
  /** Tools are currently attached. */
  registered: boolean;
}

const depsChanged = (
  prev: readonly unknown[] | null,
  next: readonly unknown[]
): boolean => {
  if (prev === null || prev.length !== next.length) {
    return true;
  }
  for (let i = 0; i < next.length; i += 1) {
    if (!Object.is(prev[i], next[i])) {
      return true;
    }
  }
  return false;
};

export const useToolset = (options: UseToolsetOptions): UseToolsetResult => {
  const { id, active = true, build, deps, hooks, context } = options;
  // One detection per mount; the entry point is created with the document
  // and never appears later.
  const ctx = useMemo(
    () => (context === undefined ? resolveModelContext() : context),
    [context]
  );
  const enabled = !!ctx && getWebMcpPolicy().enabled && active;

  const hooksRef = useRef(hooks);
  useLayoutEffect(() => {
    hooksRef.current = hooks;
  });
  const stableHooks = useMemo<ToolsetHooks>(
    () => ({
      buildNudges: (info) => hooksRef.current.buildNudges(info),
      afterResponse: (response) => {
        hooksRef.current.afterResponse?.(response);
      },
    }),
    []
  );

  const makeCache = () => ({
    enabled,
    deps: [...deps],
    tools: enabled ? build() : null,
  });
  const [cache, setCache] = useState(makeCache);
  if (cache.enabled !== enabled || depsChanged(cache.deps, deps)) {
    setCache(makeCache());
  }
  const { tools } = cache;

  // Two effects on purpose: a rebuilt tool list reconciles IN PLACE (the
  // registry swaps handlers for unchanged descriptors and only aborts names
  // that disappeared), while unmount and `active: false` are the only paths
  // that detach the whole set. A single effect keyed on `tools` would detach
  // and re-register every tool on each rebuild.
  const attachedRef = useRef<{ id: string; detach: () => void } | null>(null);
  useEffect(() => {
    if (!ctx || !enabled || !tools) {
      return;
    }
    const registry = getRegistryFor(ctx, {
      prefix: () => getWebMcpPolicy().namePrefix,
    });
    attachedRef.current = {
      id,
      detach: registry.attach(id, tools, stableHooks),
    };
  }, [ctx, enabled, tools, id, stableHooks]);
  useEffect((): (() => void) | undefined => {
    if (!ctx || !enabled) {
      return undefined;
    }
    return () => {
      if (attachedRef.current?.id !== id) {
        return;
      }
      attachedRef.current.detach();
      attachedRef.current = null;
    };
  }, [ctx, enabled, id]);

  return { available: !!ctx, registered: enabled && !!tools };
};
