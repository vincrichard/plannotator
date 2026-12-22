import type { ReviewGitRuntime } from "./review-core";

type Assert<T extends true> = T;
type IsRequired<T, K extends keyof T> =
  Partial<Pick<T, K>> extends Pick<T, K> ? false : true;

export type RuntimeRequiresFileInfo = Assert<
  IsRequired<ReviewGitRuntime, "getFileInfo">
>;
export type RuntimeRequiresReadLink = Assert<
  IsRequired<ReviewGitRuntime, "readLink">
>;
