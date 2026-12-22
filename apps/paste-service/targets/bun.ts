import { homedir } from "node:os";
import path from "node:path";

import { corsHeaders, getAllowedOrigins } from "../core/cors";
import { DEFAULT_PASTE_MAX_SIZE, handleRequest } from "../core/handler";
import { FsPasteStore } from "../stores/fs";

const setting = (key: string) =>
  process.env[key] === "" ? undefined : process.env[key];
const parseDecimal = (value: string, radix: number) =>
  Number.parseInt(value, radix);
const port = parseDecimal(setting("PASTE_PORT") ?? "19433", 10);
const dataDir =
  setting("PASTE_DATA_DIR") ?? path.join(homedir(), ".plannotator", "pastes");
const ttlDays = parseDecimal(setting("PASTE_TTL_DAYS") ?? "7", 10);
const ttlSeconds = ttlDays * 24 * 60 * 60;
const maxSize = parseDecimal(
  setting("PASTE_MAX_SIZE") ?? String(DEFAULT_PASTE_MAX_SIZE),
  10
);
const allowedOrigins = getAllowedOrigins(process.env.PASTE_ALLOWED_ORIGINS);

const store = new FsPasteStore(dataDir);

Bun.serve({
  port,
  async fetch(request) {
    const origin = request.headers.get("Origin") ?? "";
    const cors = corsHeaders(origin, allowedOrigins);
    return await handleRequest(request, store, cors, { maxSize, ttlSeconds });
  },
});

console.log(`Plannotator paste service running on http://localhost:${port}`);
console.log(`Storage: ${dataDir}`);
console.log(`TTL: ${ttlDays} days`);
