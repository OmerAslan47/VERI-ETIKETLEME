import { useSyncExternalStore } from 'react';
import {
  bridge,
  type HookInfo,
  type HookTransport,
  type PrelabelResult,
  type PrelabelSource,
  type PrelabelWarnings,
} from '../../bridge.ts';
import { fill, moduleKey, type Key, type Translate } from '../../i18n/index.ts';
import type { ScreenProps } from '../../screens.ts';

const ERROR_PATTERN =
  /\b(CANCELLED|HOOK_URL_INVALID|HOOK_NOT_CONNECTED|HOOK_START_FAILED|HOOK_UNREACHABLE|HOOK_INVALID_RESPONSE|HOOK_ERROR|PRELABEL_NO_IMAGES|PRELABEL_FAILED)(?::([\s\S]*))?/;
const DROP_HOOK_ERRORS = new Set(['HOOK_NOT_CONNECTED', 'HOOK_UNREACHABLE', 'HOOK_START_FAILED', 'HOOK_INVALID_RESPONSE']);

const WARNING_KEYS: readonly { field: keyof PrelabelWarnings; key: Key }[] = [
  { field: 'noSize', key: 'screen.data-prep.convert.warn.noSize' },
  { field: 'unknownClass', key: 'screen.data-prep.convert.warn.unknownClass' },
  { field: 'badScore', key: 'screen.data-prep.prelabel.warn.badScore' },
  { field: 'badBox', key: 'screen.data-prep.convert.warn.badBox' },
  { field: 'badPolygon', key: 'screen.data-prep.convert.warn.badPolygon' },
  { field: 'hookError', key: 'screen.data-prep.prelabel.warn.hookError' },
];

// Tool state lives outside the component, like the other data-prep tools.
type State = {
  transport: HookTransport;
  url: string;
  scriptName: string;
  pythonPath: string;
  hook: HookInfo | null;
  source: PrelabelSource | null;
  thresholdText: string;
  resume: boolean;
  busy: boolean;
  progress: { done: number; total: number } | null;
  cancelled: boolean;
  result: PrelabelResult | null;
  error: Key | null;
  errorDetail: string;
};

let state: State = {
  transport: 'http',
  url: 'http://127.0.0.1:8765',
  scriptName: '',
  pythonPath: '',
  hook: null,
  source: null,
  thresholdText: '0.25',
  resume: true,
  busy: false,
  progress: null,
  cancelled: false,
  result: null,
  error: null,
  errorDetail: '',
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

bridge.onPrelabelProgress((progress) => set({ progress }));

// IPC errors arrive as "Error invoking remote method ...: Error: CODE" or "...: Error: CODE:<detail>".
function failure(err: unknown): Partial<State> {
  const match = ERROR_PATTERN.exec(String(err));
  const code = match?.[1] ?? 'PRELABEL_FAILED';
  if (code === 'CANCELLED') return { cancelled: true, result: null };
  const detail = match?.[2]?.trim() ?? '';
  return {
    error: `screen.data-prep.prelabel.error.${code}` as Key,
    errorDetail: detail,
    ...(DROP_HOOK_ERRORS.has(code) ? { hook: null } : {}),
  };
}

async function run(task: () => Promise<Partial<State> | void>) {
  set({ busy: true, error: null, errorDetail: '', cancelled: false, progress: null });
  try {
    const patch = await task();
    if (patch) set(patch);
  } catch (err) {
    set(failure(err));
  } finally {
    set({ busy: false, progress: null });
  }
}

const pickScript = (filterName: string) =>
  run(async () => {
    const scriptName = await bridge.pickHookScript(filterName);
    return scriptName ? { scriptName } : undefined;
  });

const pickPython = (filterName: string) =>
  run(async () => {
    const pythonPath = await bridge.pickHookPython(filterName);
    return pythonPath ? { pythonPath } : undefined;
  });

const connect = () =>
  run(async () => {
    set({ hook: null, result: null });
    const hook =
      state.transport === 'http'
        ? await bridge.connectHook({ transport: 'http', url: state.url })
        : await bridge.connectHook({ transport: 'stdio' });
    return { hook };
  });

const disconnect = () =>
  run(async () => {
    await bridge.disconnectHook();
    return { hook: null };
  });

const pickSource = () =>
  run(async () => {
    const source = await bridge.pickPrelabelSource();
    return source ? { source, result: null } : undefined;
  });

const pickOutput = () =>
  run(async () => {
    const folder = await bridge.pickPrelabelOutput();
    return folder && state.source ? { source: { ...state.source, outputParent: folder } } : undefined;
  });

const startPrelabel = (threshold: number) =>
  run(async () => {
    set({ result: null });
    return { result: await bridge.runPrelabel({ threshold, resume: state.resume }) };
  });

function WarningList({
  warnings,
  hookErrorDetail,
  t,
  num,
}: {
  warnings: PrelabelWarnings;
  hookErrorDetail: string;
  t: Translate;
  num: (n: number) => string;
}) {
  const shown = WARNING_KEYS.filter(({ field }) => warnings[field] > 0);
  if (!shown.length) return null;
  return (
    <>
      <p className="hint">{t('screen.data-prep.convert.warnings')}</p>
      <ul className="warnings">
        {shown.map(({ field, key }) => (
          <li key={field}>{fill(t('screen.data-prep.convert.warnLine'), { label: t(key), count: num(warnings[field]) })}</li>
        ))}
      </ul>
      {hookErrorDetail && (
        <p className="hint">
          {t('screen.data-prep.prelabel.errorDetail')}{' '}
          <bdi className="path" dir="ltr">
            {hookErrorDetail}
          </bdi>
        </p>
      )}
    </>
  );
}

// Data prep: send a folder of images to a user-run local model hook (HTTP loopback or Python stdio) and store
// reviewable pre-labels in resumable prelabels.jsonl + scored prelabels_coco.json.
export default function PrelabelTool({ t, lang }: ScreenProps) {
  const s = useSyncExternalStore(subscribe, () => state);
  const num = new Intl.NumberFormat(lang).format;
  const list = (items: string[]) => new Intl.ListFormat(lang, { style: 'narrow', type: 'conjunction' }).format(items);
  const title = t(moduleKey('data-prep', 'slot.prelabel-hooks'));
  const parsedThreshold = s.thresholdText.trim() === '' ? NaN : Number(s.thresholdText);
  const thresholdValid = Number.isFinite(parsedThreshold) && parsedThreshold >= 0 && parsedThreshold <= 1;
  const { hook, source, result } = s;

  return (
    <section className="tool" id="prelabel-tool" aria-labelledby="prelabel-title">
      <h2 id="prelabel-title">{title}</h2>
      <p className="hint">{t('screen.data-prep.prelabel.intro')}</p>

      <div className="field">
        <label htmlFor="prelabel-transport">{t('screen.data-prep.prelabel.transport')}</label>
        <select
          id="prelabel-transport"
          value={s.transport}
          onChange={(e) => set({ transport: e.target.value as HookTransport, error: null, errorDetail: '' })}
          disabled={s.busy}
        >
          <option value="http">{t('screen.data-prep.prelabel.transport.http')}</option>
          <option value="stdio">{t('screen.data-prep.prelabel.transport.stdio')}</option>
        </select>
      </div>

      {s.transport === 'http' ? (
        <div className="field">
          <label htmlFor="prelabel-url">{t('screen.data-prep.prelabel.url')}</label>
          <input
            id="prelabel-url"
            className="url-input"
            type="text"
            dir="ltr"
            value={s.url}
            onChange={(e) => set({ url: e.target.value })}
            disabled={s.busy}
          />
        </div>
      ) : (
        <>
          <div className="field">
            <button
              type="button"
              onClick={() => pickScript(t('screen.data-prep.prelabel.scriptFiles'))}
              disabled={s.busy}
            >
              {t('screen.data-prep.prelabel.pickScript')}
            </button>
            <bdi id="prelabel-script-name" className="path" dir={s.scriptName ? 'ltr' : undefined}>
              {s.scriptName || t('screen.data-prep.prelabel.notPicked')}
            </bdi>
          </div>
          <div className="field">
            <button
              type="button"
              onClick={() => pickPython(t('screen.data-prep.prelabel.pythonFiles'))}
              disabled={s.busy}
            >
              {t('screen.data-prep.prelabel.pickPython')}
            </button>
            <bdi id="prelabel-python-path" className="path" dir={s.pythonPath ? 'ltr' : undefined}>
              {s.pythonPath || t('screen.data-prep.prelabel.defaultPython')}
            </bdi>
          </div>
          <p className="hint">{t('screen.data-prep.prelabel.stdioHint')}</p>
        </>
      )}

      <div className="actions">
        <button type="button" onClick={(e) => e.detail > 1 || connect()} disabled={s.busy}>
          {t('screen.data-prep.prelabel.connect')}
        </button>
        {hook && (
          <button type="button" onClick={disconnect} disabled={s.busy}>
            {t('screen.data-prep.prelabel.disconnect')}
          </button>
        )}
      </div>

      <p className="prelabel-status">
        {hook ? t('screen.data-prep.prelabel.status.connected') : t('screen.data-prep.prelabel.status.disconnected')}
      </p>

      {hook && (
        <>
          <dl className="facts" id="prelabel-hook">
            <div>
              <dt>{t('screen.data-prep.prelabel.model')}</dt>
              <dd>
                <bdi dir="ltr">{hook.modelId}</bdi>
              </dd>
            </div>
            <div>
              <dt>{t('screen.data-prep.prelabel.version')}</dt>
              <dd>
                <bdi dir="ltr">{hook.modelVersion}</bdi>
              </dd>
            </div>
            {hook.runtime && (
              <div>
                <dt>{t('screen.data-prep.prelabel.runtime')}</dt>
                <dd>
                  <bdi dir="ltr">{hook.runtime}</bdi>
                </dd>
              </div>
            )}
            <div>
              <dt>{t('screen.data-prep.prelabel.tasks')}</dt>
              <dd>{list(hook.tasks.map((task) => t(`screen.data-prep.prelabel.task.${task}` as Key)))}</dd>
            </div>
            <div>
              <dt>{t('screen.data-prep.prelabel.classCount')}</dt>
              <dd>{num(hook.classes.length)}</dd>
            </div>
          </dl>
          <details className="prelabel-classes">
            <summary>{fill(t('screen.data-prep.prelabel.classList'), { count: num(hook.classes.length) })}</summary>
            <p className="hint">{list(hook.classes)}</p>
          </details>
        </>
      )}

      <div className="prelabel-section">
        <div className="actions">
          <button type="button" onClick={pickSource} disabled={s.busy}>
            {t('screen.data-prep.prelabel.pickSource')}
          </button>
          <span className="hint">{t('screen.data-prep.prelabel.sourceHint')}</span>
        </div>

        {source && (
          <dl className="facts">
            <div>
              <dt>{t('screen.data-prep.prelabel.folder')}</dt>
              <dd>
                <bdi>{source.name}</bdi>
              </dd>
            </div>
            <div>
              <dt>{t('screen.data-prep.convert.images')}</dt>
              <dd>{num(source.images)}</dd>
            </div>
          </dl>
        )}

        <div className="field">
          <label htmlFor="prelabel-threshold">{t('screen.data-prep.prelabel.threshold')}</label>
          <input
            id="prelabel-threshold"
            type="number"
            min={0}
            max={1}
            step={0.05}
            value={s.thresholdText}
            onChange={(e) => set({ thresholdText: e.target.value })}
            disabled={s.busy}
          />
        </div>
        {!thresholdValid && <p className="hint error">{t('screen.data-prep.prelabel.invalidThreshold')}</p>}

        <div className="field">
          <label className="check">
            <input
              id="prelabel-resume"
              type="checkbox"
              checked={s.resume}
              onChange={(e) => set({ resume: e.target.checked })}
              disabled={s.busy}
            />
            {t('screen.data-prep.prelabel.resume')}
          </label>
        </div>

        {source && (
          <div className="field">
            <span id="prelabel-output-label">{t('screen.data-prep.output')}</span>
            <bdi id="prelabel-output-path" className="path" dir="ltr">
              {source.outputParent}
            </bdi>
            <button
              type="button"
              onClick={pickOutput}
              disabled={s.busy}
              aria-describedby="prelabel-output-label prelabel-output-path"
            >
              {t('screen.data-prep.changeOutput')}
            </button>
          </div>
        )}
        <p className="hint">{t('screen.data-prep.prelabel.outputHint')}</p>

        <div className="actions">
          <button
            type="button"
            className="primary"
            onClick={(e) => e.detail > 1 || startPrelabel(parsedThreshold)}
            disabled={s.busy || !hook || !source || !thresholdValid}
          >
            {t('screen.data-prep.prelabel.run')}
          </button>
        </div>
      </div>

      {s.busy && s.progress && (
        <div className="actions">
          <progress max={s.progress.total || undefined} value={s.progress.total ? s.progress.done : undefined} aria-label={title} />
          {s.progress.total > 0 && (
            <span>{fill(t('screen.data-prep.convert.progress'), { done: num(s.progress.done), total: num(s.progress.total) })}</span>
          )}
          <button type="button" onClick={() => bridge.cancelPrelabel()}>
            {t('screen.data-prep.cancel')}
          </button>
        </div>
      )}

      <div id="prelabel-result" className="result" role="status">
        {s.cancelled && <p>{t('screen.data-prep.prelabel.cancelled')}</p>}
        {result && (
          <>
            <p>
              {fill(t('screen.data-prep.prelabel.done'), { images: num(result.images), detections: num(result.detections) })}
              {result.outDir && (
                <>
                  {' '}
                  <bdi className="path" dir="ltr">
                    {result.outDir}
                  </bdi>
                </>
              )}
            </p>
            {result.resumed && <p className="hint">{t('screen.data-prep.prelabel.resumed')}</p>}
            <p>{fill(t('screen.data-prep.prelabel.skipped'), { count: num(result.skipped) })}</p>
            <p>{fill(t('screen.data-prep.prelabel.belowThreshold'), { count: num(result.belowThreshold) })}</p>
            <p>{fill(t('screen.data-prep.prelabel.totalImages'), { count: num(result.total) })}</p>
            <WarningList warnings={result.warnings} hookErrorDetail={result.hookErrorDetail} t={t} num={num} />
            {result.outDir && (
              <button type="button" onClick={() => bridge.openPrelabelOutput()}>
                {t('screen.data-prep.openFolder')}
              </button>
            )}
          </>
        )}
      </div>

      {s.error && (
        <p className="error" role="alert">
          {t(s.error)}
          {s.errorDetail && (
            <>
              <br />
              {t('screen.data-prep.prelabel.errorDetail')}{' '}
              <bdi className="path" dir="ltr">
                {s.errorDetail}
              </bdi>
            </>
          )}
        </p>
      )}
    </section>
  );
}
