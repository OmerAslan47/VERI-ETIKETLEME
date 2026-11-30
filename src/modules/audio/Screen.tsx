import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { bridge, type AudioFolder, type AudioLane, type AudioRegion } from '../../bridge.ts';
import { fill, moduleKey, type Translate } from '../../i18n/index.ts';
import type { ScreenProps } from '../../screens.ts';
import manifest from './index.ts';
import * as store from './store.ts';
import Timeline, { labelColor, zoom } from './Timeline.tsx';
import { fmtTime } from './timeline.ts';

// Suggestions only; any value can be typed. Emotions: emotion2vec's nine classes. Tags: common paralinguistic events.
const EMOTIONS = ['angry', 'disgusted', 'fearful', 'happy', 'neutral', 'other', 'sad', 'surprised', 'unknown'];
const TAGS = ['laughter', 'breath', 'cough', 'sigh', 'whisper', 'shout', 'crying', 'filler', 'hesitation', 'rising', 'falling', 'overlap'];
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const ROW = 32; // px, one row of the file list
const KEYS = ['play', 'edit', 'labels', 'nav'] as const;
// The limits a save checks (electron/audio-labels.js): a longer value would make every save of the file fail.
const MAX_NAME = 256;
const MAX_TEXT = 20_000;
const MAX_TAGS = 32;
const splitTags = (text: string) => [...new Set(text.split(/[,،、]/).map((x) => x.trim().slice(0, MAX_NAME).trim()).filter(Boolean))].slice(0, MAX_TAGS);
const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));

// The file list renders only the rows in view, so a folder with 100 000 files stays quick.
function FileList({ folder, index, t }: { folder: AudioFolder; index: number; t: Translate }) {
  const ref = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [top, setTop] = useState(0);
  const rows = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    return q ? folder.files.flatMap((f, i) => (f.name.toLocaleLowerCase().includes(q) ? [i] : [])) : null;
  }, [folder, query]);
  const count = rows ? rows.length : folder.files.length;
  useEffect(() => {
    const el = ref.current!;
    const y = (rows ? rows.indexOf(index) : index) * ROW;
    if (y >= 0 && (y < el.scrollTop || y + ROW > el.scrollTop + el.clientHeight)) el.scrollTop = y - el.clientHeight / 2 + ROW / 2;
  }, [index, rows]);
  const first = Math.max(0, Math.floor(top / ROW) - 10);
  const last = Math.min(count, first + 40);
  return (
    <>
      <input type="search" className="dock-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('screen.image-2d.search')} aria-label={t('screen.image-2d.search')} />
      <div ref={ref} className="editor-files audio-files" onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
        {count === 0 && <p className="hint">{t('screen.image-2d.noMatch')}</p>}
        <ul style={{ height: count * ROW }}>
          {Array.from({ length: Math.max(0, last - first) }, (_, k) => {
            const i = rows ? rows[first + k] : first + k;
            const file = folder.files[i];
            return (
              <li key={i} style={{ top: (first + k) * ROW, height: ROW }}>
                <button type="button" className="editor-item" aria-current={i === index ? 'true' : undefined} onClick={() => void store.openAt(i)} title={file.name}>
                  <span className={file.labeled ? 'editor-mark on' : 'editor-mark'} title={file.labeled ? t('screen.image-2d.labeled') : undefined}>
                    {file.labeled ? '✓' : ''}
                  </span>
                  <bdi dir="ltr" className="editor-name">{file.name}</bdi>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </>
  );
}

// A text field that commits when it loses focus or on Enter (single line), so typing is one undo step.
function Commit({ value, onCommit, multiline, ...rest }: { value: string; onCommit: (v: string) => void; multiline?: boolean } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value'>) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const done = () => text !== value && onCommit(text);
  if (multiline)
    return <textarea id={rest.id} dir="auto" rows={3} value={text} maxLength={rest.maxLength} onChange={(e) => setText(e.target.value)} onBlur={done} aria-label={rest['aria-label']} disabled={rest.disabled} />;
  return <input {...rest} value={text} onChange={(e) => setText(e.target.value)} onBlur={done} onKeyDown={(e) => e.key === 'Enter' && done()} />;
}

function RegionEditor({ r, s, t, num }: { r: AudioRegion; s: store.State; t: Translate; num: (n: number) => string }) {
  const disabled = !store.editable();
  const palette = s.vocab[r.lane];
  const time = (v: string) => Number(v.replace(',', '.'));
  return (
    <div className="audio-form">
      <div className="audio-row">
        <label className="field">
          <span>{t('screen.audio.lane')}</span>
          <select value={r.lane} disabled={disabled} onChange={(e) => store.updateRegion(r.id, { lane: e.target.value as AudioLane })}>
            <option value="speech">{t('screen.audio.lane.speech')}</option>
            <option value="event">{t('screen.audio.lane.event')}</option>
          </select>
        </label>
        <label className="field">
          <span>{t('screen.audio.label')}</span>
          <select value={r.label} disabled={disabled} onChange={(e) => store.relabelSelected(e.target.value)}>
            {[...new Set([...palette, r.label])].map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <label className="field">
          <span>{t('screen.audio.start')}</span>
          <Commit dir="ltr" inputMode="decimal" value={r.start.toFixed(3)} disabled={disabled} onCommit={(v) => Number.isFinite(time(v)) && store.updateRegion(r.id, { start: time(v) })} />
        </label>
        <label className="field">
          <span>{t('screen.audio.end')}</span>
          <Commit dir="ltr" inputMode="decimal" value={r.end.toFixed(3)} disabled={disabled} onCommit={(v) => Number.isFinite(time(v)) && store.updateRegion(r.id, { end: time(v) })} />
        </label>
      </div>
      {r.lane === 'speech' && (
        <>
          <label className="field audio-text">
            <span>{t('screen.audio.text')}</span>
            <Commit id="audio-text" multiline maxLength={MAX_TEXT} value={r.text} disabled={disabled} aria-label={t('screen.audio.text')} onCommit={(text) => store.updateRegion(r.id, { text })} />
          </label>
          <div className="audio-row">
            <label className="field">
              <span>{t('screen.audio.emotion')}</span>
              <Commit list="audio-emotions" maxLength={MAX_NAME} value={r.emotion} disabled={disabled} onCommit={(v) => {
                store.addVocab('emotion', [v.trim()]);
                store.updateRegion(r.id, { emotion: v.trim() });
              }} />
            </label>
            <label className="field audio-grow">
              <span>{t('screen.audio.tags')}</span>
              <Commit list="audio-tags" value={r.tags.join(', ')} disabled={disabled} onCommit={(v) => {
                store.addVocab('tags', splitTags(v));
                store.updateRegion(r.id, { tags: splitTags(v) });
              }} />
            </label>
          </div>
        </>
      )}
      {r.review === 'pending' && <p className="hint">{fill(t('screen.audio.pending'), { score: r.score === undefined ? '–' : num(r.score) })}</p>}
      <div className="actions">
        {r.review === 'pending' && <button type="button" className="primary" disabled={disabled} onClick={() => store.accept(r.id)}>{t('screen.audio.accept')}</button>}
        <button type="button" onClick={() => store.playRange(r.start, r.end)}>{t('screen.audio.playRegion')}</button>
        <button type="button" disabled={disabled} onClick={store.splitAtPlayhead}>{t('screen.audio.split')}</button>
        <button type="button" disabled={disabled} onClick={store.deleteSelected}>{t('screen.audio.delete')}</button>
      </div>
    </div>
  );
}

function Labels({ s, t, num }: { s: store.State; t: Translate; num: (n: number) => string }) {
  const [names, setNames] = useState({ speech: '', event: '' });
  const [rename, setRename] = useState('');
  const counts = new Map<string, number>();
  for (const r of s.regions) counts.set(`${r.lane}/${r.label}`, (counts.get(`${r.lane}/${r.label}`) ?? 0) + 1);
  const ordered = [...s.vocab.speech.map((label) => ({ lane: 'speech' as const, label })), ...s.vocab.event.map((label) => ({ lane: 'event' as const, label }))];
  return (
    <>
      {(['speech', 'event'] as const).map((lane) => (
        <div key={lane} className="audio-group">
          <h3>{t(lane === 'speech' ? 'screen.audio.speakers' : 'screen.audio.events')}</h3>
          <ul className="dock-list">
            {s.vocab[lane].map((label) => {
              const i = ordered.findIndex((o) => o.lane === lane && o.label === label);
              return (
                <li key={label}>
                  <button type="button" className="editor-item" aria-pressed={s.active?.lane === lane && s.active.label === label} onClick={() => store.chooseLabel(lane, label)}>
                    <span className="swatch" style={{ background: labelColor(label) }} aria-hidden="true" />
                    <span className="editor-name">{label}</span>
                    {counts.get(`${lane}/${label}`) ? <span className="editor-count">{num(counts.get(`${lane}/${label}`)!)}</span> : null}
                    {i < 9 && <kbd>{i + 1}</kbd>}
                  </button>
                </li>
              );
            })}
          </ul>
          <form className="editor-add" onSubmit={(e) => {
            e.preventDefault();
            if (names[lane].trim()) store.chooseLabel(lane, names[lane].trim());
            setNames({ ...names, [lane]: '' });
          }}>
            <input value={names[lane]} maxLength={256} onChange={(e) => setNames({ ...names, [lane]: e.target.value })}
              placeholder={t(lane === 'speech' ? 'screen.audio.newSpeaker' : 'screen.audio.newEvent')} aria-label={t(lane === 'speech' ? 'screen.audio.newSpeaker' : 'screen.audio.newEvent')} />
            <button type="submit" disabled={!names[lane].trim()}>{t('screen.image-2d.addLabel')}</button>
          </form>
        </div>
      ))}
      {s.active && (
        <form className="editor-add" onSubmit={(e) => {
          e.preventDefault();
          store.renameLabel(s.active!.lane, s.active!.label, rename);
          setRename('');
        }}>
          <input value={rename} maxLength={256} onChange={(e) => setRename(e.target.value)} placeholder={s.active.label} aria-label={t('screen.audio.renameHint')} title={t('screen.audio.renameHint')} />
          <button type="submit" disabled={!rename.trim() || !store.editable()}>{t('screen.audio.rename')}</button>
        </form>
      )}
    </>
  );
}

function Auto({ s, t }: { s: store.State; t: Translate }) {
  const [noise, setNoise] = useState(-35);
  const [minSilence, setMinSilence] = useState(0.5);
  const [transport, setTransport] = useState<'http' | 'stdio'>('http');
  const [url, setUrl] = useState('http://127.0.0.1:8765');
  const [script, setScript] = useState('');
  const [python, setPython] = useState('');
  const busy = s.work !== null;
  return (
    <>
      <div className="audio-row">
        <label className="field">
          <span>{t('screen.audio.noise')}</span>
          <input type="number" dir="ltr" min={-90} max={-10} step={1} value={noise} onChange={(e) => setNoise(Number(e.target.value))} />
        </label>
        <label className="field">
          <span>{t('screen.audio.minSilence')}</span>
          <input type="number" dir="ltr" min={0.05} max={10} step={0.05} value={minSilence} onChange={(e) => setMinSilence(Number(e.target.value))} />
        </label>
      </div>
      <button type="button" disabled={busy || !store.editable()} onClick={() => void store.segment(noise, minSilence)}>{t('screen.audio.segment')}</button>

      <h3>{t('screen.audio.hook')}</h3>
      <label className="field">
        <span>{t('screen.audio.transport')}</span>
        <select value={transport} onChange={(e) => setTransport(e.target.value as 'http' | 'stdio')}>
          <option value="http">{t('screen.audio.transport.http')}</option>
          <option value="stdio">{t('screen.audio.transport.stdio')}</option>
        </select>
      </label>
      {transport === 'http' ? (
        <label className="field">
          <span>{t('screen.audio.url')}</span>
          <input dir="ltr" className="url-input" value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
      ) : (
        <div className="actions">
          <button type="button" disabled={busy} onClick={async () => setScript((await bridge.pickAudioHookScript(t('screen.audio.filter.script'))) ?? script)}>{t('screen.audio.pickScript')}</button>
          {script && <bdi dir="ltr" className="path">{script}</bdi>}
          <button type="button" disabled={busy} onClick={async () => setPython((await bridge.pickAudioHookPython(t('screen.audio.filter.python'))) ?? python)}>{t('screen.audio.pickPython')}</button>
          {python && <bdi dir="ltr" className="path">{python}</bdi>}
        </div>
      )}
      <div className="actions">
        <button type="button" disabled={busy || (transport === 'stdio' && !script)} onClick={() => void store.connectHook(transport === 'http' ? { transport, url } : { transport })}>{t('screen.audio.connect')}</button>
        {s.hook && <button type="button" disabled={busy} onClick={() => void store.disconnectHook()}>{t('screen.audio.disconnect')}</button>}
        {s.hook && <button type="button" className="primary" disabled={busy || !store.editable()} onClick={() => void store.predict()}>{t('screen.audio.predict')}</button>}
      </div>
      {s.work === 'connect' || s.work === 'predict' ? <progress aria-label={t('screen.audio.hook')} /> : null}
      {s.hook && (
        <p className="hint" role="status">
          {fill(t('screen.audio.connected'), { model: s.hook.modelId, version: s.hook.modelVersion, tasks: s.hook.tasks.map((x) => t(moduleKey('audio', `slot.${x}`))).join(', ') })}
        </p>
      )}
    </>
  );
}

// Audio labeling: transcription, speakers, sound events, the acoustic scene and paralinguistic tags on one timeline.
// One label file per audio file (<name>.json); exports to Label Studio, RTTM, NeMo, DCASE, WebVTT, Audacity and CSV.
export default function Screen({ t, lang }: ScreenProps) {
  const s = useSyncExternalStore(store.subscribe, store.getState);
  const num = new Intl.NumberFormat(lang, { maximumFractionDigits: 3 }).format;
  const [maxHz, setMaxHz] = useState<number | null>(() => {
    const v = localStorage.getItem('audio.spectrum');
    return v === null || v === 'off' ? null : Number(v);
  });
  const [speed, setSpeed] = useState(1);
  const [rewind, setRewind] = useState(store.getRewind());
  const [clock, setClock] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [playError, setPlayError] = useState(false);
  const file = s.folder?.files[s.index];
  const selected = store.selectedRegion();
  const sorted = useMemo(() => [...s.regions].sort((a, b) => a.start - b.start || a.end - b.end), [s.regions]);
  const pending = s.regions.filter((r) => r.review === 'pending').length;

  // The player's state for the toolbar; leaving the screen stops the sound.
  useEffect(() => {
    const p = store.player;
    const update = () => {
      setClock(p.currentTime);
      setPlaying(!p.paused);
    };
    const events = ['timeupdate', 'play', 'pause', 'seeked', 'loadedmetadata'];
    events.forEach((name) => p.addEventListener(name, update));
    const onError = () => setPlayError(!!p.getAttribute('src'));
    const onLoad = () => setPlayError(false);
    p.addEventListener('error', onError);
    p.addEventListener('loadstart', onLoad);
    return () => {
      events.forEach((name) => p.removeEventListener(name, update));
      p.removeEventListener('error', onError);
      p.removeEventListener('loadstart', onLoad);
      p.pause();
    };
  }, []);
  useEffect(() => {
    store.player.playbackRate = speed;
  }, [speed, s.media]);

  // Keys: everywhere Ctrl+S, Ctrl+U and Ctrl+Enter (play while typing); the rest only outside text fields.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const st = store.getState();
      const ctrl = e.ctrlKey || e.metaKey;
      const key = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      if (ctrl && e.code === 'KeyS') return key(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); // commits a field being typed in
        void store.saveNow();
      });
      if (ctrl && e.code === 'KeyU') return key(() => void store.openFolder());
      if (ctrl && e.code === 'Enter') return key(store.togglePlay);
      if (typing(e.target)) {
        if (e.key === 'Escape') (e.target as HTMLElement).blur();
        return;
      }
      if (e.altKey) return;
      const ordered = [...st.vocab.speech.map((label) => ({ lane: 'speech' as const, label })), ...st.vocab.event.map((label) => ({ lane: 'event' as const, label }))];
      if (ctrl) {
        if (e.code === 'KeyZ') return key(e.shiftKey ? store.redo : store.undo);
        if (e.code === 'KeyY') return key(store.redo);
        return;
      }
      if (e.code === 'Space') return key(e.shiftKey ? store.playSelected : store.togglePlay);
      if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') return key(() => store.seek(store.player.currentTime + (e.code === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 5 : 1)));
      if (/^Digit[1-9]$/.test(e.code)) {
        const pick = ordered[Number(e.code.slice(5)) - 1];
        if (!pick) return;
        return key(() => {
          store.chooseLabel(pick.lane, pick.label);
          const r = store.selectedRegion();
          if (r && (r.lane !== pick.lane || r.label !== pick.label)) store.updateRegion(r.id, { lane: pick.lane, label: pick.label });
        });
      }
      if (e.code === 'KeyS') return key(store.splitAtPlayhead);
      if (e.code === 'Delete' || e.code === 'Backspace') return key(store.deleteSelected);
      if (e.code === 'KeyA') return key(() => void store.step(-1));
      if (e.code === 'KeyD') return key(() => void store.step(1));
      if (e.code === 'Equal' || e.code === 'NumpadAdd') return key(() => zoom('in'));
      if (e.code === 'Minus' || e.code === 'NumpadSubtract') return key(() => zoom('out'));
      if (e.code === 'KeyF') return key(() => zoom('fit'));
      if (e.code === 'Enter' && store.selectedRegion()?.lane === 'speech') return key(() => document.getElementById('audio-text')?.focus());
      if (e.code === 'Escape') return key(() => store.select(null));
    };
    addEventListener('keydown', onKeyDown);
    return () => removeEventListener('keydown', onKeyDown);
  }, []);

  const setSpectrum = (v: string) => {
    localStorage.setItem('audio.spectrum', v);
    setMaxHz(v === 'off' ? null : Number(v));
  };

  return (
    <article className="editor-screen audio-screen">
      <header className="editor-head">
        <h1>
          <span aria-hidden="true">{manifest.icon}</span> {t(moduleKey(manifest.id, 'title'))}
        </h1>
        {file && <bdi dir="ltr" className="editor-file" title={file.name}>{file.name}</bdi>}
        {s.folder && <span>{fill(t('screen.audio.position'), { current: num(s.index + 1), total: num(s.folder.files.length) })}</span>}
        {s.folder && (
          <span role="status" className={s.save === 'error' ? 'editor-save error' : 'editor-save'}>
            {t(`screen.image-2d.save.${s.save}`)}
          </span>
        )}
      </header>

      <div className="editor-notices">
        {s.error && (
          <p className="hint error" role="alert">
            {t(s.error)}
            {s.errorDetail && <> <bdi dir="auto">{s.errorDetail}</bdi></>}
            {s.save === 'error' && <> <button type="button" onClick={() => void store.reload()}>{t('screen.image-2d.reload')}</button></>}
          </p>
        )}
        {s.readOnly && s.readOnly !== s.error && (
          <p className="hint"><strong>{t('screen.image-2d.readOnly')}:</strong> {t(s.readOnly)}</p>
        )}
        {playError && s.media && <p className="hint">{t('screen.audio.playError')}</p>}
        {s.kept > 0 && <p className="hint">{fill(t('screen.audio.kept'), { count: num(s.kept) })}</p>}
        {s.folder?.truncated && <p className="hint">{fill(t('screen.audio.truncated'), { count: num(s.folder.files.length) })}</p>}
        {s.notice && <p className="hint" role="status">{fill(t(s.notice.key), Object.fromEntries(Object.entries(s.notice.values).map(([k, v]) => [k, typeof v === 'number' ? num(v) : v])))}</p>}
      </div>

      {!s.folder ? (
        <div className="editor-empty">
          <p>{t('screen.audio.empty')}</p>
          <p className="hint">{t('screen.audio.format')}</p>
          <button type="button" className="primary" onClick={() => void store.openFolder()} disabled={s.loading}>{t('screen.image-2d.openFolder')}</button>
        </div>
      ) : (
        <>
          <div className="audio-bar" role="toolbar" aria-label={t('screen.audio.toolbar')}>
            <button type="button" onClick={() => void store.openFolder()} disabled={s.loading}>{t('screen.image-2d.openFolder')}</button>
            <button type="button" onClick={() => void store.step(-1)} disabled={s.index === 0}>{t('screen.image-2d.prev')}</button>
            <button type="button" onClick={() => void store.step(1)} disabled={s.index >= s.folder.files.length - 1}>{t('screen.image-2d.next')}</button>
            <button type="button" className="primary" onClick={store.togglePlay} disabled={!s.media}>{t(playing ? 'screen.audio.pause' : 'screen.audio.play')}</button>
            <bdi dir="ltr" className="audio-clock">{fmtTime(clock)} / {fmtTime(s.media?.durationSec ?? 0)}</bdi>
            <label className="audio-inline">
              <span>{t('screen.audio.speed')}</span>
              <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
                {SPEEDS.map((v) => <option key={v} value={v}>{num(v)}×</option>)}
              </select>
            </label>
            <label className="audio-inline">
              <span>{t('screen.audio.rewind')}</span>
              <select value={rewind} onChange={(e) => {
                store.setRewind(Number(e.target.value));
                setRewind(Number(e.target.value));
              }}>
                {[0, 1, 2, 3].map((v) => <option key={v} value={v}>{v ? `${num(v)} s` : t('screen.audio.rewindOff')}</option>)}
              </select>
            </label>
            <label className="audio-inline">
              <span>{t('screen.audio.spectrum')}</span>
              <select value={maxHz === null ? 'off' : String(maxHz)} onChange={(e) => setSpectrum(e.target.value)}>
                <option value="off">{t('screen.audio.spectrum.off')}</option>
                <option value="8000">{t('screen.audio.spectrum.speech')}</option>
                <option value="0">{t('screen.audio.spectrum.full')}</option>
              </select>
            </label>
            <button type="button" onClick={() => zoom('out')} disabled={!s.media} title="−">{t('screen.image-2d.zoomOut')}</button>
            <button type="button" onClick={() => zoom('in')} disabled={!s.media} title="+">{t('screen.image-2d.zoomIn')}</button>
            <button type="button" onClick={() => zoom('fit')} disabled={!s.media} title="F">{t('screen.audio.fit')}</button>
            <button type="button" onClick={store.undo} disabled={!s.undo.length || !!s.readOnly} title="Ctrl+Z">{t('screen.image-2d.undo')}</button>
            <button type="button" onClick={store.redo} disabled={!s.redo.length || !!s.readOnly} title="Ctrl+Y">{t('screen.image-2d.redo')}</button>
            <button type="button" onClick={() => void store.saveNow()} disabled={s.save === 'saved' || s.save === 'saving'} title="Ctrl+S">{t('screen.image-2d.saveNow')}</button>
          </div>

          <Timeline t={t} maxHz={maxHz} />

          <div className="audio-panels">
            <section className="dock">
              <h2>{t('screen.audio.region')}</h2>
              <div className="audio-pane">
                {selected ? <RegionEditor key={selected.id} r={selected} s={s} t={t} num={num} /> : <p className="hint">{t('screen.audio.noRegion')}</p>}
              </div>
            </section>
            <section className="dock">
              <h2>{fill(t('screen.audio.regions'), { count: num(s.regions.length) })}</h2>
              {pending > 0 && (
                <div className="audio-pane audio-tight">
                  <button type="button" onClick={store.acceptAll} disabled={!store.editable()}>{fill(t('screen.audio.acceptAll'), { count: num(pending) })}</button>
                </div>
              )}
              <ul className="dock-list">
                {sorted.map((r) => (
                  <li key={r.id}>
                    <button type="button" className="editor-item" aria-pressed={r.id === s.selected} onClick={() => {
                      store.select(r.id);
                      store.seek(r.start);
                    }}>
                      <span className="swatch" style={{ background: labelColor(r.label) }} aria-hidden="true" />
                      <bdi dir="ltr" className="editor-count">{fmtTime(r.start)}</bdi>
                      <span className="editor-name">
                        <strong>{r.label}</strong>
                        {r.text && <> <bdi dir="auto">{r.text}</bdi></>}
                      </span>
                      {r.review === 'pending' && <span className="editor-count" title={t('screen.audio.pendingMark')}>◌</span>}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
            <section className="dock">
              <h2>{t('screen.image-2d.labels')}</h2>
              <div className="audio-pane">
                <Labels s={s} t={t} num={num} />
                <label className="field">
                  <span>{t('screen.audio.scene')}</span>
                  <Commit list="audio-scenes" maxLength={MAX_NAME} value={s.scene} disabled={!store.editable()} onCommit={store.setScene} />
                </label>
              </div>
            </section>
            <section className="dock">
              <h2>{t('screen.audio.auto')}</h2>
              <div className="audio-pane">
                <Auto s={s} t={t} />
                <h3>{t('screen.audio.exportTitle')}</h3>
                <p className="hint">{t('screen.audio.exportHint')}</p>
                <button type="button" disabled={s.work !== null} onClick={() => void store.exportAll()}>{t('screen.audio.export')}</button>
                {s.work === 'export' && <progress aria-label={t('screen.audio.export')} />}
                {s.exported && (
                  <div className="result" role="status">
                    <p>{fill(t('screen.audio.exported'), { files: num(s.exported.files), regions: num(s.exported.regions), dir: s.exported.dir })}</p>
                    {s.exported.pending > 0 && <p>{fill(t('screen.audio.exportPending'), { count: num(s.exported.pending) })}</p>}
                    {s.exported.skipped > 0 && <p>{fill(t('screen.audio.exportSkipped'), { count: num(s.exported.skipped) })}</p>}
                    <button type="button" onClick={() => void bridge.openAudioExport()}>{t('screen.audio.openExport')}</button>
                  </div>
                )}
              </div>
            </section>
            <section className="dock">
              <h2>{fill(t('screen.audio.files'), { count: num(s.folder.files.length) })}</h2>
              <FileList folder={s.folder} index={s.index} t={t} />
            </section>
          </div>

          <details className="editor-keys">
            <summary>{t('screen.image-2d.keys')}</summary>
            <ul>{KEYS.map((key) => <li key={key}>{t(`screen.audio.keys.${key}`)}</li>)}</ul>
          </details>
        </>
      )}
      <datalist id="audio-emotions">{[...new Set([...s.vocab.emotion, ...EMOTIONS])].map((v) => <option key={v} value={v} />)}</datalist>
      <datalist id="audio-tags">{[...new Set([...s.vocab.tags, ...TAGS])].map((v) => <option key={v} value={v} />)}</datalist>
      <datalist id="audio-scenes">{s.vocab.scene.map((v) => <option key={v} value={v} />)}</datalist>
    </article>
  );
}
