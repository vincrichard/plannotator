import { required, hasValue } from "./project.ts";

type Env = Record<string, string | undefined>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * How each agent CLI names its session in the shells it runs, innermost first: a nested CLI inherits
 * its parent's variables, so the nearest agent must win. Adding a CLI: an entry here, its answer in
 * packages/server/read-only-fork-<provider>.ts, and the same entry in the launcher's agents.py.
 */
export const AGENT_SESSIONS = [
  {
    provider: "opencode",
    pattern: /^ses_[a-zA-Z0-9_-]{1,128}$/u,
    session: (env: Env) => env.OPENCODE_SESSION_ID,
  },
  // agy sets this only in its own tool shells, so it names the innermost agent even under an outer Claude or Codex.
  {
    provider: "antigravity",
    pattern: UUID,
    session: (env: Env) => env.ANTIGRAVITY_CONVERSATION_ID,
  },
  {
    provider: "claude",
    pattern: UUID,
    session: (env: Env) =>
      (env.PLANNOTATOR_SESSION_TAG?.match(
        /^claude-code:(?<session>.+)$/u
      )?.[1] ??
        "") ||
      env.CLAUDE_CODE_SESSION_ID,
  },
  {
    provider: "codex",
    pattern: UUID,
    session: (env: Env) => env.CODEX_THREAD_ID,
  },
] as const;

export type AgentProvider = (typeof AGENT_SESSIONS)[number]["provider"];
export interface AgentSession {
  provider: AgentProvider;
  sessionId: string;
}

export const agentSessionPattern = (provider: AgentProvider): RegExp =>
  required(AGENT_SESSIONS.find((agent) => agent.provider === provider)).pattern;

/** Only the launching session, never the newest one on disk: that can belong to another review. */
export const discoverAgentSession = (env: Env): AgentSession | null => {
  let provider = env.PLANNOTATOR_DISCUSSION_PROVIDER;
  let sessionId = env.PLANNOTATOR_DISCUSSION_SESSION_ID;
  if (provider === undefined && sessionId === undefined) {
    for (const agent of AGENT_SESSIONS) {
      sessionId = agent.session(env);
      if (hasValue(sessionId)) {
        ({ provider } = agent);
        break;
      }
    }
  }
  const agent = AGENT_SESSIONS.find(
    (candidate) => candidate.provider === provider
  );
  return agent && hasValue(sessionId) && agent.pattern.test(sessionId)
    ? { provider: agent.provider, sessionId }
    : null;
};

/** Last-turn capture keys snapshots by a UUID session; OpenCode ids do not qualify. */
export const turnSessionId = (env: Env): string | undefined => {
  const id =
    env.PLANNOTATOR_DISCUSSION_SESSION_ID ??
    discoverAgentSession(env)?.sessionId;
  return hasValue(id) && UUID.test(id) ? id : undefined;
};
