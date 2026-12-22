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
    throw new Error(`Expected ${label} to be an HTMLElement`);
  }
  return value;
};

export function assertDefined<T>(
  value: T | null | undefined,
  label = "value"
): asserts value is T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
}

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
