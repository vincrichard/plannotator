import { useCallback, useState, useSyncExternalStore } from "react";
import type { Dispatch, SetStateAction } from "react";

import {
  composerDraftVersion,
  createComposerDraftStore,
  subscribeComposerRestore,
} from "../utils/composer-drafts";
import { hasText } from "../utils/values";

const fields = createComposerDraftStore<unknown>("fields");

// A key identifies one host field for the lifetime of a session. The host
// restores all fields together, including nullable object drafts.
const readRestored = (
  key: string | undefined,
  version: number,
  initial: unknown
) => {
  if (!hasText(key) || version === 0 || !fields.has(key)) {
    return initial;
  }
  const saved = fields.get(key);
  return initial === null || typeof initial === typeof saved ? saved : initial;
};
const isUpdater = (value: unknown): value is (previous: unknown) => unknown =>
  typeof value === "function";

/** Behaves as useState unless the host explicitly restores durable composer drafts. */
export function useComposerDraftState<T>(
  key: string | undefined,
  initial: T
): [T, Dispatch<SetStateAction<T>>];
export function useComposerDraftState(
  key: string | undefined,
  initial: unknown
): [unknown, Dispatch<unknown>] {
  const version = useSyncExternalStore(
    subscribeComposerRestore,
    composerDraftVersion,
    composerDraftVersion
  );
  const [state, setState] = useState(() => ({
    version,
    value: readRestored(key, version, initial),
  }));
  const value =
    state.version === version
      ? state.value
      : readRestored(key, version, initial);
  const set = useCallback(
    (update: unknown) => {
      setState((previous) => {
        const before =
          previous.version === version
            ? previous.value
            : readRestored(key, version, initial);
        const next = isUpdater(update) ? update(before) : update;
        if (hasText(key) && version !== 0) {
          fields.set(key, next);
        }
        return { version, value: next };
      });
    },
    [key, version, initial]
  );
  return [value, set];
}
