import { hasText } from "../hooks/mod/values";
import {
  annotateOutcomeExitCode,
  serializeStrictAnnotateResult,
  STRICT_GATE_ERROR_EXIT_CODE,
  writeAnnotateResultFile,
} from "./strict-annotate-result";
import type { AnnotateOutcome } from "./strict-annotate-result";

export interface CompleteAnnotateCommandOptions {
  waitForDecision: () => Promise<AnnotateOutcome>;
  settleAfterDecision: () => Promise<void>;
  stopServer: () => void;
  requireApproval: boolean;
  resultFile?: string;
  writeResultFile?: (resultFile: string, serialized: string) => Promise<void>;
  writeStdout?: (output: string) => Promise<void>;
  emitLegacyOutcome: (result: AnnotateOutcome) => void;
  exit?: (code: number) => void;
  logError?: (message: string) => void;
}

export const writeStdout = async (output: string): Promise<void> => {
  const { promise, resolve, reject } = Promise.withResolvers<null>();
  process.stdout.write(output, (failure) => {
    if (failure) {
      reject(failure);
    } else {
      resolve(null);
    }
  });
  await promise;
};

export const completeAnnotateCommand = async ({
  waitForDecision,
  settleAfterDecision,
  stopServer,
  requireApproval,
  resultFile,
  writeResultFile = writeAnnotateResultFile,
  writeStdout: outputWriter = writeStdout,
  emitLegacyOutcome,
  exit = (code) => process.exit(code),
  logError = (message) => {
    console.error(message);
  },
}: CompleteAnnotateCommandOptions): Promise<void> => {
  const result = await waitForDecision();
  await settleAfterDecision();
  stopServer();

  if (requireApproval || hasText(resultFile)) {
    const serialized = serializeStrictAnnotateResult(result);
    try {
      // stdout first: the reviewer's autosaved draft is already gone by the
      // time we get here, so their completed decision must reach at least one
      // channel before a result-file publication failure can abort the run.
      // Result-file publication is best-effort on top of that record.
      await outputWriter(`${serialized}\n`);
      if (hasText(resultFile)) {
        await writeResultFile(resultFile, serialized);
      }
    } catch (error) {
      // The result file was not published (or stdout itself was unwritable):
      // an environment error, not a reviewer outcome. Exit 2 — fail-closed, but
      // distinct from exit 1's "gate ran and the reviewer did not approve".
      // The stdout decision record has already been emitted unless stdout was
      // the thing that failed.
      logError(error instanceof Error ? error.message : String(error));
      exit(STRICT_GATE_ERROR_EXIT_CODE);
      return;
    }
    exit(annotateOutcomeExitCode(result, requireApproval));
    return;
  }

  emitLegacyOutcome(result);
  exit(0);
};
