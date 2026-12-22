import { useState } from "react";

/** Capture current inputs when the identity changes. Within an identity the
 * live viewer owns the value, so new inputs must not reset its state. */
export const useSeededValue = <Value>(
  key: unknown,
  seed: () => Value
): Value => {
  const [snapshot, setSnapshot] = useState(() => ({ key, value: seed() }));
  if (Object.is(snapshot.key, key)) {
    return snapshot.value;
  }
  const next = { key, value: seed() };
  setSnapshot(next);
  return next.value;
};
