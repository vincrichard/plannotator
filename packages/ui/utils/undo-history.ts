import { unreachable, hasText } from "./values";

/** Direction in which a recorded history action is replayed. */
export type HistoryDirection = "undo" | "redo";

/** Immutable state for one bounded undo/redo context. */
export interface UndoHistoryState<TAction> {
  readonly past: readonly TAction[];
  readonly future: readonly TAction[];
}

/** Result of taking one action from a history stack. */
export interface UndoHistoryStep<TAction> {
  readonly state: UndoHistoryState<TAction>;
  readonly action: TAction | null;
}

/** Create an empty undo/redo state. */
export const createUndoHistoryState = <
  TAction,
>(): UndoHistoryState<TAction> => ({ past: [], future: [] });

/** Record an already-applied action and invalidate the redo branch. */
export const recordUndoAction = <TAction>(
  state: UndoHistoryState<TAction>,
  action: TAction,
  capacity: number
): UndoHistoryState<TAction> => {
  const boundedCapacity = Math.max(1, Math.floor(capacity));
  return {
    past: [...state.past, action].slice(-boundedCapacity),
    future: [],
  };
};

/** Take the newest undo action, if one exists. */
export const takeUndoAction = <TAction>(
  state: UndoHistoryState<TAction>
): UndoHistoryStep<TAction> => {
  const action = state.past.at(-1) ?? null;
  if (action === null) {
    return { state, action: null };
  }
  return {
    action,
    state: {
      past: state.past.slice(0, -1),
      future: [...state.future, action],
    },
  };
};

/** Take the newest redo action, if one exists. */
export const takeRedoAction = <TAction>(
  state: UndoHistoryState<TAction>,
  capacity: number
): UndoHistoryStep<TAction> => {
  const action = state.future.at(-1) ?? null;
  if (action === null) {
    return { state, action: null };
  }
  const boundedCapacity = Math.max(1, Math.floor(capacity));
  return {
    action,
    state: {
      past: [...state.past, action].slice(-boundedCapacity),
      future: state.future.slice(0, -1),
    },
  };
};

/** One reversible mutation to an ID-addressed collection. */
export type CollectionMutation<TItem> =
  | { readonly kind: "add"; readonly item: TItem; readonly index: number }
  | { readonly kind: "edit"; readonly before: TItem; readonly after: TItem }
  | { readonly kind: "delete"; readonly item: TItem; readonly index: number };

const insertAt = <TItem>(
  items: readonly TItem[],
  item: TItem,
  index: number
): TItem[] => {
  const insertionIndex = Math.max(0, Math.min(index, items.length));
  return [
    ...items.slice(0, insertionIndex),
    item,
    ...items.slice(insertionIndex),
  ];
};

/** Apply or invert one collection mutation while preserving the recorded item index. */
export const applyCollectionMutation = <TItem>(
  items: readonly TItem[],
  mutation: CollectionMutation<TItem>,
  direction: HistoryDirection,
  getId: (item: TItem) => string
): TItem[] => {
  switch (mutation.kind) {
    case "add": {
      return direction === "undo"
        ? items.filter((item) => getId(item) !== getId(mutation.item))
        : insertAt(items, mutation.item, mutation.index);
    }
    case "delete": {
      return direction === "undo"
        ? insertAt(items, mutation.item, mutation.index)
        : items.filter((item) => getId(item) !== getId(mutation.item));
    }
    case "edit": {
      const replacement =
        direction === "undo" ? mutation.before : mutation.after;
      return items.map((item) =>
        getId(item) === getId(replacement) ? replacement : item
      );
    }
    default: {
      return unreachable(mutation);
    }
  }
};

/** Apply a compound collection action in the order required for exact inversion. */
export const applyCollectionMutations = <TItem>(
  items: readonly TItem[],
  mutations: readonly CollectionMutation<TItem>[],
  direction: HistoryDirection,
  getId: (item: TItem) => string
): TItem[] => {
  const ordered = direction === "undo" ? mutations.toReversed() : mutations;
  let current = [...items];
  for (const mutation of ordered) {
    current = applyCollectionMutation(current, mutation, direction, getId);
  }
  return current;
};

const NATIVE_HISTORY_SELECTOR = [
  "input",
  "textarea",
  '[contenteditable]:not([contenteditable="false"])',
  ".cm-editor",
  '[role="textbox"]',
].join(",");

const ACTIVE_HISTORY_OVERLAY_SELECTOR = [
  'dialog[open], [role="dialog"]',
  "[data-popover-layer]",
  '[data-comment-popover="true"]',
  "[data-history-owner]",
  ".cm-editor.cm-focused",
].join(",");

/**
 * Return whether the event belongs to native text history or another active
 * tool. `composedPath()` is required for editors mounted inside shadow DOM.
 */
export const isNativeHistoryOwner = (event: KeyboardEvent): boolean => {
  const [first] = event.composedPath();
  if (!(first instanceof Element)) {
    return false;
  }
  return (
    first.matches(NATIVE_HISTORY_SELECTOR) ||
    first.closest(NATIVE_HISTORY_SELECTOR) !== null
  );
};

/** Return whether a dialog, composer, or source editor currently owns history. */
export const hasActiveHistoryOverlay = (root: ParentNode): boolean =>
  root.querySelector(ACTIVE_HISTORY_OVERLAY_SELECTOR) !== null;

/** External or agent-authored annotations never enter human undo history. */
export const isHumanHistoryMutation = (item: {
  readonly source?: string;
}): boolean => !hasText(item.source);

/** Minimal imperative highlight surface used by annotation-history replay. */
export interface HistoryHighlightTarget<TItem extends { readonly id: string }> {
  removeHighlight: (id: string) => void;
  applySharedAnnotations: (items: TItem[]) => void;
}

/**
 * Synchronize one replayed annotation without tombstoning retained highlights.
 * Removal is reserved for actions whose result no longer contains the item.
 */
export const syncHistoryHighlight = <TItem extends { readonly id: string }>(
  target: HistoryHighlightTarget<TItem> | null,
  item: TItem,
  visible: boolean
): void => {
  if (!target) {
    return;
  }
  if (visible) {
    target.applySharedAnnotations([item]);
  } else {
    target.removeHighlight(item.id);
  }
};
