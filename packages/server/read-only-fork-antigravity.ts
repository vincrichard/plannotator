import { spawn } from 'node:child_process';
import { guardChildStreams, writeChildLine } from '../ai/providers/child-io';
import { killWindowsProcessTree } from '../ai/providers/command-path';
import type { ForkParent } from './read-only-fork';

const STARTUP_TIMEOUT_MS = 2 * 60_000;
/**
 * Deny rules hold in every agy mode and for its subagents; `--settings` is per run and never saved.
 * shortcut: agy has no rule or setting for `search_web`, so a question may reach Google Search; deny it once agy offers one.
 */
export const ANTIGRAVITY_READ_ONLY_SETTINGS = JSON.stringify({
  toolPermission: 'request-review', allowNonWorkspaceAccess: false, enableTerminalSandbox: true,
  permissions: {
    allow: ['read_file(*)'],
    deny: ['write_file(*)', 'command(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)'],
  },
});

type Message = Record<string, any>;

/** The parent's ANTIGRAVITY_* variables point at its live language server; a fork must not act through it. */
function childEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('ANTIGRAVITY_')));
}

/** Runs agy, feeding `first` on stdin; `onLine` returns the result once it has one. */
function runAgy(executable: string, args: string[], cwd: string, label: string, signal: AbortSignal, first: string,
  keepStdin: boolean, onLine: (message: Message, write: (message: Message) => void) => unknown): Promise<unknown> {
  const child = spawn(executable, args, { cwd, env: childEnv(), stdio: ['pipe', 'pipe', 'ignore'] });
  return new Promise((resolve, reject) => {
    let buffer = '';
    let result: unknown;
    let failure: Error | undefined;
    const kill = () => { if (!killWindowsProcessTree(child.pid)) child.kill('SIGKILL'); };
    const fail = (error: Error) => { failure ??= error; kill(); };
    const startupTimer = setTimeout(() => fail(new Error(`${label} did not start within 2 minutes`)), STARTUP_TIMEOUT_MS);
    startupTimer.unref?.();
    const abort = () => fail(new Error('Answer cancelled'));
    signal.addEventListener('abort', abort, { once: true });
    const send = (line: string) => { const error = writeChildLine(child, line, label, fail); if (error) fail(error); };
    guardChildStreams(child, label, fail);
    child.on('error', error => { clearTimeout(startupTimer); signal.removeEventListener('abort', abort); reject(error); });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      if (buffer.length > 4 * 1024 * 1024) { fail(new Error(`${label} output exceeded the limit`)); return; }
      let boundary: number;
      while ((boundary = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 1);
        if (!line.trim() || result !== undefined) continue;
        try {
          clearTimeout(startupTimer);
          result = onLine(JSON.parse(line), message => send(JSON.stringify(message) + '\n'));
          if (result !== undefined && keepStdin) kill();
        } catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
      }
    });
    child.on('close', code => {
      clearTimeout(startupTimer);
      signal.removeEventListener('abort', abort);
      if (failure) reject(failure);
      else if (result !== undefined) resolve(result);
      else reject(new Error(`${label} exited with status ${code}; check agy authentication and that the conversation exists`));
    });
    send(first);
    if (!keepStdin) child.stdin.end();
    if (signal.aborted) abort();
  });
}

/** Native ACP fork, then a print-mode turn on the fork under deny rules (ACP takes no settings). */
export async function antigravityAnswer(parent: ForkParent, sessionId: string | undefined, prompt: string, signal: AbortSignal,
  remember: (id: unknown) => string, executable = 'agy', onActivity?: () => void): Promise<string> {
  signal.throwIfAborted();
  let id = sessionId;
  if (!id) {
    let forked: unknown;
    const rpc = (rpcId: number, method: string, params: object) => ({ jsonrpc: '2.0', id: rpcId, method, params });
    id = remember(await runAgy(executable, ['acp'], parent.cwd, 'Antigravity fork', signal,
      JSON.stringify(rpc(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} })) + '\n', true, (message, write) => {
        if (message.method !== undefined) {
          if (message.id !== undefined) write({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Not supported' } });
          return;
        }
        if (message.id === 3) return forked; // Closing saves the fork; a refused close does not undo it.
        if (message.error) throw new Error(message.error.message || 'Antigravity refused to fork the conversation');
        if (message.id === 1) write(rpc(2, 'session/fork', { sessionId: parent.sessionId, cwd: parent.cwd, mcpServers: [] }));
        else if (message.id === 2) {
          forked = message.result?.sessionId;
          write(rpc(3, 'session/close', { sessionId: forked }));
        }
      }));
    onActivity?.();
  }
  return await runAgy(executable, ['--conversation', id, '--settings', ANTIGRAVITY_READ_ONLY_SETTINGS, '--disable-slash-commands',
    '--input-format', 'stream-json', '--output-format', 'stream-json'], parent.cwd, 'Antigravity discussion', signal,
    JSON.stringify({ event: 'user', message: { role: 'user', content: prompt } }) + '\n', false, message => {
      if (message.event === 'init') remember(message.conversation_id);
      else if (message.event === 'step_update') onActivity?.();
      else if (message.event === 'result') {
        remember(message.result?.conversation_id);
        if (message.result?.status !== 'SUCCESS' || typeof message.result.response !== 'string') {
          throw new Error(message.result?.error || 'Antigravity did not complete its answer');
        }
        return message.result.response;
      }
    }) as string;
}
