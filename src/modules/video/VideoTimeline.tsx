// Frame-accurate canvas timeline for temporal video annotations (dir="ltr" in every language).
// Renders ruler (frames + timecode), events row (diamonds), one packed row group per label, live-mark bars,
// and playhead. Uses binary-searched visible slices so 100k segments stay smooth.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { VideoEvent, VideoSegment, VideoTrack, VideoTrackAction, VideoTrackKeyframe } from '../../bridge.ts';
import type { Translate } from '../../i18n/index.ts';
import type { VideoSlot } from './VideoEditor.tsx';
import * as store from './store.ts';
import {
  clampFrame,
  clampSegment,
  clampVideoView,
  fitVideoView,
  hitSegmentInLane,
  packSegmentsByLabel,
  sampleFrames,
  timecode,
  trackColor,
  videoLabelColor,
  videoTickStep,
  visibleEventsSlice,
  visibleKeyframesSlice,
  visibleRange,
  visibleSliceInLane,
  zoomVideoAround,
  type TrackVisibleRange,
  type VideoView,
} from './video-core.ts';

const RULER_H = 26;
const EVENTS_H = 24;
const LANE_H = 22;
const ACTION_H = 12;
const ACTION_GAP = 1;
const GROUP_GAP = 2;
const GUTTER_W = 104;
const SAMPLE_TICK_MIN_PX = 6;

const COLORS = {
  light: {
    bg: '#ffffff',
    alt: '#f3f5f7',
    gutter: '#eef2f5',
    grid: '#d3d9e0',
    text: '#141a21',
    muted: '#4f5b67',
    playhead: '#b42318',
    playBand: 'rgba(180, 35, 24, 0.12)',
    liveBg: 'rgba(20, 108, 67, 0.2)',
    sampleTick: '#146c43',
    sampleGuide: 'rgba(20, 108, 67, 0.16)',
  },
  dark: {
    bg: '#21262c',
    alt: '#1b1f24',
    gutter: '#171b20',
    grid: '#343b44',
    text: '#e8ecf1',
    muted: '#a1acb8',
    playhead: '#ff8b7e',
    playBand: 'rgba(255, 139, 126, 0.16)',
    liveBg: 'rgba(90, 209, 154, 0.22)',
    sampleTick: '#5ad19a',
    sampleGuide: 'rgba(90, 209, 154, 0.18)',
  },
};

const FONT = '12px "Segoe UI", system-ui, sans-serif';
const SMALL_FONT = '11px "Segoe UI", system-ui, sans-serif';
const TINY_FONT = '10px "Segoe UI", system-ui, sans-serif';

type Drag =
  | { kind: 'scrub' }
  | { kind: 'create'; label: string; fromFrame: number; x: number; moved: boolean }
  | { kind: 'start' | 'end' | 'body'; segment: VideoSegment; fromFrame: number; x: number; moved: boolean }
  | { kind: 'event'; event: VideoEvent; fromFrame: number; x: number; moved: boolean };

type Preview =
  | { kind: 'segment'; segment: VideoSegment }
  | { kind: 'event'; event: VideoEvent };

let zoomCmd: ((c: 'in' | 'out' | 'fit') => void) | null = null;
export const zoomVideo = (c: 'in' | 'out' | 'fit') => zoomCmd?.(c);

export default function VideoTimeline({ t, slot = 'temporal-action' }: { t: Translate; slot?: VideoSlot }) {
  const s = useSyncExternalStore(store.subscribe, store.getState);
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [view, setView] = useState<VideoView>({ start: 0, pxPerFrame: 1 });
  const [preview, setPreview] = useState<Preview | null>(null);
  // Latest drag preview, readable in pointerup before React has rendered the last pointermove.
  const previewRef = useRef<Preview | null>(null);
  const showPreview = (p: Preview | null) => {
    previewRef.current = p;
    setPreview(p);
  };
  const [, redraw] = useState(0);
  const dragRef = useRef<Drag | null>(null);
  const fittedRef = useRef('');
  const fitWRef = useRef(0);

  const frames = s.info?.frames ?? 0;
  const pts = s.pts;
  const plotW = Math.max(1, width - GUTTER_W);

  const labelOrder = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    const push = (l: string | null | undefined) => {
      if (l && !seen.has(l)) {
        seen.add(l);
        out.push(l);
      }
    };
    for (const l of s.vocab.segmentLabels) push(l);
    push(s.activeLabel);
    for (const l of Object.keys(s.liveMarks)) push(l);
    return out;
  }, [s.vocab.segmentLabels, s.activeLabel, s.liveMarks]);

  const groups = useMemo(() => packSegmentsByLabel(s.segments, labelOrder), [s.segments, labelOrder]);

  const sortedEvents = useMemo(
    () => [...s.events].sort((a, b) => a.frame - b.frame || a.id.localeCompare(b.id)),
    [s.events],
  );

  const hasTracks = slot === 'object-tracking' || slot === 'spatiotemporal';
  const isSpatio = slot === 'spatiotemporal';

  const sortedTracks = useMemo(
    () => (hasTracks ? [...s.tracks].sort((a, b) => a.id - b.id) : []),
    [hasTracks, s.tracks],
  );

  const samples = useMemo(
    () => (isSpatio && pts ? sampleFrames(pts, s.stepSec) : []),
    [isSpatio, pts, s.stepSec],
  );

  // Compute vertical geometry of events row, every packed label group, track rows, and (in spatiotemporal) action sub-rows.
  const layout = useMemo(() => {
    const eventsTop = RULER_H;
    const rowsTop = eventsTop + EVENTS_H;
    let y = rowsTop;
    const items: { label: string; yTop: number; yBot: number; lanes: VideoSegment[][] }[] = [];
    for (const g of groups) {
      const h = Math.max(1, g.lanes.length) * LANE_H;
      items.push({ label: g.label, yTop: y, yBot: y + h, lanes: g.lanes });
      y += h + GROUP_GAP;
    }
    const trackItems: { track: VideoTrack; yTop: number; yBot: number; vis: TrackVisibleRange | null }[] = [];
    const actionItems: {
      trackId: number;
      label: string;
      actions: VideoTrackAction[];
      yTop: number;
      yBot: number;
    }[] = [];
    for (const track of sortedTracks) {
      const vis = frames > 0 ? visibleRange(track, frames) : null;
      trackItems.push({ track, yTop: y, yBot: y + LANE_H, vis });
      y += LANE_H;
      if (isSpatio && track.actions.length > 0) {
        const byLabel = new Map<string, VideoTrackAction[]>();
        for (const a of track.actions) {
          const list = byLabel.get(a.label);
          if (list) list.push(a);
          else byLabel.set(a.label, [a]);
        }
        const labels = [...byLabel.keys()].sort((a, b) => a.localeCompare(b));
        for (const lbl of labels) {
          y += ACTION_GAP;
          actionItems.push({
            trackId: track.id,
            label: lbl,
            actions: byLabel.get(lbl)!,
            yTop: y,
            yBot: y + ACTION_H,
          });
          y += ACTION_H;
        }
      }
      y += GROUP_GAP;
    }
    const height = Math.max(rowsTop + LANE_H, y);
    return { eventsTop, rowsTop, items, trackItems, actionItems, height };
  }, [groups, sortedTracks, frames, isSpatio]);

  const dataView = useMemo(
    () => JSON.stringify({ start: view.start, pxPerFrame: view.pxPerFrame, gutter: GUTTER_W }),
    [view.start, view.pxPerFrame],
  );

  const dataRows = useMemo(() => {
    const rows: { kind: 'label' | 'track' | 'action'; key: string; y0: number; y1: number }[] = [];
    for (const g of layout.items) rows.push({ kind: 'label', key: g.label, y0: g.yTop, y1: g.yBot });
    const actionsByTrack = new Map<number, typeof layout.actionItems>();
    for (const act of layout.actionItems) {
      const list = actionsByTrack.get(act.trackId);
      if (list) list.push(act);
      else actionsByTrack.set(act.trackId, [act]);
    }
    for (const tr of layout.trackItems) {
      rows.push({ kind: 'track', key: String(tr.track.id), y0: tr.yTop, y1: tr.yBot });
      for (const act of actionsByTrack.get(tr.track.id) ?? []) {
        rows.push({ kind: 'action', key: `${act.trackId}:${act.label}`, y0: act.yTop, y1: act.yBot });
      }
    }
    return JSON.stringify(rows);
  }, [layout.items, layout.trackItems, layout.actionItems]);

  // Measure container width
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  // Redraw on theme toggle
  useEffect(() => {
    const obs = new MutationObserver(() => redraw((n) => n + 1));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);

  // Fit on new video open; keep fitted when container width changes
  const fileKey = frames > 0 ? `${s.folder?.folderId}/${s.index}/${frames}` : '';
  useEffect(() => {
    if (!width || frames <= 0) return;
    const prevW = fitWRef.current;
    fitWRef.current = plotW;
    if (fittedRef.current !== fileKey) {
      fittedRef.current = fileKey;
      setView(fitVideoView(frames, plotW));
    } else {
      setView((v) => {
        const old = fitVideoView(frames, prevW || plotW);
        const atFit =
          Math.abs(v.pxPerFrame - old.pxPerFrame) <= old.pxPerFrame * 1e-6 &&
          Math.abs((v.start - old.start) * v.pxPerFrame) < 1;
        return atFit ? fitVideoView(frames, plotW) : clampVideoView(v, frames, plotW);
      });
    }
  }, [fileKey, width, frames, plotW]);

  // Sync horizontal scrollbar with view.start
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el || frames <= 0) return;
    const targetScroll = view.start * view.pxPerFrame;
    if (Math.abs(el.scrollLeft - targetScroll) > 1) el.scrollLeft = targetScroll;
  }, [view, frames]);

  zoomCmd = (c) => {
    if (frames <= 0 || plotW < 2) return;
    setView((v) =>
      c === 'fit'
        ? fitVideoView(frames, plotW)
        : zoomVideoAround(v, c === 'in' ? 2 : 0.5, plotW / 2, frames, plotW),
    );
  };

  // Ctrl+wheel zooms around pointer; Shift+wheel or horizontal wheel scrolls
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (frames <= 0) return;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const anchorX = Math.max(0, e.clientX - rect.left - GUTTER_W);
        setView((v) => zoomVideoAround(v, e.deltaY < 0 ? 1.25 : 0.8, anchorX, frames, plotW));
      } else if (Math.abs(e.deltaX) > 0 || e.shiftKey) {
        e.preventDefault();
        el.scrollLeft += e.deltaX || e.deltaY;
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [frames, plotW]);

  // ---------- Canvas draw ----------
  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !width) return;
    const dpr = devicePixelRatio || 1;
    const cw = Math.round(width * dpr);
    const ch = Math.round(layout.height * dpr);
    if (c.width !== cw || c.height !== ch) {
      c.width = cw;
      c.height = ch;
    }
    const ctx = c.getContext('2d')!;
    const dark = document.documentElement.dataset.theme === 'dark';
    const k = COLORS[dark ? 'dark' : 'light'];
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = k.bg;
    ctx.fillRect(0, 0, width, layout.height);
    ctx.font = FONT;
    ctx.textBaseline = 'middle';

    if (frames <= 0 || !pts) {
      ctx.fillStyle = k.muted;
      ctx.fillText(t('screen.video.noVideo'), 12, RULER_H + 14);
      return;
    }

    const toX = (frameCoord: number) => GUTTER_W + (frameCoord - view.start) * view.pxPerFrame;
    const visStartFrame = Math.max(0, Math.floor(view.start) - 1);
    const visEndFrame = Math.min(frames - 1, Math.ceil(view.start + plotW / view.pxPerFrame) + 1);

    // Gutter background
    ctx.fillStyle = k.gutter;
    ctx.fillRect(0, 0, GUTTER_W, layout.height);
    ctx.strokeStyle = k.grid;
    ctx.beginPath();
    ctx.moveTo(GUTTER_W - 0.5, 0);
    ctx.lineTo(GUTTER_W - 0.5, layout.height);
    ctx.stroke();

    // Ruler ticks (frame index + timecode)
    const step = videoTickStep(view.pxPerFrame, 120);
    ctx.strokeStyle = k.grid;
    ctx.beginPath();
    ctx.moveTo(0, RULER_H - 0.5);
    ctx.lineTo(width, RULER_H - 0.5);
    const firstTick = Math.max(0, Math.ceil(view.start / step) * step);
    for (let f = firstTick, guard = 0; f <= frames - 1 && f <= visEndFrame && guard < 200; f += step, guard++) {
      const x = Math.round(toX(f)) + 0.5;
      if (x < GUTTER_W || x > width) continue;
      ctx.moveTo(x, RULER_H - 6);
      ctx.lineTo(x, layout.height);
      ctx.fillStyle = k.muted;
      ctx.font = SMALL_FONT;
      const tc = pts[f] !== undefined ? timecode(pts[f]) : '';
      ctx.fillText(`${f} · ${tc}`, x + 3, RULER_H / 2);
    }
    ctx.stroke();

    // Events row background & gutter label
    ctx.fillStyle = k.alt;
    ctx.fillRect(GUTTER_W, layout.eventsTop, plotW, EVENTS_H);
    ctx.fillStyle = k.muted;
    ctx.font = SMALL_FONT;
    ctx.save();
    ctx.beginPath();
    ctx.rect(6, layout.eventsTop, GUTTER_W - 10, EVENTS_H);
    ctx.clip();
    ctx.fillText(t('screen.video.eventsRow'), 8, layout.eventsTop + EVENTS_H / 2);
    ctx.restore();
    ctx.strokeStyle = k.grid;
    ctx.beginPath();
    ctx.moveTo(0, layout.rowsTop - 0.5);
    ctx.lineTo(width, layout.rowsTop - 0.5);
    ctx.stroke();

    // Label group rows + gutters
    layout.items.forEach((group, gi) => {
      const gh = group.yBot - group.yTop;
      ctx.fillStyle = gi % 2 === 1 ? k.alt : k.bg;
      ctx.fillRect(GUTTER_W, group.yTop, plotW, gh);
      ctx.fillStyle = k.gutter;
      ctx.fillRect(0, group.yTop, GUTTER_W - 1, gh);
      ctx.fillStyle = videoLabelColor(group.label);
      ctx.fillRect(4, group.yTop + 4, 6, Math.max(10, gh - 8));
      ctx.save();
      ctx.beginPath();
      ctx.rect(14, group.yTop, GUTTER_W - 18, gh);
      ctx.clip();
      ctx.fillStyle = group.label === s.activeLabel ? k.text : k.muted;
      ctx.font = group.label === s.activeLabel ? `600 ${SMALL_FONT}` : SMALL_FONT;
      ctx.fillText(group.label, 16, group.yTop + gh / 2);
      ctx.restore();
      ctx.strokeStyle = k.grid;
      ctx.beginPath();
      ctx.moveTo(0, group.yBot + 0.5);
      ctx.lineTo(width, group.yBot + 0.5);
      ctx.stroke();
    });

    // Track rows + gutters (tracking & spatiotemporal slots)
    layout.trackItems.forEach((trRow, ti) => {
      const { track, yTop, yBot } = trRow;
      const rh = yBot - yTop;
      const isSelected = s.selection?.kind === 'track' && s.selection.id === track.id;
      ctx.fillStyle = isSelected ? trackColor(track.id, 0.14) : (layout.items.length + ti) % 2 === 1 ? k.alt : k.bg;
      ctx.fillRect(GUTTER_W, yTop, plotW, rh);
      ctx.fillStyle = isSelected ? trackColor(track.id, 0.2) : k.gutter;
      ctx.fillRect(0, yTop, GUTTER_W - 1, rh);
      ctx.fillStyle = trackColor(track.id);
      ctx.fillRect(4, yTop + 4, 6, Math.max(10, rh - 8));
      ctx.save();
      ctx.beginPath();
      ctx.rect(14, yTop, GUTTER_W - 18, rh);
      ctx.clip();
      ctx.fillStyle = isSelected ? k.text : k.muted;
      ctx.font = isSelected ? `600 ${SMALL_FONT}` : SMALL_FONT;
      ctx.fillText(`#${track.id} ${track.label}`, 16, yTop + rh / 2);
      ctx.restore();
      ctx.strokeStyle = k.grid;
      ctx.beginPath();
      ctx.moveTo(0, yBot + 0.5);
      ctx.lineTo(width, yBot + 0.5);
      ctx.stroke();
    });

    // Action sub-rows under each track (spatiotemporal slot)
    for (const actRow of layout.actionItems) {
      const { label, yTop, yBot } = actRow;
      const rh = yBot - yTop;
      ctx.fillStyle = k.bg;
      ctx.fillRect(GUTTER_W, yTop, plotW, rh);
      ctx.fillStyle = k.gutter;
      ctx.fillRect(0, yTop, GUTTER_W - 1, rh);
      ctx.fillStyle = videoLabelColor(label);
      ctx.fillRect(14, yTop + 2, 4, Math.max(6, rh - 4));
      ctx.save();
      ctx.beginPath();
      ctx.rect(22, yTop, GUTTER_W - 25, rh);
      ctx.clip();
      ctx.fillStyle = k.muted;
      ctx.font = TINY_FONT;
      ctx.fillText(label, 22, yTop + rh / 2);
      ctx.restore();
      ctx.strokeStyle = k.grid;
      ctx.beginPath();
      ctx.moveTo(0, yBot + 0.5);
      ctx.lineTo(width, yBot + 0.5);
      ctx.stroke();
    }

    // Sample-frame tick marks (spatiotemporal slot, when zoomed in enough)
    const sampleGapPx = s.info && s.info.fps > 0 ? s.stepSec * s.info.fps * view.pxPerFrame : 0;
    if (isSpatio && samples.length > 0 && sampleGapPx >= SAMPLE_TICK_MIN_PX) {
      // Binary search visible sample slice [visStartFrame, visEndFrame]
      let lo = 0;
      let hi = samples.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (samples[mid] < visStartFrame) lo = mid + 1;
        else hi = mid;
      }
      ctx.save();
      ctx.strokeStyle = k.sampleGuide;
      ctx.beginPath();
      for (let i = lo; i < samples.length && samples[i] <= visEndFrame; i++) {
        const x = Math.round(toX(samples[i] + 0.5)) + 0.5;
        if (x < GUTTER_W || x > width) continue;
        ctx.moveTo(x, RULER_H);
        ctx.lineTo(x, layout.height);
      }
      ctx.stroke();
      ctx.strokeStyle = k.sampleTick;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = lo; i < samples.length && samples[i] <= visEndFrame; i++) {
        const x = Math.round(toX(samples[i] + 0.5)) + 0.5;
        if (x < GUTTER_W || x > width) continue;
        ctx.moveTo(x, RULER_H - 6);
        ctx.lineTo(x, RULER_H);
      }
      ctx.stroke();
      ctx.restore();
    }

    if (layout.items.length === 0 && layout.trackItems.length === 0) {
      ctx.fillStyle = k.muted;
      ctx.font = FONT;
      ctx.fillText(t('screen.video.timelineHint'), GUTTER_W + 10, layout.rowsTop + LANE_H / 2);
    }

    // Clip to plot area for segments, live marks, events, and playhead
    ctx.save();
    ctx.beginPath();
    ctx.rect(GUTTER_W, RULER_H, plotW, layout.height - RULER_H);
    ctx.clip();

    // Draw packed segments (visible slice only: O(log N) per lane)
    const previewSeg = preview?.kind === 'segment' ? preview.segment : null;
    for (const group of layout.items) {
      for (let li = 0; li < group.lanes.length; li++) {
        const lane = group.lanes[li];
        const y = group.yTop + li * LANE_H;
        const [from, to] = visibleSliceInLane(lane, visStartFrame, visEndFrame);
        for (let i = from; i < to; i++) {
          const seg = lane[i];
          if (previewSeg && previewSeg.id === seg.id) continue;
          drawSegmentBar(ctx, seg, y, toX, k, s.selection?.kind === 'segment' && s.selection.id === seg.id);
        }
      }

      // Active live mark for this label
      if (Object.prototype.hasOwnProperty.call(s.liveMarks, group.label)) {
        const startF = s.liveMarks[group.label];
        const a = Math.min(startF, s.displayedFrame);
        const b = Math.max(startF, s.displayedFrame);
        const x0 = toX(a);
        const x1 = Math.max(x0 + 4, toX(b + 1));
        ctx.fillStyle = videoLabelColor(group.label, 0.25);
        ctx.fillRect(x0, group.yTop + 2, x1 - x0, LANE_H - 4);
        ctx.setLineDash([5, 3]);
        ctx.strokeStyle = videoLabelColor(group.label);
        ctx.lineWidth = 2;
        ctx.strokeRect(x0 + 0.5, group.yTop + 2.5, Math.max(1, x1 - x0 - 1), LANE_H - 5);
        ctx.setLineDash([]);
        ctx.lineWidth = 1;
      }
    }

    // Draw active drag preview segment on top
    if (previewSeg) {
      const targetGroup = layout.items.find((g) => g.label === previewSeg.label);
      const py = targetGroup ? targetGroup.yTop : layout.rowsTop;
      drawSegmentBar(ctx, previewSeg, py, toX, k, true);
    }

    // Draw track visible spans and keyframe diamonds (visible range only)
    for (const trRow of layout.trackItems) {
      const { track, yTop, vis } = trRow;
      const isSelected = s.selection?.kind === 'track' && s.selection.id === track.id;
      const color = trackColor(track.id);

      if (vis) {
        for (const span of vis.spans) {
          if (span.end < visStartFrame || span.start > visEndFrame) continue;
          const rawX0 = toX(span.start);
          const rawX1 = Math.max(rawX0 + 3, toX(span.end + 1));
          const x0 = Math.max(GUTTER_W - 2, rawX0);
          const x1 = Math.min(width + 2, rawX1);
          const w = Math.max(2, x1 - x0);
          ctx.fillStyle = trackColor(track.id, track.review === 'pending' ? 0.2 : 0.38);
          ctx.fillRect(x0, yTop + 4, w, LANE_H - 8);
          ctx.setLineDash(track.review === 'pending' ? [4, 3] : []);
          ctx.lineWidth = isSelected ? 2 : 1;
          ctx.strokeStyle = isSelected ? k.text : color;
          ctx.strokeRect(x0 + 0.5, yTop + 4.5, Math.max(1, w - 1), LANE_H - 9);
          ctx.setLineDash([]);
          ctx.lineWidth = 1;
        }
      }

      const [kfFrom, kfTo] = visibleKeyframesSlice(track.keyframes, visStartFrame, visEndFrame);
      const cy = yTop + LANE_H / 2;
      for (let i = kfFrom; i < kfTo; i++) {
        drawKeyframeDiamond(ctx, track.keyframes[i], cy, toX, color, k, isSelected);
      }
    }

    // Draw thin action bars under each track row (spatiotemporal slot)
    for (const actRow of layout.actionItems) {
      const { label, actions, yTop } = actRow;
      const stroke = videoLabelColor(label);
      for (const a of actions) {
        if (a.end < visStartFrame || a.start > visEndFrame) continue;
        const rawX0 = toX(a.start);
        const rawX1 = Math.max(rawX0 + 3, toX(a.end + 1));
        const x0 = Math.max(GUTTER_W - 2, rawX0);
        const x1 = Math.min(width + 2, rawX1);
        const w = Math.max(2, x1 - x0);
        const pending = a.review === 'pending';
        ctx.fillStyle = videoLabelColor(label, pending ? 0.3 : 0.72);
        ctx.fillRect(x0, yTop + 2, w, ACTION_H - 4);
        ctx.setLineDash(pending ? [3, 2] : []);
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1;
        ctx.strokeRect(x0 + 0.5, yTop + 2.5, Math.max(1, w - 1), ACTION_H - 5);
        ctx.setLineDash([]);
      }
    }

    // Draw visible events (diamonds)
    const previewEvt = preview?.kind === 'event' ? preview.event : null;
    const [eFrom, eTo] = visibleEventsSlice(sortedEvents, visStartFrame, visEndFrame);
    for (let i = eFrom; i < eTo; i++) {
      const evt = sortedEvents[i];
      if (previewEvt && previewEvt.id === evt.id) continue;
      drawEventDiamond(
        ctx,
        evt,
        layout.eventsTop + EVENTS_H / 2,
        toX,
        k,
        s.selection?.kind === 'event' && s.selection.id === evt.id,
      );
    }
    if (previewEvt) {
      drawEventDiamond(ctx, previewEvt, layout.eventsTop + EVENTS_H / 2, toX, k, true);
    }

    // Playhead band (when zoomed in enough to see individual frames)
    if (view.pxPerFrame >= 4) {
      const bx0 = toX(s.displayedFrame);
      ctx.fillStyle = k.playBand;
      ctx.fillRect(bx0, RULER_H, view.pxPerFrame, layout.height - RULER_H);
    }
    ctx.restore();

    // Playhead line + ruler triangle
    const phX = toX(s.displayedFrame + 0.5);
    if (phX >= GUTTER_W - 1 && phX <= width + 1) {
      ctx.strokeStyle = k.playhead;
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      ctx.moveTo(Math.round(phX) + 0.5, RULER_H - 8);
      ctx.lineTo(Math.round(phX) + 0.5, layout.height);
      ctx.stroke();
      ctx.lineWidth = 1;

      ctx.fillStyle = k.playhead;
      ctx.beginPath();
      ctx.moveTo(phX, RULER_H - 1);
      ctx.lineTo(phX - 5, RULER_H - 9);
      ctx.lineTo(phX + 5, RULER_H - 9);
      ctx.closePath();
      ctx.fill();
    }
  });

  // ---------- Pointer interaction ----------

  const pointerInfo = (e: React.PointerEvent | React.MouseEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const relX = x - GUTTER_W;
    const rawFrame = view.start + relX / view.pxPerFrame;
    const frame = clampFrame(Math.floor(rawFrame), frames);
    return { x, relX, y, frame };
  };

  const hitEventAt = (relX: number): VideoEvent | null => {
    const padFrames = Math.ceil(10 / Math.max(0.01, view.pxPerFrame));
    const center = Math.floor(view.start + relX / view.pxPerFrame);
    const [from, to] = visibleEventsSlice(sortedEvents, Math.max(0, center - padFrames), Math.min(frames - 1, center + padFrames));
    let best: VideoEvent | null = null;
    let bestDist = 9;
    for (let i = from; i < to; i++) {
      const evt = sortedEvents[i];
      const ex = (evt.frame + 0.5 - view.start) * view.pxPerFrame;
      const dist = Math.abs(relX - ex);
      if (dist <= bestDist) {
        bestDist = dist;
        best = evt;
      }
    }
    return best;
  };

  const laneAt = (y: number) => {
    for (const g of layout.items) {
      if (y >= g.yTop && y < g.yBot) {
        const laneIdx = Math.min(g.lanes.length - 1, Math.max(0, Math.floor((y - g.yTop) / LANE_H)));
        return { label: g.label, lane: g.lanes[laneIdx] };
      }
    }
    return null;
  };

  const trackRowAt = (y: number) => {
    for (const tr of layout.trackItems) {
      if (y >= tr.yTop && y < tr.yBot) return tr;
    }
    return null;
  };

  const actionRowAt = (y: number) => {
    for (const act of layout.actionItems) {
      if (y >= act.yTop && y < act.yBot) return act;
    }
    return null;
  };

  const hitKeyframeInTrack = (track: VideoTrack, relX: number): VideoTrackKeyframe | null => {
    const padFrames = Math.ceil(10 / Math.max(0.01, view.pxPerFrame));
    const center = Math.floor(view.start + relX / view.pxPerFrame);
    const [from, to] = visibleKeyframesSlice(
      track.keyframes,
      Math.max(0, center - padFrames),
      Math.min(frames - 1, center + padFrames),
    );
    let best: VideoTrackKeyframe | null = null;
    let bestDist = 8;
    for (let i = from; i < to; i++) {
      const kf = track.keyframes[i];
      const kx = (kf.frame + 0.5 - view.start) * view.pxPerFrame;
      const dist = Math.abs(relX - kx);
      if (dist <= bestDist) {
        bestDist = dist;
        best = kf;
      }
    }
    return best;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (frames <= 0 || e.button !== 0) return;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const { x, relX, y, frame } = pointerInfo(e);

    // Click in gutter selects label or track
    if (x < GUTTER_W) {
      const target = laneAt(y);
      if (target) {
        store.chooseLabel(target.label);
        return;
      }
      const tr = trackRowAt(y);
      if (tr) {
        store.selectItem({ kind: 'track', id: tr.track.id });
        return;
      }
      const act = actionRowAt(y);
      if (act) store.selectItem({ kind: 'track', id: act.trackId });
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);

    // Ruler scrub
    if (y < RULER_H) {
      dragRef.current = { kind: 'scrub' };
      store.seekToFrame(frame);
      return;
    }

    // Events row
    if (y < layout.rowsTop) {
      const hitEvt = hitEventAt(relX);
      if (hitEvt) {
        store.selectItem({ kind: 'event', id: hitEvt.id });
        store.seekToFrame(hitEvt.frame);
        if (store.editable()) {
          dragRef.current = { kind: 'event', event: hitEvt, fromFrame: frame, x: relX, moved: false };
        }
        return;
      }
      store.seekToFrame(frame);
      return;
    }

    // Track rows (click row = select track, click diamond = seek to that keyframe)
    const trRow = trackRowAt(y);
    if (trRow) {
      store.selectItem({ kind: 'track', id: trRow.track.id });
      const hitKf = hitKeyframeInTrack(trRow.track, relX);
      if (hitKf) store.seekToFrame(hitKf.frame);
      return;
    }

    // Action sub-rows (click selects owning track and seeks to frame)
    const actRow = actionRowAt(y);
    if (actRow) {
      store.selectItem({ kind: 'track', id: actRow.trackId });
      store.seekToFrame(frame);
      return;
    }

    // Label rows
    const row = laneAt(y);
    if (row) {
      const hit = hitSegmentInLane(row.lane, relX, view);
      if (hit) {
        store.selectItem({ kind: 'segment', id: hit.id });
        const seg = s.segments.find((item) => item.id === hit.id);
        if (seg && store.editable()) {
          dragRef.current = { kind: hit.part, segment: seg, fromFrame: frame, x: relX, moved: false };
        }
        return;
      }
    }

    if (s.tool === 'segment' && store.editable()) {
      const label = row?.label ?? s.activeLabel ?? s.vocab.segmentLabels[0] ?? 'action';
      dragRef.current = { kind: 'create', label, fromFrame: frame, x: relX, moved: false };
      return;
    }

    store.selectItem(null);
    store.seekToFrame(frame);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (frames <= 0) return;
    const { relX, y, frame } = pointerInfo(e);
    const d = dragRef.current;

    if (!d) {
      if (relX < 0) {
        e.currentTarget.style.cursor = y >= layout.rowsTop ? 'pointer' : 'default';
        return;
      }
      if (y < RULER_H) {
        e.currentTarget.style.cursor = 'col-resize';
        return;
      }
      if (y < layout.rowsTop) {
        e.currentTarget.style.cursor = hitEventAt(relX) ? 'grab' : 'pointer';
        return;
      }
      if (trackRowAt(y) || actionRowAt(y)) {
        e.currentTarget.style.cursor = 'pointer';
        return;
      }
      const row = laneAt(y);
      const hit = row ? hitSegmentInLane(row.lane, relX, view) : null;
      if (hit && store.editable()) {
        e.currentTarget.style.cursor = hit.part === 'body' ? 'grab' : 'ew-resize';
      } else if (hit) {
        e.currentTarget.style.cursor = 'pointer';
      } else {
        e.currentTarget.style.cursor = s.tool === 'segment' && store.editable() ? 'crosshair' : 'pointer';
      }
      return;
    }

    if (d.kind === 'scrub') {
      store.seekToFrame(frame);
      return;
    }

    if (!d.moved && Math.abs(relX - d.x) < 3) return;
    d.moved = true;

    if (d.kind === 'create') {
      const norm = clampSegment(d.fromFrame, frame, frames);
      if (norm) {
        showPreview({
          kind: 'segment',
          segment: {
            id: '',
            label: d.label,
            start: norm.start,
            end: norm.end,
            note: '',
            source: 'manual',
            review: 'accepted',
          },
        });
      }
      return;
    }

    if (d.kind === 'event') {
      showPreview({ kind: 'event', event: { ...d.event, frame } });
      return;
    }

    const seg = d.segment;
    if (d.kind === 'body') {
      const delta = frame - d.fromFrame;
      const shift = Math.min(Math.max(delta, -seg.start), frames - 1 - seg.end);
      showPreview({ kind: 'segment', segment: { ...seg, start: seg.start + shift, end: seg.end + shift } });
    } else if (d.kind === 'start') {
      showPreview({ kind: 'segment', segment: { ...seg, start: Math.min(frame, seg.end) } });
    } else {
      showPreview({ kind: 'segment', segment: { ...seg, end: Math.max(frame, seg.start) } });
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current) onPointerMove(e); // the release point counts, even without a pointermove there
    const d = dragRef.current;
    dragRef.current = null;
    const p = previewRef.current;
    showPreview(null);
    if (!d || d.kind === 'scrub') return;

    if (d.kind === 'create') {
      if (d.moved && p?.kind === 'segment') {
        store.addSegment(p.segment.start, p.segment.end, d.label);
      } else {
        // Plain click on empty row area seeks to the clicked frame.
        store.seekToFrame(d.fromFrame);
      }
      return;
    }

    if (d.kind === 'event') {
      if (d.moved && p?.kind === 'event') {
        store.updateEvent(d.event.id, { frame: p.event.frame });
      }
      return;
    }

    if (d.moved && p?.kind === 'segment') {
      store.updateSegment(d.segment.id, { start: p.segment.start, end: p.segment.end });
    }
  };

  return (
    <div className="video-timeline-wrap" dir="ltr">
      <div
        ref={wrapRef}
        className="audio-scroll video-timeline-scroll"
        dir="ltr"
        onScroll={(e) => {
          if (frames <= 0) return;
          const left = e.currentTarget.scrollLeft;
          const nextStart = left / view.pxPerFrame;
          setView((v) => (Math.abs(left - v.start * v.pxPerFrame) > 0.5 ? { ...v, start: nextStart } : v));
        }}
      >
        <div
          className="audio-track"
          style={{ width: GUTTER_W + Math.max(plotW, frames * view.pxPerFrame), height: layout.height }}
        >
          <canvas
            ref={canvasRef}
            style={{ width, height: layout.height }}
            data-view={dataView}
            data-rows={dataRows}
            role="img"
            aria-label={t('screen.video.timeline')}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={() => {
              dragRef.current = null;
              showPreview(null);
            }}
          />
        </div>
      </div>
    </div>
  );
}

function drawSegmentBar(
  ctx: CanvasRenderingContext2D,
  seg: VideoSegment,
  y: number,
  toX: (f: number) => number,
  k: (typeof COLORS)['light'],
  selected: boolean,
) {
  const x0 = toX(seg.start);
  const x1 = Math.max(x0 + 3, toX(seg.end + 1));
  const w = x1 - x0;
  ctx.fillStyle = videoLabelColor(seg.label, seg.review === 'pending' ? 0.24 : 0.48);
  ctx.fillRect(x0, y + 2, w, LANE_H - 4);
  ctx.setLineDash(seg.review === 'pending' ? [4, 3] : []);
  ctx.lineWidth = selected ? 2 : 1;
  ctx.strokeStyle = selected ? k.text : videoLabelColor(seg.label);
  ctx.strokeRect(x0 + 0.5, y + 2.5, Math.max(1, w - 1), LANE_H - 5);
  ctx.setLineDash([]);
  ctx.lineWidth = 1;
  if (w > 28) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0 + 2, y + 2, w - 4, LANE_H - 4);
    ctx.clip();
    ctx.fillStyle = k.text;
    ctx.font = SMALL_FONT;
    const text = seg.note ? `${seg.label}: ${seg.note}` : seg.label;
    ctx.fillText(text, Math.max(x0 + 4, GUTTER_W + 4), y + LANE_H / 2);
    ctx.restore();
  }
}

function drawEventDiamond(
  ctx: CanvasRenderingContext2D,
  evt: VideoEvent,
  cy: number,
  toX: (f: number) => number,
  k: (typeof COLORS)['light'],
  selected: boolean,
) {
  const px = toX(evt.frame + 0.5);
  const rad = selected ? 7 : 5.5;
  ctx.beginPath();
  ctx.moveTo(px, cy - rad);
  ctx.lineTo(px + rad, cy);
  ctx.lineTo(px, cy + rad);
  ctx.lineTo(px - rad, cy);
  ctx.closePath();
  ctx.fillStyle = videoLabelColor(evt.label, evt.review === 'pending' ? 0.35 : 0.85);
  ctx.fill();
  ctx.setLineDash(evt.review === 'pending' ? [2, 2] : []);
  ctx.lineWidth = selected ? 2 : 1;
  ctx.strokeStyle = selected ? k.text : videoLabelColor(evt.label);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.lineWidth = 1;
}

function drawKeyframeDiamond(
  ctx: CanvasRenderingContext2D,
  kf: VideoTrackKeyframe,
  cy: number,
  toX: (f: number) => number,
  color: string,
  k: (typeof COLORS)['light'],
  selected: boolean,
) {
  const px = toX(kf.frame + 0.5);
  const rad = selected ? 5.5 : 4.5;
  ctx.beginPath();
  ctx.moveTo(px, cy - rad);
  ctx.lineTo(px + rad, cy);
  ctx.lineTo(px, cy + rad);
  ctx.lineTo(px - rad, cy);
  ctx.closePath();
  if (kf.outside) {
    ctx.fillStyle = k.bg;
    ctx.fill();
    ctx.setLineDash([2, 2]);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = k.muted;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineWidth = 1;
    return;
  }
  ctx.fillStyle = kf.occluded ? k.bg : color;
  ctx.fill();
  ctx.lineWidth = kf.occluded ? 1.75 : selected ? 1.75 : 1;
  ctx.strokeStyle = kf.occluded ? (selected ? k.text : color) : selected ? k.text : k.bg;
  ctx.stroke();
  ctx.lineWidth = 1;
}
