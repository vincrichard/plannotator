/**
 * Cookie-based storage utility
 *
 * Uses cookies instead of localStorage so settings persist across
 * different ports (each hook invocation uses a random port).
 * Cookies are scoped by domain, not port, so localhost:54321 and
 * localhost:54322 share the same cookies.
 */

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

export interface StorageBackend {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

// UI preferences require synchronous reads and writes, including across tabs.
// Serialize only a single cookie. Never allow a key to add cookie attributes.
const writePreference = (
  jar: Pick<Document, "cookie">,
  key: string,
  value: string | null
): void => {
  if (!key || /[;=\r\n]/u.test(key)) {
    throw new TypeError("Invalid preference name");
  }
  jar.cookie =
    value === null
      ? `${key}=; path=/; max-age=0`
      : `${key}=${encodeURIComponent(value)}; path=/; max-age=${ONE_YEAR_SECONDS}; SameSite=Lax`;
};
/**
 * Default backend: cookies.
 * Used instead of localStorage so settings persist across the random ports each
 * hook invocation uses (cookies are scoped by domain, not port).
 */
const cookieBackend: StorageBackend = {
  getItem(key) {
    try {
      const match = new RegExp(`(?:^|; )${escapeRegex(key)}=([^;]*)`, "u").exec(
        document.cookie
      );
      return match && match[1] !== undefined
        ? decodeURIComponent(match[1])
        : null;
    } catch {
      return null;
    }
  },
  setItem(key, value) {
    try {
      writePreference(document, key, value);
    } catch {
      // Cookie not available
    }
  },
  removeItem(key) {
    try {
      writePreference(document, key, null);
    } catch {
      // Cookie not available
    }
  },
};

// Active backend. Defaults to cookies so Plannotator is unchanged. A host
// (e.g. Workspaces) calls setStorageBackend once at startup to persist settings
// through its own storage instead.
let backend: StorageBackend = cookieBackend;

/** Override the storage backend. Call once at app startup. */
export const setStorageBackend = (b: StorageBackend): void => {
  backend = b;
};

/** Reset to the default (cookie) backend. Mainly for tests. */
export const resetStorageBackend = (): void => {
  backend = cookieBackend;
};

/**
 * Get a value from storage (default = cookies)
 */
export const getItem = (key: string): string | null => backend.getItem(key);

/**
 * Set a value in storage (default = cookies)
 */
export const setItem = (key: string, value: string): void => {
  backend.setItem(key, value);
};

/**
 * Remove a value from storage (default = cookies)
 */
export const removeItem = (key: string): void => {
  backend.removeItem(key);
};

/**
 * Escape special regex characters in a string
 */
const escapeRegex = (str: string): string =>
  str.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/**
 * Auto-close tab setting
 * Values: 'off' | '0' (immediate) | '3' | '5' (seconds)
 * Legacy 'true' maps to '0' for backward compatibility.
 */
const AUTO_CLOSE_KEY = "plannotator-auto-close";

export type AutoCloseDelay = "off" | "0" | "3" | "5";

export const AUTO_CLOSE_OPTIONS: {
  value: AutoCloseDelay;
  label: string;
  description: string;
}[] = [
  {
    value: "off",
    label: "Off",
    description: "Tab stays open after submitting",
  },
  {
    value: "0",
    label: "Immediately",
    description: "Tab closes immediately after submitting",
  },
  {
    value: "3",
    label: "After 3 seconds",
    description: "Tab closes 3 seconds after submitting",
  },
  {
    value: "5",
    label: "After 5 seconds",
    description: "Tab closes 5 seconds after submitting",
  },
];

export const getAutoCloseDelay = (): AutoCloseDelay => {
  const val = getItem(AUTO_CLOSE_KEY);
  if (val === "0" || val === "3" || val === "5") {
    return val;
  }
  if (val === "true") {
    return "0";
    // backward compat
  }
  return "off";
};

export const setAutoCloseDelay = (delay: AutoCloseDelay): void => {
  setItem(AUTO_CLOSE_KEY, delay);
};

/**
 * Last-used "Open in app" target.
 * Stores the app id from the OPEN_IN_APPS catalog (packages/shared/open-in-apps.ts).
 * Defaults to 'reveal' (the file manager) when unset.
 */
const OPEN_IN_APP_KEY = "plannotator-open-in-app";

export const getLastOpenInApp = (): string =>
  getItem(OPEN_IN_APP_KEY) ?? "reveal";

export const setLastOpenInApp = (id: string): void => {
  setItem(OPEN_IN_APP_KEY, id);
};

/**
 * Storage object with localStorage-like API
 */
export const storage = {
  getItem,
  setItem,
  removeItem,
};
