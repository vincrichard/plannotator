import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";

import type {
  StoredOAuthClientInformation,
  StoredOAuthTokens,
} from "@modelcontextprotocol/client";
import * as z from "zod";

import { isRecord, hasValue } from "./required";

const credentialSchema = z.object({
  endpoint: z.string(),
  epoch: z.string(),
  client: z
    .looseObject({
      client_id: z.string(),
      client_secret: z.string().optional(),
      client_id_issued_at: z.number().optional(),
      client_secret_expires_at: z.number().optional(),
    })
    .optional(),
  tokens: z
    .looseObject({
      access_token: z.string(),
      token_type: z.string(),
      expires_in: z.number().optional(),
      scope: z.string().optional(),
      refresh_token: z.string().optional(),
    })
    .optional(),
});
const { join } = nodePath;

export interface Credentials {
  endpoint: string;
  epoch: string;
  client?: StoredOAuthClientInformation | undefined;
  tokens?: StoredOAuthTokens | undefined;
}

export const connectionKey = (endpoint: URL, thread = ""): string =>
  createHash("sha256").update(`${endpoint.href}\n${thread}`).digest("hex");

export const privateWrite = (path: string, value: unknown): void => {
  const temporary = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: "wx" });
  renameSync(temporary, path);
  chmodSync(path, 0o600);
};

export class T3Credentials {
  readonly directory: string;
  readonly path: string;
  readonly endpoint: URL;
  constructor(dataDir: string, endpoint: URL) {
    this.endpoint = endpoint;
    this.directory = join(dataDir, "t3-code", connectionKey(endpoint));
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    chmodSync(this.directory, 0o700);
    this.path = join(this.directory, "oauth.json");
  }

  read(): Credentials | undefined {
    if (!existsSync(this.path)) {
      return undefined;
    }
    const value: unknown = JSON.parse(readFileSync(this.path, "utf-8"));
    if (
      !isRecord(value) ||
      value.endpoint !== this.endpoint.href ||
      typeof value.epoch !== "string"
    ) {
      throw new Error("T3 credential scope does not match this endpoint.");
    }
    if (
      hasValue(value.tokens) &&
      (!isRecord(value.tokens) ||
        typeof value.tokens.access_token !== "string" ||
        typeof value.tokens.token_type !== "string")
    ) {
      throw new Error("Invalid saved T3 credentials; run login again.");
    }
    return credentialSchema.parse(value);
  }

  token = (): string | undefined => this.read()?.tokens?.access_token;

  save(value: Credentials): void {
    privateWrite(this.path, value);
  }

  /** Delete the saved grant (`plannotator t3 logout`). True when there was one. */
  forget(): boolean {
    if (!existsSync(this.path)) {
      return false;
    }
    rmSync(this.path, { force: true });
    return true;
  }
}
