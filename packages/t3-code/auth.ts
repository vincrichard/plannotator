import { randomBytes } from "node:crypto";

import {
  Client,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import type {
  OAuthClientProvider,
  OAuthClientMetadata,
  OAuthDiscoveryState,
  StoredOAuthClientInformation,
  StoredOAuthTokens,
} from "@modelcontextprotocol/client";

import type { Credentials, T3Credentials } from "./credentials";
import { hasValue } from "./required.ts";

export { connectionKey, privateWrite, T3Credentials } from "./credentials";

export class T3OAuthProvider implements OAuthClientProvider {
  private readonly credentials: Credentials;
  private verifier = "";
  private discovery: OAuthDiscoveryState | undefined;
  readonly expectedState = randomBytes(32).toString("base64url");

  private readonly authorize: (url: URL) => void | Promise<void>;
  readonly redirectUrl: URL;
  readonly store: T3Credentials;
  constructor(
    store: T3Credentials,
    redirectUrl: URL,
    authorize: (url: URL) => void | Promise<void>
  ) {
    this.authorize = authorize;
    this.redirectUrl = redirectUrl;
    this.store = store;
    this.credentials = {
      endpoint: store.endpoint.href,
      epoch: randomBytes(16).toString("hex"),
    };
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "Plannotator T3 Code",
      redirect_uris: [this.redirectUrl.href],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }
  state(): string {
    return this.expectedState;
  }
  clientInformation(): StoredOAuthClientInformation | undefined {
    return this.credentials.client;
  }
  saveClientInformation(client: StoredOAuthClientInformation): void {
    this.credentials.client = client;
  }
  tokens(): StoredOAuthTokens | undefined {
    return this.credentials.tokens;
  }
  saveTokens(tokens: StoredOAuthTokens): void {
    this.credentials.tokens = tokens;
    this.store.save(this.credentials);
  }
  saveCodeVerifier(verifier: string): void {
    this.verifier = verifier;
  }
  codeVerifier(): string {
    if (!this.verifier) {
      throw new Error("No pending T3 authorization.");
    }
    return this.verifier;
  }
  discoveryState(): OAuthDiscoveryState | undefined {
    return this.discovery;
  }
  saveDiscoveryState(discovery: OAuthDiscoveryState): void {
    this.discovery = discovery;
  }
  redirectToAuthorization(url: URL): void | Promise<void> {
    return this.authorize(url);
  }
  invalidateCredentials(
    scope: "all" | "client" | "tokens" | "verifier" | "discovery"
  ): void {
    if (scope === "all" || scope === "client") {
      delete this.credentials.client;
    }
    if (scope === "all" || scope === "tokens") {
      delete this.credentials.tokens;
    }
    if (scope === "all" || scope === "verifier") {
      this.verifier = "";
    }
    if (scope === "all" || scope === "discovery") {
      this.discovery = undefined;
    }
  }
}

// SDK v2 validates issuer/PKCE; callback state remains the client's responsibility.
// https://github.com/modelcontextprotocol/typescript-sdk/tree/v2.2.0/packages/client
export const loginT3 = async (
  store: T3Credentials,
  authorize: (url: URL) => void | Promise<void>,
  timeoutMs = 300_000
): Promise<void> => {
  let provider: T3OAuthProvider | undefined;
  let transport: StreamableHTTPClientTransport;
  let used = false;
  const {
    promise: completed,
    resolve: resolveLogin,
    reject: rejectLogin,
  }: PromiseWithResolvers<void> = Promise.withResolvers();
  // Attach a handler immediately: startup can fail before the callback is awaited.
  void completed.catch(() => {
    /* Login also awaits completed after a challenge. */
  });
  const callback = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname !== "/callback" || request.method !== "GET") {
        return new Response("Not found", { status: 404 });
      }
      if (
        url.host !== `127.0.0.1:${callback.port}` ||
        !provider ||
        url.searchParams.get("state") !== provider.expectedState ||
        used
      ) {
        return new Response("Invalid authorization state", { status: 403 });
      }
      used = true;
      try {
        await transport.finishAuth(url.searchParams);
        resolveLogin();
        return new Response(
          "Plannotator connected to T3. You can close this tab.",
          {
            headers: {
              "Content-Type": "text/plain",
              "Cache-Control": "no-store",
            },
          }
        );
      } catch {
        rejectLogin(
          new Error("T3 authorization was refused. Run login again to retry.")
        );
        return new Response("Authorization failed", { status: 400 });
      }
    },
  });
  const timer = setTimeout(() => {
    rejectLogin(new Error("T3 login timed out."));
  }, timeoutMs);
  const client = new Client({ name: "plannotator-t3", version: "0.0.1" });
  try {
    provider = new T3OAuthProvider(
      store,
      new URL(`http://127.0.0.1:${callback.port}/callback`),
      authorize
    );
    transport = new StreamableHTTPClientTransport(store.endpoint, {
      authProvider: provider,
      onInsufficientScope: "throw",
    });
    try {
      await client.connect(transport);
    } catch (error) {
      if (!(error instanceof UnauthorizedError)) {
        throw error;
      }
      await completed;
    }
    if (!hasValue(store.token())) {
      throw new Error("T3 did not return an OAuth grant.");
    }
  } finally {
    clearTimeout(timer);
    void callback.stop(false);
    await client.close().catch(() => {
      /* Already closed. */
    });
  }
};
