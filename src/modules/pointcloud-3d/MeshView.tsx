// Main WebGL2 3D viewport for `pointcloud-3d` / `mesh`.
// Uses cached offscreen R32UI ID picking so only visible faces are brushed, lassoed, or filled.
import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { Translate } from '../../i18n/index.ts';
import { OrbitCamera } from './gl/camera.ts';
import { Pc3dRenderer } from './gl/renderer.ts';
import * as meshStore from './mesh-store.ts';

type DragKind = 'orbit' | 'pan' | 'brush' | 'lasso';

interface DragState {
  pointerId: number;
  kind: DragKind;
  lastX: number;
  lastY: number;
  lassoPoints?: [number, number][];
}

export default function MeshView({ t }: { t: Translate }) {
  const s = useSyncExternalStore(meshStore.subscribe, meshStore.getState);
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const lassoPolyRef = useRef<SVGPolygonElement>(null);
  const brushCircleRef = useRef<SVGCircleElement>(null);
  const hoverPosRef = useRef<[number, number] | null>(null);
  const rendererRef = useRef<Pc3dRenderer | null>(null);
  const camRef = useRef<OrbitCamera>(new OrbitCamera('perspective'));
  const dragRef = useRef<DragState | null>(null);
  const uploadedSeqRef = useRef<number>(0);

  // Initialize WebGL2 renderer, incremental face-label listener, wheel zoom, and ResizeObserver once.
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    meshStore.setWebglError(false);
    const renderer = new Pc3dRenderer(canvas, () => {
      meshStore.setWebglError(true);
    });
    rendererRef.current = renderer;
    renderer.setCamera(camRef.current);

    const unsubLabels = meshStore.subscribeFaceLabels((labels, start, end) => {
      renderer.updateFaceLabels(labels, start, end);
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

  // Upload new mesh and fit camera when meshSeq advances.
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || renderer.isLost) return;
    if (!s.meshMeta || !s.meshBuffers) {
      if (uploadedSeqRef.current !== 0) {
        uploadedSeqRef.current = 0;
        renderer.setMesh(null);
        renderer.requestRender();
      }
      return;
    }
    if (s.meshSeq === uploadedSeqRef.current) return;
    uploadedSeqRef.current = s.meshSeq;

    camRef.current.setMode('perspective');
    camRef.current.fit(s.meshMeta.bounds);
    renderer.setCamera(camRef.current);
    renderer.setPalette(s.classes ?? []);
    renderer.setMeshOptions({ labelOpacity: s.labelOpacity });
    renderer.setMesh({
      vertexCount: s.meshMeta.vertexCount,
      faceCount: s.meshMeta.faceCount,
      triangleCount: s.meshMeta.triangleCount,
      positions: s.meshBuffers.positions,
      colors: s.meshBuffers.colors,
      indices: s.meshBuffers.indices,
      triFace: s.meshBuffers.triFace,
      labels: s.meshBuffers.labels,
    });
    renderer.render();
    meshStore.markGpuLoadComplete(s.meshSeq);
  }, [s.meshSeq, s.meshMeta, s.meshBuffers, s.classes, s.labelOpacity]);

  // Sync label opacity slider.
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || renderer.isLost) return;
    renderer.setMeshOptions({ labelOpacity: s.labelOpacity });
    renderer.requestRender();
  }, [s.labelOpacity]);

  // Sync class palette texture.
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || renderer.isLost) return;
    renderer.setPalette(s.classes ?? []);
    renderer.requestRender();
  }, [s.classes]);

  // Keep brush cursor synced with tool & radius.
  useEffect(() => {
    const circle = brushCircleRef.current;
    if (!circle) return;
    const pos = hoverPosRef.current;
    if (s.tool !== 'brush' || !pos) {
      circle.style.display = 'none';
      return;
    }
    circle.setAttribute('cx', String(pos[0]));
    circle.setAttribute('cy', String(pos[1]));
    circle.setAttribute('r', String(s.brushRadius));
    circle.style.display = '';
  }, [s.tool, s.brushRadius]);

  const updateLassoOverlay = (d: DragState | null) => {
    const polyEl = lassoPolyRef.current;
    if (!polyEl) return;
    if (d && d.kind === 'lasso' && d.lassoPoints && d.lassoPoints.length >= 2) {
      polyEl.setAttribute(
        'points',
        d.lassoPoints.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' '),
      );
      polyEl.style.display = '';
    } else {
      polyEl.style.display = 'none';
    }
  };

  const updateBrushCursor = (x: number, y: number, show: boolean) => {
    const circle = brushCircleRef.current;
    if (!circle) return;
    const st = meshStore.getState();
    if (!show || st.tool !== 'brush') {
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

    const st = meshStore.getState();
    let kind: DragKind;
    if (e.button === 1) {
      kind = 'pan';
    } else if (e.button === 2) {
      kind = e.shiftKey ? 'pan' : 'orbit';
    } else if (e.button === 0) {
      if (!meshStore.editable() || st.tool === 'view') {
        kind = 'orbit';
      } else if (st.tool === 'fill') {
        e.preventDefault();
        const t0 = performance.now();
        const hitFace = renderer.pickFaceAt(x, y);
        if (hitFace !== null) {
          meshStore.fillFromFace(hitFace, t0);
        }
        return;
      } else if (st.tool === 'brush') {
        kind = 'brush';
      } else {
        kind = 'lasso';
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
      lastX: x,
      lastY: y,
      ...(kind === 'lasso' ? { lassoPoints: [[x, y]] } : {}),
    };
    dragRef.current = d;

    if (kind === 'lasso') updateLassoOverlay(d);
    if (kind === 'brush') {
      updateBrushCursor(x, y, true);
      const t0 = performance.now();
      meshStore.beginBrushStroke();
      const faces = renderer.pickFacesInCircle(x, y, st.brushRadius);
      meshStore.applyBrushFaces(faces, t0);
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

    if (d.kind === 'lasso') {
      const pts = d.lassoPoints!;
      const tail = pts[pts.length - 1];
      if (Math.hypot(x - tail[0], y - tail[1]) >= 3) {
        pts.push([x, y]);
        updateLassoOverlay(d);
      }
      return;
    }
    if (d.kind === 'brush') {
      if (Math.hypot(x - prevX, y - prevY) >= 1) {
        const st = meshStore.getState();
        const t0 = performance.now();
        const faces = renderer.pickFacesInCapsule(prevX, prevY, x, y, st.brushRadius);
        meshStore.applyBrushFaces(faces, t0);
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
    updateLassoOverlay(null);

    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || !renderer || renderer.isLost) {
      if (d.kind === 'brush') meshStore.commitBrushStroke();
      return;
    }
    const endX = e.clientX - rect.left;
    const endY = e.clientY - rect.top;
    const st = meshStore.getState();

    if (d.kind === 'lasso') {
      const pts = d.lassoPoints ?? [];
      const tail = pts[pts.length - 1];
      if (!tail || Math.hypot(endX - tail[0], endY - tail[1]) >= 1) {
        pts.push([endX, endY]);
      }
      if (pts.length >= 3) {
        const t0 = performance.now();
        const faces = renderer.pickFacesInPolygon(pts);
        meshStore.applyFaces(faces, t0);
      }
      return;
    }

    if (d.kind === 'brush') {
      if (Math.hypot(endX - d.lastX, endY - d.lastY) >= 1) {
        const t0 = performance.now();
        const faces = renderer.pickFacesInCapsule(d.lastX, d.lastY, endX, endY, st.brushRadius);
        meshStore.applyBrushFaces(faces, t0);
      }
      meshStore.commitBrushStroke();
    }
  };

  const onPointerCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (d?.pointerId === e.pointerId) {
      dragRef.current = null;
      updateLassoOverlay(null);
      if (d.kind === 'brush') meshStore.commitBrushStroke();
    }
  };

  const onPointerLeave = () => {
    hoverPosRef.current = null;
    if (!dragRef.current) {
      updateBrushCursor(0, 0, false);
    }
  };

  const erasing = s.mode === 'erase';
  const cursorClass = meshStore.editable() && s.tool !== 'view' ? 'pc3d-canvas draw' : 'pc3d-canvas';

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
      <svg className="pc3d-overlay" aria-hidden="true">
        <polygon
          ref={lassoPolyRef}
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
