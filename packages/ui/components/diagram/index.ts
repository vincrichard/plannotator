/**
 * The diagram engine's host surface (0.41.0): the one viewer over the
 * renderer slot, its canvas, overlay, composer and Source pane, and the
 * hooks and types a host wires them with. The renderer slot itself, the
 * runtime slots and the anchor codecs live under `utils/` (`diagram-render`,
 * `graphviz`, `mermaid`, `diagram-anchor`, `diagram-anchor-graphviz`,
 * `diagram-projection`).
 */
export {
  DiagramViewer,
  type DiagramAskAI,
  type DiagramHostDraft,
  type DiagramViewerProps,
} from "./diagram-viewer";
export { DiagramPopout } from "./diagram-popout";
export {
  DiagramPending,
  DiagramInlineSource,
  DiagramBlockPending,
} from "./diagram-pending";
export {
  isDiagramControlEvent,
  DIAGRAM_CONTROL_SELECTOR,
} from "./diagram-controls";
export { svgContentSize } from "./svg-content-size";
export {
  DiagramCanvas,
  KEY_PAN_PX,
  type DiagramCanvasHandle,
  type DiagramEscapeOutcome,
} from "./diagram-canvas";
export { DiagramOverlay } from "./diagram-overlay";
export { DiagramComposer } from "./diagram-composer";
export { DiagramSourcePane } from "./diagram-source-pane";
export {
  useDiagramComments,
  type DiagramComment,
  type DiagramComposerDraft,
  type DiagramCreateComment,
  type DiagramHover,
  type ResolvedDiagramComment,
} from "./use-diagram-comments";
export {
  useDiagramRender,
  type DiagramRenderState,
} from "./use-diagram-render";
export {
  useDiagramSourceDraft,
  PREVIEW_DEBOUNCE_MS,
  type DiagramSourceDraft,
  type SaveResult,
} from "./use-diagram-source-draft";
export {
  useDiagramViewport,
  DRAG_THRESHOLD_PX,
  TOUCH_DRAG_THRESHOLD_PX,
  FIT_PADDING_PX,
  WHEEL_ZOOM_SENSITIVITY,
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_STEP,
  type ContentSize,
  type Viewport,
} from "./use-diagram-viewport";
