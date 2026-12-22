/**
 * The part of Claude Code's mod test harness (`claude plugin test`) that
 * tests/register.test.ts uses. Claude Code provides the module at run time and
 * writes its full declarations with `/plugin-types`; they are not vendored.
 */
declare module "claude-code/testing" {
  interface ContextBlock {
    name: string;
    text: string;
  }

  interface ToolSchema {
    required?: string[];
    properties: Record<string, { type?: string; enum?: string[] }>;
  }

  /** What a hook beneath the mod receives, by event name. */
  interface HookEvents {
    "command.list": object;
    "command.register": { name: string };
    "command.run": { command: string };
    "env.set": { name: string; value?: string };
    "fs.exists": { path: string };
    "fs.read": { path: string };
    "fs.write": { path: string; text: string };
    "http.fetch": { url: string; init?: { method?: string; body?: string } };
    "process.run": { argv: string[] };
    "prompt.context": { blocks: ContextBlock[] };
    "prompt.submit": { text: string; origin?: unknown };
    "session.cwd": object;
    "session.end": { sessionId: string };
    "session.id": object;
    "session.messages": object;
    "session.start": { cwd: string };
    "tool.call": { tool: string; command?: string };
    "tool.register": { name: string; inputSchema: ToolSchema };
    "ui.log": { text: string };
    "ui.status": object;
    "ui.toast": object;
  }

  interface Engine {
    command: {
      run: (event: {
        command: string;
        args: string;
        origin: { kind: string };
      }) => Promise<{ text: string }>;
    };
    prompt: {
      context: (event: {
        blocks: ContextBlock[];
      }) => Promise<{ blocks: ContextBlock[] }>;
    };
    session: {
      start: (event: {
        surface: string | null;
        isInteractive: boolean;
        cwd: string;
      }) => Promise<unknown>;
      end: (event: { reason: string; sessionId: string }) => Promise<unknown>;
    };
    tool: {
      call: (event: {
        tool: string;
        [field: string]: unknown;
      }) => Promise<{ deny?: string; result?: unknown }>;
    };
  }

  /** Puts a hook beneath the mod. */
  type On = <Name extends keyof HookEvents>(
    name: Name,
    hook: (engine: Engine, event: HookEvents[Name]) => unknown
  ) => void;

  interface Expectation {
    not: Expectation;
    toBe: (expected: unknown) => void;
    toBeDefined: () => void;
    toBeUndefined: () => void;
    toContain: (expected: unknown) => void;
    toEqual: (expected: unknown) => void;
    toHaveLength: (expected: number) => void;
  }

  const describe: (name: string, body: () => void) => void;
  const expect: (value: unknown) => Expectation;
  const mock: {
    clock: (on: On) => { advance: (ms: number) => Promise<void> };
    env: (on: On, variables: Record<string, string>) => void;
    store: (on: On, entries: Record<string, unknown>) => void;
  };
  const test: (
    name: string,
    run: (engine: Engine, on: On) => Promise<void>
  ) => void;
  const tier: (name: string) => void;
}
