import { defineConfig } from "oxlint";
import core from "ultracite/oxlint/core";
import react from "ultracite/oxlint/react";

// Ultracite's `core` and `react` rules, unmodified. The entries under `rules`
// only add to them: nothing here may turn off or weaken a preset rule.
// Oxlint cannot ban its own disable comments, so
// `scripts/check-no-suppressions.ts` does that.
export default defineConfig({
  env: core.env,
  extends: [core, react],
  ignorePatterns: core.ignorePatterns,
  options: {
    reportUnusedDisableDirectives: "error",
    respectEslintDisableDirectives: false,
    typeAware: true,
  },
  rules: {
    "typescript/ban-ts-comment": [
      "error",
      {
        "ts-check": false,
        "ts-expect-error": true,
        "ts-ignore": true,
        "ts-nocheck": true,
      },
    ],
    // Already errors in `core`; repeated so an Ultracite upgrade cannot drop them.
    "typescript/no-explicit-any": "error",
    "typescript/no-non-null-assertion": "error",
    "typescript/no-unsafe-type-assertion": "error",
  },
});
