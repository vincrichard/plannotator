import { useLayoutEffect, useMemo } from "react";

import {
  createUndoHistoryState,
  recordUndoAction,
  takeRedoAction,
  takeUndoAction,
} from "../utils/undo-history";
import type { HistoryDirection } from "../utils/undo-history";

/** Imperative bounded history API used by surface-specific command adapters. */
export interface UndoHistoryApi<TAction> {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  record: (action: TAction) => void;
  /**
   * Coalesce into the newest undo entry: when it is still `expected` (the
   * same object), replace it with `next`, or drop it when `next` is null.
   * Returns false, changing nothing, when anything was recorded, undone or
   * cleared since. Used to fold a typing burst into one entry.
   */
  replaceLast: (expected: TAction, next: TAction | null) => boolean;
  undo: () => boolean;
  redo: () => boolean;
  clear: () => void;
}

interface UndoHistoryOptions<TAction> {
  context: string;
  apply: (action: TAction, direction: HistoryDirection) => void;
  capacity?: number;
}

/**
 * Keep one bounded stack for the active surface context while replaying
 * actions through the latest adapter callbacks. A context change starts a
 * fresh baseline synchronously, before any shortcut can reach the new view.
 */
export const useUndoHistory = <TAction>({
  context,
  apply,
  capacity = 50,
}: UndoHistoryOptions<TAction>): UndoHistoryApi<TAction> => {
  const history = useMemo(() => createHistory<TAction>(), []);
  useLayoutEffect(() => {
    history.configure({ context, apply, capacity });
  }, [history, context, apply, capacity]);
  return history.api;
};

const createHistory = <TAction>() => {
  let options: Required<UndoHistoryOptions<TAction>> | undefined;
  const history = { state: createUndoHistoryState<TAction>() };
  const api: UndoHistoryApi<TAction> = {
    get canUndo() {
      return history.state.past.length > 0;
    },
    get canRedo() {
      return history.state.future.length > 0;
    },
    record(action) {
      history.state = recordUndoAction(
        history.state,
        action,
        options?.capacity ?? 50
      );
    },
    replaceLast(expected, next) {
      const { past, future } = history.state;
      if (past.length === 0 || past.at(-1) !== expected || future.length > 0) {
        return false;
      }
      history.state = {
        past: next === null ? past.slice(0, -1) : [...past.slice(0, -1), next],
        future,
      };
      return true;
    },
    undo() {
      const step = takeUndoAction(history.state);
      if (step.action === null) {
        return false;
      }
      history.state = step.state;
      options?.apply(step.action, "undo");
      return true;
    },
    redo() {
      const step = takeRedoAction(history.state, options?.capacity ?? 50);
      if (step.action === null) {
        return false;
      }
      history.state = step.state;
      options?.apply(step.action, "redo");
      return true;
    },
    clear() {
      history.state = createUndoHistoryState<TAction>();
    },
  };
  return {
    api,
    configure(next: Required<UndoHistoryOptions<TAction>>) {
      if (next.context !== options?.context) {
        api.clear();
      }
      options = next;
    },
  };
};
