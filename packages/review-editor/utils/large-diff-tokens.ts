import type { FileDiffMetadata } from "@pierre/diffs";

import { MAX_HIGHLIGHT_LINES } from "./highlight-worker";
import { requireInstance } from "./values";

// Pierre emits one data-char span for a whole plain-text line. Give visible
// identifiers their own hit targets so Cmd-click doesn't search for the entire
// line. Keep the original word-diff spans, offsets and text selection intact.
export const decorateLargeDiffTokens = (
  host: HTMLElement,
  diff: FileDiffMetadata
) => {
  if (
    Math.max(diff.additionLines.length, diff.deletionLines.length) <=
    MAX_HIGHLIGHT_LINES
  ) {
    return;
  }
  const root = host.shadowRoot;
  if (!root) {
    return;
  }
  for (const line of root.querySelectorAll<HTMLElement>(
    '[data-line] > [data-char="0"]:only-child'
  )) {
    const text = line.textContent ?? "";
    if (text.length > 1000 || !text || /^[\w$]+$/u.test(text)) {
      continue;
    }
    delete line.dataset.char;
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    const parts: Text[] = [];
    while (walker.nextNode()) {
      parts.push(requireInstance(walker.currentNode, Text));
    }
    let offset = 0;
    for (const node of parts) {
      const value = node.data;
      let start = 0;
      const fragment = document.createDocumentFragment();
      for (const match of value.matchAll(/[A-Za-z_$][\w$]*/gu)) {
        const token = document.createElement("span");
        token.dataset.char = String(offset + match.index);
        token.textContent = match.at(0) ?? "";
        fragment.append(value.slice(start, match.index), token);
        start = match.index + match[0].length;
      }
      if (start > 0) {
        node.replaceWith(fragment, value.slice(start));
      }
      offset += value.length;
    }
  }
};
