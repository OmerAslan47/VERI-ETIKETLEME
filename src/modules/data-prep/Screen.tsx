import { useSyncExternalStore } from 'react';
import { bridge, type ExtractionResult, type VideoInfo } from '../../bridge.ts';
import { fill, moduleKey, type Key } from '../../i18n/index.ts';
import { ModuleHeader, PlannedSlots } from '../../Placeholder.tsx';
import type { ScreenProps } from '../../screens.ts';
import manifest from './index.ts';
import { suggestFrames } from './suggest.ts';

const ERROR_CODES = ['FFMPEG_NOT_FOUND', 'VIDEO_UNREADABLE', 'EXTRACTION_FAILED'];
// IPC errors arrive as "Error invoking remote method …: Error: CODE"; anything else counts as a failed extraction.
const errorKey = (err: unknown) =>
  `screen.data-prep.error.${ERROR_CODES.find((code) => String(err).includes(code)) ?? 'EXTRACTION_FAILED'}` as Key;

// Tool state lives outside the component, so leaving the screen during an extraction loses nothing.
type State = {
  video: VideoInfo | null;
  count: string;
  format: 'jpg' | 'png';
  busy: boolean;
  running: boolean;
  written: number;
  result: ExtractionResult | null;
  error: Key | null;
};
let state: State = { video: null, count: '', format: 'jpg', busy: false, running: false, written: 0, result: null, error: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
bridge.onExtractionProgress((written) => set({ written }));

async function pickVideo(filterName: string) {
  set({ busy: true, error: null, result: null });
  try {
    const video = await bridge.pickVideo(filterName);
    if (video) set({ video, count: String(suggestFrames(video.durationSec, video.frameCount).count) });
  } catch (err) {
    set({ error: errorKey(err) });
  } finally {
    set({ busy: false });
  }
}

async function pickOutput() {
  set({ busy: true });
  try {
    const folder = await bridge.pickOutputFolder();
    if (folder && state.video) set({ video: { ...state.video, outputParent: folder } });
  } catch (err) {
    set({ error: errorKey(err) });
  } finally {
    set({ busy: false });
  }
}

async function extract(count: number) {
  set({ running: true, written: 0, error: null, result: null });
  try {
    set({ result: await bridge.extractFrames({ count, format: state.format }) });
  } catch (err) {
    set({ error: errorKey(err) });
  } finally {
    set({ running: false });
  }
}

function resultKey({ cancelled, written, requested }: ExtractionResult): Key {
  if (cancelled) return 'screen.data-prep.cancelled';
  return written < requested ? 'screen.data-prep.short' : 'screen.data-prep.done';
}

// Data preparation: the video-to-frames tool. The module's other slots are still planned.
export default function Screen({ t, lang }: ScreenProps) {
  const s = useSyncExternalStore(subscribe, () => state);
  const num = new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format;
  const two = new Intl.NumberFormat(lang, { minimumIntegerDigits: 2 }).format;
  const clock = (sec: number) => {
    const whole = Math.floor(sec);
    const h = Math.floor(whole / 3600);
    const m = Math.floor((whole % 3600) / 60);
    return h ? `${num(h)}:${two(m)}:${two(whole % 60)}` : `${num(m)}:${two(whole % 60)}`;
  };
  const { video } = s;
  const wanted = Number(s.count);
  const valid = !!video && Number.isInteger(wanted) && wanted >= 1 && wanted <= video.frameCount;
  const suggestion = video ? suggestFrames(video.durationSec, video.frameCount) : null;
  const locked = s.running || s.busy;

  return (
    <article className="screen">
      <ModuleHeader manifest={manifest} t={t} />
      <section className="tool" aria-labelledby="frames-title">
        <h2 id="frames-title">{t(moduleKey(manifest.id, 'slot.frame-extract'))}</h2>
        <button type="button" onClick={() => pickVideo(t('screen.data-prep.videoFiles'))} disabled={locked}>
          {t('screen.data-prep.pickVideo')}
        </button>

        {video && suggestion && (
          <>
            <dl className="facts">
              <div>
                <dt>{t('screen.data-prep.file')}</dt>
                <dd>
                  <bdi>{video.name}</bdi>
                </dd>
              </div>
              <div>
                <dt>{t('screen.data-prep.duration')}</dt>
                <dd>{clock(video.durationSec)}</dd>
              </div>
              <div>
                <dt>{t('screen.data-prep.fps')}</dt>
                <dd>{video.fps ? num(video.fps) : '—'}</dd>
              </div>
              <div>
                <dt>{t('screen.data-prep.size')}</dt>
                <dd>
                  <bdi dir="ltr">
                    {num(video.width)} × {num(video.height)}
                  </bdi>
                </dd>
              </div>
              <div>
                <dt>{t('screen.data-prep.total')}</dt>
                <dd>{num(video.frameCount)}</dd>
              </div>
            </dl>

            <p className="suggestion">
              {fill(t('screen.data-prep.suggestion'), { count: num(suggestion.count), rate: num(suggestion.perSecond) })}{' '}
              {t('screen.data-prep.suggestionWhy')}
            </p>

            <div className="field">
              <label htmlFor="frame-count">{t('screen.data-prep.count')}</label>
              <input
                id="frame-count"
                type="number"
                min={1}
                max={video.frameCount}
                step={1}
                value={s.count}
                onChange={(e) => set({ count: e.target.value })}
                aria-invalid={!valid}
                aria-describedby="frame-count-hint"
                disabled={locked}
              />
              <button type="button" onClick={() => set({ count: String(suggestion.count) })} disabled={locked}>
                {t('screen.data-prep.useSuggestion')}
              </button>
              <button type="button" onClick={() => set({ count: String(video.frameCount) })} disabled={locked}>
                {t('screen.data-prep.all')}
              </button>
            </div>
            <p id="frame-count-hint" className={valid ? 'hint' : 'hint error'}>
              {valid
                ? fill(t('screen.data-prep.spacing'), { sec: num(video.durationSec / wanted) })
                : fill(t('screen.data-prep.invalidCount'), { min: num(1), max: num(video.frameCount) })}
            </p>

            <div className="field">
              <label htmlFor="frame-format">{t('screen.data-prep.format')}</label>
              <select
                id="frame-format"
                value={s.format}
                onChange={(e) => set({ format: e.target.value as 'jpg' | 'png' })}
                disabled={locked}
              >
                <option value="jpg">JPG</option>
                <option value="png">PNG</option>
              </select>
            </div>

            <div className="field">
              <span id="output-label">{t('screen.data-prep.output')}</span>
              <bdi id="output-path" className="path" dir="ltr">
                {video.outputParent}
              </bdi>
              <button type="button" onClick={pickOutput} disabled={locked} aria-describedby="output-label output-path">
                {t('screen.data-prep.changeOutput')}
              </button>
            </div>
            <p className="hint">{t('screen.data-prep.outputHint')}</p>

            <div className="actions">
              {/* One button for start and stop keeps keyboard focus in place when a job starts or ends.
                  The second click of a double click (detail 2) is ignored, so it cannot stop the job it just started. */}
              <button
                type="button"
                className={s.running ? undefined : 'primary'}
                onClick={(e) => e.detail > 1 || (s.running ? bridge.cancelExtraction() : extract(wanted))}
                disabled={!s.running && (!valid || s.busy)}
              >
                {t(s.running ? 'screen.data-prep.cancel' : 'screen.data-prep.start')}
              </button>
              {s.running && (
                <>
                  <progress max={wanted} value={s.written} aria-label={t(moduleKey(manifest.id, 'slot.frame-extract'))} />
                  <span>{fill(t('screen.data-prep.progress'), { done: num(s.written), total: num(wanted) })}</span>
                </>
              )}
            </div>
          </>
        )}

        <div className="result" role="status">
          {s.result && (
            <>
              <p>
                {fill(t(resultKey(s.result)), { count: num(s.result.written), wanted: num(s.result.requested) })}{' '}
                {s.result.written > 0 && (
                  <bdi className="path" dir="ltr">
                    {s.result.outDir}
                  </bdi>
                )}
              </p>
              {s.result.written > 0 && (
                <button type="button" onClick={() => bridge.openOutputFolder()}>
                  {t('screen.data-prep.openFolder')}
                </button>
              )}
            </>
          )}
        </div>
        {s.error && (
          <p className="error" role="alert">
            {t(s.error)}
          </p>
        )}
      </section>
      <PlannedSlots manifest={manifest} t={t} ready={['frame-extract']} />
    </article>
  );
}
