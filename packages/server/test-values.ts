import { isRecord } from "@plannotator/core/project";
import { z } from "zod";
/** Fail immediately when a test fixture or a response lacks a required value. */
export const defined = <T>(value: T | undefined | null): T => {
  if (value === undefined || value === null) {
    throw new Error("Expected a value");
  }
  return value;
};

export { requireRecord as fields } from "@plannotator/core/project";
export const strings = (value: unknown) => z.array(z.string()).parse(value);
export const rows = (value: unknown): Record<string, unknown>[] => {
  if (!Array.isArray(value) || !value.every(isRecord)) {
    throw new Error("Expected an array of objects");
  }
  return value;
};
export const textValue = (value: unknown) => z.string().parse(value);
export const numericValue = (value: unknown) => z.number().parse(value);

// Check the response fields the Inbox tests consume, retaining additional wire data for assertions.
export const questionSchema = z.looseObject({
  key: z.string(),
  kind: z.enum(["single", "multi", "text"]),
  prompt: z.string(),
  revision: z.number(),
  state: z.string(),
  choices: z.array(z.looseObject({ label: z.string() })).optional(),
  answer: z.looseObject({ selected: z.string().array() }).nullish(),
  superseded_by: z.looseObject({}).nullish(),
});
export const threadSchema = z.looseObject({
  thread_id: z.string(),
  messages: z.array(
    z.looseObject({
      id: z.string(),
      body: z.string(),
      seq: z.number().optional(),
      person_seen_seq: z.number().nullish(),
      author: z.looseObject({ kind: z.string() }),
      questions: questionSchema.array().optional(),
      delivery: z.looseObject({ at: z.string().nullable() }).nullish(),
    })
  ),
});
export const rowSchema = z.looseObject({
  project_id: z.string(),
  thread_id: z.string(),
  subject: z.string().nullable(),
  section: z.string(),
  project: z.looseObject({ id: z.string(), name: z.string() }),
  questions: z.looseObject({ open: z.number() }),
  sent: z.looseObject({ checked_at: z.string().nullable() }).nullable(),
});
export const sectionSchema = z.looseObject({
  id: z.string(),
  threads: rowSchema.array(),
});
export const annotationSchema = z.looseObject({
  annotation: z.looseObject({ text: z.string() }),
  created_at: z.string(),
});

/** Register each test case synchronously with a fresh closure for its fixtures. */
export const registerCases = <T>(
  cases: readonly T[],
  register: (entry: T) => void
) => {
  for (const entry of cases) {
    register(entry);
  }
};
