import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { bridge, type RelationDirection, type TextDirection, type TextExportFormat, type TextFolder } from '../../bridge.ts';
import { fill, type Lang, type Translate } from '../../i18n/index.ts';
import DocumentView, { readDocSelection } from './DocumentView.tsx';
import LabelDialog from './LabelDialog.tsx';
import { labelColor, splitLines } from './offsets.ts';
import * as store from './store.ts';

const ROW = 32;
const EXPORT_FORMATS: TextExportFormat[] = ['doccano', 'labelstudio', 'brat', 'conll2003', 'hf', 'gliner'];
const DIR_ARROW: Record<RelationDirection, string> = { right: '→', left: '←', bi: '↔' };
const KEYS = ['spans', 'relations', 'edit', 'nav'] as const;

const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    (el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit'].includes((el as HTMLInputElement).type)));

// Virtualized file list (handles 100,000 files smoothly, matching audio/Screen.tsx).
function FileList({ folder, index, t }: { folder: TextFolder; index: number; t: Translate }) {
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
                  <span className={file.labeled ? 'editor-mark on' : 'editor-mark'} title={file.labeled ? t('screen.image-2d.labeled') : undefined}>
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

function AutoExportPanel({ s, t, num }: { s: store.State; t: Translate; num: (n: number) => string }) {
  const [transport, setTransport] = useState<'http' | 'stdio'>('http');
  const [url, setUrl] = useState('http://127.0.0.1:8765');
  const [script, setScript] = useState('');
  const [python, setPython] = useState('');
  const [formats, setFormats] = useState<TextExportFormat[]>(EXPORT_FORMATS);
  const busy = s.work !== null;

  const toggleFormat = (fmt: TextExportFormat) => {
    setFormats((prev) => (prev.includes(fmt) ? prev.filter((x) => x !== fmt) : [...prev, fmt]));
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
            onClick={async () => setScript((await bridge.textlab.pickScript(t('screen.text-multimodal.filter.script'))) ?? script)}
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
            onClick={async () => setPython((await bridge.textlab.pickPython(t('screen.text-multimodal.filter.python'))) ?? python)}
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
            {t('screen.text-multimodal.predict')}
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
      <p className="hint">{t('screen.text-multimodal.exportHint')}</p>
      <div className="text-export-formats">
        {EXPORT_FORMATS.map((fmt) => (
          <label key={fmt} className="check">
            <input type="checkbox" checked={formats.includes(fmt)} onChange={() => toggleFormat(fmt)} />
            <span>{t(`screen.text-multimodal.format.${fmt}`)}</span>
          </label>
        ))}
      </div>
      <div className="actions">
        <button type="button" disabled={busy || formats.length === 0} onClick={() => void store.exportAll(formats)}>
          {t('screen.text-multimodal.export')}
        </button>
      </div>
      {s.work === 'export' && <progress aria-label={t('screen.text-multimodal.export')} />}
      {s.exported && (
        <div className="result" role="status">
          <p>
            {fill(t('screen.text-multimodal.exported'), {
              dir: s.exported.dir,
              files: num(s.exported.files),
              spans: num(s.exported.spans),
              relations: num(s.exported.relations),
            })}
          </p>
          {s.exported.pending > 0 && <p>{fill(t('screen.text-multimodal.exportPending'), { count: num(s.exported.pending) })}</p>}
          {s.exported.skipped > 0 && <p>{fill(t('screen.text-multimodal.exportSkipped'), { count: num(s.exported.skipped) })}</p>}
          {s.exported.warnings.overlapsDropped > 0 && (
            <p>{fill(t('screen.text-multimodal.exportOverlaps'), { count: num(s.exported.warnings.overlapsDropped) })}</p>
          )}
          {s.exported.warnings.widenedSpans > 0 && (
            <p>{fill(t('screen.text-multimodal.exportWidened'), { count: num(s.exported.warnings.widenedSpans) })}</p>
          )}
          <button type="button" onClick={() => void bridge.textlab.openOutput()}>
            {t('screen.text-multimodal.openExport')}
          </button>
        </div>
      )}
    </div>
  );
}

type SideTab = 'spans' | 'relations' | 'auto' | 'files';

export default function NerEditor({ t, lang }: { t: Translate; lang: Lang }) {
  const s = useSyncExternalStore(store.subscribe, store.getState);
  const num = useMemo(() => new Intl.NumberFormat(lang, { maximumFractionDigits: 3 }).format, [lang]);
  const docRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [sideTab, setSideTab] = useState<SideTab>('spans');
  const [newSpanLabel, setNewSpanLabel] = useState('');
  const [newRelLabel, setNewRelLabel] = useState('');
  const [spanFilter, setSpanFilter] = useState('');
  const [scrollTarget, setScrollTarget] = useState<{ spanId: string; seq: number } | null>(null);

  // Debounced in-document search (Ctrl+F).
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchRaw, setSearchRaw] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [matchIdx, setMatchIdx] = useState(0);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearchQuery(searchRaw.trim());
      setMatchIdx(0);
    }, 150);
    return () => clearTimeout(timer);
  }, [searchRaw]);

  const lines = useMemo(() => (s.text !== null && s.table ? splitLines(s.text, s.table) : []), [s.text, s.table]);
  const searchMatches = useMemo(() => {
    if (!searchQuery || !s.text) return [];
    const q = searchQuery.toLocaleLowerCase(lang);
    const hits: { lineIndex: number; u16Start: number; u16End: number }[] = [];
    for (const line of lines) {
      const lower = line.text.toLocaleLowerCase(lang);
      let pos = 0;
      while ((pos = lower.indexOf(q, pos)) !== -1) {
        hits.push({ lineIndex: line.index, u16Start: line.u16Start + pos, u16End: line.u16Start + pos + q.length });
        pos += Math.max(1, q.length);
        if (hits.length >= 2000) return hits;
      }
    }
    return hits;
  }, [searchQuery, s.text, lines, lang]);

  const activeMatch = searchMatches.length > 0 ? searchMatches[matchIdx % searchMatches.length] : null;

  const spanMap = useMemo(() => new Map(s.spans.map((sp) => [sp.id, sp])), [s.spans]);
  const sortedSpans = useMemo(
    () => [...s.spans].sort((a, b) => a.start - b.start || a.end - b.end || a.id.localeCompare(b.id)),
    [s.spans],
  );
  const filteredSpans = useMemo(() => {
    const q = spanFilter.trim().toLocaleLowerCase(lang);
    if (!q) return sortedSpans;
    return sortedSpans.filter(
      (sp) => sp.label.toLocaleLowerCase(lang).includes(q) || sp.text.toLocaleLowerCase(lang).includes(q),
    );
  }, [sortedSpans, spanFilter, lang]);

  const pendingCount =
    s.spans.filter((sp) => sp.review === 'pending').length + s.relations.filter((r) => r.review === 'pending').length;

  // Global keyboard shortcuts (e.code; disabled in text inputs except Ctrl+S/U/F and Esc).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const st = store.getState();
      if (st.ask) return; // modal label dialog handles its own keys
      const ctrl = e.ctrlKey || e.metaKey;
      const run = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      if (ctrl && e.code === 'KeyS') return run(() => void store.saveNow());
      if (ctrl && e.code === 'KeyU') return run(() => void store.openFolder());
      if (ctrl && e.code === 'KeyF' && st.folder) {
        return run(() => {
          setSearchOpen(true);
          requestAnimationFrame(() => searchInputRef.current?.focus());
        });
      }
      if (typing(e.target)) {
        if (e.code === 'Escape') {
          (e.target as HTMLElement).blur();
          if (e.target === searchInputRef.current) {
            setSearchOpen(false);
            setSearchRaw('');
          }
        }
        return;
      }
      if (e.altKey) return;
      if (ctrl) {
        if (e.code === 'KeyZ') return run(e.shiftKey ? store.redo : store.undo);
        if (e.code === 'KeyY') return run(store.redo);
        return;
      }
      if (/^Digit[1-9]$/.test(e.code)) {
        const label = st.vocab.spans[Number(e.code.slice(5)) - 1];
        if (!label) return;
        return run(() => {
          store.chooseLabel(label);
          const picked = readDocSelection(docRef.current);
          if (picked) {
            window.getSelection()?.removeAllRanges();
            store.createSpan(picked.start, picked.end, label);
          } else if (st.selectedSpanId) {
            store.relabelSpan(st.selectedSpanId, label);
          }
        });
      }
      if (e.code === 'KeyR') return run(() => store.startRelationMode());
      if (e.code === 'KeyD' && e.shiftKey) return run(() => store.flipRelationDirection());
      if (e.code === 'KeyW') return run(store.toggleWordSnap);
      if (e.code === 'Enter') return run(store.acceptSelected);
      if (e.code === 'Delete' || e.code === 'Backspace') return run(store.deleteSelected);
      if (e.code === 'KeyA' && !e.shiftKey) return run(() => void store.step(-1));
      if (e.code === 'KeyD' && !e.shiftKey) return run(() => void store.step(1));
      if (e.code === 'Escape') {
        return run(() => {
          if (st.relationFromId) store.cancelRelationMode();
          else if (searchOpen) {
            setSearchOpen(false);
            setSearchRaw('');
          } else {
            store.selectSpan(null);
            store.selectRelation(null);
          }
        });
      }
    };
    addEventListener('keydown', onKeyDown);
    return () => removeEventListener('keydown', onKeyDown);
  }, [searchOpen]);

  const file = s.folder?.files[s.index];

  return (
    <div className="text-editor-root">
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
        {s.kept > 0 && <p className="hint">{fill(t('screen.text-multimodal.kept'), { count: num(s.kept) })}</p>}
        {s.folder?.truncated && (
          <p className="hint">{fill(t('screen.text-multimodal.truncated'), { count: num(s.folder.files.length) })}</p>
        )}
        {s.relationFromId && (
          <p className="hint" role="status">
            {t('screen.text-multimodal.linkingHint')}
          </p>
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
          <p>{t('screen.text-multimodal.empty')}</p>
          <p className="hint">{t('screen.text-multimodal.formatInfo')}</p>
          <button type="button" className="primary" onClick={() => void store.openFolder()} disabled={s.loading}>
            {t('screen.image-2d.openFolder')}
          </button>
        </div>
      ) : (
        <>
          <div className="text-sticky">
            <div className="text-bar" role="toolbar" aria-label={t('screen.text-multimodal.toolbar')}>
              {file && (
                <bdi dir="ltr" className="editor-file" title={file.rel}>
                  {file.rel}
                </bdi>
              )}
              <span className="text-pos">
                {fill(t('screen.text-multimodal.position'), { current: num(s.index + 1), total: num(s.folder.files.length) })}
              </span>
              <span role="status" className={s.save === 'error' ? 'editor-save error' : 'editor-save'}>
                {t(`screen.image-2d.save.${s.save}`)}
              </span>
              <button type="button" onClick={() => void store.openFolder()} disabled={s.loading} title="Ctrl+U">
                {t('screen.image-2d.openFolder')}
              </button>
              <button type="button" onClick={() => void store.step(-1)} disabled={s.index === 0} title="A">
                {t('screen.image-2d.prev')}
              </button>
              <button type="button" onClick={() => void store.step(1)} disabled={s.index >= s.folder.files.length - 1} title="D">
                {t('screen.image-2d.next')}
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
              <label className="text-inline">
                <span>{t('screen.text-multimodal.dir')}</span>
                <select
                  value={s.direction}
                  disabled={!store.editable()}
                  onChange={(e) => store.setDirection(e.target.value as TextDirection)}
                >
                  <option value="auto">{t('screen.text-multimodal.dir.auto')}</option>
                  <option value="ltr">{t('screen.text-multimodal.dir.ltr')}</option>
                  <option value="rtl">{t('screen.text-multimodal.dir.rtl')}</option>
                </select>
              </label>
              <button
                type="button"
                aria-pressed={s.wordSnap}
                onClick={store.toggleWordSnap}
                title="W"
              >
                {t('screen.text-multimodal.wordSnap')}
              </button>
              <button
                type="button"
                aria-pressed={searchOpen}
                onClick={() => {
                  const next = !searchOpen;
                  setSearchOpen(next);
                  if (next) requestAnimationFrame(() => searchInputRef.current?.focus());
                  else setSearchRaw('');
                }}
                title="Ctrl+F"
              >
                {t('screen.text-multimodal.find')}
              </button>
            </div>

            {searchOpen && (
              <div className="text-find-bar">
                <input
                  ref={searchInputRef}
                  type="search"
                  value={searchRaw}
                  onChange={(e) => setSearchRaw(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && searchMatches.length > 0) {
                      e.preventDefault();
                      setMatchIdx((i) => (i + (e.shiftKey ? -1 : 1) + searchMatches.length) % searchMatches.length);
                    }
                  }}
                  placeholder={t('screen.text-multimodal.findPlaceholder')}
                  aria-label={t('screen.text-multimodal.find')}
                />
                <span className="hint">
                  {searchQuery
                    ? fill(t('screen.text-multimodal.findCount'), {
                        current: num(searchMatches.length ? (matchIdx % searchMatches.length) + 1 : 0),
                        total: num(searchMatches.length),
                      })
                    : ''}
                </span>
                <button
                  type="button"
                  disabled={searchMatches.length === 0}
                  onClick={() => setMatchIdx((i) => (i - 1 + searchMatches.length) % searchMatches.length)}
                >
                  {t('screen.image-2d.prev')}
                </button>
                <button
                  type="button"
                  disabled={searchMatches.length === 0}
                  onClick={() => setMatchIdx((i) => (i + 1) % searchMatches.length)}
                >
                  {t('screen.image-2d.next')}
                </button>
              </div>
            )}

            <div className="text-label-strip" aria-label={t('screen.image-2d.labels')}>
              {s.vocab.spans.map((label, i) => (
                <button
                  key={label}
                  type="button"
                  className="text-label-chip"
                  aria-pressed={s.activeLabel === label}
                  onClick={() => {
                    store.chooseLabel(label);
                    if (s.selectedSpanId) store.relabelSpan(s.selectedSpanId, label);
                  }}
                >
                  <span className="swatch" style={{ background: labelColor(label) }} aria-hidden="true" />
                  <span>{label}</span>
                  {i < 9 && <kbd>{i + 1}</kbd>}
                </button>
              ))}
              <form
                className="text-inline-add"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (newSpanLabel.trim()) store.chooseLabel(newSpanLabel.trim());
                  setNewSpanLabel('');
                }}
              >
                <input
                  value={newSpanLabel}
                  maxLength={256}
                  onChange={(e) => setNewSpanLabel(e.target.value)}
                  placeholder={t('screen.text-multimodal.newLabel')}
                  aria-label={t('screen.text-multimodal.newLabel')}
                />
                <button type="submit" disabled={!newSpanLabel.trim()}>
                  {t('screen.image-2d.addLabel')}
                </button>
              </form>
              <button
                type="button"
                className="text-rel-btn"
                aria-pressed={s.relationFromId !== null}
                disabled={!store.editable() || (!s.selectedSpanId && !s.relationFromId)}
                onClick={() => store.startRelationMode()}
                title="R"
              >
                {t('screen.text-multimodal.linkRelation')} <kbd>R</kbd>
              </button>
            </div>
          </div>

          <div className="text-workspace">
            <DocumentView t={t} docRef={docRef} searchMatch={activeMatch} scrollTarget={scrollTarget} />

            <aside className="dock text-side">
              <div className="text-side-tabs" role="tablist">
                {(
                  [
                    ['spans', fill(t('screen.text-multimodal.tab.spans'), { count: num(s.spans.length) })],
                    ['relations', fill(t('screen.text-multimodal.tab.relations'), { count: num(s.relations.length) })],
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

              {sideTab === 'spans' && (
                <div className="text-pane">
                  <input
                    type="search"
                    className="dock-search"
                    value={spanFilter}
                    onChange={(e) => setSpanFilter(e.target.value)}
                    placeholder={t('screen.text-multimodal.filterSpans')}
                    aria-label={t('screen.text-multimodal.filterSpans')}
                  />
                  {pendingCount > 0 && (
                    <div className="actions">
                      <button type="button" className="primary" disabled={!store.editable()} onClick={store.acceptAll}>
                        {fill(t('screen.text-multimodal.acceptAll'), { count: num(pendingCount) })}
                      </button>
                    </div>
                  )}
                  {filteredSpans.length === 0 ? (
                    <p className="hint">{t('screen.text-multimodal.noSpans')}</p>
                  ) : (
                    <ul className="dock-list">
                      {filteredSpans.map((sp) => (
                        <li key={sp.id} className="text-list-row">
                          <button
                            type="button"
                            className="editor-item"
                            aria-pressed={sp.id === s.selectedSpanId}
                            onClick={() => {
                              store.selectSpan(sp.id);
                              setScrollTarget((prev) => ({ spanId: sp.id, seq: (prev?.seq ?? 0) + 1 }));
                            }}
                            onMouseEnter={() => store.setHoveredSpan(sp.id)}
                            onMouseLeave={() => store.setHoveredSpan(null)}
                          >
                            <span className="swatch" style={{ background: labelColor(sp.label) }} aria-hidden="true" />
                            <span className="editor-name">
                              <strong>{sp.label}</strong> <bdi dir="auto">{sp.text}</bdi>
                            </span>
                            <bdi dir="ltr" className="editor-count">
                              {sp.start}–{sp.end}
                            </bdi>
                            {sp.review === 'pending' && (
                              <span className="editor-count" title={t('screen.text-multimodal.pendingMark')}>
                                ◌
                              </span>
                            )}
                          </button>
                          <div className="text-row-actions">
                            {sp.review === 'pending' && (
                              <button
                                type="button"
                                disabled={!store.editable()}
                                onClick={() => store.acceptSpan(sp.id)}
                                title={t('screen.text-multimodal.accept')}
                              >
                                ✓
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={!store.editable()}
                              onClick={() => store.deleteSpan(sp.id)}
                              title={t('screen.text-multimodal.delete')}
                            >
                              ×
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {sideTab === 'relations' && (
                <div className="text-pane">
                  <form
                    className="editor-add"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (newRelLabel.trim()) store.chooseRelLabel(newRelLabel.trim());
                      setNewRelLabel('');
                    }}
                  >
                    <input
                      value={newRelLabel}
                      maxLength={256}
                      onChange={(e) => setNewRelLabel(e.target.value)}
                      placeholder={t('screen.text-multimodal.newRelLabel')}
                      aria-label={t('screen.text-multimodal.newRelLabel')}
                    />
                    <button type="submit" disabled={!newRelLabel.trim()}>
                      {t('screen.image-2d.addLabel')}
                    </button>
                  </form>
                  {s.vocab.relations.length > 0 && (
                    <div className="text-rel-chips">
                      {s.vocab.relations.map((lbl) => (
                        <button
                          key={lbl}
                          type="button"
                          className="text-label-chip"
                          aria-pressed={s.activeRelLabel === lbl}
                          onClick={() => store.chooseRelLabel(lbl)}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  )}
                  {s.relations.length === 0 ? (
                    <p className="hint">{t('screen.text-multimodal.noRelations')}</p>
                  ) : (
                    <ul className="dock-list">
                      {s.relations.map((rel) => {
                        const fromSpan = spanMap.get(rel.from);
                        const toSpan = spanMap.get(rel.to);
                        return (
                          <li key={rel.id} className="text-rel-item">
                            <button
                              type="button"
                              className="editor-item"
                              aria-pressed={rel.id === s.selectedRelId}
                              onClick={() => store.selectRelation(rel.id)}
                            >
                              <span className="editor-name">
                                <bdi dir="auto">{fromSpan?.text ?? rel.from}</bdi>{' '}
                                <bdi dir="ltr">{DIR_ARROW[rel.direction]}</bdi>{' '}
                                <bdi dir="auto">{toSpan?.text ?? rel.to}</bdi>
                              </span>
                              {rel.review === 'pending' && (
                                <span className="editor-count" title={t('screen.text-multimodal.pendingMark')}>
                                  ◌
                                </span>
                              )}
                            </button>
                            <div className="text-rel-controls">
                              <select
                                value={rel.label}
                                disabled={!store.editable()}
                                aria-label={t('screen.text-multimodal.relLabel')}
                                onChange={(e) => store.relabelRelation(rel.id, e.target.value)}
                              >
                                {[...new Set([...s.vocab.relations, rel.label])].map((lbl) => (
                                  <option key={lbl} value={lbl}>
                                    {lbl}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                disabled={!store.editable()}
                                onClick={() => store.flipRelationDirection(rel.id)}
                                title={t('screen.text-multimodal.flipDir')}
                              >
                                {DIR_ARROW[rel.direction]}
                              </button>
                              {rel.review === 'pending' && (
                                <button
                                  type="button"
                                  disabled={!store.editable()}
                                  onClick={() => store.acceptRelation(rel.id)}
                                  title={t('screen.text-multimodal.accept')}
                                >
                                  ✓
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={!store.editable()}
                                onClick={() => store.deleteRelation(rel.id)}
                                title={t('screen.text-multimodal.delete')}
                              >
                                ×
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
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
                <li key={k}>{t(`screen.text-multimodal.keys.${k}`)}</li>
              ))}
            </ul>
          </details>
        </>
      )}

      <LabelDialog t={t} lang={lang} />
    </div>
  );
}
