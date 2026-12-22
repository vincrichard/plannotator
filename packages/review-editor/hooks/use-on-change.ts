import { useEffect, useEffectEvent, useLayoutEffect } from "react";
import type { EffectCallback } from "react";

/** Synchronize a transition with the latest committed handlers. The key
 * identifies the transition, so changing a handler alone does not replay it. */
export const useOnChange = <Key>(
  key: Key,
  synchronize: (key: Key) => ReturnType<EffectCallback>
) => {
  const notify = useEffectEvent(synchronize);
  useEffect(() => notify(key), [key]);
};

export const useOnLayoutChange = <Key>(
  key: Key,
  synchronize: (key: Key) => ReturnType<EffectCallback>
) => {
  const notify = useEffectEvent(synchronize);
  useLayoutEffect(() => notify(key), [key]);
};
