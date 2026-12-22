import { readFileSync } from "node:fs";
import nodePath from "node:path";

import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";

const { join } = nodePath;

/** Read at generation time so editing a prompt does not require a server restart. */
export const loadGuidePrompt = (
  name: "guided-review" | "block-repair" | "json-repair",
  fallback: string
): string => {
  try {
    return (
      readFileSync(
        join(getPlannotatorDataDir(), "review_prompts", `${name}.md`),
        "utf-8"
      ).trim() || fallback
    );
  } catch (error) {
    if (
      (error instanceof Error && "code" in error ? error : undefined)?.code ===
      "ENOENT"
    ) {
      return fallback;
    }
    throw error;
  }
};
