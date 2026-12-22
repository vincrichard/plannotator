#!/usr/bin/env node

import {
  emitAnnotateDecision,
  exitWithFailure,
  runPlannotator,
} from "../lib/run-plannotator.js";

const result = runPlannotator(["annotate", ...process.argv.slice(2), "--json"]);

if (result.error || result.status !== 0) {
  exitWithFailure(result, "plannotator annotate");
}

emitAnnotateDecision(result.stdout, "Markdown Annotations");
