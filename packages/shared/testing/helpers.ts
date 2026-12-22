import type { PlannotatorConfig } from "../config";
/** Helpers only the tests of this package use. */

/** What a promise, or the call that makes one, rejects with; a test failure when it does not. */
export const rejection = async (
  operation: Promise<unknown> | (() => unknown)
): Promise<unknown> => {
  try {
    await (typeof operation === "function" ? operation() : operation);
  } catch (error) {
    return error;
  }
  throw new Error("Expected a rejection");
};

/** The same, as a function that throws it, for `expect(...).toThrow(...)`. */
export const rethrown = async (
  operation: Promise<unknown> | (() => unknown)
): Promise<() => never> => {
  const reason = await rejection(operation);
  return () => {
    throw reason;
  };
};

/** Simulate malformed values read from a user-edited config file. */
export const invalidConfig = (
  fields: Record<string, unknown>
): PlannotatorConfig => ({ ...fields });
