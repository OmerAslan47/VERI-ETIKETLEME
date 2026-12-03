// Main WebGL2 3D viewport for `pointcloud-3d`.
// Camera state and drag gestures stay in refs (zero React re-renders during orbit/pan/dolly).
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { Pc3dCuboid } from '../../bridge.ts';
import type { Translate } from '../../i18n/index.ts';
import { OrbitCamera } from './gl/camera.ts';
import { intersectPlaneZ, mat4Invert, project, unprojectRay } from './gl/math.ts';
import { Pc3dRenderer } from './gl/renderer.ts';
import {
  CUBOID_EDGES,
  capsulePolygon,
  circlePolygon,
  cuboidCorners,
  cuboidFromFootprint,
  rectPolygon,
} from './pc3d-core.ts';
import type { Pc3dSlot } from './Pc3dEditor.tsx';
import * as store from './store.ts';

function distToSegmentSq(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-9) return wx * wx + wy * wy;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / lenSq));
  const dx = px - (ax + t * vx);
  const dy = py - (ay + t * vy);
  return dx * dx + dy * dy;
}

function pickCuboidAt(
  cuboids: readonly Pc3dCuboid[],
  mvp: Float32Array,
  sx: number,
  sy: number,
  width: number,
  height: number,
): number | null {
  // 1. Nearest projected center within 24 px
  let bestCenterId: number | null = null;
  let bestCenterDistSq = 24 * 24;
  let bestCenterZ = Infinity;

  for (const c of cuboids) {
    const [px, py, ndcZ] = project(mvp, c.center, width, height);
    if (!Number.isFinite(px) || ndcZ < -1 || ndcZ > 1) continue;
    const dSq = (px - sx) * (px - sx) + (py - sy) * (py - sy);
    if (dSq <= bestCenterDistSq && (dSq < bestCenterDistSq - 1 || ndcZ < bestCenterZ)) {
      bestCenterDistSq = dSq;
      bestCenterZ = ndcZ;
      bestCenterId = c.id;
    }
  }
  if (bestCenterId !== null) return bestCenterId;

  // 2. Fallback: nearest projected wireframe edge within 10 px
  let bestEdgeId: number | null = null;
  let bestEdgeDistSq = 10 * 10;
  for (const c of cuboids) {
    const corners = cuboidCorners(c);
    const proj = corners.map((pt) => project(mvp, pt, width, height));
    for (const [a, b] of CUBOID_EDGES) {
      const pa = proj[a];
      const pb = proj[b];
      if (!Number.isFinite(pa[0]) || !Number.isFinite(pb[0])) continue;
      if ((pa[2] < -1 || pa[2] > 1) && (pb[2] < -1 || pb[2] > 1)) continue;
      const dSq = distToSegmentSq(sx, sy, pa[0], pa[1], pb[0], pb[1]);
      if (dSq <= bestEdgeDistSq) {
        bestEdgeDistSq = dSq;
        bestEdgeId = c.id;
      }
    }
  }
  return bestEdgeId;
}

function pickNearestPoint3D(
  positions: Float32Array,
  hidden: Uint8Array | null,
  rows: number,
  mvp: Float32Array,
  sx: number,
  sy: number,
  width: number,
  height: number,
  radiusPx = 8,
): [number, number, number] | null {
  const m0 = mvp[0], m1 = mvp[1], m2 = mvp[2], m3 = mvp[3];
  const m4 = mvp[4], m5 = mvp[5], m6 = mvp[6], m7 = mvp[7];
  const m8 = mvp[8], m9 = mvp[9], m10 = mvp[10], m11 = mvp[11];
  const m12 = mvp[12], m13 = mvp[13], m14 = mvp[14], m15 = mvp[15];
  const halfW = width * 0.5;
  const halfH = height * 0.5;
  const radSq = radiusPx * radiusPx;

  let bestIdx = -1;
  let bestZ = Infinity;
  let bestDistSq = Infinity;

  for (let i = 0, j = 0; i < rows; i++, j += 3) {
    if (hidden !== null && hidden[i] !== 0) continue;
    const x = positions[j];
    const y = positions[j + 1];
    const z = positions[j + 2];
    const cw = m3 * x + m7 * y + m11 * z + m15;
    if (cw <= 1e-6) continue;
    const invW = 1 / cw;
    const ndcZ = (m2 * x + m6 * y + m10 * z + m14) * invW;
    if (ndcZ < -1 || ndcZ > 1) continue;
    const px = ((m0 * x + m4 * y + m8 * z + m12) * invW + 1) * halfW;
    const dx = px - sx;
    if (dx < -radiusPx || dx > radiusPx) continue;
    const py = (1 - (m1 * x + m5 * y + m9 * z + m13) * invW) * halfH;
    const dy = py - sy;
    if (dy < -radiusPx || dy > radiusPx) continue;
    const dSq = dx * dx + dy * dy;
    if (dSq > radSq) continue;
    if (ndcZ < bestZ - 1e-4 || (Math.abs(ndcZ - bestZ) <= 1e-4 && dSq < bestDistSq)) {
      bestZ = ndcZ;
      bestDistSq = dSq;
      bestIdx = j;
    }
  }
  if (bestIdx < 0) return null;
  return [positions[bestIdx], positions[bestIdx + 1], positions[bestIdx + 2]];
}

type DragKind = 'orbit' | 'pan' | 'top-box' | 'persp-cuboid' | 'seg-lasso' | 'seg-rect' | 'seg-brush';

interface DragState {
  pointerId: number;
  kind: DragKind;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  curX: number;
  curY: number;
  moved: boolean;
  lassoPoints?: [number, number][];
}

const NO_ZCLIP: [number, number] = [-1e9, 1e9];

export default function Pc3dView({ t, slot }: { t: Translate; slot: Pc3dSlot }) {
  const s = useSyncExternalStore(store.subscribe, store.getState);
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rubberRef = useRef<HTMLDivElement>(null);
  const lassoPolyRef = useRef<SVGPolygonElement>(null);
  const rectOverlayRef = useRef<SVGRectElement>(null);
  const brushCircleRef = useRef<SVGCircleElement>(null);
  const hoverPosRef = useRef<[number, number] | null>(null);
  const rendererRef = useRef<Pc3dRenderer | null>(null);
  const camRef = useRef<OrbitCamera>(new OrbitCamera('perspective'));
  const dragRef = useRef<DragState | null>(null);
  const uploadedSeqRef = useRef<number>(0);

  const isSeg = slot === 'segmentation-3d';

  const classColorByName = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of s.classes ?? []) map.set(c.name, c.color);
    return map;
  }, [s.classes]);

  // Initialize WebGL2 renderer, label-patch listener, and ResizeObserver once.
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    store.setWebglError(false);
    const renderer = new Pc3dRenderer(canvas, () => {
      store.setWebglError(true);
    });
    rendererRef.current = renderer;
    renderer.setCamera(camRef.current);

    const unsubLabels = store.subscribeLabels((labels, start, end) => {
      renderer.updateLabels(labels, start, end);
    });

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (renderer.isLost) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const raw = e.deltaY;
      if (raw === 0) return;
      const notches = Math.sign(raw) * Math.min(3, Math.max(0.5, Math.abs(raw) / 100));
      camRef.current.dolly(notches, e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height);
      renderer.requestRender();
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });

    const ro = new ResizeObserver(() => {
      if (renderer.resize()) renderer.requestRender();
    });
    ro.observe(wrap);

    return () => {
      unsubLabels();
      ro.disconnect();
      canvas.removeEventListener('wheel', onWheel);
      renderer.dispose();
      rendererRef.current = null;
      uploadedSeqRef.current = 0;
    };
  }, []);

  // Upload new cloud & fit camera when cloudSeq advances.
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || renderer.isLost) return;
    if (!s.cloudMeta || !s.cloudBuffers) {
      if (uploadedSeqRef.current !== 0) {
        uploadedSeqRef.current = 0;
        renderer.setCloud(null);
        renderer.setCuboids([], null, classColorByName);
        renderer.requestRender();
      }
      return;
    }
    if (s.cloudSeq === uploadedSeqRef.current) return;
    uploadedSeqRef.current = s.cloudSeq;

    camRef.current.fit(s.cloudMeta.bounds);
    camRef.current.setMode(s.viewMode);
    renderer.setCamera(camRef.current);
    renderer.setPalette(s.classes ?? []);
    renderer.setOptions({
      pointSize: s.pointSize,
      colorMode: s.colorMode,
      zClip: isSeg ? s.zClip : NO_ZCLIP,
      hideLabeled: isSeg ? s.hideLabeled : false,
      highlightUnlabeled: isSeg ? s.highlightUnlabeled : false,
    });
    renderer.setCloud({
      rows: s.cloudMeta.rows,
      visibleRows: s.cloudMeta.visibleRows,
      positions: s.cloudBuffers.positions,
      hidden: s.cloudBuffers.hidden,
      intensity: s.cloudBuffers.intensity,
      rgb: s.cloudBuffers.rgb,
      labels: s.cloudBuffers.labels,
      bounds: s.cloudMeta.bounds,
    });
    renderer.setCuboids(s.cuboids, s.selectedId, classColorByName);
    renderer.render();
    store.markGpuLoadComplete(s.cloudSeq);
  }, [
    s.cloudSeq,
    s.cloudMeta,
    s.cloudBuffers,
    s.viewMode,
    s.classes,
    s.pointSize,
    s.colorMode,
    s.zClip,
    s.hideLabeled,
    s.highlightUnlabeled,
    s.cuboids,
    s.selectedId,
    classColorByName,
    isSeg,
  ]);

  // Sync camera mode toggle.
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || renderer.isLost) return;
    if (camRef.current.mode !== s.viewMode) {
      camRef.current.setMode(s.viewMode);
      renderer.render();
    }
  }, [s.viewMode]);

  // Sync render options (colorMode, pointSize, segmentation filters).
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || renderer.isLost) return;
    renderer.setOptions({
      pointSize: s.pointSize,
      colorMode: s.colorMode,
      zClip: isSeg ? s.zClip : NO_ZCLIP,
      hideLabeled: isSeg ? s.hideLabeled : false,
      highlightUnlabeled: isSeg ? s.highlightUnlabeled : false,
    });
    renderer.requestRender();
  }, [s.pointSize, s.colorMode, s.zClip, s.hideLabeled, s.highlightUnlabeled, isSeg]);

  // Sync class palette texture.
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || renderer.isLost) return;
    renderer.setPalette(s.classes ?? []);
    renderer.requestRender();
  }, [s.classes]);

  // Sync cuboids wireframe buffer.
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || renderer.isLost) return;
    renderer.setCuboids(s.cuboids, s.selectedId, classColorByName);
    renderer.requestRender();
  }, [s.cuboids, s.selectedId, classColorByName]);

  // Keep brush cursor circle synced when radius, tool, or slot changes.
  useEffect(() => {
    const circle = brushCircleRef.current;
    if (!circle) return;
    const pos = hoverPosRef.current;
    if (!isSeg || s.segShape !== 'brush' || !pos) {
      circle.style.display = 'none';
      return;
    }
    circle.setAttribute('cx', String(pos[0]));
    circle.setAttribute('cy', String(pos[1]));
    circle.setAttribute('r', String(s.brushRadius));
    circle.style.display = '';
  }, [isSeg, s.segShape, s.brushRadius]);

  const updateRubberBand = (d: DragState | null) => {
    const el = rubberRef.current;
    if (!el) return;
    if (!d || d.kind !== 'top-box') {
      el.style.display = 'none';
      return;
    }
    const x = Math.min(d.startX, d.curX);
    const y = Math.min(d.startY, d.curY);
    const w = Math.abs(d.curX - d.startX);
    const h = Math.abs(d.curY - d.startY);
    el.style.display = 'block';
    el.style.insetInlineStart = `${x}px`;
    el.style.insetBlockStart = `${y}px`;
    el.style.inlineSize = `${w}px`;
    el.style.blockSize = `${h}px`;
  };

  const updateSegOverlays = (d: DragState | null) => {
    const polyEl = lassoPolyRef.current;
    const rectEl = rectOverlayRef.current;
    if (polyEl) {
      if (d && d.kind === 'seg-lasso' && d.lassoPoints && d.lassoPoints.length >= 2) {
        polyEl.setAttribute(
          'points',
          d.lassoPoints.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' '),
        );
        polyEl.style.display = '';
      } else {
        polyEl.style.display = 'none';
      }
    }
    if (rectEl) {
      if (d && d.kind === 'seg-rect') {
        rectEl.setAttribute('x', String(Math.min(d.startX, d.curX)));
        rectEl.setAttribute('y', String(Math.min(d.startY, d.curY)));
        rectEl.setAttribute('width', String(Math.abs(d.curX - d.startX)));
        rectEl.setAttribute('height', String(Math.abs(d.curY - d.startY)));
        rectEl.style.display = '';
      } else {
        rectEl.style.display = 'none';
      }
    }
  };

  const updateBrushCursor = (x: number, y: number, show: boolean) => {
    const circle = brushCircleRef.current;
    if (!circle) return;
    const st = store.getState();
    if (!show || !isSeg || st.segShape !== 'brush') {
      circle.style.display = 'none';
      return;
    }
    circle.setAttribute('cx', String(x));
    circle.setAttribute('cy', String(y));
    circle.setAttribute('r', String(st.brushRadius));
    circle.style.display = '';
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const renderer = rendererRef.current;
    if (!canvas || !renderer || renderer.isLost) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    hoverPosRef.current = [x, y];

    const st = store.getState();
    const cam = camRef.current;
    let kind: DragKind;
    if (isSeg) {
      if (e.button === 1) {
        kind = 'pan';
      } else if (e.button === 2) {
        kind = cam.mode === 'top' || e.shiftKey ? 'pan' : 'orbit';
      } else if (e.button === 0) {
        if (store.editable()) {
          kind = st.segShape === 'rect' ? 'seg-rect' : st.segShape === 'brush' ? 'seg-brush' : 'seg-lasso';
        } else {
          kind = cam.mode === 'top' ? 'pan' : 'orbit';
        }
      } else {
        return;
      }
    } else if (e.button === 1 || e.button === 2) {
      kind = 'pan';
    } else if (e.button === 0) {
      if (st.tool === 'cuboid' && store.editable()) {
        kind = cam.mode === 'top' ? 'top-box' : 'persp-cuboid';
      } else {
        kind = cam.mode === 'top' ? 'pan' : 'orbit';
      }
    } else {
      return;
    }

    e.preventDefault();
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {}
    const d: DragState = {
      pointerId: e.pointerId,
      kind,
      startX: x,
      startY: y,
      lastX: x,
      lastY: y,
      curX: x,
      curY: y,
      moved: false,
      ...(kind === 'seg-lasso' ? { lassoPoints: [[x, y]] } : {}),
    };
    dragRef.current = d;

    if (kind === 'top-box') updateRubberBand(d);
    if (kind === 'seg-lasso' || kind === 'seg-rect') updateSegOverlays(d);
    if (kind === 'seg-brush') {
      updateBrushCursor(x, y, true);
      const mvp = renderer.mvp ?? cam.mvp(rect.width / rect.height);
      store.beginBrushStroke();
      store.applyBrushPolygon(circlePolygon(x, y, st.brushRadius), mvp, rect.width, rect.height);
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const renderer = rendererRef.current;
    if (!canvas || !renderer || renderer.isLost) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    hoverPosRef.current = [x, y];
    updateBrushCursor(x, y, true);

    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const prevX = d.lastX;
    const prevY = d.lastY;
    const dx = x - prevX;
    const dy = y - prevY;
    d.lastX = x;
    d.lastY = y;
    d.curX = x;
    d.curY = y;
    if (!d.moved && Math.hypot(x - d.startX, y - d.startY) >= 4) {
      d.moved = true;
    }

    if (d.kind === 'seg-lasso') {
      const pts = d.lassoPoints!;
      const tail = pts[pts.length - 1];
      if (Math.hypot(x - tail[0], y - tail[1]) >= 3) {
        pts.push([x, y]);
        updateSegOverlays(d);
      }
      return;
    }
    if (d.kind === 'seg-rect') {
      updateSegOverlays(d);
      return;
    }
    if (d.kind === 'seg-brush') {
      if (rect.width > 0 && rect.height > 0 && Math.hypot(x - prevX, y - prevY) >= 1) {
        const st = store.getState();
        const mvp = renderer.mvp ?? camRef.current.mvp(rect.width / rect.height);
        store.applyBrushPolygon(capsulePolygon(prevX, prevY, x, y, st.brushRadius), mvp, rect.width, rect.height);
      }
      return;
    }
    if (d.kind === 'top-box') {
      updateRubberBand(d);
      return;
    }
    if (d.kind === 'persp-cuboid') {
      if (d.moved) {
        camRef.current.orbit(dx, dy);
        renderer.requestRender();
      }
      return;
    }
    if (d.kind === 'orbit') {
      camRef.current.orbit(dx, dy);
      renderer.requestRender();
    } else if (d.kind === 'pan') {
      camRef.current.pan(dx, dy, rect.width, rect.height);
      renderer.requestRender();
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    const canvas = canvasRef.current;
    const renderer = rendererRef.current;
    if (!d || d.pointerId !== e.pointerId || !canvas) return;
    dragRef.current = null;
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch {}
    updateRubberBand(null);
    updateSegOverlays(null);

    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      if (d.kind === 'seg-brush') store.commitBrushStroke();
      return;
    }
    const endX = e.clientX - rect.left;
    const endY = e.clientY - rect.top;
    const cam = camRef.current;
    const mvp = renderer?.mvp ?? cam.mvp(rect.width / rect.height);
    const st = store.getState();

    if (d.kind === 'seg-lasso') {
      const pts = d.lassoPoints ?? [];
      const tail = pts[pts.length - 1];
      if (!tail || Math.hypot(endX - tail[0], endY - tail[1]) >= 1) {
        pts.push([endX, endY]);
      }
      if (pts.length >= 3) {
        store.applySelectionPolygon(pts, mvp, rect.width, rect.height);
      }
      return;
    }

    if (d.kind === 'seg-rect') {
      if (Math.abs(endX - d.startX) >= 2 && Math.abs(endY - d.startY) >= 2) {
        store.applySelectionPolygon(rectPolygon(d.startX, d.startY, endX, endY), mvp, rect.width, rect.height);
      }
      return;
    }

    if (d.kind === 'seg-brush') {
      if (Math.hypot(endX - d.lastX, endY - d.lastY) >= 1) {
        store.applyBrushPolygon(capsulePolygon(d.lastX, d.lastY, endX, endY, st.brushRadius), mvp, rect.width, rect.height);
      }
      store.commitBrushStroke();
      return;
    }

    if (d.kind === 'top-box') {
      if (Math.hypot(endX - d.startX, endY - d.startY) >= 4 && st.cloudBuffers && st.cloudMeta && store.editable()) {
        const inv = mat4Invert(mvp);
        if (inv) {
          const p0 = intersectPlaneZ(unprojectRay(inv, d.startX, d.startY, rect.width, rect.height), cam.target[2]);
          const p1 = intersectPlaneZ(unprojectRay(inv, endX, endY, rect.width, rect.height), cam.target[2]);
          if (p0 && p1) {
            const box = cuboidFromFootprint(
              [p0[0], p0[1]],
              [p1[0], p1[1]],
              st.cloudBuffers.positions,
              st.cloudBuffers.hidden,
              st.cloudMeta.rows,
              st.cloudMeta.medianZ,
            );
            store.addCuboid({ center: box.center, size: box.size, yaw: box.yaw });
          }
        }
      }
      return;
    }

    if (d.kind === 'persp-cuboid' && !d.moved) {
      if (st.cloudBuffers && st.cloudMeta && store.editable()) {
        const hit = pickNearestPoint3D(
          st.cloudBuffers.positions,
          st.cloudBuffers.hidden,
          st.cloudMeta.rows,
          mvp,
          endX,
          endY,
          rect.width,
          rect.height,
          8,
        );
        if (hit) {
          const label = store.activeClassName();
          const size = store.defaultSizeForClass(label);
          store.addCuboid({ center: hit, size, yaw: 0, label });
        }
      }
      return;
    }

    if ((d.kind === 'orbit' || d.kind === 'pan') && !d.moved && e.button === 0) {
      const hitId = pickCuboidAt(st.cuboids, mvp, endX, endY, rect.width, rect.height);
      store.selectCuboid(hitId);
    }
  };

  const onPointerCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (d?.pointerId === e.pointerId) {
      dragRef.current = null;
      updateRubberBand(null);
      updateSegOverlays(null);
      if (d.kind === 'seg-brush') store.commitBrushStroke();
    }
  };

  const onPointerLeave = () => {
    hoverPosRef.current = null;
    if (!dragRef.current) {
      updateBrushCursor(0, 0, false);
    }
  };

  const erasing = isSeg && s.segMode === 'erase';
  const cursorClass =
    (isSeg && store.editable()) || (s.tool === 'cuboid' && store.editable())
      ? 'pc3d-canvas draw'
      : 'pc3d-canvas';

  return (
    <div ref={wrapRef} className="pc3d-view" dir="ltr">
      <canvas
        ref={canvasRef}
        className={cursorClass}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onPointerLeave={onPointerLeave}
      />
      <div ref={rubberRef} className="pc3d-rubber" style={{ display: 'none' }} aria-hidden="true" />
      <svg className="pc3d-overlay" aria-hidden="true">
        <polygon
          ref={lassoPolyRef}
          className={erasing ? 'pc3d-sel-shape erase' : 'pc3d-sel-shape'}
          style={{ display: 'none' }}
        />
        <rect
          ref={rectOverlayRef}
          className={erasing ? 'pc3d-sel-shape erase' : 'pc3d-sel-shape'}
          style={{ display: 'none' }}
        />
        <circle
          ref={brushCircleRef}
          className={erasing ? 'pc3d-brush-cursor erase' : 'pc3d-brush-cursor'}
          style={{ display: 'none' }}
        />
      </svg>
      {s.webglError && (
        <div className="pc3d-view-overlay" role="alert">
          <p>{t('screen.pointcloud-3d.error.WEBGL_LOST')}</p>
        </div>
      )}
    </div>
  );
}
