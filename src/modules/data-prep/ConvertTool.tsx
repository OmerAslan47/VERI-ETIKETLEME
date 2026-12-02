import { useSyncExternalStore } from 'react';
import { bridge, type ConvertFrom, type ConvertResult, type ConvertSource, type ConvertTarget, type ConvertWarnings } from '../../bridge.ts';
import { fill, moduleKey, type Key, type Translate } from '../../i18n/index.ts';
import type { ScreenProps } from '../../screens.ts';

const ERROR_CODES = ['CONVERT_INVALID', 'COCO_TOO_LARGE', 'NO_CLASSES', 'CONVERT_FAILED'];
// IPC errors arrive as "Error invoking remote method …: Error: CODE"; anything else counts as a failed conversion.
// (A missing ffprobe is not an error here: images it cannot measure are counted under the noSize warning.)
const errorKey = (err: unknown) =>
  `screen.data-prep.convert.error.${ERROR_CODES.find((code) => String(err).includes(code)) ?? 'CONVERT_FAILED'}` as Key;
const WARNINGS = [
  'missingImage', 'unknownClass', 'badBox', 'badPolygon', 'crowd', 'rle', 'keypoints', 'multiPolygon', 'noSize', 'noLabels',
  'duplicateName', 'badName', 'boxPolygon',
  'points', 'otherShape', 'imageFlags', 'badLabelFile', 'polygonAsBox', 'obbClipped',
] as const;
const TARGETS: readonly ConvertTarget[] = ['yolo', 'yolo-obb', 'coco'];

// Tool state lives outside the component, like the other data-prep tools.
type State = {
  from: ConvertFrom;
  target: ConvertTarget;
  source: ConvertSource | null;
  polygons: boolean;
  busy: boolean;
  progress: { done: number; total: number } | null;
  cancelled: boolean;
  result: ConvertResult | null;
  error: Key | null;
};
let state: State = { from: 'coco', target: 'yolo', source: null, polygons: false, busy: false, progress: null, cancelled: false, result: null, error: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

bridge.onConvertProgress((progress) => set({ progress }));

const effectiveTarget = (s: State): ConvertTarget => (s.from === 'coco' ? 'yolo' : s.from === 'yolo' ? 'coco' : s.target);

async function run(task: () => Promise<Partial<State> | void>) {
  set({ busy: true, error: null, cancelled: false, progress: null });
  try {
    const patch = await task();
    if (patch) set(patch);
  } catch (err) {
    // A stop leaves the earlier source as it was (the main process kept it) and saves nothing.
    if (String(err).includes('CANCELLED')) set({ cancelled: true, result: null });
    // SOURCE_LOST: the main process no longer holds the data (its worker died), so the source shown here goes too.
    else if (String(err).includes('SOURCE_LOST')) set({ source: null, result: null, error: errorKey(err) });
    else set({ error: errorKey(err) });
  } finally {
    set({ busy: false, progress: null });
  }
}
const pickSource = (filterName: string) =>
  run(async () => {
    const source = await bridge.pickConvertSource({ from: state.from, filterName });
    return source ? { source, polygons: source.polygons > 0, result: null } : undefined;
  });
const pickOutput = () =>
  run(async () => {
    const folder = await bridge.pickConvertOutputFolder();
    return folder && state.source ? { source: { ...state.source, outputParent: folder } } : undefined;
  });
// The previous result goes first, so a failed run never shows next to an earlier success.
const convert = () =>
  run(async () => {
    set({ result: null });
    const target = effectiveTarget(state);
    return { result: await bridge.runConvert({ polygons: target === 'yolo-obb' ? false : state.polygons, target }) };
  });

// Everything a reader or writer skipped or simplified, so nothing is lost silently.
function WarningList({ warnings, t, num }: { warnings: ConvertWarnings; t: Translate; num: (n: number) => string }) {
  const shown = WARNINGS.filter((w) => warnings[w] > 0);
  if (!shown.length) return null;
  return (
    <>
      <p className="hint">{t('screen.data-prep.convert.warnings')}</p>
      <ul className="warnings">
        {shown.map((w) => (
          <li key={w}>
            {fill(t('screen.data-prep.convert.warnLine'), { label: t(`screen.data-prep.convert.warn.${w}`), count: num(warnings[w]) })}
          </li>
        ))}
      </ul>
    </>
  );
}

// Data prep: convert labels between COCO JSON, YOLO (Ultralytics layout) and LabelMe (2D editor), including YOLO-OBB.
export default function ConvertTool({ t, lang }: ScreenProps) {
  const s = useSyncExternalStore(subscribe, () => state);
  const num = new Intl.NumberFormat(lang).format;
  const { source } = s;
  const target = effectiveTarget(s);

  return (
    <section className="tool" id="convert-tool" aria-labelledby="convert-title">
      <h2 id="convert-title">{t(moduleKey('data-prep', 'slot.format-convert'))}</h2>
      <div className="field">
        <label htmlFor="convert-direction">{t('screen.data-prep.convert.direction')}</label>
        <select
          id="convert-direction"
          value={s.from}
          onChange={(e) => {
            const from = e.target.value as ConvertFrom;
            set({
              from,
              target: from === 'coco' ? 'yolo' : from === 'yolo' ? 'coco' : 'yolo',
              source: null,
              result: null,
              error: null,
              cancelled: false,
            });
          }}
          disabled={s.busy}
        >
          <option value="coco">COCO → YOLO</option>
          <option value="yolo">YOLO → COCO</option>
          <option value="labelme">{t('screen.data-prep.convert.fromLabelme')}</option>
        </select>
      </div>
      {s.from === 'labelme' && (
        <div className="field">
          <label htmlFor="convert-target">{t('screen.data-prep.convert.target')}</label>
          <select
            id="convert-target"
            value={s.target}
            onChange={(e) => set({ target: e.target.value as ConvertTarget, result: null, error: null, cancelled: false })}
            disabled={s.busy}
          >
            {TARGETS.map((value) => (
              <option key={value} value={value}>
                {t(`screen.data-prep.convert.target.${value}`)}
              </option>
            ))}
          </select>
        </div>
      )}
      {s.from === 'yolo' && <p className="hint">{t('screen.data-prep.convert.yoloLayout')}</p>}
      {s.from === 'labelme' && <p className="hint">{t('screen.data-prep.convert.labelmeLayout')}</p>}
      <div className="actions">
        <button type="button" onClick={() => pickSource(t('screen.data-prep.convert.jsonFiles'))} disabled={s.busy}>
          {t(
            s.from === 'coco'
              ? 'screen.data-prep.convert.pickCoco'
              : s.from === 'yolo'
                ? 'screen.data-prep.convert.pickYolo'
                : 'screen.data-prep.convert.pickLabelme',
          )}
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
              <dt>{t('screen.data-prep.convert.images')}</dt>
              <dd>{num(source.images)}</dd>
            </div>
            <div>
              <dt>{t('screen.data-prep.convert.objects')}</dt>
              <dd>{num(source.objects)}</dd>
            </div>
            <div>
              <dt>{t('screen.data-prep.convert.polygonObjects')}</dt>
              <dd>{num(source.polygons)}</dd>
            </div>
            <div>
              <dt>{t('screen.data-prep.convert.obbObjects')}</dt>
              <dd>{num(source.obb)}</dd>
            </div>
            <div>
              <dt>{t('screen.data-prep.convert.categories')}</dt>
              <dd>{num(source.categories)}</dd>
            </div>
          </dl>
          <WarningList warnings={source.warnings} t={t} num={num} />

          {target !== 'yolo-obb' && (
            <div className="field">
              <label className="check">
                <input
                  type="checkbox"
                  checked={s.polygons}
                  onChange={(e) => set({ polygons: e.target.checked })}
                  disabled={s.busy || source.polygons === 0}
                />
                {t('screen.data-prep.convert.polygons')}
              </label>
            </div>
          )}
          <div className="field">
            <span id="convert-output-label">{t('screen.data-prep.output')}</span>
            <bdi id="convert-output-path" className="path" dir="ltr">
              {source.outputParent}
            </bdi>
            <button type="button" onClick={pickOutput} disabled={s.busy} aria-describedby="convert-output-label convert-output-path">
              {t('screen.data-prep.changeOutput')}
            </button>
          </div>
          <p className="hint">{t(target === 'coco' ? 'screen.data-prep.convert.toCocoHint' : 'screen.data-prep.convert.toYoloHint')}</p>
          <div className="actions">
            <button type="button" className="primary" onClick={(e) => e.detail > 1 || convert()} disabled={s.busy}>
              {t('screen.data-prep.convert.run')}
            </button>
          </div>
        </>
      )}

      {s.busy && s.progress && (
        <div className="actions">
          {/* Without a count yet (total 0) the bar has no value, so it shows that work is going on. */}
          <progress
            max={s.progress.total || undefined}
            value={s.progress.total ? s.progress.done : undefined}
            aria-label={t(moduleKey('data-prep', 'slot.format-convert'))}
          />
          {s.progress.total > 0 && (
            <span>{fill(t('screen.data-prep.convert.progress'), { done: num(s.progress.done), total: num(s.progress.total) })}</span>
          )}
          <button type="button" onClick={() => bridge.cancelConvert()}>
            {t('screen.data-prep.cancel')}
          </button>
        </div>
      )}

      <div className="result" role="status">
        {s.cancelled && <p>{t('screen.data-prep.convert.cancelled')}</p>}
        {s.result && (
          <>
            <p>
              {fill(t('screen.data-prep.convert.done'), { images: num(s.result.images), objects: num(s.result.objects) })}{' '}
              <bdi className="path" dir="ltr">
                {s.result.outDir}
              </bdi>
            </p>
            <WarningList warnings={s.result.warnings} t={t} num={num} />
            <button type="button" onClick={() => bridge.openConvertOutputFolder()}>
              {t('screen.data-prep.openFolder')}
            </button>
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
