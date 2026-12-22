import {
  agentSessionPattern,
  discoverAgentSession,
} from "@plannotator/core/agent-session";
import type { AgentProvider } from "@plannotator/core/agent-session";
import { hasValue } from "@plannotator/core/project";
import type { ReadOnlyFork } from "@plannotator/shared/read-only-fork";

import { antigravityAnswer } from "./read-only-fork-antigravity";
import { claudeAnswer } from "./read-only-fork-claude";
import { codexAnswer } from "./read-only-fork-codex";
import { opencodeAnswer } from "./read-only-fork-opencode";

export interface ForkParent {
  provider: AgentProvider;
  sessionId: string;
  cwd: string;
}

/** Answers in a read-only fork of `parent`, creating it when `sessionId` is unset; `remember` validates each fork id the CLI reports. */
export type ForkAnswer = (
  parent: ForkParent,
  sessionId: string | undefined,
  prompt: string,
  signal: AbortSignal,
  remember: (id: unknown) => string,
  executable?: string,
  onActivity?: () => void
) => Promise<string>;

/** One read-only-fork-<provider>.ts per CLI; the identity each one forks lives in @plannotator/core/agent-session. */
const ANSWERS: Record<AgentProvider, ForkAnswer> = {
  codex: codexAnswer,
  claude: claudeAnswer,
  opencode: opencodeAnswer,
  antigravity: antigravityAnswer,
};

export const discoverForkParent = (
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd()
): ForkParent | null => {
  const session = discoverAgentSession(env);
  return session && { ...session, cwd };
};

export interface ReadOnlyForkOptions {
  /** Server-owned task instructions; each caller supplies its own task. */
  instructions: string;
  sessionId?: string;
  onSessionId?: (sessionId: string) => void;
  /** Overrides are server-owned, never accepted from the browser. */
  executablePath?: string;
}

export const createReadOnlyFork = (
  parent: ForkParent,
  options: ReadOnlyForkOptions
): ReadOnlyFork => {
  const pattern = agentSessionPattern(parent.provider);
  if (
    !pattern.test(parent.sessionId) ||
    (hasValue(options.sessionId) &&
      (!pattern.test(options.sessionId) ||
        options.sessionId === parent.sessionId))
  ) {
    throw new Error("Invalid discussion fork identity");
  }
  let { sessionId } = options;
  let active: AbortController | null = null;
  let disposed = false;
  const remember = (id: unknown) => {
    if (
      typeof id !== "string" ||
      !pattern.test(id) ||
      id === parent.sessionId ||
      (hasValue(sessionId) && sessionId !== id)
    ) {
      throw new Error(
        "Agent did not return the expected separate discussion fork"
      );
    }
    if (!hasValue(sessionId)) {
      sessionId = id;
      options.onSessionId?.(id);
    }
    return id;
  };
  return {
    async answer(prompt, signal, onActivity) {
      if (disposed) {
        throw new Error("Discussion is closed");
      }
      if (active) {
        throw new Error("An answer is already running");
      }
      signal.throwIfAborted();
      active = new AbortController();
      const controller = active;
      const abort = () => {
        controller.abort(signal.reason);
      };
      signal.addEventListener("abort", abort, { once: true });
      try {
        const text = await ANSWERS[parent.provider](
          parent,
          sessionId,
          `${options.instructions}\n\n${prompt}`,
          controller.signal,
          remember,
          options.executablePath,
          onActivity
        );
        controller.signal.throwIfAborted();
        if (!hasValue(sessionId) || !text.trim()) {
          throw new Error("Agent completed without a final answer");
        }
        return { sessionId, text };
      } catch (error) {
        controller.signal.throwIfAborted();
        throw error;
      } finally {
        signal.removeEventListener("abort", abort);
        active = null;
      }
    },
    dispose() {
      disposed = true;
      active?.abort(new Error("Discussion closed"));
    },
  };
};
