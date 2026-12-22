import { readFileSync, statSync } from "node:fs";
import path from "node:path";

import { hasText } from "./values.ts";

type PlannotatorBrowserModule = typeof import("./plannotator-browser.ts");

const moduleDirectory = import.meta.dirname;
const planHtmlPath = path.resolve(moduleDirectory, "plannotator.html");
const reviewHtmlPath = path.resolve(moduleDirectory, "review-editor.html");

let planHtmlContent: string | undefined;
let reviewHtmlContent: string | undefined;

const hasReadableAsset = (
  file: string,
  cachedContent: string | undefined
): boolean => {
  if (hasText(cachedContent)) {
    return true;
  }
  try {
    const stats = statSync(file);
    return stats.isFile() && stats.size > 0;
  } catch {
    return false;
  }
};

const readBrowserAsset = (
  file: string,
  cachedContent: string | undefined
): string => {
  if (cachedContent !== undefined) {
    return cachedContent;
  }
  try {
    return readFileSync(file, "utf-8");
  } catch {
    return "";
  }
};

/** Return whether the built plan/annotation/archive UI is available without reading it into memory. */
export const hasPlanBrowserHtml = (): boolean =>
  hasReadableAsset(planHtmlPath, planHtmlContent);

/** Return whether the built code-review UI is available without reading it into memory. */
export const hasReviewBrowserHtml = (): boolean =>
  hasReadableAsset(reviewHtmlPath, reviewHtmlContent);

/** Read and cache the built plan/annotation/archive UI on first use. */
export const getPlanBrowserHtml = (): string => {
  const content = readBrowserAsset(planHtmlPath, planHtmlContent);
  if (content) {
    planHtmlContent = content;
  }
  return content;
};

/** Read and cache the built code-review UI on first use. */
export const getReviewBrowserHtml = (): string => {
  const content = readBrowserAsset(reviewHtmlPath, reviewHtmlContent);
  if (content) {
    reviewHtmlContent = content;
  }
  return content;
};

/** Convert a startup failure into the stable user-facing message used by Pi commands and events. */
export const getStartupErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : "Unknown error";

/** Keep what `create` returns, the same value for every caller, until it is cleared. */
const createSlot = <T>(
  create: () => T
): { get: () => T; clear: () => void } => {
  let slot: { value: T } | undefined;
  return {
    get: () => {
      slot ??= { value: create() };
      return slot.value;
    },
    clear: () => {
      slot = undefined;
    },
  };
};

const browserModule = createSlot(
  async (): Promise<PlannotatorBrowserModule> => {
    try {
      return await import("./plannotator-browser.ts");
    } catch (error) {
      browserModule.clear();
      throw error;
    }
  }
);

/**
 * Load the browser/server graph on first use.
 *
 * Concurrent callers share one import, while a failed import is cleared so a
 * later invocation can retry instead of retaining a permanently rejected promise.
 */
export const loadPlannotatorBrowser = browserModule.get;
