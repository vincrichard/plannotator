import { once } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";

import { inOrder, stepsWhile } from "./in-order";

const bindServer = async (server: Server, port: number): Promise<void> => {
  const listening = once(server, "listening");
  server.listen(port, "127.0.0.1");
  await listening;
};

/** Close a listening test server, or resolve immediately if it is already closed. */
export const closeServer = async (server: Server): Promise<void> => {
  if (!server.listening) {
    return;
  }
  const closed = once(server, "close");
  server.close();
  await closed;
};

/**
 * Reserve a contiguous loopback port range for network fallback tests.
 * Retries with new ephemeral starting ports when a neighboring port is busy.
 */
export const occupyConsecutivePorts = async (
  count: number
): Promise<{
  start: number;
  servers: Server[];
}> => {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error("Test port range length must be a positive integer");
  }

  for await (const _step of stepsWhile((attempt) => attempt < 25)) {
    const servers: Server[] = [];
    try {
      const first = createServer();
      servers.push(first);
      await bindServer(first, 0);
      const address = first.address();
      if (address === null || typeof address === "string") {
        throw new Error("Test server did not expose a TCP port");
      }
      if (address.port + count - 1 > 65_535) {
        throw new Error("Ephemeral port is too close to the upper bound");
      }

      for await (const offset of inOrder(
        Array.from({ length: count - 1 }, (_, i) => i + 1)
      )) {
        const server = createServer();
        servers.push(server);
        await bindServer(server, address.port + offset);
      }
      return { start: address.port, servers };
    } catch {
      await Promise.all(
        servers.map(async (server) => {
          await closeServer(server);
        })
      );
    }
  }

  throw new Error(`Unable to reserve ${count} consecutive test ports`);
};
