import { useSyncExternalStore } from 'react';
import {
  bridge,
  type ClassMapSpec,
  type ConvertWarnings,
  type MapPreview,
  type MapResult,
  type MapSource,
} from '../../bridge.ts';
import { fill, moduleKey, type Key, type Translate } from '../../i18n/index.ts';
import type { ScreenProps } from '../../screens.ts';

const CONVERT_ERRORS = ['CONVERT_INVALID', 'COCO_TOO_LARGE', 'NO_CLASSES', 'CONVERT_FAILED'] as const;
const MAP_ERRORS = ['MAP_INVALID', 'MAP_NO_CLASSES', 'SOURCE_LOST'] as const;
const WARNINGS = [
  'missingImage', 'unknownClass', 'badBox', 'badPolygon', 'crowd', 'rle', 'keypoints', 'multiPolygon', 'noSize', 'noLabels',
  'duplicateName', 'badName', 'boxPolygon',
] as const;
// Format names are proper names and stay the same in every language.
const FORMATS = [
  { value: 'yolo', label: 'YOLO' },
  { value: 'coco', label: 'COCO' },
] as const;
const MAX_TARGET_LEN = 256;
const PREVIEW_DEBOUNCE_MS = 120;

function errorKey(err: unknown): Key {
  const text = String(err);
  const mapCode = MAP_ERRORS.find((code) => text.includes(code));
  if (mapCode) return `screen.data-prep.classmap.error.${mapCode}` as Key;
  const convertCode = CONVERT_ERRORS.find((code) => text.includes(code));
  return `screen.data-prep.convert.error.${convertCode ?? 'CONVERT_FAILED'}` as Key;
}

type Row = {
  source: string;
  objects: number;
  target: string;
  drop: boolean;
};

// Tool state lives outside the component, like the other data-prep tools.
type State = {
  source: MapSource | null;
  rows: Row[];
  targetClasses: string[];
  defaultAction: 'keep' | 'drop';
  extraRules: Record<string, string | null>;
  target: 'yolo' | 'coco';
  polygons: boolean;
  emptyImages: 'keep' | 'drop';
  preview: MapPreview | null;
  previewError: Key | null;
  savedFile: string;
  busy: boolean;
  progress: { done: number; total: number } | null;
  cancelled: boolean;
  result: MapResult | null;
  resultTarget: 'yolo' | 'coco';
  error: Key | null;
};

let state: State = {
  source: null,
  rows: [],
  targetClasses: [],
  defaultAction: 'keep',
  extraRules: {},
  target: 'yolo',
  polygons: false,
  emptyImages: 'keep',
  preview: null,
  previewError: null,
  savedFile: '',
  busy: false,
  progress: null,
  cancelled: false,
  result: null,
  resultTarget: 'yolo',
  error: null,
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

bridge.onMapProgress((progress) => set({ progress }));

const rowInvalid = (row: Row) => !row.drop && (row.target.trim().length === 0 || row.target.trim().length > MAX_TARGET_LEN);

function buildSpec(s: State): ClassMapSpec {
  const rules: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(s.extraRules)) {
    Object.defineProperty(rules, key, { value, enumerable: true, writable: true, configurable: true });
  }
  for (const row of s.rows) {
    if (row.drop) {
      if (s.defaultAction === 'keep') {
        Object.defineProperty(rules, row.source, { value: null, enumerable: true, writable: true, configurable: true });
      }
    } else if (s.defaultAction === 'drop' || row.target !== row.source) {
      Object.defineProperty(rules, row.source, { value: row.target.trim(), enumerable: true, writable: true, configurable: true });
    }
  }
  return {
    schemaVersion: 1,
    defaultAction: s.defaultAction,
    emptyImages: s.emptyImages,
    ...(s.targetClasses.length > 0 ? { targetClasses: [...s.targetClasses] } : {}),
    rules,
  };
}

let previewSeq = 0;
let previewTimer: ReturnType<typeof setTimeout> | null = null;

function requestPreview(immediate = false) {
  const seq = ++previewSeq;
  if (previewTimer !== null) {
    clearTimeout(previewTimer);
    previewTimer = null;
  }
  if (!state.source || state.rows.some(rowInvalid)) {
    set({ preview: null, previewError: null });
    return;
  }
  const fetchPreview = async () => {
    previewTimer = null;
    if (!state.source || state.rows.some(rowInvalid)) return;
    try {
      const preview = await bridge.previewClassMap({ spec: buildSpec(state) });
      if (seq !== previewSeq) return;
      set({ preview, previewError: null });
    } catch (err) {
      if (seq !== previewSeq) return;
      if (String(err).includes('SOURCE_LOST')) {
        set({ source: null, rows: [], preview: null, previewError: null, result: null, error: errorKey(err) });
      } else {
        set({ preview: null, previewError: errorKey(err) });
      }
    }
  };
  if (immediate) void fetchPreview();
  else previewTimer = setTimeout(fetchPreview, PREVIEW_DEBOUNCE_MS);
}

async function run(task: () => Promise<Partial<State> | void>, after?: () => void) {
  set({ busy: true, error: null, cancelled: false, progress: null, savedFile: '' });
  try {
    const patch = await task();
    if (patch) set(patch);
    after?.();
  } catch (err) {
    if (String(err).includes('CANCELLED')) set({ cancelled: true, result: null });
    else if (String(err).includes('SOURCE_LOST')) {
      previewSeq++;
      if (previewTimer !== null) {
        clearTimeout(previewTimer);
        previewTimer = null;
      }
      set({ source: null, rows: [], preview: null, previewError: null, result: null, error: errorKey(err) });
    } else set({ error: errorKey(err) });
  } finally {
    set({ busy: false, progress: null });
  }
}

const pickSource = (from: 'coco' | 'yolo', filterName: string) => {
  let picked = false;
  return run(
    async () => {
      const source = await bridge.pickMapSource({ from, filterName });
      if (!source) return undefined;
      picked = true;
      return {
        source,
        rows: source.classes.map((c) => ({ source: c.name, objects: c.objects, target: c.name, drop: false })),
        targetClasses: [],
        defaultAction: 'keep',
        extraRules: {},
        target: source.from,
        polygons: source.polygons > 0,
        emptyImages: 'keep',
        preview: null,
        previewError: null,
        result: null,
      };
    },
    () => {
      if (picked) requestPreview(true);
    },
  );
};

const pickOutput = () =>
  run(async () => {
    const folder = await bridge.pickMapOutputFolder();
    return folder && state.source ? { source: { ...state.source, outputParent: folder } } : undefined;
  });

const loadMap = (filterName: string) => {
  let loaded = false;
  return run(
    async () => {
      const spec = await bridge.loadClassMap({ filterName });
      if (!spec || !state.source) return undefined;
      loaded = true;
      const defaultAction = spec.defaultAction ?? 'keep';
      const emptyImages = spec.emptyImages ?? 'keep';
      const targetClasses = spec.targetClasses ? [...spec.targetClasses] : [];
      const sourceNames = new Set(state.source.classes.map((c) => c.name));
      const extraRules: Record<string, string | null> = {};
      for (const [key, value] of Object.entries(spec.rules)) {
        if (!sourceNames.has(key)) {
          Object.defineProperty(extraRules, key, { value, enumerable: true, writable: true, configurable: true });
        }
      }
      const rows: Row[] = state.source.classes.map((c) => {
        if (Object.hasOwn(spec.rules, c.name)) {
          const target = spec.rules[c.name];
          return target === null
            ? { source: c.name, objects: c.objects, target: c.name, drop: true }
            : { source: c.name, objects: c.objects, target, drop: false };
        }
        return { source: c.name, objects: c.objects, target: c.name, drop: defaultAction === 'drop' };
      });
      return { rows, targetClasses, defaultAction, extraRules, emptyImages, result: null };
    },
    () => {
      if (loaded) requestPreview(true);
    },
  );
};

const saveMap = (filterName: string) =>
  run(async () => {
    const saved = await bridge.saveClassMap({ spec: buildSpec(state), filterName });
    return saved ? { savedFile: saved } : undefined;
  });

const applyMap = () =>
  run(async () => {
    const target = state.target;
    set({ result: null });
    const result = await bridge.runClassMap({ target, polygons: state.polygons, spec: buildSpec(state) });
    return { result, resultTarget: target };
  });

function updateRow(index: number, patch: Partial<Pick<Row, 'target' | 'drop'>>) {
  const rows = state.rows.map((row, i) => (i === index ? { ...row, ...patch } : row));
  set({ rows, savedFile: '', error: null });
  requestPreview(false);
}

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

// Data prep: rename, merge or drop classes in one COCO JSON or YOLO dataset, with portable class-map.json and preview.
export default function ClassMapTool({ t, lang }: ScreenProps) {
  const s = useSyncExternalStore(subscribe, () => state);
  const num = new Intl.NumberFormat(lang).format;
  const list = (items: string[]) => new Intl.ListFormat(lang, { style: 'narrow', type: 'conjunction' }).format(items);
  const { source, result } = s;
  const title = t(moduleKey('data-prep', 'slot.class-map'));
  const hasInvalidTarget = s.rows.some(rowInvalid);
  const unusedRules = s.preview ? s.preview.unusedRules : Object.keys(s.extraRules);
  const previewBase = s.target === 'yolo' ? 0 : 1;
  const resultBase = s.resultTarget === 'yolo' ? 0 : 1;

  return (
    <section className="tool" id="classmap-tool" aria-labelledby="classmap-title">
      <h2 id="classmap-title">{title}</h2>
      <p className="hint">{t('screen.data-prep.classmap.intro')}</p>
      <div className="actions">
        <button type="button" onClick={() => pickSource('coco', t('screen.data-prep.convert.jsonFiles'))} disabled={s.busy}>
          {t('screen.data-prep.convert.pickCoco')}
        </button>
        <button type="button" onClick={() => pickSource('yolo', '')} disabled={s.busy}>
          {t('screen.data-prep.convert.pickYolo')}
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
              <dt>{t('screen.data-prep.convert.categories')}</dt>
              <dd>{num(source.categories)}</dd>
            </div>
          </dl>
          <WarningList warnings={source.warnings} t={t} num={num} />

          {source.collisions.length > 0 && (
            <div className="map-notice">
              <p>{t('screen.data-prep.classmap.collisions')}</p>
              <ul>
                {source.collisions.map((group, idx) => (
                  <li key={idx}>{list(group)}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="actions">
            <button type="button" onClick={() => loadMap(t('screen.data-prep.classmap.mapFiles'))} disabled={s.busy}>
              {t('screen.data-prep.classmap.loadMap')}
            </button>
            <button type="button" onClick={() => saveMap(t('screen.data-prep.classmap.mapFiles'))} disabled={s.busy || hasInvalidTarget}>
              {t('screen.data-prep.classmap.saveMap')}
            </button>
            {s.savedFile && (
              <span className="hint">
                {t('screen.data-prep.classmap.saved')} <bdi dir="ltr">{s.savedFile}</bdi>
              </span>
            )}
          </div>

          {unusedRules.length > 0 && (
            <p className="hint">{fill(t('screen.data-prep.classmap.unusedRules'), { names: list(unusedRules) })}</p>
          )}

          <div className="table-wrap">
            <table id="classmap-table" className="map-table">
              <caption>{t('screen.data-prep.classmap.tableCaption')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('screen.data-prep.classmap.colSource')}</th>
                  <th scope="col">{t('screen.data-prep.convert.objects')}</th>
                  <th scope="col">{t('screen.data-prep.classmap.colTarget')}</th>
                  <th scope="col">{t('screen.data-prep.classmap.colDrop')}</th>
                </tr>
              </thead>
              <tbody>
                {s.rows.map((row, i) => (
                  <tr key={i}>
                    <td>
                      <bdi>{row.source}</bdi>
                    </td>
                    <td>{num(row.objects)}</td>
                    <td>
                      <input
                        id={`classmap-target-${i}`}
                        type="text"
                        value={row.target}
                        maxLength={MAX_TARGET_LEN}
                        onChange={(e) => updateRow(i, { target: e.target.value })}
                        disabled={s.busy || row.drop}
                        aria-label={fill(t('screen.data-prep.classmap.targetFor'), { name: row.source })}
                        aria-invalid={rowInvalid(row) ? true : undefined}
                      />
                    </td>
                    <td>
                      <input
                        id={`classmap-drop-${i}`}
                        type="checkbox"
                        checked={row.drop}
                        onChange={(e) => updateRow(i, { drop: e.target.checked })}
                        disabled={s.busy}
                        aria-label={fill(t('screen.data-prep.classmap.dropFor'), { name: row.source })}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {hasInvalidTarget && <p className="hint error">{t('screen.data-prep.classmap.emptyTarget')}</p>}

          <div className="map-preview">
            <h3>{t('screen.data-prep.classmap.previewTitle')}</h3>
            {s.previewError && <p className="hint error">{t(s.previewError)}</p>}
            {s.preview && (
              <>
                <ul id="classmap-preview" className="map-list">
                  {s.preview.classes.map((c, i) => (
                    <li key={c.name}>
                      {fill(t('screen.data-prep.classmap.idPrefix'), { id: num(i + previewBase) })}{' '}
                      <bdi>{c.name}</bdi>{' '}
                      {fill(t('screen.data-prep.classmap.countTag'), { count: num(c.objects) })}
                    </li>
                  ))}
                </ul>
                <p className="hint">{fill(t('screen.data-prep.classmap.droppedObjects'), { count: num(s.preview.droppedObjects) })}</p>
                {s.preview.emptyTargets.length > 0 && (
                  <p className="hint">{fill(t('screen.data-prep.classmap.emptyTargets'), { names: list(s.preview.emptyTargets) })}</p>
                )}
              </>
            )}
          </div>

          <div className="field">
            <label htmlFor="classmap-format">{t('screen.data-prep.classmap.format')}</label>
            <select
              id="classmap-format"
              value={s.target}
              onChange={(e) => set({ target: e.target.value as 'yolo' | 'coco' })}
              disabled={s.busy}
            >
              {FORMATS.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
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
          <div className="field">
            <label htmlFor="classmap-empty">{t('screen.data-prep.classmap.emptyImages')}</label>
            <select
              id="classmap-empty"
              value={s.emptyImages}
              onChange={(e) => set({ emptyImages: e.target.value as 'keep' | 'drop', savedFile: '' })}
              disabled={s.busy}
            >
              <option value="keep">{t('screen.data-prep.classmap.emptyImages.keep')}</option>
              <option value="drop">{t('screen.data-prep.classmap.emptyImages.drop')}</option>
            </select>
          </div>
          <div className="field">
            <span id="classmap-output-label">{t('screen.data-prep.output')}</span>
            <bdi id="classmap-output-path" className="path" dir="ltr">
              {source.outputParent}
            </bdi>
            <button type="button" onClick={pickOutput} disabled={s.busy} aria-describedby="classmap-output-label classmap-output-path">
              {t('screen.data-prep.changeOutput')}
            </button>
          </div>
          <p className="hint">{t('screen.data-prep.classmap.outputHint')}</p>
          <div className="actions">
            <button
              type="button"
              className="primary"
              onClick={(e) => e.detail > 1 || applyMap()}
              disabled={s.busy || hasInvalidTarget}
            >
              {t('screen.data-prep.classmap.run')}
            </button>
          </div>
        </>
      )}

      {s.busy && s.progress && (
        <div className="actions">
          <progress max={s.progress.total || undefined} value={s.progress.total ? s.progress.done : undefined} aria-label={title} />
          {s.progress.total > 0 && (
            <span>{fill(t('screen.data-prep.convert.progress'), { done: num(s.progress.done), total: num(s.progress.total) })}</span>
          )}
          <button type="button" onClick={() => bridge.cancelClassMap()}>
            {t('screen.data-prep.cancel')}
          </button>
        </div>
      )}

      <div className="result" role="status">
        {s.cancelled && <p>{t('screen.data-prep.convert.cancelled')}</p>}
        {result && (
          <>
            <p>
              {fill(t('screen.data-prep.classmap.done'), { images: num(result.images), objects: num(result.objects) })}{' '}
              <bdi className="path" dir="ltr">
                {result.outDir}
              </bdi>
            </p>
            <p className="hint">{t('screen.data-prep.classmap.resultClasses')}</p>
            <ul className="map-list">
              {result.mapping.classes.map((c, i) => (
                <li key={c.name}>
                  {fill(t('screen.data-prep.classmap.idPrefix'), { id: num(i + resultBase) })}{' '}
                  <bdi>{c.name}</bdi>{' '}
                  {fill(t('screen.data-prep.classmap.countTag'), { count: num(c.objects) })}
                </li>
              ))}
            </ul>
            <p>{fill(t('screen.data-prep.classmap.droppedObjects'), { count: num(result.mapping.droppedObjects) })}</p>
            <p>{fill(t('screen.data-prep.classmap.becameEmpty'), { count: num(result.mapping.becameEmpty) })}</p>
            <p>{fill(t('screen.data-prep.classmap.droppedImages'), { count: num(result.mapping.droppedImages) })}</p>
            {result.mapping.emptyTargets.length > 0 && (
              <p className="hint">{fill(t('screen.data-prep.classmap.emptyTargets'), { names: list(result.mapping.emptyTargets) })}</p>
            )}
            <WarningList warnings={result.warnings} t={t} num={num} />
            <button type="button" onClick={() => bridge.openMapOutputFolder()}>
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
