/**
 * Core HTTP helpers for Pi extension servers.
 * parseBody, parseJsonBody, json, handleApiNotFound, html, send, toWebRequest
 */

import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";

import { fromCallback } from "../generated/ai/types.ts";
import { prepareAppHtml } from "../generated/app-html.ts";
import { asRecord, isRecord } from "../values.ts";

/** The raw request body as text (for endpoints where an empty body is meaningful, e.g. all-optional JSON). */
export const readBody = async (req: IncomingMessage): Promise<string> =>
  await fromCallback((resolve, reject) => {
    let data = "";
    req.on("data", (chunk: string) => {
      data += chunk;
    });
    req.on("end", () => {
      resolve(data);
    });
    req.on("error", reject);
  });

export const parseBody = async (
  req: IncomingMessage
): Promise<Record<string, unknown>> => {
  try {
    return asRecord(JSON.parse(await readBody(req))) ?? {};
  } catch {
    return {};
  }
};

/**
 * Decode a request body as JSON and reject malformed input.
 *
 * Use this for endpoints where an empty object is a valid command and parse
 * failure must remain distinguishable from that command. Legacy endpoints
 * continue to use {@link parseBody}, which deliberately falls back to `{}`.
 */
export const parseJsonBody = async (req: IncomingMessage): Promise<unknown> =>
  JSON.parse(await readBody(req));

export const json = (
  res: import("node:http").ServerResponse,
  data: unknown,
  status = 200
): void => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
};

/** Return the shared JSON response for an unmatched API route. */
export const handleApiNotFound = (
  res: import("node:http").ServerResponse,
  path: string
): void => {
  json(res, { error: "Not found", path }, 404);
};

/**
 * Serve the single-file app HTML, compressed when the session is remote and the
 * client accepts br/gzip (#1617); local sessions get the page unchanged. Negotiation and the per-process compression cache are shared with
 * the Bun servers via generated/app-html.ts; identity sends the string as-is.
 */
export const html = async (
  req: IncomingMessage,
  res: import("node:http").ServerResponse,
  content: string,
  compress: boolean
): Promise<void> => {
  const prepared = await prepareAppHtml(
    content,
    req.headers["accept-encoding"],
    compress
  );
  res.writeHead(200, prepared.headers);
  res.end(prepared.body);
};

export const send = (
  res: import("node:http").ServerResponse,
  body: string | Buffer,
  status = 200,
  headers: Record<string, string> = {}
): void => {
  res.writeHead(status, headers);
  res.end(body);
};

export const requestUrl = (req: IncomingMessage): URL =>
  new URL(req.url ?? "/", "http://localhost");

/** Node types the one web stream class twice (`node:stream/web` and global); fetch wants the global one. */
const isFetchStream = (value: unknown): value is ReadableStream =>
  isRecord(value) && typeof value.getReader === "function";

export const toWebRequest = (req: IncomingMessage): Request => {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, item);
      }
    } else {
      headers.set(key, value);
    }
  }

  const init: RequestInit & { duplex?: "half" } = {
    ...(req.method === undefined ? {} : { method: req.method }),
    headers,
  };

  if (req.method !== "GET" && req.method !== "HEAD") {
    const body: unknown = Readable.toWeb(req);
    if (isFetchStream(body)) {
      init.body = body;
      init.duplex = "half";
    }
  }

  return new Request(`http://localhost${req.url ?? "/"}`, init);
};
