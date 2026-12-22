import { hasText } from "../utils/values";

const GRAPHVIZ_LANGUAGES = new Set(["dot", "graphviz", "gv"]);

const getFenceLanguage = (language?: string): string | undefined =>
  language?.trim().split(/\s+/u, 1)[0]?.toLowerCase();

export const isMermaidLanguage = (language?: string): boolean =>
  getFenceLanguage(language) === "mermaid";

export const isGraphvizLanguage = (language?: string): boolean => {
  const normalizedLanguage = getFenceLanguage(language);
  return hasText(normalizedLanguage)
    ? GRAPHVIZ_LANGUAGES.has(normalizedLanguage)
    : false;
};
