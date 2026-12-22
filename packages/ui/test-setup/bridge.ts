import { runInThisContext } from "node:vm";

// Execute the package's own bridge source in the test realm so the DOM
// constructors and events have the same identity as the test fixtures.
type BridgeFunction = (...values: unknown[]) => unknown;
const isCallable = (value: unknown): value is BridgeFunction =>
  typeof value === "function";
export const bridgeFunction = (value: unknown): BridgeFunction => {
  if (!isCallable(value)) {
    throw new TypeError("Expected a bridge function");
  }
  return value;
};
export const compileBridge = (
  body: string,
  ...names: string[]
): BridgeFunction => {
  const fn: unknown = runInThisContext(
    `(function(${names.join(",")}){\n${body}\n})`
  );
  return bridgeFunction(fn);
};
