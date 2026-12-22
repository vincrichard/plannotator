import { useCallback, useLayoutEffect, useRef } from "react";

/** Mirror Pierre's stable handler identity across mock viewer rerenders. */
export const useStableCallback = <Args extends unknown[], Result>(
  handler: (...args: Args) => Result
) => {
  const latest = useRef(handler);
  useLayoutEffect(() => {
    latest.current = handler;
  });
  return useCallback((...args: Args) => latest.current(...args), []);
};
