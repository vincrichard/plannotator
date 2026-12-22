/**
 * @deprecated Use the new utility modules instead:
 *   - formatDate, formatBytes → src/utils/format.ts
 *   - slugify → src/utils/format.ts
 *   - parseJSON → src/utils/parser.ts
 *
 * This file is scheduled for removal in v2.0.
 */

export const formatDate = (date: Date): string =>
  date.toISOString().split("T")[0] ?? "";

export const formatBytes = (bytes: number): string => {
  if (bytes === 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / 1024 ** i).toFixed(1)} ${units[i]}`;
};

export const slugify = (text: string): string =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/(?:^-|-$)/gu, "");

export const parseJSON = (input: string): unknown => {
  try {
    const value: unknown = JSON.parse(input);
    return value;
  } catch {
    return null;
  }
};

export const capitalize = (text: string): string =>
  text.charAt(0).toUpperCase() + text.slice(1);

export const truncate = (text: string, maxLength: number): string => {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, maxLength - 3)}...`;
};
