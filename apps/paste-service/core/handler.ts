import type { PasteStore } from "./storage";

export interface PasteOptions {
  maxSize: number;
  ttlSeconds: number;
}

export const DEFAULT_PASTE_MAX_SIZE = 5 * 1024 * 1024;

const DEFAULT_OPTIONS: PasteOptions = {
  maxSize: DEFAULT_PASTE_MAX_SIZE,
  // 7 days
  ttlSeconds: 7 * 24 * 60 * 60,
};

const ID_PATTERN = /^\/api\/paste\/(?<id>[A-Za-z0-9]{6,16})$/u;

/**
 * Generate a short URL-safe ID (8 chars, ~47.6 bits of entropy).
 * Uses Web Crypto with rejection sampling to avoid modulo bias.
 */
const generateId = (): string => {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  // 248 — largest multiple of 62 that fits in a byte
  const limit = 256 - (256 % chars.length);
  const id: string[] = [];
  while (id.length < 8) {
    // oversample to minimize rounds
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    for (const b of bytes) {
      if (b < limit) {
        const ch = chars[b % chars.length];
        if (ch !== undefined) {
          id.push(ch);
        }
        if (id.length === 8) {
          break;
        }
      }
    }
  }
  return id.join("");
};

export class PasteError extends Error {
  public status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "PasteError";
    this.status = status;
  }
}

const formatByteLimit = (bytes: number): string => {
  if (bytes >= 1024 * 1024) {
    return `${Math.round(bytes / 1024 / 1024)} MB`;
  }
  return `${Math.round(bytes / 1024)} KB`;
};

export const createPaste = async (
  data: unknown,
  store: PasteStore,
  options: Partial<PasteOptions> = {}
): Promise<{ id: string }> => {
  const opts = { ...DEFAULT_OPTIONS, ...options };

  if (typeof data !== "string" || !data) {
    throw new PasteError('Missing or invalid "data" field', 400);
  }

  if (data.length > opts.maxSize) {
    throw new PasteError(
      `Payload too large (max ${formatByteLimit(opts.maxSize)} encrypted)`,
      413
    );
  }

  const id = generateId();
  await store.put(id, data, opts.ttlSeconds);
  return { id };
};

export const getPaste = async (
  id: string,
  store: PasteStore
): Promise<string | null> => await store.get(id);

/**
 * Shared HTTP request handler for the paste service.
 * Both Bun and Cloudflare targets delegate to this after wiring up their store.
 */
export const handleRequest = async (
  request: Request,
  store: PasteStore,
  cors: Record<string, string>,
  options?: Partial<PasteOptions>
): Promise<Response> => {
  const url = new URL(request.url);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }

  if (url.pathname === "/api/paste" && request.method === "POST") {
    let body: { data?: unknown };
    try {
      body = await request.json();
    } catch {
      return Response.json(
        { error: "Invalid JSON body" },
        { status: 400, headers: cors }
      );
    }
    try {
      const result = await createPaste(body.data, store, options);
      return Response.json(result, { status: 201, headers: cors });
    } catch (error) {
      if (error instanceof PasteError) {
        return Response.json(
          { error: error.message },
          { status: error.status, headers: cors }
        );
      }
      return Response.json(
        { error: "Failed to store paste" },
        { status: 500, headers: cors }
      );
    }
  }

  const match = ID_PATTERN.exec(url.pathname);
  if (match?.[1] !== undefined && request.method === "GET") {
    const data = await getPaste(match[1], store);
    if (!(typeof data === "string" && data.length > 0)) {
      return Response.json(
        { error: "Paste not found or expired" },
        { status: 404, headers: cors }
      );
    }
    return Response.json(
      { data },
      {
        headers: {
          ...cors,
          "Cache-Control": "private, no-store",
        },
      }
    );
  }

  return Response.json(
    { error: "Not found. Valid paths: POST /api/paste, GET /api/paste/:id" },
    { status: 404, headers: cors }
  );
};
