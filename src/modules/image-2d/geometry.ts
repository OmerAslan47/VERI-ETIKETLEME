// Pure geometry of the 2D editor (no DOM; tests: geometry.test.ts). Image coordinates are pixels of the decoded,
// EXIF-oriented image; a rectangle is stored as [min corner, max corner].
// Same as Point in bridge.ts, declared here so Node tests do not type-check the DOM-only bridge.
export type Point = [number, number];
export type Kind = 'rectangle' | 'polygon';
export type Shape = { id: number; src: number | null; kind: Kind; label: string; points: Point[] };
/** Screen = image × scale + (x, y), in CSS pixels. */
export type View = { scale: number; x: number; y: number };

export const MIN_SCALE = 0.02;
export const MAX_SCALE = 64;

export const rectFrom = ([ax, ay]: Point, [bx, by]: Point): Point[] => [
  [Math.min(ax, bx), Math.min(ay, by)],
  [Math.max(ax, bx), Math.max(ay, by)],
];

export const clampPoint = ([x, y]: Point, w: number, h: number): Point => [Math.min(Math.max(x, 0), w), Math.min(Math.max(y, 0), h)];

/** Rectangle corners clockwise from the min corner; a polygon's own points. */
export function corners(shape: Shape): Point[] {
  if (shape.kind === 'polygon') return shape.points;
  const [[x0, y0], [x1, y1]] = shape.points;
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

export function pointInPolygon([x, y]: Point, pts: Point[]) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function area(shape: Shape) {
  const pts = corners(shape);
  let sum = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) sum += (pts[j][0] + pts[i][0]) * (pts[j][1] - pts[i][1]);
  return Math.abs(sum / 2);
}

export function contains(shape: Shape, p: Point) {
  if (shape.kind === 'polygon') return pointInPolygon(p, shape.points);
  const [[x0, y0], [x1, y1]] = shape.points;
  return p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1;
}

/** The shape under p; the smallest wins, so a box inside a bigger one stays reachable. Later shapes win ties. */
export function pick(shapes: Shape[], p: Point): Shape | null {
  let best: Shape | null = null;
  for (const shape of shapes) if (contains(shape, p) && (!best || area(shape) <= area(best))) best = shape;
  return best;
}

const dist = ([ax, ay]: Point, [bx, by]: Point) => Math.hypot(ax - bx, ay - by);

/** Index of the point nearest to p within maxDist, or -1. */
export function nearestPoint(pts: Point[], p: Point, maxDist: number) {
  let best = -1;
  let bestDist = maxDist;
  pts.forEach((q, i) => {
    const d = dist(p, q);
    if (d <= bestDist) [best, bestDist] = [i, d];
  });
  return best;
}

/** Nearest edge of a closed polygon within maxDist: the edge from points[index] to the next point, and the foot point. */
export function nearestEdge(pts: Point[], p: Point, maxDist: number): { index: number; point: Point } | null {
  let best: { index: number; point: Point } | null = null;
  let bestDist = maxDist;
  pts.forEach((a, index) => {
    const b = pts[(index + 1) % pts.length];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const len = dx * dx + dy * dy;
    const t = len === 0 ? 0 : Math.min(Math.max(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len, 0), 1);
    const point: Point = [a[0] + t * dx, a[1] + t * dy];
    const d = dist(p, point);
    if (d <= bestDist) [best, bestDist] = [{ index, point }, d];
  });
  return best;
}

/** Moves the shape by (dx, dy), stopped at the image border so it keeps its size. */
export function moveShape(shape: Shape, dx: number, dy: number, w: number, h: number): Shape {
  const xs = shape.points.map((p) => p[0]);
  const ys = shape.points.map((p) => p[1]);
  const mx = Math.min(Math.max(dx, -Math.min(...xs)), w - Math.max(...xs));
  const my = Math.min(Math.max(dy, -Math.min(...ys)), h - Math.max(...ys));
  return { ...shape, points: shape.points.map(([x, y]) => [x + mx, y + my]) };
}

/** Puts corner i (of corners()) at p. A rectangle keeps the opposite corner fixed and stays [min, max]. */
export function moveCorner(shape: Shape, i: number, p: Point): Shape {
  if (shape.kind === 'polygon') return { ...shape, points: shape.points.map((q, j) => (j === i ? p : q)) };
  return { ...shape, points: rectFrom(corners(shape)[(i + 2) % 4], p) };
}

export const insertPoint = (shape: Shape, edge: number, p: Point): Shape => ({
  ...shape,
  points: [...shape.points.slice(0, edge + 1), p, ...shape.points.slice(edge + 1)],
});

/** Removes a polygon point; a polygon keeps at least 3. */
export const removePoint = (shape: Shape, i: number): Shape =>
  shape.kind === 'polygon' && shape.points.length > 3 ? { ...shape, points: shape.points.filter((_, j) => j !== i) } : shape;

/** The whole image in the viewport with a margin, centered; a small image is enlarged at most 8×. */
export function fitView(imgW: number, imgH: number, viewW: number, viewH: number, margin = 16): View {
  const scale = Math.min(Math.max(Math.min((viewW - 2 * margin) / imgW, (viewH - 2 * margin) / imgH), MIN_SCALE), 8);
  return { scale, x: (viewW - imgW * scale) / 2, y: (viewH - imgH * scale) / 2 };
}

/** The image as wide as the viewport (with a margin), centered; a tall image starts at its top. */
export function fitWidthView(imgW: number, imgH: number, viewW: number, viewH: number, margin = 16): View {
  const scale = Math.min(Math.max((viewW - 2 * margin) / imgW, MIN_SCALE), MAX_SCALE);
  const h = imgH * scale;
  return { scale, x: (viewW - imgW * scale) / 2, y: h + 2 * margin > viewH ? margin : (viewH - h) / 2 };
}

/** One button or key zoom step; also what one mouse wheel notch (100 px) gives. */
export const ZOOM_STEP = 1.35;
const WHEEL_K = Math.log(ZOOM_STEP) / 100;

/** Zoom factor for a wheel event. deltaMode 1 counts lines, 2 pages. With ctrl (a touchpad pinch, or Ctrl+wheel)
 * the small pinch deltas count 3.3× more, as the browser's own pinch zoom; a single event stays one step at most. */
export function wheelFactor(deltaY: number, deltaMode: number, ctrl: boolean, pageHeight = 800) {
  const px = deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? pageHeight : 1);
  const limit = ctrl ? 30 : 300;
  const d = Math.min(Math.max(px, -limit), limit) * (ctrl ? 100 / 30 : 1);
  return Math.exp(-d * WHEEL_K);
}

/** A copy of the shape's points inside a w × h image (pasting onto a smaller image); null if nothing is left. */
export function pasteInside(shape: Shape, w: number, h: number): Point[] | null {
  const points = shape.points.map((p) => clampPoint(p, w, h));
  const fit = { ...shape, points: shape.kind === 'rectangle' ? rectFrom(points[0], points[1]) : points };
  return area(fit) > 0 ? fit.points : null;
}

/** Zooms by factor around the screen point (sx, sy), which keeps showing the same image point. */
export function zoomAt(view: View, factor: number, sx: number, sy: number): View {
  const scale = Math.min(Math.max(view.scale * factor, MIN_SCALE), MAX_SCALE);
  const k = scale / view.scale;
  return { scale, x: sx - (sx - view.x) * k, y: sy - (sy - view.y) * k };
}

export const toImage = (view: View, sx: number, sy: number): Point => [(sx - view.x) / view.scale, (sy - view.y) / view.scale];
export const toScreen = (view: View, [x, y]: Point): Point => [x * view.scale + view.x, y * view.scale + view.y];
