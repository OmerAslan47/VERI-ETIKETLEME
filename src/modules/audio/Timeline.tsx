// The timeline: ruler, waveform, optional spectrogram and one row per label, drawn on a canvas that stays in view
// over a wide scrolling track (native scrollbar). Drag on empty space to add a region, drag a region's edge or body
// to change it, click to seek, double-click a region to play it, Ctrl+wheel to zoom. Time runs left to right in
// every language.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { bridge, type AudioRegion } from '../../bridge.ts';
import type { Translate } from '../../i18n/index.ts';
import * as store from './store.ts';
import { MAX_PX_PER_SEC, clampView, fitView, fmtTime, hitRegion, rowsFor, tickStep, waveColumns, zoomAround, type Row, type View } from './timeline.ts';

const RULER = 22;
const WAVE = 84;
const SPECTRUM = 110;
const ROW = 24;
const MAX_TRACK_PX = 30_000_000; // below Chromium's largest element width
const MAX_SPECTRUM_SEC = 600;

// Mirrors styles.css tokens per theme (a canvas cannot read light-dark()).
const COLORS = {
  light: { bg: '#ffffff', alt: '#f3f5f7', grid: '#d3d9e0', text: '#141a21', muted: '#4f5b67', wave: '#146c43', head: '#b42318' },
  dark: { bg: '#21262c', alt: '#1b1f24', grid: '#343b44', text: '#e8ecf1', muted: '#a1acb8', wave: '#5ad19a', head: '#ff8b7e' },
};
const FONT = '12px "Segoe UI", system-ui, sans-serif';

/** A stable color per label name (same rule as the 2D editor). */
export function labelColor(label: string, alpha = 1) {
  let hue = 0;
  for (const ch of label) hue = (hue * 31 + ch.codePointAt(0)!) % 360;
  return `hsl(${hue} 75% 50% / ${alpha})`;
}

type Drag =
  | { kind: 'seek' }
  | { kind: 'create'; row: Row | null; from: number; x: number; moved: boolean }
  | { kind: 'start' | 'end' | 'body'; region: AudioRegion; from: number; x: number; moved: boolean };

let command: ((c: 'in' | 'out' | 'fit') => void) | null = null;
/** Toolbar zoom buttons. */
export const zoom = (c: 'in' | 'out' | 'fit') => command?.(c);

export default function Timeline({ t, maxHz }: { t: Translate; maxHz: number | null }) {
  const s = useSyncExternalStore(store.subscribe, store.getState);
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [view, setView] = useState<View>({ start: 0, pxPerSec: 1 });
  const [preview, setPreview] = useState<AudioRegion | null>(null);
  // Latest drag preview, readable in pointerup before React has rendered the last pointermove.
  const previewRef = useRef<AudioRegion | null>(null);
  const showPreview = (p: AudioRegion | null) => {
    previewRef.current = p;
    setPreview(p);
  };
  const [spec, setSpec] = useState<{ bitmap: ImageBitmap; start: number; end: number } | null>(null);
  const [specNote, setSpecNote] = useState<'loading' | 'tooLong' | 'failed' | null>(null);
  const [, redraw] = useState(0);
  const drag = useRef<Drag | null>(null);
  const fitted = useRef('');
  const viewRef = useRef(view);
  viewRef.current = view;

  const duration = s.media?.durationSec ?? 0;
  const maxPx = Math.min(MAX_PX_PER_SEC, MAX_TRACK_PX / Math.max(duration, 1));
  const rows = useMemo(() => rowsFor(s.regions, s.active, { speech: s.vocab.speech, event: s.vocab.event }), [s.regions, s.active, s.vocab]);
  const top = RULER + WAVE + (maxHz !== null ? SPECTRUM : 0);
  const height = top + Math.max(1, rows.length) * ROW;
  const scale = useMemo(() => {
    let m = 1;
    if (s.peaks) for (let i = 0; i < s.peaks.min.length; i++) m = Math.max(m, -s.peaks.min[i], s.peaks.max[i]);
    return m;
  }, [s.peaks]);

  // Width of the visible track; a new file starts fitted to it.
  useEffect(() => {
    const el = wrap.current!;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const fileKey = s.media ? `${s.folder?.id}/${s.index}` : '';
  useEffect(() => {
    if (!width || !duration) return;
    if (fitted.current !== fileKey) {
      fitted.current = fileKey;
      setView(fitView(duration, width));
    } else setView((v) => clampView(v, duration, width, maxPx));
  }, [fileKey, width, duration, maxPx]);
  // The scroll position follows the view (zoom, fit); scrolling moves the view.
  useLayoutEffect(() => {
    const el = wrap.current;
    if (el && Math.abs(el.scrollLeft - view.start * view.pxPerSec) > 1) el.scrollLeft = view.start * view.pxPerSec;
  }, [view]);

  command = (c) => {
    if (!duration || !width) return;
    const head = (store.player.currentTime - view.start) * view.pxPerSec;
    const anchor = head >= 0 && head <= width ? head : width / 2;
    setView(c === 'fit' ? fitView(duration, width) : zoomAround(view, c === 'in' ? 2 : 0.5, anchor, duration, width, maxPx));
  };

  // Ctrl+wheel zooms around the pointer; the wheel alone scrolls in time.
  useEffect(() => {
    const el = wrap.current!;
    const onWheel = (e: WheelEvent) => {
      if (!duration) return;
      e.preventDefault();
      const x = e.clientX - el.getBoundingClientRect().left;
      if (e.ctrlKey || e.metaKey) setView((v) => zoomAround(v, e.deltaY < 0 ? 1.25 : 0.8, x, duration, el.clientWidth, maxPx));
      else el.scrollLeft += e.deltaX || e.deltaY;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [duration, maxPx]);

  // Redraw every frame while playing; the view follows the playhead when it leaves the screen.
  useEffect(() => {
    let frame = 0;
    const loop = () => {
      store.tick();
      const el = wrap.current;
      const v = viewRef.current;
      const x = (store.player.currentTime - v.start) * v.pxPerSec;
      if (el && (x > el.clientWidth * 0.95 || x < 0)) el.scrollLeft = Math.max(0, (store.player.currentTime - (el.clientWidth * 0.05) / v.pxPerSec) * v.pxPerSec);
      redraw((n) => n + 1);
      if (!store.player.paused) frame = requestAnimationFrame(loop);
    };
    const start = () => (frame = requestAnimationFrame(loop));
    const repaint = () => redraw((n) => n + 1);
    const stop = () => {
      cancelAnimationFrame(frame);
      repaint();
    };
    // A seek while playing fires `seeked` after `play`: it only repaints, the loop (and a region's stop) goes on.
    store.player.addEventListener('play', start);
    store.player.addEventListener('pause', stop);
    store.player.addEventListener('seeked', repaint);
    const theme = new MutationObserver(() => redraw((n) => n + 1));
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => {
      cancelAnimationFrame(frame);
      store.player.removeEventListener('play', start);
      store.player.removeEventListener('pause', stop);
      store.player.removeEventListener('seeked', repaint);
      theme.disconnect();
    };
  }, []);

  // The spectrogram of the visible window, asked 250 ms after the view settles; ffmpeg stops a request left behind.
  useEffect(() => {
    if (maxHz === null || !s.media || !s.folder || !width) return setSpecNote(null);
    const start = view.start;
    const end = Math.min(duration, start + width / view.pxPerSec);
    if (end - start > MAX_SPECTRUM_SEC) return setSpecNote('tooLong');
    let live = true;
    const timer = setTimeout(async () => {
      setSpecNote('loading');
      try {
        const px = Math.round(Math.min(8192, Math.max(16, (end - start) * view.pxPerSec * (devicePixelRatio || 1))));
        const png = await bridge.audioSpectrogram(s.folder!.id, s.index, { start, end, width: px, height: SPECTRUM * 2, maxHz });
        const bitmap = await createImageBitmap(new Blob([png], { type: 'image/png' }));
        if (!live) return bitmap.close();
        setSpec((old) => {
          old?.bitmap.close();
          return { bitmap, start, end };
        });
        setSpecNote(null);
      } catch (err) {
        if (live && !String(err).includes('AbortError')) setSpecNote('failed');
      }
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [view, width, maxHz, s.media, s.folder?.id, s.index, duration]);
  // Another file or no spectrogram: drop the old image.
  useEffect(() => () => setSpec((old) => (old?.bitmap.close(), null)), [fileKey, maxHz]);

  // ---------- Drawing ----------
  useEffect(() => {
    const c = canvas.current;
    if (!c || !width) return;
    const dpr = devicePixelRatio || 1;
    if (c.width !== Math.round(width * dpr) || c.height !== Math.round(height * dpr)) {
      c.width = Math.round(width * dpr);
      c.height = Math.round(height * dpr);
    }
    const ctx = c.getContext('2d')!;
    const k = COLORS[document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'];
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = k.bg;
    ctx.fillRect(0, 0, width, height);
    ctx.font = FONT;
    ctx.textBaseline = 'middle';
    const note = (text: string, y: number) => {
      ctx.fillStyle = k.muted;
      ctx.fillText(text, 8, y);
    };
    if (!s.media) return note(t('screen.audio.noSound'), RULER + WAVE / 2);
    const toX = (time: number) => (time - view.start) * view.pxPerSec;

    // Ruler
    const step = tickStep(view.pxPerSec);
    ctx.strokeStyle = k.grid;
    ctx.beginPath();
    ctx.moveTo(0, RULER - 0.5);
    ctx.lineTo(width, RULER - 0.5);
    for (let time = Math.ceil(view.start / step) * step; toX(time) < width; time += step) {
      const x = Math.round(toX(time)) + 0.5;
      ctx.moveTo(x, RULER - 6);
      ctx.lineTo(x, height);
      ctx.fillStyle = k.muted;
      ctx.fillText(step >= 1 ? fmtTime(time).replace(/\.000$/, '') : fmtTime(time), x + 3, RULER / 2);
    }
    ctx.stroke();

    // Waveform (mono mix), scaled to the file's loudest peak
    const mid = RULER + WAVE / 2;
    if (s.peaks) {
      const cols = waveColumns(s.peaks, view, Math.ceil(width));
      ctx.fillStyle = k.wave;
      for (let x = 0; x < cols.count; x++) {
        const y0 = mid - (cols.hi[x] / scale) * (WAVE / 2 - 2);
        const y1 = mid - (cols.lo[x] / scale) * (WAVE / 2 - 2);
        ctx.fillRect(x, y0, 1, Math.max(1, y1 - y0));
      }
    } else note(t(s.peaksFailed ? 'screen.audio.wave.failed' : 'screen.audio.wave.loading'), mid);

    // Spectrogram band: the last image is drawn where its time window is, until the new one arrives
    if (maxHz !== null) {
      const y = RULER + WAVE;
      // A closed bitmap (another file or band; the cleanup above closes it) has width 0 and cannot be drawn.
      if (spec?.bitmap.width) ctx.drawImage(spec.bitmap, toX(spec.start), y, (spec.end - spec.start) * view.pxPerSec, SPECTRUM);
      if (specNote) note(t(`screen.audio.spectrum.${specNote}`), y + SPECTRUM / 2);
      ctx.fillStyle = k.muted;
      ctx.fillText(maxHz ? `${maxHz / 1000} kHz` : `${(s.media.sampleRate / 2000).toFixed(1)} kHz`, width - 60, y + 8);
    }

    // Rows and regions
    const regions = preview ? [...s.regions.filter((r) => r.id !== preview.id), preview] : s.regions;
    rows.forEach((_, i) => {
      ctx.fillStyle = i % 2 ? k.alt : k.bg;
      ctx.fillRect(0, top + i * ROW, width, ROW);
    });
    const selected = regions.find((r) => r.id === s.selected);
    if (selected) {
      ctx.fillStyle = labelColor(selected.label, 0.18);
      ctx.fillRect(toX(selected.start), RULER, (selected.end - selected.start) * view.pxPerSec, top - RULER);
    }
    for (const r of regions) {
      const i = rows.findIndex((row) => row.lane === r.lane && row.label === r.label);
      const [x0, x1] = [toX(r.start), toX(r.end)];
      if (i < 0 || x1 < 0 || x0 > width) continue;
      const y = top + i * ROW + 2;
      ctx.fillStyle = labelColor(r.label, r.review === 'pending' ? 0.25 : 0.45);
      ctx.fillRect(x0, y, Math.max(1, x1 - x0), ROW - 4);
      ctx.setLineDash(r.review === 'pending' ? [4, 3] : []);
      ctx.lineWidth = r.id === s.selected ? 2 : 1;
      ctx.strokeStyle = r.id === s.selected ? k.text : labelColor(r.label);
      ctx.strokeRect(x0 + 0.5, y + 0.5, Math.max(1, x1 - x0 - 1), ROW - 5);
      ctx.setLineDash([]);
      ctx.lineWidth = 1;
      if (r.text && x1 - x0 > 30) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0, y, x1 - x0, ROW - 4);
        ctx.clip();
        ctx.fillStyle = k.text;
        ctx.fillText(r.text, Math.max(x0, 0) + 4, y + ROW / 2 - 2);
        ctx.restore();
      }
    }
    // Row names over everything, so they stay readable
    rows.forEach((row, i) => {
      const y = top + i * ROW + ROW / 2;
      const w = ctx.measureText(row.label).width + 22;
      ctx.fillStyle = k.bg;
      ctx.fillRect(0, y - 9, w, 18);
      ctx.fillStyle = labelColor(row.label);
      ctx.fillRect(4, y - 5, 10, 10);
      ctx.fillStyle = row.lane === s.active?.lane && row.label === s.active.label ? k.text : k.muted;
      ctx.fillText(row.label, 18, y);
    });
    if (!rows.length) note(t('screen.audio.dragHint'), top + ROW / 2);

    // Playhead
    const hx = Math.round(toX(store.player.currentTime)) + 0.5;
    ctx.strokeStyle = k.head;
    ctx.beginPath();
    ctx.moveTo(hx, 0);
    ctx.lineTo(hx, height);
    ctx.stroke();
  });

  // ---------- Pointer ----------
  const at = (e: React.PointerEvent | React.MouseEvent) => {
    const rect = canvas.current!.getBoundingClientRect();
    const x = e.clientX - rect.left;
    return { x, y: e.clientY - rect.top, time: Math.min(duration, Math.max(0, view.start + x / view.pxPerSec)) };
  };
  const rowAt = (y: number) => (y >= top ? rows[Math.floor((y - top) / ROW)] : undefined);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!s.media || e.button !== 0) return;
    // A field being typed in commits to its own region now, before a click here selects another one.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const { x, y, time } = at(e);
    e.currentTarget.setPointerCapture(e.pointerId);
    if (y < RULER || !store.editable()) {
      drag.current = { kind: 'seek' };
      return store.seek(time);
    }
    const row = rowAt(y);
    const hit = hitRegion(s.regions, row, x, view);
    if (hit) {
      store.select(hit.id);
      const region = s.regions.find((r) => r.id === hit.id)!;
      drag.current = { kind: hit.part, region, from: time, x, moved: false };
    } else drag.current = { kind: 'create', row: row ?? null, from: time, x, moved: false };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, y, time } = at(e);
    const d = drag.current;
    if (!d) {
      const hit = s.media && store.editable() ? hitRegion(s.regions, rowAt(y), x, view) : null;
      e.currentTarget.style.cursor = !hit ? (y < RULER ? 'pointer' : 'crosshair') : hit.part === 'body' ? 'grab' : 'ew-resize';
      return;
    }
    if (d.kind === 'seek') return store.seek(time);
    if (!d.moved && Math.abs(x - d.x) < 3) return;
    d.moved = true;
    if (d.kind === 'create') {
      const row = d.row ?? s.active ?? { lane: 'speech' as const, label: s.vocab.speech[0] ?? 'SPEAKER_00' };
      return showPreview({ id: '', lane: row.lane, label: row.label, start: Math.min(d.from, time), end: Math.max(d.from, time), text: '', emotion: '', tags: [], source: 'manual', review: 'accepted' });
    }
    const r = d.region;
    const dt = time - d.from;
    if (d.kind === 'body') {
      const shift = Math.min(Math.max(dt, -r.start), duration - r.end);
      showPreview({ ...r, start: r.start + shift, end: r.end + shift });
    } else if (d.kind === 'start') showPreview({ ...r, start: Math.min(time, r.end - 0.01) });
    else showPreview({ ...r, end: Math.max(time, r.start + 0.01) });
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (drag.current) onPointerMove(e); // the release point counts, even without a pointermove there
    const d = drag.current;
    drag.current = null;
    const p = previewRef.current;
    showPreview(null);
    if (!d || d.kind === 'seek') return;
    if (d.kind === 'create') {
      if (d.moved && p) store.addRegion(p.start, p.end, d.row ?? undefined);
      else {
        store.select(null);
        store.seek(at(e).time);
      }
    } else if (d.moved && p) store.updateRegion(d.region.id, { start: p.start, end: p.end });
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const { x, y } = at(e);
    const hit = hitRegion(s.regions, rowAt(y), x, view);
    const r = hit && s.regions.find((x) => x.id === hit.id);
    if (r) store.playRange(r.start, r.end);
  };

  return (
    <div
      ref={wrap}
      className="audio-scroll"
      dir="ltr"
      onScroll={(e) => {
        const left = e.currentTarget.scrollLeft;
        setView((v) => (Math.abs(left - v.start * v.pxPerSec) > 0.5 ? { ...v, start: left / v.pxPerSec } : v));
      }}
    >
      <div className="audio-track" style={{ width: Math.max(width, duration * view.pxPerSec), height }}>
        <canvas
          ref={canvas}
          style={{ width, height }}
          role="img"
          aria-label={t('screen.audio.timeline')}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            drag.current = null;
            showPreview(null);
          }}
          onDoubleClick={onDoubleClick}
        />
      </div>
    </div>
  );
}

