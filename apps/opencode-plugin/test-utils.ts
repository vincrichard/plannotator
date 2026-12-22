import { once } from "node:events";
import { createServer } from "node:net";

import { isRecord, isList, isCallable } from "./values";

export const required = <T>(value: T | undefined | null): T => {
  if (value === undefined || value === null) {
    throw new Error("Missing expected test value");
  }
  return value;
};

/** Exercise the same JS boundary as an older host with a partial SDK. */
export const invokeHook = async (
  hook: unknown,
  ...args: unknown[]
): Promise<unknown> => {
  if (!isCallable(hook)) {
    throw new TypeError("Expected a registered hook");
  }
  return await hook(...args);
};
export const objectValue = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value)) {
    throw new TypeError("Expected an object");
  }
  return value;
};
export const stringValue = (value: unknown): string => {
  if (typeof value !== "string") {
    throw new TypeError("Expected a string");
  }
  return value;
};
export const rejection = async (
  promise: Promise<unknown>
): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected rejection");
};
export const waitForValue = async <T>(
  read: () => T | undefined | null | false,
  ms: number,
  interval = 25
): Promise<T> => {
  const deadline = Date.now() + ms;
  const check = async (): Promise<T> => {
    const value = read();
    if (value !== null && value !== undefined && value !== false) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error("timed out waiting");
    }
    await Bun.sleep(interval);
    return await check();
  };
  return await check();
};

export const runInOrder = async <T>(
  items: readonly T[],
  action: (item: T) => Promise<unknown>
): Promise<void> => {
  const visit = async function* visit() {
    for (const item of items) {
      yield action(item);
    }
  };
  for await (const _item of visit()) {
    // Each action finishes before the next begins.
  }
};

export const freePort = async (): Promise<number> => {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const closed = once(server, "close");
  server.close();
  await closed;
  if (address === null || typeof address === "string") {
    throw new Error("Could not allocate a smoke-test port.");
  }
  return address.port;
};
export const findPlugin = (value: unknown) => {
  const plugins = isRecord(value) && isList(value.data) ? value.data : [];
  return plugins.find(
    (item): item is "plannotator" | Record<string, unknown> =>
      item === "plannotator" || (isRecord(item) && item.id === "plannotator")
  );
};
