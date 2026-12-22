import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { RefObject } from "react";

/** An effect that installed nothing has nothing to release. */
export const noCleanup = (): void => {
  // Nothing was installed.
};

/** Run `onChange` after the first commit and after each commit in which `key` changed, with the latest props and state. */
export const useOnChange = <T>(key: T, onChange: (key: T) => void): void => {
  const notify = useEffectEvent(onChange);
  useEffect(() => {
    notify(key);
  }, [key]);
};

/** `useOnChange` before the browser paints. */
export const useOnLayoutChange = <T>(
  key: T,
  onChange: (key: T) => void
): void => {
  const notify = useEffectEvent(onChange);
  useLayoutEffect(() => {
    notify(key);
  }, [key]);
};

/** `useOnChange` on two values. */
export const useOnPairChange = <A, B>(
  first: A,
  second: B,
  onChange: (first: A, second: B) => void
): void => {
  const key = useMemo(() => ({ first, second }), [first, second]);
  useOnChange(key, () => {
    onChange(first, second);
  });
};

/** Start again from nothing when `key` changes, before anything of the last one is drawn. */
export const useResetOn = (key: unknown, reset: () => void): void => {
  const [shown, setShown] = useState(key);
  if (shown !== key) {
    setShown(key);
    reset();
  }
};

/** Read something after the first commit and after each change of `key`; `isCurrent` turns false once the key changes again or the component goes. */
export const useLoadOn = <T>(
  key: T,
  load: (key: T, isCurrent: () => boolean) => Promise<void>
): void => {
  const run = useEffectEvent(load);
  useEffect(() => {
    let current = true;
    void run(key, () => current);
    return () => {
      current = false;
    };
  }, [key]);
};

/** An event anywhere inside an element, for a container that is no control itself. */
export const useListenerIn = <K extends "click" | "keydown">(
  area: RefObject<HTMLElement | null>,
  type: K,
  onEvent: (event: HTMLElementEventMap[K]) => void
): void => {
  const handle = useEffectEvent(onEvent);
  useEffect(() => {
    const element = area.current;
    const listen = (event: HTMLElementEventMap[K]) => {
      handle(event);
    };
    element?.addEventListener(type, listen);
    return () => {
      element?.removeEventListener(type, listen);
    };
  }, [area, type]);
};

/** The latest committed value, for handlers and timers that outlive a render. */
export const useLatest = <T>(value: T): RefObject<T> => {
  const latest = useRef(value);
  useLayoutEffect(() => {
    latest.current = value;
  });
  return latest;
};

/** Run `work`, then `cleanup` whether it succeeded or not. */
export const withCleanup = async <T>(
  work: () => Promise<T>,
  cleanup: () => void
): Promise<T> => {
  try {
    return await work();
  } finally {
    cleanup();
  }
};

/** A line for screen readers, said again even when it repeats. */
export const useAnnouncer = () => {
  const [announced, setAnnounced] = useState("");
  const announce = useCallback((text: string) => {
    setAnnounced("");
    setTimeout(() => {
      setAnnounced(text);
    }, 30);
  }, []);
  return [announced, announce] as const;
};
