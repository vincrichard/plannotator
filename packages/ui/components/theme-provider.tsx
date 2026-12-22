import { faviconDataUrl } from "@plannotator/core/favicon";
import {
  useLayoutEffect,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { configStore } from "../config/config-store";
import {
  readThemePairCookies,
  writeThemePairCookies,
} from "../config/settings";
import { useConfigValue } from "../config/use-config";
import { usePrintMedia } from "../hooks/use-print-media";
import { storage } from "../utils/storage";
import {
  BUILT_IN_THEMES,
  getUnsupportedMode,
  resolvePairTheme,
  resolveThemeMode,
  seedThemePair,
  setDefaultThemePair,
  themeSupportsHalf,
} from "../utils/theme-registry";
import type { ThemeHalf, ThemeInfo, ThemePair } from "../utils/theme-registry";
import type { Mode } from "./theme-modes";

// Kept here because published consumers already import Mode from ThemeProvider.
export type { Mode } from "./theme-modes";

interface ThemeProviderState {
  // Mode (dark/light/system) — backward-compatible with old "theme" API
  theme: Mode;
  setTheme: (mode: Mode) => void;
  mode: Mode;
  setMode: (mode: Mode) => void;
  preferredMode: "dark" | "light";
  resolvedMode: "dark" | "light";
  // Color theme (the palette the current mode renders — pair[preferredMode])
  colorTheme: string;
  setColorTheme: (theme: string) => void;
  // The pair itself: one palette per half, assignable independently
  lightTheme: string;
  darkTheme: string;
  setHalfTheme: (half: ThemeHalf, theme: string) => void;
  availableThemes: ThemeInfo[];
  /**
   * Whether this provider owns the document's favicon. Published so the Settings
   * UI can hide the favicon control on hosts that did not opt in: a knob that
   * changes nothing is worse than no knob.
   */
  manageFavicon: boolean;
}

const ThemeProviderContext = createContext<ThemeProviderState>({
  theme: "dark",
  setTheme: () => {
    // No provider mounted.
  },
  mode: "dark",
  setMode: () => {
    // No provider mounted.
  },
  preferredMode: "dark",
  resolvedMode: "dark",
  colorTheme: "plannotator",
  setColorTheme: () => {
    // No provider mounted.
  },
  lightTheme: "plannotator",
  darkTheme: "plannotator",
  setHalfTheme: () => {
    // No provider mounted.
  },
  availableThemes: BUILT_IN_THEMES,
  manageFavicon: false,
});

/** Sync theme classes on <html> without stripping non-theme classes (e.g. transitions-ready). */
const applyThemeClasses = (
  themeId: string,
  resolvedMode: "dark" | "light"
): void => {
  const el = document.documentElement;
  const themeClass = `theme-${themeId}`;
  const wantLight = resolvedMode === "light";

  if (
    el.classList.contains(themeClass) &&
    el.classList.contains("light") === wantLight
  ) {
    return;
  }

  const oldThemes = [...el.classList].filter((name) =>
    name.startsWith("theme-")
  );
  el.classList.remove(...oldThemes, "light");

  el.classList.add(themeClass);
  if (wantLight) {
    el.classList.add("light");
  }
};

/** Read system preference synchronously */
const getSystemIsLight = (): boolean =>
  typeof window !== "undefined" &&
  window.matchMedia("(prefers-color-scheme: light)").matches;
const skipSystemTheme = () => () => {
  // Only system mode subscribes to OS preference changes.
};
const subscribeToSystemTheme = (onChange: () => void) => {
  const query = window.matchMedia("(prefers-color-scheme: light)");
  query.addEventListener("change", onChange);
  return () => {
    query.removeEventListener("change", onChange);
  };
};

interface ThemeProviderProps {
  children: React.ReactNode;
  defaultTheme?: Mode;
  defaultColorTheme?: string;
  /**
   * Where the mode is stored. Read when resolving the initial pair and written
   * by the legacy mirror, so a host's already-stored preference survives the
   * upgrade to pairs.
   */
  storageKey?: string;
  /**
   * Where the single pre-pair palette is stored. Read as the migration source
   * for both halves and kept in sync with the palette on screen.
   *
   * Note: the two halves themselves are a new concept with no pre-existing
   * host data, so they always live under `plannotator-light-theme` /
   * `plannotator-dark-theme`; these props rename only the two legacy values.
   */
  colorThemeStorageKey?: string;
  /**
   * Opt in to letting this provider own `<link rel="icon">` on the document.
   *
   * OFF by default, and deliberately so: `@plannotator/ui` is installed into
   * host applications with their own branding, and a mounted provider must not
   * silently replace a host page's favicon with Plannotator's. Plannotator's own
   * apps pass `manageFavicon`; hosts opt in only if they want the same feature.
   *
   * The value also gates the Settings favicon control (see ThemeTab), so a host
   * that leaves it off never renders a switch that would do nothing.
   */
  manageFavicon?: boolean;
}

export const ThemeProvider = ({
  children,
  defaultTheme = "dark",
  defaultColorTheme = "plannotator",
  storageKey = "plannotator-theme",
  colorThemeStorageKey = "plannotator-color-theme",
  manageFavicon = false,
}: ThemeProviderProps) => {
  const legacyKeys = useMemo(
    () => ({ mode: storageKey, colorTheme: colorThemeStorageKey }),
    [storageKey, colorThemeStorageKey]
  );

  // Resolve the pair this provider starts on from ITS OWN storage keys: what
  // the user persisted (migrating a host's pre-pair values), else these props.
  // The config store is a singleton that may already have resolved a default of
  // its own, so storage is asked directly rather than trusting that value.
  const [initialPair, setInitialPair] = useState<ThemePair | null>(() => {
    const resolved =
      readThemePairCookies(legacyKeys) ??
      seedThemePair(defaultColorTheme, defaultTheme);
    setDefaultThemePair(resolved);
    return resolved;
  });
  const subscribePair = useCallback(
    (notify: () => void) => {
      // Seed on first subscription. A seed persists cookies without a server write,
      // and never replaces a pair already supplied by the server.
      if (initialPair) {
        configStore.seed("themePair", initialPair);
        setInitialPair(null);
      }
      return configStore.subscribe(notify);
    },
    [initialPair]
  );
  const pair = useSyncExternalStore(
    subscribePair,
    () => initialPair ?? configStore.get("themePair")
  );
  const { mode } = pair;
  const faviconStyle = useConfigValue("faviconStyle");

  useEffect(() => {
    if (!manageFavicon) {
      return;
    }
    if (typeof document === "undefined") {
      return;
    }
    let link = document.head.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.append(link);
    }
    if (faviconStyle === "classic") {
      link.type = "image/svg+xml";
      link.removeAttribute("sizes");
    } else {
      link.type = "image/png";
      link.setAttribute("sizes", "64x64");
    }
    link.href = faviconDataUrl(faviconStyle);
  }, [faviconStyle, manageFavicon]);

  const systemIsLight = useSyncExternalStore(
    mode === "system" ? subscribeToSystemTheme : skipSystemTheme,
    getSystemIsLight,
    getSystemIsLight
  );

  // Paper is white: printing renders the LIGHT half of the user's pair, on
  // every surface at once. That is what the print stylesheet has always
  // assumed (white ground, near-black text) and what a dark-palette page could
  // not deliver on its own — a Mermaid label, drawn as HTML inside
  // `<foreignObject>`, took the stylesheet's near-black text onto a near-black
  // node fill and printed illegibly. Light-mode users see no change.
  const printThemeRef = useRef<{ enter: () => void; exit: () => void }>({
    enter: () => {
      /* No action required. */
    },
    exit: () => {
      /* No action required. */
    },
  });
  const printing = usePrintMedia({
    // Applied from inside `beforeprint`, because the print snapshot is taken
    // before React would flush the state update below. The re-render then
    // applies the same classes, so the two can never disagree.
    onEnter: () => {
      printThemeRef.current.enter();
    },
    onExit: () => {
      printThemeRef.current.exit();
    },
  });

  // Keep the OS-resolved preference separate from the half it selects.
  const getScreenPreferredMode = () => {
    if (mode === "system") {
      if (systemIsLight) {
        return "light";
      }
      return "dark";
    }
    return mode;
  };
  const screenPreferredMode: "dark" | "light" = getScreenPreferredMode();
  const preferredMode: "dark" | "light" = printing
    ? "light"
    : screenPreferredMode;
  const colorTheme = resolvePairTheme(pair, preferredMode);
  const resolvedMode = resolveThemeMode(colorTheme, preferredMode);

  const applyHalf = useCallback((half: ThemeHalf) => {
    const theme = resolvePairTheme(configStore.get("themePair"), half);
    applyThemeClasses(theme, resolveThemeMode(theme, half));
  }, []);
  useLayoutEffect(() => {
    printThemeRef.current = {
      enter: () => {
        applyHalf("light");
      },
      exit: () => {
        applyHalf(screenPreferredMode);
      },
    };
  });

  // Read by the legacy setColorTheme, which must target the half on screen
  // without re-creating its callback on every mode change.
  const preferredModeRef = useRef(preferredMode);
  useLayoutEffect(() => {
    preferredModeRef.current = preferredMode;
  });

  // [P3 fix] Apply theme class synchronously during initialization to prevent
  // flash of unstyled content. CSS tokens live under .theme-* selectors, so
  // without this the first frame has no valid --background/--foreground.
  if (typeof window !== "undefined") {
    applyThemeClasses(colorTheme, resolvedMode);
  }

  // Keep class in sync after state changes
  useEffect(() => {
    applyThemeClasses(colorTheme, resolvedMode);
  }, [resolvedMode, colorTheme]);

  // Enable color transitions after mount settles — prevents the global *
  // transition rule from firing during initial load.
  useEffect(() => {
    requestAnimationFrame(() => {
      document.documentElement.classList.add("transitions-ready");
    });
  }, []);

  const setMode = useCallback((newMode: Mode) => {
    configStore.set("themePair", {
      ...configStore.get("themePair"),
      mode: newMode,
    });
  }, []);

  /** Assign one palette to one half of the pair. */
  const setHalfTheme = useCallback((half: ThemeHalf, newTheme: string) => {
    if (!themeSupportsHalf(newTheme, half)) {
      return;
    }
    configStore.set("themePair", {
      ...configStore.get("themePair"),
      [half]: newTheme,
    });
  }, []);

  /**
   * Legacy single-palette API, kept for published consumers. It assigns exactly
   * ONE half and changes nothing else:
   *
   *  - a palette that renders both modes goes to the half currently on screen,
   *    leaving the other half's assignment alone;
   *  - a mode-restricted palette goes to the half it supports without touching
   *    the mode, because render-time resolution (`resolveThemeMode`) already
   *    keeps a System user on a palette that can be drawn.
   *
   * Persistence stays cookie-only unless a host installed a serverSync
   * transport, matching the side effects this API had before the pair existed.
   */
  const setColorTheme = useCallback((newTheme: string) => {
    const current = configStore.get("themePair");
    const unsupported = getUnsupportedMode(newTheme);
    const getHalf = () => {
      if (unsupported) {
        if (unsupported === "light") {
          return "dark";
        }
        return "light";
      }
      return preferredModeRef.current;
    };
    const half: ThemeHalf = getHalf();
    configStore.setLocal("themePair", { ...current, [half]: newTheme });
  }, []);

  // Mirror the resolved choice onto the keys older releases read, so a
  // downgrade lands on the user's palette instead of an unstyled first frame.
  // The pair itself is written first: a pair migrated from the legacy
  // single-palette key is derived, and the mirror below overwrites the key it
  // was derived from.
  useEffect(() => {
    writeThemePairCookies(pair, legacyKeys);
    if (storage.getItem(colorThemeStorageKey) !== colorTheme) {
      storage.setItem(colorThemeStorageKey, colorTheme);
    }
  }, [pair, colorTheme, colorThemeStorageKey, legacyKeys]);

  const value = useMemo<ThemeProviderState>(
    () => ({
      theme: mode,
      setTheme: setMode,
      mode,
      setMode,
      preferredMode,
      resolvedMode,
      colorTheme,
      setColorTheme,
      lightTheme: pair.light,
      darkTheme: pair.dark,
      setHalfTheme,
      availableThemes: BUILT_IN_THEMES,
      manageFavicon,
    }),
    [
      mode,
      preferredMode,
      resolvedMode,
      colorTheme,
      pair.light,
      pair.dark,
      setMode,
      setColorTheme,
      setHalfTheme,
      manageFavicon,
    ]
  );

  return (
    <ThemeProviderContext.Provider value={value}>
      {children}
    </ThemeProviderContext.Provider>
  );
};

export const useTheme = () => {
  const context = useContext(ThemeProviderContext);
  if (context === undefined) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return context;
};
