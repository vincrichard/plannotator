export { hasValue, required, records, requireRecord } from "./types.ts";

export const rejection = async (
  operation: Promise<unknown>
): Promise<unknown> => {
  try {
    await operation;
  } catch (error) {
    return () => {
      throw error;
    };
  }
  throw new Error("Expected rejection");
};
