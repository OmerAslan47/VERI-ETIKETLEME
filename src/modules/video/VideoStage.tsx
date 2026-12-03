// Frame-accurate HTML5 <video> stage (dir="ltr", letterboxed) + object-tracking box overlay canvas.
// Displayed frame comes ONLY from requestVideoFrameCallback metadata.mediaTime via frameAt,
// calibrating `offset = firstMediaTime - pts[0]` on initial frame presentation.
// Sizes itself to fill the remaining vertical height of the scrolling pane (same measurement method as TsTimeline).
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { fill, type Translate } from '../../i18n/index.ts';
import type { VideoSlot } from './VideoEditor.tsx';
import * as store from './store.ts';
import {
  clampBox,
  clampFrame,
  frameAt,
  hitTrackBox,
  letterboxRect,
  moveBox,
  nextSampleFrame,
  resizeBox,
  round2,
  seekTimeFor,
  trackActionsAt,
  trackColor,
  trackStateAt,
  type Box,
  type BoxHitPart,
} from './video-core.ts';

const MIN_STAGE_H = 160;
const MAX_STAGE_H = 720;
const TAG_FONT = '600 12px "Segoe UI", system-ui, sans-serif';

type BoxDrag =
  | {
      kind: 'create';
      frame: number;
      startVx: number;
      startVy: number;
      startCx: number;
      startCy: number;
      moved: boolean;
    }
  | {
      kind: BoxHitPart;
      trackId: number;
      frame: number;
      origBox: Box;
      startVx: number;
      startVy: number;
      startCx: number;
      startCy: number;
      moved: boolean;
    };

type BoxPreview = { kind: 'create'; box: Box } | { kind: 'edit'; trackId: number; box: Box };

function scrollPane(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
  }
  return document.scrollingElement as HTMLElement;
}

// Height the scrolling pane leaves for the video stage: pane clientHeight minus what sits above the stage,
// what sits below it in `.video-main-col` (transport, label palette, timeline), and anything after the workspace.
function stageRoom(el: HTMLElement): number {
  const pane = scrollPane(el);
  const paneTop = pane === document.scrollingElement ? 0 : pane.getBoundingClientRect().top;
  const r = el.getBoundingClientRect();
  const top = Math.ceil(r.top - paneTop + pane.scrollTop);
  const col = el.closest('.video-main-col') ?? el.parentElement!;
  const workspace = col.parentElement ?? col;
  const inColumn = col.getBoundingClientRect().bottom - r.bottom;
  const last = pane.lastElementChild;
  const contentBottom = last
    ? last.getBoundingClientRect().bottom +
      parseFloat(getComputedStyle(last).marginBlockEnd) +
      parseFloat(getComputedStyle(pane).paddingBlockEnd)
    : workspace.getBoundingClientRect().bottom;
  const afterWorkspace = Math.max(0, Math.ceil(contentBottom - workspace.getBoundingClientRect().bottom));
  return Math.floor(pane.clientHeight - top - Math.ceil(inColumn) - afterWorkspace);
}

export default function VideoStage({
  t,
  num,
  slot = 'temporal-action',
}: {
  t: Translate;
  num: (n: number) => string;
  slot?: VideoSlot;
}) {
  const s = useSyncExternalStore(store.subscribe, store.getState);
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const [stageH, setStageH] = useState(260);
  const [stageBox, setStageBox] = useState({ w: 0, h: 0 });
  const [videoDims, setVideoDims] = useState({ w: 0, h: 0 });

  const [boxPreview, setBoxPreview] = useState<BoxPreview | null>(null);
  // Latest box drag preview, readable in pointerup before React has rendered the last pointermove.
  const boxPreviewRef = useRef<BoxPreview | null>(null);
  const showBoxPreview = (p: BoxPreview | null) => {
    boxPreviewRef.current = p;
    setBoxPreview(p);
  };
  const boxDragRef = useRef<BoxDrag | null>(null);

  const calibratedRef = useRef(false);
  const offsetRef = useRef(0);
  const seekedNonZeroRef = useRef(false);
  const pendingSeekRef = useRef<number | null>(null);
  // Time the last frame seek asked for, and how often a clamped seek was retried (see retryClamped below).
  const wantTimeRef = useRef<number | null>(null);
  const retriesRef = useRef(0);

  const videoSrc = s.useProxy && s.proxyUrl ? s.proxyUrl : s.mediaUrl;
  const hasBoxes = slot === 'object-tracking' || slot === 'spatiotemporal';

  // Reset measured natural dimensions and any active box drag when the active media URL changes.
  useEffect(() => {
    setVideoDims({ w: 0, h: 0 });
    boxDragRef.current = null;
    showBoxPreview(null);
  }, [videoSrc]);

  // Measure available vertical height in the scrolling pane whenever layout around the stage changes.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const room = stageRoom(el);
      const next = Math.max(MIN_STAGE_H, Math.min(MAX_STAGE_H, room));
      setStageH((prev) => (Math.abs(prev - next) >= 2 ? next : prev));
      setStageBox((prev) =>
        prev.w !== el.clientWidth || prev.h !== el.clientHeight
          ? { w: el.clientWidth, h: el.clientHeight }
          : prev,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    const root = el.closest('.video-editor-root');
    const col = el.closest('.video-main-col');
    const pane = scrollPane(el);
    observer.observe(el);
    if (root) observer.observe(root);
    if (col) observer.observe(col);
    if (pane && pane !== document.scrollingElement) observer.observe(pane);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [
    s.folder?.folderId,
    s.index,
    s.segments.length,
    s.tracks.length,
    s.vocab.segmentLabels.length,
    s.vocab.trackLabels.length,
    s.vocab.actionLabels.length,
    s.mediaError,
    slot,
  ]);

  // Imperative frame-accurate seek helper shared with store commands and loop logic.
  const seekInternal = (targetFrame: number) => {
    const video = videoRef.current;
    const st = store.getState();
    if (!video || !st.pts || st.pts.length === 0 || !st.info) return;
    const clamped = clampFrame(targetFrame, st.pts.length);
    if (clamped > 0) seekedNonZeroRef.current = true;
    pendingSeekRef.current = clamped;
    let targetTime = seekTimeFor(st.pts, clamped, st.info.fps, offsetRef.current);
    if (targetTime < 0) targetTime = 0;
    // Keep the last frame's midpoint inside the reported duration. Frames that start past it are left alone:
    // with a start offset (first pts 0.5 s) Chromium reports the container duration (4.0 s) yet seeks to 4.46 s.
    const frameStart = st.pts[clamped] + offsetRef.current;
    if (Number.isFinite(video.duration) && video.duration > 0 && targetTime >= video.duration && frameStart < video.duration) {
      targetTime = Math.max(0, (frameStart + video.duration) / 2); // strictly inside the last frame, even when it ends 0.1 ms later
    }
    wantTimeRef.current = targetTime;
    retriesRef.current = 0;
    video.currentTime = targetTime;
  };

  // Register imperative player controls with the store.
  useEffect(() => {
    store.bindPlayer({
      seekToFrame: (frame) => {
        seekInternal(frame);
      },
      stepFrame: (delta) => {
        const video = videoRef.current;
        if (!video) return;
        if (!video.paused) video.pause();
        const st = store.getState();
        const base = pendingSeekRef.current ?? st.displayedFrame;
        seekInternal(base + delta);
      },
      stepSample: (dir) => {
        const video = videoRef.current;
        if (!video) return;
        if (!video.paused) video.pause();
        const st = store.getState();
        if (!st.pts || st.pts.length === 0) return;
        const base = pendingSeekRef.current ?? st.displayedFrame;
        seekInternal(nextSampleFrame(st.pts, base, dir, st.stepSec));
      },
      togglePlay: () => {
        const video = videoRef.current;
        const st = store.getState();
        if (!video || !videoSrc || st.mediaError) return;
        if (video.paused || video.ended) {
          if (st.loopSelected && st.selection?.kind === 'segment') {
            const seg = st.segments.find((x) => x.id === st.selection!.id);
            if (seg && (st.displayedFrame < seg.start || st.displayedFrame >= seg.end)) {
              seekInternal(seg.start);
            }
          } else if (video.ended) {
            seekInternal(0);
          }
          video.playbackRate = st.rate;
          void video.play().catch(() => {});
        } else {
          video.pause();
        }
      },
      pause: () => {
        const video = videoRef.current;
        if (video && !video.paused) video.pause();
      },
      setRate: (rate) => {
        const video = videoRef.current;
        if (video) video.playbackRate = rate;
      },
    });
    return () => store.bindPlayer(null);
  }, [videoSrc]);

  // Bind requestVideoFrameCallback whenever the active media URL changes.
  useLayoutEffect(() => {
    const video = videoRef.current;
    calibratedRef.current = false;
    offsetRef.current = 0;
    seekedNonZeroRef.current = false;
    pendingSeekRef.current = null;
    wantTimeRef.current = null; // a seek asked of the previous file must not move this one
    if (!video || !videoSrc || s.mediaError) return;

    let active = true;
    let handle = 0;

    const onFrame = (_now: DOMHighResTimeStamp, meta: VideoFrameCallbackMetadata) => {
      if (!active) return;
      handle = video.requestVideoFrameCallback(onFrame);
      const st = store.getState();
      const pts = st.pts;
      if (!pts || pts.length === 0) return;

      if (!calibratedRef.current && !seekedNonZeroRef.current) {
        offsetRef.current = meta.mediaTime - pts[0];
        calibratedRef.current = true;
      }

      const frame = frameAt(pts, meta.mediaTime, offsetRef.current);
      store.setDisplayedFrame(frame, meta.mediaTime);
      if (!video.seeking) pendingSeekRef.current = null;

      if (!video.paused && st.loopSelected && st.selection?.kind === 'segment') {
        const seg = st.segments.find((x) => x.id === st.selection!.id);
        if (seg && seg.end > seg.start && frame > seg.end) {
          seekInternal(seg.start);
        }
      }
    };

    handle = video.requestVideoFrameCallback(onFrame);
    video.playbackRate = store.getState().rate;

    // Chromium clamps the first seek past the container duration (start-offset MP4: 4.0 s while the last frame is at
    // 4.46 s) and only then extends the duration. Seek again, at most twice per request, once the media has grown.
    const retryClamped = () => {
      const want = wantTimeRef.current;
      if (want === null || !video.paused || video.seeking || retriesRef.current >= 2) return;
      const reachable = Math.min(want, video.duration);
      if (video.currentTime + 1e-3 < reachable) {
        retriesRef.current += 1;
        video.currentTime = reachable;
      }
    };
    const stopRetry = () => {
      wantTimeRef.current = null;
    };
    video.addEventListener('seeked', retryClamped);
    video.addEventListener('durationchange', retryClamped);
    video.addEventListener('play', stopRetry);
    video.addEventListener('ended', stopRetry);

    // If Chromium already has the first frame decoded (e.g. cached proxy URL), nudge presentation so rVFC fires.
    if (video.readyState >= 2) {
      video.currentTime = video.currentTime;
    }

    return () => {
      active = false;
      if (handle) video.cancelVideoFrameCallback(handle);
      video.removeEventListener('seeked', retryClamped);
      video.removeEventListener('durationchange', retryClamped);
      video.removeEventListener('play', stopRetry);
      video.removeEventListener('ended', stopRetry);
    };
  }, [videoSrc, s.mediaError]);

  // Displayed video pixel dimensions (videoWidth/videoHeight already include rotation metadata).
  const videoW = videoDims.w || s.info?.width || 0;
  const videoH = videoDims.h || s.info?.height || 0;
  const boxRect = useMemo(
    () => (hasBoxes && videoSrc && !s.mediaError ? letterboxRect(stageBox.w, stageBox.h, videoW, videoH) : null),
    [hasBoxes, videoSrc, s.mediaError, stageBox.w, stageBox.h, videoW, videoH],
  );

  // Evaluate visible tracks strictly at `s.displayedFrame` (never `video.currentTime`).
  const visibleBoxes = useMemo(() => {
    if (!hasBoxes) return [];
    const sorted = [...s.tracks].sort((a, b) => a.id - b.id);
    const out: {
      id: number;
      label: string;
      box: Box;
      occluded: boolean;
      keyframe: boolean;
      selected: boolean;
      pending: boolean;
      actions: string[];
    }[] = [];
    for (const tr of sorted) {
      const st = trackStateAt(tr, s.displayedFrame);
      if (!st) continue;
      out.push({
        id: tr.id,
        label: tr.label,
        box: [round2(st.box[0]), round2(st.box[1]), round2(st.box[2]), round2(st.box[3])],
        occluded: st.occluded,
        keyframe: st.keyframe,
        selected: s.selection?.kind === 'track' && s.selection.id === tr.id,
        pending: tr.review === 'pending',
        actions: trackActionsAt(tr, s.displayedFrame),
      });
    }
    return out;
  }, [hasBoxes, s.tracks, s.displayedFrame, s.selection]);

  const dataBoxes = useMemo(
    () =>
      JSON.stringify(
        visibleBoxes.map(({ id, label, box, occluded, keyframe, selected, actions }) => ({
          id,
          label,
          box,
          occluded,
          keyframe,
          selected,
          actions,
        })),
      ),
    [visibleBoxes],
  );

  // Draw track boxes overlay at `s.displayedFrame`
  useEffect(() => {
    const c = overlayRef.current;
    if (!c || !boxRect) return;
    const dpr = devicePixelRatio || 1;
    const cw = Math.max(1, Math.round(boxRect.width * dpr));
    const ch = Math.max(1, Math.round(boxRect.height * dpr));
    if (c.width !== cw || c.height !== ch) {
      c.width = cw;
      c.height = ch;
    }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, boxRect.width, boxRect.height);

    const sc = boxRect.scale;
    const drawBox = (
      id: number,
      label: string,
      box: Box,
      opts: { occluded: boolean; keyframe: boolean; selected: boolean; pending: boolean; actions: string[] },
    ) => {
      const x1 = box[0] * sc;
      const y1 = box[1] * sc;
      const w = Math.max(1, (box[2] - box[0]) * sc);
      const h = Math.max(1, (box[3] - box[1]) * sc);
      const color = trackColor(id);

      ctx.fillStyle = trackColor(id, opts.selected ? 0.2 : 0.08);
      ctx.fillRect(x1, y1, w, h);

      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = opts.selected ? 2.5 : 1.75;
      if (opts.occluded) ctx.setLineDash([6, 4]);
      else if (opts.pending) ctx.setLineDash([3, 3]);
      ctx.strokeRect(x1 + 0.5, y1 + 0.5, Math.max(1, w - 1), Math.max(1, h - 1));
      ctx.restore();

      // Corner handles: solid squares on keyframes, hollow on selected interpolated frames
      if (opts.keyframe || opts.selected) {
        const hs = 7;
        const half = hs / 2;
        const corners: [number, number][] = [
          [x1, y1],
          [x1 + w, y1],
          [x1, y1 + h],
          [x1 + w, y1 + h],
        ];
        for (const [hx, hy] of corners) {
          ctx.fillStyle = opts.keyframe ? color : '#ffffff';
          ctx.strokeStyle = opts.keyframe ? '#ffffff' : color;
          ctx.lineWidth = 1.5;
          ctx.fillRect(hx - half, hy - half, hs, hs);
          ctx.strokeRect(hx - half, hy - half, hs, hs);
        }
      }

      // #id + label (+ active actions at displayed frame) badge
      const actionSuffix = opts.actions.length > 0 ? ` · ${opts.actions.join(', ')}` : '';
      const tag = `#${id} ${label}${actionSuffix}${opts.pending ? ' ◌' : ''}`;
      ctx.font = TAG_FONT;
      const tw = ctx.measureText(tag).width + 8;
      const th = 18;
      const tx = Math.max(0, Math.min(boxRect.width - tw, x1));
      const ty = y1 >= th + 2 ? y1 - th - 1 : Math.min(boxRect.height - th, y1 + 1);
      ctx.fillStyle = color;
      ctx.fillRect(tx, ty, tw, th);
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.fillText(tag, tx + 4, ty + th / 2);
    };

    for (const item of visibleBoxes) {
      if (boxPreview?.kind === 'edit' && boxPreview.trackId === item.id) {
        drawBox(item.id, item.label, boxPreview.box, {
          occluded: item.occluded,
          keyframe: true,
          selected: true,
          pending: item.pending,
          actions: item.actions,
        });
      } else {
        drawBox(item.id, item.label, item.box, {
          occluded: item.occluded,
          keyframe: item.keyframe,
          selected: item.selected,
          pending: item.pending,
          actions: item.actions,
        });
      }
    }

    if (boxPreview?.kind === 'create') {
      const [bx1, by1, bx2, by2] = boxPreview.box;
      const x1 = bx1 * sc;
      const y1 = by1 * sc;
      const w = Math.max(1, (bx2 - bx1) * sc);
      const h = Math.max(1, (by2 - by1) * sc);
      ctx.save();
      ctx.fillStyle = 'rgba(20, 108, 67, 0.18)';
      ctx.fillRect(x1, y1, w, h);
      ctx.strokeStyle = '#5ad19a';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(x1 + 0.5, y1 + 0.5, Math.max(1, w - 1), Math.max(1, h - 1));
      ctx.restore();
    }
  }, [boxRect, visibleBoxes, boxPreview]);

  // ---------- Box overlay pointer interaction ----------

  const toVideoPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = overlayRef.current!.getBoundingClientRect();
    const cx = e.clientX - r.left;
    const cy = e.clientY - r.top;
    const sx = r.width > 0 ? videoW / r.width : 1;
    const sy = r.height > 0 ? videoH / r.height : 1;
    return {
      cx,
      cy,
      vx: Math.max(0, Math.min(videoW, cx * sx)),
      vy: Math.max(0, Math.min(videoH, cy * sy)),
    };
  };

  const cursorForHit = (part: BoxHitPart | null) => {
    if (!part) return s.tool === 'box' && store.editable() ? 'crosshair' : 'default';
    if (!store.editable()) return 'pointer';
    if (part === 'nw' || part === 'se') return 'nwse-resize';
    if (part === 'ne' || part === 'sw') return 'nesw-resize';
    return 'move';
  };

  const onBoxPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!boxRect || !s.info || e.button !== 0) return;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const { cx, cy, vx, vy } = toVideoPoint(e);
    const hit = hitTrackBox(visibleBoxes, vx, vy, boxRect.scale);

    if (hit) {
      store.selectItem({ kind: 'track', id: hit.id });
      const target = visibleBoxes.find((b) => b.id === hit.id);
      if (target && store.editable()) {
        if (s.playing) store.pausePlayback();
        e.currentTarget.setPointerCapture(e.pointerId);
        boxDragRef.current = {
          kind: hit.part,
          trackId: hit.id,
          frame: s.displayedFrame,
          origBox: [...target.box] as Box,
          startVx: vx,
          startVy: vy,
          startCx: cx,
          startCy: cy,
          moved: false,
        };
      }
      return;
    }

    if (s.tool === 'box' && store.editable()) {
      if (s.playing) store.pausePlayback();
      e.currentTarget.setPointerCapture(e.pointerId);
      boxDragRef.current = {
        kind: 'create',
        frame: s.displayedFrame,
        startVx: vx,
        startVy: vy,
        startCx: cx,
        startCy: cy,
        moved: false,
      };
      return;
    }

    store.selectItem(null);
  };

  const onBoxPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!boxRect || videoW <= 0 || videoH <= 0) return;
    const { cx, cy, vx, vy } = toVideoPoint(e);
    const d = boxDragRef.current;

    if (!d) {
      const hit = hitTrackBox(visibleBoxes, vx, vy, boxRect.scale);
      e.currentTarget.style.cursor = cursorForHit(hit?.part ?? null);
      return;
    }

    if (!d.moved && Math.hypot(cx - d.startCx, cy - d.startCy) < 2) return;
    d.moved = true;

    if (d.kind === 'create') {
      const clamped = clampBox([d.startVx, d.startVy, vx, vy], videoW, videoH);
      showBoxPreview(clamped ? { kind: 'create', box: clamped } : null);
      return;
    }

    const nextBox =
      d.kind === 'body'
        ? moveBox(d.origBox, vx - d.startVx, vy - d.startVy, videoW, videoH)
        : resizeBox(d.origBox, d.kind, vx, vy, videoW, videoH);
    showBoxPreview({ kind: 'edit', trackId: d.trackId, box: nextBox });
  };

  const onBoxPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (boxDragRef.current) onBoxPointerMove(e); // release point counts, even without a pointermove there
    const d = boxDragRef.current;
    boxDragRef.current = null;
    const p = boxPreviewRef.current;
    showBoxPreview(null);
    if (!d || !d.moved || !p) return;

    if (d.kind === 'create' && p.kind === 'create') {
      store.addTrack(p.box, d.frame);
    } else if (d.kind !== 'create' && p.kind === 'edit') {
      store.setTrackBox(d.trackId, d.frame, p.box);
    }
  };

  const proxyProgress = s.work === 'proxy' && s.progress?.kind === 'proxy' ? s.progress : null;

  return (
    <div
      ref={stageRef}
      className="video-stage"
      dir="ltr"
      style={{ height: stageH }}
      data-frame={s.displayedMediaTime !== null ? String(s.displayedFrame) : undefined}
      data-media-time={s.displayedMediaTime !== null ? String(s.displayedMediaTime) : undefined}
    >
      {videoSrc && !s.mediaError ? (
        <>
          <video
            key={videoSrc}
            ref={videoRef}
            className="video-element"
            src={videoSrc}
            preload="auto"
            playsInline
            onClick={hasBoxes ? undefined : () => store.togglePlay()}
            onPlay={() => {
              pendingSeekRef.current = null;
              store.setPlaying(true);
            }}
            onPause={() => store.setPlaying(false)}
            onEnded={() => {
              const st = store.getState();
              if (st.loopSelected && st.selection?.kind === 'segment') {
                const seg = st.segments.find((x) => x.id === st.selection!.id);
                const video = videoRef.current;
                if (seg && video) {
                  seekInternal(seg.start);
                  void video.play().catch(() => {});
                  return;
                }
              }
              store.setPlaying(false);
            }}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              v.playbackRate = store.getState().rate;
              if (v.videoWidth === 0 || v.videoHeight === 0) {
                store.setMediaError(true);
              } else {
                setVideoDims({ w: v.videoWidth, h: v.videoHeight });
              }
            }}
            onResize={(e) => {
              const v = e.currentTarget;
              if (v.videoWidth > 0 && v.videoHeight > 0) {
                setVideoDims({ w: v.videoWidth, h: v.videoHeight });
              }
            }}
            onError={() => {
              if (videoSrc) store.setMediaError(true);
            }}
          />
          {boxRect && (
            <canvas
              ref={overlayRef}
              className="video-box-layer"
              style={{
                insetInlineStart: boxRect.x,
                insetBlockStart: boxRect.y,
                width: boxRect.width,
                height: boxRect.height,
              }}
              data-boxes={dataBoxes}
              role="img"
              aria-label={t('screen.video.boxLayer')}
              onPointerDown={onBoxPointerDown}
              onPointerMove={onBoxPointerMove}
              onPointerUp={onBoxPointerUp}
              onPointerCancel={() => {
                boxDragRef.current = null;
                showBoxPreview(null);
              }}
            />
          )}
        </>
      ) : (
        <div className="video-stage-empty" dir="auto">
          {s.mediaError ? (
            <div className="video-proxy-box" role="alert">
              <p>{t('screen.video.unplayable')}</p>
              <div className="actions">
                <button
                  type="button"
                  className="primary"
                  disabled={s.work === 'proxy'}
                  onClick={() => void store.makeProxy()}
                >
                  {t('screen.video.makeProxy')}
                </button>
                {s.work === 'proxy' && (
                  <button type="button" onClick={() => void store.cancelWork()}>
                    {t('screen.video.cancel')}
                  </button>
                )}
              </div>
              {s.work === 'proxy' && (
                <div className="video-proxy-progress">
                  <progress
                    value={proxyProgress && proxyProgress.total > 0 ? proxyProgress.done : undefined}
                    max={proxyProgress && proxyProgress.total > 0 ? proxyProgress.total : undefined}
                    aria-label={t('screen.video.makeProxy')}
                  />
                  {proxyProgress && proxyProgress.total > 0 && (
                    <span className="hint">
                      <bdi dir="ltr">
                        {fill(t('screen.video.proxyProgress'), {
                          done: num(proxyProgress.done),
                          total: num(proxyProgress.total),
                        })}
                      </bdi>
                    </span>
                  )}
                </div>
              )}
            </div>
          ) : (
            <p className="hint">{s.loading ? t('screen.video.loading') : t('screen.video.noVideo')}</p>
          )}
        </div>
      )}
    </div>
  );
}
