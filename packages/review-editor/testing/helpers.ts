import { act as reactAct } from "react";

import { isRecord, noop } from "../utils/values";

export const must = <T>(value: T | null | undefined, label = "value"): T => {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
};

// Always use async act, including for synchronous DOM interactions, so pending
// effects and microtasks are flushed before the next assertion.
export const act = async (work: () => unknown): Promise<void> => {
  await reactAct(async () => {
    await work();
  });
};

export const stubFetchFn = (
  impl: (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1]
  ) => Response | ReturnType<typeof fetch>
): typeof fetch =>
  Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      await impl(input, init),
    { preconnect: fetch.preconnect }
  );

/** For assertions that must observe the synchronous result of an interaction. */
export const actSync = (work: () => void): void => {
  reactAct(() => {
    work();
  });
};

export const requestUrl = (input: RequestInfo | URL): string => {
  if (typeof input === "string") {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
};

export const requestText = (body: unknown): string => {
  if (typeof body !== "string") {
    throw new TypeError("Expected a text request body");
  }
  return body;
};

// Run synchronous mock implementations with the rejection semantics of an async function.
export const asyncStub =
  <Args extends unknown[], Result>(work: (...args: Args) => Result) =>
  async (...args: Args) =>
    await work(...args);

export const missingComponent = (): never => {
  throw new Error("The component requires a DOM environment");
};

export const inSequence = async <T>(
  items: Iterable<T>,
  visit: (item: T) => Promise<unknown>
): Promise<void> => {
  const iterator = items[Symbol.iterator]();
  const advance = async (): Promise<void> => {
    const entry = iterator.next();
    if (entry.done === true) {
      return;
    }
    await visit(entry.value);
    await advance();
  };
  await advance();
};

export const requestObject = (body: unknown): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(requestText(body));
  if (!isRecord(parsed)) {
    throw new TypeError("Expected a request object");
  }
  return parsed;
};
export const expectRecord = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value)) {
    throw new TypeError("Expected an object");
  }
  return value;
};
export const expectText = (value: unknown): string => {
  if (typeof value !== "string") {
    throw new TypeError("Expected text");
  }
  return value;
};

/** An inert event stream for views mounted without a server. */
export class StubEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readonly url: string;
  readonly withCredentials = false;
  readyState = StubEventSource.OPEN;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;
  constructor(url: string | URL) {
    this.url = String(url);
  }
  readonly addEventListener: EventSource["addEventListener"] = noop;
  readonly removeEventListener: EventSource["removeEventListener"] = noop;
  readonly dispatchEvent = () => this.readyState !== StubEventSource.CLOSED;
  close() {
    this.readyState = StubEventSource.CLOSED;
  }
}

export const setControlValue = (
  control: HTMLInputElement | HTMLTextAreaElement,
  value: string
): void => {
  const proto =
    control instanceof HTMLInputElement
      ? HTMLInputElement.prototype
      : HTMLTextAreaElement.prototype;
  const descriptor = must(Object.getOwnPropertyDescriptor(proto, "value"));
  descriptor.set?.call(control, value);
};

export const repeatWhile = async (
  limit: number,
  condition: () => boolean,
  step: () => Promise<unknown>
): Promise<void> => {
  if (limit <= 0 || !condition()) {
    return;
  }
  await step();
  await repeatWhile(limit - 1, condition, step);
};

export const setDocumentURL = (url: string) => {
  if (!("happyDOM" in window)) {
    return;
  }
  const settings = window.happyDOM;
  if (isRecord(settings) && typeof settings.setURL === "function") {
    Reflect.apply(settings.setURL, settings, [url]);
  }
};

export const legacyMediaListeners = { addListener: noop, removeListener: noop };
