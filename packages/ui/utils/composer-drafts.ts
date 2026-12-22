// Optional host persistence for composers; without a subscriber these remain in-memory Maps.
const stores = new Map<string, Map<string, unknown>>();
const listeners = new Set<() => void>();
const restoreListeners = new Set<() => void>();
let restoreVersion = 0;
export const composerDraftVersion = () => restoreVersion;
export const subscribeComposerRestore = (listener: () => void) => {
  restoreListeners.add(listener);
  return () => {
    restoreListeners.delete(listener);
  };
};
let restoring = false;
const changed = () => {
  if (!restoring) {
    for (const listener of listeners) {
      listener();
    }
  }
};

export const createComposerDraftStore = <T>(name: string): Map<string, T> => {
  const store = new (class extends Map<string, T> {
    set(key: string, value: T) {
      super.set(key, value);
      changed();
      return this;
    }
    delete(key: string) {
      const deleted = super.delete(key);
      if (deleted) {
        changed();
      }
      return deleted;
    }
    clear() {
      const hadItems = this.size > 0;
      super.clear();
      if (hadItems) {
        changed();
      }
    }
  })();
  stores.set(name, store);
  return store;
};

export const snapshotComposerDrafts = (): Record<string, unknown> =>
  Object.fromEntries([...stores].map(([name, store]) => [name, [...store]]));

export const restoreComposerDrafts = (drafts: Record<string, unknown>) => {
  restoring = true;
  try {
    for (const [name, store] of stores) {
      store.clear();
      const entries = drafts[name];
      if (!Array.isArray(entries)) {
        continue;
      }
      for (const entry of entries) {
        if (
          Array.isArray(entry) &&
          entry.length === 2 &&
          typeof entry[0] === "string"
        ) {
          store.set(entry[0], entry[1]);
        }
      }
    }
  } finally {
    restoring = false;
  }
  restoreVersion += 1;
  for (const listener of restoreListeners) {
    listener();
  }
};

export const subscribeComposerDrafts = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
