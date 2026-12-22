/**
 * Editor Annotations — VS Code side.
 *
 * Uses CommentController for inline comment threads, CodeActionProvider
 * for lightbulb discoverability, and decorations for visual highlighting.
 * POSTs captured selections to the plannotator server through the cookie proxy.
 */

import { once } from "node:events";
import * as http from "node:http";
import path from "node:path";

import * as vscode from "vscode";

// ── State ──────────────────────────────────────────────────────────

let activeProxyPort: number | null = null;
let commentController: vscode.CommentController | null = null;
let annotationDecorationType: vscode.TextEditorDecorationType | null = null;

/** Map of CommentThread → server-side annotation id */
const threadIds = new Map<vscode.CommentThread, string>();

/** Map of file URI string → decorated ranges */
const decoratedRanges = new Map<string, vscode.Range[]>();

// ── Thread helpers ─────────────────────────────────────────────────

const disposeAllThreads = (): void => {
  for (const [thread] of threadIds) {
    thread.dispose();
  }
  threadIds.clear();
};

const clearAllDecorations = (): void => {
  if (!annotationDecorationType) {
    return;
  }
  for (const editor of vscode.window.visibleTextEditors) {
    editor.setDecorations(annotationDecorationType, []);
  }
  decoratedRanges.clear();
};

const createController = (): void => {
  if (commentController) {
    return;
  }

  commentController = vscode.comments.createCommentController(
    "plannotator",
    "Plannotator"
  );

  // No commentingRangeProvider — we don't show the + gutter icons on every line.
  // Users create annotations via keyboard shortcut, right-click, or lightbulb.

  commentController.options = {
    prompt: "Add annotation comment (optional)",
    placeHolder: "Your comment...",
  };
};

// ── Public API ─────────────────────────────────────────────────────

export const setActiveProxyPort = (port: number | null): void => {
  activeProxyPort = port;
  if (port === null) {
    disposeAllThreads();
    clearAllDecorations();
    if (commentController) {
      commentController.dispose();
      commentController = null;
    }
  } else {
    createController();
  }
};

// ── HTTP helpers ───────────────────────────────────────────────────

const requestProxy = async (
  port: number,
  method: string,
  urlPath: string,
  body?: string
): Promise<string> => {
  const headers: Record<string, string | number> = {};
  if (typeof body === "string" && body.length > 0) {
    headers["Content-Type"] = "application/json";
    headers["Content-Length"] = Buffer.byteLength(body);
  }

  const req = http.request({
    hostname: "127.0.0.1",
    port,
    path: urlPath,
    method,
    headers,
  });
  const response = once(req, "response");
  req.end(body);
  const args: unknown[] = await response;
  const [res] = args;
  if (!(res instanceof http.IncomingMessage)) {
    throw new TypeError("Missing response");
  }
  let data = "";
  for await (const chunk of res) {
    data += String(chunk);
  }
  if (
    res.statusCode !== undefined &&
    res.statusCode >= 200 &&
    res.statusCode < 300
  ) {
    return data;
  }
  throw new Error(`HTTP ${res.statusCode}: ${data}`);
};

const refreshDecorations = (editor: vscode.TextEditor): void => {
  if (!annotationDecorationType) {
    return;
  }
  const uri = editor.document.uri.toString();
  const ranges = decoratedRanges.get(uri) ?? [];
  editor.setDecorations(annotationDecorationType, ranges);
};

// ── Decoration helpers ─────────────────────────────────────────────

const addDecoration = (uri: vscode.Uri, range: vscode.Range): void => {
  const key = uri.toString();
  const ranges = decoratedRanges.get(key) ?? [];
  ranges.push(range);
  decoratedRanges.set(key, ranges);

  // Apply to visible editor if it matches
  const editor = vscode.window.visibleTextEditors.find(
    (e) => e.document.uri.toString() === key
  );
  if (editor) {
    refreshDecorations(editor);
  }
};

const removeDecoration = (uri: vscode.Uri, range: vscode.Range): void => {
  const key = uri.toString();
  const ranges = decoratedRanges.get(key);
  if (!ranges) {
    return;
  }

  const idx = ranges.findIndex((r) => r.isEqual(range));
  if (idx !== -1) {
    ranges.splice(idx, 1);
  }
  if (ranges.length === 0) {
    decoratedRanges.delete(key);
  }

  const editor = vscode.window.visibleTextEditors.find(
    (e) => e.document.uri.toString() === key
  );
  if (editor) {
    refreshDecorations(editor);
  }
};

export const registerEditorAnnotationCommand = (
  context: Pick<vscode.ExtensionContext, "extensionPath" | "subscriptions">,
  log: vscode.LogOutputChannel
): void => {
  // Create decoration type with gutter icon
  const gutterIconPath = vscode.Uri.file(
    path.join(context.extensionPath, "images", "annotation-gutter.svg")
  );

  annotationDecorationType = vscode.window.createTextEditorDecorationType({
    backgroundColor: "rgba(255, 180, 50, 0.15)",
    isWholeLine: true,
    borderWidth: "0 0 0 4px",
    borderStyle: "solid",
    borderColor: "rgba(255, 180, 50, 0.7)",
    overviewRulerColor: "rgba(255, 180, 50, 0.7)",
    overviewRulerLane: vscode.OverviewRulerLane.Left,
    gutterIconPath,
    gutterIconSize: "contain",
  });

  // Submit handler — registered as a command so it works with the comment widget
  const submitCommand = vscode.commands.registerCommand(
    "plannotator-webview.submitComment",
    async (reply: vscode.CommentReply) => {
      if (activeProxyPort === null) {
        return;
      }

      const { thread } = reply;
      const { range } = thread;
      if (!range) {
        return;
      }

      const document = await vscode.workspace.openTextDocument(thread.uri);
      const selectedText = document.getText(range);
      const filePath = vscode.workspace.asRelativePath(thread.uri, false);
      const lineStart = range.start.line + 1;
      const lineEnd = range.end.line + 1;

      try {
        const body = JSON.stringify({
          filePath,
          selectedText,
          lineStart,
          lineEnd,
          comment: reply.text || undefined,
        });

        const responseBody = await requestProxy(
          activeProxyPort,
          "POST",
          "/api/editor-annotation",
          body
        );
        const replyBody: unknown = JSON.parse(responseBody);
        if (
          typeof replyBody !== "object" ||
          replyBody === null ||
          !("id" in replyBody) ||
          typeof replyBody.id !== "string"
        ) {
          throw new Error("Missing annotation id");
        }
        const { id } = replyBody;

        // Set thread to preview mode with the comment
        const comment: vscode.Comment = {
          body: reply.text || "_(no comment)_",
          mode: vscode.CommentMode.Preview,
          author: { name: "You" },
        };
        thread.comments = [comment];
        thread.canReply = false;
        thread.contextValue = "plannotator-thread";
        threadIds.set(thread, id);

        // Add decoration
        addDecoration(thread.uri, range);

        log.info(
          `[editor-annotation] added: ${filePath}:${lineStart}-${lineEnd}`
        );
      } catch (error) {
        log.error(`[editor-annotation] failed: ${String(error)}`);
        vscode.window.showErrorMessage("Plannotator: Failed to add annotation");
        thread.dispose();
      }
    }
  );
  context.subscriptions.push(submitCommand);

  // ── Delete command ─────────────────────────────────────────────

  const deleteCommand = vscode.commands.registerCommand(
    "plannotator-webview.deleteEditorAnnotation",
    async (thread: vscode.CommentThread) => {
      if (activeProxyPort === null) {
        return;
      }

      const id = threadIds.get(thread);
      if (typeof id === "string" && id.length > 0) {
        try {
          await requestProxy(
            activeProxyPort,
            "DELETE",
            `/api/editor-annotation?id=${encodeURIComponent(id)}`
          );
        } catch (error) {
          log.error(`[editor-annotation] delete failed: ${String(error)}`);
        }
        threadIds.delete(thread);
      }

      if (thread.range) {
        removeDecoration(thread.uri, thread.range);
      }
      thread.dispose();
    }
  );
  context.subscriptions.push(deleteCommand);

  // ── Add Annotation command (keyboard shortcut / context menu) ──

  const addCommand = vscode.commands.registerCommand(
    "plannotator-webview.addEditorAnnotation",
    () => {
      if (activeProxyPort === null || !commentController) {
        vscode.window.showInformationMessage(
          "No active Plannotator session. Open a plan review first."
        );
        return;
      }

      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.selection.isEmpty) {
        vscode.window.showInformationMessage(
          "Select text in the editor first."
        );
        return;
      }

      // Create a comment thread at the selection — opens expanded with input ready
      const range = new vscode.Range(
        editor.selection.start,
        editor.selection.end
      );
      const thread = commentController.createCommentThread(
        editor.document.uri,
        range,
        []
      );
      thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    }
  );
  context.subscriptions.push(addCommand);

  // ── CodeActionProvider (lightbulb menu) ────────────────────────

  const codeActionProvider = vscode.languages.registerCodeActionsProvider(
    "*",
    {
      provideCodeActions(document, range) {
        if (activeProxyPort === null || range.isEmpty) {
          return [];
        }

        const action = new vscode.CodeAction(
          "Plannotator: Annotate Selection",
          vscode.CodeActionKind.RefactorInline
        );
        action.command = {
          command: "plannotator-webview.addEditorAnnotation",
          title: "Plannotator: Annotate Selection",
        };
        return [action];
      },
    },
    { providedCodeActionKinds: [vscode.CodeActionKind.RefactorInline] }
  );

  context.subscriptions.push(
    codeActionProvider,
    // Refresh decorations when switching editor tabs
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor) {
        refreshDecorations(editor);
      }
    })
  );
};
