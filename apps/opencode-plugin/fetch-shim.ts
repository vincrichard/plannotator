export const recoverNativeFetchConstructors = (): void => {
  // OpenCode's @hono/node-server can patch global.Response/Request with
  // polyfills that Bun.serve() rejects. Recover the native constructors from
  // the polyfill prototype chain before loading Bun-only server modules.
  if (typeof Response === "undefined" || typeof Request === "undefined") {
    return;
  }

  for (const key of ["Response", "Request"] as const) {
    const current = globalThis[key];
    const proto: unknown = Object.getPrototypeOf(current.prototype);
    if (
      typeof proto === "object" &&
      proto !== null &&
      typeof proto.constructor === "function" &&
      proto.constructor !== current &&
      proto.constructor !== Object
    ) {
      Reflect.set(globalThis, key, proto.constructor);
    }
  }
};
