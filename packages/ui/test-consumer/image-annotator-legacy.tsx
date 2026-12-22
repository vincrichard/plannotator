import { Toolbar } from "../components/ImageAnnotator/toolbar";
import type { AnnotatorState } from "../components/ImageAnnotator/types";

/** Legacy state literal retained as a compile-time published-contract check. */
export const legacyAnnotatorState: AnnotatorState = {
  tool: "pen",
  color: "#ffffff",
  strokeSize: 6,
  strokes: [],
  currentStroke: null,
};

/** Legacy direct Toolbar usage retained without the additive redo props. */
export const LegacyImageAnnotatorToolbar = () => (
  <Toolbar
    tool="pen"
    color="#ffffff"
    strokeSize={6}
    canUndo={false}
    onToolChange={() => {
      /* No action required. */
    }}
    onColorChange={() => {
      /* No action required. */
    }}
    onStrokeSizeChange={() => {
      /* No action required. */
    }}
    onUndo={() => {
      /* No action required. */
    }}
    onClear={() => {
      /* No action required. */
    }}
    onSave={() => {
      /* No action required. */
    }}
  />
);
