import { hasText } from "./values";

export const decodeAnchorHash = (hash: string): string | null => {
  const raw = hash.replace(/^#/u, "").split("?")[0]?.trim();
  if (!hasText(raw)) {
    return null;
  }

  try {
    const decoded = decodeURIComponent(raw).trim();
    return decoded || null;
  } catch {
    return raw;
  }
};
