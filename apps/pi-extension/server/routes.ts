import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

import { inOrder } from "../generated/ai/types.ts";
import { requestUrl } from "./helpers.ts";
import { createRequestHostGuard } from "./request-host-guard.ts";

export interface RouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
}

/** Answers the request and returns true, or returns false for the next route. */
export type Route = (context: RouteContext) => boolean | Promise<boolean>;

/**
 * A server that offers each request to the routes in order until one answers.
 * The Host allowlist runs first, before any route and for upgrades too
 * (request-host-guard.ts).
 */
export const createRoutedServer = (routes: readonly Route[]): Server => {
  const requestHostGuard = createRequestHostGuard();
  const handle = async (
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> => {
    if (requestHostGuard.refuse(req, res)) {
      return;
    }
    const url = requestUrl(req);
    for await (const route of inOrder(routes)) {
      if (await route({ req, res, url })) {
        return;
      }
    }
  };
  const server = createServer((req, res) => {
    void handle(req, res);
  });
  requestHostGuard.attach(server);
  return server;
};
