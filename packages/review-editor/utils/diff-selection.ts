import { hasText } from "./values";

export const getLineNumberFromNode = (node: Node | null): number | null => {
  let current: Node | null = node;
  if (current?.nodeType === Node.TEXT_NODE) {
    current = current.parentNode;
  }
  while (current) {
    if (current instanceof HTMLElement) {
      const line = current.closest<HTMLElement>("[data-line]")?.dataset.line;
      if (hasText(line)) {
        const parsed = Number(line);
        return Number.isFinite(parsed) ? parsed : null;
      }
    }
    current = current.parentNode;
  }
  return null;
};

export const getSideFromNode = (
  node: Node | null
): "additions" | "deletions" => {
  let current: Node | null = node;
  if (current?.nodeType === Node.TEXT_NODE) {
    current = current.parentNode;
  }
  while (current) {
    if (current instanceof HTMLElement) {
      if (current.dataset.lineType === "change-deletion") {
        return "deletions";
      }
      if (current.dataset.lineType === "change-addition") {
        return "additions";
      }
      if (Object.hasOwn(current.dataset, "deletions")) {
        return "deletions";
      }
      if (Object.hasOwn(current.dataset, "additions")) {
        return "additions";
      }
    }
    current = current.parentNode;
  }
  return "additions";
};

export const getDiffSelection = (
  root: HTMLElement | null
): Selection | null => {
  if (!root) {
    return window.getSelection();
  }
  const containers = root.querySelectorAll("diffs-container");
  for (const container of containers) {
    const sr: (ShadowRoot & { getSelection?: () => Selection | null }) | null =
      container.shadowRoot;
    if (!sr) {
      continue;
    }
    const sel = sr.getSelection?.();
    if (sel && !sel.isCollapsed) {
      return sel;
    }
  }
  return window.getSelection();
};
