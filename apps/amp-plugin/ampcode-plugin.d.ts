declare module "@ampcode/plugin" {
  export interface PluginLogger {
    log: (...args: unknown[]) => void;
    warn?: (...args: unknown[]) => void;
    error?: (...args: unknown[]) => void;
  }

  export interface PluginCommandOptions {
    title: string;
    category?: string;
    description?: string;
  }

  export interface PluginUIInputOptions {
    title: string;
    helpText?: string;
    submitButtonText?: string;
    placeholder?: string;
    initialValue?: string;
  }

  export interface PluginUI {
    input: (options: PluginUIInputOptions) => Promise<string | undefined>;
    notify: (message: string) => Promise<void> | void;
  }

  export type ThreadMessageContentBlock =
    | { type: "text"; text: string }
    | { type: "thinking"; thinking: string }
    | {
        type: "tool_use";
        id: string;
        name: string;
        input: Record<string, unknown>;
      };

  export interface ThreadMessage {
    role: string;
    id: string;
    content: ThreadMessageContentBlock[];
  }

  export interface ThreadMessagesOptions {
    from?: "start" | "end";
    limit?: number;
    roles?: string[];
  }

  export interface PluginThread {
    messages: (options?: ThreadMessagesOptions) => Promise<ThreadMessage[]>;
    append: (
      messages: { type: "user-message"; content: string }[]
    ) => Promise<void>;
  }

  export interface ShellCommandResult {
    exitCode: number;
    stdout: string;
    stderr: string;
  }

  export interface PluginCommandContext {
    ui: PluginUI;
    thread?: PluginThread;
    $: (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ) => Promise<ShellCommandResult>;
  }

  export interface PluginAPI {
    logger: PluginLogger;
    registerCommand: (
      name: string,
      options: PluginCommandOptions,
      handler: (ctx: PluginCommandContext) => void | Promise<void>
    ) => void;
  }
}
