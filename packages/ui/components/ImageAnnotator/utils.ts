import { getStroke } from "perfect-freehand";

import type { Point, Stroke } from "./types";

const STROKE_OPTIONS = {
  size: 4,
  thinning: 0.5,
  smoothing: 0.5,
  streamline: 0.5,
};

/**
 * Convert perfect-freehand output to SVG path data
 */
const getSvgPathFromStroke = (stroke: number[][]): string => {
  const [first] = stroke;
  if (!first) {
    return "";
  }

  const d: (string | number)[] = ["M", ...first, "Q"];
  for (const [i, point] of stroke.entries()) {
    const next = stroke[(i + 1) % stroke.length];
    const [x0, y0] = point;
    const [x1, y1] = next ?? [];
    if (
      x0 !== undefined &&
      y0 !== undefined &&
      x1 !== undefined &&
      y1 !== undefined
    ) {
      d.push(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
    }
  }

  d.push("Z");
  return d.join(" ");
};

/**
 * Render a freehand pen stroke using perfect-freehand
 */
export const renderPenStroke = (
  ctx: CanvasRenderingContext2D,
  points: Point[],
  color: string,
  size: number,
  scale = 1
) => {
  if (points.length < 2) {
    return;
  }

  const scaledPoints = points.map((p) => [
    p.x * scale,
    p.y * scale,
    p.pressure ?? 0.5,
  ]);
  const stroke = getStroke(scaledPoints, {
    ...STROKE_OPTIONS,
    size: size * scale,
  });

  const pathData = getSvgPathFromStroke(stroke);
  ctx.fillStyle = color;
  const path = new Path2D(pathData);
  const fillPath = ctx.fill.bind(ctx);
  fillPath(path);
};

/**
 * Render an arrow from start to end point
 */
export const renderArrow = (
  ctx: CanvasRenderingContext2D,
  start: Point,
  end: Point,
  color: string,
  size: number,
  scale = 1
) => {
  const x1 = start.x * scale;
  const y1 = start.y * scale;
  const x2 = end.x * scale;
  const y2 = end.y * scale;

  const lineWidth = size * scale * 0.75;
  const headLength = size * scale * 3;

  // Draw line
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  // Draw arrowhead
  const angle = Math.atan2(y2 - y1, x2 - x1);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(
    x2 - headLength * Math.cos(angle - Math.PI / 6),
    y2 - headLength * Math.sin(angle - Math.PI / 6)
  );
  ctx.lineTo(
    x2 - headLength * Math.cos(angle + Math.PI / 6),
    y2 - headLength * Math.sin(angle + Math.PI / 6)
  );
  ctx.closePath();
  ctx.fill();
};

/**
 * Render a circle from edge to edge (first click is one edge, drag to opposite edge)
 */
export const renderCircle = (
  ctx: CanvasRenderingContext2D,
  start: Point,
  end: Point,
  color: string,
  size: number,
  scale = 1
) => {
  const x1 = start.x * scale;
  const y1 = start.y * scale;
  const x2 = end.x * scale;
  const y2 = end.y * scale;

  // Center is midpoint between start and end
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;

  // Radius is half the distance
  const radius = Math.hypot(x2 - x1, y2 - y1) / 2;
  const lineWidth = size * scale * 0.75;

  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();
};

/**
 * Render a stroke based on its tool type
 */
export const renderStroke = (
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  scale = 1
) => {
  const [first] = stroke.points;
  const last = stroke.points.at(-1);
  if (stroke.points.length < 2 || !first || !last) {
    return;
  }

  switch (stroke.tool) {
    case "pen": {
      renderPenStroke(ctx, stroke.points, stroke.color, stroke.size, scale);
      break;
    }
    case "arrow": {
      renderArrow(ctx, first, last, stroke.color, stroke.size, scale);
      break;
    }
    case "circle": {
      renderCircle(ctx, first, last, stroke.color, stroke.size, scale);
      break;
    }
    default: {
      break;
    }
  }
};
