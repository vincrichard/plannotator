/**
 * Inbox search's landing highlight: the query's words in the one message a
 * search result opened, painted with the CSS Custom Highlight API, so the
 * DOM is never changed (annotations, question cards and the reader's own
 * selection are untouched). Matching is @plannotator/core/inbox-search's, the
 * same tokens the server's index matched. Where the API is missing (an older
 * browser, the DOM tests) nothing is painted and the landing still focuses
 * and rings the message.
 */

import { inboxSearchRanges } from "@plannotator/core/inbox-search";

import { noop } from "../values";

/** The highlight's name in `CSS.highlights` (inbox.css styles `::highlight(ib-search-hit)`). */
export const SEARCH_HIGHLIGHT = "ib-search-hit";

interface HighlightRegistry {
  set: (name: string, value: Highlight) => void;
  delete: (name: string) => void;
}

const registry = (): {
  highlights: HighlightRegistry;
  Highlight: new (...ranges: Range[]) => Highlight;
} | null => {
  const {
    CSS: css,
    Highlight,
  }: {
    CSS?: { highlights?: HighlightRegistry };
    Highlight?: new (...ranges: Range[]) => Highlight;
  } = globalThis;
  if (!css?.highlights || typeof Highlight !== "function") {
    return null;
  }
  return { highlights: css.highlights, Highlight };
};

/** The ranges of `terms` in the text under `root`, skipping what `skip` matches (a message's header). */
export const searchHitRanges = (
  root: Node,
  terms: readonly string[],
  skip = "[data-fold-head], script, style, textarea"
): Range[] => {
  const out: Range[] = [];
  if (terms.length === 0) {
    return out;
  }
  const doc = root.ownerDocument ?? document;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest(skip)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text)) {
      continue;
    }
    for (const [start, end] of inboxSearchRanges(node.data, terms, {
      prefixAll: true,
    })) {
      const range = doc.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      out.push(range);
    }
  }
  return out;
};

/** Paint the terms under `root`; returns how many ranges, and the way to clear them. */
export const highlightSearchHits = (
  root: Node,
  terms: readonly string[]
): { count: number; clear: () => void } => {
  const api = registry();
  const ranges = searchHitRanges(root, terms);
  if (!api || ranges.length === 0) {
    return { count: ranges.length, clear: noop };
  }
  api.highlights.set(SEARCH_HIGHLIGHT, new api.Highlight(...ranges));
  return {
    count: ranges.length,
    clear: () => {
      api.highlights.delete(SEARCH_HIGHLIGHT);
    },
  };
};
