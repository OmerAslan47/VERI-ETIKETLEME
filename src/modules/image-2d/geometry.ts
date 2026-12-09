// Pure geometry of the 2D editor (no DOM; tests: geometry.test.ts). Image coordinates are pixels of the decoded,
// EXIF-oriented image; a rectangle is stored as [min corner, max corner]. A rotation shape (oriented box) is its
// 4 corners; canonical order is p0..p3 = c + R(θ)(∓w/2, ∓h/2) as [tl, tr, br, bl] of the unrotated box (y down),
// so θ = atan2(p1 - p0). Corners read from files may run the other way; every function accepts both windings.
// Same as Point in bridge.ts, declared here so Node tests do not type-check the DOM-only bridge.
export type Point = [number, number];
export type Kind = 'rectangle' | 'polygon' | 'rotation' | 'point';
/** An oriented box: center, size along its own axes, angle in radians. */
export type Obb = { cx: number; cy: number; w: number; h: number; angle: number };
/** group: group_id (a keypoint instance's box and points share it); difficult: an occluded keypoint. */
export type Shape = { id: number; src: number | null; kind: Kind; label: string; points: Point[]; group: number | null; difficult: boolean };
/** Screen = image × scale + (x, y), in CSS pixels. */
export type View = { scale: number; x: number; y: number };

export const MIN_SCALE = 0.02;
export const MAX_SCALE = 64;

export const rectFrom = ([ax, ay]: Point, [bx, by]: Point): Point[] => [
  [Math.min(ax, bx), Math.min(ay, by)],
  [Math.max(ax, bx), Math.max(ay, by)],
];

export const clampPoint = ([x, y]: Point, w: number, h: number): Point => [Math.min(Math.max(x, 0), w), Math.min(Math.max(y, 0), h)];

/** Rectangle corners clockwise from the min corner; a polygon's or rotation's own points. */
export function corners(shape: Shape): Point[] {
  if (shape.kind !== 'rectangle') return shape.points;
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
  if (shape.kind === 'point') return false;
  if (shape.kind !== 'rectangle') return pointInPolygon(p, shape.points);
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

/** The oriented box of 4 corners (either winding): center = mean, w = |p1 - p0|, h = |p3 - p0|, angle of p1 - p0. */
export function obbFrom([p0, p1, p2, p3]: Point[]): Obb {
  return {
    cx: (p0[0] + p1[0] + p2[0] + p3[0]) / 4,
    cy: (p0[1] + p1[1] + p2[1] + p3[1]) / 4,
    w: dist(p1, p0),
    h: dist(p3, p0),
    angle: Math.atan2(p1[1] - p0[1], p1[0] - p0[0]),
  };
}

/** The 4 corners of an oriented box, in canonical order. */
export function obbPoints({ cx, cy, w, h, angle }: Obb): Point[] {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return ([[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]] as Point[]).map(([x, y]) => [
    cx + x * cos - y * sin,
    cy + x * sin + y * cos,
  ]);
}

/** A rotation (or a rectangle when delta !== 0, promoted to rotation) turned by delta radians around its center,
 * canonical; other kinds (and a rectangle with delta === 0) come back unchanged. No bounds check. */
export function rotateShape(shape: Shape, delta: number): Shape {
  if (shape.kind === 'rectangle') {
    if (delta === 0) return shape;
    const [[x0, y0], [x1, y1]] = rectFrom(shape.points[0], shape.points[1]);
    const base = obbPoints({ cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0, angle: 0 });
    return rotateShape({ ...shape, kind: 'rotation', points: base }, delta);
  }
  if (shape.kind !== 'rotation') return shape;
  const o = obbFrom(shape.points);
  const [cos, sin] = [Math.cos(delta), Math.sin(delta)];
  const turned = shape.points.map(([x, y]): Point => {
    const [dx, dy] = [x - o.cx, y - o.cy];
    return [o.cx + dx * cos - dy * sin, o.cy + dx * sin + dy * cos];
  });
  return { ...shape, points: obbPoints(obbFrom(turned)) };
}

/** Every point within the w × h image (1e-6 tolerance). */
export const insideImage = (shape: Shape, w: number, h: number) =>
  shape.points.every(([x, y]) => x >= -1e-6 && x <= w + 1e-6 && y >= -1e-6 && y <= h + 1e-6);

/** The rotate handle: dist image units outside the middle of edge p0–p1, away from the center. */
export function rotationHandle(shape: Shape, d: number): Point {
  const pts = corners(shape);
  const [p0, p1] = pts;
  const c = pts.reduce<Point>((s, p) => [s[0] + p[0] / pts.length, s[1] + p[1] / pts.length], [0, 0]);
  const m: Point = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
  const len = dist(m, c);
  return len ? [m[0] + ((m[0] - c[0]) / len) * d, m[1] + ((m[1] - c[1]) / len) * d] : m;
}

/** The angle of an oriented box (edge p0–p1) in degrees, [0, 360), clockwise on screen as X-AnyLabeling's direction.
 * Rounds to 0.1° before the modulo so a full turn shows 0, never 360. */
export function degrees(shape: Shape) {
  const deg = (obbFrom(shape.points).angle * 180) / Math.PI;
  return (((Math.round(deg * 10) / 10) % 360) + 360) % 360;
}

/** Signed angle in radians from c→a to c→b, in (-π, π]. */
export function angleBetween(c: Point, a: Point, b: Point) {
  const [ax, ay, bx, by] = [a[0] - c[0], a[1] - c[1], b[0] - c[0], b[1] - c[1]];
  const angle = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
  return angle === -Math.PI ? Math.PI : angle;
}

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

/** Moves the shape by (dx, dy), stopped at the image border so it keeps its size. A shape that already sticks out
 * can move inward or along, never jumps, never goes further out; one wider than the image cannot move on that axis. */
export function moveShape(shape: Shape, dx: number, dy: number, w: number, h: number): Shape {
  const xs = shape.points.map((p) => p[0]);
  const ys = shape.points.map((p) => p[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const mx = Math.min(Math.max(dx, Math.min(0, -minX)), Math.max(0, w - maxX));
  const my = Math.min(Math.max(dy, Math.min(0, -minY)), Math.max(0, h - maxY));
  return { ...shape, points: shape.points.map(([x, y]) => [x + mx, y + my]) };
}

/** Puts corner i (of corners()) at p. A rectangle keeps the opposite corner fixed and stays [min, max]. A rotation
 * keeps the opposite corner and its angle, p projected onto its own axes; the result is canonical (dragging past
 * the opposite corner flips it). A rotation narrower or lower than 1 px is refused: the same shape comes back. */
export function moveCorner(shape: Shape, i: number, p: Point): Shape {
  if (shape.kind === 'polygon' || shape.kind === 'point') return { ...shape, points: shape.points.map((q, j) => (j === i ? p : q)) };
  if (shape.kind === 'rectangle') return { ...shape, points: rectFrom(corners(shape)[(i + 2) % 4], p) };
  const [p0, p1, , p3] = shape.points;
  const o = shape.points[(i + 2) % 4];
  const [lu, lv] = [dist(p1, p0), dist(p3, p0)];
  if (!lu || !lv) return shape;
  const u: Point = [(p1[0] - p0[0]) / lu, (p1[1] - p0[1]) / lu];
  const v: Point = [(p3[0] - p0[0]) / lv, (p3[1] - p0[1]) / lv];
  const [dx, dy] = [p[0] - o[0], p[1] - o[1]];
  const [a, b] = [dx * u[0] + dy * u[1], dx * v[0] + dy * v[1]];
  if (Math.abs(a) < 1 || Math.abs(b) < 1) return shape;
  const [cx, cy] = [o[0] + (a * u[0] + b * v[0]) / 2, o[1] + (a * u[1] + b * v[1]) / 2];
  return { ...shape, points: obbPoints({ cx, cy, w: Math.abs(a), h: Math.abs(b), angle: Math.atan2(u[1], u[0]) }) };
}

/** Adds a point to a polygon after points[edge]; other kinds come back unchanged. */
export const insertPoint = (shape: Shape, edge: number, p: Point): Shape =>
  shape.kind === 'polygon' ? { ...shape, points: [...shape.points.slice(0, edge + 1), p, ...shape.points.slice(edge + 1)] } : shape;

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

/** A copy of the shape's points inside a w × h image (pasting onto a smaller image); null if nothing is left.
 * A rotation keeps its size: it is moved inside by the smallest shift (canonical), null if it cannot fit. */
export function pasteInside(shape: Shape, w: number, h: number): Point[] | null {
  if (shape.kind === 'rotation') {
    const pts = obbPoints(obbFrom(shape.points));
    const [xs, ys] = [pts.map((p) => p[0]), pts.map((p) => p[1])];
    const shift = (lo: number, hi: number, size: number) => (lo < 0 ? -lo : hi > size ? size - hi : 0);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    if (x1 - x0 > w + 1e-6 || y1 - y0 > h + 1e-6) return null;
    const [dx, dy] = [shift(x0, x1, w), shift(y0, y1, h)];
    return pts.map(([x, y]) => [x + dx, y + dy]);
  }
  if (shape.kind === 'point') return [clampPoint(shape.points[0], w, h)];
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
