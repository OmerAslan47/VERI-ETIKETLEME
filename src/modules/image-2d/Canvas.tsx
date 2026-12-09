import { useEffect, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { fill, type Lang, type Translate } from '../../i18n/index.ts';
import {
  angleBetween, clampPoint, corners, degrees, fitView, fitWidthView, insertPoint, insideImage, moveCorner, moveShape,
  nearestEdge, nearestPoint, obbFrom, pick, rectFrom, removePoint, rotateShape, rotationHandle, toImage, toScreen,
  wheelFactor, zoomAt, ZOOM_STEP, type Point, type Shape, type View,
} from './geometry.ts';
import {
  BACKGROUND_ID, buildLut, extractPatch, floodFill, IGNORE_DARK_ABGR, IGNORE_ID, IGNORE_LIGHT_ABGR,
  paintBrushStroke, rasterizePolygon, unionRect, type Rect,
} from './mask.ts';
import * as store from './store.ts';

const GRAB = 7; // screen px: distance that grabs a point or an edge
const POINT_HIT = 8; // screen px: distance that hits a point shape
const POINT_MOVE = 3; // screen px: moving farther than this cancels a point click
const POINT_R = 5; // screen px: point radius (7 when selected or hovered)
const POINT_R_ACTIVE = 7;
const CLOSE = 9; // screen px: a click this close to the first point closes the polygon
const MIN_BOX = 3; // screen px: a smaller box is dropped
const DRAG = 4; // screen px: movement that turns a click into a drag
const HANDLE = 24; // screen px: the rotation handle's distance from an oriented box's top edge
const SNAP = Math.PI / 12; // Shift while turning: 15° steps
const DEG = Math.PI / 180;
// Z / X turn the selected oriented box counterclockwise 10° / 1°, C / V clockwise 1° / 10°.
const TURN: Record<string, number> = { KeyZ: -10 * DEG, KeyX: -DEG, KeyC: DEG, KeyV: 10 * DEG };
// Keys left to a focused checkbox or radio; every other canvas shortcut still works there.
const CONTROL_KEYS = new Set(['Space', 'Enter', 'NumpadEnter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

type Draft =
  | { kind: 'rectangle'; as: 'rectangle' | 'rotation'; a: Point; b: Point; down: Point; dragged: boolean; waiting: boolean }
  | { kind: 'polygon'; points: Point[]; hover: Point }
  | { kind: 'mask-polygon'; points: Point[]; hover: Point }
  | { kind: 'point'; p: Point; down: Point; moved: boolean; shift: boolean };
type Drag =
  | { type: 'pan'; sx: number; sy: number; view: View }
  | { type: 'move'; start: Point; shape: Shape }
  | { type: 'point'; index: number; shape: Shape }
  | { type: 'rotate'; start: Point; shape: Shape };

type Hover = { id: number | null; vertex: { id: number; index: number } | null };

/** Zoom requests from the tool strip; the open canvas handles them. A number is a scale (1 = 100 %). */
export type ViewCommand = 'in' | 'out' | 'fit' | 'fitWidth' | 'original' | number;
let onCommand: ((cmd: ViewCommand) => void) | null = null;
export const viewCommand = (cmd: ViewCommand) => onCommand?.(cmd);

// The current zoom as a tiny store of its own, so a wheel turn re-renders only what shows the zoom.
let zoomNow = 1;
const zoomListeners = new Set<() => void>();
export const zoomStore = {
  get: () => zoomNow,
  subscribe: (listener: () => void) => {
    zoomListeners.add(listener);
    return () => void zoomListeners.delete(listener);
  },
};
function publishZoom(zoom: number) {
  zoomNow = zoom;
  zoomListeners.forEach((listener) => listener());
}

/** A stable color per label name. */
export function labelColor(label: string) {
  let hue = 0;
  for (const ch of label) hue = (hue * 31 + ch.codePointAt(0)!) % 360;
  return `hsl(${hue} 80% 50%)`;
}

// The image and its shapes on a canvas, with drawing, editing, pan and zoom. Keys work while the screen is open
// and focus is not in a text field.
export default function Canvas({ t, lang, name }: { t: Translate; lang: Lang; name: string }) {
  const s = useSyncExternalStore(store.subscribe, store.getState);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const view = useRef<View>({ scale: 1, x: 0, y: 0 });
  const size = useRef({ w: 0, h: 0 });
  const fitted = useRef<ImageBitmap | null>(null);
  const autoFit = useRef(true); // until the user zooms or pans, a resize fits the image again
  const draft = useRef<Draft | null>(null);
  const drag = useRef<Drag | null>(null);
  const preview = useRef<Shape | null>(null);
  const space = useRef(false);
  const frame = useRef(0);
  const mouse = useRef<Point | null>(null); // screen px, for the cross lines and brush cursor
  const client = useRef<Point>([0, 0]); // last pointer position in the window, where the label dialog opens
  const hover = useRef<Hover>({ id: null, vertex: null });
  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const maskImgDataRef = useRef<ImageData | null>(null);
  const lutRef = useRef<Uint32Array>(buildLut([]));
  const strokeRef = useRef<{ before: Uint8Array; dirty: Rect | null; last: Point; value: number; preserve: boolean } | null>(null);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [, bump] = useState(0); // forces a status-line update while rotating even outside the image
  const zoom = useSyncExternalStore(zoomStore.subscribe, zoomStore.get);
  const [panning, setPanning] = useState(false);
  const [aim, setAim] = useState<'vertex' | 'shape' | 'rotate' | null>(null); // what the pointer is over, for the cursor

  // Everything below reads refs and store.getState(), so handlers registered once never see stale state.
  const requestDraw = () => {
    if (!frame.current) frame.current = requestAnimationFrame(() => ((frame.current = 0), draw()));
  };

  /** Syncs only the dirty rectangle (or whole image when null) from `store.mask` into the offscreen mask canvas. */
  function syncMaskRect(rect: Rect | null) {
    const st = store.getState();
    if (!st.mask || st.width <= 0 || st.height <= 0) {
      maskCanvasRef.current = null;
      maskImgDataRef.current = null;
      return;
    }
    let mc = maskCanvasRef.current;
    if (!mc || mc.width !== st.width || mc.height !== st.height) {
      mc = document.createElement('canvas');
      mc.width = st.width;
      mc.height = st.height;
      maskCanvasRef.current = mc;
      maskImgDataRef.current = mc.getContext('2d')!.createImageData(st.width, st.height);
      rect = null; // new buffer must be filled completely
    }
    const mctx = mc.getContext('2d');
    const imgData = maskImgDataRef.current;
    if (!mctx || !imgData) return;
    const x0 = rect ? Math.max(0, rect.x0) : 0;
    const y0 = rect ? Math.max(0, rect.y0) : 0;
    const x1 = rect ? Math.min(st.width, rect.x1) : st.width;
    const y1 = rect ? Math.min(st.height, rect.y1) : st.height;
    if (x0 >= x1 || y0 >= y1) return;

    const u32 = new Uint32Array(imgData.data.buffer);
    const lut = lutRef.current;
    const mask = st.mask;
    const w = st.width;
    for (let y = y0; y < y1; y++) {
      const row = y * w;
      for (let x = x0; x < x1; x++) {
        const idx = row + x;
        const v = mask[idx];
        // Diagonal 4px gray stripe makes ignore (255) pixels unmistakable on any background.
        u32[idx] = v === IGNORE_ID ? ((((x + y) >> 2) & 1) ? IGNORE_LIGHT_ABGR : IGNORE_DARK_ABGR) : lut[v];
      }
    }
    mctx.putImageData(imgData, 0, 0, x0, y0, x1 - x0, y1 - y0);
  }

  function finishStroke() {
    const active = strokeRef.current;
    strokeRef.current = null;
    const st = store.getState();
    if (active?.dirty && st.mask && st.width > 0) {
      store.commitMaskPatch(extractPatch(active.before, st.mask, st.width, active.dirty));
    }
  }

  function activeMaskColor(st: store.State) {
    if (st.activeMaskClass === IGNORE_ID) return '#c8c8c8';
    if (st.activeMaskClass === BACKGROUND_ID) return '#ffffff';
    return st.semanticSchema?.classes.find((c) => c.id === st.activeMaskClass)?.color ?? '#5ad19a';
  }

  function draw() {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const dpr = devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.current.w, size.current.h);
    const st = store.getState();
    const v = view.current;
    if (!st.bitmap) return;
    ctx.imageSmoothingEnabled = v.scale < 2; // zoomed in, pixels stay sharp
    ctx.drawImage(st.bitmap, v.x, v.y, st.width * v.scale, st.height * v.scale);
    // Semantic mask overlay: drawn from the offscreen dirty-rect mask canvas with no smoothing.
    if (st.maskVisible && st.mask && st.maskOpacity > 0 && maskCanvasRef.current && st.width > 0 && st.height > 0) {
      ctx.save();
      ctx.globalAlpha = st.maskOpacity / 100;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(maskCanvasRef.current, v.x, v.y, st.width * v.scale, st.height * v.scale);
      ctx.restore();
    }
    const h = hover.current;
    const stage = canvas.closest('.editor-stage');
    const canvasBg = (stage && getComputedStyle(stage).backgroundColor) || '#1b1f24';
    const shown = st.shapes
      .filter((shape) => !st.hidden.includes(shape.id))
      .map((shape) => (preview.current?.id === shape.id ? preview.current : shape));
    const instanceBoxes = new Map<number, Shape>();
    if (st.schema) {
      for (const shape of st.shapes) {
        if (shape.kind === 'rectangle' && shape.group !== null && store.schemaClass(st.schema, shape.label) && !instanceBoxes.has(shape.group)) {
          instanceBoxes.set(shape.group, shape);
        }
      }
    }
    // As AnyLabeling: outlines and points on every shape; a fill only on the hovered and the selected one.
    for (const shape of shown) {
      if (shape.kind === 'point') continue;
      const color = labelColor(shape.label);
      const selected = shape.id === st.selected;
      const pts = corners(shape);
      trace(ctx, pts, true);
      if (selected || shape.id === h.id) {
        ctx.globalAlpha = selected ? 0.35 : 0.2;
        ctx.fillStyle = color;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.lineWidth = selected ? 3 : 2;
      ctx.strokeStyle = color;
      ctx.stroke();
      if (selected) handles(ctx, pts, color);
      else dots(ctx, pts, color);
      if (selected && (shape.kind === 'rotation' || shape.kind === 'rectangle') && !st.readOnly && st.tool === 'select') knob(ctx, shape, color);
      if (h.vertex?.id === shape.id && pts[h.vertex.index]) ring(ctx, pts[h.vertex.index], color);
    }
    // Keypoint skeleton edges (2 px, class colour) drawn under the points.
    if (st.schema && instanceBoxes.size > 0) {
      const byGroup = new Map<number, Map<string, Point>>();
      for (const shape of shown) {
        if (shape.kind !== 'point' || shape.group === null || !instanceBoxes.has(shape.group)) continue;
        let pts = byGroup.get(shape.group);
        if (!pts) byGroup.set(shape.group, (pts = new Map()));
        if (!pts.has(shape.label)) pts.set(shape.label, shape.points[0]);
      }
      ctx.lineWidth = 2;
      for (const [group, box] of instanceBoxes) {
        const def = store.schemaClass(st.schema, box.label);
        const pts = byGroup.get(group);
        if (!def || !pts) continue;
        ctx.strokeStyle = labelColor(box.label);
        for (const [a, b] of def.skeleton) {
          const pa = pts.get(a);
          const pb = pts.get(b);
          if (!pa || !pb) continue;
          const [ax, ay] = toScreen(v, pa);
          const [bx, by] = toScreen(v, pb);
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, by);
          ctx.stroke();
        }
      }
    }
    for (const shape of shown) {
      if (shape.kind !== 'point') continue;
      pointDot(ctx, shape.points[0], labelColor(shape.label), shape.id === st.selected, shape.id === h.id, canvasBg, shape.difficult);
    }
    if (st.showTexts) {
      const activeGroup = store.activeInstance(st)?.box.group ?? null;
      for (const shape of shown) {
        // Show keypoint names only for the active instance; other instances keep box labels only.
        if (shape.kind === 'point' && shape.group !== null && instanceBoxes.has(shape.group) && shape.group !== activeGroup) continue;
        tag(ctx, shape);
      }
    }
    const ask = st.ask;
    const d = draft.current;
    const color = labelColor(st.active ?? '');
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = color;
    if (ask && 'kind' in ask) {
      if (ask.kind === 'point') {
        ctx.setLineDash([]);
        pointDot(ctx, ask.points[0], color, false, true, canvasBg);
      } else {
        trace(ctx, corners({ id: 0, src: null, group: null, difficult: false, kind: ask.kind, label: '', points: ask.points }), true);
        ctx.stroke();
      }
    } else if (d?.kind === 'rectangle') {
      trace(ctx, corners({ id: 0, src: null, group: null, difficult: false, kind: 'rectangle', label: '', points: rectFrom(d.a, d.b) }), true);
      ctx.stroke();
    } else if (d?.kind === 'polygon') {
      trace(ctx, [...d.points, d.hover], false);
      ctx.stroke();
    } else if (d?.kind === 'mask-polygon') {
      ctx.strokeStyle = activeMaskColor(st);
      trace(ctx, [...d.points, d.hover], false);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    if (d?.kind === 'polygon') handles(ctx, d.points, color, d.points.length >= 3 ? 0 : -1);
    else if (d?.kind === 'mask-polygon') handles(ctx, d.points, activeMaskColor(st), d.points.length >= 3 ? 0 : -1);
    const maskTool = store.isMaskTool(st.tool);
    if (mouse.current && !ask && !panning) {
      if ((st.tool === 'brush' || st.tool === 'eraser') && !st.maskReadOnly) {
        brushCursor(ctx, mouse.current, st.brushRadius * v.scale, st.brushShape);
      } else if (maskTool && !st.maskReadOnly) {
        crossLines(ctx, mouse.current);
      } else if (!maskTool && st.tool !== 'select' && !st.readOnly) {
        crossLines(ctx, mouse.current);
      }
    }
  }

  /** Brush/eraser radius indicator: dark + light outline so it stays visible over any image tone. */
  function brushCursor(ctx: CanvasRenderingContext2D, [x, y]: Point, r: number, shape: 'circle' | 'square') {
    const rad = Math.max(1, r);
    for (const [strokeStyle, lineWidth] of [['rgba(0,0,0,0.85)', 2.5], ['rgba(255,255,255,0.95)', 1.2]] as const) {
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      if (shape === 'square') ctx.rect(x - rad, y - rad, rad * 2, rad * 2);
      else ctx.arc(x, y, rad, 0, 2 * Math.PI);
      ctx.stroke();
    }
  }

  /** Cross lines through the pointer while drawing; black and white dashes show on any image. */
  function crossLines(ctx: CanvasRenderingContext2D, [x, y]: Point) {
    const { w, h } = size.current;
    ctx.lineWidth = 1;
    for (const [color, offset] of [['rgba(255,255,255,0.9)', 0], ['rgba(0,0,0,0.7)', 4]] as const) {
      ctx.setLineDash([4, 4]);
      ctx.lineDashOffset = offset;
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(y) + 0.5);
      ctx.lineTo(w, Math.round(y) + 0.5);
      ctx.moveTo(Math.round(x) + 0.5, 0);
      ctx.lineTo(Math.round(x) + 0.5, h);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
  }

  /** The label name on a colored tab above the shape's top left corner (inside it near the top edge). */
  function tag(ctx: CanvasRenderingContext2D, shape: Shape) {
    const pts = corners(shape).map((p) => toScreen(view.current, p));
    const x = Math.min(...pts.map((p) => p[0]));
    const pad = shape.kind === 'point' ? POINT_R_ACTIVE + 1 : 0;
    const top = Math.min(...pts.map((p) => p[1])) - pad;
    ctx.font = '12px "Segoe UI", system-ui, sans-serif';
    ctx.direction = 'ltr'; // the tab is laid out from its left edge; bidi still orders an Arabic name right to left
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const w = ctx.measureText(shape.label).width + 8;
    const y = top >= 18 ? top - 18 : top + 2 * pad;
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = labelColor(shape.label);
    ctx.fillRect(x, y, w, 18);
    ctx.globalAlpha = 1;
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.strokeText(shape.label, x + 4, y + 9);
    ctx.fillStyle = '#fff';
    ctx.fillText(shape.label, x + 4, y + 9);
  }

  function trace(ctx: CanvasRenderingContext2D, pts: Point[], close: boolean) {
    ctx.beginPath();
    pts.forEach((p, i) => {
      const [x, y] = toScreen(view.current, p);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
    if (close) ctx.closePath();
  }

  /** A point shape: 5 px filled dot (hollow circle outline only when occluded); selected/hovered grows to 7 px. */
  function pointDot(
    ctx: CanvasRenderingContext2D,
    p: Point,
    color: string,
    selected: boolean,
    hovered: boolean,
    bg: string,
    occluded = false,
  ) {
    const [x, y] = toScreen(view.current, p);
    const r = selected || hovered ? POINT_R_ACTIVE : POINT_R;
    if (selected || hovered) {
      ctx.beginPath();
      if (occluded) {
        ctx.arc(x, y, r + 3, 0, 2 * Math.PI);
        ctx.globalAlpha = selected ? 0.35 : 0.2;
        ctx.lineWidth = 3;
        ctx.strokeStyle = color;
        ctx.stroke();
      } else {
        ctx.arc(x, y, POINT_R_ACTIVE + 4, 0, 2 * Math.PI);
        ctx.globalAlpha = selected ? 0.35 : 0.2;
        ctx.fillStyle = color;
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 2 * Math.PI);
    if (occluded) {
      ctx.lineWidth = selected ? 3 : 2;
      ctx.strokeStyle = color;
      ctx.stroke();
    } else if (selected) {
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = color;
      ctx.stroke();
    } else {
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = bg;
      ctx.stroke();
    }
  }

  /** The points of a shape that is not selected. */
  function dots(ctx: CanvasRenderingContext2D, pts: Point[], color: string) {
    ctx.fillStyle = color;
    for (const p of pts) {
      const [x, y] = toScreen(view.current, p);
      ctx.fillRect(x - 2.5, y - 2.5, 5, 5);
    }
  }

  /** The point under the pointer: drag it to move it. */
  function ring(ctx: CanvasRenderingContext2D, p: Point, color: string) {
    const [x, y] = toScreen(view.current, p);
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, 2 * Math.PI);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = color;
    ctx.stroke();
  }

  /** The rotation handle of the selected box or oriented box: a stem from the middle of its top edge (p0–p1) and a knob. */
  function knob(ctx: CanvasRenderingContext2D, shape: Shape, color: string) {
    const [a, b] = corners(shape);
    const [mx, my] = toScreen(view.current, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
    const [x, y] = toScreen(view.current, rotationHandle(shape, HANDLE / view.current.scale));
    ctx.beginPath();
    ctx.moveTo(mx, my);
    ctx.lineTo(x, y);
    ctx.lineWidth = 2;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, 6, 0, 2 * Math.PI);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.stroke();
  }

  /** Square handles; `big` marks the point that closes a polygon. */
  function handles(ctx: CanvasRenderingContext2D, pts: Point[], color: string, big = -1) {
    pts.forEach((p, i) => {
      const [x, y] = toScreen(view.current, p);
      const r = i === big ? 6 : 4;
      ctx.fillStyle = '#fff';
      ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
      ctx.lineWidth = 2;
      ctx.strokeStyle = color;
      ctx.strokeRect(x - r, y - r, 2 * r, 2 * r);
    });
  }

  // Reads the canvas box now: a new image can arrive with a layout change (a notice appears or goes) before the
  // ResizeObserver reports it, and fitting to the old size would leave the image off-center.
  function measure() {
    const canvas = canvasRef.current!;
    const { clientWidth: w, clientHeight: h } = canvas;
    const dpr = devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr)) canvas.width = Math.round(w * dpr);
    if (canvas.height !== Math.round(h * dpr)) canvas.height = Math.round(h * dpr);
    size.current = { w, h };
  }

  function fit() {
    const st = store.getState();
    measure();
    if (!st.bitmap || !size.current.w) return;
    view.current = fitView(st.width, st.height, size.current.w, size.current.h);
    fitted.current = st.bitmap;
    autoFit.current = true;
    publishZoom(view.current.scale);
    requestDraw();
  }

  /** Applies a view the user asked for; from now on a resize keeps it. */
  function setView(next: View) {
    view.current = next;
    autoFit.current = false;
    publishZoom(next.scale);
    requestDraw();
  }

  function command(cmd: ViewCommand) {
    const st = store.getState();
    if (!st.bitmap) return;
    if (cmd === 'fit') return fit();
    measure();
    const { w, h } = size.current;
    if (cmd === 'fitWidth') return setView(fitWidthView(st.width, st.height, w, h));
    const v = view.current;
    const factor = cmd === 'in' ? ZOOM_STEP : cmd === 'out' ? 1 / ZOOM_STEP : (cmd === 'original' ? 1 : cmd) / v.scale;
    setView(zoomAt(v, factor, w / 2, h / 2));
  }

  /** The shape and the point under p among the visible shapes; points come first, then vertices (selected first). */
  function under(p: Point): Hover {
    const st = store.getState();
    const visible = st.shapes.filter((x) => !st.hidden.includes(x.id));
    const tol = GRAB / view.current.scale;
    const selected = visible.find((x) => x.id === st.selected);
    const order = selected ? [selected, ...visible.filter((x) => x !== selected)] : visible;
    const ptTol = POINT_HIT / view.current.scale;
    let bestPt: Shape | null = null;
    let bestDist = ptTol;
    for (const shape of order) {
      if (shape.kind !== 'point') continue;
      const [qx, qy] = shape.points[0];
      const d = Math.hypot(p[0] - qx, p[1] - qy);
      if (d <= bestDist && (d < bestDist || !bestPt)) [bestPt, bestDist] = [shape, d];
    }
    if (bestPt) return { id: bestPt.id, vertex: null };
    for (const shape of order) {
      if (shape.kind === 'point') continue;
      const index = nearestPoint(corners(shape), p, tol);
      if (index >= 0) return { id: shape.id, vertex: { id: shape.id, index } };
    }
    return { id: pick(visible, p)?.id ?? null, vertex: null };
  }

  /** The selected box or oriented box when p is on its rotation handle. */
  function onKnob(p: Point): Shape | null {
    const st = store.getState();
    const shape = st.shapes.find((x) => x.id === st.selected);
    if ((shape?.kind !== 'rotation' && shape?.kind !== 'rectangle') || st.readOnly || st.tool !== 'select' || st.hidden.includes(shape.id)) return null;
    const [x, y] = rotationHandle(shape, HANDLE / view.current.scale);
    return Math.hypot(x - p[0], y - p[1]) <= GRAB / view.current.scale ? shape : null;
  }

  const screenPos = (e: { clientX: number; clientY: number }): Point => {
    const r = canvasRef.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  function finishRect(d: Extract<Draft, { kind: 'rectangle' }>) {
    draft.current = null;
    const [[x0, y0], [x1, y1]] = rectFrom(d.a, d.b);
    const scale = view.current.scale;
    if ((x1 - x0) * scale >= MIN_BOX && (y1 - y0) * scale >= MIN_BOX) {
      // An oriented box starts unturned: its 4 corners from the top left, clockwise (X-AnyLabeling).
      const points: Point[] = d.as === 'rotation' ? [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] : [[x0, y0], [x1, y1]];
      store.addShape(d.as, points, client.current);
    }
    requestDraw();
  }

  function finishPolygon(points: Point[]) {
    draft.current = null;
    if (points.length >= 3) store.addShape('polygon', points, client.current);
    requestDraw();
  }

  function finishMaskPolygon(points: Point[], erase: boolean) {
    draft.current = null;
    const st = store.getState();
    if (points.length >= 3 && st.mask && !st.maskReadOnly) {
      const before = new Uint8Array(st.mask);
      const value = erase ? BACKGROUND_ID : st.activeMaskClass;
      const preserve = erase ? false : st.preserveMask;
      const dirty = rasterizePolygon(st.mask, st.width, st.height, points, value, preserve);
      if (dirty) {
        syncMaskRect(dirty);
        store.commitMaskPatch(extractPatch(before, st.mask, st.width, dirty));
      }
    }
    requestDraw();
  }

  function startPan(sx: number, sy: number) {
    drag.current = { type: 'pan', sx, sy, view: view.current };
    setPanning(true);
  }

  function onPointerDown(e: ReactPointerEvent<HTMLCanvasElement>) {
    const st = store.getState();
    if (!st.bitmap || st.ask) return;
    const [sx, sy] = screenPos(e);
    client.current = [e.clientX, e.clientY];
    const p = toImage(view.current, sx, sy);
    const inside = clampPoint(p, st.width, st.height);
    const tol = GRAB / view.current.scale;
    e.currentTarget.setPointerCapture(e.pointerId);
    if (e.button === 1 || (e.button === 0 && space.current)) return startPan(sx, sy);
    if (e.button !== 0) return;
    const editable = !st.readOnly;
    const canMask = !st.maskReadOnly && !!st.mask;
    const d = draft.current;
    if ((st.tool === 'brush' || st.tool === 'eraser') && canMask && st.mask) {
      const value = st.tool === 'eraser' ? BACKGROUND_ID : st.activeMaskClass;
      const preserve = st.tool === 'eraser' ? false : st.preserveMask;
      const before = new Uint8Array(st.mask);
      const dirty = paintBrushStroke(st.mask, st.width, st.height, p[0], p[1], p[0], p[1], st.brushRadius, st.brushShape, value, preserve);
      strokeRef.current = { before, dirty, last: p, value, preserve };
      if (dirty) syncMaskRect(dirty);
      return requestDraw();
    }
    if (st.tool === 'fill' && canMask && st.mask) {
      const ix = Math.floor(p[0]);
      const iy = Math.floor(p[1]);
      if (ix >= 0 && ix < st.width && iy >= 0 && iy < st.height) {
        const before = new Uint8Array(st.mask);
        const dirty = floodFill(st.mask, st.width, st.height, ix, iy, st.activeMaskClass, st.preserveMask);
        if (dirty) {
          syncMaskRect(dirty);
          store.commitMaskPatch(extractPatch(before, st.mask, st.width, dirty));
        }
      }
      return requestDraw();
    }
    if (st.tool === 'mask-polygon' && canMask) {
      if (d?.kind !== 'mask-polygon') draft.current = { kind: 'mask-polygon', points: [inside], hover: inside };
      else {
        const [fx, fy] = toScreen(view.current, d.points[0]);
        if (d.points.length >= 3 && Math.hypot(fx - sx, fy - sy) <= CLOSE) return finishMaskPolygon(d.points, e.altKey);
        draft.current = { ...d, points: [...d.points, inside] };
      }
      return requestDraw();
    }
    if (store.isMaskTool(st.tool)) return;
    if ((st.tool === 'rectangle' || st.tool === 'rotation') && editable) {
      if (d?.kind === 'rectangle' && d.waiting) return finishRect({ ...d, b: inside });
      draft.current = { kind: 'rectangle', as: st.tool, a: inside, b: inside, down: [sx, sy], dragged: false, waiting: false };
      return requestDraw();
    }
    if (st.tool === 'polygon' && editable) {
      if (d?.kind !== 'polygon') draft.current = { kind: 'polygon', points: [inside], hover: inside };
      else {
        const [fx, fy] = toScreen(view.current, d.points[0]);
        if (d.points.length >= 3 && Math.hypot(fx - sx, fy - sy) <= CLOSE) return finishPolygon(d.points);
        draft.current = { ...d, points: [...d.points, inside] };
      }
      return requestDraw();
    }
    if (st.tool === 'point' && editable) {
      if (p[0] >= 0 && p[1] >= 0 && p[0] <= st.width && p[1] <= st.height) {
        draft.current = { kind: 'point', p, down: [sx, sy], moved: false, shift: e.shiftKey };
      }
      return;
    }
    const turning = editable && onKnob(p);
    if (turning) return void (drag.current = { type: 'rotate', start: p, shape: turning });
    // As AnyLabeling: a point of any shape can be grabbed, which selects that shape.
    const h = under(p);
    const hit = st.shapes.find((x) => x.id === h.id);
    if (hit?.kind === 'point') {
      store.select(hit.id);
      if (editable) drag.current = { type: 'move', start: p, shape: hit };
      return;
    }
    const target = st.shapes.find((x) => x.id === h.vertex?.id);
    if (target && h.vertex && editable) {
      store.select(target.id);
      if (e.shiftKey) {
        const next = removePoint(target, h.vertex.index);
        if (next !== target) store.commit(st.shapes.map((x) => (x.id === next.id ? next : x)));
        hover.current = { id: target.id, vertex: null };
        return requestDraw();
      }
      return void (drag.current = { type: 'point', index: h.vertex.index, shape: target });
    }
    const selected = st.shapes.find((x) => x.id === st.selected && !st.hidden.includes(x.id));
    // Its border counts as the shape, so a double click on an edge keeps it selected.
    if (selected && editable && selected.kind !== 'point' && nearestEdge(corners(selected), p, tol)) {
      return void (drag.current = { type: 'move', start: p, shape: selected });
    }
    if (hit) {
      store.select(hit.id);
      if (editable) drag.current = { type: 'move', start: p, shape: hit };
      return;
    }
    store.select(null);
    startPan(sx, sy);
  }

  function onPointerMove(e: ReactPointerEvent<HTMLCanvasElement>) {
    const st = store.getState();
    const [sx, sy] = screenPos(e);
    const p = toImage(view.current, sx, sy);
    mouse.current = [sx, sy];
    client.current = [e.clientX, e.clientY];
    setCursor(st.bitmap && p[0] >= 0 && p[1] >= 0 && p[0] <= st.width && p[1] <= st.height ? p : null);
    const g = drag.current;
    const d = draft.current;
    const activeStroke = strokeRef.current;
    if (activeStroke && st.mask) {
      const dirty = paintBrushStroke(
        st.mask, st.width, st.height,
        activeStroke.last[0], activeStroke.last[1], p[0], p[1],
        st.brushRadius, st.brushShape, activeStroke.value, activeStroke.preserve,
      );
      activeStroke.last = p;
      if (dirty) {
        activeStroke.dirty = unionRect(activeStroke.dirty, dirty);
        syncMaskRect(dirty);
      }
      return requestDraw();
    }
    if (!g && st.tool === 'select' && st.bitmap) {
      const h = under(p);
      hover.current = h;
      setAim(st.readOnly ? null : onKnob(p) ? 'rotate' : h.vertex ? 'vertex' : h.id !== null ? 'shape' : null);
    }
    if (g?.type === 'pan') {
      view.current = { ...g.view, x: g.view.x + sx - g.sx, y: g.view.y + sy - g.sy };
      autoFit.current = false;
    }
    else if (g?.type === 'move') preview.current = moveShape(g.shape, p[0] - g.start[0], p[1] - g.start[1], st.width, st.height);
    else if (g?.type === 'point') {
      // An oriented box keeps its angle, so a corner inside the image can still push another one out: not shown
      // unless the box already stuck out before the drag.
      const next = moveCorner(g.shape, g.index, clampPoint(p, st.width, st.height));
      if (next.kind !== 'rotation' || insideImage(next, st.width, st.height) || !insideImage(g.shape, st.width, st.height)) {
        preview.current = next;
      }
    } else if (g?.type === 'rotate') {
      const { cx, cy, angle } = obbFrom(corners(g.shape));
      let delta = angleBetween([cx, cy], g.start, p);
      if (e.shiftKey) delta = Math.round((angle + delta) / SNAP) * SNAP - angle;
      const next = rotateShape(g.shape, delta);
      if (insideImage(next, st.width, st.height) || !insideImage(g.shape, st.width, st.height)) preview.current = next;
      bump((n) => n + 1);
    }
    else if (d?.kind === 'rectangle') {
      const moved = (e.buttons & 1) === 1 && Math.hypot(sx - d.down[0], sy - d.down[1]) >= DRAG;
      draft.current = { ...d, b: clampPoint(p, st.width, st.height), dragged: d.dragged || (!d.waiting && moved) };
    } else if (d?.kind === 'polygon' || d?.kind === 'mask-polygon') draft.current = { ...d, hover: clampPoint(p, st.width, st.height) };
    else if (d?.kind === 'point' && Math.hypot(sx - d.down[0], sy - d.down[1]) > POINT_MOVE) draft.current = { ...d, moved: true };
    requestDraw();
  }

  function onPointerUp(e: ReactPointerEvent<HTMLCanvasElement>) {
    if (strokeRef.current) {
      finishStroke();
      return requestDraw();
    }
    const g = drag.current;
    drag.current = null;
    setPanning(false);
    if (g?.type === 'move' || g?.type === 'point' || g?.type === 'rotate') {
      const next = preview.current;
      preview.current = null;
      const changed = next && (
        next.kind !== g.shape.kind ||
        next.points.length !== g.shape.points.length ||
        next.points.some((q, i) => q[0] !== g.shape.points[i]?.[0] || q[1] !== g.shape.points[i]?.[1])
      );
      // Only if the dragged shape is still as it was (no undo, relabel or other image meanwhile).
      const shapes = store.getState().shapes;
      if (next && changed && shapes.includes(g.shape)) store.commit(shapes.map((x) => (x === g.shape ? next : x)));
      return requestDraw();
    }
    const d = draft.current;
    if (d?.kind === 'point') {
      draft.current = null;
      const [sx, sy] = screenPos(e);
      if (e.type === 'pointerup' && !d.moved && Math.hypot(sx - d.down[0], sy - d.down[1]) <= POINT_MOVE) {
        client.current = [e.clientX, e.clientY];
        if (store.activeInstance()) store.placeKeypoint(d.p, d.shift || e.shiftKey);
        else store.addShape('point', [d.p], client.current);
      }
      return requestDraw();
    }
    if (d?.kind === 'rectangle' && !d.waiting) {
      if (d.dragged) finishRect(d);
      else draft.current = { ...d, waiting: true }; // a click: the next click sets the other corner
    }
  }

  function onDoubleClick(e: ReactMouseEvent<HTMLCanvasElement>) {
    const st = store.getState();
    const [sx, sy] = screenPos(e);
    const p = toImage(view.current, sx, sy);
    const tol = GRAB / view.current.scale;
    const d = draft.current;
    // As AnyLabeling: a double click closes the polygon; its second click added the same point again.
    if (d?.kind === 'polygon' || d?.kind === 'mask-polygon') {
      const pts = d.points;
      const twice = pts.length >= 2 && Math.hypot(pts.at(-1)![0] - pts.at(-2)![0], pts.at(-1)![1] - pts.at(-2)![1]) <= tol;
      const points = twice ? pts.slice(0, -1) : pts;
      if (points.length >= 3) {
        if (d.kind === 'polygon') finishPolygon(points);
        else finishMaskPolygon(points, e.altKey);
      } else draft.current = { ...d, points };
      return requestDraw();
    }
    const selected = st.shapes.find((x) => x.id === st.selected);
    if (st.readOnly || st.tool !== 'select' || selected?.kind !== 'polygon') return;
    if (nearestPoint(selected.points, p, tol) >= 0) return;
    const edge = nearestEdge(selected.points, p, tol);
    if (edge) store.commit(st.shapes.map((x) => (x.id === selected.id ? insertPoint(selected, edge.index, edge.point) : x)));
  }

  // Canvas size follows its box, in device pixels.
  useEffect(() => {
    const canvas = canvasRef.current!;
    const observer = new ResizeObserver(() => {
      measure();
      if (fitted.current !== store.getState().bitmap || autoFit.current) fit();
      else draw();
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  // The wheel zooms; registered by hand because React's wheel listener is passive and cannot stop page scrolling.
  useEffect(() => {
    const canvas = canvasRef.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const st = store.getState();
      if (!st.bitmap) return;
      if (!e.deltaY) return;
      if (e.altKey && store.isMaskTool(st.tool)) {
        store.stepBrushRadius(e.deltaY < 0 ? 1 : -1);
        return requestDraw();
      }
      const [sx, sy] = screenPos(e);
      setView(zoomAt(view.current, wheelFactor(e.deltaY, e.deltaMode, e.ctrlKey || e.metaKey, size.current.h), sx, sy));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    onCommand = command;
    return () => {
      canvas.removeEventListener('wheel', onWheel);
      if (onCommand === command) onCommand = null;
    };
  }, []);

  // Keys by physical position (e.code), so R, P, A, D … work on every keyboard layout.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      const input = el?.closest('input');
      const toggle = !!input && (input.type === 'checkbox' || input.type === 'radio' || input.type === 'range');
      if (el?.closest('textarea, select, [contenteditable="true"], dialog') || (input && !toggle)) return;
      if (toggle && CONTROL_KEYS.has(e.code)) return;
      const st = store.getState();
      if (st.ask) return; // the label dialog is open
      const d = draft.current;
      const scale = view.current.scale;
      // Zoom keys by the typed character: on a Turkish keyboard "-" sits where the US "=" is.
      const zoomKey = e.key === '+' || e.key === '=' || e.code === 'NumpadAdd' ? 'in'
        : e.key === '-' || e.code === 'NumpadSubtract' ? 'out' : null;
      if (e.ctrlKey || e.metaKey) {
        if (e.code === 'KeyZ' && !e.shiftKey) {
          // While drawing a polygon Ctrl+Z takes back its last point (AnyLabeling).
          if (d?.kind === 'polygon' || d?.kind === 'mask-polygon') draft.current = d.points.length > 1 ? { ...d, points: d.points.slice(0, -1) } : null;
          else store.undo();
        } else if (e.code === 'KeyY' || (e.code === 'KeyZ' && e.shiftKey)) store.redo();
        else if (e.code === 'KeyS') void store.saveNow();
        else if (e.code === 'KeyD') store.duplicate(10 / scale, 10 / scale);
        else if (e.code === 'KeyC') store.copy();
        else if (e.code === 'KeyV') store.paste();
        else if (e.code === 'KeyE') store.editLabel(client.current);
        else if (e.code === 'KeyJ') store.setTool('select');
        else if (e.code === 'KeyF') command(e.shiftKey ? 'fitWidth' : 'fit');
        else if (e.key === '0' || e.code === 'Numpad0') command('original');
        else if (zoomKey) command(zoomKey);
        else if (!e.altKey && (e.code === 'ArrowLeft' || e.code === 'ArrowRight')) {
          const sel = st.shapes.find((x) => x.id === st.selected);
          if ((sel?.kind !== 'rotation' && sel?.kind !== 'rectangle') || st.readOnly || !st.bitmap || d) return;
          const step = (e.shiftKey ? 10 : 1) * DEG;
          store.rotateSelected(e.code === 'ArrowLeft' ? -step : step);
        }
        else return;
        e.preventDefault(); // also keeps the window's own zoom (Ctrl + / - / 0) off the page
        return requestDraw();
      }
      // Alt+Enter closes mask-polygon in remove mode.
      if (e.altKey && (e.code === 'Enter' || e.code === 'NumpadEnter') && d?.kind === 'mask-polygon') {
        finishMaskPolygon(d.points, true);
        e.preventDefault();
        return requestDraw();
      }
      if (e.altKey) return;
      const canDraw = !!st.bitmap && !st.readOnly;
      const canMask = !!st.bitmap && !st.maskReadOnly && !!st.mask;
      const arrow = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, Point>)[e.code];
      if (arrow) {
        if (st.selected === null || d) return;
        const step = e.shiftKey ? 10 : 1;
        store.nudge(arrow[0] * step, arrow[1] * step);
        return e.preventDefault();
      }
      const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
      // Shift+1–9 toggle an image class before zoom keys (Turkish Q: Shift+4 types '+'); no class there falls through.
      if (e.shiftKey && digit) {
        const name = st.classes[Number(digit[1]) - 1];
        if (name) {
          store.toggleClass(name);
          e.preventDefault();
          return requestDraw();
        }
      }
      if (zoomKey) {
        command(zoomKey);
        return e.preventDefault();
      }
      switch (e.code) {
        case 'Space':
          space.current = true;
          break;
        case 'KeyR':
          if (canDraw) store.setTool('rectangle');
          break;
        case 'KeyP':
          if (canDraw) store.setTool('polygon');
          break;
        case 'KeyO':
          if (canDraw) store.setTool('rotation');
          break;
        case 'KeyK':
          if (canDraw) store.setTool('point');
          break;
        case 'KeyB':
          if (canMask) store.setTool('brush');
          break;
        case 'KeyE':
          if (canMask) store.setTool('eraser');
          break;
        case 'KeyG':
          if (canMask) store.setTool('fill');
          break;
        case 'KeyL':
          if (canMask) store.setTool('mask-polygon');
          break;
        case 'BracketLeft':
          store.stepBrushRadius(-1);
          break;
        case 'BracketRight':
          store.stepBrushRadius(1);
          break;
        case 'KeyM':
          if (e.shiftKey) store.togglePreserveMask();
          else store.toggleMaskVisible();
          break;
        case 'KeyI':
          store.selectMaskClass(IGNORE_ID);
          break;
        case 'Digit0':
        case 'Numpad0':
          if (!e.shiftKey && store.isMaskTool(st.tool)) store.selectMaskClass(BACKGROUND_ID);
          else return;
          break;
        case 'KeyH':
          if (canDraw && !d && st.shapes.find((x) => x.id === st.selected)?.kind === 'point') store.toggleDifficult();
          else return;
          break;
        case 'KeyN':
          if (canDraw && !d && store.activeInstance()) store.skipNextKeypoint();
          else return;
          break;
        case 'KeyZ':
        case 'KeyX':
        case 'KeyC':
        case 'KeyV': {
          // With a box or oriented box selected in select mode these turn it; otherwise V is the edit tool (AnyLabeling).
          const sel = st.shapes.find((x) => x.id === st.selected);
          if (st.tool === 'select' && (sel?.kind === 'rotation' || sel?.kind === 'rectangle') && !d) store.rotateSelected(TURN[e.code]);
          else if (e.code === 'KeyV') store.setTool('select');
          else return;
          break;
        }
        case 'Escape':
          if (strokeRef.current) {
            finishStroke();
          } else if (drag.current) {
            drag.current = null;
            preview.current = null;
            setPanning(false);
            bump((n) => n + 1);
          } else if (d) draft.current = null;
          else if (st.tool !== 'select') store.setTool('select');
          else store.select(null);
          break;
        case 'Enter':
        case 'NumpadEnter':
          if (d?.kind === 'polygon') finishPolygon(d.points);
          else if (d?.kind === 'mask-polygon') finishMaskPolygon(d.points, false);
          else return;
          break;
        case 'Backspace': {
          // Drawing: the last point. Over a point of the selected polygon: that point (AnyLabeling). Else the shape.
          const v = hover.current.vertex;
          const target = st.shapes.find((x) => x.id === v?.id && x.id === st.selected);
          if (d?.kind === 'polygon' || d?.kind === 'mask-polygon') draft.current = d.points.length > 1 ? { ...d, points: d.points.slice(0, -1) } : null;
          else if (target?.kind === 'polygon' && v) {
            const next = removePoint(target, v.index);
            if (next !== target) store.commit(st.shapes.map((x) => (x === target ? next : x)));
            hover.current = { id: target.id, vertex: null };
          } else store.deleteSelected();
          break;
        }
        case 'Delete':
          store.deleteSelected();
          break;
        case 'KeyA':
          void store.step(-1);
          break;
        case 'KeyD':
          void store.step(1);
          break;
        case 'KeyF':
          fit();
          break;
        default: {
          // 1–9 pick a semantic class while a mask tool is active, or a vector label otherwise.
          if (e.shiftKey || !digit) return;
          const idx = Number(digit[1]) - 1;
          if (store.isMaskTool(st.tool)) {
            const cls = st.semanticSchema?.classes[idx];
            if (!cls) return;
            store.selectMaskClass(cls.id);
          } else {
            const name = st.labels[idx];
            if (!name) return;
            store.chooseLabel(name);
          }
        }
      }
      e.preventDefault();
      requestDraw();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') space.current = false;
    };
    const onBlur = () => (space.current = false);
    addEventListener('keydown', onKeyDown);
    addEventListener('keyup', onKeyUp);
    addEventListener('blur', onBlur);
    return () => {
      removeEventListener('keydown', onKeyDown);
      removeEventListener('keyup', onKeyUp);
      removeEventListener('blur', onBlur);
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, []);

  // Subscribe to dirty-rect notifications from mask undo/redo/load.
  useEffect(() => {
    return store.onMaskDirty((rect) => {
      lutRef.current = buildLut(store.getState().semanticSchema?.classes ?? []);
      syncMaskRect(rect);
      requestDraw();
    });
  }, []);

  // Rebuild LUT and sync full offscreen mask whenever the open mask buffer or semantic class table changes.
  useEffect(() => {
    lutRef.current = buildLut(s.semanticSchema?.classes ?? []);
    syncMaskRect(null);
    requestDraw();
  }, [s.mask, s.semanticSchema]);

  // A new image is fitted; a tool or image change drops a half-drawn shape or finishes an active stroke.
  useEffect(() => {
    if (strokeRef.current) finishStroke();
    draft.current = null;
    drag.current = null;
    preview.current = null;
    setPanning(false);
    hover.current = { id: null, vertex: null };
    setAim(null);
    if (s.bitmap !== fitted.current) fit();
  }, [s.bitmap, s.tool]);
  useEffect(requestDraw);

  const num = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format;
  const percent = new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 0 }).format;
  const maskTool = store.isMaskTool(s.tool);
  const drawing = maskTool ? !s.maskReadOnly : s.tool !== 'select' && !s.readOnly;
  const chosen = s.shapes.find((x) => x.id === s.selected);
  // While a box is being turned its preview shows the angle (each rotate move bumps a render tick).
  const active = chosen && preview.current?.id === chosen.id ? preview.current : chosen;
  const turned = active?.kind === 'rotation' ? active : null;
  const placing = s.tool === 'point' && !s.readOnly && !!store.activeInstance(s);
  const activeSemName =
    s.activeMaskClass === IGNORE_ID ? t('screen.image-2d.sem.ignore')
    : s.activeMaskClass === BACKGROUND_ID ? t('screen.image-2d.sem.background')
    : (s.semanticSchema?.classes.find((c) => c.id === s.activeMaskClass)?.name ?? `#${s.activeMaskClass}`);
  return (
    <div className="editor-canvas-wrap">
      <div className="editor-canvas">
        <canvas
          ref={canvasRef}
          className={panning ? 'panning' : drawing ? 'draw' : aim ?? undefined}
          role="img"
          aria-label={name}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onPointerLeave={() => {
            mouse.current = null;
            if (!drag.current) hover.current = { id: null, vertex: null };
            setCursor(null);
            requestDraw();
          }}
          onDoubleClick={onDoubleClick}
          onContextMenu={(e) => e.preventDefault()}
        />
      </div>
      <p className="editor-status">
        {s.bitmap && <span>{fill(t('screen.image-2d.size'), { width: num(s.width), height: num(s.height) })}</span>}
        {s.bitmap && <span>{fill(t('screen.image-2d.zoom'), { zoom: percent(zoom) })}</span>}
        {cursor && <span>{fill(t('screen.image-2d.cursor'), { x: num(cursor[0]), y: num(cursor[1]) })}</span>}
        {turned && <span>{fill(t('screen.image-2d.angle'), { angle: num(degrees(turned)) })}</span>}
        {placing && (
          <span className="editor-status-kp">
            {s.nextKey ? fill(t('screen.image-2d.kp.next'), { name: s.nextKey }) : t('screen.image-2d.kp.allPlaced')}
          </span>
        )}
        {maskTool && s.bitmap && (
          <span>
            {fill(t('screen.image-2d.sem.status'), {
              name: activeSemName,
              id: num(s.activeMaskClass),
            })}
          </span>
        )}
        {(s.tool === 'brush' || s.tool === 'eraser') && s.bitmap && (
          <span>{fill(t('screen.image-2d.sem.radiusValue'), { px: num(s.brushRadius) })}</span>
        )}
      </p>
    </div>
  );
}
