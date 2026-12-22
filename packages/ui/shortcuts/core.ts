import { isMac } from "../utils/platform";
import { decimalPrefix, hasText } from "../utils/values";

export type ShortcutPlatform = "mac" | "non-mac" | "cross-platform";

export interface ShortcutDefinition {
  description: string;
  /** Alternative bindings for the same action, shown as “or” in the shortcuts UI. */
  bindings: string[];
  section: string;
  hint?: string;
  preventDefault?: boolean;
  /** Stable help-menu ordering within a section, without relying on object key order. */
  displayOrder?: number;
}

export interface ShortcutScopeDefinition<TAction extends string = string> {
  id: string;
  title: string;
  shortcuts: Record<TAction, ShortcutDefinition>;
}

export interface ShortcutEntry extends ShortcutDefinition {
  scopeId: string;
  scopeTitle: string;
  actionId: string;
}

export interface ShortcutSection {
  title: string;
  shortcuts: ShortcutEntry[];
}

export type ShortcutRegistry = readonly ShortcutScopeDefinition[];

export interface ShortcutSurface {
  slug: string;
  title: string;
  description: string;
  registry: ShortcutRegistry;
}

const NAMED_TOKENS = new Set([
  "Mod",
  "Shift",
  "Alt",
  "Enter",
  "Escape",
  "Tab",
  "Space",
  "Backspace",
  "Delete",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "A-Z",
  "1-0",
  "hold",
  // Punctuation keys used as shortcut targets. Add new ones as needed; we
  // whitelist explicitly so typos like `Cmd` instead of `Mod` keep failing
  // validation.
  "-",
  ".",
  "/",
  "[",
  "]",
  "{",
  "}",
  "?",
  "$",
]);

for (let n = 1; n <= 12; n += 1) {
  NAMED_TOKENS.add(`F${n}`);
}

const MODIFIER_TOKENS = new Set(["Mod", "Shift", "Alt"]);
const SHIFTED_LITERAL_TOKENS = new Set(["{", "}", "?", "$"]);
type ShortcutKeyEvent = Pick<
  KeyboardEvent,
  "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey"
>;

export const defineShortcutScope = <TAction extends string>(
  scope: ShortcutScopeDefinition<TAction>
): ShortcutScopeDefinition<TAction> => scope;

const isSingleLetter = (token: string): boolean => /^[A-Z]$/u.test(token);

const isSingleDigit = (token: string): boolean => /^[0-9]$/u.test(token);

const getBindingTokens = (binding: string): string[] =>
  binding
    .trim()
    .split(/[+\s]+/u)
    .filter(Boolean);

const getBindingGroups = (binding: string): string[][] =>
  binding
    .trim()
    .split(/\s+/u)
    .filter(Boolean)
    .map((group) => group.split("+").filter(Boolean));

/**
 * Parse a double-tap binding like `"Alt Alt"` and return the key name.
 * Returns null for non-double-tap bindings.
 */
export const parseDoubleTapBinding = (binding: string): string | null => {
  const groups = getBindingGroups(binding);
  const [first] = groups;
  const [, second] = groups;
  if (groups.length !== 2 || !first || !second) {
    return null;
  }
  if (first.length !== 1 || second.length !== 1) {
    return null;
  }
  const [firstKey] = first;
  const [secondKey] = second;
  if (firstKey === undefined || firstKey !== secondKey) {
    return null;
  }
  if (secondKey === "hold") {
    return null;
  }
  return firstKey;
};

/**
 * Check if a KeyboardEvent matches a named key token (for sequential/stateful matching).
 * Unlike `matchesShortcutBinding`, this matches a single key identity without modifier checks.
 */
export const matchesKeyName = (
  event: ShortcutKeyEvent,
  keyName: string
): boolean => {
  if (keyName === "Alt") {
    return event.key === "Alt";
  }
  if (keyName === "Shift") {
    return event.key === "Shift";
  }
  if (keyName === "Mod") {
    return event.key === "Meta" || event.key === "Control";
  }
  return matchesKeyToken(event, keyName);
};

const isNormalizedToken = (token: string): boolean =>
  NAMED_TOKENS.has(token) || isSingleLetter(token) || isSingleDigit(token);

const normalizeShortcutEntry = (
  scope: ShortcutScopeDefinition,
  actionId: string,
  shortcut: ShortcutDefinition
): ShortcutEntry => ({
  ...shortcut,
  scopeId: scope.id,
  scopeTitle: scope.title,
  actionId,
});

export const listScopeShortcuts = (
  scope: ShortcutScopeDefinition,
  options?: { actionIds?: readonly string[] }
): ShortcutEntry[] => {
  const allowedActionIds = options?.actionIds
    ? new Set(options.actionIds)
    : null;
  const shortcuts: ShortcutEntry[] = [];

  for (const [actionId, shortcut] of Object.entries(scope.shortcuts)) {
    if (allowedActionIds && !allowedActionIds.has(actionId)) {
      continue;
    }

    shortcuts.push(normalizeShortcutEntry(scope, actionId, shortcut));
  }

  return shortcuts;
};

export const validateShortcutRegistry = (
  registry: ShortcutRegistry
): string[] => {
  const errors: string[] = [];
  const scopeIds = new Set<string>();

  for (const scope of registry) {
    if (scopeIds.has(scope.id)) {
      errors.push(`Duplicate shortcut scope id: ${scope.id}`);
    }
    scopeIds.add(scope.id);

    for (const [actionId, shortcut] of Object.entries(scope.shortcuts)) {
      const id = `${scope.id}.${actionId}`;

      if (!shortcut.section.trim()) {
        errors.push(`Shortcut ${id} is missing a section.`);
      }

      if (!shortcut.description.trim()) {
        errors.push(`Shortcut ${id} is missing a description.`);
      }

      if (shortcut.bindings.length === 0) {
        errors.push(`Shortcut ${id} must define at least one binding.`);
      }

      for (const binding of shortcut.bindings) {
        if (!binding.trim()) {
          errors.push(`Shortcut ${id} contains an empty binding.`);
          continue;
        }

        for (const token of getBindingTokens(binding)) {
          if (!isNormalizedToken(token)) {
            errors.push(
              `Shortcut ${id} uses non-normalized token \`${token}\` in binding \`${binding}\`.`
            );
          }
        }
      }
    }
  }

  return errors;
};

export const createShortcutRegistry = <TRegistry extends ShortcutRegistry>(
  registry: TRegistry
): TRegistry => {
  const errors = validateShortcutRegistry(registry);
  if (errors.length > 0) {
    throw new Error(`Invalid shortcut registry:\n- ${errors.join("\n- ")}`);
  }
  return registry;
};

export const mergeShortcutRegistries = (
  ...registries: ShortcutRegistry[]
): ShortcutRegistry => createShortcutRegistry(registries.flat());

export const getShortcutScope = (
  registry: ShortcutRegistry,
  scopeId: string
): ShortcutScopeDefinition | undefined =>
  registry.find((scope) => scope.id === scopeId);

export const getShortcut = (
  registry: ShortcutRegistry,
  scopeId: string,
  actionId: string
): ShortcutEntry | undefined => {
  const scope = getShortcutScope(registry, scopeId);
  const shortcut = scope?.shortcuts[actionId];
  return scope && shortcut
    ? normalizeShortcutEntry(scope, actionId, shortcut)
    : undefined;
};

export const listRegistryShortcuts = (
  registry: ShortcutRegistry
): ShortcutEntry[] => {
  const shortcuts: ShortcutEntry[] = [];

  for (const scope of registry) {
    shortcuts.push(...listScopeShortcuts(scope));
  }

  return shortcuts;
};

export const listShortcutSections = (
  shortcuts: readonly ShortcutEntry[]
): ShortcutSection[] => {
  const sections = new Map<string, ShortcutEntry[]>();

  for (const shortcut of shortcuts) {
    const existing = sections.get(shortcut.section);
    if (existing) {
      existing.push(shortcut);
    } else {
      sections.set(shortcut.section, [shortcut]);
    }
  }

  return [...sections.entries()].map(([title, sectionShortcuts]) => ({
    title,
    shortcuts: sectionShortcuts.toSorted(
      (a, b) =>
        (a.displayOrder ?? 0) - (b.displayOrder ?? 0) ||
        a.description.localeCompare(b.description)
    ),
  }));
};

export const listRegistryShortcutSections = (
  registry: ShortcutRegistry
): ShortcutSection[] => listShortcutSections(listRegistryShortcuts(registry));

export const getShortcutPlatform = (): Exclude<
  ShortcutPlatform,
  "cross-platform"
> => (isMac ? "mac" : "non-mac");

const formatKeycapToken = (
  token: string,
  platform: Exclude<ShortcutPlatform, "cross-platform">
): string => {
  if (platform === "mac") {
    if (token === "Mod") {
      return "⌘";
    }
    if (token === "Alt") {
      return "⌥";
    }
    if (token === "Shift") {
      return "⇧";
    }
    if (token === "Enter") {
      return "⏎";
    }
    if (token === "Escape") {
      return "Esc";
    }
  }

  if (platform === "non-mac") {
    if (token === "Mod") {
      return "Ctrl";
    }
    if (token === "Enter") {
      return "↵";
    }
    if (token === "Escape") {
      return "Esc";
    }
  }

  return token;
};

const formatTextToken = (token: string, platform: ShortcutPlatform): string => {
  if (token === "Mod") {
    if (platform === "mac") {
      return "Cmd";
    }
    if (platform === "non-mac") {
      return "Ctrl";
    }
    return "Cmd/Ctrl";
  }

  if (token === "Alt") {
    return platform === "mac" ? "Option" : "Alt";
  }

  if (token === "Escape") {
    return "Escape";
  }
  if (token === "hold") {
    return "hold";
  }
  return token;
};

export const formatShortcutBindingTokens = (
  binding: string,
  platform: Exclude<ShortcutPlatform, "cross-platform"> = getShortcutPlatform()
): string[] => {
  const doubleTapKey = parseDoubleTapBinding(binding);
  if (hasText(doubleTapKey)) {
    return [formatKeycapToken(doubleTapKey, platform), "×2"];
  }

  return getBindingTokens(binding).map((token) =>
    formatKeycapToken(token, platform)
  );
};

export const formatShortcutBindingText = (
  binding: string,
  platform: ShortcutPlatform = "cross-platform"
): string => {
  const groups = getBindingGroups(binding);
  const [first] = groups;
  const [, second] = groups;

  if (
    groups.length === 2 &&
    first?.length === 1 &&
    first[0] !== undefined &&
    second?.length === 1 &&
    second[0] === "hold"
  ) {
    return `Hold ${formatTextToken(first[0], platform)}`;
  }

  const doubleTapKey = parseDoubleTapBinding(binding);
  if (hasText(doubleTapKey)) {
    return `Double-tap ${formatTextToken(doubleTapKey, platform)}`;
  }

  return groups
    .map((group) =>
      group.map((token) => formatTextToken(token, platform)).join("+")
    )
    .join(" then ");
};

export const formatShortcutBindingsText = (
  bindings: string[],
  platform: ShortcutPlatform = "cross-platform"
): string =>
  bindings
    .map((binding) => formatShortcutBindingText(binding, platform))
    .join(" or ");

const getDigitCode = (event: ShortcutKeyEvent): string | null => {
  const code = typeof event.code === "string" ? event.code : "";
  const match = /^Digit(?<part1>[0-9])$/u.exec(code);
  return match?.[1] ?? null;
};

export const getShortcutDigit = (event: ShortcutKeyEvent): number | null => {
  const parsed = decimalPrefix(event.key);
  if (!Number.isNaN(parsed)) {
    return parsed;
  }

  const digitCode = getDigitCode(event);
  return digitCode === null ? null : Number(digitCode);
};

const matchesKeyToken = (event: ShortcutKeyEvent, token: string): boolean => {
  const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
  const shortcutDigit = getShortcutDigit(event);

  // Shift+Minus produces '_' on common keyboards.
  if (token === "-") {
    return event.key === "-" || (event.shiftKey && event.key === "_");
  }

  if (token === "Space") {
    return (
      event.key === " " || event.key === "Spacebar" || event.code === "Space"
    );
  }

  if (token === "A-Z") {
    return /^[A-Z]$/u.test(key);
  }

  if (token === "1-0") {
    return /^[0-9]$/u.test(key) || shortcutDigit !== null;
  }

  if (isSingleLetter(token)) {
    return key === token;
  }

  if (isSingleDigit(token)) {
    return key === token || String(shortcutDigit ?? "") === token;
  }

  return key === token;
};

/**
 * Match a keyboard event against one normalized, single-press binding.
 *
 * Sequential and hold bindings deliberately return false; their timing
 * semantics are handled by the shortcut runtime's dedicated paths.
 */
export const matchesShortcutBinding = (
  event: ShortcutKeyEvent,
  binding: string
): boolean => {
  if (binding.includes(" ") || binding.includes("hold")) {
    return false;
  }

  const tokens = binding.split("+").filter(Boolean);
  if (tokens.length === 0) {
    return false;
  }

  const requiresMod = tokens.includes("Mod");
  const requiresShift = tokens.includes("Shift");
  const requiresAlt = tokens.includes("Alt");
  const keyTokens = tokens.filter((token) => !MODIFIER_TOKENS.has(token));
  if (keyTokens.length !== 1) {
    return false;
  }

  const [keyToken] = keyTokens;
  if (keyToken === undefined) {
    return false;
  }
  const shiftMatches =
    requiresShift === event.shiftKey ||
    (!requiresShift && keyToken === "A-Z" && event.shiftKey) ||
    (!requiresShift &&
      SHIFTED_LITERAL_TOKENS.has(keyToken) &&
      event.key === keyToken);

  if (requiresMod !== (event.metaKey || event.ctrlKey)) {
    return false;
  }
  if (!shiftMatches) {
    return false;
  }
  if (requiresAlt !== event.altKey) {
    return false;
  }

  return matchesKeyToken(event, keyToken);
};

/**
 * Match one key group from a sequential binding such as `G G`.
 *
 * The group uses the same normalized syntax as an ordinary one-press binding.
 */
export const matchesShortcutBindingGroup = (
  event: ShortcutKeyEvent,
  group: string
): boolean => matchesShortcutBinding(event, group);

export const getMatchingShortcutBindingIndex = (
  event: ShortcutKeyEvent,
  bindings: string[]
): number =>
  bindings.findIndex((binding) => matchesShortcutBinding(event, binding));
