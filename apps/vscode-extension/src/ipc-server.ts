import { once } from "node:events";
import * as http from "node:http";

/**
 * Lightweight HTTP server on localhost for receiving URLs from the router script.
 * Needed because vscode:// URI handlers don't work reliably on Linux.
 */
export const createIpcServer = async (
  onUrl: (url: string) => void,
  preferredPort?: number
): Promise<{ server: http.Server; port: number }> => {
  const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    const parsed = new globalThis.URL(req.url ?? "/", "http://localhost");
    const targetUrl = parsed.searchParams.get("url");

    if (
      req.method === "GET" &&
      parsed.pathname === "/open" &&
      typeof targetUrl === "string" &&
      targetUrl.length > 0
    ) {
      onUrl(targetUrl);
      res.writeHead(200);
      res.end("ok");
    } else {
      res.writeHead(404);
      res.end("not found");
    }
  };

  const listen = async (
    port: number
  ): Promise<{ server: http.Server; port: number }> => {
    const server = http.createServer(handler);
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("Failed to get server address");
    }
    return { server, port: address.port };
  };
  if (preferredPort !== undefined && preferredPort !== 0) {
    try {
      return await listen(preferredPort);
    } catch {
      /* retry with an available port */
    }
  }
  return await listen(0);
};
