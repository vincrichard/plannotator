/**
 * Theme-aware Mermaid mapping (utils/mermaid-theme.ts).
 *
 * What regresses if these fail:
 * - a diagram family (sequence, gitGraph, pie, ...) drops out of the mapping
 *   and silently falls back to Mermaid's built-in palette in one theme;
 * - the base theme stops following the resolved mode, so light palettes get
 *   Mermaid's dark derivations for everything the mapping leaves alone;
 * - the fallback contract breaks: a host without theme tokens would get a
 *   dynamic config (or a second `initialize`) instead of today's static one;
 * - the contrast guard stops holding, so a palette whose tokens are close in
 *   luminance ships unreadable labels or invisible edges. The sweep below runs
 *   the guard over every palette shipped in `packages/ui/themes`, in both
 *   modes, so a new palette cannot regress it either.
 *
 * No DOM required: the tokens are read from the theme CSS files as text.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import nodePath from "node:path";

import { requireRecord } from "@plannotator/core/project";

import { mustString, at, must } from "../test-setup/assert";
import {
  compositeOver,
  contrastRatio,
  parseCssColor,
  relativeLuminance,
  toHex,
} from "./css-color";
import type { RgbColor } from "./css-color";
import {
  DEFAULT_DIAGRAM_SHADOW,
  DIAGRAM_SHADOW_OPTIONS,
} from "./diagram-shadow";
import { MERMAID_CONFIG } from "./mermaid";
import {
  DEFAULT_MERMAID_SHADOW_AMOUNT,
  MERMAID_LINE_CONTRAST_MIN,
  MERMAID_TEXT_CONTRAST_MIN,
  __resetMermaidThemeForTests,
  applyMermaidTheme,
  buildMermaidConfig,
  buildMermaidShadow,
  buildMermaidThemeVariables,
  ensureContrast,
  isDarkBackground,
  mermaidThemeKey,
  shadowAmountFromKey,
} from "./mermaid-theme";
import type { MermaidThemeMode, MermaidThemeTokens } from "./mermaid-theme";
import { stringField } from "./values";

const HEX = /^#[0-9a-f]{6}$/u;

/**
 * Every shipped palette, both modes. Reads the tokens straight out of the CSS
 * so a palette added later is swept automatically (by the contrast guard AND
 * by the shadow sweep below).
 */
const themesDir = nodePath.join(import.meta.dir, "..", "themes");
const themeFiles = readdirSync(themesDir)
  .filter((f) => f.endsWith(".css"))
  .toSorted();
expect(themeFiles.length).toBeGreaterThan(30);

/** First rule whose selector list names `selector` (some files write `.theme-x,\n.theme-x.light {`). */
const tokensFromCss = (
  css: string,
  selector: string
): MermaidThemeTokens | undefined => {
  const stripped = css.replaceAll(/\/\*[\s\S]*?\*\//gu, "");
  for (const rule of stripped.matchAll(
    /(?<part1>[^{}]+)\{(?<part2>[^}]*)\}/gu
  )) {
    const selectors = at(rule, 1)
      .split(",")
      .map((sel) => sel.trim());
    if (!selectors.includes(selector)) {
      continue;
    }
    const tokens: Record<string, string> = {};
    for (const m of at(rule, 2).matchAll(
      /--(?<part1>[a-z-]+)\s*:\s*(?<part2>[^;]+);/gu
    )) {
      tokens[at(m, 1)] = at(m, 2).trim();
    }
    return tokens;
  }
  return undefined;
};

/** The Plannotator base palette, as `themes/plannotator.css` writes it. */
const PLANNOTATOR_DARK: MermaidThemeTokens = {
  background: "oklch(0.15 0.02 260)",
  foreground: "oklch(0.90 0.01 260)",
  card: "oklch(0.22 0.02 260)",
  "card-foreground": "oklch(0.90 0.01 260)",
  popover: "oklch(0.28 0.025 260)",
  primary: "oklch(0.75 0.18 280)",
  "primary-foreground": "oklch(0.15 0.02 260)",
  secondary: "oklch(0.65 0.15 180)",
  muted: "oklch(0.26 0.02 260)",
  "muted-foreground": "oklch(0.72 0.02 260)",
  accent: "oklch(0.70 0.20 60)",
  destructive: "oklch(0.65 0.20 25)",
  border: "oklch(0.35 0.02 260)",
  success: "oklch(0.72 0.17 150)",
  warning: "oklch(0.75 0.15 85)",
  "font-sans": "'Inter Variable', 'Inter', system-ui, sans-serif",
};

const PLANNOTATOR_LIGHT: MermaidThemeTokens = {
  background: "oklch(0.97 0.005 260)",
  foreground: "oklch(0.18 0.02 260)",
  card: "oklch(1 0 0)",
  "card-foreground": "oklch(0.18 0.02 260)",
  popover: "oklch(1 0 0)",
  primary: "oklch(0.50 0.25 280)",
  "primary-foreground": "oklch(1 0 0)",
  secondary: "oklch(0.50 0.18 180)",
  muted: "oklch(0.92 0.01 260)",
  "muted-foreground": "oklch(0.40 0.02 260)",
  accent: "oklch(0.60 0.22 50)",
  destructive: "oklch(0.50 0.25 25)",
  border: "oklch(0.88 0.01 260)",
  success: "oklch(0.45 0.20 150)",
  warning: "oklch(0.55 0.18 85)",
};

/**
 * Every theme variable Mermaid documents per family (docs: "Theme Variables",
 * `theme-dark.js` / `theme-default.js` in 11.x). The mapping must set each one
 * explicitly so no family inherits a base-theme derivation from a colour the
 * palette never chose.
 */
const DOCUMENTED_VARIABLES = {
  general: [
    "background",
    "primaryColor",
    "primaryTextColor",
    "primaryBorderColor",
    "secondaryColor",
    "secondaryTextColor",
    "secondaryBorderColor",
    "tertiaryColor",
    "tertiaryTextColor",
    "tertiaryBorderColor",
    "textColor",
    "titleColor",
    "lineColor",
    "arrowheadColor",
    "mainBkg",
    "secondBkg",
    "border1",
    "border2",
    "labelBackground",
    "errorBkgColor",
    "errorTextColor",
  ],
  flowchart: [
    "nodeBkg",
    "nodeBorder",
    "nodeTextColor",
    "clusterBkg",
    "clusterBorder",
    "defaultLinkColor",
    "edgeLabelBackground",
  ],
  sequence: [
    "actorBkg",
    "actorBorder",
    "actorTextColor",
    "actorLineColor",
    "signalColor",
    "signalTextColor",
    "labelBoxBkgColor",
    "labelBoxBorderColor",
    "labelTextColor",
    "loopTextColor",
    "noteBkgColor",
    "noteBorderColor",
    "noteTextColor",
    "activationBkgColor",
    "activationBorderColor",
    "sequenceNumberColor",
  ],
  state: [
    "stateBkg",
    "stateLabelColor",
    "transitionColor",
    "transitionLabelColor",
    "labelBackgroundColor",
    "compositeBackground",
    "compositeTitleBackground",
    "compositeBorder",
    "altBackground",
    "innerEndBackground",
    "specialStateColor",
    "labelColor",
  ],
  class: ["classText"],
  er: [
    "attributeBackgroundColorOdd",
    "attributeBackgroundColorEven",
    "rowOdd",
    "rowEven",
  ],
  requirement: [
    "requirementBackground",
    "requirementBorderColor",
    "requirementTextColor",
    "relationColor",
    "relationLabelBackground",
    "relationLabelColor",
  ],
  git: [
    ...Array.from({ length: 8 }, (_, i) => `git${i}`),
    ...Array.from({ length: 8 }, (_, i) => `gitInv${i}`),
    ...Array.from({ length: 8 }, (_, i) => `gitBranchLabel${i}`),
    "commitLabelColor",
    "commitLabelBackground",
    "tagLabelColor",
    "tagLabelBackground",
    "tagLabelBorder",
  ],
  gantt: [
    "sectionBkgColor",
    "altSectionBkgColor",
    "sectionBkgColor2",
    "excludeBkgColor",
    "taskBorderColor",
    "taskBkgColor",
    "taskTextColor",
    "taskTextLightColor",
    "taskTextDarkColor",
    "taskTextOutsideColor",
    "taskTextClickableColor",
    "activeTaskBorderColor",
    "activeTaskBkgColor",
    "gridColor",
    "doneTaskBkgColor",
    "doneTaskBorderColor",
    "critBorderColor",
    "critBkgColor",
    "todayLineColor",
    "vertLineColor",
  ],
  pie: [
    ...Array.from({ length: 12 }, (_, i) => `pie${i + 1}`),
    "pieTitleTextColor",
    "pieSectionTextColor",
    "pieLegendTextColor",
    "pieStrokeColor",
    "pieOuterStrokeColor",
  ],
  scale: [
    ...Array.from({ length: 12 }, (_, i) => `cScale${i}`),
    ...Array.from({ length: 12 }, (_, i) => `cScaleInv${i}`),
    ...Array.from({ length: 12 }, (_, i) => `cScalePeer${i}`),
    ...Array.from({ length: 12 }, (_, i) => `cScaleLabel${i}`),
    "scaleLabelColor",
  ],
  journey: Array.from({ length: 8 }, (_, i) => `fillType${i}`),
  quadrant: [
    "quadrant1Fill",
    "quadrant2Fill",
    "quadrant3Fill",
    "quadrant4Fill",
    "quadrant1TextFill",
    "quadrant2TextFill",
    "quadrant3TextFill",
    "quadrant4TextFill",
    "quadrantPointFill",
    "quadrantPointTextFill",
    "quadrantXAxisTextFill",
    "quadrantYAxisTextFill",
    "quadrantInternalBorderStrokeFill",
    "quadrantExternalBorderStrokeFill",
    "quadrantTitleFill",
  ],
  architecture: ["archEdgeColor", "archEdgeArrowColor", "archGroupBorderColor"],
  c4: ["personBkg", "personBorder"],
  venn: [
    ...Array.from({ length: 8 }, (_, i) => `venn${i + 1}`),
    "vennTitleTextColor",
    "vennSetTextColor",
  ],
} as const;

const NESTED_VARIABLES = {
  xyChart: [
    "backgroundColor",
    "titleColor",
    "dataLabelColor",
    "legendTextColor",
    "xAxisTitleColor",
    "xAxisLabelColor",
    "xAxisTickColor",
    "xAxisLineColor",
    "yAxisTitleColor",
    "yAxisLabelColor",
    "yAxisTickColor",
    "yAxisLineColor",
  ],
  packet: [
    "startByteColor",
    "endByteColor",
    "labelColor",
    "titleColor",
    "blockStrokeColor",
    "blockFillColor",
  ],
  radar: ["axisColor", "graticuleColor"],
  wardley: [
    "backgroundColor",
    "axisColor",
    "axisTextColor",
    "gridColor",
    "componentFill",
    "componentStroke",
    "componentLabelColor",
    "linkStroke",
    "evolutionStroke",
    "annotationStroke",
    "annotationTextColor",
    "annotationFill",
  ],
} as const;

const rgb = (value: unknown): RgbColor => {
  expect(typeof value).toBe("string");
  expect(mustString(value)).toMatch(HEX);
  return must(parseCssColor(mustString(value)), `color ${String(value)}`);
};

const ratio = (vars: Record<string, unknown>, a: string, b: string): number =>
  contrastRatio(rgb(vars[a]), rgb(vars[b]));

describe("buildMermaidThemeVariables", () => {
  test("sets every documented variable of every family as an opaque hex colour", () => {
    const spec = must(
      buildMermaidThemeVariables(PLANNOTATOR_DARK, "dark"),
      "dark theme spec"
    );
    const vars = spec.themeVariables;
    for (const [family, names] of Object.entries(DOCUMENTED_VARIABLES)) {
      for (const name of names) {
        expect(vars[name], `${family}.${name}`).toMatch(HEX);
      }
    }
    for (const [family, names] of Object.entries(NESTED_VARIABLES)) {
      const nested = requireRecord(vars[family]);
      expect(nested, family).toBeObject();
      for (const name of names) {
        expect(nested[name], `${family}.${name}`).toMatch(HEX);
      }
    }
    expect(
      stringField(requireRecord(vars.xyChart), "plotColorPalette").split(",")
    ).toHaveLength(12);
    expect(vars.darkMode).toBe(true);
    // Nothing handed to Mermaid may still be in a syntax its colour library cannot read.
    const flat = JSON.stringify(vars);
    expect(flat).not.toContain("oklch(");
    expect(flat).not.toContain("var(");
  });

  test("base theme follows the resolved mode; the font follows the sans token", () => {
    const dark = must(
      buildMermaidThemeVariables(PLANNOTATOR_DARK, "dark"),
      "dark spec"
    );
    const light = must(
      buildMermaidThemeVariables(PLANNOTATOR_LIGHT, "light"),
      "light spec"
    );
    expect(dark.theme).toBe("dark");
    expect(light.theme).toBe("default");
    expect(light.themeVariables.darkMode).toBe(false);
    expect(dark.themeVariables.fontFamily).toBe(PLANNOTATOR_DARK["font-sans"]);
    expect("fontFamily" in light.themeVariables).toBe(false);
    // Node fill is the card token, not a fixed slate, in both modes.
    expect(dark.themeVariables.nodeBkg).toBe(
      toHex(must(parseCssColor(PLANNOTATOR_DARK.card), "card color"))
    );
    expect(dark.themeVariables.nodeBkg).not.toBe(
      stringField(requireRecord(MERMAID_CONFIG.themeVariables), "mainBkg")
    );
    expect(light.themeVariables.nodeBkg).toBe("#ffffff");
  });

  test("falls back to the static config when the tokens are absent or unusable", () => {
    expect(buildMermaidThemeVariables(undefined, "dark")).toBeNull();
    expect(buildMermaidThemeVariables({}, "dark")).toBeNull();
    expect(
      buildMermaidThemeVariables({ foreground: "#fff" }, "dark")
    ).toBeNull();
    expect(
      buildMermaidThemeVariables(
        { background: "var(--x)", foreground: "#fff" },
        "dark"
      )
    ).toBeNull();
    // Identity, not a copy: the fallback IS the pinned static config.
    expect(buildMermaidConfig(null)).toBe(MERMAID_CONFIG);
    const dynamic = buildMermaidConfig(
      buildMermaidThemeVariables(PLANNOTATOR_DARK, "dark")
    );
    expect(dynamic.securityLevel).toBe("strict");
    expect(dynamic.startOnLoad).toBe(false);
    expect(dynamic.flowchart).toEqual(MERMAID_CONFIG.flowchart);
    expect(MERMAID_CONFIG.theme).toBe("dark");
  });

  test("the two required tokens are enough; the rest are derived", () => {
    const spec = must(
      buildMermaidThemeVariables(
        { background: "#ffffff", foreground: "#111111" },
        "light"
      ),
      "light spec"
    );
    expect(spec.themeVariables.nodeBkg).toBe("#ffffff");
    expect(
      ratio(spec.themeVariables, "primaryTextColor", "nodeBkg")
    ).toBeGreaterThanOrEqual(MERMAID_TEXT_CONTRAST_MIN);
    expect(
      ratio(spec.themeVariables, "lineColor", "background")
    ).toBeGreaterThanOrEqual(MERMAID_LINE_CONTRAST_MIN);
  });

  test("an alpha muted-foreground is composited, never passed through with alpha", () => {
    const spec = must(
      buildMermaidThemeVariables(
        {
          background: "#000000",
          foreground: "#ffffff",
          "muted-foreground": "#ffffff99",
        },
        "dark"
      ),
      "dark spec"
    );
    expect(spec.themeVariables.lineColor).toMatch(HEX);
    // #ffffff99 over black is #999999, a neutral grey; the guard may lift it
    // toward the foreground but never re-introduces alpha or a hue.
    const c = must(
      parseCssColor(mustString(spec.themeVariables.lineColor)),
      "lineColor"
    );
    expect(c.r).toBeCloseTo(c.g, 2);
    expect(c.g).toBeCloseTo(c.b, 2);
    expect(c.r).toBeGreaterThanOrEqual(0x99 / 255 - 0.01);
  });
});

describe("contrast guard", () => {
  test("repairs a failing pair by the smallest step toward the ink, and leaves a passing pair alone", () => {
    const white = must(parseCssColor("#ffffff"), "white");
    const black = must(parseCssColor("#000000"), "black");
    const grey = must(parseCssColor("#cccccc"), "grey");
    const untouched = ensureContrast(black, white, 4.5, [black, white]);
    expect(untouched).toEqual({ ...black, a: 1 });
    const repaired = ensureContrast(grey, white, 4.5, [black, white]);
    const r = contrastRatio(repaired, white);
    expect(r).toBeGreaterThanOrEqual(4.5);
    // Smallest step: not slammed all the way to the ink.
    expect(r).toBeLessThan(6);
    // First ink cannot reach the ratio (white on white): falls through to the second.
    const flipped = ensureContrast(grey, white, 4.5, [white, black]);
    expect(contrastRatio(flipped, white)).toBeGreaterThanOrEqual(4.5);
  });

  test("a palette whose muted-foreground hugs the background still draws readable edges and labels", () => {
    const tokens: MermaidThemeTokens = {
      background: "#202020",
      foreground: "#e0e0e0",
      card: "#242424",
      // deliberately unreadable on the card
      "card-foreground": "#2a2a2a",
      // deliberately invisible on the page
      "muted-foreground": "#303030",
      border: "#212121",
    };
    const vars = must(
      buildMermaidThemeVariables(tokens, "dark"),
      "dark spec"
    ).themeVariables;
    expect(ratio(vars, "lineColor", "background")).toBeGreaterThanOrEqual(
      MERMAID_LINE_CONTRAST_MIN
    );
    expect(ratio(vars, "primaryTextColor", "nodeBkg")).toBeGreaterThanOrEqual(
      MERMAID_TEXT_CONTRAST_MIN
    );
    expect(ratio(vars, "nodeBorder", "background")).toBeGreaterThanOrEqual(1.5);
  });

  const TEXT_PAIRS: [string, string][] = [
    ["primaryTextColor", "nodeBkg"],
    ["nodeTextColor", "nodeBkg"],
    ["textColor", "background"],
    ["titleColor", "background"],
    ["actorTextColor", "actorBkg"],
    ["signalTextColor", "background"],
    ["labelTextColor", "labelBoxBkgColor"],
    ["loopTextColor", "labelBoxBkgColor"],
    ["noteTextColor", "noteBkgColor"],
    ["sequenceNumberColor", "lineColor"],
    ["stateLabelColor", "stateBkg"],
    ["transitionLabelColor", "background"],
    ["classText", "nodeBkg"],
    ["requirementTextColor", "requirementBackground"],
    ["relationLabelColor", "relationLabelBackground"],
    ["commitLabelColor", "commitLabelBackground"],
    ["tagLabelColor", "tagLabelBackground"],
    ["taskTextColor", "taskBkgColor"],
    ["taskTextOutsideColor", "background"],
    ["pieLegendTextColor", "background"],
    ["pieTitleTextColor", "background"],
    ["pieSectionTextColor", "pie1"],
    ["errorTextColor", "errorBkgColor"],
    ["quadrant1TextFill", "quadrant1Fill"],
    ["quadrant2TextFill", "quadrant2Fill"],
    ...Array.from(
      { length: 12 },
      (_, i) => [`cScaleLabel${i}`, `cScale${i}`] as [string, string]
    ),
    ...Array.from(
      { length: 8 },
      (_, i) => [`gitBranchLabel${i}`, `git${i}`] as [string, string]
    ),
  ];
  const LINE_PAIRS: [string, string][] = [
    ["lineColor", "background"],
    ["arrowheadColor", "background"],
    ["defaultLinkColor", "background"],
    ["signalColor", "background"],
    ["actorLineColor", "background"],
    ["transitionColor", "background"],
    ["relationColor", "background"],
    ["activeTaskBorderColor", "background"],
    ["todayLineColor", "background"],
    ["critBorderColor", "background"],
    ...Array.from(
      { length: 8 },
      (_, i) => [`git${i}`, "background"] as [string, string]
    ),
  ];

  for (const file of themeFiles) {
    const css = readFileSync(nodePath.join(themesDir, file), "utf-8");
    const id = file.replace(/\.css$/u, "");
    for (const mode of ["dark", "light"] as MermaidThemeMode[]) {
      const selector = mode === "dark" ? `.theme-${id}` : `.theme-${id}.light`;
      const tokens = tokensFromCss(css, selector);
      test(`${id} / ${mode}: every text pair >= ${MERMAID_TEXT_CONTRAST_MIN}:1, every line pair >= ${MERMAID_LINE_CONTRAST_MIN}:1`, () => {
        expect(tokens, `${selector} block in ${file}`).toBeDefined();
        const spec = must(
          buildMermaidThemeVariables(tokens, mode),
          `${id}/${mode} spec`
        );
        const vars = spec.themeVariables;
        const failures: string[] = [];
        for (const [text, fill] of TEXT_PAIRS) {
          const r = ratio(vars, text, fill);
          if (r < MERMAID_TEXT_CONTRAST_MIN) {
            failures.push(`${text} on ${fill}: ${r.toFixed(2)}`);
          }
        }
        for (const [stroke, canvas] of LINE_PAIRS) {
          const r = ratio(vars, stroke, canvas);
          if (r < MERMAID_LINE_CONTRAST_MIN) {
            failures.push(`${stroke} vs ${canvas}: ${r.toFixed(2)}`);
          }
        }
        expect(failures).toEqual([]);
        // The categorical scale is twelve distinct fills.
        const scale = new Set(
          Array.from({ length: 12 }, (_, i) => vars[`cScale${i}`])
        );
        expect(scale.size).toBe(12);
      });
    }
  }
});

const fakeRuntime = () => {
  const calls: unknown[] = [];
  return {
    calls,
    initialize: (config: unknown) => {
      calls.push(config);
    },
  };
};

describe("applyMermaidTheme", () => {
  test("without theme tokens it never re-initializes a fresh runtime (host fallback contract)", () => {
    __resetMermaidThemeForTests();
    try {
      const runtime = fakeRuntime();
      // No tokens are defined in this process (no DOM, or a DOM without theme.css).
      expect(
        applyMermaidTheme(runtime, mermaidThemeKey("plannotator", "dark"))
      ).toBe("static");
      expect(
        applyMermaidTheme(runtime, mermaidThemeKey("plannotator", "dark"))
      ).toBe("unchanged");
      expect(
        applyMermaidTheme(runtime, mermaidThemeKey("github", "light"))
      ).toBe("static");
      expect(runtime.calls).toEqual([]);
    } finally {
      __resetMermaidThemeForTests();
    }
  });

  test("a new runtime object is themed afresh even under the same key", () => {
    __resetMermaidThemeForTests();
    try {
      const first = fakeRuntime();
      const second = fakeRuntime();
      const key = mermaidThemeKey("plannotator", "dark");
      expect(applyMermaidTheme(first, key)).toBe("static");
      expect(applyMermaidTheme(second, key)).toBe("static");
      expect(applyMermaidTheme(second, key)).toBe("unchanged");
    } finally {
      __resetMermaidThemeForTests();
    }
  });
});

/**
 * Fill / label fingerprint: every variable the mapping produces EXCEPT the
 * two shadow keys, at amount 0 against the shipped 70. The shadow is a
 * paint-time filter; if a change to it ever moved a fill or a label colour,
 * this is what catches it.
 */
const fingerprint = (vars: Record<string, unknown>) =>
  Object.entries(vars)
    .filter(([k]) => k !== "dropShadow" && k !== "nodeShadow")
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .toSorted()
    .join("\n");

/** The `rgba(r, g, b, a)` inside a `drop-shadow(x y blur rgba(...))`. */
const shadowColor = (filter: string): { color: RgbColor; alpha: number } => {
  const m =
    /rgba\((?<part1>\d+),\s*(?<part2>\d+),\s*(?<part3>\d+),\s*(?<part4>[\d.]+)\)/u.exec(
      filter
    );
  if (!m) {
    throw new Error(`no rgba in ${filter}`);
  }
  return {
    color: {
      r: Number(m[1]) / 255,
      g: Number(m[2]) / 255,
      b: Number(m[3]) / 255,
      a: 1,
    },
    alpha: Number(m[4]),
  };
};

/**
 * Node drop shadow (the `dropShadow` theme variable).
 *
 * What regresses if these fail:
 * - the shipped look changes: Mermaid 12's neo shadow comes back at full
 *   strength (the grey halo), or disappears entirely;
 * - the shadow is derived in the wrong polarity, which on a dark page paints a
 *   black shadow on a near-black ground — a valid filter that renders nothing,
 *   the exact bug the lab found;
 * - a shadow amount stops reaching the runtime because the cache key ignores
 *   it, so the setting silently does nothing until the palette changes;
 * - the shadow leaks into a fill or a label colour (it is a paint-time filter
 *   and must touch nothing else).
 */
describe("node shadow", () => {
  test("the setting scale and the mapping amount are the same number", () => {
    expect(DEFAULT_DIAGRAM_SHADOW / 100).toBe(DEFAULT_MERMAID_SHADOW_AMOUNT);
    expect(DIAGRAM_SHADOW_OPTIONS).toContain(DEFAULT_DIAGRAM_SHADOW);
  });

  test("amount 1 reproduces Mermaid 12 own geometry, 0.7 is the shipped toning", () => {
    const ground = parseCssColor("#111318");
    expect(buildMermaidShadow(ground, 1)).toStartWith(
      "drop-shadow(1px 2px 2px "
    );
    expect(buildMermaidShadow(ground, 0.7)).toStartWith(
      "drop-shadow(0.79px 1.58px 1.58px "
    );
    expect(buildMermaidShadow(ground, 0)).toBe(false);
    // Out of range is clamped, not trusted.
    expect(buildMermaidShadow(ground, 4)).toBe(buildMermaidShadow(ground, 1));
    expect(buildMermaidShadow(ground, -1)).toBe(false);
  });

  test("a ground the palette could not produce falls back to Mermaid own colour", () => {
    expect(buildMermaidShadow(undefined, 0.7)).toContain(
      "rgba(185, 185, 185, 1)"
    );
  });

  test("amount 0 publishes no shadow at all, including the state dots", () => {
    const spec = must(
      buildMermaidThemeVariables(PLANNOTATOR_DARK, "dark", {
        shadowAmount: 0,
      }),
      "dark spec"
    );
    expect(spec.themeVariables.dropShadow).toBe(false);
    expect(spec.themeVariables.nodeShadow).toBe(false);
    expect(spec.shadowAmount).toBe(0);
  });

  test("the shadow touches nothing but the shadow", () => {
    for (const [tokens, mode] of [
      [PLANNOTATOR_DARK, "dark"],
      [PLANNOTATOR_LIGHT, "light"],
    ] as [MermaidThemeTokens, MermaidThemeMode][]) {
      const off = must(
        buildMermaidThemeVariables(tokens, mode, {
          shadowAmount: 0,
        }),
        "off spec"
      ).themeVariables;
      const on = must(
        buildMermaidThemeVariables(tokens, mode),
        "on spec"
      ).themeVariables;
      expect(fingerprint(on)).toBe(fingerprint(off));
    }
  });

  test("the cache key carries the amount, and the default key is the old (palette, mode) key", () => {
    expect(mermaidThemeKey("plannotator", "dark")).toBe("dark:plannotator");
    expect(
      mermaidThemeKey("plannotator", "dark", DEFAULT_MERMAID_SHADOW_AMOUNT)
    ).toBe("dark:plannotator");
    expect(mermaidThemeKey("plannotator", "dark", 0)).not.toBe(
      "dark:plannotator"
    );
    expect(mermaidThemeKey("plannotator", "dark", 0)).not.toBe(
      mermaidThemeKey("plannotator", "dark", 0.4)
    );
    expect(
      shadowAmountFromKey(mermaidThemeKey("plannotator", "dark", 0.4))
    ).toBe(0.4);
    expect(shadowAmountFromKey(mermaidThemeKey("plannotator", "dark"))).toBe(
      DEFAULT_MERMAID_SHADOW_AMOUNT
    );
    // A palette id is never mistaken for an amount.
    expect(shadowAmountFromKey("light:one-light")).toBe(
      DEFAULT_MERMAID_SHADOW_AMOUNT
    );
  });

  /** Every shipped palette, both modes: a shadow at the default, in the direction that reads. */
  for (const file of themeFiles) {
    const css = readFileSync(nodePath.join(themesDir, file), "utf-8");
    const id = file.replace(/\.css$/u, "");
    for (const mode of ["dark", "light"] as MermaidThemeMode[]) {
      const selector = mode === "dark" ? `.theme-${id}` : `.theme-${id}.light`;
      const tokens = tokensFromCss(css, selector);
      test(`${id} / ${mode}: a default shadow that differs from the ground in the readable direction`, () => {
        const resolvedTokens = must(tokens, `${selector} block in ${file}`);
        const spec = must(
          buildMermaidThemeVariables(resolvedTokens, mode),
          `${id}/${mode} spec`
        );
        expect(spec.shadowAmount).toBe(DEFAULT_MERMAID_SHADOW_AMOUNT);
        const filter = spec.themeVariables.dropShadow;
        expect(typeof filter).toBe("string");
        expect(mustString(filter)).toStartWith(
          "drop-shadow(0.79px 1.58px 1.58px "
        );
        const ground = compositeOver(
          must(parseCssColor(resolvedTokens.background), "background"),
          {
            r: 1,
            g: 1,
            b: 1,
            a: 1,
          }
        );
        const { color, alpha } = shadowColor(mustString(filter));
        const groundL = relativeLuminance(ground);
        if (isDarkBackground(ground)) {
          // A shadow on a dark page LIFTS: darker than the ground is invisible.
          expect(relativeLuminance(color)).toBeGreaterThan(groundL);
          expect(alpha).toBeCloseTo(0.684, 3);
        } else {
          expect(relativeLuminance(color)).toBeLessThan(groundL);
          expect(alpha).toBeCloseTo(0.46, 3);
        }
        // Never Mermaid's fixed grey: the tint comes from the palette.
        expect(mustString(filter)).not.toContain("185, 185, 185");
        // Fills and labels are identical with the shadow off: paint only.
        const off = must(
          buildMermaidThemeVariables(resolvedTokens, mode, {
            shadowAmount: 0,
          }),
          "off spec"
        ).themeVariables;
        expect(fingerprint(spec.themeVariables)).toBe(fingerprint(off));
      });
    }
  }
});
