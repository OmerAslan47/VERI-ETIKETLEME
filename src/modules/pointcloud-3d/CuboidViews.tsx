// Three orthographic local-frame projection panels (top, side, front) for the selected cuboid.
// Dragging an edge resizes only that face (opposite face stays fixed); dragging inside translates;
// top panel includes a rotation handle. Pointerup reads the latest drag preview from a ref, never React state.
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { Pc3dCuboid } from '../../bridge.ts';
import type { Translate } from '../../i18n/index.ts';
import {
  PROJ_MAX_POINTS,
  cloneCuboid,
  extractNearbyPoints,
  moveCuboidLocal,
  normYaw,
  resizeCuboidFace,
} from './pc3d-core.ts';
import * as store from './store.ts';
import type { CloudBuffers } from './store.ts';

type ProjAxis = 'top' | 'side' | 'front';
type EdgeName = 'left' | 'right' | 'top' | 'bottom';

const AXES: readonly ProjAxis[] = ['top', 'side', 'front'];
const ROTATE_HANDLE_OFFSET = 16;

interface PanelView {
  width: number;
  height: number;
  cx: number;
  cy: number;
  pxPerMeter: number;
  refCenter: [number, number, number];
  refYaw: number;
}

interface PanelHandles {
  center: [number, number];
  edges: Record<EdgeName, [number, number]>;
  rotate?: [number, number];
}

interface ActiveDrag {
  axis: ProjAxis;
  pointerId: number;
  mode: 'edge' | 'move' | 'rotate';
  edge?: EdgeName;
  startCuboid: Pc3dCuboid;
  startX: number;
  startY: number;
  view: PanelView;
}

function panelDimensions(axis: ProjAxis, cuboid: Pc3dCuboid): { boxU: number; boxV: number } {
  if (axis === 'top') return { boxU: cuboid.size[1], boxV: cuboid.size[0] };
  if (axis === 'side') return { boxU: cuboid.size[0], boxV: cuboid.size[2] };
  return { boxU: cuboid.size[1], boxV: cuboid.size[2] };
}

function computePanelView(axis: ProjAxis, cuboid: Pc3dCuboid, width: number, height: number): PanelView {
  const { boxU, boxV } = panelDimensions(axis, cuboid);
  const spanU = boxU + 2 * Math.max(1, boxU * 0.3);
  const spanV = boxV + 2 * Math.max(1, boxV * 0.3);
  const pxPerMeter = Math.max(2, Math.min((width - 24) / spanU, (height - 34) / spanV));
  return {
    width,
    height,
    cx: width * 0.5,
    cy: height * 0.5,
    pxPerMeter,
    refCenter: [cuboid.center[0], cuboid.center[1], cuboid.center[2]],
    refYaw: cuboid.yaw,
  };
}

/** Projects a local (lx, ly, lz) point in the panel's reference frame to panel (u, v) meters. */
function localToUV(axis: ProjAxis, lx: number, ly: number, lz: number): [number, number] {
  if (axis === 'top') return [-ly, lx]; // local x up, local y left
  if (axis === 'side') return [lx, lz]; // local x right, z up
  return [ly, lz]; // front: viewer in front -> local y right, z up
}

/** Computes draft cuboid's center offset relative to view's frozen reference frame in local (lx, ly, lz). */
function draftLocalOffset(draft: Pc3dCuboid, view: PanelView): [number, number, number] {
  const dx = draft.center[0] - view.refCenter[0];
  const dy = draft.center[1] - view.refCenter[1];
  const dz = draft.center[2] - view.refCenter[2];
  const cos = Math.cos(view.refYaw);
  const sin = Math.sin(view.refYaw);
  return [dx * cos + dy * sin, -dx * sin + dy * cos, dz];
}

function computeHandles(axis: ProjAxis, draft: Pc3dCuboid, view: PanelView): {
  handles: PanelHandles;
  boxRect: { x0: number; y0: number; x1: number; y1: number };
} {
  const [olx, oly, olz] = draftLocalOffset(draft, view);
  const [cu, cv] = localToUV(axis, olx, oly, olz);
  const { boxU, boxV } = panelDimensions(axis, draft);
  const centerX = view.cx + cu * view.pxPerMeter;
  const centerY = view.cy - cv * view.pxPerMeter;
  const halfW = boxU * 0.5 * view.pxPerMeter;
  const halfH = boxV * 0.5 * view.pxPerMeter;

  const x0 = centerX - halfW;
  const x1 = centerX + halfW;
  const y0 = centerY - halfH;
  const y1 = centerY + halfH;

  const round1 = (n: number) => Math.round(n * 10) / 10;
  const handles: PanelHandles = {
    center: [round1(centerX), round1(centerY)],
    edges: {
      left: [round1(x0), round1(centerY)],
      right: [round1(x1), round1(centerY)],
      top: [round1(centerX), round1(y0)],
      bottom: [round1(centerX), round1(y1)],
    },
  };

  if (axis === 'top') {
    const dYaw = draft.yaw - view.refYaw;
    // Heading in top panel starts straight UP (0, -1); +dYaw rotates CCW toward LEFT (-1, 0).
    const hx = -Math.sin(dYaw);
    const hy = -Math.cos(dYaw);
    const dist = halfH + ROTATE_HANDLE_OFFSET;
    const rx = Math.max(8, Math.min(view.width - 8, centerX + hx * dist));
    const ry = Math.max(8, Math.min(view.height - 8, centerY + hy * dist));
    handles.rotate = [round1(rx), round1(ry)];
  }

  return { handles, boxRect: { x0, y0, x1, y1 } };
}

function drawProjection(
  axis: ProjAxis,
  canvas: HTMLCanvasElement,
  container: HTMLDivElement,
  nearbyWorld: Float32Array,
  draft: Pc3dCuboid,
  view: PanelView,
  color: string,
): PanelHandles {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(view.width * dpr));
  const h = Math.max(1, Math.round(view.height * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  const { handles, boxRect } = computeHandles(axis, draft, view);
  container.dataset.handles = JSON.stringify(handles);
  if (!ctx) return handles;

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = '#12161b';
  ctx.fillRect(0, 0, view.width, view.height);

  // Subtle center crosshair
  ctx.strokeStyle = 'rgba(160, 175, 190, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, view.cy);
  ctx.lineTo(view.width, view.cy);
  ctx.moveTo(view.cx, 0);
  ctx.lineTo(view.cx, view.height);
  ctx.stroke();

  // Draw nearby points in view's reference local frame, highlighting points inside draft cuboid
  const n = nearbyWorld.length / 3;
  const rcx = view.refCenter[0];
  const rcy = view.refCenter[1];
  const rcz = view.refCenter[2];
  const rCos = Math.cos(view.refYaw);
  const rSin = Math.sin(view.refYaw);

  const dcx = draft.center[0];
  const dcy = draft.center[1];
  const dcz = draft.center[2];
  const dCos = Math.cos(draft.yaw);
  const dSin = Math.sin(draft.yaw);
  const hx = draft.size[0] * 0.5;
  const hy = draft.size[1] * 0.5;
  const hz = draft.size[2] * 0.5;
  const scale = view.pxPerMeter;

  // Draw outside points first, then inside points in bright accent color
  for (let pass = 0; pass < 2; pass++) {
    ctx.fillStyle = pass === 0 ? 'rgba(155, 174, 192, 0.55)' : '#6ee7b7';
    for (let i = 0; i < n; i++) {
      const wx = nearbyWorld[i * 3];
      const wy = nearbyWorld[i * 3 + 1];
      const wz = nearbyWorld[i * 3 + 2];

      const ddx = wx - dcx;
      const ddy = wy - dcy;
      const ddz = wz - dcz;
      const dlx = ddx * dCos + ddy * dSin;
      const dly = -ddx * dSin + ddy * dCos;
      const inside = Math.abs(dlx) <= hx && Math.abs(dly) <= hy && Math.abs(ddz) <= hz;
      if ((pass === 1) !== inside) continue;

      const rdx = wx - rcx;
      const rdy = wy - rcy;
      const rdz = wz - rcz;
      const rlx = rdx * rCos + rdy * rSin;
      const rly = -rdx * rSin + rdy * rCos;
      const [u, v] = localToUV(axis, rlx, rly, rdz);
      const px = view.cx + u * scale;
      const py = view.cy - v * scale;
      if (px < -2 || px > view.width + 2 || py < -2 || py > view.height + 2) continue;
      ctx.fillRect(px - 1, py - 1, 2, 2);
    }
  }

  // Draw cuboid outline (rotated in top panel when live-rotating relative to view.refYaw)
  const [bcx, bcy] = handles.center;
  const bw = boxRect.x1 - boxRect.x0;
  const bh = boxRect.y1 - boxRect.y0;
  const rotAngle = axis === 'top' ? -(draft.yaw - view.refYaw) : 0;

  ctx.save();
  ctx.translate(bcx, bcy);
  if (rotAngle !== 0) ctx.rotate(rotAngle);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.75;
  ctx.strokeRect(-bw * 0.5, -bh * 0.5, bw, bh);

  // Heading indicator on top panel (center -> front +x edge) and side panel (center -> +x right)
  if (axis === 'top') {
    ctx.strokeStyle = '#fde047';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -bh * 0.5);
    ctx.stroke();
  } else if (axis === 'side') {
    ctx.strokeStyle = '#fde047';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(bw * 0.5, 0);
    ctx.stroke();
  }
  ctx.restore();

  // Edge handles
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#0f1419';
  ctx.lineWidth = 1;
  for (const pos of Object.values(handles.edges)) {
    ctx.fillRect(pos[0] - 3, pos[1] - 3, 6, 6);
    ctx.strokeRect(pos[0] - 3, pos[1] - 3, 6, 6);
  }

  // Rotation handle (top panel only)
  if (handles.rotate) {
    const [rx, ry] = handles.rotate;
    ctx.strokeStyle = '#fde047';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(bcx, bcy);
    ctx.lineTo(rx, ry);
    ctx.stroke();

    ctx.fillStyle = '#fde047';
    ctx.strokeStyle = '#0f1419';
    ctx.beginPath();
    ctx.arc(rx, ry, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  ctx.restore();
  return handles;
}

function hitTestPanel(
  axis: ProjAxis,
  x: number,
  y: number,
  cuboid: Pc3dCuboid,
  view: PanelView,
): { mode: 'rotate' } | { mode: 'edge'; edge: EdgeName } | { mode: 'move' } | null {
  const { handles, boxRect } = computeHandles(axis, cuboid, view);
  if (handles.rotate) {
    const [rx, ry] = handles.rotate;
    if (Math.hypot(x - rx, y - ry) <= 12) return { mode: 'rotate' };
  }

  const tol = 8;
  const inX = x >= boxRect.x0 - tol && x <= boxRect.x1 + tol;
  const inY = y >= boxRect.y0 - tol && y <= boxRect.y1 + tol;
  const candidates: { edge: EdgeName; dist: number }[] = [];
  if (inY) {
    candidates.push({ edge: 'left', dist: Math.abs(x - boxRect.x0) });
    candidates.push({ edge: 'right', dist: Math.abs(x - boxRect.x1) });
  }
  if (inX) {
    candidates.push({ edge: 'top', dist: Math.abs(y - boxRect.y0) });
    candidates.push({ edge: 'bottom', dist: Math.abs(y - boxRect.y1) });
  }
  candidates.sort((a, b) => a.dist - b.dist);
  if (candidates.length > 0 && candidates[0].dist <= tol) {
    return { mode: 'edge', edge: candidates[0].edge };
  }
  if (x >= boxRect.x0 && x <= boxRect.x1 && y >= boxRect.y0 && y <= boxRect.y1) {
    return { mode: 'move' };
  }
  return null;
}

function applyDragPreview(drag: ActiveDrag, x: number, y: number): Pc3dCuboid {
  const { axis, mode, edge, startCuboid, startX, startY, view } = drag;
  const s = view.pxPerMeter;

  if (mode === 'rotate') {
    const dxPx = x - view.cx;
    const dyPx = y - view.cy;
    if (Math.hypot(dxPx, dyPx) < 2) return cloneCuboid(startCuboid);
    // Top view: +x is up (0, -1), +y is left (-1, 0) -> CCW angle from up is atan2(-dxPx, -dyPx).
    const deltaYaw = Math.atan2(-dxPx, -dyPx);
    return {
      ...cloneCuboid(startCuboid),
      yaw: normYaw(startCuboid.yaw + deltaYaw),
    };
  }

  if (mode === 'move') {
    const dU = (x - startX) / s;
    const dV = -(y - startY) / s;
    if (axis === 'top') return moveCuboidLocal(startCuboid, dV, -dU, 0);
    if (axis === 'side') return moveCuboidLocal(startCuboid, dU, 0, dV);
    return moveCuboidLocal(startCuboid, 0, dU, dV);
  }

  // Edge resize: opposite face stays fixed in world space.
  const u = (x - view.cx) / s;
  const v = -(y - view.cy) / s;
  if (axis === 'top') {
    if (edge === 'top') return resizeCuboidFace(startCuboid, 0, 1, v);
    if (edge === 'bottom') return resizeCuboidFace(startCuboid, 0, -1, v);
    if (edge === 'left') return resizeCuboidFace(startCuboid, 1, 1, -u);
    return resizeCuboidFace(startCuboid, 1, -1, -u);
  }
  if (axis === 'side') {
    if (edge === 'right') return resizeCuboidFace(startCuboid, 0, 1, u);
    if (edge === 'left') return resizeCuboidFace(startCuboid, 0, -1, u);
    if (edge === 'top') return resizeCuboidFace(startCuboid, 2, 1, v);
    return resizeCuboidFace(startCuboid, 2, -1, v);
  }
  // front: local y right, z up
  if (edge === 'right') return resizeCuboidFace(startCuboid, 1, 1, u);
  if (edge === 'left') return resizeCuboidFace(startCuboid, 1, -1, u);
  if (edge === 'top') return resizeCuboidFace(startCuboid, 2, 1, v);
  return resizeCuboidFace(startCuboid, 2, -1, v);
}

export default function CuboidViews({
  cuboid,
  buffers,
  rows,
  editable,
  color,
  t,
}: {
  cuboid: Pc3dCuboid;
  buffers: CloudBuffers | null;
  rows: number;
  editable: boolean;
  color: string;
  t: Translate;
}) {
  const containerRefs = useRef<Record<ProjAxis, HTMLDivElement | null>>({
    top: null,
    side: null,
    front: null,
  });
  const canvasRefs = useRef<Record<ProjAxis, HTMLCanvasElement | null>>({
    top: null,
    side: null,
    front: null,
  });
  const dragRef = useRef<ActiveDrag | null>(null);
  const draftRef = useRef<Pc3dCuboid | null>(null);

  const nearbyWorld = useMemo(() => {
    if (!buffers || rows <= 0) return new Float32Array(0);
    return extractNearbyPoints(buffers.positions, buffers.hidden, rows, cuboid, PROJ_MAX_POINTS);
  }, [
    buffers,
    rows,
    cuboid.id,
    cuboid.center[0],
    cuboid.center[1],
    cuboid.center[2],
    cuboid.size[0],
    cuboid.size[1],
    cuboid.size[2],
    cuboid.yaw,
  ]);

  const redrawAll = useCallback(
    (activeCuboid: Pc3dCuboid) => {
      const drag = dragRef.current;
      for (const axis of AXES) {
        const container = containerRefs.current[axis];
        const canvas = canvasRefs.current[axis];
        if (!container || !canvas) continue;
        const w = container.clientWidth;
        const h = container.clientHeight;
        if (w <= 0 || h <= 0) continue;
        const view =
          drag && drag.axis === axis
            ? drag.view
            : computePanelView(axis, activeCuboid, w, h);
        drawProjection(axis, canvas, container, nearbyWorld, activeCuboid, view, color);
      }
    },
    [nearbyWorld, color],
  );

  useEffect(() => {
    if (!dragRef.current) redrawAll(cuboid);
  }, [cuboid, redrawAll]);

  useEffect(() => {
    const ro = new ResizeObserver(() => {
      redrawAll(draftRef.current ?? cuboid);
    });
    for (const axis of AXES) {
      const el = containerRefs.current[axis];
      if (el) ro.observe(el);
    }
    return () => ro.disconnect();
  }, [cuboid, redrawAll]);

  const onPointerDown = (axis: ProjAxis) => (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!editable || e.button !== 0) return;
    const container = containerRefs.current[axis];
    const canvas = canvasRefs.current[axis];
    if (!container || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const view = computePanelView(axis, cuboid, rect.width, rect.height);
    const hit = hitTestPanel(axis, x, y, cuboid, view);
    if (!hit) return;

    e.preventDefault();
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {}
    const startCuboid = cloneCuboid(cuboid);
    dragRef.current = {
      axis,
      pointerId: e.pointerId,
      mode: hit.mode,
      edge: hit.mode === 'edge' ? hit.edge : undefined,
      startCuboid,
      startX: x,
      startY: y,
      view,
    };
    draftRef.current = startCuboid;
  };

  const onPointerMove = (axis: ProjAxis) => (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.axis !== axis || drag.pointerId !== e.pointerId) return;
    const canvas = canvasRefs.current[axis];
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const preview = applyDragPreview(drag, x, y);
    draftRef.current = preview;
    redrawAll(preview);
  };

  const onPointerUp = (axis: ProjAxis) => (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.axis !== axis || drag.pointerId !== e.pointerId) return;
    const canvas = canvasRefs.current[axis];
    if (canvas) {
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {}
      // Compute final preview directly from pointerup coordinates so even fast 1-step drags never lose the last move.
      const rect = canvas.getBoundingClientRect();
      draftRef.current = applyDragPreview(drag, e.clientX - rect.left, e.clientY - rect.top);
    }
    const finalDraft = draftRef.current;
    dragRef.current = null;
    draftRef.current = null;
    if (finalDraft) {
      store.updateCuboid(finalDraft.id, {
        center: finalDraft.center,
        size: finalDraft.size,
        yaw: finalDraft.yaw,
      });
      redrawAll(finalDraft);
    }
  };

  const onPointerCancel = (axis: ProjAxis) => (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.axis !== axis || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    draftRef.current = null;
    redrawAll(cuboid);
  };

  return (
    <div className="pc3d-projs">
      {AXES.map((axis) => (
        <div
          key={axis}
          ref={(el) => {
            containerRefs.current[axis] = el;
          }}
          className="pc3d-proj"
          data-axis={axis}
          dir="ltr"
        >
          <canvas
            ref={(el) => {
              canvasRefs.current[axis] = el;
            }}
            onPointerDown={onPointerDown(axis)}
            onPointerMove={onPointerMove(axis)}
            onPointerUp={onPointerUp(axis)}
            onPointerCancel={onPointerCancel(axis)}
          />
          <span className="pc3d-proj-badge" aria-hidden="true">
            {t(`screen.pointcloud-3d.proj.${axis}`)}
          </span>
        </div>
      ))}
    </div>
  );
}
