// Time-series & sensor labeling editor (module `text-multimodal`, slot `time-series`).
// Layout per design report section 6.6: top info bar, toolbar, LTR multi-channel canvas + overview,
// and right side panel (selected region editor, region list, channels/labels/class, hook/export, files).
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { bridge, type TsFolder, type TsRegionKind } from '../../bridge.ts';
import { fill, type Lang, type Translate } from '../../i18n/index.ts';
import TsTimeline, { panTs, zoomTs } from './TsTimeline.tsx';
import * as store from './ts-store.ts';
import {
  fmtTsFull,
  tsLabelColor,
  type TsTimeDisplay,
  type TsTool,
  type TsYScaleMode,
} from './ts-timeline.ts';

const ROW = 32;
const INDEX_COLUMN = '__index__';
const KEYS = ['tools', 'edit', 'labels', 'nav'] as const;

const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    (el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit'].includes((el as HTMLInputElement).type)));

function FileList({ folder, index, t }: { folder: TsFolder; index: number; t: Translate }) {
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

function AutoExportPanel({ s, t, num }: { s: store.TsState; t: Translate; num: (n: number) => string }) {
  const [transport, setTransport] = useState<'http' | 'stdio'>('http');
  const [url, setUrl] = useState('http://127.0.0.1:8765');
  const [script, setScript] = useState('');
  const [python, setPython] = useState('');
  const busy = s.work !== null;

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
            onClick={async () => setScript((await bridge.tslab.pickScript(t('screen.text-multimodal.filter.script'))) ?? script)}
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
            onClick={async () => setPython((await bridge.tslab.pickPython(t('screen.text-multimodal.filter.python'))) ?? python)}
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
            {t('screen.text-multimodal.ts.predict')}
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

      <h3>{t('screen.text-multimodal.exportTitle')}</h3>
      <p className="hint">{t('screen.text-multimodal.ts.exportHint')}</p>
      <div className="actions">
        <button type="button" disabled={busy} onClick={() => void store.exportAll()}>
          {t('screen.text-multimodal.export')}
        </button>
        {s.work === 'export' && (
          <button type="button" onClick={() => void store.cancelWork()}>
            {t('screen.text-multimodal.ts.cancel')}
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
            {fill(t('screen.text-multimodal.ts.exported'), {
              dir: s.exported.dir,
              files: num(s.exported.files),
              regions: num(s.exported.regions),
            })}
          </p>
          {s.exported.pending > 0 && (
            <p>{fill(t('screen.text-multimodal.ts.exportPending'), { count: num(s.exported.pending) })}</p>
          )}
          {s.exported.skipped > 0 && (
            <p>{fill(t('screen.text-multimodal.ts.exportSkipped'), { count: num(s.exported.skipped) })}</p>
          )}
          <button type="button" onClick={() => void bridge.tslab.openOutput()}>
            {t('screen.text-multimodal.openExport')}
          </button>
        </div>
      )}
    </div>
  );
}

type SideTab = 'regions' | 'channels' | 'auto' | 'files';

export default function TsEditor({ t, lang }: { t: Translate; lang: Lang }) {
  const s = useSyncExternalStore(store.subscribe, store.getState);
  const num = useMemo(() => new Intl.NumberFormat(lang, { maximumFractionDigits: 3 }).format, [lang]);

  const [sideTab, setSideTab] = useState<SideTab>('regions');
  const [newLabel, setNewLabel] = useState('');
  const [newClass, setNewClass] = useState('');
  const [noteDraft, setNoteDraft] = useState('');
  const [startDraft, setStartDraft] = useState('');
  const [endDraft, setEndDraft] = useState('');

  const selected = useMemo(() => s.regions.find((r) => r.id === s.selectedId) ?? null, [s.regions, s.selectedId]);

  useEffect(() => {
    setNoteDraft(selected?.note ?? '');
    setStartDraft(selected ? String(selected.start) : '');
    setEndDraft(selected ? String(selected.end) : '');
  }, [selected?.id, selected?.note, selected?.start, selected?.end]);

  const sortedRegions = useMemo(
    () => [...s.regions].sort((a, b) => a.start - b.start || a.end - b.end || a.id.localeCompare(b.id)),
    [s.regions],
  );
  const pendingCount = useMemo(() => s.regions.filter((r) => r.review === 'pending').length, [s.regions]);

  // Global keyboard shortcuts (e.code; disabled in text inputs except Ctrl+S, Ctrl+U, Esc)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const st = store.getState();
      const ctrl = e.ctrlKey || e.metaKey;
      const run = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      if (ctrl && e.code === 'KeyS') return run(() => void store.saveNow());
      if (ctrl && e.code === 'KeyU') return run(() => void store.openFolder());
      if (typing(e.target)) {
        if (e.code === 'Escape') (e.target as HTMLElement).blur();
        return;
      }
      if (e.altKey) return;
      if (ctrl) {
        if (e.code === 'KeyZ') return run(e.shiftKey ? store.redo : store.undo);
        if (e.code === 'KeyY') return run(store.redo);
        return;
      }
      if (/^Digit[1-9]$/.test(e.code)) {
        const lbl = st.vocab.labels[Number(e.code.slice(5)) - 1];
        if (!lbl) return;
        return run(() => {
          store.chooseLabel(lbl);
          if (st.selectedId) store.updateRegion(st.selectedId, { label: lbl });
        });
      }
      if (e.code === 'KeyR') return run(() => store.setTool('segment'));
      if (e.code === 'KeyP') return run(() => store.setTool('point'));
      if (e.code === 'KeyV') return run(() => store.setTool('select'));
      if (e.code === 'KeyS') return run(() => store.splitSelected(st.cursorTime ?? undefined));
      if (e.code === 'Enter') return run(store.acceptSelected);
      if (e.code === 'Delete' || e.code === 'Backspace') return run(store.deleteSelected);
      if (e.code === 'Equal' || e.code === 'NumpadAdd' || e.key === '+') return run(() => zoomTs('in'));
      if (e.code === 'Minus' || e.code === 'NumpadSubtract' || e.key === '-') return run(() => zoomTs('out'));
      if (e.code === 'KeyF') return run(() => zoomTs('fit'));
      if (e.code === 'KeyA' && !e.shiftKey) return run(() => void store.step(-1));
      if (e.code === 'KeyD' && !e.shiftKey) return run(() => void store.step(1));
      if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
        const dir = e.code === 'ArrowRight' ? 1 : -1;
        const sel = store.selectedRegion();
        if (sel && st.timeAxis) {
          const span = Math.max(st.timeAxis.end - st.timeAxis.start, 1);
          const avgStep = st.timeAxis.samples > 1 ? span / (st.timeAxis.samples - 1) : 1;
          const delta = dir * avgStep * (e.shiftKey ? 10 : 1);
          return run(() => {
            if (sel.kind === 'point') {
              store.updateRegion(sel.id, { start: sel.start + delta, end: sel.start + delta });
            } else {
              store.updateRegion(sel.id, { end: sel.end + delta });
            }
          });
        }
        return run(() => panTs(dir * (e.shiftKey ? 0.5 : 0.1)));
      }
      if (e.code === 'Escape') return run(() => store.selectRegion(null));
    };
    addEventListener('keydown', onKeyDown);
    return () => removeEventListener('keydown', onKeyDown);
  }, []);

  const file = s.folder?.files[s.index];
  const axis = s.timeAxis;

  return (
    <div className="text-editor-root ts-editor-root">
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
        {s.warnings && s.warnings.outOfOrder > 0 && (
          <p className="hint" role="status">
            {fill(t('screen.text-multimodal.ts.warn.outOfOrder'), { count: num(s.warnings.outOfOrder) })}
          </p>
        )}
        {s.warnings && s.warnings.naiveIsoUtc > 0 && (
          <p className="hint" role="status">
            {fill(t('screen.text-multimodal.ts.warn.naiveIsoUtc'), { count: num(s.warnings.naiveIsoUtc) })}
          </p>
        )}
        {s.warnings && s.warnings.badLines > 0 && (
          <p className="hint" role="status">
            {fill(t('screen.text-multimodal.ts.warn.badLines'), { count: num(s.warnings.badLines) })}
          </p>
        )}
        {s.warnings && s.warnings.hiddenChannels > 0 && (
          <p className="hint" role="status">
            {fill(t('screen.text-multimodal.ts.warn.hiddenChannels'), { count: num(s.warnings.hiddenChannels) })}
          </p>
        )}
        {s.kept > 0 && <p className="hint">{fill(t('screen.text-multimodal.ts.kept'), { count: num(s.kept) })}</p>}
        {s.folder?.truncated && (
          <p className="hint">{fill(t('screen.text-multimodal.ts.truncated'), { count: num(s.folder.files.length) })}</p>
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
          <p>{t('screen.text-multimodal.ts.empty')}</p>
          <p className="hint">{t('screen.text-multimodal.ts.formatInfo')}</p>
          <button type="button" className="primary" onClick={() => void store.openFolder()} disabled={s.loading}>
            {t('screen.image-2d.openFolder')}
          </button>
        </div>
      ) : (
        <>
          <div className="text-sticky">
            {/* Top bar: file info, summary, time column & timezone selector, save state */}
            <div className="text-bar">
              {file && (
                <bdi dir="ltr" className="editor-file" title={file.rel}>
                  {file.rel}
                </bdi>
              )}
              <span className="text-pos">
                {fill(t('screen.text-multimodal.ts.position'), { current: num(s.index + 1), total: num(s.folder.files.length) })}
              </span>
              {axis && (
                <span className="text-pos">
                  {fill(t('screen.text-multimodal.ts.summary'), {
                    samples: num(axis.samples),
                    channels: num(s.channels.length),
                  })}
                </span>
              )}
              {s.columns.length > 0 && (
                <label className="text-inline">
                  <span>{t('screen.text-multimodal.ts.timeCol')}</span>
                  <select
                    value={axis?.column ?? INDEX_COLUMN}
                    disabled={s.loading || s.format === 'trainset'}
                    onChange={(e) => void store.changeTimeColumn(e.target.value)}
                  >
                    {s.columns.map((col) => (
                      <option key={col} value={col}>
                        {col}
                      </option>
                    ))}
                    <option value={INDEX_COLUMN}>{t('screen.text-multimodal.ts.rowIndex')}</option>
                  </select>
                </label>
              )}
              {axis?.mode === 'epoch_ms' && (
                <label className="text-inline">
                  <span>{t('screen.text-multimodal.ts.timeDisplay')}</span>
                  <select
                    value={s.timeDisplay}
                    onChange={(e) => store.setTimeDisplay(e.target.value as TsTimeDisplay)}
                  >
                    <option value="file">
                      {fill(t('screen.text-multimodal.ts.timeDisplay.file'), { tz: axis.timezone || 'Z' })}
                    </option>
                    <option value="utc">{t('screen.text-multimodal.ts.timeDisplay.utc')}</option>
                    <option value="relative">{t('screen.text-multimodal.ts.timeDisplay.relative')}</option>
                  </select>
                </label>
              )}
              <span role="status" className={s.save === 'error' ? 'editor-save error' : 'editor-save'}>
                {t(`screen.image-2d.save.${s.save}`)}
              </span>
            </div>

            {s.loading && (
              <div className="ts-progress-row">
                <progress
                  value={s.progress?.kind === 'open' && s.progress.total > 0 ? s.progress.done : undefined}
                  max={s.progress?.kind === 'open' && s.progress.total > 0 ? s.progress.total : undefined}
                  aria-label={t('screen.text-multimodal.ts.loading')}
                />
                <button type="button" onClick={() => void store.cancelWork()}>
                  {t('screen.text-multimodal.ts.cancel')}
                </button>
              </div>
            )}

            {/* Main toolbar */}
            <div className="text-bar" role="toolbar" aria-label={t('screen.text-multimodal.ts.toolbar')}>
              <button type="button" onClick={() => void store.openFolder()} disabled={s.loading} title="Ctrl+U">
                {t('screen.image-2d.openFolder')}
              </button>
              <button type="button" onClick={() => void store.step(-1)} disabled={s.index === 0} title="A">
                {t('screen.image-2d.prev')}
              </button>
              <button type="button" onClick={() => void store.step(1)} disabled={s.index >= s.folder.files.length - 1} title="D">
                {t('screen.image-2d.next')}
              </button>
              {(
                [
                  ['segment', 'R'],
                  ['point', 'P'],
                  ['select', 'V'],
                ] as [TsTool, string][]
              ).map(([toolId, key]) => (
                <button
                  key={toolId}
                  type="button"
                  aria-pressed={s.tool === toolId}
                  onClick={() => store.setTool(toolId)}
                  title={key}
                >
                  {t(`screen.text-multimodal.ts.tool.${toolId}`)}
                </button>
              ))}
              <label className="text-inline">
                <span>{t('screen.text-multimodal.ts.yScale')}</span>
                <select value={s.yScaleMode} onChange={(e) => store.setYScaleMode(e.target.value as TsYScaleMode)}>
                  <option value="window">{t('screen.text-multimodal.ts.yScale.window')}</option>
                  <option value="file">{t('screen.text-multimodal.ts.yScale.file')}</option>
                  <option value="locked">{t('screen.text-multimodal.ts.yScale.locked')}</option>
                </select>
              </label>
              <button type="button" onClick={() => zoomTs('in')} disabled={!axis} title="+">
                +
              </button>
              <button type="button" onClick={() => zoomTs('out')} disabled={!axis} title="−">
                −
              </button>
              <button type="button" onClick={() => zoomTs('fit')} disabled={!axis} title="F">
                {t('screen.text-multimodal.ts.fit')}
              </button>
              <button type="button" onClick={store.undo} disabled={!s.undo.length || !!s.readOnly} title="Ctrl+Z">
                {t('screen.image-2d.undo')}
              </button>
              <button type="button" onClick={store.redo} disabled={!s.redo.length || !!s.readOnly} title="Ctrl+Y">
                {t('screen.image-2d.redo')}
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
          </div>

          <div className="ts-workspace">
            <div className="ts-main-col">
              <div className="ts-label-bar" role="group" aria-label={t('screen.text-multimodal.ts.labelsPalette')}>
                <div className="text-rel-chips">
                  {s.vocab.labels.map((lbl, i) => (
                    <button
                      key={lbl}
                      type="button"
                      className="text-label-chip"
                      aria-pressed={s.activeLabel === lbl}
                      onClick={() => {
                        store.chooseLabel(lbl);
                        if (s.selectedId) store.updateRegion(s.selectedId, { label: lbl });
                      }}
                    >
                      <span className="swatch" style={{ background: tsLabelColor(lbl) }} aria-hidden="true" />
                      <span>{lbl}</span>
                      {i < 9 && <kbd>{i + 1}</kbd>}
                    </button>
                  ))}
                </div>
                <form
                  className="editor-add"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (newLabel.trim()) store.chooseLabel(newLabel.trim());
                    setNewLabel('');
                  }}
                >
                  <input
                    value={newLabel}
                    maxLength={256}
                    onChange={(e) => setNewLabel(e.target.value)}
                    placeholder={t('screen.text-multimodal.ts.newLabel')}
                    aria-label={t('screen.text-multimodal.ts.newLabel')}
                  />
                  <button type="submit" disabled={!newLabel.trim()}>
                    {t('screen.image-2d.addLabel')}
                  </button>
                </form>
              </div>
              <TsTimeline t={t} />
              {/* Always keeps its line, so the strips sized to fit above it do not jump when the pointer leaves. */}
              <p className="ts-cursor-bar" role="status">
                {axis && s.cursorTime !== null ? (
                  <bdi dir="ltr">{fmtTsFull(s.cursorTime, axis.mode, s.timeDisplay, axis.start, axis.timezone)}</bdi>
                ) : (
                  ' '
                )}
              </p>
            </div>

            <aside className="dock text-side">
              <div className="text-side-tabs" role="tablist">
                {(
                  [
                    ['regions', fill(t('screen.text-multimodal.ts.tab.regions'), { count: num(s.regions.length) })],
                    ['channels', fill(t('screen.text-multimodal.ts.tab.channels'), { count: num(s.channels.length) })],
                    ['auto', t('screen.text-multimodal.tab.auto')],
                    ['files', fill(t('screen.text-multimodal.tab.files'), { count: num(s.folder.files.length) })],
                  ] as const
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

              {sideTab === 'regions' && (
                <div className="text-pane">
                  {selected && axis ? (
                    <div className="ts-inspector">
                      <h3>{t('screen.text-multimodal.ts.selected')}</h3>
                      {selected.review === 'pending' && (
                        <p className="hint">
                          {fill(t('screen.text-multimodal.ts.pendingInfo'), {
                            score: selected.score !== undefined ? num(selected.score) : '—',
                          })}
                        </p>
                      )}
                      <label className="field">
                        <span>{t('screen.text-multimodal.ts.kind')}</span>
                        <select
                          value={selected.kind}
                          disabled={!store.editable()}
                          onChange={(e) => store.updateRegion(selected.id, { kind: e.target.value as TsRegionKind })}
                        >
                          <option value="segment">{t('screen.text-multimodal.ts.tool.segment')}</option>
                          <option value="point">{t('screen.text-multimodal.ts.tool.point')}</option>
                        </select>
                      </label>
                      <label className="field">
                        <span>{t('screen.text-multimodal.ts.label')}</span>
                        <input
                          list="ts-label-datalist"
                          value={selected.label}
                          maxLength={256}
                          disabled={!store.editable()}
                          onChange={(e) => {
                            if (e.target.value.trim()) store.updateRegion(selected.id, { label: e.target.value });
                          }}
                        />
                        <datalist id="ts-label-datalist">
                          {s.vocab.labels.map((lbl) => (
                            <option key={lbl} value={lbl} />
                          ))}
                        </datalist>
                      </label>
                      <div className="ts-time-fields">
                        <label className="field">
                          <span>{t('screen.text-multimodal.ts.start')}</span>
                          <input
                            type="number"
                            step="any"
                            dir="ltr"
                            value={startDraft}
                            disabled={!store.editable()}
                            onChange={(e) => setStartDraft(e.target.value)}
                            onBlur={() => {
                              const v = Number(startDraft);
                              if (Number.isFinite(v)) store.updateRegion(selected.id, { start: v });
                            }}
                          />
                        </label>
                        {selected.kind === 'segment' && (
                          <label className="field">
                            <span>{t('screen.text-multimodal.ts.end')}</span>
                            <input
                              type="number"
                              step="any"
                              dir="ltr"
                              value={endDraft}
                              disabled={!store.editable()}
                              onChange={(e) => setEndDraft(e.target.value)}
                              onBlur={() => {
                                const v = Number(endDraft);
                                if (Number.isFinite(v)) store.updateRegion(selected.id, { end: v });
                              }}
                            />
                          </label>
                        )}
                      </div>
                      <p className="hint">
                        <bdi dir="ltr">
                          {fmtTsFull(selected.start, axis.mode, s.timeDisplay, axis.start, axis.timezone)}
                          {selected.kind === 'segment'
                            ? ` → ${fmtTsFull(selected.end, axis.mode, s.timeDisplay, axis.start, axis.timezone)}`
                            : ''}
                        </bdi>
                      </p>
                      {s.channels.length > 0 && (
                        <fieldset className="ts-ch-bind">
                          <legend>{t('screen.text-multimodal.ts.boundChannels')}</legend>
                          <div className="ts-ch-chips">
                            {s.channels.slice(0, 64).map((ch) => {
                              const on = selected.channels.includes(ch.name);
                              return (
                                <label key={ch.name} className="check">
                                  <input
                                    type="checkbox"
                                    checked={on}
                                    disabled={!store.editable()}
                                    onChange={() => {
                                      const next = on
                                        ? selected.channels.filter((c) => c !== ch.name)
                                        : [...selected.channels, ch.name];
                                      store.updateRegion(selected.id, { channels: next });
                                    }}
                                  />
                                  <bdi dir="ltr">{ch.name}</bdi>
                                </label>
                              );
                            })}
                          </div>
                        </fieldset>
                      )}
                      <label className="field audio-text">
                        <span>{t('screen.text-multimodal.ts.note')}</span>
                        <textarea
                          rows={2}
                          value={noteDraft}
                          maxLength={20_000}
                          disabled={!store.editable()}
                          onChange={(e) => setNoteDraft(e.target.value)}
                          onBlur={() => {
                            if (noteDraft !== selected.note) store.updateRegion(selected.id, { note: noteDraft });
                          }}
                        />
                      </label>
                      <div className="actions">
                        {selected.review === 'pending' && (
                          <button type="button" className="primary" disabled={!store.editable()} onClick={() => store.acceptRegion(selected.id)}>
                            {t('screen.text-multimodal.accept')}
                          </button>
                        )}
                        {selected.kind === 'segment' && (
                          <button type="button" disabled={!store.editable()} onClick={() => store.splitSelected()} title="S">
                            {t('screen.text-multimodal.ts.split')}
                          </button>
                        )}
                        <button type="button" disabled={!store.editable()} onClick={() => store.deleteRegion(selected.id)} title="Delete">
                          {t('screen.text-multimodal.delete')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="hint">{t('screen.text-multimodal.ts.noSelection')}</p>
                  )}

                  {pendingCount > 0 && (
                    <div className="actions">
                      <button type="button" className="primary" disabled={!store.editable()} onClick={store.acceptAll}>
                        {fill(t('screen.text-multimodal.acceptAll'), { count: num(pendingCount) })}
                      </button>
                    </div>
                  )}

                  <ul className="dock-list">
                    {sortedRegions.map((r) => (
                      <li key={r.id} className="text-list-row">
                        <button
                          type="button"
                          className="editor-item"
                          aria-pressed={r.id === s.selectedId}
                          onClick={() => store.selectRegion(r.id)}
                        >
                          <span className="swatch" style={{ background: tsLabelColor(r.label) }} aria-hidden="true" />
                          <span className="editor-name">
                            <strong>{r.label}</strong>{' '}
                            <span className="editor-count">
                              ({r.kind === 'point' ? t('screen.text-multimodal.ts.tool.point') : t('screen.text-multimodal.ts.tool.segment')})
                            </span>
                          </span>
                          {r.review === 'pending' && (
                            <span className="editor-count" title={t('screen.text-multimodal.pendingMark')}>
                              ◌
                            </span>
                          )}
                        </button>
                        <div className="text-row-actions">
                          {r.review === 'pending' && (
                            <button
                              type="button"
                              disabled={!store.editable()}
                              onClick={() => store.acceptRegion(r.id)}
                              title={t('screen.text-multimodal.accept')}
                            >
                              ✓
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={!store.editable()}
                            onClick={() => store.deleteRegion(r.id)}
                            title={t('screen.text-multimodal.delete')}
                          >
                            ×
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {sideTab === 'channels' && (
                <div className="text-pane">
                  <h3>{t('screen.text-multimodal.ts.seriesClass')}</h3>
                  <form
                    className="editor-add"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (newClass.trim()) store.setSeriesLabel(newClass.trim());
                      setNewClass('');
                    }}
                  >
                    <input
                      value={newClass}
                      maxLength={256}
                      disabled={!store.editable()}
                      onChange={(e) => setNewClass(e.target.value)}
                      placeholder={t('screen.text-multimodal.ts.seriesClassPlaceholder')}
                      aria-label={t('screen.text-multimodal.ts.seriesClass')}
                    />
                    <button type="submit" disabled={!store.editable() || !newClass.trim()}>
                      {t('screen.image-2d.addLabel')}
                    </button>
                  </form>
                  <div className="text-rel-chips">
                    <button
                      type="button"
                      className="text-label-chip"
                      aria-pressed={s.seriesLabel === null}
                      disabled={!store.editable()}
                      onClick={() => store.setSeriesLabel(null)}
                    >
                      {t('screen.text-multimodal.ts.none')}
                    </button>
                    {s.vocab.seriesLabels.map((cls) => (
                      <button
                        key={cls}
                        type="button"
                        className="text-label-chip"
                        aria-pressed={s.seriesLabel === cls}
                        disabled={!store.editable()}
                        onClick={() => store.setSeriesLabel(cls)}
                      >
                        {cls}
                      </button>
                    ))}
                  </div>

                  <h3>{t('screen.text-multimodal.ts.channelsHeading')}</h3>
                  <ul className="dock-list">
                    {s.channels.map((ch) => {
                      const on = s.visibleChannels.includes(ch.name);
                      const locked = s.lockedYRanges[ch.name] ?? [ch.min, ch.max];
                      return (
                        <li key={ch.name} className="ts-ch-item">
                          <label className="check">
                            <input
                              type="checkbox"
                              checked={on}
                              disabled={!on && s.visibleChannels.length >= 64}
                              onChange={() => store.toggleChannel(ch.name)}
                            />
                            <bdi dir="ltr">{ch.name}</bdi>
                          </label>
                          {s.yScaleMode === 'locked' && on && (
                            <div className="ts-lock-inputs">
                              <input
                                type="number"
                                step="any"
                                dir="ltr"
                                aria-label={`${ch.name} min`}
                                defaultValue={locked[0]}
                                onBlur={(e) => store.setLockedYRange(ch.name, Number(e.target.value), locked[1])}
                              />
                              <input
                                type="number"
                                step="any"
                                dir="ltr"
                                aria-label={`${ch.name} max`}
                                defaultValue={locked[1]}
                                onBlur={(e) => store.setLockedYRange(ch.name, locked[0], Number(e.target.value))}
                              />
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              {sideTab === 'auto' && <AutoExportPanel s={s} t={t} num={num} />}

              {sideTab === 'files' && <FileList folder={s.folder} index={s.index} t={t} />}
            </aside>
          </div>

          <details className="editor-keys">
            <summary>{t('screen.image-2d.keys')}</summary>
            <ul>
              {KEYS.map((k) => (
                <li key={k}>{t(`screen.text-multimodal.ts.keys.${k}`)}</li>
              ))}
            </ul>
          </details>
        </>
      )}
    </div>
  );
}
