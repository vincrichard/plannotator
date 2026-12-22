import { useEffect, useEffectEvent, useMemo } from "react";
/** An inactive subscription has no resources to release. */
export const noCleanup = (): void => {
  // No subscription was installed.
};

/** React to a change of key using the latest committed callback. */
export const useOnChange = <T>(key: T, onChange: (key: T) => void): void => {
  const notify = useEffectEvent(onChange);
  useEffect(() => {
    notify(key);
  }, [key]);
};

export const useOnPairChange = <A, B>(
  first: A,
  second: B,
  onChange: (key: { first: A; second: B }) => void
): void => {
  const key = useMemo(() => ({ first, second }), [first, second]);
  useOnChange(key, onChange);
};
