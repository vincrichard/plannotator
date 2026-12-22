#!/usr/bin/env node

import childProcess from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const bundledRepoBin = fileURLToPath(
  new URL("../../../bin/plannotator.js", import.meta.url)
);

/** @param {string} startDir Directory to search from. */
const findRepoBin = (startDir) => {
  let dir = path.resolve(startDir);

  while (true) {
    const packageJsonPath = path.join(dir, "package.json");
    const candidateBin = path.join(dir, "bin", "plannotator.js");

    if (fs.existsSync(packageJsonPath) && fs.existsSync(candidateBin)) {
      try {
        /** @type {unknown} */
        const pkg = JSON.parse(fs.readFileSync(packageJsonPath, "utf-8"));
        if (
          typeof pkg === "object" &&
          pkg !== null &&
          "name" in pkg &&
          pkg.name === "plannotator"
        ) {
          return candidateBin;
        }
      } catch {
        // Ignore malformed package.json while walking up.
      }
    }

    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }

  return fs.existsSync(bundledRepoBin) ? bundledRepoBin : null;
};

/** @param {NodeJS.WritableStream} stream @param {string} text */
const writeIfPresent = (stream, text) => {
  if (!text) {
    return;
  }
  stream.write(text.endsWith("\n") ? text : `${text}\n`);
};

/** @param {string[]} args CLI arguments. */
const runPlannotator = (args) => {
  const repoBin = findRepoBin(process.cwd());
  const env = {
    ...process.env,
    PLANNOTATOR_CWD: process.cwd(),
    PLANNOTATOR_ORIGIN: "droid",
  };

  let result = childProcess.spawnSync("plannotator", args, {
    encoding: "utf-8",
    env,
  });

  if (
    result.error &&
    "code" in result.error &&
    result.error.code === "ENOENT" &&
    repoBin !== null
  ) {
    result = childProcess.spawnSync(process.execPath, [repoBin, ...args], {
      encoding: "utf-8",
      env,
    });
  }

  return result;
};

/** @param {ReturnType<typeof runPlannotator>} result @param {string} invocation */
const exitWithFailure = (result, invocation) => {
  writeIfPresent(process.stderr, result.stderr);
  writeIfPresent(process.stderr, result.stdout);

  if (
    result.error &&
    "code" in result.error &&
    result.error.code === "ENOENT"
  ) {
    writeIfPresent(
      process.stderr,
      [
        `Could not run \`${invocation}\` because the \`plannotator\` CLI is not installed or not on PATH.`,
        "Install it first: https://plannotator.ai/docs/getting-started/installation/",
      ].join("\n")
    );
  } else if (result.error) {
    writeIfPresent(
      process.stderr,
      `${invocation} failed: ${result.error.message}`
    );
  }

  process.exit(typeof result.status === "number" ? result.status : 1);
};

/** @param {string} rawOutput @param {string} heading */
const emitAnnotateDecision = (rawOutput, heading) => {
  const output = rawOutput.trim();
  if (!output) {
    process.stdout.write("Annotation session closed.\n");
    return;
  }

  try {
    /** @type {unknown} */
    const parsed = JSON.parse(output);
    if (parsed !== null && typeof parsed === "object" && "decision" in parsed) {
      if (parsed.decision === "approved") {
        // Approve-with-Notes (#1092): `approved` may carry reviewer notes in
        // `feedback`. Only a note-less approval is a plain "Approved."
        const feedback =
          "feedback" in parsed && typeof parsed.feedback === "string"
            ? parsed.feedback.trim()
            : "";
        if (!feedback) {
          process.stdout.write("Approved.\n");
          return;
        }
        // Mirrors DEFAULT_ANNOTATE_APPROVED_WITH_NOTES_PROMPT in
        // packages/shared/prompts.ts. Keep the two in sync.
        process.stdout.write(
          `# Approved with Notes\n\nThe artifact is approved. The notes below are non-blocking guidance, not a request for another revision.\n\n${feedback}\n\nDo not revise or reopen the artifact solely because of these notes unless the user explicitly requests it. Carry the notes into subsequent work where applicable.\n`
        );
        return;
      }

      if (parsed.decision === "dismissed") {
        process.stdout.write("Annotation session closed.\n");
        return;
      }

      if (parsed.decision === "annotated") {
        const feedback =
          "feedback" in parsed && typeof parsed.feedback === "string"
            ? parsed.feedback.trim()
            : "";
        // A Done with nothing to send (#1701): the zero-state sentence rides
        // `feedback`, and nothing should reach the agent.
        if (
          !feedback ||
          ("nothingToSend" in parsed && parsed.nothingToSend === true)
        ) {
          process.stdout.write("Annotation session closed.\n");
          return;
        }
        process.stdout.write(
          `# ${heading}\n\n${feedback}\n\nPlease address the annotation feedback above.\n`
        );
        return;
      }
    }
  } catch {
    // Fall back to the raw output below.
  }

  writeIfPresent(process.stdout, output);
};

export { emitAnnotateDecision, exitWithFailure, runPlannotator };
