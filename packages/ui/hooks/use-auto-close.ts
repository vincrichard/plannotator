import { useState, useEffect, useCallback } from "react";

import { getAutoCloseDelay, setAutoCloseDelay } from "../utils/storage";

/**
 * Phases of the auto-close lifecycle after a form submission.
 *
 * - idle:        nothing submitted yet
 * - counting:    countdown is ticking (seconds remaining in `remaining`)
 * - prompt:      auto-close is disabled; offer the user a checkbox to opt in
 * - closed:      window.close() succeeded (terminal state)
 * - closeFailed: window.close() was blocked by the browser
 */
type AutoClosePhase =
  | { phase: "idle" }
  | { phase: "counting"; remaining: number }
  | { phase: "prompt" }
  | { phase: "closed" }
  | { phase: "closeFailed" };

interface UseAutoCloseReturn {
  state: AutoClosePhase;
  /** User opted in via the checkbox — persist "3s" and start countdown. */
  enableAndStart: () => void;
}

type GlimpseWindow = Window & {
  glimpse?: {
    close?: () => void;
  };
};

const requestGlimpseClose = (): boolean => {
  const glimpseClose = (window as GlimpseWindow).glimpse?.close;
  if (typeof glimpseClose === "function") {
    glimpseClose();
    return true;
  }

  if (window.parent !== undefined && window.parent !== window) {
    window.parent.postMessage({ __plannotator_glimpse_close: true }, "*");
    return true;
  }

  return false;
};

const tryClose = (onFail: () => void): void => {
  const requestedNativeClose = requestGlimpseClose();
  if (requestedNativeClose) {
    return;
  }

  window.close();
  // window.close() is silently ignored when the tab wasn't opened by script.
  // Check after a short delay whether we're still alive.
  setTimeout(() => {
    if (!window.closed) {
      onFail();
    }
  }, 300);
};

const activationPhase = (): AutoClosePhase => {
  const delay = getAutoCloseDelay();
  if (delay === "0") {
    return { phase: "closed" };
  }
  return delay === "off"
    ? { phase: "prompt" }
    : { phase: "counting", remaining: Number(delay) };
};
/**
 * Manages the auto-close countdown that runs after a submission overlay appears.
 *
 * @param active - pass `true` once the overlay should appear (i.e. form was submitted)
 */
export const useAutoClose = (active: boolean): UseAutoCloseReturn => {
  const [state, setState] = useState<AutoClosePhase>(() =>
    active ? activationPhase() : { phase: "idle" }
  );
  const [wasActive, setWasActive] = useState(active);
  if (active !== wasActive) {
    setWasActive(active);
    if (active) {
      setState(activationPhase());
    }
  }
  useEffect(() => {
    if (active && state.phase === "closed") {
      tryClose(() => {
        setState({ phase: "closeFailed" });
      });
    }
  }, [active, state.phase]);

  // Tick the countdown once per second.
  useEffect((): (() => void) | undefined => {
    if (state.phase !== "counting") {
      return undefined;
    }
    if (state.remaining <= 0) {
      tryClose(() => {
        setState({ phase: "closeFailed" });
      });
      return undefined;
    }
    const timer = setTimeout(() => {
      setState((prev) =>
        prev.phase === "counting"
          ? { phase: "counting", remaining: prev.remaining - 1 }
          : prev
      );
    }, 1000);
    return () => {
      clearTimeout(timer);
    };
  }, [state]);

  const enableAndStart = useCallback(() => {
    setAutoCloseDelay("3");
    setState({ phase: "counting", remaining: 3 });
  }, []);

  return { state, enableAndStart };
};
