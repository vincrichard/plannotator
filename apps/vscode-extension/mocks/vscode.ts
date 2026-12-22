// Mock VS Code module for bun:test
// Only implements the APIs that plannotator-webview actually uses.

import type { CodeAction } from "./code-action";
import type { Range } from "./range";
import type { Uri } from "./uri";

export { CodeAction } from "./code-action";
export { Uri } from "./uri";
export { Range } from "./range";
const noop = () => {
  /* inert mock */
};
export interface UriHandler {
  handleUri: (uri: Uri) => ProviderResult<void>;
}

export type ProviderResult<T> =
  | T
  | undefined
  | null
  | Thenable<T | undefined | null>;

export interface Memento {
  get: (key: string, defaultValue?: unknown) => unknown;
  update: (key: string, value: unknown) => Thenable<void>;
}

export interface ExtensionContext {
  subscriptions: { dispose: () => void }[];
  extensionPath: string;
  environmentVariableCollection: {
    replace: (variable: string, value: string) => void;
    append: (variable: string, value: string) => void;
    prepend: (variable: string, value: string) => void;
    delete: (variable: string) => void;
  };
  globalState: Memento;
  workspaceState: Memento;
}

export interface LogOutputChannel {
  info: (message: string, ...args: unknown[]) => void;
  warn: (message: string, ...args: unknown[]) => void;
  error: (message: string | Error, ...args: unknown[]) => void;
  debug: (message: string, ...args: unknown[]) => void;
  appendLine: (value: string) => void;
  dispose: () => void;
}

export interface Position {
  line: number;
  character: number;
}

export interface Selection {
  start: Position;
  end: Position;
  isEmpty: boolean;
}

export interface TextDocument {
  uri: Uri;
  getText: (range?: Range) => string;
}

export interface TextEditorDecorationType {
  dispose: () => void;
}

export interface TextEditor {
  document: TextDocument;
  selection: Selection;
  setDecorations: (
    decorationType: TextEditorDecorationType,
    rangesOrOptions: readonly Range[]
  ) => void;
}

export interface Comment {
  body: string;
  mode: number;
  author: { name: string };
}

export interface CommentThread {
  uri: Uri;
  range: Range | undefined;
  comments: readonly Comment[];
  collapsibleState: number;
  canReply: boolean;
  contextValue?: string;
  dispose: () => void;
}

export interface CommentReply {
  text: string;
  thread: CommentThread;
}

export interface CommentController {
  options?: {
    prompt?: string;
    placeHolder?: string;
  };
  createCommentThread: (
    uri: Uri,
    range: Range,
    comments: readonly Comment[]
  ) => CommentThread;
  dispose: () => void;
}

export interface CodeActionProvider {
  provideCodeActions: (
    document: TextDocument,
    range: Range
  ) => CodeAction[] | undefined;
}

export const commands = {
  registerCommand(_id: string, _handler: (...args: never[]) => unknown) {
    return { dispose: noop };
  },
  async executeCommand(_command: string, ..._args: unknown[]) {
    await Promise.resolve();
  },
};

export interface Webview {
  html: string;
  onDidReceiveMessage: (listener: (message: unknown) => void) => {
    dispose: () => void;
  };
  postMessage: (message: unknown) => Thenable<boolean>;
}

export interface WebviewPanel {
  webview: Webview;
  iconPath?: Uri;
  reveal: (viewColumn?: number) => void;
  dispose: () => void;
  onDidDispose: (listener: () => void) => { dispose: () => void };
}

export const ViewColumn = {
  One: 1,
  Two: 2,
  Three: 3,
};

export const window = {
  registerUriHandler(_handler: unknown) {
    return { dispose: noop };
  },
  async showInformationMessage(_message: string): Promise<string | undefined> {
    return await Promise.resolve<string | undefined>(undefined);
  },
  async showErrorMessage(_message: string): Promise<string | undefined> {
    return await Promise.resolve<string | undefined>(undefined);
  },
  async showInputBox(_options?: unknown): Promise<string | undefined> {
    return await Promise.resolve<string | undefined>(undefined);
  },
  createOutputChannel(_name: string, _options?: unknown): LogOutputChannel {
    return {
      info: noop,
      warn: noop,
      error: noop,
      debug: noop,
      appendLine: noop,
      dispose: noop,
    };
  },
  createWebviewPanel(
    _viewType: string,
    _title: string,
    _showOptions: number,
    _options?: { enableScripts?: boolean; retainContextWhenHidden?: boolean }
  ): WebviewPanel {
    let disposeListener: (() => void) | null = null;
    return {
      webview: {
        html: "",
        onDidReceiveMessage() {
          return { dispose: noop };
        },
        async postMessage() {
          return await Promise.resolve(true);
        },
      },
      reveal: noop,
      dispose() {
        disposeListener?.();
      },
      onDidDispose(listener: () => void) {
        disposeListener = listener;
        return { dispose: noop };
      },
    };
  },
  createTextEditorDecorationType(_options: unknown): TextEditorDecorationType {
    return { dispose: noop };
  },
  get activeTextEditor(): TextEditor | undefined {
    return undefined;
  },
  get visibleTextEditors(): readonly TextEditor[] {
    return [];
  },
  onDidChangeActiveTextEditor(
    _listener: (editor: TextEditor | undefined) => unknown
  ) {
    return { dispose: noop };
  },
};

export const env = {
  async asExternalUri(uri: Uri): Promise<Uri> {
    return await Promise.resolve(uri);
  },
  clipboard: {
    async readText(): Promise<string> {
      return await Promise.resolve("");
    },
    async writeText(_value: string): Promise<void> {
      await Promise.resolve();
    },
  },
  async openExternal(_uri: Uri): Promise<boolean> {
    return await Promise.resolve(true);
  },
};

export const comments = {
  createCommentController(_id: string, _label: string): CommentController {
    return {
      options: {},
      dispose: noop,
      createCommentThread(
        uri: Uri,
        range: Range,
        initialComments: readonly Comment[]
      ): CommentThread {
        return {
          uri,
          range,
          comments: initialComments,
          collapsibleState: 0,
          canReply: true,
          contextValue: "",
          dispose: noop,
        };
      },
    };
  },
};

export const languages = {
  registerCodeActionsProvider(
    _selector: unknown,
    _provider: CodeActionProvider,
    _metadata?: unknown
  ) {
    return { dispose: noop };
  },
};

export const CommentMode = { Preview: 1, Editing: 0 };
export const CommentThreadCollapsibleState = { Collapsed: 0, Expanded: 1 };

export const CodeActionKind = {
  RefactorInline: { value: "refactor.inline" },
};

export const OverviewRulerLane = { Left: 1, Center: 2, Right: 4, Full: 7 };

export const workspace: {
  workspaceFolders: readonly { uri: Uri }[] | undefined;
  getConfiguration: (_section?: string) => {
    get: (_key: string, defaultValue?: unknown) => unknown;
  };
  openTextDocument: (uri: Uri) => Promise<TextDocument>;
  asRelativePath: (
    pathOrUri: string | Uri,
    _includeWorkspaceFolder?: boolean
  ) => string;
} = {
  workspaceFolders: undefined,
  getConfiguration(_section?: string) {
    return {
      get(_key: string, defaultValue?: unknown) {
        return defaultValue;
      },
    };
  },
  async openTextDocument(uri: Uri): Promise<TextDocument> {
    await Promise.resolve();
    return {
      uri,
      getText() {
        return "";
      },
    };
  },
  asRelativePath(
    pathOrUri: string | Uri,
    _includeWorkspaceFolder?: boolean
  ): string {
    return typeof pathOrUri === "string" ? pathOrUri : pathOrUri.fsPath;
  },
};

// Mock EnvironmentVariableCollection
class MockEnvironmentVariableCollection {
  private readonly _vars = new Map<string, string>();

  replace(variable: string, value: string) {
    this._vars.set(variable, value);
  }

  append(variable: string, value: string) {
    this._vars.set(variable, (this._vars.get(variable) ?? "") + value);
  }

  prepend(variable: string, value: string) {
    this._vars.set(variable, value + (this._vars.get(variable) ?? ""));
  }

  delete(variable: string) {
    this._vars.delete(variable);
  }

  get(variable: string) {
    return this._vars.get(variable);
  }

  clear() {
    this._vars.clear();
  }

  [Symbol.iterator]() {
    return this._vars.entries();
  }
}

const createMockMemento = (): Memento => {
  const store = new Map<string, unknown>();
  return {
    get: (key, defaultValue) =>
      store.has(key) ? store.get(key) : defaultValue,
    async update(key: string, value: unknown): Promise<void> {
      store.set(key, value);
      await Promise.resolve();
    },
  };
};

// Factory to create a mock ExtensionContext
export const createMockExtensionContext = (
  extensionPath = "/mock/extension/path"
) => ({
  subscriptions: [] as { dispose: () => void }[],
  extensionPath,
  environmentVariableCollection: new MockEnvironmentVariableCollection(),
  globalState: createMockMemento(),
  workspaceState: createMockMemento(),
});
