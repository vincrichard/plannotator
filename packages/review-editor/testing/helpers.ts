export const must = <T>(value: T | null | undefined, label = "value"): T => {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
};

export const stubFetchFn = (
  impl: (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1]
  ) => ReturnType<typeof fetch>
): typeof fetch => Object.assign(impl, { preconnect: fetch.preconnect });
