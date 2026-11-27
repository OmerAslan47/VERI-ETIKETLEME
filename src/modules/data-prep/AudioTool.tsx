import { useSyncExternalStore } from 'react';
import { bridge, type AudioInfo, type AudioPlan, type ExtractionResult } from '../../bridge.ts';
import { fill, moduleKey, type Key } from '../../i18n/index.ts';
import type { ScreenProps } from '../../screens.ts';

const ERROR_CODES = ['FFMPEG_NOT_FOUND', 'AUDIO_UNREADABLE', 'EXPORT_FAILED'];
// IPC errors arrive as "Error invoking remote method …: Error: CODE"; anything else counts as a failed export.
const errorKey = (err: unknown) =>
  `screen.data-prep.error.${ERROR_CODES.find((code) => String(err).includes(code)) ?? 'EXPORT_FAILED'}` as Key;
const RATES = [0, 16000, 22050, 44100, 48000]; // 0 keeps the original rate
const LIMITS = { length: [1, 600], noise: [-90, -10], silence: [0.1, 10] } as const;

// Tool state lives outside the component, so leaving the screen during an export loses nothing.
// Defaults follow common speech-dataset practice: 16 kHz, mono, 16-bit WAV, pieces well under 30 s.
type State = {
  audio: AudioInfo | null;
  mode: 'fixed' | 'silence';
  length: string;
  noise: string;
  silence: string;
  plan: AudioPlan | null;
  rate: number;
  mono: boolean;
  busy: boolean;
  running: boolean;
  written: number;
  result: ExtractionResult | null;
  error: Key | null;
};
let state: State = {
  audio: null, mode: 'fixed', length: '10', noise: '-40', silence: '0.5', plan: null, rate: 16000, mono: true,
  busy: false, running: false, written: 0, result: null, error: null,
};
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
bridge.onAudioProgress((written) => set({ written }));

async function run(task: () => Promise<Partial<State> | void>, exporting = false) {
  set(exporting ? { running: true, error: null, written: 0, result: null } : { busy: true, error: null });
  try {
    const patch = await task();
    if (patch) set(patch);
  } catch (err) {
    set({ error: errorKey(err) });
  } finally {
    set(exporting ? { running: false } : { busy: false });
  }
}

const pickAudio = (filterName: string) =>
  run(async () => {
    const audio = await bridge.pickAudio(filterName);
    return audio ? { audio, plan: null, result: null } : undefined;
  });
const pickOutput = () =>
  run(async () => {
    const folder = await bridge.pickAudioOutputFolder();
    return folder && state.audio ? { audio: { ...state.audio, outputParent: folder } } : undefined;
  });
const makePlan = () =>
  run(async () => ({
    plan: await bridge.planAudio({
      mode: state.mode, lengthSec: Number(state.length), noiseDb: Number(state.noise), minSilenceSec: Number(state.silence),
    }),
  }));
const exportPlan = () => run(async () => ({ result: await bridge.exportAudio({ sampleRate: state.rate, mono: state.mono }) }), true);

// Data prep: cut an audio track (or a video's sound) into pieces by fixed length or at silences.
export default function AudioTool({ t, lang }: ScreenProps) {
  const s = useSyncExternalStore(subscribe, () => state);
  const num = new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format;
  const two = new Intl.NumberFormat(lang, { minimumIntegerDigits: 2 }).format;
  const clock = (sec: number) => `${num(Math.floor(sec / 60))}:${two(Math.floor(sec % 60))}`;
  const within = (v: string, [min, max]: readonly [number, number]) => v.trim() !== '' && Number(v) >= min && Number(v) <= max;
  const lengthOk = within(s.length, LIMITS.length);
  const noiseOk = within(s.noise, LIMITS.noise);
  const silenceOk = within(s.silence, LIMITS.silence);
  const valid = s.mode === 'fixed' ? lengthOk : noiseOk && silenceOk;
  const hintId = valid ? undefined : 'audio-hint';
  const locked = s.running || s.busy;
  const title = t(moduleKey('data-prep', 'slot.audio-cut'));

  return (
    <section className="tool" id="audio-tool" aria-labelledby="audio-title">
      <h2 id="audio-title">{title}</h2>
      <button type="button" onClick={() => pickAudio(t('screen.data-prep.audio.files'))} disabled={locked}>
        {t('screen.data-prep.audio.pick')}
      </button>

      {s.audio && (
        <>
          <dl className="facts">
            <div>
              <dt>{t('screen.data-prep.file')}</dt>
              <dd>
                <bdi>{s.audio.name}</bdi>
              </dd>
            </div>
            <div>
              <dt>{t('screen.data-prep.duration')}</dt>
              <dd>{clock(s.audio.durationSec)}</dd>
            </div>
            <div>
              <dt>{t('screen.data-prep.audio.sampleRate')}</dt>
              <dd>{num(s.audio.sampleRate)}</dd>
            </div>
            <div>
              <dt>{t('screen.data-prep.audio.channels')}</dt>
              <dd>{num(s.audio.channels)}</dd>
            </div>
            <div>
              <dt>{t('screen.data-prep.audio.codec')}</dt>
              <dd>
                <bdi>{s.audio.codec}</bdi>
              </dd>
            </div>
          </dl>
          <p className="suggestion">{t('screen.data-prep.audio.tip')}</p>

          <div className="field">
            <label htmlFor="audio-mode">{t('screen.data-prep.audio.mode')}</label>
            <select id="audio-mode" value={s.mode} onChange={(e) => set({ mode: e.target.value as State['mode'], plan: null })} disabled={locked}>
              <option value="fixed">{t('screen.data-prep.audio.mode.fixed')}</option>
              <option value="silence">{t('screen.data-prep.audio.mode.silence')}</option>
            </select>
          </div>
          {s.mode === 'fixed' ? (
            <div className="field">
              <label htmlFor="audio-length">{t('screen.data-prep.audio.length')}</label>
              <input id="audio-length" type="number" min={1} max={600} step="any" value={s.length}
                onChange={(e) => set({ length: e.target.value, plan: null })} aria-invalid={!lengthOk} aria-describedby={hintId} disabled={locked} />
            </div>
          ) : (
            <>
              <div className="field">
                <label htmlFor="audio-noise">{t('screen.data-prep.audio.noise')}</label>
                <input id="audio-noise" type="number" min={-90} max={-10} step="any" value={s.noise}
                  onChange={(e) => set({ noise: e.target.value, plan: null })} aria-invalid={!noiseOk} aria-describedby={hintId} disabled={locked} />
              </div>
              <div className="field">
                <label htmlFor="audio-silence">{t('screen.data-prep.audio.minSilence')}</label>
                <input id="audio-silence" type="number" min={0.1} max={10} step="any" value={s.silence}
                  onChange={(e) => set({ silence: e.target.value, plan: null })} aria-invalid={!silenceOk} aria-describedby={hintId} disabled={locked} />
              </div>
            </>
          )}
          {!valid && (
            <p id="audio-hint" className="hint error">
              {s.mode === 'fixed'
                ? fill(t('screen.data-prep.audio.invalidFixed'), { min: num(LIMITS.length[0]), max: num(LIMITS.length[1]) })
                : fill(t('screen.data-prep.audio.invalidSilence'), {
                    nmin: num(LIMITS.noise[0]), nmax: num(LIMITS.noise[1]), smin: num(LIMITS.silence[0]), smax: num(LIMITS.silence[1]),
                  })}
            </p>
          )}
          <div className="actions">
            <button type="button" onClick={makePlan} disabled={locked || !valid}>
              {t('screen.data-prep.audio.plan')}
            </button>
          </div>
          {/* Always in the page, so screen readers announce the plan when it appears. */}
          <p className={s.plan?.count === 0 ? 'hint error' : 'hint'} role="status">
            {s.plan &&
              (s.plan.count
                ? fill(t('screen.data-prep.audio.planResult'), {
                    count: num(s.plan.count), total: num(s.plan.totalSec), min: num(s.plan.shortestSec), max: num(s.plan.longestSec),
                  })
                : t('screen.data-prep.audio.noSegments'))}
          </p>

          <div className="field">
            <label htmlFor="audio-rate">{t('screen.data-prep.audio.outRate')}</label>
            <select id="audio-rate" value={s.rate} onChange={(e) => set({ rate: Number(e.target.value) })} disabled={locked}>
              {RATES.map((r) => (
                <option key={r} value={r}>
                  {r ? num(r) : t('screen.data-prep.audio.original')}
                </option>
              ))}
            </select>
            <label className="check">
              <input type="checkbox" checked={s.mono} onChange={(e) => set({ mono: e.target.checked })} disabled={locked} />
              {t('screen.data-prep.audio.mono')}
            </label>
          </div>
          <div className="field">
            <span id="audio-output-label">{t('screen.data-prep.output')}</span>
            <bdi id="audio-output-path" className="path" dir="ltr">
              {s.audio.outputParent}
            </bdi>
            <button type="button" onClick={pickOutput} disabled={locked} aria-describedby="audio-output-label audio-output-path">
              {t('screen.data-prep.changeOutput')}
            </button>
          </div>
          <p className="hint">{t('screen.data-prep.audio.outputHint')}</p>

          <div className="actions">
            {/* One button for start and stop keeps focus in place; the second click of a double click is ignored. */}
            <button
              type="button"
              className={s.running ? undefined : 'primary'}
              onClick={(e) => e.detail > 1 || (s.running ? bridge.cancelAudioExport() : exportPlan())}
              disabled={!s.running && (!s.plan?.count || s.busy)}
            >
              {t(s.running ? 'screen.data-prep.cancel' : 'screen.data-prep.audio.export')}
            </button>
            {s.running && s.plan && (
              <>
                <progress max={s.plan.count} value={s.written} aria-label={title} />
                <span>{fill(t('screen.data-prep.audio.progress'), { done: num(s.written), total: num(s.plan.count) })}</span>
              </>
            )}
          </div>
        </>
      )}

      <div className="result" role="status">
        {s.result && (
          <>
            <p>
              {fill(t(s.result.cancelled ? 'screen.data-prep.audio.cancelled' : 'screen.data-prep.audio.done'), { count: num(s.result.written) })}{' '}
              {s.result.written > 0 && (
                <bdi className="path" dir="ltr">
                  {s.result.outDir}
                </bdi>
              )}
            </p>
            {s.result.written > 0 && (
              <button type="button" onClick={() => bridge.openAudioOutputFolder()}>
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
  );
}
