// Video labeling editor (module `video`).
// All three slot tabs (`temporal-action`, `object-tracking`, `spatiotemporal`) share this editor and sidecar file;
// `slot` selects the active tool set.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { bridge, type VideoExportFormat, type VideoFolder } from '../../bridge.ts';
import { fill, type Lang, type Translate } from '../../i18n/index.ts';
import VideoStage from './VideoStage.tsx';
import VideoTimeline, { zoomVideo } from './VideoTimeline.tsx';
import * as store from './store.ts';
import {
  nextKeyframeFrame,
  prevKeyframeFrame,
  timecode,
  trackColor,
  trackStateAt,
  videoLabelColor,
  visibleRange,
} from './video-core.ts';

export type VideoSlot = 'temporal-action' | 'object-tracking' | 'spatiotemporal';

const ROW = 32;
const RATES = [0.25, 0.5, 1, 1.5, 2, 4] as const;
const AVAILABLE_EXPORT_FORMATS: VideoExportFormat[] = [
  'activitynet',
  'segments-csv',
  'per-frame',
  'jsonl',
  'mot',
  'cvat',
  'ava',
];
const DEFAULT_EXPORT_FORMATS: Record<VideoSlot, VideoExportFormat[]> = {
  'temporal-action': ['activitynet', 'segments-csv', 'per-frame', 'jsonl'],
  'object-tracking': ['mot', 'cvat', 'jsonl'],
  spatiotemporal: ['ava', 'jsonl'],
};
const EXPORT_STORAGE_PREFIX = 'video.exportFormats.';
const SHORTCUT_GROUPS = ['playback', 'mark', 'tracking', 'spatiotemporal', 'edit', 'view'] as const;

function readExportFormats(slot: VideoSlot): VideoExportFormat[] {
  try {
    const raw = localStorage.getItem(`${EXPORT_STORAGE_PREFIX}${slot}`);
    if (!raw) return [...DEFAULT_EXPORT_FORMATS[slot]];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_EXPORT_FORMATS[slot]];
    const valid = parsed.filter((f): f is VideoExportFormat =>
      typeof f === 'string' && (AVAILABLE_EXPORT_FORMATS as readonly string[]).includes(f),
    );
    return [...new Set(valid)];
  } catch {
    return [...DEFAULT_EXPORT_FORMATS[slot]];
  }
}

function saveExportFormats(slot: VideoSlot, formats: VideoExportFormat[]) {
  try {
    localStorage.setItem(`${EXPORT_STORAGE_PREFIX}${slot}`, JSON.stringify(formats));
  } catch {}
}

const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    (el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit'].includes((el as HTMLInputElement).type)));

function FileList({ folder, index, t }: { folder: VideoFolder; index: number; t: Translate }) {
  const ref = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [top, setTop] = useState(0);
  const rows = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    return q ? folder.files.flatMap((f, i) => (f.rel.toLocaleLowerCase().includes(q) ? [i] : [])) : null;
  }, [folder, query]);
  const count = rows ? rows.length : folder.files.length;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const y = (rows ? rows.indexOf(index) : index) * ROW;
    if (y >= 0 && (y < el.scrollTop || y + ROW > el.scrollTop + el.clientHeight)) {
      el.scrollTop = y - el.clientHeight / 2 + ROW / 2;
    }
  }, [index, rows]);
  const first = Math.max(0, Math.floor(top / ROW) - 10);
  const last = Math.min(count, first + 40);

  return (
    <>
      <input
        type="search"
        className="dock-search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t('screen.image-2d.search')}
        aria-label={t('screen.image-2d.search')}
      />
      <div ref={ref} className="editor-files text-files" onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
        {count === 0 && <p className="hint">{t('screen.image-2d.noMatch')}</p>}
        <ul style={{ height: count * ROW }}>
          {Array.from({ length: Math.max(0, last - first) }, (_, k) => {
            const i = rows ? rows[first + k] : first + k;
            const file = folder.files[i];
            return (
              <li key={i} style={{ top: (first + k) * ROW, height: ROW }}>
                <button
                  type="button"
                  className="editor-item"
                  aria-current={i === index ? 'true' : undefined}
                  onClick={() => void store.openAt(i)}
                  title={file.rel}
                >
                  <span
                    className={file.labeled ? 'editor-mark on' : 'editor-mark'}
                    title={file.labeled ? t('screen.image-2d.labeled') : undefined}
                  >
                    {file.labeled ? '✓' : ''}
                  </span>
                  <bdi dir="ltr" className="editor-name">
                    {file.rel}
                  </bdi>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </>
  );
}

function AutoExportPanel({
  s,
  t,
  num,
  pendingCount,
  slot,
}: {
  s: store.VideoState;
  t: Translate;
  num: (n: number) => string;
  pendingCount: number;
  slot: VideoSlot;
}) {
  const [transport, setTransport] = useState<'http' | 'stdio'>('http');
  const [url, setUrl] = useState('http://127.0.0.1:8765');
  const [script, setScript] = useState('');
  const [python, setPython] = useState('');
  const [formats, setFormats] = useState<VideoExportFormat[]>(() => readExportFormats(slot));
  const busy = s.work !== null;

  useEffect(() => {
    setFormats(readExportFormats(slot));
  }, [slot]);

  const toggleFormat = (fmt: VideoExportFormat) => {
    setFormats((prev) => {
      const next = prev.includes(fmt) ? prev.filter((f) => f !== fmt) : [...prev, fmt];
      saveExportFormats(slot, next);
      return next;
    });
  };

  return (
    <div className="text-pane">
      <h3>{t('screen.text-multimodal.hook')}</h3>
      <label className="field">
        <span>{t('screen.text-multimodal.transport')}</span>
        <select value={transport} onChange={(e) => setTransport(e.target.value as 'http' | 'stdio')}>
          <option value="http">{t('screen.text-multimodal.transport.http')}</option>
          <option value="stdio">{t('screen.text-multimodal.transport.stdio')}</option>
        </select>
      </label>
      {transport === 'http' ? (
        <label className="field">
          <span>{t('screen.text-multimodal.url')}</span>
          <input dir="ltr" className="url-input" value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
      ) : (
        <div className="actions">
          <button
            type="button"
            disabled={busy}
            onClick={async () =>
              setScript((await bridge.video.pickScript(t('screen.text-multimodal.filter.script'))) ?? script)
            }
          >
            {t('screen.text-multimodal.pickScript')}
          </button>
          {script && (
            <bdi dir="ltr" className="path">
              {script}
            </bdi>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={async () =>
              setPython((await bridge.video.pickPython(t('screen.text-multimodal.filter.python'))) ?? python)
            }
          >
            {t('screen.text-multimodal.pickPython')}
          </button>
          {python && (
            <bdi dir="ltr" className="path">
              {python}
            </bdi>
          )}
        </div>
      )}
      <div className="actions">
        <button
          type="button"
          disabled={busy || (transport === 'stdio' && !script)}
          onClick={() => void store.connectHook(transport === 'http' ? { transport, url } : { transport })}
        >
          {t('screen.text-multimodal.connect')}
        </button>
        {s.hook && (
          <button type="button" disabled={busy} onClick={() => void store.disconnectHook()}>
            {t('screen.text-multimodal.disconnect')}
          </button>
        )}
        {s.hook && (
          <button type="button" className="primary" disabled={busy || !store.editable()} onClick={() => void store.predict()}>
            {t('screen.video.predict')}
          </button>
        )}
      </div>
      {(s.work === 'connect' || s.work === 'predict') && <progress aria-label={t('screen.text-multimodal.hook')} />}
      {s.hook && (
        <p className="hint" role="status">
          {fill(t('screen.text-multimodal.connected'), {
            model: s.hook.modelId,
            version: s.hook.modelVersion,
            tasks: s.hook.tasks.join(', '),
          })}
        </p>
      )}
      {pendingCount > 0 && (
        <div className="actions">
          <button type="button" className="primary" disabled={!store.editable()} onClick={store.acceptAll}>
            {fill(t('screen.text-multimodal.acceptAll'), { count: num(pendingCount) })}
          </button>
        </div>
      )}

      <h3>{t('screen.text-multimodal.exportTitle')}</h3>
      <p className="hint">{t('screen.video.exportHint')}</p>
      <div className="video-export-formats">
        {AVAILABLE_EXPORT_FORMATS.map((fmt) => (
          <label key={fmt} className="check">
            <input type="checkbox" checked={formats.includes(fmt)} onChange={() => toggleFormat(fmt)} />
            <span>{t(`screen.video.exportFormat.${fmt}`)}</span>
          </label>
        ))}
      </div>
      <div className="actions">
        <button type="button" disabled={busy || formats.length === 0} onClick={() => void store.exportAll(formats)}>
          {t('screen.text-multimodal.export')}
        </button>
        {s.work === 'export' && (
          <button type="button" onClick={() => void store.cancelWork()}>
            {t('screen.video.cancel')}
          </button>
        )}
      </div>
      {s.work === 'export' && (
        <progress
          value={s.progress?.kind === 'export' && s.progress.total > 0 ? s.progress.done : undefined}
          max={s.progress?.kind === 'export' && s.progress.total > 0 ? s.progress.total : undefined}
          aria-label={t('screen.text-multimodal.export')}
        />
      )}
      {s.exported && (
        <div className="result" role="status">
          <p>
            {fill(t('screen.video.exported'), {
              dir: s.exported.dir,
              files: num(s.exported.files),
              segments: num(s.exported.segments),
              events: num(s.exported.events),
              tracks: num(s.exported.tracks),
            })}
          </p>
          {s.exported.pending > 0 && (
            <p>{fill(t('screen.video.exportPending'), { count: num(s.exported.pending) })}</p>
          )}
          {s.exported.openEndedTracks > 0 && (
            <p>{fill(t('screen.video.exportOpenEnded'), { count: num(s.exported.openEndedTracks) })}</p>
          )}
          {s.exported.skipped > 0 && (
            <p>{fill(t('screen.video.exportSkipped'), { count: num(s.exported.skipped) })}</p>
          )}
          <button type="button" onClick={() => void bridge.video.openOutput()}>
            {t('screen.text-multimodal.openExport')}
          </button>
        </div>
      )}
    </div>
  );
}

type SideTab = 'frame' | 'segments' | 'tracks' | 'auto' | 'files';

export default function VideoEditor({ t, lang, slot }: { t: Translate; lang: Lang; slot: VideoSlot }) {
  const s = useSyncExternalStore(store.subscribe, store.getState);
  const num = useMemo(() => new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format, [lang]);

  const isSpatio = slot === 'spatiotemporal';
  const hasBoxes = slot === 'object-tracking' || isSpatio;
  const [sideTab, setSideTab] = useState<SideTab>(() =>
    slot === 'spatiotemporal' ? 'frame' : slot === 'object-tracking' ? 'tracks' : 'segments',
  );
  const [newLabel, setNewLabel] = useState('');
  const [newVideoLabel, setNewVideoLabel] = useState('');
  const [noteDraft, setNoteDraft] = useState('');
  const [trackIdDraft, setTrackIdDraft] = useState('');
  const [stepSecDraft, setStepSecDraft] = useState(() => String(s.stepSec));
  const trackIdSkipBlurRef = useRef(false);

  // Align active side tab and default drawing tool when switching slots.
  useEffect(() => {
    if (slot === 'spatiotemporal') {
      setSideTab((prev) => (prev === 'segments' || prev === 'tracks' ? 'frame' : prev));
      if (store.getState().tool === 'segment') store.setTool('box');
    } else if (slot === 'object-tracking') {
      setSideTab((prev) => (prev === 'segments' || prev === 'frame' ? 'tracks' : prev));
      if (store.getState().tool === 'segment') store.setTool('box');
    } else {
      setSideTab((prev) => (prev === 'tracks' || prev === 'frame' ? 'segments' : prev));
      if (store.getState().tool === 'box') store.setTool('segment');
    }
  }, [slot]);

  const selSeg = useMemo(
    () => (s.selection?.kind === 'segment' ? s.segments.find((x) => x.id === s.selection!.id) ?? null : null),
    [s.segments, s.selection],
  );
  const selEvt = useMemo(
    () => (s.selection?.kind === 'event' ? s.events.find((x) => x.id === s.selection!.id) ?? null : null),
    [s.events, s.selection],
  );
  const selTrack = useMemo(
    () => (s.selection?.kind === 'track' ? s.tracks.find((x) => x.id === s.selection!.id) ?? null : null),
    [s.tracks, s.selection],
  );

  useEffect(() => {
    setNoteDraft(selSeg ? selSeg.note : selEvt ? selEvt.note ?? '' : '');
  }, [selSeg?.id, selSeg?.note, selEvt?.id, selEvt?.note]);

  useEffect(() => {
    setTrackIdDraft(selTrack ? String(selTrack.id) : '');
  }, [selTrack?.id]);

  useEffect(() => {
    setStepSecDraft(String(s.stepSec));
  }, [s.stepSec]);

  const sortedItems = useMemo(() => {
    const segRows = s.segments.map((seg) => ({ kind: 'segment' as const, sortFrame: seg.start, seg }));
    const evtRows = s.events.map((evt) => ({ kind: 'event' as const, sortFrame: evt.frame, evt }));
    return [...segRows, ...evtRows].sort((a, b) => a.sortFrame - b.sortFrame);
  }, [s.segments, s.events]);

  const sortedTracks = useMemo(() => [...s.tracks].sort((a, b) => a.id - b.id), [s.tracks]);

  const visibleTracks = useMemo(
    () => (isSpatio ? sortedTracks.filter((tr) => trackStateAt(tr, s.displayedFrame) !== null) : []),
    [isSpatio, sortedTracks, s.displayedFrame],
  );

  const actionLabels = useMemo(() => {
    const out = [...s.vocab.actionLabels];
    const seen = new Set(out);
    for (const tr of s.tracks) {
      for (const a of tr.actions) {
        if (!seen.has(a.label)) {
          seen.add(a.label);
          out.push(a.label);
        }
      }
    }
    return out;
  }, [s.vocab.actionLabels, s.tracks]);

  const pendingCount = useMemo(
    () =>
      s.segments.filter((x) => x.review === 'pending').length +
      s.events.filter((x) => x.review === 'pending').length +
      s.tracks.reduce(
        (acc, tr) => acc + (tr.review === 'pending' ? 1 : tr.actions.filter((a) => a.review === 'pending').length),
        0,
      ),
    [s.segments, s.events, s.tracks],
  );

  const trackLabelOptions = useMemo(() => {
    const out = [...s.vocab.trackLabels];
    if (selTrack && !out.includes(selTrack.label)) out.push(selTrack.label);
    return out;
  }, [s.vocab.trackLabels, selTrack]);

  // Global keyboard shortcuts (e.code; ignored while typing except Ctrl+S and Esc).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const st = store.getState();
      const ctrl = e.ctrlKey || e.metaKey;
      const run = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      if (ctrl && e.code === 'KeyS') return run(() => void store.saveNow());
      if (typing(e.target)) {
        if (e.code === 'Escape') (e.target as HTMLElement).blur();
        return;
      }
      if (e.altKey) return;
      if (ctrl) {
        if (e.code === 'KeyU') return run(() => void store.openFolder());
        if (e.code === 'KeyZ') return run(e.shiftKey ? store.redo : store.undo);
        if (e.code === 'KeyY') return run(store.redo);
        return;
      }
      if (e.code === 'Space') return run(store.togglePlay);
      if (e.code === 'ArrowLeft') {
        if (slot === 'spatiotemporal') return run(() => (e.shiftKey ? store.stepFrame(-1) : store.stepSample(-1)));
        return run(() => store.stepFrame(e.shiftKey ? -10 : -1));
      }
      if (e.code === 'ArrowRight') {
        if (slot === 'spatiotemporal') return run(() => (e.shiftKey ? store.stepFrame(1) : store.stepSample(1)));
        return run(() => store.stepFrame(e.shiftKey ? 10 : 1));
      }
      if (e.code === 'Home') return run(() => store.seekToFrame(0));
      if (e.code === 'End' && st.info) return run(() => store.seekToFrame(st.info!.frames - 1));
      if (/^Digit[1-9]$/.test(e.code)) {
        const idx = Number(e.code.slice(5)) - 1;
        if (slot === 'spatiotemporal') {
          const lbl = st.vocab.actionLabels[idx];
          if (!lbl) return;
          return run(() => {
            store.chooseActionLabel(lbl);
            if (st.selection?.kind === 'track' && store.editable()) {
              store.toggleTrackAction(st.selection.id, lbl);
            }
          });
        }
        if (slot === 'object-tracking') {
          const lbl = st.vocab.trackLabels[idx];
          if (!lbl) return;
          return run(() => store.chooseTrackLabel(lbl));
        }
        const lbl = st.vocab.segmentLabels[idx];
        if (!lbl) return;
        return run(() => {
          store.chooseLabel(lbl);
          if (st.playing) store.toggleLiveMarkKey(lbl);
        });
      }
      if (slot === 'temporal-action') {
        if (e.code === 'BracketLeft') return run(store.setSelectedStartToDisplayed);
        if (e.code === 'BracketRight') return run(store.setSelectedEndToDisplayed);
        if (e.code === 'KeyE') return run(() => store.addEvent());
      } else {
        if (e.code === 'KeyN') return run(() => store.setTool('box'));
        if (e.code === 'KeyK' && st.selection?.kind === 'track') {
          const id = st.selection.id;
          return run(() => store.toggleTrackKeyframe(id));
        }
        if (e.code === 'KeyO' && st.selection?.kind === 'track') {
          const id = st.selection.id;
          return run(() => store.setTrackOutside(id));
        }
        if (e.code === 'KeyC' && st.selection?.kind === 'track') {
          const id = st.selection.id;
          return run(() => store.toggleTrackOccluded(id));
        }
        if (e.code === 'Comma' && st.selection?.kind === 'track') {
          const id = st.selection.id;
          return run(() => store.jumpTrackKeyframe(id, -1));
        }
        if (e.code === 'Period' && st.selection?.kind === 'track') {
          const id = st.selection.id;
          return run(() => store.jumpTrackKeyframe(id, 1));
        }
      }
      if (e.code === 'Delete' || e.code === 'Backspace') return run(store.deleteSelected);
      if (e.code === 'KeyA' && !e.shiftKey) return run(() => void store.stepFile(-1));
      if (e.code === 'KeyD' && !e.shiftKey) return run(() => void store.stepFile(1));
      if (e.code === 'Equal' || e.code === 'NumpadAdd' || e.key === '+') return run(() => zoomVideo('in'));
      if (e.code === 'Minus' || e.code === 'NumpadSubtract' || e.key === '-') return run(() => zoomVideo('out'));
      if (e.code === 'KeyF') return run(() => zoomVideo('fit'));
      if (e.code === 'Escape') {
        return run(() => {
          if (Object.keys(st.liveMarks).length > 0) store.cancelLiveMarks();
          else store.selectItem(null);
        });
      }
    };
    addEventListener('keydown', onKeyDown);
    return () => removeEventListener('keydown', onKeyDown);
  }, [slot]);

  const commitTrackId = () => {
    if (!selTrack) return;
    const raw = trackIdDraft.trim();
    const v = Number(raw);
    if (raw === '' || !Number.isInteger(v) || v < 1) {
      setTrackIdDraft(String(selTrack.id));
      return;
    }
    if (v === selTrack.id) {
      setTrackIdDraft(String(selTrack.id));
      return;
    }
    const ok = store.setTrackId(selTrack.id, v);
    if (!ok) setTrackIdDraft(String(selTrack.id));
  };

  const selTrackVis = selTrack && s.info ? visibleRange(selTrack, s.info.frames) : null;
  const selTrackPrevKf = selTrack ? prevKeyframeFrame(selTrack, s.displayedFrame) : null;
  const selTrackNextKf = selTrack ? nextKeyframeFrame(selTrack, s.displayedFrame) : null;
  const selTrackCurKf = selTrack ? selTrack.keyframes.find((k) => k.frame === s.displayedFrame) ?? null : null;
  const canSplitSelTrack = Boolean(
    store.editable() &&
      selTrack &&
      selTrackVis &&
      s.displayedFrame > selTrackVis.start &&
      s.displayedFrame <= selTrackVis.end,
  );

  const file = s.folder?.files[s.index];
  const info = s.info;
  const pts = s.pts;
  const lastFrame = info ? Math.max(0, info.frames - 1) : 0;
  const currentSec = pts && pts[s.displayedFrame] !== undefined ? pts[s.displayedFrame] : 0;
  const keptTotal = s.kept
    ? s.kept.segments + s.kept.events + s.kept.tracks + s.kept.keyframes + s.kept.actions
    : 0;
  const activeLiveLabels = Object.keys(s.liveMarks);

  return (
    <div className="text-editor-root video-editor-root">
      <div className="editor-notices">
        {s.error && (
          <p className="hint error" role="alert">
            {t(s.error)}
            {s.errorDetail && (
              <>
                {' '}
                <bdi dir="auto">{s.errorDetail}</bdi>
              </>
            )}
            {s.save === 'error' && (
              <>
                {' '}
                <button type="button" onClick={() => void store.reload()}>
                  {t('screen.image-2d.reload')}
                </button>
              </>
            )}
          </p>
        )}
        {s.readOnly && s.readOnly !== s.error && (
          <p className="hint">
            <strong>{t('screen.image-2d.readOnly')}:</strong> {t(s.readOnly)}
          </p>
        )}
        {keptTotal > 0 && <p className="hint">{fill(t('screen.video.kept'), { count: num(keptTotal) })}</p>}
        {s.folder?.truncated && (
          <p className="hint">{fill(t('screen.video.truncated'), { count: num(s.folder.files.length) })}</p>
        )}
        {s.notice && (
          <p className="hint" role="status">
            {fill(
              t(s.notice.key),
              Object.fromEntries(Object.entries(s.notice.values).map(([k, v]) => [k, typeof v === 'number' ? num(v) : v])),
            )}
          </p>
        )}
      </div>

      {!s.folder ? (
        <div className="editor-empty">
          <p>{t('screen.video.empty')}</p>
          <p className="hint">{t('screen.video.formatInfo')}</p>
          <button type="button" className="primary" onClick={() => void store.openFolder()} disabled={s.loading}>
            {t('screen.image-2d.openFolder')}
          </button>
        </div>
      ) : (
        <>
          <div className="text-sticky video-top-sticky">
            {/* Top info bar: file name, 0-based frame counter + timecode, fps, VFR badge, save state */}
            <div className="text-bar video-info-bar">
              <button type="button" onClick={() => void store.openFolder()} disabled={s.loading} title="Ctrl+U">
                {t('screen.image-2d.openFolder')}
              </button>
              <button
                type="button"
                className="video-dense-btn"
                onClick={() => void store.stepFile(-1)}
                disabled={s.index === 0 || s.loading}
                aria-label={t('screen.image-2d.prev')}
                title={`${t('screen.image-2d.prev')} (A)`}
              >
                ‹
              </button>
              <button
                type="button"
                className="video-dense-btn"
                onClick={() => void store.stepFile(1)}
                disabled={s.index >= s.folder.files.length - 1 || s.loading}
                aria-label={t('screen.image-2d.next')}
                title={`${t('screen.image-2d.next')} (D)`}
              >
                ›
              </button>
              {file && (
                <bdi dir="ltr" className="editor-file" title={file.rel}>
                  {file.rel}
                </bdi>
              )}
              <span className="text-pos">
                <bdi dir="ltr">
                  {num(s.index + 1)} / {num(s.folder.files.length)}
                </bdi>
              </span>
              {info && (
                <span className="video-frame-readout">
                  <bdi dir="ltr">
                    {fill(t('screen.video.frameCounter'), {
                      frame: String(s.displayedFrame),
                      last: String(lastFrame),
                      time: timecode(currentSec),
                    })}
                  </bdi>
                </span>
              )}
              {info && (
                <span className="text-pos">
                  <bdi dir="ltr">{fill(t('screen.video.fpsBadge'), { fps: num(info.fps) })}</bdi>
                </span>
              )}
              {info?.vfr && (
                <span className="video-vfr-badge" title={t('screen.video.vfrHint')}>
                  VFR
                </span>
              )}
              {s.useProxy && <span className="video-proxy-badge">{t('screen.video.proxyActive')}</span>}
              <span role="status" className={s.save === 'error' ? 'editor-save error' : 'editor-save'}>
                {t(`screen.image-2d.save.${s.save}`)}
              </span>
            </div>

            {s.loading && (
              <div className="ts-progress-row">
                <progress
                  value={s.progress?.kind === 'open' && s.progress.total > 0 ? s.progress.done : undefined}
                  max={s.progress?.kind === 'open' && s.progress.total > 0 ? s.progress.total : undefined}
                  aria-label={t('screen.video.loading')}
                />
                <button type="button" onClick={() => void store.cancelWork()}>
                  {t('screen.video.cancel')}
                </button>
              </div>
            )}
          </div>

          <div className="video-workspace">
            <div className="video-main-col">
              <VideoStage t={t} num={num} slot={slot} />

              {/* Transport + editing toolbar */}
              <div className="text-bar video-transport" role="toolbar" aria-label={t('screen.video.transport')}>
                {isSpatio ? (
                  <>
                    <button
                      type="button"
                      className="video-dense-btn"
                      disabled={!info || s.mediaError}
                      onClick={() => store.stepFrame(-1)}
                      aria-label={t('screen.video.stepBack1')}
                      title={`${t('screen.video.stepBack1')} (Shift+←)`}
                    >
                      <bdi dir="ltr">−1</bdi>
                    </button>
                    <button
                      type="button"
                      className="video-dense-btn"
                      disabled={!info || s.mediaError}
                      onClick={() => store.stepSample(-1)}
                      aria-label={t('screen.video.stepBackSample')}
                      title={`${t('screen.video.stepBackSample')} (←)`}
                    >
                      <bdi dir="ltr">{`−${s.stepSec}s`}</bdi>
                    </button>
                    <button
                      type="button"
                      className="primary video-dense-btn"
                      disabled={!info || s.mediaError}
                      onClick={store.togglePlay}
                      aria-label={s.playing ? t('screen.video.pause') : t('screen.video.play')}
                      title={`${s.playing ? t('screen.video.pause') : t('screen.video.play')} (Space)`}
                    >
                      {s.playing ? '⏸' : '▶'}
                    </button>
                    <button
                      type="button"
                      className="video-dense-btn"
                      disabled={!info || s.mediaError}
                      onClick={() => store.stepSample(1)}
                      aria-label={t('screen.video.stepFwdSample')}
                      title={`${t('screen.video.stepFwdSample')} (→)`}
                    >
                      <bdi dir="ltr">{`+${s.stepSec}s`}</bdi>
                    </button>
                    <button
                      type="button"
                      className="video-dense-btn"
                      disabled={!info || s.mediaError}
                      onClick={() => store.stepFrame(1)}
                      aria-label={t('screen.video.stepFwd1')}
                      title={`${t('screen.video.stepFwd1')} (Shift+→)`}
                    >
                      <bdi dir="ltr">+1</bdi>
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="video-dense-btn"
                      disabled={!info || s.mediaError}
                      onClick={() => store.stepFrame(-10)}
                      aria-label={t('screen.video.stepBack10')}
                      title={`${t('screen.video.stepBack10')} (Shift+←)`}
                    >
                      <bdi dir="ltr">−10</bdi>
                    </button>
                    <button
                      type="button"
                      className="video-dense-btn"
                      disabled={!info || s.mediaError}
                      onClick={() => store.stepFrame(-1)}
                      aria-label={t('screen.video.stepBack1')}
                      title={`${t('screen.video.stepBack1')} (←)`}
                    >
                      <bdi dir="ltr">−1</bdi>
                    </button>
                    <button
                      type="button"
                      className="primary video-dense-btn"
                      disabled={!info || s.mediaError}
                      onClick={store.togglePlay}
                      aria-label={s.playing ? t('screen.video.pause') : t('screen.video.play')}
                      title={`${s.playing ? t('screen.video.pause') : t('screen.video.play')} (Space)`}
                    >
                      {s.playing ? '⏸' : '▶'}
                    </button>
                    <button
                      type="button"
                      className="video-dense-btn"
                      disabled={!info || s.mediaError}
                      onClick={() => store.stepFrame(1)}
                      aria-label={t('screen.video.stepFwd1')}
                      title={`${t('screen.video.stepFwd1')} (→)`}
                    >
                      <bdi dir="ltr">+1</bdi>
                    </button>
                    <button
                      type="button"
                      className="video-dense-btn"
                      disabled={!info || s.mediaError}
                      onClick={() => store.stepFrame(10)}
                      aria-label={t('screen.video.stepFwd10')}
                      title={`${t('screen.video.stepFwd10')} (Shift+→)`}
                    >
                      <bdi dir="ltr">+10</bdi>
                    </button>
                  </>
                )}

                <label className="text-inline">
                  <span>{t('screen.video.speed')}</span>
                  <select
                    aria-label={t('screen.video.speed')}
                    value={s.rate}
                    onChange={(e) => store.setRate(Number(e.target.value))}
                  >
                    {RATES.map((r) => (
                      <option key={r} value={r}>
                        {`${r}×`}
                      </option>
                    ))}
                  </select>
                </label>

                {hasBoxes ? (
                  <>
                    <button
                      type="button"
                      aria-pressed={s.tool === 'box'}
                      onClick={() => store.setTool('box')}
                      title="N"
                    >
                      {t('screen.video.tool.box')}
                    </button>
                    <button
                      type="button"
                      aria-pressed={s.tool === 'select'}
                      onClick={() => store.setTool('select')}
                    >
                      {t('screen.video.tool.select')}
                    </button>
                    <button
                      type="button"
                      className="video-dense-btn"
                      disabled={!selTrack || !store.editable()}
                      aria-pressed={Boolean(selTrackCurKf)}
                      onClick={() => selTrack && store.toggleTrackKeyframe(selTrack.id)}
                      aria-label={t('screen.video.keyframeToggle')}
                      title={t('screen.video.keyframeToggle')}
                    >
                      ◆K
                    </button>
                    <button
                      type="button"
                      className="video-dense-btn"
                      disabled={!selTrack || !store.editable()}
                      aria-pressed={Boolean(selTrackCurKf?.outside)}
                      onClick={() => selTrack && store.setTrackOutside(selTrack.id)}
                      aria-label={t('screen.video.outsideHere')}
                      title={t('screen.video.outsideHere')}
                    >
                      O
                    </button>
                    <button
                      type="button"
                      className="video-dense-btn"
                      disabled={!selTrack || !store.editable()}
                      aria-pressed={Boolean(selTrackCurKf && !selTrackCurKf.outside && selTrackCurKf.occluded)}
                      onClick={() => selTrack && store.toggleTrackOccluded(selTrack.id)}
                      aria-label={t('screen.video.occludedToggle')}
                      title={t('screen.video.occludedToggle')}
                    >
                      C
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      aria-pressed={s.loopSelected}
                      disabled={!selSeg}
                      onClick={() => store.setLoopSelected(!s.loopSelected)}
                      title={t('screen.video.loopSelected')}
                    >
                      {t('screen.video.loopSelected')}
                    </button>

                    <button
                      type="button"
                      aria-pressed={s.tool === 'segment'}
                      onClick={() => store.setTool('segment')}
                    >
                      {t('screen.video.tool.segment')}
                    </button>
                    <button
                      type="button"
                      aria-pressed={s.tool === 'select'}
                      onClick={() => store.setTool('select')}
                    >
                      {t('screen.video.tool.select')}
                    </button>
                    <button
                      type="button"
                      disabled={!store.editable()}
                      onClick={() => store.addEvent()}
                      title="E"
                    >
                      {t('screen.video.addEvent')}
                    </button>
                  </>
                )}

                <button
                  type="button"
                  className="video-dense-btn"
                  onClick={() => zoomVideo('in')}
                  disabled={!info}
                  aria-label={t('screen.video.zoomIn')}
                  title={`${t('screen.video.zoomIn')} (+)`}
                >
                  +
                </button>
                <button
                  type="button"
                  className="video-dense-btn"
                  onClick={() => zoomVideo('out')}
                  disabled={!info}
                  aria-label={t('screen.video.zoomOut')}
                  title={`${t('screen.video.zoomOut')} (−)`}
                >
                  −
                </button>
                <button
                  type="button"
                  className="video-dense-btn"
                  onClick={() => zoomVideo('fit')}
                  disabled={!info}
                  aria-label={t('screen.video.fit')}
                  title={`${t('screen.video.fit')} (F)`}
                >
                  {t('screen.video.fit')}
                </button>

                {!hasBoxes && (
                  <label className="text-inline video-reaction-field" title={t('screen.video.reactionHint')}>
                    <span>{t('screen.video.reactionMs')}</span>
                    <input
                      type="number"
                      min={0}
                      max={1000}
                      step={25}
                      dir="ltr"
                      value={s.reactionMs}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v)) store.setReactionMs(v);
                      }}
                    />
                  </label>
                )}

                {isSpatio && (
                  <label className="text-inline video-step-field" title={t('screen.video.stepSecHint')}>
                    <span>{t('screen.video.stepSec')}</span>
                    <input
                      type="number"
                      min={0.25}
                      max={10}
                      step={0.25}
                      dir="ltr"
                      value={stepSecDraft}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setStepSecDraft(raw);
                        const v = Number(raw);
                        if (raw !== '' && Number.isFinite(v) && v >= 0.25 && v <= 10) {
                          store.setStepSec(v);
                        }
                      }}
                      onBlur={() => {
                        const v = Number(stepSecDraft);
                        if (stepSecDraft.trim() !== '' && Number.isFinite(v)) store.setStepSec(v);
                        setStepSecDraft(String(store.getState().stepSec));
                      }}
                      onKeyDown={(e) => {
                        if (e.code === 'Enter' || e.code === 'NumpadEnter') {
                          e.preventDefault();
                          const v = Number(stepSecDraft);
                          if (stepSecDraft.trim() !== '' && Number.isFinite(v)) store.setStepSec(v);
                          setStepSecDraft(String(store.getState().stepSec));
                        } else if (e.code === 'Escape') {
                          e.preventDefault();
                          e.stopPropagation();
                          setStepSecDraft(String(s.stepSec));
                          e.currentTarget.blur();
                        }
                      }}
                    />
                  </label>
                )}

                <button
                  type="button"
                  className="video-dense-btn"
                  onClick={store.undo}
                  disabled={!s.undo.length || !!s.readOnly}
                  aria-label={t('screen.image-2d.undo')}
                  title={`${t('screen.image-2d.undo')} (Ctrl+Z)`}
                >
                  ↶
                </button>
                <button
                  type="button"
                  className="video-dense-btn"
                  onClick={store.redo}
                  disabled={!s.redo.length || !!s.readOnly}
                  aria-label={t('screen.image-2d.redo')}
                  title={`${t('screen.image-2d.redo')} (Ctrl+Y)`}
                >
                  ↷
                </button>
                <button
                  type="button"
                  onClick={() => void store.saveNow()}
                  disabled={s.save === 'saved' || s.save === 'saving'}
                  title="Ctrl+S"
                >
                  {t('screen.image-2d.saveNow')}
                </button>
              </div>

              {/* Label palette always visible above the timeline */}
              <div
                className="ts-label-bar video-label-bar"
                role="group"
                aria-label={isSpatio ? t('screen.video.actionPalette') : t('screen.video.labelsPalette')}
              >
                <div className="text-rel-chips">
                  {isSpatio
                    ? actionLabels.map((lbl, i) => (
                        <button
                          key={lbl}
                          type="button"
                          className="text-label-chip"
                          aria-pressed={s.activeActionLabel === lbl}
                          onClick={() => store.chooseActionLabel(lbl)}
                        >
                          <span className="swatch" style={{ background: videoLabelColor(lbl) }} aria-hidden="true" />
                          <span>{lbl}</span>
                          {i < 9 && <kbd>{i + 1}</kbd>}
                        </button>
                      ))
                    : hasBoxes
                      ? s.vocab.trackLabels.map((lbl, i) => (
                          <button
                            key={lbl}
                            type="button"
                            className="text-label-chip"
                            aria-pressed={s.activeTrackLabel === lbl}
                            onClick={() => store.chooseTrackLabel(lbl)}
                          >
                            <span className="swatch" style={{ background: videoLabelColor(lbl) }} aria-hidden="true" />
                            <span>{lbl}</span>
                            {i < 9 && <kbd>{i + 1}</kbd>}
                          </button>
                        ))
                      : s.vocab.segmentLabels.map((lbl, i) => {
                          const isLive = Object.prototype.hasOwnProperty.call(s.liveMarks, lbl);
                          return (
                            <button
                              key={lbl}
                              type="button"
                              className={isLive ? 'text-label-chip video-live-chip' : 'text-label-chip'}
                              aria-pressed={s.activeLabel === lbl}
                              onClick={() => {
                                store.chooseLabel(lbl);
                                if (s.playing && store.editable()) store.toggleLiveMarkKey(lbl);
                              }}
                            >
                              <span className="swatch" style={{ background: videoLabelColor(lbl) }} aria-hidden="true" />
                              <span>{lbl}</span>
                              {isLive && (
                                <span className="video-live-dot" aria-label={t('screen.video.liveMarking')}>
                                  ●
                                </span>
                              )}
                              {i < 9 && <kbd>{i + 1}</kbd>}
                            </button>
                          );
                        })}
                </div>
                <form
                  className="editor-add"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (newLabel.trim()) {
                      if (isSpatio) store.chooseActionLabel(newLabel.trim());
                      else if (hasBoxes) store.chooseTrackLabel(newLabel.trim());
                      else store.chooseLabel(newLabel.trim());
                    }
                    setNewLabel('');
                  }}
                >
                  <input
                    value={newLabel}
                    maxLength={256}
                    onChange={(e) => setNewLabel(e.target.value)}
                    placeholder={isSpatio ? t('screen.video.newActionLabel') : t('screen.video.newLabel')}
                    aria-label={isSpatio ? t('screen.video.newActionLabel') : t('screen.video.newLabel')}
                  />
                  <button type="submit" disabled={!newLabel.trim()}>
                    {t('screen.image-2d.addLabel')}
                  </button>
                </form>
              </div>

              {!hasBoxes && activeLiveLabels.length > 0 && (
                <p className="hint video-live-banner" role="status">
                  {fill(t('screen.video.liveActive'), { labels: activeLiveLabels.join(', ') })}
                </p>
              )}

              <VideoTimeline t={t} slot={slot} />
            </div>

            {/* Side panel: This frame / Tracks / Segments, Auto & export, Files */}
            <aside className="dock text-side">
              <div className="text-side-tabs" role="tablist">
                {(
                  (isSpatio
                    ? [
                        ['frame', fill(t('screen.video.tab.thisFrame'), { count: num(visibleTracks.length) })],
                        ['tracks', fill(t('screen.video.tab.tracks'), { count: num(s.tracks.length) })],
                        ['auto', t('screen.text-multimodal.tab.auto')],
                        ['files', fill(t('screen.text-multimodal.tab.files'), { count: num(s.folder.files.length) })],
                      ]
                    : hasBoxes
                      ? [
                          ['tracks', fill(t('screen.video.tab.tracks'), { count: num(s.tracks.length) })],
                          ['auto', t('screen.text-multimodal.tab.auto')],
                          ['files', fill(t('screen.text-multimodal.tab.files'), { count: num(s.folder.files.length) })],
                        ]
                      : [
                          ['segments', fill(t('screen.video.tab.segments'), { count: num(s.segments.length + s.events.length) })],
                          ['auto', t('screen.text-multimodal.tab.auto')],
                          ['files', fill(t('screen.text-multimodal.tab.files'), { count: num(s.folder.files.length) })],
                        ]) as readonly (readonly [SideTab, string])[]
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={sideTab === id}
                    onClick={() => setSideTab(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {sideTab === 'frame' && (
                <div className="text-pane">
                  {pendingCount > 0 && (
                    <div className="actions">
                      <button type="button" className="primary" disabled={!store.editable()} onClick={store.acceptAll}>
                        {fill(t('screen.text-multimodal.acceptAll'), { count: num(pendingCount) })}
                      </button>
                    </div>
                  )}
                  {visibleTracks.length === 0 ? (
                    <p className="hint">{t('screen.video.noVisibleTracks')}</p>
                  ) : (
                    <ul className="dock-list video-action-list">
                      {visibleTracks.map((tr) => {
                        const active = s.selection?.kind === 'track' && s.selection.id === tr.id;
                        return (
                          <li key={tr.id} className="video-action-track" data-track-id={tr.id}>
                            <div className="video-action-track-head">
                              <button
                                type="button"
                                className="editor-item"
                                aria-pressed={active}
                                onClick={() => store.selectItem({ kind: 'track', id: tr.id })}
                              >
                                <span className="swatch" style={{ background: trackColor(tr.id) }} aria-hidden="true" />
                                <span className="editor-name">
                                  <bdi dir="ltr">#{tr.id}</bdi> <strong>{tr.label}</strong>
                                </span>
                                {(tr.review === 'pending' || tr.actions.some((a) => a.review === 'pending')) && (
                                  <span className="editor-count" title={t('screen.text-multimodal.pendingMark')}>
                                    ◌
                                  </span>
                                )}
                              </button>
                            </div>
                            {actionLabels.length > 0 ? (
                              <div className="video-action-checks">
                                {actionLabels.map((lbl) => {
                                  const checked = tr.actions.some(
                                    (a) => a.label === lbl && a.start <= s.displayedFrame && s.displayedFrame <= a.end,
                                  );
                                  return (
                                    <label key={lbl} className="check video-action-check">
                                      <input
                                        type="checkbox"
                                        data-action={lbl}
                                        checked={checked}
                                        disabled={!store.editable()}
                                        onChange={(e) => store.setTrackAction(tr.id, lbl, e.target.checked)}
                                      />
                                      <span className="swatch" style={{ background: videoLabelColor(lbl) }} aria-hidden="true" />
                                      <span>{lbl}</span>
                                    </label>
                                  );
                                })}
                              </div>
                            ) : (
                              <p className="hint">{t('screen.video.noActionLabels')}</p>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}

              {sideTab === 'tracks' && (
                <div className="text-pane">
                  {selTrack && info ? (
                    <div className="ts-inspector">
                      <h3>
                        {t('screen.video.selectedTrack')}{' '}
                        <bdi dir="ltr">#{selTrack.id}</bdi>
                      </h3>
                      {selTrack.review === 'pending' && (
                        <p className="hint">
                          {fill(t('screen.video.pendingInfo'), {
                            score: selTrack.score !== undefined ? num(selTrack.score) : '—',
                          })}
                        </p>
                      )}
                      <div className="ts-time-fields">
                        <label className="field">
                          <span>{t('screen.video.label')}</span>
                          <select
                            aria-label={t('screen.video.label')}
                            value={selTrack.label}
                            disabled={!store.editable()}
                            onChange={(e) => {
                              if (e.target.value.trim()) store.setTrackLabel(selTrack.id, e.target.value);
                            }}
                          >
                            {trackLabelOptions.map((lbl) => (
                              <option key={lbl} value={lbl}>
                                {lbl}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="field">
                          <span>{t('screen.video.trackId')}</span>
                          <input
                            type="number"
                            min={1}
                            step={1}
                            dir="ltr"
                            value={trackIdDraft}
                            disabled={!store.editable()}
                            onChange={(e) => setTrackIdDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.code === 'Enter' || e.code === 'NumpadEnter') {
                                e.preventDefault();
                                commitTrackId();
                              } else if (e.code === 'Escape') {
                                e.preventDefault();
                                e.stopPropagation();
                                trackIdSkipBlurRef.current = true;
                                setTrackIdDraft(String(selTrack.id));
                                e.currentTarget.blur();
                              }
                            }}
                            onBlur={() => {
                              if (trackIdSkipBlurRef.current) {
                                trackIdSkipBlurRef.current = false;
                                return;
                              }
                              commitTrackId();
                            }}
                          />
                        </label>
                      </div>
                      <p className="hint video-track-meta">
                        <bdi dir="ltr">
                          {fill(t('screen.video.keyframesCount'), { count: num(selTrack.keyframes.length) })}
                        </bdi>
                        {' · '}
                        <bdi dir="ltr">
                          {fill(t('screen.video.visibleRange'), {
                            range: selTrackVis ? `${selTrackVis.start}–${selTrackVis.end}` : '—',
                          })}
                        </bdi>
                        {selTrackVis?.openEnded && ` · ${t('screen.video.openEnded')}`}
                      </p>
                      <div className="actions">
                        <button
                          type="button"
                          className="video-dense-btn"
                          disabled={selTrackPrevKf === null}
                          onClick={() => store.jumpTrackKeyframe(selTrack.id, -1)}
                          aria-label={t('screen.video.prevKeyframe')}
                          title={t('screen.video.prevKeyframe')}
                        >
                          ‹◆
                        </button>
                        <button
                          type="button"
                          className="video-dense-btn"
                          disabled={selTrackNextKf === null}
                          onClick={() => store.jumpTrackKeyframe(selTrack.id, 1)}
                          aria-label={t('screen.video.nextKeyframe')}
                          title={t('screen.video.nextKeyframe')}
                        >
                          ◆›
                        </button>
                        <button
                          type="button"
                          disabled={!store.editable()}
                          aria-pressed={Boolean(selTrackCurKf)}
                          onClick={() => store.toggleTrackKeyframe(selTrack.id)}
                          title="K"
                        >
                          {t('screen.video.keyframeToggle')}
                        </button>
                        <button
                          type="button"
                          disabled={!store.editable()}
                          aria-pressed={Boolean(selTrackCurKf?.outside)}
                          onClick={() => store.setTrackOutside(selTrack.id)}
                          title="O"
                        >
                          {t('screen.video.outsideHere')}
                        </button>
                        <button
                          type="button"
                          disabled={!store.editable()}
                          aria-pressed={Boolean(selTrackCurKf && !selTrackCurKf.outside && selTrackCurKf.occluded)}
                          onClick={() => store.toggleTrackOccluded(selTrack.id)}
                          title="C"
                        >
                          {t('screen.video.occludedToggle')}
                        </button>
                        <button
                          type="button"
                          disabled={!canSplitSelTrack}
                          onClick={() => store.splitTrack(selTrack.id)}
                        >
                          {t('screen.video.splitHere')}
                        </button>
                      </div>
                      <div className="actions">
                        {selTrack.review === 'pending' && (
                          <button
                            type="button"
                            className="primary"
                            disabled={!store.editable()}
                            onClick={() => store.acceptTrack(selTrack.id)}
                          >
                            {t('screen.text-multimodal.accept')}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={!store.editable()}
                          onClick={() => store.deleteTrack(selTrack.id)}
                          title="Delete"
                        >
                          {t('screen.text-multimodal.delete')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="hint">{t('screen.video.noTrackSelection')}</p>
                  )}

                  {pendingCount > 0 && (
                    <div className="actions">
                      <button type="button" className="primary" disabled={!store.editable()} onClick={store.acceptAll}>
                        {fill(t('screen.text-multimodal.acceptAll'), { count: num(pendingCount) })}
                      </button>
                    </div>
                  )}

                  <ul className="dock-list">
                    {sortedTracks.map((tr) => {
                      const active = s.selection?.kind === 'track' && s.selection.id === tr.id;
                      const vis = info ? visibleRange(tr, info.frames) : null;
                      return (
                        <li key={tr.id} className="text-list-row video-track-item" data-track-id={tr.id}>
                          <button
                            type="button"
                            className="editor-item"
                            aria-pressed={active}
                            onClick={() => store.selectItem({ kind: 'track', id: tr.id })}
                          >
                            <span className="swatch" style={{ background: trackColor(tr.id) }} aria-hidden="true" />
                            <span className="editor-name">
                              <bdi dir="ltr">#{tr.id}</bdi> <strong>{tr.label}</strong>{' '}
                              <bdi dir="ltr" className="editor-count">
                                {`${tr.keyframes.length}◆ · ${vis ? `${vis.start}–${vis.end}` : '—'}`}
                              </bdi>
                            </span>
                            {tr.review === 'pending' && (
                              <span className="editor-count" title={t('screen.text-multimodal.pendingMark')}>
                                ◌
                              </span>
                            )}
                          </button>
                          <div className="text-row-actions">
                            {selTrack && selTrack.id !== tr.id && (
                              <button
                                type="button"
                                className="video-dense-btn"
                                data-action="merge"
                                disabled={!store.editable()}
                                onClick={() => store.mergeTracksById(selTrack.id, tr.id)}
                                aria-label={fill(t('screen.video.mergeIntoSelected'), { id: String(selTrack.id) })}
                                title={fill(t('screen.video.mergeIntoSelected'), { id: String(selTrack.id) })}
                              >
                                ⇄
                              </button>
                            )}
                            {tr.review === 'pending' && (
                              <button
                                type="button"
                                className="video-dense-btn"
                                disabled={!store.editable()}
                                onClick={() => store.acceptTrack(tr.id)}
                                aria-label={t('screen.text-multimodal.accept')}
                                title={t('screen.text-multimodal.accept')}
                              >
                                ✓
                              </button>
                            )}
                            <button
                              type="button"
                              className="video-dense-btn"
                              disabled={!store.editable()}
                              onClick={() => store.deleteTrack(tr.id)}
                              aria-label={t('screen.text-multimodal.delete')}
                              title={t('screen.text-multimodal.delete')}
                            >
                              ×
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              {sideTab === 'segments' && (
                <div className="text-pane">
                  {selSeg && info ? (
                    <div className="ts-inspector">
                      <h3>{t('screen.video.selectedSegment')}</h3>
                      {selSeg.review === 'pending' && (
                        <p className="hint">
                          {fill(t('screen.video.pendingInfo'), {
                            score: selSeg.score !== undefined ? num(selSeg.score) : '—',
                          })}
                        </p>
                      )}
                      <label className="field">
                        <span>{t('screen.video.label')}</span>
                        <input
                          list="video-label-datalist"
                          value={selSeg.label}
                          maxLength={256}
                          disabled={!store.editable()}
                          onChange={(e) => {
                            if (e.target.value.trim()) store.updateSegment(selSeg.id, { label: e.target.value });
                          }}
                        />
                        <datalist id="video-label-datalist">
                          {s.vocab.segmentLabels.map((lbl) => (
                            <option key={lbl} value={lbl} />
                          ))}
                        </datalist>
                      </label>
                      <div className="ts-time-fields">
                        <label className="field">
                          <span>{t('screen.video.startFrame')}</span>
                          <input
                            type="number"
                            min={0}
                            max={lastFrame}
                            dir="ltr"
                            value={selSeg.start}
                            disabled={!store.editable()}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isInteger(v)) store.updateSegment(selSeg.id, { start: v });
                            }}
                          />
                        </label>
                        <label className="field">
                          <span>{t('screen.video.endFrame')}</span>
                          <input
                            type="number"
                            min={0}
                            max={lastFrame}
                            dir="ltr"
                            value={selSeg.end}
                            disabled={!store.editable()}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isInteger(v)) store.updateSegment(selSeg.id, { end: v });
                            }}
                          />
                        </label>
                      </div>
                      {pts && (
                        <p className="hint">
                          <bdi dir="ltr">
                            {`${timecode(pts[selSeg.start] ?? 0)} → ${timecode(pts[selSeg.end] ?? 0)}`}
                          </bdi>
                        </p>
                      )}
                      <div className="actions">
                        <button
                          type="button"
                          disabled={!store.editable()}
                          onClick={store.setSelectedStartToDisplayed}
                          title="["
                        >
                          {t('screen.video.setStart')}
                        </button>
                        <button
                          type="button"
                          disabled={!store.editable()}
                          onClick={store.setSelectedEndToDisplayed}
                          title="]"
                        >
                          {t('screen.video.setEnd')}
                        </button>
                      </div>
                      <label className="field audio-text">
                        <span>{t('screen.video.note')}</span>
                        <textarea
                          rows={2}
                          value={noteDraft}
                          maxLength={20_000}
                          disabled={!store.editable()}
                          onChange={(e) => setNoteDraft(e.target.value)}
                          onBlur={() => {
                            if (noteDraft !== selSeg.note) store.updateSegment(selSeg.id, { note: noteDraft });
                          }}
                        />
                      </label>
                      <div className="actions">
                        {selSeg.review === 'pending' && (
                          <button
                            type="button"
                            className="primary"
                            disabled={!store.editable()}
                            onClick={() => store.acceptItem('segment', selSeg.id)}
                          >
                            {t('screen.text-multimodal.accept')}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={!store.editable()}
                          onClick={() => store.deleteSegment(selSeg.id)}
                          title="Delete"
                        >
                          {t('screen.text-multimodal.delete')}
                        </button>
                      </div>
                    </div>
                  ) : selEvt && info ? (
                    <div className="ts-inspector">
                      <h3>{t('screen.video.selectedEvent')}</h3>
                      {selEvt.review === 'pending' && (
                        <p className="hint">
                          {fill(t('screen.video.pendingInfo'), {
                            score: selEvt.score !== undefined ? num(selEvt.score) : '—',
                          })}
                        </p>
                      )}
                      <label className="field">
                        <span>{t('screen.video.label')}</span>
                        <input
                          list="video-label-datalist"
                          value={selEvt.label}
                          maxLength={256}
                          disabled={!store.editable()}
                          onChange={(e) => {
                            if (e.target.value.trim()) store.updateEvent(selEvt.id, { label: e.target.value });
                          }}
                        />
                      </label>
                      <label className="field">
                        <span>{t('screen.video.eventFrame')}</span>
                        <input
                          type="number"
                          min={0}
                          max={lastFrame}
                          dir="ltr"
                          value={selEvt.frame}
                          disabled={!store.editable()}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isInteger(v)) store.updateEvent(selEvt.id, { frame: v });
                          }}
                        />
                      </label>
                      {pts && (
                        <p className="hint">
                          <bdi dir="ltr">{timecode(pts[selEvt.frame] ?? 0)}</bdi>
                        </p>
                      )}
                      <label className="field audio-text">
                        <span>{t('screen.video.note')}</span>
                        <textarea
                          rows={2}
                          value={noteDraft}
                          maxLength={20_000}
                          disabled={!store.editable()}
                          onChange={(e) => setNoteDraft(e.target.value)}
                          onBlur={() => {
                            if (noteDraft !== (selEvt.note ?? '')) store.updateEvent(selEvt.id, { note: noteDraft });
                          }}
                        />
                      </label>
                      <div className="actions">
                        {selEvt.review === 'pending' && (
                          <button
                            type="button"
                            className="primary"
                            disabled={!store.editable()}
                            onClick={() => store.acceptItem('event', selEvt.id)}
                          >
                            {t('screen.text-multimodal.accept')}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={!store.editable()}
                          onClick={() => store.deleteEvent(selEvt.id)}
                          title="Delete"
                        >
                          {t('screen.text-multimodal.delete')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="hint">{t('screen.video.noSelection')}</p>
                  )}

                  {pendingCount > 0 && (
                    <div className="actions">
                      <button type="button" className="primary" disabled={!store.editable()} onClick={store.acceptAll}>
                        {fill(t('screen.text-multimodal.acceptAll'), { count: num(pendingCount) })}
                      </button>
                    </div>
                  )}

                  <ul className="dock-list">
                    {sortedItems.map((row) => {
                      if (row.kind === 'segment') {
                        const seg = row.seg;
                        const active = s.selection?.kind === 'segment' && s.selection.id === seg.id;
                        return (
                          <li key={`s:${seg.id}`} className="text-list-row">
                            <button
                              type="button"
                              className="editor-item"
                              aria-pressed={active}
                              onClick={() => {
                                store.selectItem({ kind: 'segment', id: seg.id });
                                store.seekToFrame(seg.start);
                              }}
                            >
                              <span className="swatch" style={{ background: videoLabelColor(seg.label) }} aria-hidden="true" />
                              <span className="editor-name">
                                <strong>{seg.label}</strong>{' '}
                                <bdi dir="ltr" className="editor-count">
                                  {`${seg.start}–${seg.end}`}
                                </bdi>
                              </span>
                              {seg.review === 'pending' && (
                                <span className="editor-count" title={t('screen.text-multimodal.pendingMark')}>
                                  ◌
                                </span>
                              )}
                            </button>
                            <div className="text-row-actions">
                              {seg.review === 'pending' && (
                                <button
                                  type="button"
                                  className="video-dense-btn"
                                  disabled={!store.editable()}
                                  onClick={() => store.acceptItem('segment', seg.id)}
                                  aria-label={t('screen.text-multimodal.accept')}
                                  title={t('screen.text-multimodal.accept')}
                                >
                                  ✓
                                </button>
                              )}
                              <button
                                type="button"
                                className="video-dense-btn"
                                disabled={!store.editable()}
                                onClick={() => store.deleteSegment(seg.id)}
                                aria-label={t('screen.text-multimodal.delete')}
                                title={t('screen.text-multimodal.delete')}
                              >
                                ×
                              </button>
                            </div>
                          </li>
                        );
                      }
                      const evt = row.evt;
                      const active = s.selection?.kind === 'event' && s.selection.id === evt.id;
                      return (
                        <li key={`e:${evt.id}`} className="text-list-row">
                          <button
                            type="button"
                            className="editor-item"
                            aria-pressed={active}
                            onClick={() => {
                              store.selectItem({ kind: 'event', id: evt.id });
                              store.seekToFrame(evt.frame);
                            }}
                          >
                            <span className="swatch" style={{ background: videoLabelColor(evt.label) }} aria-hidden="true" />
                            <span className="editor-name">
                              <strong>{evt.label}</strong>{' '}
                              <bdi dir="ltr" className="editor-count">
                                {`◆ ${evt.frame}`}
                              </bdi>
                            </span>
                            {evt.review === 'pending' && (
                              <span className="editor-count" title={t('screen.text-multimodal.pendingMark')}>
                                ◌
                              </span>
                            )}
                          </button>
                          <div className="text-row-actions">
                            {evt.review === 'pending' && (
                              <button
                                type="button"
                                className="video-dense-btn"
                                disabled={!store.editable()}
                                onClick={() => store.acceptItem('event', evt.id)}
                                aria-label={t('screen.text-multimodal.accept')}
                                title={t('screen.text-multimodal.accept')}
                              >
                                ✓
                              </button>
                            )}
                            <button
                              type="button"
                              className="video-dense-btn"
                              disabled={!store.editable()}
                              onClick={() => store.deleteEvent(evt.id)}
                              aria-label={t('screen.text-multimodal.delete')}
                              title={t('screen.text-multimodal.delete')}
                            >
                              ×
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>

                  {/* Video-level labels */}
                  <h3>{t('screen.video.videoLabels')}</h3>
                  <form
                    className="editor-add"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (newVideoLabel.trim()) store.toggleVideoLabel(newVideoLabel.trim());
                      setNewVideoLabel('');
                    }}
                  >
                    <input
                      value={newVideoLabel}
                      maxLength={256}
                      disabled={!store.editable()}
                      onChange={(e) => setNewVideoLabel(e.target.value)}
                      placeholder={t('screen.video.videoLabelPlaceholder')}
                      aria-label={t('screen.video.videoLabels')}
                    />
                    <button type="submit" disabled={!store.editable() || !newVideoLabel.trim()}>
                      {t('screen.image-2d.addLabel')}
                    </button>
                  </form>
                  <div className="text-rel-chips">
                    {Array.from(new Set([...s.vocab.videoLabels, ...s.videoLabels])).map((lbl) => (
                      <button
                        key={lbl}
                        type="button"
                        className="text-label-chip"
                        aria-pressed={s.videoLabels.includes(lbl)}
                        disabled={!store.editable()}
                        onClick={() => store.toggleVideoLabel(lbl)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {sideTab === 'auto' && (
                <AutoExportPanel s={s} t={t} num={num} pendingCount={pendingCount} slot={slot} />
              )}

              {sideTab === 'files' && <FileList folder={s.folder} index={s.index} t={t} />}
            </aside>
          </div>

          <details className="editor-keys">
            <summary>{t('screen.image-2d.keys')}</summary>
            <ul>
              {SHORTCUT_GROUPS.map((k) => (
                <li key={k}>{t(`screen.video.keys.${k}`)}</li>
              ))}
            </ul>
          </details>
        </>
      )}
    </div>
  );
}
