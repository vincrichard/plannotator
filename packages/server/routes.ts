// Routes are ordered. Stop on the first response and leave subsequent handlers untouched.
type Route = () => Response | null | Promise<Response | null>;
export const firstResponse = async (
  routes: readonly Route[]
): Promise<Response | null> => {
  const next = async (index: number): Promise<Response | null> => {
    const route = routes[index];
    if (!route) {
      return null;
    }
    const result = route();
    const response = result instanceof Promise ? await result : result;
    return response ?? (await next(index + 1));
  };
  return await next(0);
};

// Preserve the numeric prefix accepted by the HTTP query parsers (e.g. "2x").
export const decimalPrefix = (value: string): number =>
  Number(/^\s*[+-]?\d+/u.exec(value)?.[0]?.trim());
