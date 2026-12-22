/** Last path segment (the file name) for display, falling back to the full path. */
export const fileBasename = (path: string): string =>
  path.split("/").pop() || path;
