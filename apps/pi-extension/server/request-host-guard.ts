/**
 * node:http adapter for the Host-header allowlist
 * (packages/shared/request-host.ts, vendored to generated/request-host.ts).
 * Mirrors packages/server/request-host-guard.ts: every Pi server (plan,
 * review, annotate) builds one guard at start, refuses a disallowed Host
 * before any route, and guards WebSocket upgrades too (the annotate agent
 * terminal attaches its own `upgrade` listener, which never sees a refused
 * request). Pi has no `--tailscale`, so there are no served hostnames here.
 */

import type { IncomingMessage, Server, ServerResponse } from "node:http";
import os from "node:os";
import type { Duplex } from "node:stream";

import { loadConfig, resolveUrlHost } from "../generated/config.ts";
import {
  ALLOWED_HOSTS_ENV,
  forwardedPortHostPatterns,
  HOST_NOT_ALLOWED_CODE,
  hostNotAllowedMessage,
  isAllowedRequestHost,
  machineHostnames,
  parseAllowedHosts,
} from "../generated/request-host.ts";
import type { RequestHostPolicy } from "../generated/request-host.ts";
import {
  isAutoUrlHost,
  resolveAutoHostCached,
} from "../generated/tailscale.ts";
import { hasText, isRecord } from "../values.ts";
import { isRemoteSession } from "./network.ts";

const remoteExtraHosts = (): string[] => {
  const hosts = machineHostnames(os.hostname());
  try {
    const urlHost = resolveUrlHost(loadConfig());
    const resolved =
      hasText(urlHost) && isAutoUrlHost(urlHost)
        ? resolveAutoHostCached()
        : urlHost;
    if (hasText(resolved)) {
      hosts.push(resolved);
    }
  } catch {
    // A broken config never widens the allowlist.
  }
  return hosts;
};

const hostHeader = (req: IncomingMessage): string | undefined => {
  const value = req.headers.host;
  return typeof value === "string" ? value : undefined;
};

export interface PiRequestHostGuard {
  /** Answers 403 and returns true when the request's Host is not allowed. */
  refuse: (req: IncomingMessage, res: ServerResponse) => boolean;
  /** Refuse disallowed WebSocket upgrades on `server` (call before it listens). */
  attach: (server: Server) => void;
}

/** Build the guard for one server. Env and config are read once, here. */
/** The arguments node:http emits `upgrade` with: the request and the raw socket. */
const isUpgradeRequest = (value: unknown): value is IncomingMessage =>
  isRecord(value) && isRecord(value.headers);

const isUpgradeSocket = (value: unknown): value is Duplex =>
  isRecord(value) && typeof value.end === "function";

export const createRequestHostGuard = (): PiRequestHostGuard => {
  const remote = isRemoteSession();
  const allowed = parseAllowedHosts(process.env[ALLOWED_HOSTS_ENV]);
  // A browser IDE's port proxy (code-server, Coder) forwards its own Host.
  const portHostPatterns = forwardedPortHostPatterns(
    process.env.VSCODE_PROXY_URI
  );
  // Remote-mode names are resolved on the first request that needs them, so
  // loopback and IP-literal requests never read config or ask Tailscale.
  let remoteHosts: string[] | null = null;
  const allows = (req: IncomingMessage): boolean => {
    const host = hostHeader(req);
    const policy: RequestHostPolicy = { remote, allowed, portHostPatterns };
    if (isAllowedRequestHost(host, policy)) {
      return true;
    }
    if (!remote) {
      return false;
    }
    remoteHosts ??= remoteExtraHosts();
    return isAllowedRequestHost(host, { ...policy, extraHosts: remoteHosts });
  };

  return {
    attach(server) {
      // node:http hands an upgrade to EVERY `upgrade` listener, so a
      // prepended listener cannot stop the others. Intercept the event.
      const emit: (event: string | symbol, ...args: unknown[]) => boolean =
        server.emit.bind(server);
      server.emit = (event: string | symbol, ...args: unknown[]) => {
        if (event === "upgrade") {
          const [req, socket] = args;
          if (
            isUpgradeRequest(req) &&
            isUpgradeSocket(socket) &&
            !allows(req)
          ) {
            const body = hostNotAllowedMessage(hostHeader(req));
            socket.end(
              `HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`
            );
            return true;
          }
        }
        return emit(event, ...args);
      };
    },
    refuse(req, res) {
      if (allows(req)) {
        return false;
      }
      const body = hostNotAllowedMessage(hostHeader(req));
      res.writeHead(403, {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "X-Plannotator-Error": HOST_NOT_ALLOWED_CODE,
        "Content-Length": Buffer.byteLength(body),
      });
      res.end(body);
      return true;
    },
  };
};
