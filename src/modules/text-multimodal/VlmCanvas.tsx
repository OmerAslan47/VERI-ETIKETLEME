import {
  useEffect,
  useRef,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { AgentAction } from '../../bridge.ts';
import { fill, type Lang, type Translate } from '../../i18n/index.ts';
import {
  clampPoint,
  fitView,
  rectFrom,
  toImage,
  toScreen,
  wheelFactor,
  zoomAt,
  ZOOM_STEP,
  type Point,
  type View,
} from '../image-2d/geometry.ts';
import { hitVlmRegion, regionColor, summarizeAction, type VlmRegion } from './vlm-helpers.ts';
import * as store from './vlm-store.ts';

const MIN_BOX_PX = 3;
const POINT_HIT_PX = 9;
const HANDLE_HIT_PX = 8;
const POINT_MOVE_PX = 4;

type ViewCmd = 'in' | 'out' | 'fit';
let commandHandler: ((cmd: ViewCmd) => void) | null = null;
export const vlmViewCommand = (cmd: ViewCmd) => commandHandler?.(cmd);

let zoomVal = 1;
const zoomSubs = new Set<() => void>();
export const vlmZoomStore = {
  get: () => zoomVal,
  subscribe: (fn: () => void) => {
    zoomSubs.add(fn);
    return () => void zoomSubs.delete(fn);
  },
};
function setZoomVal(z: number) {
  if (Math.abs(z - zoomVal) < 1e-4) return;
  zoomVal = z;
  zoomSubs.forEach((fn) => fn());
}

type Draft =
  | { kind: 'bbox'; a: Point; b: Point; down: Point }
  | { kind: 'point'; p: Point; down: Point; moved: boolean };

type Drag =
  | { type: 'pan'; sx: number; sy: number; view: View }
  | { type: 'move'; id: string; startImg: Point; orig: Point[]; kind: 'bbox' | 'point' }
  | { type: 'corner'; id: string; cornerIdx: number; orig: Point[] };

function drawArrow(ctx: CanvasRenderingContext2D, from: Point, to: Point, color: string, dashed: boolean) {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const angle = Math.atan2(dy, dx);
  const head = 12;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 2.5;
  ctx.setLineDash(dashed ? [6, 4] : []);
  ctx.beginPath();
  ctx.moveTo(from[0], from[1]);
  ctx.lineTo(to[0], to[1]);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(to[0], to[1]);
  ctx.lineTo(to[0] - head * Math.cos(angle - Math.PI / 6), to[1] - head * Math.sin(angle - Math.PI / 6));
  ctx.lineTo(to[0] - head * Math.cos(angle + Math.PI / 6), to[1] - head * Math.sin(angle + Math.PI / 6));
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawPill(ctx: CanvasRenderingContext2D, text: string, sx: number, sy: number, bg: string, fg = '#ffffff') {
  ctx.save();
  ctx.font = '600 11px system-ui, -apple-system, Segoe UI, sans-serif';
  const metrics = ctx.measureText(text);
  const padX = 5;
  const h = 18;
  const w = metrics.width + padX * 2;
  const y = sy - h - 3 < 2 ? sy + 4 : sy - h - 3;
  const x = Math.max(2, sx);
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 4);
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + padX, y + h / 2);
  ctx.restore();
}

function drawActionOverlay(
  ctx: CanvasRenderingContext2D,
  view: View,
  action: AgentAction,
  color: string,
  dashed: boolean,
  badgePrefix: string,
  fallbackY: number,
) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = dashed ? 2 : 2.5;
  ctx.setLineDash(dashed ? [6, 4] : []);

  let anchor: Point | null = null;

  if (action.bbox) {
    const [x1, y1, x2, y2] = action.bbox;
    const p1 = toScreen(view, [x1, y1]);
    const p2 = toScreen(view, [x2, y2]);
    ctx.strokeRect(p1[0], p1[1], p2[0] - p1[0], p2[1] - p1[1]);
    ctx.save();
    ctx.globalAlpha = dashed ? 0.1 : 0.16;
    ctx.fillRect(p1[0], p1[1], p2[0] - p1[0], p2[1] - p1[1]);
    ctx.restore();
    anchor = p1;
  }

  if (action.type === 'drag' && action.point && action.to) {
    const from = toScreen(view, action.point);
    const to = toScreen(view, action.to);
    drawArrow(ctx, from, to, color, dashed);
    anchor = anchor ?? from;
  } else if (action.point) {
    const c = toScreen(view, action.point);
    const r = 10;
    ctx.beginPath();
    ctx.arc(c[0], c[1], r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(c[0] - r - 4, c[1]);
    ctx.lineTo(c[0] + r + 4, c[1]);
    ctx.moveTo(c[0], c[1] - r - 4);
    ctx.lineTo(c[0], c[1] + r + 4);
    ctx.stroke();
    anchor = anchor ?? [c[0] + r + 4, c[1]];
  }

  ctx.restore();

  const label = `${badgePrefix}: ${summarizeAction(action)}`;
  const [lx, ly] = anchor ?? [10, fallbackY];
  drawPill(ctx, label, lx, ly, color);
}

export default function VlmCanvas({ t, lang }: { t: Translate; lang: Lang }) {
  const s = useSyncExternalStore(store.subscribe, store.getState);
  const nf = new Intl.NumberFormat(lang);
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const view = useRef<View>({ scale: 1, x: 0, y: 0 });
  const size = useRef({ w: 0, h: 0 });
  const fittedBitmap = useRef<ImageBitmap | null>(null);
  const autoFit = useRef(true);
  const draft = useRef<Draft | null>(null);
  const drag = useRef<Drag | null>(null);
  const preview = useRef<{ id: string; points: Point[] } | null>(null);
  const hoverId = useRef<string | null>(null);
  const mouse = useRef<Point | null>(null);
  const spaceDown = useRef(false);
  const raf = useRef(0);

  const requestDraw = () => {
    if (!raf.current) {
      raf.current = requestAnimationFrame(() => {
        raf.current = 0;
        draw();
      });
    }
  };

  function fitNow() {
    const st = store.getState();
    if (!st.bitmap || size.current.w <= 0 || size.current.h <= 0) return;
    view.current = fitView(st.bitmap.width, st.bitmap.height, size.current.w, size.current.h);
    autoFit.current = true;
    setZoomVal(view.current.scale);
    requestDraw();
  }

  function draw() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { w, h } = size.current;
    if (w <= 0 || h <= 0) return;

    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const st = store.getState();
    const bm = st.bitmap;
    if (!bm) return;

    if (fittedBitmap.current !== bm) {
      fittedBitmap.current = bm;
      view.current = fitView(bm.width, bm.height, w, h);
      autoFit.current = true;
      setZoomVal(view.current.scale);
    }

    const v = view.current;
    ctx.imageSmoothingEnabled = v.scale < 2;
    ctx.drawImage(bm, v.x, v.y, bm.width * v.scale, bm.height * v.scale);

    // Subtle image frame border
    ctx.strokeStyle = 'rgba(128,128,128,0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(v.x, v.y, bm.width * v.scale, bm.height * v.scale);

    // Crosshair lines when drawing bbox or point
    if ((st.tool === 'bbox' || st.tool === 'point') && mouse.current && !drag.current) {
      const [mx, my] = mouse.current;
      ctx.save();
      ctx.strokeStyle = 'rgba(20, 108, 67, 0.55)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(mx, 0);
      ctx.lineTo(mx, h);
      ctx.moveTo(0, my);
      ctx.lineTo(w, my);
      ctx.stroke();
      ctx.restore();
    }

    if (st.mode === 'image-chat') {
      const prev = preview.current;
      for (const r of st.regions) {
        const pts = prev && prev.id === r.id ? prev.points : r.points;
        const selected = st.selectedRegionId === r.id;
        const hovered = hoverId.current === r.id;
        const color = regionColor(r.label || r.id);
        const pending = r.review === 'pending';

        ctx.save();
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = selected ? 2.5 : hovered ? 2 : 1.75;
        ctx.setLineDash(pending ? [6, 4] : []);

        if (r.type === 'bbox') {
          const p1 = toScreen(v, pts[0]);
          const p2 = toScreen(v, pts[1]);
          ctx.strokeRect(p1[0], p1[1], p2[0] - p1[0], p2[1] - p1[1]);
          if (selected || hovered) {
            ctx.save();
            ctx.globalAlpha = selected ? 0.18 : 0.1;
            ctx.fillRect(p1[0], p1[1], p2[0] - p1[0], p2[1] - p1[1]);
            ctx.restore();
          }
          if (selected) {
            ctx.setLineDash([]);
            const corners: Point[] = [p1, [p2[0], p1[1]], p2, [p1[0], p2[1]]];
            for (const c of corners) {
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(c[0] - 4, c[1] - 4, 8, 8);
              ctx.strokeRect(c[0] - 4, c[1] - 4, 8, 8);
            }
          }
          const tag = pending ? `[${r.id}] ${r.label} ?` : `[${r.id}] ${r.label}`;
          drawPill(ctx, tag, p1[0], p1[1], color);
        } else {
          const c = toScreen(v, pts[0]);
          const rad = selected || hovered ? 7 : 5;
          ctx.beginPath();
          ctx.arc(c[0], c[1], rad, 0, Math.PI * 2);
          ctx.fill();
          ctx.setLineDash([]);
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.5;
          ctx.stroke();
          if (pending) {
            ctx.setLineDash([4, 3]);
            ctx.strokeStyle = color;
            ctx.beginPath();
            ctx.arc(c[0], c[1], rad + 4, 0, Math.PI * 2);
            ctx.stroke();
          }
          const tag = pending ? `[${r.id}] ${r.label} ?` : `[${r.id}] ${r.label}`;
          drawPill(ctx, tag, c[0] + rad + 4, c[1], color);
        }
        ctx.restore();
      }
    } else {
      // Trajectory mode: original dashed red, corrected solid green
      const step = st.steps[st.stepIndex];
      const rev = st.review[st.stepIndex];
      if (step) {
        drawActionOverlay(ctx, v, step.action, '#dc2626', true, t('screen.text-multimodal.vlm.origAction'), 24);
      }
      if (rev?.correctedAction) {
        drawActionOverlay(ctx, v, rev.correctedAction, '#16a34a', false, t('screen.text-multimodal.vlm.corrAction'), 48);
      }
    }

    // Active draft box
    if (draft.current?.kind === 'bbox') {
      const [p1, p2] = rectFrom(toScreen(v, draft.current.a), toScreen(v, draft.current.b));
      ctx.save();
      ctx.strokeStyle = st.mode === 'trajectory' ? '#16a34a' : '#146c43';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(p1[0], p1[1], p2[0] - p1[0], p2[1] - p1[1]);
      ctx.restore();
    }
  }

  useEffect(() => {
    commandHandler = (cmd) => {
      const st = store.getState();
      if (!st.bitmap) return;
      if (cmd === 'fit') {
        fitNow();
        return;
      }
      const cx = size.current.w / 2;
      const cy = size.current.h / 2;
      view.current = zoomAt(view.current, cmd === 'in' ? ZOOM_STEP : 1 / ZOOM_STEP, cx, cy);
      autoFit.current = false;
      setZoomVal(view.current.scale);
      requestDraw();
    };
    return () => {
      commandHandler = null;
    };
  }, []);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      size.current = { w: Math.max(1, Math.floor(rect.width)), h: Math.max(1, Math.floor(rect.height)) };
      if (autoFit.current && store.getState().bitmap) {
        const bm = store.getState().bitmap!;
        view.current = fitView(bm.width, bm.height, size.current.w, size.current.h);
        setZoomVal(view.current.scale);
      }
      requestDraw();
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (raf.current) cancelAnimationFrame(raf.current);
    };
  }, []);

  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      const canvas = canvasRef.current;
      if (!canvas || !store.getState().bitmap) return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const factor = wheelFactor(e.deltaY, e.deltaMode, e.ctrlKey);
      view.current = zoomAt(view.current, factor, sx, sy);
      autoFit.current = false;
      setZoomVal(view.current.scale);
      requestDraw();
    };
    const el = canvasRef.current;
    el?.addEventListener('wheel', onWheel, { passive: false });
    return () => el?.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement)) {
        spaceDown.current = true;
      }
      if (e.code === 'Escape') {
        if (draft.current || drag.current) {
          draft.current = null;
          drag.current = null;
          preview.current = null;
          requestDraw();
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') spaceDown.current = false;
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  // Redraw when store state updates
  useEffect(() => {
    requestDraw();
  }, [s.bitmap, s.regions, s.selectedRegionId, s.tool, s.mode, s.steps, s.review, s.stepIndex]);

  function screenPos(e: ReactPointerEvent<HTMLCanvasElement>): Point {
    const rect = e.currentTarget.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }

  function findCornerHit(reg: VlmRegion, spt: Point): number {
    if (reg.type !== 'bbox') return -1;
    const [[x1, y1], [x2, y2]] = reg.points;
    const corners: Point[] = [
      toScreen(view.current, [x1, y1]),
      toScreen(view.current, [x2, y1]),
      toScreen(view.current, [x2, y2]),
      toScreen(view.current, [x1, y2]),
    ];
    for (let i = 0; i < 4; i++) {
      if (Math.hypot(spt[0] - corners[i][0], spt[1] - corners[i][1]) <= HANDLE_HIT_PX) return i;
    }
    return -1;
  }

  function onPointerDown(e: ReactPointerEvent<HTMLCanvasElement>) {
    const st = store.getState();
    if (!st.bitmap) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const spt = screenPos(e);
    mouse.current = spt;

    // Middle button or Space -> pan
    if (e.button === 1 || spaceDown.current) {
      drag.current = { type: 'pan', sx: spt[0], sy: spt[1], view: { ...view.current } };
      return;
    }
    if (e.button !== 0) return;

    const imgPt = clampPoint(toImage(view.current, spt[0], spt[1]), st.bitmap.width, st.bitmap.height);

    if (st.tool === 'bbox' && !st.readOnly) {
      draft.current = { kind: 'bbox', a: imgPt, b: imgPt, down: spt };
      requestDraw();
      return;
    }

    if (st.tool === 'point' && !st.readOnly) {
      draft.current = { kind: 'point', p: imgPt, down: spt, moved: false };
      return;
    }

    // Select tool
    if (st.mode === 'image-chat' && !st.readOnly) {
      if (st.selectedRegionId) {
        const sel = st.regions.find((r) => r.id === st.selectedRegionId);
        if (sel) {
          const ci = findCornerHit(sel, spt);
          if (ci >= 0) {
            drag.current = { type: 'corner', id: sel.id, cornerIdx: ci, orig: sel.points };
            preview.current = { id: sel.id, points: sel.points };
            return;
          }
        }
      }
      const rawImg = toImage(view.current, spt[0], spt[1]);
      const hit = hitVlmRegion(st.regions, rawImg, POINT_HIT_PX / view.current.scale);
      if (hit) {
        store.selectRegion(hit.id);
        drag.current = { type: 'move', id: hit.id, startImg: rawImg, orig: hit.points, kind: hit.type };
        preview.current = { id: hit.id, points: hit.points };
        requestDraw();
        return;
      }
      store.selectRegion(null);
    }

    // Pan on empty space
    drag.current = { type: 'pan', sx: spt[0], sy: spt[1], view: { ...view.current } };
  }

  function onPointerMove(e: ReactPointerEvent<HTMLCanvasElement>) {
    const st = store.getState();
    if (!st.bitmap) return;
    const spt = screenPos(e);
    mouse.current = spt;

    if (drag.current) {
      const d = drag.current;
      if (d.type === 'pan') {
        view.current = {
          scale: d.view.scale,
          x: d.view.x + (spt[0] - d.sx),
          y: d.view.y + (spt[1] - d.sy),
        };
        autoFit.current = false;
        requestDraw();
        return;
      }
      const rawImg = toImage(view.current, spt[0], spt[1]);
      const w = st.bitmap.width;
      const h = st.bitmap.height;
      if (d.type === 'move') {
        const dx = rawImg[0] - d.startImg[0];
        const dy = rawImg[1] - d.startImg[1];
        if (d.kind === 'point') {
          preview.current = { id: d.id, points: [clampPoint([d.orig[0][0] + dx, d.orig[0][1] + dy], w, h)] };
        } else {
          const [[x1, y1], [x2, y2]] = d.orig;
          const bw = x2 - x1;
          const bh = y2 - y1;
          const nx1 = Math.min(Math.max(x1 + dx, 0), Math.max(0, w - bw));
          const ny1 = Math.min(Math.max(y1 + dy, 0), Math.max(0, h - bh));
          preview.current = { id: d.id, points: [[nx1, ny1], [nx1 + bw, ny1 + bh]] };
        }
        requestDraw();
        return;
      }
      if (d.type === 'corner') {
        const [[x1, y1], [x2, y2]] = d.orig;
        const corners: Point[] = [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];
        const opp = corners[(d.cornerIdx + 2) % 4];
        const cur = clampPoint(rawImg, w, h);
        preview.current = { id: d.id, points: rectFrom(opp, cur) };
        requestDraw();
        return;
      }
    }

    if (draft.current) {
      if (draft.current.kind === 'bbox') {
        draft.current.b = clampPoint(toImage(view.current, spt[0], spt[1]), st.bitmap.width, st.bitmap.height);
        requestDraw();
        return;
      }
      if (draft.current.kind === 'point') {
        if (Math.hypot(spt[0] - draft.current.down[0], spt[1] - draft.current.down[1]) > POINT_MOVE_PX) {
          draft.current.moved = true;
        }
        return;
      }
    }

    // Hover hit test without triggering any React re-render
    if (st.mode === 'image-chat') {
      const rawImg = toImage(view.current, spt[0], spt[1]);
      const hit = hitVlmRegion(st.regions, rawImg, POINT_HIT_PX / view.current.scale);
      const nextHover = hit?.id ?? null;
      if (nextHover !== hoverId.current) {
        hoverId.current = nextHover;
        requestDraw();
      }
    } else if (st.tool === 'bbox' || st.tool === 'point') {
      requestDraw();
    }
  }

  function onPointerUp(e: ReactPointerEvent<HTMLCanvasElement>) {
    const st = store.getState();
    const spt = screenPos(e);

    if (drag.current) {
      const d = drag.current;
      drag.current = null;
      if ((d.type === 'move' || d.type === 'corner') && preview.current) {
        const moved = preview.current;
        preview.current = null;
        const changed =
          moved.points.length !== d.orig.length ||
          moved.points.some((pt, i) => Math.abs(pt[0] - d.orig[i][0]) > 0.01 || Math.abs(pt[1] - d.orig[i][1]) > 0.01);
        if (changed) store.updateRegionPoints(moved.id, moved.points);
        requestDraw();
      }
      return;
    }

    if (draft.current) {
      const dr = draft.current;
      draft.current = null;
      if (dr.kind === 'bbox') {
        const span = Math.hypot(spt[0] - dr.down[0], spt[1] - dr.down[1]);
        if (span >= MIN_BOX_PX) {
          if (st.mode === 'image-chat') store.addBboxRegion(dr.a, dr.b);
          else store.setCorrectionBbox(dr.a, dr.b);
        }
      } else if (dr.kind === 'point' && !dr.moved) {
        if (st.mode === 'image-chat') store.addPointRegion(dr.p);
        else store.setCorrectionPoint(dr.p);
      }
      requestDraw();
    }
  }

  function onPointerLeave() {
    mouse.current = null;
    if (hoverId.current !== null) {
      hoverId.current = null;
    }
    requestDraw();
  }

  return (
    <div ref={wrapRef} className="vlm-canvas-wrap" dir="ltr">
      {s.bitmap ? (
        <canvas
          ref={canvasRef}
          className={`vlm-canvas tool-${s.tool}`}
          dir="ltr"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={onPointerLeave}
        />
      ) : (
        <div className="vlm-canvas-empty">
          {s.stepImageError
            ? t(s.stepImageError)
            : s.loading || s.stepImageLoading
              ? t('screen.text-multimodal.vlm.loading')
              : t('screen.text-multimodal.vlm.noImage')}
        </div>
      )}
      {s.bitmap && (
        <div className="vlm-canvas-meta" dir="ltr">
          <span>
            {fill(t('screen.text-multimodal.vlm.dims'), { w: nf.format(s.width), h: nf.format(s.height) })}
          </span>
        </div>
      )}
    </div>
  );
}
