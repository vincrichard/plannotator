import { getScrollViewportRect } from "../hooks/use-scroll-viewport";
import { getAnnotatableTextNodes } from "./dom-selection";
import { hasText } from "./values";

/** A durable cursor location measured within one rendered Markdown block. */
export interface VimTextPosition {
  readonly blockId: string;
  readonly textOffset: number;
  /**
   * Resolve an offset shared by adjacent text nodes toward the next or previous
   * node. Omitted positions preserve the historical backward affinity.
   */
  readonly affinity?: "forward" | "backward";
}

/** Text movement commands understood by the Markdown Vim adapter. */
export type VimTextMotion =
  | "left"
  | "right"
  | "word-forward"
  | "word-backward"
  | "word-end"
  | "line-start"
  | "line-end"
  | "block-backward"
  | "block-forward"
  | "document-start"
  | "document-end";

/** Block-level keyboard navigation with no browser text selection. */
export interface VimBlockState {
  readonly phase: "block";
  readonly targetKey: string;
}

/** A refined semantic child such as inline code, a table row, or a cell. */
export interface VimInlineState {
  readonly phase: "inline";
  readonly targetKey: string;
}

/** A collapsed text cursor inside the current semantic target. */
export interface VimTextState {
  readonly phase: "text";
  readonly targetKey: string;
  readonly cursor: VimTextPosition;
}

/** A characterwise browser selection anchored inside rendered text. */
export interface VimVisualState {
  readonly phase: "visual";
  readonly targetKey: string;
  readonly cursor: VimTextPosition;
  readonly anchor: VimTextPosition;
}

/** A whole-block selection extending through block-navigation order. */
export interface VimVisualBlockState {
  readonly phase: "visual-block";
  readonly targetKey: string;
  readonly anchorTargetKey: string;
}

/** Any Vim state that can be restored after an annotation UI closes. */
export type VimRestorableState =
  | VimBlockState
  | VimInlineState
  | VimTextState
  | VimVisualState
  | VimVisualBlockState;

/** Annotation UI owns the keyboard while this state is active. */
export interface VimActionState {
  readonly phase: "action";
  readonly returnTo: VimRestorableState;
}

/**
 * Complete Vim navigation state.
 *
 * The discriminated union prevents semantic focus, text cursors, and visual
 * anchors from existing in contradictory combinations.
 */
export type VimSelectionState =
  | { readonly phase: "inactive" }
  | VimRestorableState
  | VimActionState;

/** Return a fresh state with no semantic or text target. */
export const createInitialVimSelectionState = (): {
  readonly phase: "inactive";
} => ({ phase: "inactive" });

const getBlockElements = (container: HTMLElement): HTMLElement[] => {
  const seen = new Set<string>();
  const result: HTMLElement[] = [];

  for (const element of container.querySelectorAll<HTMLElement>(
    "[data-block-id]"
  )) {
    const { blockId } = element.dataset;
    if (!hasText(blockId) || seen.has(blockId) || element.tagName === "HR") {
      continue;
    }
    seen.add(blockId);
    result.push(element);
  }

  return result;
};

const getBlockText = (block: HTMLElement): string =>
  getAnnotatableTextNodes(block)
    .map((node) => node.data)
    .join("");

const getPositionAtBlockBoundary = (
  block: HTMLElement,
  boundary: "start" | "end"
): VimTextPosition | null => {
  const { blockId } = block.dataset;
  if (!hasText(blockId)) {
    return null;
  }
  const textLength = getBlockText(block).length;
  if (textLength === 0) {
    return null;
  }
  return {
    blockId,
    textOffset: boundary === "start" ? 0 : textLength,
  };
};

const findBlock = (
  container: HTMLElement,
  blockId: string
): HTMLElement | null => {
  for (const element of getBlockElements(container)) {
    if (element.dataset.blockId === blockId) {
      return element;
    }
  }
  return null;
};

const getViewportCenterY = (
  container: HTMLElement,
  scrollViewport?: HTMLElement | null
): number => {
  const rect = scrollViewport
    ? getScrollViewportRect(scrollViewport)
    : container.getBoundingClientRect();
  return rect.top + rect.height / 2;
};

/** Pick the first text cursor nearest the visible center of the document. */
export const findInitialTextPosition = (
  container: HTMLElement,
  scrollViewport?: HTMLElement | null
): VimTextPosition | null => {
  const centerY = getViewportCenterY(container, scrollViewport);
  const candidates = getBlockElements(container)
    .map((block) => ({
      block,
      position: getPositionAtBlockBoundary(block, "start"),
    }))
    .filter(
      (
        candidate
      ): candidate is { block: HTMLElement; position: VimTextPosition } =>
        candidate.position !== null
    );

  candidates.sort((left, right) => {
    const leftRect = left.block.getBoundingClientRect();
    const rightRect = right.block.getBoundingClientRect();
    const leftDistance = Math.abs(
      (leftRect.top + leftRect.bottom) / 2 - centerY
    );
    const rightDistance = Math.abs(
      (rightRect.top + rightRect.bottom) / 2 - centerY
    );
    return leftDistance - rightDistance;
  });

  return candidates[0]?.position ?? null;
};

/** Resolve a logical Vim position into a live text-node DOM point. */
export const resolveTextPosition = (
  container: HTMLElement,
  position: VimTextPosition
): { node: Text; offset: number } | null => {
  const block = findBlock(container, position.blockId);
  if (!block) {
    return null;
  }

  const nodes = getAnnotatableTextNodes(block);
  if (nodes.length === 0) {
    return null;
  }

  let remaining = Math.max(0, position.textOffset);
  for (const [index, node] of nodes.entries()) {
    if (remaining < node.length) {
      return { node, offset: remaining };
    }
    if (remaining === node.length) {
      if (position.affinity === "forward" && index < nodes.length - 1) {
        remaining = 0;
        continue;
      }
      return { node, offset: remaining };
    }
    remaining -= node.length;
  }

  const lastNode = nodes.at(-1);
  if (!lastNode) {
    return null;
  }
  return { node: lastNode, offset: lastNode.length };
};

const normalizeDomPoint = (
  node: Node,
  offset: number
): { node: Text; offset: number } | null => {
  if (node instanceof Text) {
    return { node, offset: Math.max(0, Math.min(offset, node.length)) };
  }
  if (!(node instanceof Element)) {
    return null;
  }

  // A DOM point whose offset equals `childNodes.length` sits after the final
  // child. Treating it as the start of that child moves a line/document-end
  // cursor backward when Selection.modify() returns an element endpoint.
  const childAtOffset =
    offset < node.childNodes.length
      ? node.childNodes[Math.max(0, offset)]
      : undefined;
  if (childAtOffset) {
    const nextWalker = document.createTreeWalker(
      childAtOffset,
      NodeFilter.SHOW_TEXT
    );
    const nextCandidate =
      childAtOffset instanceof Text ? childAtOffset : nextWalker.nextNode();
    const nextText = nextCandidate instanceof Text ? nextCandidate : null;
    if (nextText) {
      return { node: nextText, offset: 0 };
    }
  }

  const previousChild = node.childNodes[Math.max(0, offset - 1)];
  if (!previousChild) {
    return null;
  }
  const getPreviousTexts = () => {
    if (previousChild instanceof Text) {
      return [previousChild];
    }
    if (previousChild instanceof Element) {
      return getAnnotatableTextNodes(previousChild);
    }
    return [];
  };
  const previousTexts = getPreviousTexts();
  const previousText = previousTexts.at(-1);
  return previousText
    ? { node: previousText, offset: previousText.length }
    : null;
};

/** Serialize a live DOM selection point back into a durable block-relative position. */
export const serializeTextPosition = (
  container: HTMLElement,
  node: Node,
  offset: number
): VimTextPosition | null => {
  const point = normalizeDomPoint(node, offset);
  if (!point) {
    return null;
  }

  const block =
    point.node.parentElement?.closest<HTMLElement>("[data-block-id]");
  const blockId = block?.dataset.blockId;
  if (!block || !hasText(blockId) || !container.contains(block)) {
    return null;
  }

  let textOffset = 0;
  for (const textNode of getAnnotatableTextNodes(block)) {
    if (textNode === point.node) {
      return {
        blockId,
        textOffset:
          textOffset + Math.max(0, Math.min(point.offset, textNode.length)),
      };
    }
    textOffset += textNode.length;
  }
  return null;
};

const compareTextPositions = (
  container: HTMLElement,
  left: VimTextPosition,
  right: VimTextPosition
): number => {
  if (left.blockId === right.blockId) {
    return left.textOffset - right.textOffset;
  }
  const blocks = getBlockElements(container);
  const leftIndex = blocks.findIndex(
    (block) => block.dataset.blockId === left.blockId
  );
  const rightIndex = blocks.findIndex(
    (block) => block.dataset.blockId === right.blockId
  );
  return leftIndex - rightIndex;
};

/** Build a live range between two logical positions regardless of selection direction. */
export const createRangeBetweenTextPositions = (
  container: HTMLElement,
  anchor: VimTextPosition,
  cursor: VimTextPosition
): Range | null => {
  const anchorPoint = resolveTextPosition(container, anchor);
  const cursorPoint = resolveTextPosition(container, cursor);
  if (!anchorPoint || !cursorPoint) {
    return null;
  }

  const anchorFirst = compareTextPositions(container, anchor, cursor) <= 0;
  const start = anchorFirst ? anchorPoint : cursorPoint;
  const end = anchorFirst ? cursorPoint : anchorPoint;
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
};

/**
 * Return durable text bounds for a semantic target element.
 *
 * Bounds may span multiple Markdown blocks for group targets.
 */
export const getTextElementBounds = (
  container: HTMLElement,
  element: HTMLElement
): { start: VimTextPosition; end: VimTextPosition } | null => {
  const nodes = getAnnotatableTextNodes(element);
  const [first] = nodes;
  const last = nodes.at(-1);
  if (!first || !last) {
    return null;
  }
  const start = serializeTextPosition(container, first, 0);
  const end = serializeTextPosition(container, last, last.length);
  return start && end
    ? {
        start: { ...start, affinity: "forward" },
        end: { ...end, affinity: "backward" },
      }
    : null;
};

/** Show a logical cursor or visual range through the browser Selection API. */
export const applyNativeTextSelection = (
  container: HTMLElement,
  cursor: VimTextPosition,
  anchor: VimTextPosition | null
): Selection | null => {
  const cursorPoint = resolveTextPosition(container, cursor);
  if (!cursorPoint) {
    return null;
  }

  const selection = window.getSelection();
  selection?.removeAllRanges();
  if (!selection) {
    return null;
  }

  if (!anchor) {
    const range = document.createRange();
    range.setStart(cursorPoint.node, cursorPoint.offset);
    range.collapse(true);
    selection.addRange(range);
    return selection;
  }

  const anchorPoint = resolveTextPosition(container, anchor);
  if (!anchorPoint) {
    return null;
  }
  selection.setBaseAndExtent(
    anchorPoint.node,
    anchorPoint.offset,
    cursorPoint.node,
    cursorPoint.offset
  );
  return selection;
};

const segmentBoundaries = (
  text: string,
  granularity: "grapheme" | "word"
): number[] => {
  const segmenter = new Intl.Segmenter(undefined, { granularity });
  return Array.from(segmenter.segment(text), (segment) => segment.index);
};

const moveWithinBlock = (
  text: string,
  offset: number,
  motion: VimTextMotion
): number | null => {
  const safeOffset = Math.max(0, Math.min(offset, text.length));

  if (motion === "left" || motion === "right") {
    const boundaries = [...segmentBoundaries(text, "grapheme"), text.length];
    if (motion === "left") {
      return boundaries.findLast((boundary) => boundary < safeOffset) ?? null;
    }
    return boundaries.find((boundary) => boundary > safeOffset) ?? null;
  }

  if (
    motion === "word-forward" ||
    motion === "word-backward" ||
    motion === "word-end"
  ) {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
    const words = [...segmenter.segment(text)].filter((segment) =>
      Boolean(segment.isWordLike)
    );
    if (motion === "word-backward") {
      return words.findLast((word) => word.index < safeOffset)?.index ?? null;
    }
    if (motion === "word-end") {
      const word = words.find(
        (candidate) => candidate.index + candidate.segment.length > safeOffset
      );
      return word ? word.index + word.segment.length : null;
    }
    return words.find((word) => word.index > safeOffset)?.index ?? null;
  }

  if (motion === "line-start") {
    return 0;
  }
  if (motion === "line-end") {
    return text.length;
  }
  return null;
};

/** Move a logical text cursor without retaining stale DOM-node references. */
export const moveTextPosition = (
  container: HTMLElement,
  position: VimTextPosition,
  motion: VimTextMotion,
  scrollViewport?: HTMLElement | null
): VimTextPosition => {
  const currentBlock = findBlock(container, position.blockId);
  if (!currentBlock) {
    return findInitialTextPosition(container, scrollViewport) ?? position;
  }
  const currentText = getBlockText(currentBlock);
  const nextOffset = moveWithinBlock(currentText, position.textOffset, motion);
  if (nextOffset !== null) {
    return { blockId: position.blockId, textOffset: nextOffset };
  }

  const blocks = getBlockElements(container).filter(
    (block) => getBlockText(block).length > 0
  );
  const [firstBlock] = blocks;
  const lastBlock = blocks.at(-1);
  if (!firstBlock || !lastBlock) {
    return position;
  }
  if (motion === "document-start") {
    return getPositionAtBlockBoundary(firstBlock, "start") ?? position;
  }
  if (motion === "document-end") {
    return getPositionAtBlockBoundary(lastBlock, "end") ?? position;
  }

  const blockIndex = blocks.indexOf(currentBlock);
  if (blockIndex === -1) {
    return findInitialTextPosition(container, scrollViewport) ?? position;
  }
  if (motion === "block-backward" || motion === "block-forward") {
    const moveBetweenBlocks = () => {
      const delta = motion === "block-backward" ? -1 : 1;
      const nextBlock =
        blocks[Math.max(0, Math.min(blocks.length - 1, blockIndex + delta))];
      if (!nextBlock) {
        return position;
      }
      return getPositionAtBlockBoundary(nextBlock, "start") ?? position;
    };
    return moveBetweenBlocks();
  }

  const direction = motion === "left" || motion === "word-backward" ? -1 : 1;
  const adjacent = blocks[blockIndex + direction];
  if (!adjacent) {
    return position;
  }
  return (
    getPositionAtBlockBoundary(adjacent, direction < 0 ? "end" : "start") ??
    position
  );
};
