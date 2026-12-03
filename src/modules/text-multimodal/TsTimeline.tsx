// Multi-channel time-series canvas timeline + bottom overview brush (dir="ltr" in every language).
// Draws calendar/numeric ruler, one vertical strip per visible channel with independent Y axis, min-max buckets
// or raw points with NaN gaps, label rows (segments + point diamonds), and an interactive overview strip.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { TsRegion } from '../../bridge.ts';
import type { Translate } from '../../i18n/index.ts';
import * as store from './ts-store.ts';
import {
  clampTsView,
  effectiveSpan,
  fitTsView,
  fmtTsTime,
  fmtYValue,
  hitTsRegion,
  maxPxPerUnitFor,
  parseTzOffsetMin,
  tsLabelColor,
  tsRowsFor,
  tsTickStep,
  zoomTsAround,
  type TsView,
} from './ts-timeline.ts';

const RULER_H = 24;
const CHANNEL_H = 72;
const ROW_H = 24;
const Y_AXIS_W = 72;
const OVERVIEW_H = 40;
const MAX_CHANNEL_H = 240;
// Kept free under the strips whether or not the horizontal scrollbar is showing, so zooming does not resize them.
const SCROLLBAR_H = 16;

function scrollPane(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
  }
  return document.scrollingElement as HTMLElement;
}

// Height the scrolling pane leaves for the strips: its visible height minus what sits above them and what sits
// below them in the timeline column (overview, cursor bar) and after the workspace (paddings, later sections).
// None of these depend on the strips' own height, and the side panel is left out on purpose: it takes its
// height from this column.
function stripRoom(el: HTMLElement): number {
  const pane = scrollPane(el);
  const paneTop = pane === document.scrollingElement ? 0 : pane.getBoundingClientRect().top;
  const r = el.getBoundingClientRect();
  const top = Math.ceil(r.top - paneTop + pane.scrollTop);
  const stripBottom = r.top + el.clientTop + el.clientHeight;
  const col = el.closest('.ts-main-col') ?? el.parentElement!;
  const workspace = col.parentElement ?? col;
  const inColumn = col.getBoundingClientRect().bottom - stripBottom;
  // The pane's content ends at its last child's margin box plus its own padding (scrollHeight would also count
  // the empty space under short content, and the strips would never grow into it).
  const last = pane.lastElementChild;
  const contentBottom = last
    ? last.getBoundingClientRect().bottom + parseFloat(getComputedStyle(last).marginBlockEnd) + parseFloat(getComputedStyle(pane).paddingBlockEnd)
    : workspace.getBoundingClientRect().bottom;
  const afterWorkspace = Math.max(0, Math.ceil(contentBottom - workspace.getBoundingClientRect().bottom));
  const scrollbar = el.offsetHeight - el.clientTop - el.clientHeight - parseFloat(getComputedStyle(el).borderBlockEndWidth);
  return Math.floor(pane.clientHeight - top - Math.ceil(inColumn - scrollbar + SCROLLBAR_H) - afterWorkspace);
}

const COLORS = {
  light: {
    bg: '#ffffff',
    alt: '#f3f5f7',
    gutter: '#eef2f5',
    grid: '#d3d9e0',
    text: '#141a21',
    muted: '#4f5b67',
    line: '#146c43',
    brush: 'rgba(20, 108, 67, 0.22)',
    brushEdge: '#146c43',
  },
  dark: {
    bg: '#21262c',
    alt: '#1b1f24',
    gutter: '#171b20',
    grid: '#343b44',
    text: '#e8ecf1',
    muted: '#a1acb8',
    line: '#5ad19a',
    brush: 'rgba(90, 209, 154, 0.24)',
    brushEdge: '#5ad19a',
  },
};

const CHANNEL_PALETTE = ['#146c43', '#2563eb', '#d97706', '#9333ea', '#0891b2', '#dc2626', '#4f46e5', '#059669'];
const FONT = '12px "Segoe UI", system-ui, sans-serif';
const SMALL_FONT = '11px "Segoe UI", system-ui, sans-serif';

type Drag =
  | { kind: 'create'; label: string; from: number; x: number; moved: boolean }
  | { kind: 'start' | 'end' | 'body' | 'point'; region: TsRegion; from: number; x: number; moved: boolean };

let zoomCmd: ((c: 'in' | 'out' | 'fit') => void) | null = null;
let panCmd: ((fraction: number) => void) | null = null;

export const zoomTs = (c: 'in' | 'out' | 'fit') => zoomCmd?.(c);
export const panTs = (fraction: number) => panCmd?.(fraction);

export default function TsTimeline({ t }: { t: Translate }) {
  const s = useSyncExternalStore(store.subscribe, store.getState);
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const overviewCanvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [roomH, setRoomH] = useState(0);
  const [view, setView] = useState<TsView>({ start: 0, pxPerUnit: 1 });
  const [preview, setPreview] = useState<TsRegion | null>(null);
  // Latest drag preview, readable in pointerup before React has rendered the last pointermove.
  const previewRef = useRef<TsRegion | null>(null);
  const showPreview = (p: TsRegion | null) => {
    previewRef.current = p;
    setPreview(p);
  };
  const [, redraw] = useState(0);
  const drag = useRef<Drag | null>(null);
  const overviewDrag = useRef(false);
  const fitted = useRef('');
  const fitW = useRef(0);

  const axis = s.timeAxis;
  const rangeStart = axis?.start ?? 0;
  const rangeEnd = axis?.end ?? 1;
  const mode = axis?.mode ?? 'seconds';
  const span = effectiveSpan(rangeStart, rangeEnd, mode);
  const plotW = Math.max(1, width - Y_AXIS_W);
  const maxPx = maxPxPerUnitFor(rangeStart, rangeEnd, mode);
  const tzOffsetMin = useMemo(() => parseTzOffsetMin(axis?.timezone ?? 'Z'), [axis?.timezone]);

  const rows = useMemo(() => tsRowsFor(s.regions, s.activeLabel, s.vocab.labels), [s.regions, s.activeLabel, s.vocab.labels]);
  const chCount = Math.max(1, s.visibleChannels.length);
  const rowsH = Math.max(1, rows.length) * ROW_H;
  // Channel strips share the window height left below the timeline's top, never thinner than CHANNEL_H.
  const chH = Math.min(MAX_CHANNEL_H, Math.max(CHANNEL_H, Math.floor((roomH - RULER_H - rowsH) / chCount)));
  const stripsTop = RULER_H;
  const rowsTop = stripsTop + chCount * chH;
  const height = rowsTop + rowsH;

  // Track viewport width, and the height the pane leaves for the strips. The strips' top moves when banners or
  // the label bar above them change, which resizes the editor root; the strips' own height does not change the room.
  useEffect(() => {
    const el = wrap.current!;
    const measure = () => {
      setWidth(el.clientWidth);
      setRoomH(Math.max(0, stripRoom(el)));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(el.closest('.ts-editor-root') ?? document.body);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  // Theme change redraw
  useEffect(() => {
    const obs = new MutationObserver(() => redraw((n) => n + 1));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);

  // Fit on new file or column change
  const fileKey = axis ? `${s.folder?.folderId}/${s.index}/${axis.column}/${axis.start}/${axis.end}` : '';
  useEffect(() => {
    if (!width || !axis) return;
    const prevW = fitW.current;
    fitW.current = plotW;
    if (fitted.current !== fileKey) {
      fitted.current = fileKey;
      setView(fitTsView(rangeStart, rangeEnd, plotW, mode));
    } else {
      setView((v) => {
        // A view still showing the whole file stays fitted when the width changes (a scrollbar appears, the
        // window is resized); a view the user zoomed or panned only gets clamped.
        const old = fitTsView(rangeStart, rangeEnd, prevW, mode);
        const atFit = Math.abs(v.pxPerUnit - old.pxPerUnit) <= old.pxPerUnit * 1e-6 && Math.abs((v.start - old.start) * v.pxPerUnit) < 1;
        return atFit ? fitTsView(rangeStart, rangeEnd, plotW, mode) : clampTsView(v, rangeStart, rangeEnd, plotW, mode, maxPx);
      });
    }
  }, [fileKey, width, axis, rangeStart, rangeEnd, plotW, mode, maxPx]);

  // Sync horizontal scrollbar with view.start
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el || !axis) return;
    const targetScroll = (view.start - rangeStart) * view.pxPerUnit;
    if (Math.abs(el.scrollLeft - targetScroll) > 1) el.scrollLeft = targetScroll;
  }, [view, axis, rangeStart]);

  // Request window buckets/raw points from worker whenever view, width, or visible channels change
  useEffect(() => {
    if (!axis || plotW < 2 || s.visibleChannels.length === 0) return;
    const start = view.start;
    const end = Math.min(rangeEnd, start + plotW / view.pxPerUnit);
    void store.requestWindow(start, Math.max(start, end), Math.ceil(plotW));
  }, [view, plotW, axis, rangeEnd, s.visibleChannels, s.folder?.folderId, s.index]);

  zoomCmd = (c) => {
    if (!axis || plotW < 2) return;
    setView((v) =>
      c === 'fit'
        ? fitTsView(rangeStart, rangeEnd, plotW, mode)
        : zoomTsAround(v, c === 'in' ? 2 : 0.5, plotW / 2, rangeStart, rangeEnd, plotW, mode, maxPx),
    );
  };

  panCmd = (fraction) => {
    if (!axis || plotW < 2) return;
    setView((v) => {
      const visSpan = plotW / v.pxPerUnit;
      return clampTsView({ ...v, start: v.start + visSpan * fraction }, rangeStart, rangeEnd, plotW, mode, maxPx);
    });
  };

  // Ctrl+wheel zooms around pointer; plain wheel pans horizontally
  useEffect(() => {
    const el = wrap.current!;
    const onWheel = (e: WheelEvent) => {
      if (!axis) return;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const anchorX = Math.max(0, e.clientX - rect.left - Y_AXIS_W);
        setView((v) => zoomTsAround(v, e.deltaY < 0 ? 1.25 : 0.8, anchorX, rangeStart, rangeEnd, plotW, mode, maxPx));
      } else if (Math.abs(e.deltaX) > 0 || e.shiftKey) {
        e.preventDefault();
        el.scrollLeft += e.deltaX || e.deltaY;
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [axis, rangeStart, rangeEnd, plotW, mode, maxPx]);

  // ---------- Main canvas draw ----------
  useEffect(() => {
    const c = canvas.current;
    if (!c || !width) return;
    const dpr = devicePixelRatio || 1;
    const cw = Math.round(width * dpr);
    const ch = Math.round(height * dpr);
    if (c.width !== cw || c.height !== ch) {
      c.width = cw;
      c.height = ch;
    }
    const ctx = c.getContext('2d')!;
    const dark = document.documentElement.dataset.theme === 'dark';
    const k = COLORS[dark ? 'dark' : 'light'];
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = k.bg;
    ctx.fillRect(0, 0, width, height);
    ctx.font = FONT;
    ctx.textBaseline = 'middle';

    if (!axis) {
      ctx.fillStyle = k.muted;
      ctx.fillText(t('screen.text-multimodal.ts.noData'), 12, RULER_H + chH / 2);
      return;
    }

    const toX = (time: number) => Y_AXIS_W + (time - view.start) * view.pxPerUnit;
    const visEnd = view.start + plotW / view.pxPerUnit;

    // Left Y-axis gutter background
    ctx.fillStyle = k.gutter;
    ctx.fillRect(0, 0, Y_AXIS_W, height);
    ctx.strokeStyle = k.grid;
    ctx.beginPath();
    ctx.moveTo(Y_AXIS_W - 0.5, 0);
    ctx.lineTo(Y_AXIS_W - 0.5, height);
    ctx.stroke();

    // Ruler & vertical grid
    const step = tsTickStep(view.pxPerUnit, mode, 100);
    ctx.strokeStyle = k.grid;
    ctx.beginPath();
    ctx.moveTo(0, RULER_H - 0.5);
    ctx.lineTo(width, RULER_H - 0.5);
    const firstTick = Math.ceil(view.start / step) * step;
    for (let tick = firstTick, guard = 0; tick <= visEnd && guard < 200; tick += step, guard++) {
      const x = Math.round(toX(tick)) + 0.5;
      if (x < Y_AXIS_W || x > width) continue;
      ctx.moveTo(x, RULER_H - 6);
      ctx.lineTo(x, height);
      ctx.fillStyle = k.muted;
      ctx.font = SMALL_FONT;
      ctx.fillText(fmtTsTime(tick, mode, s.timeDisplay, rangeStart, tzOffsetMin, step), x + 3, RULER_H / 2);
    }
    ctx.stroke();

    // Channel strips
    const chMetaMap = new Map(s.channels.map((cm) => [cm.name, cm]));
    const regions = preview ? [...s.regions.filter((r) => r.id !== preview.id), preview] : s.regions;
    const selected = regions.find((r) => r.id === s.selectedId) ?? null;

    if (s.visibleChannels.length === 0) {
      ctx.fillStyle = k.muted;
      ctx.font = FONT;
      ctx.fillText(t('screen.text-multimodal.ts.noChannels'), Y_AXIS_W + 12, stripsTop + chH / 2);
    }

    s.visibleChannels.forEach((chName, idx) => {
      const yTop = stripsTop + idx * chH;
      const yBot = yTop + chH;
      const pad = 6;
      const innerH = chH - pad * 2;

      if (idx % 2 === 1) {
        ctx.fillStyle = k.alt;
        ctx.fillRect(Y_AXIS_W, yTop, plotW, chH);
      }

      // Highlight selected segment across matching channels
      if (selected && selected.kind === 'segment' && (selected.channels.length === 0 || selected.channels.includes(chName))) {
        const sx0 = Math.max(Y_AXIS_W, toX(selected.start));
        const sx1 = Math.min(width, toX(selected.end));
        if (sx1 > sx0) {
          ctx.fillStyle = tsLabelColor(selected.label, 0.16);
          ctx.fillRect(sx0, yTop, sx1 - sx0, chH);
        }
      }

      // Determine Y min/max per yScaleMode
      const meta = chMetaMap.get(chName);
      let yMin = meta?.min ?? 0;
      let yMax = meta?.max ?? 1;
      if (s.yScaleMode === 'window' && s.windowData?.ranges[chName]) {
        [yMin, yMax] = s.windowData.ranges[chName];
      } else if (s.yScaleMode === 'locked' && s.lockedYRanges[chName]) {
        [yMin, yMax] = s.lockedYRanges[chName];
      }
      if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) {
        yMin = 0;
        yMax = 1;
      }
      if (yMax <= yMin) {
        const d = Math.abs(yMin) * 0.1 || 1;
        yMin -= d;
        yMax += d;
      } else if (s.yScaleMode !== 'locked') {
        const margin = (yMax - yMin) * 0.05;
        yMin -= margin;
        yMax += margin;
      }

      const toY = (v: number) => yTop + pad + (1 - (v - yMin) / (yMax - yMin)) * innerH;
      const stroke = CHANNEL_PALETTE[idx % CHANNEL_PALETTE.length];

      // Left gutter: channel name + max/min values
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, yTop, Y_AXIS_W - 2, chH);
      ctx.clip();
      ctx.fillStyle = stroke;
      ctx.fillRect(3, yTop + 6, 3, chH - 12);
      ctx.fillStyle = k.text;
      ctx.font = SMALL_FONT;
      ctx.fillText(chName, 10, yTop + chH / 2);
      ctx.fillStyle = k.muted;
      ctx.fillText(fmtYValue(yMax), 10, yTop + 11);
      ctx.fillText(fmtYValue(yMin), 10, yBot - 11);
      ctx.restore();

      // Signal plot clipped to plot area
      const wd = s.windowData;
      if (wd) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(Y_AXIS_W, yTop, plotW, chH);
        ctx.clip();
        ctx.strokeStyle = stroke;
        ctx.fillStyle = stroke;
        ctx.lineWidth = 1.25;

        if (wd.mode === 'raw' && wd.series[chName]) {
          const arr = wd.series[chName];
          const ts = wd.times;
          ctx.beginPath();
          let penDown = false;
          for (let i = 0; i < ts.length; i++) {
            const v = arr[i];
            if (!Number.isFinite(v)) {
              penDown = false;
              continue;
            }
            const px = toX(ts[i]);
            const py = toY(v);
            if (!penDown) {
              ctx.moveTo(px, py);
              penDown = true;
            } else {
              ctx.lineTo(px, py);
            }
          }
          ctx.stroke();

          // Draw sample dots when zoomed in
          if (ts.length > 0 && ts.length <= plotW / 4) {
            for (let i = 0; i < ts.length; i++) {
              const v = arr[i];
              if (!Number.isFinite(v)) continue;
              ctx.beginPath();
              ctx.arc(toX(ts[i]), toY(v), 2.2, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        } else if (wd.mode === 'buckets' && wd.buckets[chName]) {
          const b = wd.buckets[chName];
          const bLen = b.min.length;
          const bSpan = wd.end - wd.start;
          const pxScale = bSpan > 0 ? (bSpan * view.pxPerUnit) / bLen : 1;
          const xOffset = toX(wd.start);
          let prevX = NaN;
          let prevLastY = NaN;
          let sawGap = false;

          ctx.beginPath();
          for (let i = 0; i < bLen; i++) {
            if (b.count[i] === 0) {
              if (b.hasNaN[i]) sawGap = true;
              continue;
            }
            const x = xOffset + (i + 0.5) * pxScale;
            const yHi = toY(b.max[i]);
            const yLo = toY(b.min[i]);
            const yFirst = toY(b.first[i]);
            const yLast = toY(b.last[i]);
            if (Number.isFinite(prevX) && !sawGap) {
              ctx.moveTo(prevX, prevLastY);
              ctx.lineTo(x, yFirst);
            }
            // Min-max vertical bar ensures single-sample spikes are always visible
            ctx.moveTo(x, yHi);
            ctx.lineTo(x, Math.abs(yLo - yHi) < 1 ? yHi + 1 : yLo);
            prevX = x;
            prevLastY = yLast;
            sawGap = b.hasNaN[i] === 1;
          }
          ctx.stroke();
        }
        ctx.restore();
      }

      // Point event vertical guide lines across channel strip
      for (const r of regions) {
        if (r.kind !== 'point') continue;
        if (r.channels.length > 0 && !r.channels.includes(chName)) continue;
        const px = toX(r.start);
        if (px < Y_AXIS_W || px > width) continue;
        ctx.save();
        ctx.strokeStyle = r.id === s.selectedId ? k.text : tsLabelColor(r.label);
        ctx.lineWidth = r.id === s.selectedId ? 1.8 : 1;
        ctx.setLineDash(r.review === 'pending' ? [3, 3] : [5, 3]);
        ctx.beginPath();
        ctx.moveTo(Math.round(px) + 0.5, yTop);
        ctx.lineTo(Math.round(px) + 0.5, yBot);
        ctx.stroke();
        ctx.restore();
      }

      // Strip bottom divider
      ctx.strokeStyle = k.grid;
      ctx.beginPath();
      ctx.moveTo(0, yBot - 0.5);
      ctx.lineTo(width, yBot - 0.5);
      ctx.stroke();
    });

    // Label rows
    rows.forEach((lbl, i) => {
      const y = rowsTop + i * ROW_H;
      ctx.fillStyle = i % 2 ? k.alt : k.bg;
      ctx.fillRect(Y_AXIS_W, y, plotW, ROW_H);
      // Row label in gutter
      ctx.fillStyle = k.gutter;
      ctx.fillRect(0, y, Y_AXIS_W - 1, ROW_H);
      ctx.fillStyle = tsLabelColor(lbl);
      ctx.fillRect(4, y + ROW_H / 2 - 5, 8, 10);
      ctx.save();
      ctx.beginPath();
      ctx.rect(14, y, Y_AXIS_W - 16, ROW_H);
      ctx.clip();
      ctx.fillStyle = lbl === s.activeLabel ? k.text : k.muted;
      ctx.font = SMALL_FONT;
      ctx.fillText(lbl, 16, y + ROW_H / 2);
      ctx.restore();
    });

    if (rows.length === 0) {
      ctx.fillStyle = k.muted;
      ctx.font = FONT;
      ctx.fillText(t('screen.text-multimodal.ts.dragHint'), Y_AXIS_W + 10, rowsTop + ROW_H / 2);
    }

    // Regions (segments & point diamonds)
    ctx.save();
    ctx.beginPath();
    ctx.rect(Y_AXIS_W, rowsTop, plotW, Math.max(1, rows.length) * ROW_H);
    ctx.clip();
    for (const r of regions) {
      const rowIdx = rows.indexOf(r.label);
      if (rowIdx < 0) continue;
      const y = rowsTop + rowIdx * ROW_H;
      if (r.kind === 'point') {
        const px = toX(r.start);
        if (px < Y_AXIS_W - 10 || px > width + 10) continue;
        const cy = y + ROW_H / 2;
        const rad = r.id === s.selectedId ? 7 : 5.5;
        ctx.beginPath();
        ctx.moveTo(px, cy - rad);
        ctx.lineTo(px + rad, cy);
        ctx.lineTo(px, cy + rad);
        ctx.lineTo(px - rad, cy);
        ctx.closePath();
        ctx.fillStyle = tsLabelColor(r.label, r.review === 'pending' ? 0.35 : 0.8);
        ctx.fill();
        ctx.setLineDash(r.review === 'pending' ? [2, 2] : []);
        ctx.lineWidth = r.id === s.selectedId ? 2 : 1;
        ctx.strokeStyle = r.id === s.selectedId ? k.text : tsLabelColor(r.label);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.lineWidth = 1;
        continue;
      }

      const x0 = toX(r.start);
      const x1 = toX(r.end);
      if (x1 < Y_AXIS_W || x0 > width) continue;
      const w = Math.max(2, x1 - x0);
      ctx.fillStyle = tsLabelColor(r.label, r.review === 'pending' ? 0.24 : 0.44);
      ctx.fillRect(x0, y + 2, w, ROW_H - 4);
      ctx.setLineDash(r.review === 'pending' ? [4, 3] : []);
      ctx.lineWidth = r.id === s.selectedId ? 2 : 1;
      ctx.strokeStyle = r.id === s.selectedId ? k.text : tsLabelColor(r.label);
      ctx.strokeRect(x0 + 0.5, y + 2.5, Math.max(1, w - 1), ROW_H - 5);
      ctx.setLineDash([]);
      ctx.lineWidth = 1;
      if (r.note && w > 36) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0, y + 2, w, ROW_H - 4);
        ctx.clip();
        ctx.fillStyle = k.text;
        ctx.font = SMALL_FONT;
        ctx.fillText(r.note, Math.max(x0, Y_AXIS_W) + 4, y + ROW_H / 2);
        ctx.restore();
      }
    }
    ctx.restore();

    // Cursor vertical hairline
    if (s.cursorTime !== null) {
      const cx = Math.round(toX(s.cursorTime)) + 0.5;
      if (cx >= Y_AXIS_W && cx <= width) {
        ctx.strokeStyle = k.muted;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(cx, RULER_H);
        ctx.lineTo(cx, height);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  });

  // ---------- Overview strip draw ----------
  useEffect(() => {
    const c = overviewCanvas.current;
    if (!c || !width || !axis) return;
    const dpr = devicePixelRatio || 1;
    const cw = Math.round(width * dpr);
    const ch = Math.round(OVERVIEW_H * dpr);
    if (c.width !== cw || c.height !== ch) {
      c.width = cw;
      c.height = ch;
    }
    const ctx = c.getContext('2d')!;
    const dark = document.documentElement.dataset.theme === 'dark';
    const k = COLORS[dark ? 'dark' : 'light'];
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = k.alt;
    ctx.fillRect(0, 0, width, OVERVIEW_H);

    // Draw overview signal for first visible channel (from s.overview)
    const ov = s.overview;
    const firstCh = s.visibleChannels[0] ?? s.channels[0]?.name;
    if (ov && firstCh) {
      const pad = 4;
      const h = OVERVIEW_H - pad * 2;
      const range = ov.ranges[firstCh] ?? [0, 1];
      let [yMin, yMax] = range;
      if (yMax <= yMin) {
        yMin -= 1;
        yMax += 1;
      }
      const toY = (v: number) => pad + (1 - (v - yMin) / (yMax - yMin)) * h;
      ctx.strokeStyle = k.line;
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (ov.mode === 'raw' && ov.series[firstCh]) {
        const arr = ov.series[firstCh];
        const ts = ov.times;
        let down = false;
        for (let i = 0; i < ts.length; i++) {
          const v = arr[i];
          if (!Number.isFinite(v)) {
            down = false;
            continue;
          }
          const x = ((ts[i] - rangeStart) / span) * width;
          if (!down) {
            ctx.moveTo(x, toY(v));
            down = true;
          } else ctx.lineTo(x, toY(v));
        }
      } else if (ov.mode === 'buckets' && ov.buckets[firstCh]) {
        const b = ov.buckets[firstCh];
        const n = b.min.length;
        for (let i = 0; i < n; i++) {
          if (b.count[i] === 0) continue;
          const x = ((i + 0.5) / n) * width;
          ctx.moveTo(x, toY(b.max[i]));
          ctx.lineTo(x, toY(b.min[i]) + 0.5);
        }
      }
      ctx.stroke();
    }

    // Mini region marks
    for (const r of s.regions) {
      const x0 = ((r.start - rangeStart) / span) * width;
      const x1 = r.kind === 'point' ? x0 + 2 : Math.max(x0 + 2, ((r.end - rangeStart) / span) * width);
      ctx.fillStyle = tsLabelColor(r.label, 0.55);
      ctx.fillRect(x0, OVERVIEW_H - 6, x1 - x0, 5);
    }

    // Viewport brush
    const bx0 = ((view.start - rangeStart) / span) * width;
    const bw = Math.max(6, Math.min(width, (plotW / view.pxPerUnit / span) * width));
    ctx.fillStyle = k.brush;
    ctx.fillRect(bx0, 1, bw, OVERVIEW_H - 2);
    ctx.strokeStyle = k.brushEdge;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(bx0 + 0.5, 1, Math.max(1, bw - 1), OVERVIEW_H - 2);
  });

  // ---------- Main canvas pointer handling ----------
  const pointInfo = (e: React.PointerEvent | React.MouseEvent) => {
    const rect = canvas.current!.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const relX = x - Y_AXIS_W;
    const time = Math.min(rangeEnd, Math.max(rangeStart, view.start + relX / view.pxPerUnit));
    return { x, relX, y, time };
  };
  const rowAt = (y: number) => (y >= rowsTop ? rows[Math.floor((y - rowsTop) / ROW_H)] : undefined);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!axis || e.button !== 0) return;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const { relX, y, time } = pointInfo(e);
    if (relX < 0 || !store.editable()) return;
    e.currentTarget.setPointerCapture(e.pointerId);

    const rowLbl = rowAt(y);
    const hit = hitTsRegion(s.regions, rowLbl, relX, view);

    if (hit) {
      store.selectRegion(hit.id);
      const region = s.regions.find((r) => r.id === hit.id)!;
      drag.current = { kind: hit.part, region, from: time, x: relX, moved: false };
      return;
    }

    if (s.tool === 'point') {
      store.addPoint(time, rowLbl ?? s.activeLabel ?? s.vocab.labels[0] ?? 'event');
      return;
    }

    if (s.tool === 'segment') {
      const label = rowLbl ?? s.activeLabel ?? s.vocab.labels[0] ?? 'event';
      drag.current = { kind: 'create', label, from: time, x: relX, moved: false };
      return;
    }

    // Select tool on empty space deselects
    store.selectRegion(null);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!axis) return;
    const { relX, y, time } = pointInfo(e);
    store.setCursorTime(relX >= 0 ? time : null);
    const d = drag.current;
    if (!d) {
      const hit = relX >= 0 && store.editable() ? hitTsRegion(s.regions, rowAt(y), relX, view) : null;
      if (hit) {
        e.currentTarget.style.cursor = hit.part === 'body' || hit.part === 'point' ? 'grab' : 'ew-resize';
      } else {
        e.currentTarget.style.cursor = s.tool === 'select' ? 'default' : 'crosshair';
      }
      return;
    }
    if (!d.moved && Math.abs(relX - d.x) < 3) return;
    d.moved = true;

    if (d.kind === 'create') {
      showPreview({
        id: '',
        kind: 'segment',
        start: Math.min(d.from, time),
        end: Math.max(d.from, time),
        label: d.label,
        channels: [],
        note: '',
        source: 'manual',
        review: 'accepted',
      });
      return;
    }

    const r = d.region;
    const dt = time - d.from;
    if (d.kind === 'point') {
      const t = Math.min(rangeEnd, Math.max(rangeStart, time));
      showPreview({ ...r, start: t, end: t });
    } else if (d.kind === 'body') {
      const shift = Math.min(Math.max(dt, rangeStart - r.start), rangeEnd - r.end);
      showPreview({ ...r, start: r.start + shift, end: r.end + shift });
    } else if (d.kind === 'start') {
      const eps = Math.max(span * 1e-6, mode === 'epoch_ms' ? 0.5 : 1e-6);
      showPreview({ ...r, start: Math.min(time, r.end - eps) });
    } else {
      const eps = Math.max(span * 1e-6, mode === 'epoch_ms' ? 0.5 : 1e-6);
      showPreview({ ...r, end: Math.max(time, r.start + eps) });
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (drag.current) onPointerMove(e); // the release point counts, even without a pointermove there
    const d = drag.current;
    drag.current = null;
    const p = previewRef.current;
    showPreview(null);
    if (!d) return;
    if (d.kind === 'create') {
      if (d.moved && p && p.end > p.start) store.addSegment(p.start, p.end, d.label);
      else store.selectRegion(null);
    } else if (d.moved && p) {
      store.updateRegion(d.region.id, { start: p.start, end: p.end });
    }
  };

  // Overview scrub
  const panFromOverview = (clientX: number) => {
    const c = overviewCanvas.current;
    if (!c || !axis) return;
    const rect = c.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
    const visSpan = plotW / view.pxPerUnit;
    const centerTime = rangeStart + frac * span;
    setView((v) => clampTsView({ ...v, start: centerTime - visSpan / 2 }, rangeStart, rangeEnd, plotW, mode, maxPx));
  };

  return (
    <div className="ts-timeline-wrap" dir="ltr">
      <div
        ref={wrap}
        className="audio-scroll ts-scroll"
        dir="ltr"
        onScroll={(e) => {
          if (!axis) return;
          const left = e.currentTarget.scrollLeft;
          const nextStart = rangeStart + left / view.pxPerUnit;
          setView((v) => (Math.abs(left - (v.start - rangeStart) * v.pxPerUnit) > 0.5 ? { ...v, start: nextStart } : v));
        }}
      >
        <div className="audio-track" style={{ width: Y_AXIS_W + Math.max(plotW, span * view.pxPerUnit), height }}>
          <canvas
            ref={canvas}
            data-channel-h={chH}
            style={{ width, height }}
            role="img"
            aria-label={t('screen.text-multimodal.ts.timeline')}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerLeave={() => store.setCursorTime(null)}
            onPointerCancel={() => {
              drag.current = null;
              showPreview(null);
            }}
          />
        </div>
      </div>

      {axis && (
        <div className="ts-overview-wrap" dir="ltr">
          <canvas
            ref={overviewCanvas}
            style={{ width, height: OVERVIEW_H }}
            role="img"
            aria-label={t('screen.text-multimodal.ts.overview')}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              overviewDrag.current = true;
              e.currentTarget.setPointerCapture(e.pointerId);
              panFromOverview(e.clientX);
            }}
            onPointerMove={(e) => {
              if (overviewDrag.current) panFromOverview(e.clientX);
            }}
            onPointerUp={() => {
              overviewDrag.current = false;
            }}
            onPointerCancel={() => {
              overviewDrag.current = false;
            }}
          />
        </div>
      )}
    </div>
  );
}
