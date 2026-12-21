// Mock VS Code module for bun:test
// Only implements the APIs that plannotator-webview actually uses.

export interface UriHandler {
  handleUri(uri: Uri): ProviderResult<void>;
}

export type ProviderResult<T> =
  | T
  | undefined
  | null
  | Thenable<T | undefined | null>;

export interface Memento {
  get<T>(key: string): T | undefined;
  get<T>(key: string, defaultValue: T): T;
  update(key: string, value: unknown): Thenable<void>;
}

export interface ExtensionContext {
  subscriptions: { dispose(): void }[];
  extensionPath: string;
  environmentVariableCollection: {
    replace(variable: string, value: string): void;
    append(variable: string, value: string): void;
    prepend(variable: string, value: string): void;
    delete(variable: string): void;
  };
  globalState: Memento;
  workspaceState: Memento;
}

export interface LogOutputChannel {
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string | Error, ...args: unknown[]): void;
  debug(message: string, ...args: unknown[]): void;
  appendLine(value: string): void;
  dispose(): void;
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
  getText(range?: Range): string;
}

export interface TextEditorDecorationType {
  dispose(): void;
}

export interface TextEditor {
  document: TextDocument;
  selection: Selection;
  setDecorations(
    decorationType: TextEditorDecorationType,
    rangesOrOptions: readonly Range[]
  ): void;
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
  dispose(): void;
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
  createCommentThread(
    uri: Uri,
    range: Range,
    comments: readonly Comment[]
  ): CommentThread;
  dispose(): void;
}

export interface CodeActionProvider {
  provideCodeActions(
    document: TextDocument,
    range: Range
  ): CodeAction[] | undefined;
}

export class CodeAction {
  title: string;
  kind?: { value: string };
  command?: { command: string; title: string };

  constructor(title: string, kind?: { value: string }) {
    this.title = title;
    if (kind !== undefined) {
      this.kind = kind;
    }
  }
}

export class Uri {
  scheme: string;
  authority: string;
  path: string;
  query: string;
  fragment: string;
  fsPath: string;

  constructor(
    scheme: string,
    authority: string,
    path: string,
    query: string,
    fragment: string
  ) {
    this.scheme = scheme;
    this.authority = authority;
    this.path = path;
    this.query = query;
    this.fragment = fragment;
    this.fsPath = path;
  }

  static file(fsPath: string): Uri {
    return new Uri("file", "", fsPath, "", "");
  }

  static parse(value: string): Uri {
    const parsed = new globalThis.URL(value);
    return new Uri(
      parsed.protocol.replace(":", ""),
      parsed.host,
      parsed.pathname,
      parsed.search.replace("?", ""),
      parsed.hash.replace("#", "")
    );
  }

  toString(): string {
    let result = `${this.scheme}://${this.authority}${this.path}`;
    if (this.query) {
      result += `?${this.query}`;
    }
    if (this.fragment) {
      result += `#${this.fragment}`;
    }
    return result;
  }
}

export const commands = {
  registerCommand(_id: string, _handler: (...args: never[]) => unknown) {
    return { dispose() {} };
  },
  async executeCommand(_command: string, ..._args: unknown[]) {},
};

export interface Webview {
  html: string;
  onDidReceiveMessage(listener: (message: unknown) => void): {
    dispose(): void;
  };
  postMessage(message: unknown): Thenable<boolean>;
}

export interface WebviewPanel {
  webview: Webview;
  iconPath?: Uri;
  reveal(viewColumn?: number): void;
  dispose(): void;
  onDidDispose(listener: () => void): { dispose(): void };
}

export const ViewColumn = {
  One: 1,
  Two: 2,
  Three: 3,
};

export const window = {
  registerUriHandler(_handler: unknown) {
    return { dispose() {} };
  },
  async showInformationMessage(_message: string): Promise<string | undefined> {
    return undefined;
  },
  async showErrorMessage(_message: string): Promise<string | undefined> {
    return undefined;
  },
  async showInputBox(_options?: unknown): Promise<string | undefined> {
    return undefined;
  },
  createOutputChannel(_name: string, _options?: unknown): LogOutputChannel {
    return {
      info() {},
      warn() {},
      error() {},
      debug() {},
      appendLine() {},
      dispose() {},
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
          return { dispose() {} };
        },
        postMessage() {
          return Promise.resolve(true);
        },
      },
      reveal() {},
      dispose() {
        disposeListener?.();
      },
      onDidDispose(listener: () => void) {
        disposeListener = listener;
        return { dispose() {} };
      },
    };
  },
  createTextEditorDecorationType(_options: unknown): TextEditorDecorationType {
    return { dispose() {} };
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
    return { dispose() {} };
  },
};

export const env = {
  async asExternalUri(uri: Uri): Promise<Uri> {
    return uri;
  },
  clipboard: {
    async readText(): Promise<string> {
      return "";
    },
    async writeText(_value: string): Promise<void> {},
  },
  async openExternal(_uri: Uri): Promise<boolean> {
    return true;
  },
};

export const comments = {
  createCommentController(_id: string, _label: string): CommentController {
    return {
      options: {},
      dispose() {},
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
          dispose() {},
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
    return { dispose() {} };
  },
};

export class Range {
  start: Position;
  end: Position;
  isEmpty: boolean;
  constructor(
    startLine: number | Position,
    startChar?: number | Position,
    endLine?: number,
    endChar?: number
  ) {
    if (typeof startLine === "object") {
      this.start = startLine;
      this.end =
        typeof startChar === "object" ? startChar : { line: 0, character: 0 };
    } else {
      this.start = {
        line: startLine,
        character: typeof startChar === "number" ? startChar : 0,
      };
      this.end = { line: endLine ?? 0, character: endChar ?? 0 };
    }
    this.isEmpty =
      this.start.line === this.end.line &&
      this.start.character === this.end.character;
  }
  isEqual(other: Range) {
    return (
      this.start.line === other.start.line &&
      this.start.character === other.start.character &&
      this.end.line === other.end.line &&
      this.end.character === other.end.character
    );
  }
}

export const CommentMode = { Preview: 1, Editing: 0 };
export const CommentThreadCollapsibleState = { Collapsed: 0, Expanded: 1 };

export const CodeActionKind = {
  RefactorInline: { value: "refactor.inline" },
};

export const OverviewRulerLane = { Left: 1, Center: 2, Right: 4, Full: 7 };

export const workspace: {
  workspaceFolders: readonly { uri: Uri }[] | undefined;
  getConfiguration(_section?: string): {
    get(_key: string, defaultValue?: unknown): unknown;
  };
  openTextDocument(uri: Uri): Promise<TextDocument>;
  asRelativePath(
    pathOrUri: string | Uri,
    _includeWorkspaceFolder?: boolean
  ): string;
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
    this._vars.set(variable, (this._vars.get(variable) || "") + value);
  }

  prepend(variable: string, value: string) {
    this._vars.set(variable, value + (this._vars.get(variable) || ""));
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

function createMockMemento(): Memento {
  const store = new Map<string, unknown>();
  function get<T>(key: string): T | undefined;
  function get<T>(key: string, defaultValue: T): T;
  function get<T>(key: string, defaultValue?: T): T | undefined {
    return (store.has(key) ? store.get(key) : defaultValue) as T | undefined;
  }
  return {
    get,
    update(key: string, value: unknown): Promise<void> {
      store.set(key, value);
      return Promise.resolve();
    },
  };
}

// Factory to create a mock ExtensionContext
export function createMockExtensionContext(
  extensionPath = "/mock/extension/path"
) {
  return {
    subscriptions: [] as { dispose: () => void }[],
    extensionPath,
    environmentVariableCollection: new MockEnvironmentVariableCollection(),
    globalState: createMockMemento(),
    workspaceState: createMockMemento(),
  };
}
