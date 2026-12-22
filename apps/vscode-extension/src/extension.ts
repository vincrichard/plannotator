import * as fs from "node:fs";
import path from "node:path";

import * as vscode from "vscode";

import { getPlannotatorDataDir } from "../../../packages/shared/data-dir";
import { createCookieProxy } from "./cookie-proxy";
import {
  setActiveProxyPort,
  registerEditorAnnotationCommand,
} from "./editor-annotations";
import { createIpcServer } from "./ipc-server";
import { PanelManager } from "./panel-manager";

const IPC_REGISTRY = path.join(getPlannotatorDataDir(), "vscode-ipc.json");

const readIpcRegistry = (): Record<string, number> => {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(IPC_REGISTRY, "utf-8"));
    if (typeof value !== "object" || value === null) {
      return {};
    }
    const registry: Record<string, number> = {};
    for (const [key, port] of Object.entries<unknown>({ ...value })) {
      if (typeof port === "number") {
        registry[key] = port;
      }
    }
    return registry;
  } catch {
    return {};
  }
};

const writeIpcRegistry = (registry: Record<string, number>): void => {
  const dir = path.dirname(IPC_REGISTRY);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(IPC_REGISTRY, JSON.stringify(registry, null, 2));
};

const registerIpcPort = (workspacePath: string, port: number): void => {
  const registry = readIpcRegistry();
  registry[workspacePath] = port;
  writeIpcRegistry(registry);
};

const unregisterIpcPort = (workspacePath: string): void => {
  const registry = readIpcRegistry();
  Reflect.deleteProperty(registry, workspacePath);
  writeIpcRegistry(registry);
};

const COOKIE_KEY = "plannotator-cookies";

const log = vscode.window.createOutputChannel("Plannotator", { log: true });

interface StateStore {
  get: (key: string) => unknown;
  update: (key: string, value: unknown) => Thenable<void>;
}
interface ExtensionHost extends Pick<
  vscode.ExtensionContext,
  "extensionPath" | "subscriptions"
> {
  globalState: StateStore;
  workspaceState: StateStore;
  environmentVariableCollection: Pick<
    vscode.EnvironmentVariableCollection,
    "replace" | "prepend"
  >;
}

export const activate = async (context: ExtensionHost): Promise<void> => {
  const panelManager = new PanelManager();
  panelManager.setExtensionPath(context.extensionPath);

  const openInPanel = async (url: string) => {
    log.info(`[open] received url: ${url}`);

    // Each panel gets its own cookie proxy so multiple agents
    // can point to different upstream servers without conflicts.
    const proxy = await createCookieProxy({
      loadCookies: () => {
        const value: unknown = context.globalState.get(COOKIE_KEY);
        const cookies = typeof value === "string" ? value : "";
        log.info(`[load] ${cookies.length} chars: ${cookies.slice(0, 120)}…`);
        return cookies;
      },
      onSaveCookies: (cookies) => {
        log.info(`[save] ${cookies.length} chars: ${cookies.slice(0, 120)}…`);
        context.globalState.update(COOKIE_KEY, cookies);
      },
      onClose: () => {
        log.info("[close] received close signal from plannotator");
      },
    });

    const panel = await panelManager.open(proxy.rewriteUrl(url));
    setActiveProxyPort(proxy.port);

    // Auto-close this specific panel when plannotator signals completion
    proxy.events.addEventListener("close", () => {
      panel.dispose();
    });

    // Clean up proxy server and editor annotations state when the panel is closed
    panel.onDidDispose(() => {
      proxy.server.close();
      setActiveProxyPort(null);
    });

    vscode.window.showInformationMessage("Plannotator panel opened");
  };

  const tryOpen = async (url: string) => {
    try {
      await openInPanel(url);
    } catch (error) {
      log.error(`[open] failed: ${String(error)}`);
      vscode.window.showErrorMessage(`Plannotator: ${String(error)}`);
    }
  };
  // Start local IPC server to receive URLs from the router script.
  // Reuse the last port so restored terminals still have a valid PLANNOTATOR_VSCODE_PORT.
  const storedPort: unknown = context.workspaceState.get("ipcPort");
  const lastPort = typeof storedPort === "number" ? storedPort : undefined;
  const { server, port } = await createIpcServer((url) => {
    void tryOpen(url);
  }, lastPort);
  context.workspaceState.update("ipcPort", port);
  context.subscriptions.push({ dispose: () => server.close() });

  // Write IPC port to file-based registry so non-terminal processes (e.g. hooks)
  // can discover it without relying on environmentVariableCollection.
  const workspacePath =
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "";
  if (workspacePath) {
    registerIpcPort(workspacePath, port);
    context.subscriptions.push({
      dispose: () => {
        unregisterIpcPort(workspacePath);
      },
    });
  }

  // Inject env vars into integrated terminals
  const config = vscode.workspace.getConfiguration("plannotatorWebview");
  const injectBrowser = config.get("injectBrowser", true);

  if (injectBrowser) {
    const binDir = path.join(context.extensionPath, "bin");
    const routerPath = path.join(binDir, "open-in-vscode");
    context.environmentVariableCollection.replace(
      "PLANNOTATOR_BROWSER",
      routerPath
    );
    context.environmentVariableCollection.replace(
      "PLANNOTATOR_VSCODE_PORT",
      String(port)
    );
    context.environmentVariableCollection.prepend(
      "PATH",
      binDir + path.delimiter
    );
  }

  // Register command for manual URL opening
  const openCommand = vscode.commands.registerCommand(
    "plannotator-webview.openUrl",
    async () => {
      const url = await vscode.window.showInputBox({
        prompt: "Enter the Plannotator URL to open",
        placeHolder: "http://localhost:3000",
      });
      if (typeof url === "string" && url.length > 0) {
        void tryOpen(url);
      }
    }
  );
  context.subscriptions.push(openCommand);

  // Register editor annotation command
  registerEditorAnnotationCommand(context, log);
};

export const deactivate = (): void => {
  /* VS Code disposes subscriptions. */
};
