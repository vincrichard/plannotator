import { BaseSession, required } from "./types.ts";
import type { AIMessage, AISession } from "./types.ts";

export { BaseSession } from "./types.ts";

/** Single-consumer queue for providers that deliver events through callbacks. */
export const messageQueue = () => {
  const items: AIMessage[] = [];
  let closed = false;
  let waiter: PromiseWithResolvers<IteratorResult<AIMessage>> | undefined;
  const push = (item: AIMessage) => {
    if (closed) {
      return;
    }
    if (waiter) {
      waiter.resolve({ value: item, done: false });
      waiter = undefined;
    } else {
      items.push(item);
    }
  };
  const close = () => {
    closed = true;
    waiter?.resolve({ done: true, value: undefined });
    waiter = undefined;
  };
  const drain = (): AsyncIterable<AIMessage> => ({
    [Symbol.asyncIterator]() {
      return {
        async next(): Promise<IteratorResult<AIMessage>> {
          const item = items.shift();
          if (item) {
            return { done: false, value: item };
          }
          if (closed) {
            return { done: true, value: undefined };
          }
          waiter = Promise.withResolvers();
          return await waiter.promise;
        },
      };
    },
  });
  return { push, close, drain };
};

interface ProviderDriver {
  query: (
    session: ProviderSession,
    prompt: string,
    controller: AbortController
  ) => AsyncIterable<AIMessage>;
  abort: () => void;
  respondToPermission: NonNullable<AISession["respondToPermission"]>;
  afterQuery?: () => void;
  dispose?: (session: ProviderSession) => void;
}

/** The SDKs share the single-query lifecycle and supply only their transport operations. */
export class ProviderSession extends BaseSession {
  private readonly driver: ProviderDriver;
  constructor(
    options: {
      parentSessionId: string | null;
      initialId?: string;
      resolvedId?: string;
    },
    driver: ProviderDriver
  ) {
    super(options);
    this._resolvedId = options.resolvedId ?? null;
    this.driver = driver;
  }
  get resolvedId() {
    return this._resolvedId;
  }
  get generation() {
    return this._queryGen;
  }
  get hasSentPrompt() {
    return this._firstQuerySent;
  }
  markSent() {
    this._firstQuerySent = true;
  }
  identify(id: string) {
    this.resolveId(id);
  }
  async *query(prompt: string): AsyncIterable<AIMessage> {
    const started = this.startQuery();
    if (!started) {
      yield BaseSession.BUSY_ERROR;
      return;
    }
    try {
      yield* this.driver.query(this, prompt, required(this._currentAbort));
    } catch (error) {
      yield {
        type: "error",
        error: error instanceof Error ? error.message : String(error),
        code: "provider_error",
      };
    } finally {
      this.endQuery(started.gen);
      this.driver.afterQuery?.();
    }
  }
  abort(): void {
    this.driver.abort();
    super.abort();
  }
  respondToPermission(
    requestId: string,
    allow: boolean,
    message?: string
  ): void {
    this.driver.respondToPermission(requestId, allow, message);
  }
  dispose(): void {
    this.driver.dispose?.(this);
  }
}
