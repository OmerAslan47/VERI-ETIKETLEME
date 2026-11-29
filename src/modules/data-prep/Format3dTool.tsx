import { useSyncExternalStore } from 'react';
import { bridge, type PointResult, type PointSource, type PointTarget, type PointWarnings } from '../../bridge.ts';
import { fill, moduleKey, type Key, type Translate } from '../../i18n/index.ts';
import type { ScreenProps } from '../../screens.ts';

const ERROR_CODES = ['PC_NO_FILES', 'PC_INVALID', 'PC_UNSUPPORTED', 'PC_BIN_SIZE', 'PC_TOO_LARGE', 'PC_FAILED'] as const;
// Format names are proper names: the same in every language.
const TARGETS = ['bin', 'npy', 'pcd', 'ply'] as const satisfies readonly PointTarget[];
const WARNINGS = [
  'fieldDropped', 'intensityFilled', 'nonFinite', 'typeNarrowed', 'elementsIgnored', 'organized', 'viewpoint', 'duplicateName',
] as const;

// Tool state lives outside the component, like the other data-prep tools.
type State = {
  source: PointSource | null;
  target: PointTarget;
  binColumns: 4 | 5;
  busy: boolean;
  progress: { done: number; total: number } | null;
  cancelled: boolean;
  result: PointResult | null;
  error: Key | null;
  /** The file that stopped a run, when the error names one. */
  errorFile: string;
};
let state: State = {
  source: null, target: 'bin', binColumns: 4, busy: false, progress: null, cancelled: false, result: null, error: null, errorFile: '',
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

bridge.onPointProgress((progress) => set({ progress }));

// IPC errors arrive as "Error invoking remote method …: Error: CODE", or "…: Error: CODE:<file name>" when one file
// stopped the run. Anything else (also SOURCE_LOST, a worker that died) counts as a failed conversion.
function failure(err: unknown): Partial<State> {
  const text = String(err);
  const marker = 'Error: ';
  const at = text.lastIndexOf(marker);
  const body = at >= 0 ? text.slice(at + marker.length) : text;
  const colon = body.indexOf(':');
  const rawCode = (colon >= 0 ? body.slice(0, colon) : body).trim();
  if (rawCode === 'CANCELLED') return { cancelled: true, result: null };
  const code = ERROR_CODES.find((c) => c === rawCode);
  return {
    error: `screen.data-prep.format3d.error.${code ?? 'PC_FAILED'}` as Key,
    errorFile: code && colon >= 0 ? body.slice(colon + 1) : '',
  };
}

async function run(task: () => Promise<Partial<State> | void>) {
  set({ busy: true, error: null, errorFile: '', cancelled: false, progress: null });
  try {
    const patch = await task();
    if (patch) set(patch);
  } catch (err) {
    // A stopped or failed run saves nothing (the main process removes its new folder); the source stays.
    set(failure(err));
  } finally {
    set({ busy: false, progress: null });
  }
}
const pickSource = (folder: boolean, filterName: string) =>
  run(async () => {
    const source = await bridge.pickPointSource({ folder, filterName });
    return source ? { source, binColumns: source.binColumns, result: null } : undefined;
  });
const pickOutput = () =>
  run(async () => {
    const folder = await bridge.pickPointOutputFolder();
    return folder && state.source ? { source: { ...state.source, outputParent: folder } } : undefined;
  });
// The previous result goes first, so a failed run never shows next to an earlier success.
const convert = () =>
  run(async () => {
    set({ result: null });
    return { result: await bridge.runPointConvert({ target: state.target, binColumns: state.binColumns }) };
  });

// Everything that was dropped or simplified, so nothing is lost silently.
function WarningList({ warnings, t, num }: { warnings: PointWarnings; t: Translate; num: (n: number) => string }) {
  const shown = WARNINGS.filter((w) => warnings[w] > 0);
  if (!shown.length) return null;
  return (
    <>
      <p className="hint">{t('screen.data-prep.convert.warnings')}</p>
      <ul className="warnings">
        {shown.map((w) => (
          <li key={w}>
            {fill(t('screen.data-prep.convert.warnLine'), { label: t(`screen.data-prep.format3d.warn.${w}`), count: num(warnings[w]) })}
          </li>
        ))}
      </ul>
    </>
  );
}

// Data prep: driving LiDAR frames between .bin, .npy, PCD and PLY, one frame at a time.
export default function Format3dTool({ t, lang }: ScreenProps) {
  const s = useSyncExternalStore(subscribe, () => state);
  const num = new Intl.NumberFormat(lang).format;
  const percent = new Intl.NumberFormat(lang, { style: 'percent' }).format;
  // A conjunction list: a 'unit' list has no separator at all in Chinese ("xyzintensity").
  const list = (items: string[]) => new Intl.ListFormat(lang, { style: 'narrow', type: 'conjunction' }).format(items);
  const { source, result } = s;
  const title = t(moduleKey('data-prep', 'slot.format-3d'));

  return (
    <section className="tool" id="format3d-tool" aria-labelledby="format3d-title">
      <h2 id="format3d-title">{title}</h2>
      <p className="hint">{t('screen.data-prep.format3d.intro')}</p>
      <div className="actions">
        <button type="button" onClick={() => pickSource(false, t('screen.data-prep.format3d.files'))} disabled={s.busy}>
          {t('screen.data-prep.format3d.pickFile')}
        </button>
        <button type="button" onClick={() => pickSource(true, '')} disabled={s.busy}>
          {t('screen.data-prep.format3d.pickFolder')}
        </button>
      </div>

      {source && (
        <>
          <dl className="facts">
            <div>
              <dt>{t('screen.data-prep.convert.source')}</dt>
              <dd>
                <bdi>{source.name}</bdi>
              </dd>
            </div>
            <div>
              <dt>{t('screen.data-prep.format3d.frames')}</dt>
              <dd>{num(source.frames)}</dd>
            </div>
            <div>
              <dt>{t('screen.data-prep.format3d.formats')}</dt>
              <dd>
                {list(
                  TARGETS.filter((f) => source.formats[f] > 0).map((f) =>
                    fill(t('screen.data-prep.format3d.formatCount'), { format: f.toUpperCase(), count: num(source.formats[f]) }),
                  ),
                )}
              </dd>
            </div>
          </dl>
          {source.formats.bin > 0 && (
            <div className="field">
              <label htmlFor="format3d-columns">{t('screen.data-prep.format3d.binColumns')}</label>
              <select
                id="format3d-columns"
                value={s.binColumns}
                onChange={(e) => set({ binColumns: e.target.value === '5' ? 5 : 4 })}
                disabled={s.busy}
              >
                <option value="4">{t('screen.data-prep.format3d.binColumns4')}</option>
                <option value="5">{t('screen.data-prep.format3d.binColumns5')}</option>
              </select>
            </div>
          )}
          <div className="field">
            <label htmlFor="format3d-target">{t('screen.data-prep.format3d.target')}</label>
            <select id="format3d-target" value={s.target} onChange={(e) => set({ target: e.target.value as PointTarget })} disabled={s.busy}>
              {TARGETS.map((target) => (
                <option key={target} value={target}>
                  {t(`screen.data-prep.format3d.target.${target}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <span id="format3d-output-label">{t('screen.data-prep.output')}</span>
            <bdi id="format3d-output-path" className="path" dir="ltr">
              {source.outputParent}
            </bdi>
            <button type="button" onClick={pickOutput} disabled={s.busy} aria-describedby="format3d-output-label format3d-output-path">
              {t('screen.data-prep.changeOutput')}
            </button>
          </div>
          <p className="hint">{t('screen.data-prep.format3d.outputHint')}</p>
          <div className="actions">
            <button type="button" className="primary" onClick={(e) => e.detail > 1 || convert()} disabled={s.busy}>
              {t('screen.data-prep.convert.run')}
            </button>
          </div>
        </>
      )}

      {s.busy && s.progress && (
        <div className="actions">
          {/* Before the first count (total 0) the bar has no value, so it shows that work is going on. */}
          <progress max={s.progress.total || undefined} value={s.progress.total ? s.progress.done : undefined} aria-label={title} />
          {s.progress.total > 0 && (
            <span>{fill(t('screen.data-prep.format3d.progress'), { percent: percent(s.progress.done / s.progress.total) })}</span>
          )}
          <button type="button" onClick={() => bridge.cancelPointConvert()}>
            {t('screen.data-prep.cancel')}
          </button>
        </div>
      )}

      <div className="result" role="status">
        {s.cancelled && <p>{t('screen.data-prep.convert.cancelled')}</p>}
        {result && (
          <>
            <p>
              {fill(t('screen.data-prep.format3d.done'), { frames: num(result.frames), points: num(result.points) })}{' '}
              <bdi className="path" dir="ltr">
                {result.outDir}
              </bdi>
            </p>
            {result.fields.length > 0 && <p>{fill(t('screen.data-prep.format3d.fields'), { names: list(result.fields) })}</p>}
            {result.dropped.length > 0 && <p>{fill(t('screen.data-prep.format3d.dropped'), { names: list(result.dropped) })}</p>}
            <WarningList warnings={result.warnings} t={t} num={num} />
            <button type="button" onClick={() => bridge.openPointOutputFolder()}>
              {t('screen.data-prep.openFolder')}
            </button>
          </>
        )}
      </div>
      {s.error && (
        <p className="error" role="alert">
          {t(s.error)}
          {s.errorFile && (
            <>
              <br />
              {t('screen.data-prep.format3d.errorFile')}{' '}
              <bdi className="path" dir="ltr">
                {s.errorFile}
              </bdi>
            </>
          )}
        </p>
      )}
    </section>
  );
}
