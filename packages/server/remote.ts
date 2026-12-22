import { inOrder } from "@plannotator/ai/types";
import { requireRecord, hasValue } from "@plannotator/core/project";
import { loadConfig, resolveUrlHost } from "@plannotator/shared/config";
/**
 * Remote session detection and port configuration
 *
 * Environment variables:
 *   PLANNOTATOR_REMOTE - Set to "1"/"true" to force remote, "0"/"false" to force local
 *   PLANNOTATOR_PORT   - Fixed port or inclusive range (default: random locally, 19432 for remote)
 *
 * Legacy (still supported): SSH_TTY, SSH_CONNECTION
 */
import { parsePortSelection } from "@plannotator/shared/port-range";
import {
  isAutoUrlHost,
  resolveAutoHostCached,
} from "@plannotator/shared/tailscale";

const DEFAULT_REMOTE_PORT = 19_432;
const LOOPBACK_HOST = "127.0.0.1";
const MAX_FIXED_PORT_RETRIES = 5;
const PORT_RETRY_DELAY_MS = 500;

/** Return whether a runtime listen failure represents an occupied address. */
export const isAddressInUseError = (err: unknown): boolean =>
  err instanceof Error &&
  (requireRecord(err).code === "EADDRINUSE" ||
    err.message.includes("EADDRINUSE"));

/**
 * Every configured port is taken. `message` keeps the historical text (Pi's
 * self-preemption and tests match it); `cliMessage` is the one line a CLI
 * prints instead of a stack trace.
 */
export class PortInUseError extends Error {
  readonly fromEnv: boolean;
  readonly range: readonly [number, number] | null;
  readonly port: number;
  constructor(
    message: string,
    port: number,
    /** The configured range, when PLANNOTATOR_PORT names one. */
    range: readonly [number, number] | null,
    /** True when the port came from PLANNOTATOR_PORT, false for the remote-mode default. */
    fromEnv: boolean
  ) {
    super(message);
    this.fromEnv = fromEnv;
    this.range = range;
    this.port = port;
    this.name = "PortInUseError";
  }

  get cliMessage(): string {
    if (this.range) {
      return `Plannotator: every port in PLANNOTATOR_PORT ${this.range[0]}-${this.range[1]} is already in use, most likely by other Plannotator sessions. Finish or close one, or widen the range.`;
    }
    const what = this.fromEnv
      ? `port ${this.port} (PLANNOTATOR_PORT)`
      : `port ${this.port}`;
    const why = this.fromEnv
      ? ""
      : " (remote mode uses a fixed port so it can be forwarded)";
    return `Plannotator: ${what} is already in use, most likely by another Plannotator session${why}. Finish or close that session, or set PLANNOTATOR_PORT to a different port.`;
  }
}

const getRemoteOverride = (): boolean | null => {
  const remote = process.env.PLANNOTATOR_REMOTE;
  if (remote === undefined) {
    return null;
  }

  if (remote === "1" || remote?.toLowerCase() === "true") {
    return true;
  }

  if (remote === "0" || remote?.toLowerCase() === "false") {
    return false;
  }

  return null;
};

/**
 * Check if running in a remote session (SSH, devcontainer, etc.)
 */
export const isRemoteSession = (): boolean => {
  const remoteOverride = getRemoteOverride();
  if (remoteOverride !== null) {
    return remoteOverride;
  }

  // Legacy: SSH_TTY/SSH_CONNECTION (deprecated, silent)
  if (hasValue(process.env.SSH_TTY) || hasValue(process.env.SSH_CONNECTION)) {
    return true;
  }

  return false;
};

/**
 * Get the server ports to try, in order.
 */
export const getServerPorts = (): number[] =>
  getServerPortConfiguration().ports;

const getServerPortConfiguration = (): {
  ports: number[];
  isRange: boolean;
} => {
  const envPort = process.env.PLANNOTATOR_PORT;
  if (hasValue(envPort)) {
    const parsed = parsePortSelection(envPort);
    if (parsed) {
      return { ports: parsed.ports, isRange: parsed.kind === "range" };
    }
    console.error(
      `[Plannotator] Warning: Invalid PLANNOTATOR_PORT "${envPort}", using default`
    );
  }

  // Remote sessions use fixed port for port forwarding; local uses random
  return {
    ports: [isRemoteSession() ? DEFAULT_REMOTE_PORT : 0],
    isRange: false,
  };
};

/**
 * Get the first configured server port.
 */
export const getServerPort = (): number => getServerPorts()[0] ?? 0;

/**
 * Start a Bun server on the first available configured port.
 *
 * Bounded ranges advance immediately after EADDRINUSE. A fixed port retains
 * the existing five-attempt retry behavior for transient conflicts.
 */
export const startBunServerOnAvailablePort = async <TServer>(
  startServer: (port: number) => TServer
): Promise<TServer> => {
  const { ports: configuredPorts, isRange } = getServerPortConfiguration();
  const fromEnv = Boolean(
    hasValue(process.env.PLANNOTATOR_PORT) &&
    parsePortSelection(process.env.PLANNOTATOR_PORT)
  );
  const portsToTry = isRange
    ? configuredPorts
    : Array.from(
        { length: MAX_FIXED_PORT_RETRIES },
        () => configuredPorts[0] ?? 0
      );

  for await (const [index, port] of inOrder(portsToTry.entries())) {
    try {
      return startServer(port);
    } catch (error: unknown) {
      if (!isAddressInUseError(error)) {
        throw error;
      }

      if (index < portsToTry.length - 1) {
        if (!isRange) {
          await Bun.sleep(PORT_RETRY_DELAY_MS);
        }
        continue;
      }

      if (!isRange) {
        const hint = isRemoteSession()
          ? " (set PLANNOTATOR_PORT to use different port)"
          : "";
        throw new PortInUseError(
          `Port ${port} in use after ${MAX_FIXED_PORT_RETRIES} retries${hint}`,
          port,
          null,
          fromEnv
        );
      }

      const first = configuredPorts[0] ?? port;
      const last = configuredPorts.at(-1) ?? port;
      const hint = isRemoteSession()
        ? " (set PLANNOTATOR_PORT to use a different port or range)"
        : "";
      throw new PortInUseError(
        `Port selection ${first}-${last} exhausted${hint}`,
        port,
        [first, last],
        true
      );
    }
  }

  throw new Error("Failed to start server");
};

/**
 * Bind local sessions to loopback, but keep remote sessions reachable via the
 * container or host network interface for SSH/devcontainer/Docker forwarding.
 */
export const getServerHostname = (): string =>
  isRemoteSession() ? "0.0.0.0" : LOOPBACK_HOST;

/** True when the advertised-URL host is overridden away from localhost. */
export const isUrlHostOverridden = (): boolean => {
  const host = resolveUrlHost(loadConfig());
  if (host === undefined) {
    return false;
  }
  if (isAutoUrlHost(host)) {
    return isRemoteSession() && resolveAutoHostCached() !== undefined;
  }
  return true;
};

let warnedLocalUrlHost = false;

/**
 * Compose the URL advertised to the user for a bound port (issue #657).
 * Display-only: the PLANNOTATOR_URL_HOST / urlHost override changes what is
 * printed and opened, never which interface the server listens on
 * (getServerHostname). Remote sessions only: a local session binds loopback,
 * so honoring the override would advertise (and auto-open) a URL nothing is
 * listening on — the override is ignored with a once-per-process warning.
 * The "auto" sentinel resolves the host from Tailscale (resolveAutoHost).
 * Same-machine subprocesses must not use this — they get a loopback URL so a
 * tailnet-only hostname can't break local agent jobs.
 */
export const buildAdvertisedUrl = (port: number): string => {
  const host = resolveUrlHost(loadConfig());
  if (host === undefined) {
    return `http://localhost:${port}`;
  }
  if (!isRemoteSession()) {
    if (!warnedLocalUrlHost) {
      warnedLocalUrlHost = true;
      process.stderr.write(
        `[plannotator] Warning: advertised URL host ${JSON.stringify(host)} ignored — this is a local session, so the server binds loopback and only localhost is reachable. Set PLANNOTATOR_REMOTE=1 to use the override.\n`
      );
    }
    return `http://localhost:${port}`;
  }
  const resolved = isAutoUrlHost(host) ? resolveAutoHostCached() : host;
  if (resolved === undefined) {
    return `http://localhost:${port}`;
  }
  return `http://${resolved}:${port}`;
};
