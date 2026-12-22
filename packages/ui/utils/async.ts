// Restore transient UI state on success, early exit and failure, while
// preserving both the operation's result and its rejection.
export const runWithCleanup = async <T>(
  run: () => Promise<T>,
  cleanup: () => void
): Promise<T> => {
  try {
    return await run();
  } finally {
    cleanup();
  }
};
