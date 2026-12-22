export {
  attempts,
  fromCallback,
  hasValue,
  inOrder,
  required,
  requireRecord,
  isRecord,
} from "@plannotator/ai/types";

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
