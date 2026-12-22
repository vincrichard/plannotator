import type { OpenCodeClient, SessionPrompt } from "./cli-bridge";

const OPENCODE_PROMPT_DELIVERY_ERROR_CODE =
  "PLANNOTATOR_OPENCODE_PROMPT_DELIVERY";

export class OpenCodePromptDeliveryError extends Error {
  readonly code = OPENCODE_PROMPT_DELIVERY_ERROR_CODE;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "OpenCodePromptDeliveryError";
  }
}

export const isOpenCodePromptDeliveryError = (
  error: unknown
): error is OpenCodePromptDeliveryError =>
  error instanceof OpenCodePromptDeliveryError ||
  (error instanceof Error &&
    "code" in error &&
    error.code === OPENCODE_PROMPT_DELIVERY_ERROR_CODE);

export const shouldFallbackAfterEmbeddedError = (
  runtime: string,
  error: unknown
): boolean => runtime !== "embedded" && !isOpenCodePromptDeliveryError(error);

export const deliverOpenCodePrompt = async (input: {
  client: OpenCodeClient;
  prompt: SessionPrompt;
  failureMessage: string;
}): Promise<void> => {
  try {
    if (typeof input.client.session?.prompt !== "function") {
      throw new TypeError("OpenCode session prompt API is unavailable.");
    }
    await input.client.session.prompt(input.prompt);
  } catch (error) {
    try {
      void input.client.app?.log?.({
        level: "error",
        message: `[Plannotator] ${input.failureMessage}`,
      });
    } catch {
      // Preserve the delivery failure if logging is unavailable.
    }
    throw new OpenCodePromptDeliveryError(input.failureMessage, {
      cause: error,
    });
  }
};
