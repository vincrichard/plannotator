import { readFileSync } from "node:fs";
import nodePath from "node:path";

import geometry from "./fixtures/diagrams/06-flowchart-review-decision.geometry.json";

const SVG = readFileSync(
  nodePath.join(
    import.meta.dir,
    "fixtures/diagrams/06-flowchart-review-decision.svg"
  ),
  "utf-8"
);
export const capturedGeometry = Object.entries(geometry.elements).map(
  ([id, entry]) => [id.slice(geometry.renderId.length), entry] as const
);

const geometryFor = (el: Element) =>
  capturedGeometry.find(([suffix]) => el.id.endsWith(suffix))?.[1];

export const capturedBounds = function capturedBounds(this: Element) {
  if (this.tagName.toLowerCase() === "svg") {
    return { x: 0, y: 0, width: 452, height: 182 };
  }
  const found = geometryFor(this);
  if (!found) {
    throw new Error(`no captured geometry for ${this.id}`);
  }
  return { ...found.bbox };
};

export const capturedTransform = function capturedTransform(this: Element) {
  if (this.tagName.toLowerCase() === "svg") {
    return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  }
  return geometryFor(this)?.ctm ?? null;
};

// Use the installed API for everything except initialization and drawing.
// Tests get deterministic SVG with ids specific to each render.
export const fixtureMermaid = async (onRender?: (source: string) => void) => {
  const { default: mermaid } = await import("mermaid");
  return {
    ...mermaid,
    initialize: () => {
      /* No initialization required by the fixture. */
    },
    render: async (id: string, source: string) => {
      onRender?.(source);
      return await Promise.resolve({
        svg: SVG.replaceAll(geometry.renderId, id),
        diagramType: "flowchart",
      });
    },
  };
};
