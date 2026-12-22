export const must = <T>(value: T | null | undefined, label = "value"): T => {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
};

export const mustHtml = (
  value: EventTarget | null | undefined,
  label = "HTMLElement"
): HTMLElement => {
  if (!(value instanceof HTMLElement)) {
    throw new TypeError(`Expected ${label} to be an HTMLElement`);
  }
  return value;
};

export const assertDefined: <T>(
  value: T | null | undefined,
  label?: string
) => asserts value is T = (value, label = "value") => {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
};

export const at = <T>(
  items: ArrayLike<T>,
  index: number,
  label = `item[${index}]`
): T => {
  const value = items[index];
  if (value === undefined) {
    throw new Error(`Expected ${label} to exist (length ${items.length})`);
  }
  return value;
};

export const stubFetch = (
  impl: (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1]
  ) => ReturnType<typeof fetch>
): typeof fetch => Object.assign(impl, { preconnect: fetch.preconnect });

export const mustText = (node: Node | null): Text => {
  if (!(node instanceof Text)) {
    throw new TypeError("Expected a text node");
  }
  return node;
};

// Access the prototype setter with the input as receiver so React sees the edit.
export const valueSetter = (
  descriptor: PropertyDescriptor | undefined
): ((this: EventTarget, value: string) => void) | undefined => {
  if (!descriptor?.set) {
    return undefined;
  }
  return function setValue(this: EventTarget, value: string) {
    descriptor.set?.call(this, value);
  };
};

// Interactions in a single mounted tree must run sequentially.
export const forEachInOrder = async <T>(
  items: readonly T[],
  interact: (item: T) => Promise<void>
): Promise<void> => {
  const iterator = items.values();
  const runNext = async (): Promise<void> => {
    const item = iterator.next();
    if (item.done === true) {
      return;
    }
    await interact(item.value);
    await runNext();
  };
  await runNext();
};

export const requestUrl = (input: RequestInfo | URL): string => {
  if (typeof input === "string") {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
};

export const mustString = (value: unknown): string => {
  if (typeof value !== "string") {
    throw new TypeError("Expected a string");
  }
  return value;
};

// Non-navigable test input for URL filtering and sanitization.
export const scriptUrl = (body: string) => `javascript:${body}`;

export const repeatWhile = async (
  remaining: number,
  pending: () => boolean,
  step: () => Promise<void>
): Promise<void> => {
  if (remaining > 0 && pending()) {
    await step();
    await repeatWhile(remaining - 1, pending, step);
  }
};
export const pollFor = async <T>(
  remaining: number,
  read: () => Promise<T | null>
): Promise<T | null> => {
  const result = await read();
  if (result !== null || remaining <= 1) {
    return result;
  }
  return await pollFor(remaining - 1, read);
};
