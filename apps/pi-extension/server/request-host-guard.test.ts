/**
 * The Pi guard's WebSocket half: node:http hands an upgrade to every
 * `upgrade` listener (the annotate agent terminal attaches one), so the guard
 * intercepts the event. A refused Host must never reach the listener.
 */
import { afterEach, expect, test } from "bun:test";
import { createServer, request } from "node:http";
import type { Server } from "node:http";

import { fromCallback } from "../generated/ai/types.ts";
import { required } from "../values.ts";
import { createRequestHostGuard } from "./request-host-guard.ts";

const saved = {
  remote: process.env.PLANNOTATOR_REMOTE,
  allowed: process.env.PLANNOTATOR_ALLOWED_HOSTS,
};
let server: Server | undefined;

afterEach(async () => {
  if (saved.remote === undefined) {
    delete process.env.PLANNOTATOR_REMOTE;
  } else {
    process.env.PLANNOTATOR_REMOTE = saved.remote;
  }
  if (saved.allowed === undefined) {
    delete process.env.PLANNOTATOR_ALLOWED_HOSTS;
  } else {
    process.env.PLANNOTATOR_ALLOWED_HOSTS = saved.allowed;
  }
  await fromCallback((resolve) => {
    if (server === undefined) {
      resolve();
      return;
    }
    server.close(() => {
      resolve();
    });
  });
  server = undefined;
});

// Real Node answers the refused upgrade with the guard's 403 and completes
// the allowed one; Bun's node:http emulation (which runs this suite) does not
// relay raw bytes written to an upgrade socket, so both read as a closed
// socket there. What must hold in both is who reached the listener.
const upgrade = async (
  port: number,
  host: string
): Promise<number | "upgraded" | "closed"> =>
  await fromCallback((resolve) => {
    const req = request({
      host: "127.0.0.1",
      port,
      path: "/ws",
      headers: { host, connection: "Upgrade", upgrade: "websocket" },
    });
    req.on("response", (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("upgrade", (_res, socket) => {
      socket.destroy();
      resolve("upgraded");
    });
    req.on("error", () => {
      resolve("closed");
    });
    req.end();
  });

test("a refused Host never reaches an upgrade listener; an allowed one does", async () => {
  process.env.PLANNOTATOR_REMOTE = "0";
  delete process.env.PLANNOTATOR_ALLOWED_HOSTS;
  const guard = createRequestHostGuard();
  const reached: string[] = [];
  server = createServer((req, res) => {
    if (guard.refuse(req, res)) {
      return;
    }
    res.end("ok");
  });
  guard.attach(server);
  server.on("upgrade", (req, socket) => {
    reached.push(String(req.headers.host));
    socket.end(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"
    );
  });
  await fromCallback((resolve) => {
    required(server).listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("no port");
  }
  const { port } = address;

  expect(["403", "closed"]).toContain(
    String(await upgrade(port, `evil.example:${port}`))
  );
  expect(reached).toEqual([]);
  expect(["upgraded", "closed"]).toContain(
    String(await upgrade(port, `localhost:${port}`))
  );
  expect(reached).toEqual([`localhost:${port}`]);
});
