/**
 * Text utilities for the Acme API.
 * Renamed from string-utils.ts — common text manipulation functions.
 */

export const capitalize = (text: string): string => {
  if (!text) {
    return text;
  }
  return text.charAt(0).toUpperCase() + text.slice(1);
};

export const camelToKebab = (input: string): string =>
  input
    .replaceAll(/(?<lower>[a-z])(?<upper>[A-Z])/gu, "$<lower>-$<upper>")
    .toLowerCase();

export const kebabToCamel = (input: string): string =>
  input.replaceAll(/-[a-z]/gu, (match) => match.slice(1).toUpperCase());

export const truncate = (
  text: string,
  maxLength: number,
  suffix = "..."
): string => {
  if (text.length <= maxLength) {
    return text;
  }
  return text.slice(0, maxLength - suffix.length) + suffix;
};

export const pluralize = (word: string, count: number): string => {
  if (count === 1) {
    return word;
  }
  if (word.endsWith("s") || word.endsWith("x") || word.endsWith("z")) {
    return `${word}es`;
  }
  if (word.endsWith("y")) {
    return `${word.slice(0, -1)}ies`;
  }
  return `${word}s`;
};

export const escapeHtml = (text: string): string => {
  const map: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;",
  };
  return text.replaceAll(/[&<>"']/gu, (c) => map[c] ?? c);
};

export const template = (str: string, vars: Record<string, string>): string =>
  str.replaceAll(/\{\{(?<key>\w+)\}\}/gu, (_, key: string) => vars[key] ?? "");

export const wordCount = (text: string): number =>
  text
    .trim()
    .split(/\s+/u)
    .filter((w) => w.length > 0).length;

export const indent = (text: string, spaces: number): string => {
  const pad = " ".repeat(spaces);
  return text
    .split("\n")
    .map((line) => pad + line)
    .join("\n");
};
