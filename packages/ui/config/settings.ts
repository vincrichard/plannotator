import { isAnnotateAgentTerminalSide } from "@plannotator/core/agent-terminal";
/**
 * Settings registry — declares all config settings and their resolution rules.
 *
 * Each SettingDef describes:
 *   - defaultValue: fallback (can be a lazy factory for expensive defaults)
 *   - fromCookie/toCookie: serialization to/from cookie storage
 *   - serverKey + fromServer/toServer: opt-in sync to ~/.plannotator/config.json
 *
 * Add new settings here. Cookie-only settings omit serverKey.
 */
import type { AnnotateAgentTerminalSide } from "@plannotator/core/agent-terminal";
import type { DiffLineBgIntensity } from "@plannotator/core/config-types";
import { isFaviconStyle } from "@plannotator/core/favicon";
import type { FaviconStyle } from "@plannotator/core/favicon";
import { isRecord } from "@plannotator/core/project";
import {
  DEFAULT_TOKEN_HOVER_DELAY_MS,
  isTokenHoverDelay,
  resolveStoredTokenHoverTrigger,
} from "@plannotator/core/token-hover";
import type {
  TokenHoverDelay,
  TokenHoverTrigger,
} from "@plannotator/core/token-hover";

import { parseThemeMode } from "../components/theme-modes";
import {
  DEFAULT_DIAGRAM_SHADOW,
  isDiagramShadow,
} from "../utils/diagram-shadow";
import { generateIdentity } from "../utils/generate-identity";
import { storage } from "../utils/storage";
import {
  getDefaultThemePair,
  normalizeThemePair,
  seedThemePair,
} from "../utils/theme-registry";
import type { ThemePair } from "../utils/theme-registry";
import { decimalPrefix, hasText, nonEmpty } from "../utils/values";

/** Legacy single-palette key, still written so a downgrade renders styled. */
const COLOR_THEME_COOKIE = "plannotator-color-theme";
const MODE_COOKIE = "plannotator-theme";
const LIGHT_THEME_COOKIE = "plannotator-light-theme";
const DARK_THEME_COOKIE = "plannotator-dark-theme";

/**
 * Where a host keeps the two PRE-PAIR values, if not under Plannotator's own
 * keys. These mirror ThemeProvider's `storageKey` / `colorThemeStorageKey`
 * props, which existed before the pair and are what a host's already-stored
 * user preference lives under.
 *
 * Only these two legacy keys are overridable. The pair halves are a new
 * concept with no pre-existing host data, so they always use the fixed
 * `plannotator-light-theme` / `plannotator-dark-theme` keys; two hosts sharing
 * one origin with different key prefixes would share those halves.
 */
export interface ThemePairLegacyKeys {
  /** Where the mode is stored (ThemeProvider's `storageKey`). */
  mode?: string;
  /** Where the single pre-pair palette is stored (`colorThemeStorageKey`). */
  colorTheme?: string;
}

/**
 * Persist a pair to its cookies without touching the server.
 *
 * ThemeProvider calls this once it has resolved a pair, because a pair
 * migrated from the legacy single-palette key is DERIVED until it is written:
 * the provider then mirrors the active palette back onto that legacy key, so
 * leaving the halves underived would lose the migration on the next load.
 */
export const writeThemePairCookies = (
  pair: ThemePair,
  keys?: ThemePairLegacyKeys
): void => {
  storage.setItem(keys?.mode ?? MODE_COOKIE, pair.mode);
  storage.setItem(LIGHT_THEME_COOKIE, pair.light);
  storage.setItem(DARK_THEME_COOKIE, pair.dark);
};

/**
 * Read the persisted pair, seeding either half from the single palette older
 * releases stored. Returns undefined only when the user has never expressed a
 * theme preference at all — ThemeProvider reads that as "my props decide".
 *
 * `keys` points the two legacy reads at a host's own storage keys so an
 * upgrade migrates that host's stored preference instead of discarding it.
 */
export const readThemePairCookies = (
  keys?: ThemePairLegacyKeys
): ThemePair | undefined => {
  const mode = storage.getItem(keys?.mode ?? MODE_COOKIE);
  const light = storage.getItem(LIGHT_THEME_COOKIE);
  const dark = storage.getItem(DARK_THEME_COOKIE);
  const legacy = storage.getItem(keys?.colorTheme ?? COLOR_THEME_COOKIE);
  if (!hasText(mode) && !hasText(light) && !hasText(dark) && !hasText(legacy)) {
    return undefined;
  }
  const seeded = seedThemePair(
    legacy,
    parseThemeMode(mode, getDefaultThemePair().mode)
  );
  return normalizeThemePair(
    { mode, light: light ?? seeded.light, dark: dark ?? seeded.dark },
    seeded
  );
};

const recordOption = (value: unknown) => (isRecord(value) ? value : undefined);
const parseBooleanCookie = (
  value: string | null | undefined
): boolean | undefined => {
  if (value === "true") {
    return true;
  }
  return value === "false" ? false : undefined;
};
const DIFF_LINE_BG_INTENSITY_VALUES = ["subtle", "normal", "strong"] as const;
const isDiffLineBgIntensity = (v: unknown): v is DiffLineBgIntensity =>
  typeof v === "string" &&
  (DIFF_LINE_BG_INTENSITY_VALUES as readonly string[]).includes(v);

export interface SettingDef<T> {
  defaultValue: T | (() => T);
  fromCookie: () => T | undefined;
  toCookie: (value: T) => void;
  /** If set, this setting syncs to server via POST /api/config */
  serverKey?: string | undefined;
  fromServer?:
    | ((serverConfig: Record<string, unknown>) => T | undefined)
    | undefined;
  toServer?: ((value: T) => Record<string, unknown>) | undefined;
}

/** Typed registry of persisted UI settings and their storage codecs. */
// Widen literal defaults to the full choice type used by SettingValue.
const choiceDefault = <T>(value: T): T => value;

export const SETTINGS = {
  displayName: {
    defaultValue: () => generateIdentity(),
    fromCookie: () =>
      nonEmpty(storage.getItem("plannotator-identity")) ?? undefined,
    toCookie: (v: string) => {
      storage.setItem("plannotator-identity", v);
    },
    serverKey: "displayName",
    fromServer: (sc: Record<string, unknown>) =>
      typeof sc.displayName === "string" && sc.displayName
        ? sc.displayName
        : undefined,
    toServer: (v: string) => ({ displayName: v }),
  },

  /**
   * Appearance: the mode plus the palette assigned to each half of the pair.
   * Stored as one value because the three fields are only meaningful together —
   * `mode: system` picks between `light` and `dark` at render time.
   *
   * Cookies: `plannotator-theme` (mode) keeps its meaning, joined by
   * `plannotator-light-theme` / `plannotator-dark-theme`. A user arriving from
   * an older release has neither half, so the pair is seeded from the single
   * `plannotator-color-theme` palette they were on (ThemeProvider keeps writing
   * that key, so a downgrade still finds a palette and never renders unstyled).
   *
   * Server: round-trips through `theme` in ~/.plannotator/config.json exactly
   * like `diffOptions` does, so the choice survives the random port each hook
   * invocation runs on.
   */
  themePair: {
    defaultValue: () => getDefaultThemePair(),
    fromCookie: () => readThemePairCookies(),
    toCookie: (v: ThemePair) => {
      writeThemePairCookies(v);
    },
    serverKey: "theme",
    fromServer: (sc: Record<string, unknown>): ThemePair | undefined => {
      const { theme } = sc;
      if (!isRecord(theme)) {
        return undefined;
      }
      if (
        theme.mode === undefined &&
        theme.light === undefined &&
        theme.dark === undefined
      ) {
        return undefined;
      }
      return normalizeThemePair(theme, getDefaultThemePair());
    },
    toServer: (v: ThemePair) => ({
      theme: { mode: v.mode, light: v.light, dark: v.dark },
    }),
  },
  faviconStyle: {
    defaultValue: choiceDefault<FaviconStyle>("totman"),
    fromCookie: () => {
      const v = storage.getItem("plannotator-favicon");
      return isFaviconStyle(v) ? v : undefined;
    },
    toCookie: (v: FaviconStyle) => {
      storage.setItem("plannotator-favicon", v);
    },
    serverKey: "favicon",
    fromServer: (sc: Record<string, unknown>) => {
      const v = sc.favicon;
      return isFaviconStyle(v) ? v : undefined;
    },
    toServer: (v: FaviconStyle) => ({ favicon: v }),
  },

  gridEnabled: {
    // Default ON: plans open in the classic grid / floating-card look. The UI 2.0
    // flat look is offered as an opt-in via the look-and-feel chooser dialog.
    defaultValue: true,
    fromCookie: () => {
      const v = storage.getItem("plannotator-grid-enabled");
      return parseBooleanCookie(v);
    },
    toCookie: (v: boolean) => {
      storage.setItem("plannotator-grid-enabled", String(v));
    },
    serverKey: undefined,
    fromServer: undefined,
    toServer: undefined,
  },

  /**
   * How strong the drop shadow under Mermaid diagram nodes is, 0..100, where
   * 100 is Mermaid 12's own default geometry. Default 70: the shipped neo look
   * with its halo toned down (the colour is always derived from the palette,
   * see `utils/mermaid-theme`). Cookie-only, like the other display knobs.
   */
  diagramShadow: {
    defaultValue: DEFAULT_DIAGRAM_SHADOW,
    fromCookie: (): number | undefined => {
      // `Number(null)` and `Number('')` are 0, which is a VALID amount here
      // (unlike the token-hover steps), so an absent cookie must be rejected
      // before the guard sees it — otherwise no cookie reads as "no shadow".
      const raw = storage.getItem("plannotator-diagram-shadow");
      if (raw === null || raw.trim() === "") {
        return undefined;
      }
      const parsed = Number(raw);
      return isDiagramShadow(parsed) ? parsed : undefined;
    },
    toCookie: (value: number) => {
      storage.setItem("plannotator-diagram-shadow", String(value));
    },
    serverKey: undefined,
    fromServer: undefined,
    toServer: undefined,
  },

  vimModeEnabled: {
    // Vim bindings deliberately default OFF. Unmodified letter keys must remain
    // inert for existing users until they explicitly opt into modal document
    // navigation from Settings > Vim.
    defaultValue: false,
    fromCookie: () => {
      const value = storage.getItem("plannotator-vim-mode-enabled");
      return parseBooleanCookie(value);
    },
    toCookie: (value: boolean) => {
      storage.setItem("plannotator-vim-mode-enabled", String(value));
    },
    serverKey: undefined,
    fromServer: undefined,
    toServer: undefined,
  },

  vimHudEnabled: {
    // The larger command HUD is an optional presentation layer on top of Vim
    // controls. It has no effect while Vim mode itself is disabled.
    defaultValue: false,
    fromCookie: () => {
      const value = storage.getItem("plannotator-vim-hud-enabled");
      return parseBooleanCookie(value);
    },
    toCookie: (value: boolean) => {
      storage.setItem("plannotator-vim-hud-enabled", String(value));
    },
    serverKey: undefined,
    fromServer: undefined,
    toServer: undefined,
  },

  vimHudKeyPanelEnabled: {
    // Preserve the existing full HUD for current users while allowing the
    // bottom-right key panel to be hidden independently from the reticle.
    defaultValue: true,
    fromCookie: () => {
      const value = storage.getItem("plannotator-vim-hud-key-panel-enabled");
      return parseBooleanCookie(value);
    },
    toCookie: (value: boolean) => {
      storage.setItem("plannotator-vim-hud-key-panel-enabled", String(value));
    },
    serverKey: undefined,
    fromServer: undefined,
    toServer: undefined,
  },

  // --- Diff display options (namespaced under diffOptions in config.json) ---

  // Which left-panel view a code review OPENS in. 'sections' = the git-status
  // view (Committed/Changes/Untracked); 'tree' = the classic file tree.
  // Cookie-only. Written ONLY by Settings — the in-review header toggle is
  // session-scoped and never writes this (looking at another view mid-review
  // must not silently change the default).
  //
  // The default is 'tree': the classic file tree renders every diff type, so
  // the (reviewPanelView, defaultDiffType) pair is trivially consistent for a
  // reviewer who has chosen neither. 'sections' is reachable from the panel's
  // Tree | Git status | Commits toggle and settable as the default here in
  // Settings. Anyone with a persisted cookie keeps whatever they chose.
  //
  // Deliberately NOT a value here: 'commits'. The Commits view is session-only
  // and never the opening view — a review always opens on files. A
  // previously-persisted 'commits' cookie is treated as unset.
  reviewPanelView: {
    defaultValue: choiceDefault<"tree" | "sections">("tree"),
    fromCookie: () => {
      const v = storage.getItem("plannotator-review-panel-view");
      return v === "tree" || v === "sections" ? v : undefined;
    },
    toCookie: (v: string) => {
      storage.setItem("plannotator-review-panel-view", v);
    },
    serverKey: undefined,
    fromServer: undefined,
    toServer: undefined,
  },

  // The view the user last SELECTED via the in-review header toggle. Layered
  // between the session state and the persisted reviewPanelView default, so a
  // new session opens on what the user was actually using. Cookie-only.
  // null = no last-used recorded (fall through to reviewPanelView).
  //
  // 'commits' is never recorded here for the same reason reviewPanelView
  // rejects it: the Commits view is session-only and never an opening view.
  reviewPanelViewLastUsed: {
    defaultValue: choiceDefault<"sections" | "tree" | null>(null),
    fromCookie: () => {
      const v = storage.getItem("plannotator-review-panel-view-last-used");
      return v === "tree" || v === "sections" ? v : undefined;
    },
    toCookie: (v: "sections" | "tree" | null) => {
      // The null default seeds through here on first load — "unrecorded" has
      // no cookie representation, so write nothing.
      if (v === "sections" || v === "tree") {
        storage.setItem("plannotator-review-panel-view-last-used", v);
      }
    },
    serverKey: undefined,
    fromServer: undefined,
    toServer: undefined,
  },

  // Compact left-panel preferences. These are deliberately cookie-only: they
  // shape the local file-list chrome without changing review semantics or the
  // repository state, and should follow the reviewer across review sessions.
  reviewShowViewedControls: {
    defaultValue: true,
    fromCookie: () => {
      const value = storage.getItem("plannotator-review-show-viewed-controls");
      return parseBooleanCookie(value);
    },
    toCookie: (value: boolean) => {
      storage.setItem("plannotator-review-show-viewed-controls", String(value));
    },
    serverKey: undefined,
    fromServer: undefined,
    toServer: undefined,
  },

  // Mark a file viewed when the reviewer scrolls past it or moves on to
  // another file. Cookie-only like the other review-chrome preferences: it
  // shapes how the local file list checks itself off and changes no review
  // semantics (viewed gates nothing on submit).
  reviewAutoViewed: {
    defaultValue: true,
    fromCookie: () => {
      const value = storage.getItem("plannotator-review-auto-viewed");
      return parseBooleanCookie(value);
    },
    toCookie: (value: boolean) => {
      storage.setItem("plannotator-review-auto-viewed", String(value));
    },
    serverKey: undefined,
    fromServer: undefined,
    toServer: undefined,
  },

  // Hovering a token in a code-review diff opens a card with what the search
  // backend knows about that symbol. Cookie-only like the other review-chrome
  // preferences: it is presentational, per-browser, and changes no review
  // semantics — `off` simply means no listeners, no requests and no card.
  //
  // This one select REPLACED the original `tokenHoverCards` boolean rather
  // than sitting beside it: a toggle plus a mode has an unreachable state
  // (disabled + modifier) and asks one question with two controls. The legacy
  // cookie is still read — on every load until the user touches this setting,
  // since a migrating read returns a value and so never triggers the
  // registry's default-seeding write — so an early adopter who turned cards
  // off stays off. Resolution is pure and identical every time; see
  // resolveStoredTokenHoverTrigger.
  tokenHoverTrigger: {
    defaultValue: choiceDefault<TokenHoverTrigger>("hover"),
    fromCookie: () =>
      resolveStoredTokenHoverTrigger(
        storage.getItem("plannotator-token-hover-trigger"),
        storage.getItem("plannotator-token-hover-cards")
      ),
    toCookie: (value: TokenHoverTrigger) => {
      storage.setItem("plannotator-token-hover-trigger", value);
    },
    serverKey: undefined,
    fromServer: undefined,
    toServer: undefined,
  },

  // How long the pointer rests on a symbol before a card is requested. Three
  // fixed steps, not a slider: "too eager" is a real complaint that neither
  // `modifier` nor `off` answers, but nobody can tell 340ms from 360ms.
  tokenHoverDelay: {
    defaultValue: choiceDefault<TokenHoverDelay>(DEFAULT_TOKEN_HOVER_DELAY_MS),
    fromCookie: () => {
      const parsed = Number(storage.getItem("plannotator-token-hover-delay"));
      return isTokenHoverDelay(parsed) ? parsed : undefined;
    },
    toCookie: (value: TokenHoverDelay) => {
      storage.setItem("plannotator-token-hover-delay", String(value));
    },
    serverKey: undefined,
    fromServer: undefined,
    toServer: undefined,
  },

  reviewShowStageControls: {
    defaultValue: true,
    fromCookie: () => {
      const value = storage.getItem("plannotator-review-show-stage-controls");
      return parseBooleanCookie(value);
    },
    toCookie: (value: boolean) => {
      storage.setItem("plannotator-review-show-stage-controls", String(value));
    },
    serverKey: undefined,
    fromServer: undefined,
    toServer: undefined,
  },

  defaultDiffType: {
    defaultValue: "since-base",
    fromCookie: () => {
      const v = storage.getItem("plannotator-default-diff-type");
      if (v === "branch") {
        return "merge-base" as const;
      }
      return v === "since-base" ||
        v === "local-vs-remote" ||
        v === "uncommitted" ||
        v === "unstaged" ||
        v === "staged" ||
        v === "merge-base" ||
        v === "all"
        ? v
        : undefined;
    },
    toCookie: (v: string) => {
      storage.setItem("plannotator-default-diff-type", v);
    },
    serverKey: "diffOptions",
    fromServer: (sc: Record<string, unknown>) => {
      const v = recordOption(sc.diffOptions)?.defaultDiffType;
      if (v === "branch") {
        return "merge-base" as const;
      }
      return v === "since-base" ||
        v === "local-vs-remote" ||
        v === "uncommitted" ||
        v === "unstaged" ||
        v === "staged" ||
        v === "merge-base" ||
        v === "all"
        ? v
        : undefined;
    },
    toServer: (v: string) => ({ diffOptions: { defaultDiffType: v } }),
  },

  diffStyle: {
    defaultValue: choiceDefault<"split" | "unified">("split"),
    fromCookie: () => {
      const v =
        storage.getItem("plannotator-diff-style") ??
        storage.getItem("review-diff-style");
      return v === "split" || v === "unified" ? v : undefined;
    },
    toCookie: (v: string) => {
      storage.setItem("plannotator-diff-style", v);
    },
    serverKey: "diffOptions",
    fromServer: (sc: Record<string, unknown>) => {
      const v = recordOption(sc.diffOptions)?.diffStyle;
      return v === "split" || v === "unified" ? v : undefined;
    },
    toServer: (v: string) => ({ diffOptions: { diffStyle: v } }),
  },

  diffOverflow: {
    defaultValue: choiceDefault<"scroll" | "wrap">("scroll"),
    fromCookie: () => {
      const v = storage.getItem("plannotator-diff-overflow");
      return v === "scroll" || v === "wrap" ? v : undefined;
    },
    toCookie: (v: string) => {
      storage.setItem("plannotator-diff-overflow", v);
    },
    serverKey: "diffOptions",
    fromServer: (sc: Record<string, unknown>) => {
      const v = recordOption(sc.diffOptions)?.overflow;
      return v === "scroll" || v === "wrap" ? v : undefined;
    },
    toServer: (v: string) => ({ diffOptions: { overflow: v } }),
  },

  diffIndicators: {
    defaultValue: choiceDefault<"bars" | "classic" | "none">("bars"),
    fromCookie: () => {
      const v = storage.getItem("plannotator-diff-indicators");
      return v === "bars" || v === "classic" || v === "none" ? v : undefined;
    },
    toCookie: (v: string) => {
      storage.setItem("plannotator-diff-indicators", v);
    },
    serverKey: "diffOptions",
    fromServer: (sc: Record<string, unknown>) => {
      const v = recordOption(sc.diffOptions)?.diffIndicators;
      return v === "bars" || v === "classic" || v === "none" ? v : undefined;
    },
    toServer: (v: string) => ({ diffOptions: { diffIndicators: v } }),
  },

  diffLineDiffType: {
    defaultValue: choiceDefault<"word-alt" | "word" | "char" | "none">(
      "word-alt"
    ),
    fromCookie: () => {
      const v = storage.getItem("plannotator-diff-line-diff-type");
      return v === "word-alt" || v === "word" || v === "char" || v === "none"
        ? v
        : undefined;
    },
    toCookie: (v: string) => {
      storage.setItem("plannotator-diff-line-diff-type", v);
    },
    serverKey: "diffOptions",
    fromServer: (sc: Record<string, unknown>) => {
      const v = recordOption(sc.diffOptions)?.lineDiffType;
      return v === "word-alt" || v === "word" || v === "char" || v === "none"
        ? v
        : undefined;
    },
    toServer: (v: string) => ({ diffOptions: { lineDiffType: v } }),
  },

  diffShowLineNumbers: {
    defaultValue: true,
    fromCookie: () => {
      const v = storage.getItem("plannotator-diff-show-line-numbers");
      return parseBooleanCookie(v);
    },
    toCookie: (v: boolean) => {
      storage.setItem("plannotator-diff-show-line-numbers", String(v));
    },
    serverKey: "diffOptions",
    fromServer: (sc: Record<string, unknown>) => {
      const v = recordOption(sc.diffOptions)?.showLineNumbers;
      return typeof v === "boolean" ? v : undefined;
    },
    toServer: (v: boolean) => ({ diffOptions: { showLineNumbers: v } }),
  },

  diffShowBackground: {
    defaultValue: true,
    fromCookie: () => {
      const v = storage.getItem("plannotator-diff-show-background");
      return parseBooleanCookie(v);
    },
    toCookie: (v: boolean) => {
      storage.setItem("plannotator-diff-show-background", String(v));
    },
    serverKey: "diffOptions",
    fromServer: (sc: Record<string, unknown>) => {
      const v = recordOption(sc.diffOptions)?.showDiffBackground;
      return typeof v === "boolean" ? v : undefined;
    },
    toServer: (v: boolean) => ({ diffOptions: { showDiffBackground: v } }),
  },

  diffFontFamily: {
    // empty = theme default
    defaultValue: "",
    fromCookie: () =>
      nonEmpty(storage.getItem("plannotator-diff-font-family")) ?? undefined,
    toCookie: (v: string) => {
      storage.setItem("plannotator-diff-font-family", v);
    },
    serverKey: "diffOptions",
    fromServer: (sc: Record<string, unknown>) => {
      const v = recordOption(sc.diffOptions)?.fontFamily;
      return typeof v === "string" ? v : undefined;
    },
    toServer: (v: string) => ({ diffOptions: { fontFamily: v } }),
  },

  diffHideWhitespace: {
    defaultValue: false,
    fromCookie: () => {
      const v = storage.getItem("plannotator-diff-hide-whitespace");
      return parseBooleanCookie(v);
    },
    toCookie: (v: boolean) => {
      storage.setItem("plannotator-diff-hide-whitespace", String(v));
    },
    serverKey: "diffOptions",
    fromServer: (sc: Record<string, unknown>) => {
      const v = recordOption(sc.diffOptions)?.hideWhitespace;
      return typeof v === "boolean" ? v : undefined;
    },
    toServer: (v: boolean) => ({ diffOptions: { hideWhitespace: v } }),
  },

  diffExpandUnchanged: {
    defaultValue: false,
    fromCookie: () => {
      const v = storage.getItem("plannotator-diff-expand-unchanged");
      return parseBooleanCookie(v);
    },
    toCookie: (v: boolean) => {
      storage.setItem("plannotator-diff-expand-unchanged", String(v));
    },
    serverKey: "diffOptions",
    fromServer: (sc: Record<string, unknown>) => {
      const v = recordOption(sc.diffOptions)?.expandUnchanged;
      return typeof v === "boolean" ? v : undefined;
    },
    toServer: (v: boolean) => ({ diffOptions: { expandUnchanged: v } }),
  },

  diffFontSize: {
    // empty = theme default
    defaultValue: "",
    fromCookie: () =>
      nonEmpty(storage.getItem("plannotator-diff-font-size")) ?? undefined,
    toCookie: (v: string) => {
      storage.setItem("plannotator-diff-font-size", v);
    },
    serverKey: "diffOptions",
    fromServer: (sc: Record<string, unknown>) => {
      const v = recordOption(sc.diffOptions)?.fontSize;
      return typeof v === "string" ? v : undefined;
    },
    toServer: (v: string) => ({ diffOptions: { fontSize: v } }),
  },
  diffTabSize: {
    defaultValue: 2,
    fromCookie: () => {
      const v = storage.getItem("plannotator-diff-tab-size");
      const n = hasText(v) ? decimalPrefix(v) : Number.NaN;
      return Number.isFinite(n) && n >= 1 && n <= 8 ? n : undefined;
    },
    toCookie: (v: number) => {
      storage.setItem("plannotator-diff-tab-size", String(v));
    },
    serverKey: "diffOptions",
    fromServer: (sc: Record<string, unknown>) => {
      const v = recordOption(sc.diffOptions)?.tabSize;
      return typeof v === "number" && v >= 1 && v <= 8 ? v : undefined;
    },
    toServer: (v: number) => ({ diffOptions: { tabSize: v } }),
  },
  diffLineBgIntensity: {
    defaultValue: choiceDefault<DiffLineBgIntensity>("subtle"),
    fromCookie: () => {
      const v = storage.getItem("plannotator-diff-line-bg-intensity");
      return isDiffLineBgIntensity(v) ? v : undefined;
    },
    toCookie: (v: DiffLineBgIntensity) => {
      storage.setItem("plannotator-diff-line-bg-intensity", v);
    },
    serverKey: "diffOptions",
    fromServer: (sc: Record<string, unknown>) => {
      const v = recordOption(sc.diffOptions)?.lineBgIntensity;
      return isDiffLineBgIntensity(v) ? v : undefined;
    },
    toServer: (v: DiffLineBgIntensity) => ({
      diffOptions: { lineBgIntensity: v },
    }),
  },
  /** Experimental: author suggestions by editing code in place in the review
   *  all-files view. Cookie-only (no server sync) while the feature is
   *  experimental — default OFF, and when off no edit UI renders and no
   *  editor is ever constructed. (In code-split hosts the editor chunk is
   *  never fetched; Plannotator's single-file production build inlines all
   *  dynamic imports, so there the module namespace exists at page load —
   *  audited free of top-level side effects — but stays inert.) */
  editSuggestions: {
    defaultValue: false,
    fromCookie: () => {
      const v = storage.getItem("plannotator-experimental-edit-suggestions");
      return parseBooleanCookie(v);
    },
    toCookie: (v: boolean) => {
      storage.setItem("plannotator-experimental-edit-suggestions", String(v));
    },
    serverKey: undefined,
    fromServer: undefined,
    toServer: undefined,
  },
  semanticDiffEnabled: {
    defaultValue: true,
    fromCookie: () => {
      const value = storage.getItem("plannotator-semantic-diff-enabled");
      return parseBooleanCookie(value);
    },
    toCookie: (value: boolean) => {
      storage.setItem("plannotator-semantic-diff-enabled", String(value));
    },
    serverKey: "reviewAnalysis",
    fromServer: (serverConfig: Record<string, unknown>) => {
      const value = recordOption(serverConfig.reviewAnalysis)?.semanticDiff;
      return typeof value === "boolean" ? value : undefined;
    },
    toServer: (value: boolean) => ({ reviewAnalysis: { semanticDiff: value } }),
  },
  callFlowEnabled: {
    defaultValue: false,
    fromCookie: () => {
      const value = storage.getItem("plannotator-call-flow-enabled");
      return parseBooleanCookie(value);
    },
    toCookie: (value: boolean) => {
      storage.setItem("plannotator-call-flow-enabled", String(value));
    },
    serverKey: "reviewAnalysis",
    fromServer: (serverConfig: Record<string, unknown>) => {
      const value = recordOption(serverConfig.reviewAnalysis)?.callFlow;
      return typeof value === "boolean" ? value : undefined;
    },
    toServer: (value: boolean) => ({ reviewAnalysis: { callFlow: value } }),
  },
  /**
   * Opt-in background auto-update of the compiled CLI (#1634). The server
   * always sends the config-file value (default false), so the cookie is only
   * a mirror and can never turn this on by itself.
   */
  autoUpdate: {
    defaultValue: false,
    fromCookie: () => {
      const v = storage.getItem("plannotator-auto-update");
      return parseBooleanCookie(v);
    },
    toCookie: (v: boolean) => {
      storage.setItem("plannotator-auto-update", String(v));
    },
    serverKey: "autoUpdate",
    fromServer: (sc: Record<string, unknown>) =>
      typeof sc.autoUpdate === "boolean" ? sc.autoUpdate : undefined,
    toServer: (v: boolean) => ({ autoUpdate: v }),
  },
  conventionalComments: {
    defaultValue: false,
    fromCookie: () => {
      const v = storage.getItem("plannotator-conventional-comments");
      return parseBooleanCookie(v);
    },
    toCookie: (v: boolean) => {
      storage.setItem("plannotator-conventional-comments", String(v));
    },
    serverKey: "conventionalComments",
    fromServer: (sc: Record<string, unknown>) => {
      const v = sc.conventionalComments;
      return typeof v === "boolean" ? v : undefined;
    },
    toServer: (v: boolean) => ({ conventionalComments: v }),
  },
  /** JSON-serialized array of label configs, or null for defaults.
   *  Synced to ~/.plannotator/config.json as a parsed array (not a string). */
  conventionalLabels: {
    defaultValue: choiceDefault<string | null>(null),
    fromCookie: () =>
      nonEmpty(storage.getItem("plannotator-cc-labels")) ?? undefined,
    toCookie: (v: string | null) => {
      if (hasText(v)) {
        storage.setItem("plannotator-cc-labels", v);
      } else {
        storage.removeItem("plannotator-cc-labels");
      }
    },
    serverKey: "conventionalLabels",
    fromServer: (sc: Record<string, unknown>): string | null | undefined => {
      const v = sc.conventionalLabels;
      if (v === null) {
        return null;
      }
      if (Array.isArray(v)) {
        return JSON.stringify(v);
      }
      return undefined;
    },
    toServer: (v: string | null) => {
      if (v === null) {
        return { conventionalLabels: null };
      }
      try {
        return { conventionalLabels: JSON.parse(v) };
      } catch {
        return {};
      }
    },
  },
  /**
   * Where the annotate-mode Agent TUI docks: 'left' (where it always docked),
   * 'right', or 'hidden' (no slot until the user opens it for the session).
   *
   * Server-synced so the placement survives the random port every annotate
   * session runs on — a cookie alone is per-origin, and each invocation is a
   * new origin, so a cookie-only preference is effectively per-session.
   *
   * The cookie key is the pre-registry one, so a user who already picked a
   * side keeps it across the upgrade.
   */
  agentTerminalSide: {
    defaultValue: choiceDefault<AnnotateAgentTerminalSide>("left"),
    fromCookie: () => {
      const v = storage.getItem("plannotator-annotate-agent-terminal-side");
      return isAnnotateAgentTerminalSide(v) ? v : undefined;
    },
    toCookie: (v: AnnotateAgentTerminalSide) => {
      storage.setItem("plannotator-annotate-agent-terminal-side", v);
    },
    serverKey: "agentTerminalSide",
    fromServer: (sc: Record<string, unknown>) =>
      isAnnotateAgentTerminalSide(sc.agentTerminalSide)
        ? sc.agentTerminalSide
        : undefined,
    toServer: (v: AnnotateAgentTerminalSide) => ({ agentTerminalSide: v }),
  },
  /**
   * Which agent the annotate-mode Agent TUI preselects. Empty string = no
   * choice recorded yet, in which case the first available agent wins.
   * Server-synced for the same reason as the placement above.
   */
  agentTerminalDefaultAgent: {
    defaultValue: "",
    fromCookie: () =>
      nonEmpty(
        storage.getItem("plannotator-annotate-agent-terminal-default")
      ) ?? undefined,
    toCookie: (v: string) => {
      if (v) {
        storage.setItem("plannotator-annotate-agent-terminal-default", v);
      } else {
        storage.removeItem("plannotator-annotate-agent-terminal-default");
      }
    },
    serverKey: "agentTerminalDefaultAgent",
    fromServer: (sc: Record<string, unknown>) =>
      typeof sc.agentTerminalDefaultAgent === "string" &&
      sc.agentTerminalDefaultAgent
        ? sc.agentTerminalDefaultAgent
        : undefined,
    toServer: (v: string) => ({ agentTerminalDefaultAgent: v }),
  },
} satisfies Record<
  string,
  Omit<SettingDef<unknown>, "toCookie" | "toServer"> &
    Pick<SettingDef<never>, "toCookie" | "toServer">
>;

export type SettingsMap = typeof SETTINGS;
export type SettingName = keyof SettingsMap;
