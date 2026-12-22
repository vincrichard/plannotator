import {
  Client,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";

import { isRecord, fromCallback, hasValue } from "./required";

export const t3Endpoint = (value: string): URL => {
  const url = new URL(value);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Error(
      "T3 requires HTTPS, or HTTP on loopback for a local environment."
    );
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/mcp"
  ) {
    throw new Error(
      "Use the MCP URL from T3 Settings → Connections, ending in /mcp without credentials or query parameters."
    );
  }
  return url;
};

export { T3Thread, validateThreadId } from "./thread";
export type { T3ThreadRead, T3TimelineItem, T3SentMessage } from "./thread";

export interface T3Rpc {
  call: (
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ) => Promise<unknown>;
}

/**
 * A refusal that means the request never reached a tool: the grant was
 * refused (401: revoked, expired, or replaced by a new login) or the server no
 * longer knows the MCP session (404). Safe to retry once on a fresh session.
 */
const isSessionRefusal = (error: unknown): boolean => {
  if (error instanceof UnauthorizedError) {
    return true;
  }
  const status = isRecord(error)
    ? (error.status ?? (isRecord(error.data) ? error.data.status : undefined))
    : undefined;
  if (status === 401 || status === 404) {
    return true;
  }
  const message = error instanceof Error ? error.message : "";
  return /\b401\b|unauthorized|session not found/iu.test(message);
};

const openClient = async (
  url: URL,
  token: () => string | undefined
): Promise<Client> => {
  const client = new Client({ name: "plannotator-t3", version: "0.0.1" });
  try {
    // The token is read for every request, so a new `plannotator t3 login`
    // applies to a running worker without restarting it.
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        authProvider: { token: async () => await Promise.resolve(token()) },
      })
    );
    return client;
  } catch (error) {
    await client.close().catch(() => {
      /* Preserve the original error. */
    });
    throw error;
  }
};

export class T3Client implements T3Rpc {
  private readonly token: () => string | undefined;
  private readonly url: URL;
  private client: Client;
  private constructor(
    client: Client,
    url: URL,
    token: () => string | undefined
  ) {
    this.token = token;
    this.url = url;
    this.client = client;
  }

  static async connect(
    url: URL,
    token: () => string | undefined
  ): Promise<T3Client> {
    return new T3Client(await openClient(url, token), url, token);
  }

  async call(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<unknown> {
    let result: Awaited<ReturnType<Client["callTool"]>>;
    try {
      result = await this.client.callTool(
        { name, arguments: args },
        { ...(signal === undefined ? {} : { signal }), timeout: 60_000 }
      );
    } catch (error) {
      if (signal?.aborted === true || !isSessionRefusal(error)) {
        throw error;
      }
      // After a new login the old MCP session may be refused; open a new one.
      const previous = this.client;
      this.client = await openClient(this.url, this.token);
      void previous.close().catch(() => {
        /* Discard the expired session. */
      });
      result = await this.client.callTool(
        { name, arguments: args },
        { ...(signal === undefined ? {} : { signal }), timeout: 60_000 }
      );
    }
    const text = result.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n");
    if (result.isError === true) {
      throw new TypeError(`T3 ${name}: ${text || "request refused"}`);
    }
    if (hasValue(result.structuredContent)) {
      return result.structuredContent;
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error(`T3 ${name} returned an incompatible response.`);
    }
  }

  async close(): Promise<void> {
    await this.client.close();
  }
}

export const T3_TERMINAL = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "rolled_back",
]);

export const pause = async (
  ms: number,
  signal?: AbortSignal
): Promise<void> => {
  await fromCallback((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(signal.reason);
      return;
    }
    const done = () => {
      signal?.removeEventListener("abort", abort);
      resolve();
    };
    const timer = setTimeout(done, ms);
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
};
