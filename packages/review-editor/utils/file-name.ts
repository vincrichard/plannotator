import { textOr } from "./values";
/** Last path segment (the file name) for display, falling back to the full path. */
export const fileBasename = (path: string): string =>
  textOr(path.split("/").pop(), path);
