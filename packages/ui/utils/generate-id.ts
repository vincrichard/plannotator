import { hasText } from "./values";

export const generateId = (prefix?: string): string => {
  const id =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2);

  return hasText(prefix) ? `${prefix}-${id}` : id;
};
