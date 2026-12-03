// 3D cuboid labeling editor (module `pointcloud-3d`, slot `bbox-3d`).
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Pc3dCuboid, Pc3dFolder } from '../../bridge.ts';
import { fill, type Lang, type Translate } from '../../i18n/index.ts';
import CuboidViews from './CuboidViews.tsx';
import type { ColorMode } from './gl/renderer.ts';
import { absoluteToRelativeZ, relativeToAbsoluteZ } from './pc3d-core.ts';
import Pc3dExportPanel from './Pc3dExportPanel.tsx';
import Pc3dView from './Pc3dView.tsx';
import * as store from './store.ts';

export type Pc3dSlot = 'bbox-3d' | 'segmentation-3d' | 'mesh';

const ROW = 30;
const DEG = Math.PI / 180;
const COLOR_MODES: readonly ColorMode[] = ['class', 'height', 'intensity', 'rgb'];

const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    (el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'range'].includes((el as HTMLInputElement).type)));

function FileList({ folder, index, t }: { folder: Pc3dFolder; index: number; t: Translate }) {
  const ref = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [top, setTop] = useState(0);

  const rows = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    return q ? folder.files.flatMap((f, i) => (f.name.toLocaleLowerCase().includes(q) ? [i] : [])) : null;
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

  const first = Math.max(0, Math.floor(top / ROW) - 8);
  const last = Math.min(count, first + 36);

  return (
    <section className="pc3d-panel">
      <h2 className="pc3d-panel-title">{t('screen.pointcloud-3d.files')}</h2>
      <input
        type="search"
        className="dock-search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t('screen.image-2d.search')}
        aria-label={t('screen.image-2d.search')}
      />
      <div ref={ref} className="editor-files pc3d-files" onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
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
                  title={file.name}
                >
                  <span
                    className={file.labeled ? 'editor-mark on' : 'editor-mark'}
                    title={file.labeled ? t('screen.image-2d.labeled') : undefined}
                  >
                    {file.labeled ? '✓' : ''}
                  </span>
                  <bdi dir="ltr" className="editor-name">
                    {file.name}
                  </bdi>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

function NumericField({
  label,
  value,
  step,
  action,
  disabled,
  onCommit,
}: {
  label: string;
  value: number;
  step: number;
  action: string;
  disabled: boolean;
  onCommit: (v: number) => void;
}) {
  const formatted = Number.isFinite(value) ? String(Math.round(value * 1000) / 1000) : '0';
  const [draft, setDraft] = useState(formatted);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setDraft(formatted);
  }, [formatted, focused]);

  const commit = (raw: string) => {
    const n = Number(raw);
    if (raw.trim() !== '' && Number.isFinite(n)) onCommit(n);
    else setDraft(formatted);
  };

  return (
    <label className="pc3d-num-field">
      <span>{label}</span>
      <input
        type="number"
        dir="ltr"
        step={step}
        value={draft}
        disabled={disabled}
        data-action={action}
        onFocus={() => setFocused(true)}
        onChange={(e) => {
          const next = e.target.value;
          setDraft(next);
          const n = Number(next);
          if (next.trim() !== '' && Number.isFinite(n)) onCommit(n);
        }}
        onBlur={() => {
          setFocused(false);
          commit(draft);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            commit(draft);
            (e.target as HTMLInputElement).blur();
          } else if (e.key === 'Escape') {
            setDraft(formatted);
            (e.target as HTMLInputElement).blur();
          }
        }}
      />
    </label>
  );
}

export default function Pc3dEditor({ t, lang, slot }: { t: Translate; lang: Lang; slot: Pc3dSlot }) {
  const s = useSyncExternalStore(store.subscribe, store.getState);
  const num = useMemo(() => new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format, [lang]);
  const intNum = useMemo(() => new Intl.NumberFormat(lang, { maximumFractionDigits: 0 }).format, [lang]);
  const pctNum = useMemo(
    () => new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 1 }).format,
    [lang],
  );
  const [newClassName, setNewClassName] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const isSeg = slot === 'segmentation-3d';

  // Default to class coloring when switching into the segmentation slot so painted classes are visible immediately.
  useEffect(() => {
    if (slot === 'segmentation-3d') {
      store.setColorMode('class');
    }
  }, [slot]);

  const classColorByName = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of s.classes ?? []) map.set(c.name, c.color);
    return map;
  }, [s.classes]);

  const sel = useMemo(
    () => (s.selectedId !== null ? s.cuboids.find((c) => c.id === s.selectedId) ?? null : null),
    [s.cuboids, s.selectedId],
  );

  const labelOptions = useMemo(() => {
    const out = (s.classes ?? []).map((c) => c.name);
    if (sel && !out.includes(sel.label)) out.push(sel.label);
    if (out.length === 0) out.push('object');
    return out;
  }, [s.classes, sel]);

  const activeClassId = s.activeClassId ?? s.classes?.[0]?.id ?? 1;
  const activeClassInstances = useMemo(
    () => s.instances.filter((inst) => inst.classId === activeClassId),
    [s.instances, activeClassId],
  );

  // Global keyboard shortcuts (ignored when typing in inputs/selects, except Ctrl+S & Escape).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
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

      if (ctrl) {
        if (e.code === 'KeyZ') {
          return run(isSeg ? (e.shiftKey ? store.redoSeg : store.undoSeg) : e.shiftKey ? store.redo : store.undo);
        }
        if (e.code === 'KeyY') return run(isSeg ? store.redoSeg : store.redo);
        return;
      }

      if (e.code === 'PageUp') return run(() => void store.stepFile(-1));
      if (e.code === 'PageDown') return run(() => void store.stepFile(1));
      if (e.code === 'KeyT' && !e.altKey) return run(store.toggleViewMode);
      if (e.code === 'Escape') return run(() => store.selectCuboid(null));

      if (isSeg) {
        if (e.altKey) return;
        if (e.code === 'KeyL') return run(() => store.setSegShape('lasso'));
        if (e.code === 'KeyR') return run(() => store.setSegShape('rect'));
        if (e.code === 'KeyB') return run(() => store.setSegShape('brush'));
        if (e.code === 'KeyE') return run(store.toggleSegEraser);
        if (e.code === 'KeyH') return run(store.toggleHideLabeled);
        if (e.code === 'KeyN') return run(() => void store.createInstance());
        if (e.code.startsWith('Digit') && e.code.length === 6) {
          const digit = Number(e.code[5]);
          if (digit >= 1 && digit <= 9) {
            const cls = store.getState().classes?.[digit - 1];
            if (cls) return run(() => store.selectClass(cls.id));
          }
        }
        return;
      }

      if (e.code === 'KeyV' && !e.altKey) return run(() => store.setTool('select'));
      if (e.code === 'KeyC' && !e.altKey) return run(() => store.setTool('cuboid'));

      const st = store.getState();
      if (st.selectedId === null || !store.editable()) return;

      const step = e.shiftKey ? 1.0 : 0.1;
      if (e.altKey) {
        if (e.code === 'ArrowUp') return run(() => store.nudgeSelectedLocal(0, 0, step));
        if (e.code === 'ArrowDown') return run(() => store.nudgeSelectedLocal(0, 0, -step));
        return;
      }

      if (e.code === 'ArrowUp') return run(() => store.nudgeSelectedLocal(step, 0, 0));
      if (e.code === 'ArrowDown') return run(() => store.nudgeSelectedLocal(-step, 0, 0));
      if (e.code === 'ArrowLeft') return run(() => store.nudgeSelectedLocal(0, step, 0));
      if (e.code === 'ArrowRight') return run(() => store.nudgeSelectedLocal(0, -step, 0));
      if (e.code === 'KeyQ') return run(() => store.rotateSelectedYaw((e.shiftKey ? 15 : 1) * DEG));
      if (e.code === 'KeyE') return run(() => store.rotateSelectedYaw(-(e.shiftKey ? 15 : 1) * DEG));
      if (e.code === 'KeyF') return run(() => void store.fitSelected());
      if (e.code === 'Delete' || e.code === 'Backspace') return run(store.deleteSelected);
    };
    addEventListener('keydown', onKeyDown);
    return () => removeEventListener('keydown', onKeyDown);
  }, [isSeg]);

  const cuboidsDataAttr = useMemo(
    () =>
      JSON.stringify(
        s.cuboids.map((c) => ({
          id: c.id,
          label: c.label,
          center: c.center,
          size: c.size,
          yaw: c.yaw,
          inside: s.insideCounts[c.id] ?? 0,
        })),
      ),
    [s.cuboids, s.insideCounts],
  );

  const labelCountsAttr = useMemo(() => JSON.stringify(s.labelCounts), [s.labelCounts]);
  const instancesAttr = useMemo(() => JSON.stringify(s.instances), [s.instances]);
  const originAttr = useMemo(() => (s.cloudMeta ? JSON.stringify(s.cloudMeta.origin) : ''), [s.cloudMeta]);
  const file = s.folder?.files[s.index];
  const canEdit = store.editable();
  const selInside = sel ? s.insideCounts[sel.id] ?? 0 : 0;
  const visibleRows = s.cloudMeta?.visibleRows ?? 0;
  const labeledRatio = visibleRows > 0 ? s.labeledCount / visibleRows : 0;
  const unlabeledCount = s.labelCounts[0] ?? 0;
  const originZ = s.cloudMeta?.origin[2] ?? 0;
  const zClipAbsMinBound = relativeToAbsoluteZ(s.zClipBounds[0], originZ);
  const zClipAbsMaxBound = relativeToAbsoluteZ(s.zClipBounds[1], originZ);
  const zClipAbsMin = relativeToAbsoluteZ(s.zClip[0], originZ);
  const zClipAbsMax = relativeToAbsoluteZ(s.zClip[1], originZ);

  const submitNewClass = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await store.addClass(newClassName);
    if (ok) setNewClassName('');
  };

  const updateSelCenter = (axis: 0 | 1 | 2, val: number) => {
    if (!sel) return;
    const next: [number, number, number] = [sel.center[0], sel.center[1], sel.center[2]];
    next[axis] = val;
    store.updateCuboid(sel.id, { center: next });
  };

  const updateSelSize = (axis: 0 | 1 | 2, val: number) => {
    if (!sel) return;
    const next: [number, number, number] = [sel.size[0], sel.size[1], sel.size[2]];
    next[axis] = val;
    store.updateCuboid(sel.id, { size: next });
  };

  return (
    <div
      className="pc3d-editor"
      data-slot={slot}
      data-file={file?.name ?? ''}
      data-cuboids={cuboidsDataAttr}
      data-selected={s.selectedId !== null ? String(s.selectedId) : ''}
      data-label-counts={labelCountsAttr}
      data-labeled={String(s.labeledCount)}
      data-last-op-ms={s.lastOpMs !== null ? String(s.lastOpMs) : ''}
      data-instances={instancesAttr}
      data-save={s.save}
      data-load-ms={s.loadMs !== null ? String(s.loadMs) : ''}
      data-origin={originAttr}
    >
      <div className="editor-notices">
        {s.error && (
          <p className="hint error" role="alert">
            {t(s.error)}
            {s.save === 'error' && (
              <>
                {' '}
                <button type="button" data-action="reload" onClick={() => void store.reload()}>
                  {t('screen.image-2d.reload')}
                </button>
              </>
            )}
          </p>
        )}
        {s.readOnly && s.readOnly !== s.error && (
          <p className="hint" role="alert">
            <strong>{t('screen.image-2d.readOnly')}:</strong> {t(s.readOnly)}{' '}
            <button type="button" data-action="reload" onClick={() => void store.reload()}>
              {t('screen.image-2d.reload')}
            </button>
          </p>
        )}
        {s.folder && s.classes === null && !s.classesError && (
          <p className="hint pc3d-classes-banner" role="status">
            <span>{t('screen.pointcloud-3d.noClasses')}</span>{' '}
            <button type="button" data-action="create-classes" onClick={() => void store.createClasses()}>
              {t('screen.pointcloud-3d.createClasses')}
            </button>
          </p>
        )}
        {s.classesError && (
          <p className="hint error" role="alert">
            {t(s.classesError)}
          </p>
        )}
        {s.folder?.truncated && (
          <p className="hint">{fill(t('screen.pointcloud-3d.truncated'), { count: intNum(s.folder.files.length) })}</p>
        )}
        {s.notice && (
          <p className="hint" role="status">
            {s.notice.values
              ? fill(
                  t(s.notice.key),
                  Object.fromEntries(
                    Object.entries(s.notice.values).map(([k, v]) => [k, typeof v === 'number' ? num(v) : v]),
                  ),
                )
              : t(s.notice.key)}
          </p>
        )}
      </div>

      {!s.folder ? (
        <div className="editor-empty">
          <p>{isSeg ? t('screen.pointcloud-3d.emptySeg') : t('screen.pointcloud-3d.empty')}</p>
          <p className="hint">{isSeg ? t('screen.pointcloud-3d.formatInfoSeg') : t('screen.pointcloud-3d.formatInfo')}</p>
          <button
            type="button"
            className="primary"
            data-action="open-folder"
            onClick={() => void store.openFolder()}
            disabled={s.loading}
          >
            {t('screen.image-2d.openFolder')}
          </button>
        </div>
      ) : (
        <>
          <div className="pc3d-toolbar" role="toolbar" aria-label={t('screen.pointcloud-3d.toolbar')}>
            <button
              type="button"
              className="pc3d-btn"
              data-action="open-folder"
              onClick={() => void store.openFolder()}
              disabled={s.loading}
            >
              {t('screen.image-2d.openFolder')}
            </button>
            <button
              type="button"
              className="pc3d-btn pc3d-dense"
              data-action="prev-file"
              onClick={() => void store.stepFile(-1)}
              disabled={s.index === 0 || s.loading}
              aria-label={t('screen.image-2d.prev')}
              title={`${t('screen.image-2d.prev')} (PageUp)`}
            >
              ‹
            </button>
            <span className="pc3d-pos">
              <bdi dir="ltr">
                {intNum(s.index + 1)} / {intNum(s.folder.files.length)}
              </bdi>
            </span>
            <button
              type="button"
              className="pc3d-btn pc3d-dense"
              data-action="next-file"
              onClick={() => void store.stepFile(1)}
              disabled={s.index >= s.folder.files.length - 1 || s.loading}
              aria-label={t('screen.image-2d.next')}
              title={`${t('screen.image-2d.next')} (PageDown)`}
            >
              ›
            </button>

            <button
              type="button"
              className="pc3d-btn"
              data-action="view-toggle"
              aria-pressed={s.viewMode === 'top'}
              onClick={store.toggleViewMode}
              title={`${t('screen.pointcloud-3d.viewToggle')} (T)`}
            >
              {s.viewMode === 'top' ? t('screen.pointcloud-3d.view.top') : t('screen.pointcloud-3d.view.perspective')}
            </button>

            <label className="pc3d-inline">
              <span>{t('screen.pointcloud-3d.colorMode')}</span>
              <select
                data-action="color-mode"
                value={s.colorMode}
                onChange={(e) => store.setColorMode(e.target.value as ColorMode)}
              >
                {COLOR_MODES.map((m) => (
                  <option key={m} value={m}>
                    {t(`screen.pointcloud-3d.color.${m}`)}
                  </option>
                ))}
              </select>
            </label>

            <label className="pc3d-inline">
              <span>{t('screen.pointcloud-3d.pointSize')}</span>
              <input
                type="number"
                dir="ltr"
                className="pc3d-ptsize"
                data-action="point-size"
                min={1}
                max={8}
                step={1}
                value={s.pointSize}
                onChange={(e) => store.setPointSize(Number(e.target.value))}
              />
            </label>

            {isSeg ? (
              <>
                <button
                  type="button"
                  className="pc3d-btn"
                  data-action="tool-lasso"
                  aria-pressed={s.segShape === 'lasso' && s.segMode === 'paint'}
                  onClick={() => store.setSegShape('lasso')}
                  title={`${t('screen.pointcloud-3d.tool.lasso')} (L)`}
                >
                  {t('screen.pointcloud-3d.tool.lasso')}
                </button>
                <button
                  type="button"
                  className="pc3d-btn"
                  data-action="tool-rect"
                  aria-pressed={s.segShape === 'rect' && s.segMode === 'paint'}
                  onClick={() => store.setSegShape('rect')}
                  title={`${t('screen.pointcloud-3d.tool.rect')} (R)`}
                >
                  {t('screen.pointcloud-3d.tool.rect')}
                </button>
                <button
                  type="button"
                  className="pc3d-btn"
                  data-action="tool-brush"
                  aria-pressed={s.segShape === 'brush' && s.segMode === 'paint'}
                  onClick={() => store.setSegShape('brush')}
                  title={`${t('screen.pointcloud-3d.tool.brush')} (B)`}
                >
                  {t('screen.pointcloud-3d.tool.brush')}
                </button>
                <button
                  type="button"
                  className="pc3d-btn"
                  data-action="tool-eraser"
                  aria-pressed={s.segMode === 'erase'}
                  onClick={store.toggleSegEraser}
                  title={`${t('screen.pointcloud-3d.tool.eraser')} (E)`}
                >
                  {t('screen.pointcloud-3d.tool.eraser')}
                </button>

                <label className="pc3d-inline pc3d-slider-inline">
                  <span>{t('screen.pointcloud-3d.brushSize')}</span>
                  <input
                    type="range"
                    className="pc3d-range"
                    data-action="brush-size"
                    min={4}
                    max={120}
                    step={1}
                    value={s.brushRadius}
                    onInput={(e) => store.setBrushRadius(Number(e.currentTarget.value))}
                    onChange={(e) => store.setBrushRadius(Number(e.currentTarget.value))}
                  />
                  <bdi dir="ltr" className="pc3d-pos">
                    {intNum(s.brushRadius)}px
                  </bdi>
                </label>

                <button
                  type="button"
                  className="pc3d-btn"
                  data-action="protect"
                  aria-pressed={s.protectMode}
                  onClick={store.toggleProtectMode}
                  title={t('screen.pointcloud-3d.protectTitle')}
                >
                  {t('screen.pointcloud-3d.protect')}
                </button>
                <button
                  type="button"
                  className="pc3d-btn"
                  data-action="hide-labeled"
                  aria-pressed={s.hideLabeled}
                  onClick={store.toggleHideLabeled}
                  title={`${t('screen.pointcloud-3d.hideLabeled')} (H)`}
                >
                  {t('screen.pointcloud-3d.hideLabeled')}
                </button>
                <button
                  type="button"
                  className="pc3d-btn"
                  data-action="highlight-unlabeled"
                  aria-pressed={s.highlightUnlabeled}
                  onClick={store.toggleHighlightUnlabeled}
                >
                  {t('screen.pointcloud-3d.highlightUnlabeled')}
                </button>
                <button
                  type="button"
                  className="pc3d-btn"
                  data-action="paint-cuboid"
                  disabled={!canEdit || !sel}
                  onClick={() => void store.paintInsideSelectedCuboid()}
                >
                  {t('screen.pointcloud-3d.paintCuboid')}
                </button>

                <button
                  type="button"
                  className="pc3d-btn"
                  data-action="undo"
                  disabled={!canEdit || s.segUndo.length === 0}
                  onClick={store.undoSeg}
                  title={`${t('screen.image-2d.undo')} (Ctrl+Z)`}
                >
                  {t('screen.image-2d.undo')}
                </button>
                <button
                  type="button"
                  className="pc3d-btn"
                  data-action="redo"
                  disabled={!canEdit || s.segRedo.length === 0}
                  onClick={store.redoSeg}
                  title={`${t('screen.image-2d.redo')} (Ctrl+Y)`}
                >
                  {t('screen.image-2d.redo')}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="pc3d-btn"
                  data-action="tool-select"
                  aria-pressed={s.tool === 'select'}
                  onClick={() => store.setTool('select')}
                  title={`${t('screen.pointcloud-3d.tool.select')} (V)`}
                >
                  {t('screen.pointcloud-3d.tool.select')}
                </button>
                <button
                  type="button"
                  className="pc3d-btn"
                  data-action="tool-cuboid"
                  aria-pressed={s.tool === 'cuboid'}
                  disabled={!canEdit}
                  onClick={() => store.setTool('cuboid')}
                  title={`${t('screen.pointcloud-3d.tool.cuboid')} (C)`}
                >
                  {t('screen.pointcloud-3d.tool.cuboid')}
                </button>

                <button
                  type="button"
                  className="pc3d-btn"
                  data-action="fit"
                  disabled={!canEdit || !sel}
                  onClick={() => void store.fitSelected()}
                  title={`${t('screen.pointcloud-3d.fit')} (F)`}
                >
                  {t('screen.pointcloud-3d.fit')}
                </button>
                <button
                  type="button"
                  className="pc3d-btn"
                  data-action="copy-prev"
                  disabled={!canEdit || s.index === 0}
                  onClick={() => void store.copyFromPrevious()}
                >
                  {t('screen.pointcloud-3d.copyPrev')}
                </button>

                <button
                  type="button"
                  className="pc3d-btn"
                  data-action="undo"
                  disabled={!canEdit || s.undo.length === 0}
                  onClick={store.undo}
                  title={`${t('screen.image-2d.undo')} (Ctrl+Z)`}
                >
                  {t('screen.image-2d.undo')}
                </button>
                <button
                  type="button"
                  className="pc3d-btn"
                  data-action="redo"
                  disabled={!canEdit || s.redo.length === 0}
                  onClick={store.redo}
                  title={`${t('screen.image-2d.redo')} (Ctrl+Y)`}
                >
                  {t('screen.image-2d.redo')}
                </button>
                <button
                  type="button"
                  className="pc3d-btn"
                  data-action="delete"
                  disabled={!canEdit || !sel}
                  onClick={store.deleteSelected}
                  title={`${t('screen.pointcloud-3d.delete')} (Delete)`}
                >
                  {t('screen.pointcloud-3d.delete')}
                </button>
              </>
            )}

            <button
              type="button"
              className="pc3d-btn"
              data-action="export"
              aria-expanded={exportOpen}
              onClick={() => setExportOpen((v) => !v)}
            >
              {t('screen.pointcloud-3d.export')}
            </button>

            <span role="status" className={s.save === 'error' ? 'editor-save error' : 'editor-save'}>
              {t(`screen.image-2d.save.${s.save}`)}
            </span>
          </div>

          <Pc3dExportPanel
            t={t}
            lang={lang}
            slot={slot}
            folderId={s.folder.folderId}
            saveNow={store.saveNow}
            open={exportOpen}
            onClose={() => setExportOpen(false)}
          />

          {s.loading && (
            <div className="pc3d-progress-row">
              <progress
                value={s.progress?.phase === 'open' && s.progress.total > 0 ? s.progress.done : undefined}
                max={s.progress?.phase === 'open' && s.progress.total > 0 ? s.progress.total : undefined}
                aria-label={t('screen.pointcloud-3d.loading')}
              />
              <button type="button" className="pc3d-btn" data-action="cancel" onClick={() => void store.cancelWork()}>
                {t('screen.pointcloud-3d.cancel')}
              </button>
            </div>
          )}

          <div className="pc3d-workspace">
            <aside className="pc3d-start">
              <FileList folder={s.folder} index={s.index} t={t} />

              <section className="pc3d-panel">
                <h2 className="pc3d-panel-title">{t('screen.pointcloud-3d.classes')}</h2>
                {s.classes && s.classes.length > 0 && (
                  <ul className="pc3d-class-list">
                    {s.classes.map((cls, idx) => {
                      const cnt = s.labelCounts[cls.id] ?? 0;
                      return (
                        <li key={cls.id}>
                          <button
                            type="button"
                            className="editor-item"
                            data-action="class"
                            data-class-id={cls.id}
                            aria-pressed={s.activeClassId === cls.id}
                            onClick={() => store.selectClass(cls.id)}
                          >
                            <span className="pc3d-swatch" style={{ background: cls.color }} aria-hidden="true" />
                            {isSeg && idx < 9 && (
                              <span className="pc3d-key-hint" aria-hidden="true">
                                {idx + 1}
                              </span>
                            )}
                            <span className="editor-name">{cls.name}</span>
                            {isSeg && <span className="pc3d-badge-count">{intNum(cnt)}</span>}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <form className="pc3d-add-class" onSubmit={submitNewClass}>
                  <input
                    type="text"
                    value={newClassName}
                    onChange={(e) => setNewClassName(e.target.value)}
                    placeholder={t('screen.pointcloud-3d.newClassPlaceholder')}
                    aria-label={t('screen.pointcloud-3d.newClassPlaceholder')}
                    data-action="class-name"
                    maxLength={64}
                  />
                  <button
                    type="submit"
                    className="pc3d-btn"
                    data-action="add-class"
                    disabled={newClassName.trim().length === 0}
                  >
                    {t('screen.pointcloud-3d.addClass')}
                  </button>
                </form>
              </section>
            </aside>

            <div className="pc3d-center">
              <Pc3dView t={t} slot={slot} />
              {s.cloudMeta && (
                <div className="pc3d-status">
                  <bdi dir="ltr" className="editor-file" title={s.cloudMeta.name}>
                    {s.cloudMeta.name}
                  </bdi>
                  <span>{fill(t('screen.pointcloud-3d.pointsCount'), { count: intNum(s.cloudMeta.visibleRows) })}</span>
                  {isSeg ? (
                    <span>
                      {fill(t('screen.pointcloud-3d.labeledPercent'), {
                        count: intNum(s.labeledCount),
                        percent: pctNum(labeledRatio),
                      })}
                    </span>
                  ) : (
                    <span>{fill(t('screen.pointcloud-3d.cuboidsCount'), { count: intNum(s.cuboids.length) })}</span>
                  )}
                </div>
              )}
            </div>

            <aside className="pc3d-end">
              {isSeg && (
                <>
                  <section className="pc3d-panel">
                    <h2 className="pc3d-panel-title">{t('screen.pointcloud-3d.summary')}</h2>
                    <div className="pc3d-seg-stats">
                      <span>
                        {fill(t('screen.pointcloud-3d.labeledPercent'), {
                          count: intNum(s.labeledCount),
                          percent: pctNum(labeledRatio),
                        })}
                      </span>
                      <span className="hint">
                        {t('screen.pointcloud-3d.unlabeled')}: {intNum(unlabeledCount)}
                      </span>
                    </div>
                  </section>

                  <section className="pc3d-panel">
                    <h2 className="pc3d-panel-title">{t('screen.pointcloud-3d.zClip')}</h2>
                    <label className="pc3d-zclip-field">
                      <span className="pc3d-zclip-head">
                        <span>{t('screen.pointcloud-3d.zClipMin')}</span>
                        <bdi dir="ltr" className="pc3d-pos">
                          {num(zClipAbsMin)}
                        </bdi>
                      </span>
                      <input
                        type="range"
                        className="pc3d-range-full"
                        data-action="zclip-min"
                        min={zClipAbsMinBound}
                        max={zClipAbsMaxBound}
                        step={0.01}
                        value={zClipAbsMin}
                        disabled={!s.cloudMeta}
                        onInput={(e) => store.setZClipMin(absoluteToRelativeZ(Number(e.currentTarget.value), originZ))}
                        onChange={(e) => store.setZClipMin(absoluteToRelativeZ(Number(e.currentTarget.value), originZ))}
                      />
                    </label>
                    <label className="pc3d-zclip-field">
                      <span className="pc3d-zclip-head">
                        <span>{t('screen.pointcloud-3d.zClipMax')}</span>
                        <bdi dir="ltr" className="pc3d-pos">
                          {num(zClipAbsMax)}
                        </bdi>
                      </span>
                      <input
                        type="range"
                        className="pc3d-range-full"
                        data-action="zclip-max"
                        min={zClipAbsMinBound}
                        max={zClipAbsMaxBound}
                        step={0.01}
                        value={zClipAbsMax}
                        disabled={!s.cloudMeta}
                        onInput={(e) => store.setZClipMax(absoluteToRelativeZ(Number(e.currentTarget.value), originZ))}
                        onChange={(e) => store.setZClipMax(absoluteToRelativeZ(Number(e.currentTarget.value), originZ))}
                      />
                    </label>
                  </section>

                  <section className="pc3d-panel">
                    <div className="pc3d-panel-head">
                      <h2 className="pc3d-panel-title">
                        {t('screen.pointcloud-3d.instances')} ({intNum(activeClassInstances.length)})
                      </h2>
                      <button
                        type="button"
                        className="pc3d-btn"
                        data-action="new-instance"
                        disabled={!canEdit}
                        onClick={() => void store.createInstance()}
                        title={`${t('screen.pointcloud-3d.newInstance')} (N)`}
                      >
                        {t('screen.pointcloud-3d.newInstance')}
                      </button>
                    </div>
                    <ul className="pc3d-instance-list">
                      <li>
                        <button
                          type="button"
                          className="editor-item"
                          data-instance-id="0"
                          aria-pressed={s.activeInstanceId === 0}
                          onClick={() => store.selectInstance(0)}
                        >
                          <span className="editor-name">{t('screen.pointcloud-3d.noInstance')}</span>
                        </button>
                      </li>
                      {activeClassInstances.map((inst) => (
                        <li key={inst.id}>
                          <button
                            type="button"
                            className="editor-item"
                            data-instance-id={inst.id}
                            aria-pressed={s.activeInstanceId === inst.id}
                            onClick={() => store.selectInstance(inst.id)}
                          >
                            <span className="editor-name">
                              <bdi dir="ltr">#{inst.id}</bdi>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                    {activeClassInstances.length === 0 && (
                      <p className="hint">{t('screen.pointcloud-3d.noInstances')}</p>
                    )}
                  </section>
                </>
              )}

              <section className="pc3d-panel">
                <h2 className="pc3d-panel-title">
                  {t('screen.pointcloud-3d.cuboids')} ({intNum(s.cuboids.length)})
                </h2>
                {s.cuboids.length === 0 ? (
                  <p className="hint">{t('screen.pointcloud-3d.noCuboids')}</p>
                ) : (
                  <ul className="pc3d-cuboid-list">
                    {s.cuboids.map((c: Pc3dCuboid) => {
                      const inside = s.insideCounts[c.id] ?? 0;
                      const col = classColorByName.get(c.label) ?? '#5ad19a';
                      return (
                        <li key={c.id} data-cuboid-id={c.id}>
                          <button
                            type="button"
                            className="editor-item"
                            aria-current={s.selectedId === c.id ? 'true' : undefined}
                            onClick={() => store.selectCuboid(c.id)}
                          >
                            <span className="pc3d-swatch" style={{ background: col }} aria-hidden="true" />
                            <span className="editor-name">
                              <bdi dir="ltr">#{c.id}</bdi> {c.label}
                            </span>
                            <span className={inside === 0 ? 'pc3d-badge-empty' : 'pc3d-badge-count'}>
                              {intNum(inside)}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              {!isSeg && sel && (
                <>
                  <section className="pc3d-panel pc3d-inspector">
                    <h2 className="pc3d-panel-title">
                      {t('screen.pointcloud-3d.inspector')} <bdi dir="ltr">#{sel.id}</bdi>
                    </h2>

                    <label className="pc3d-field">
                      <span>{t('screen.pointcloud-3d.label')}</span>
                      <select
                        data-action="cuboid-label"
                        value={sel.label}
                        disabled={!canEdit}
                        onChange={(e) => store.updateCuboid(sel.id, { label: e.target.value })}
                      >
                        {labelOptions.map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </label>

                    <div className="pc3d-num-grid">
                      <NumericField
                        label={t('screen.pointcloud-3d.axis.cx')}
                        value={sel.center[0]}
                        step={0.1}
                        action="cuboid-cx"
                        disabled={!canEdit}
                        onCommit={(v) => updateSelCenter(0, v)}
                      />
                      <NumericField
                        label={t('screen.pointcloud-3d.axis.cy')}
                        value={sel.center[1]}
                        step={0.1}
                        action="cuboid-cy"
                        disabled={!canEdit}
                        onCommit={(v) => updateSelCenter(1, v)}
                      />
                      <NumericField
                        label={t('screen.pointcloud-3d.axis.cz')}
                        value={sel.center[2]}
                        step={0.1}
                        action="cuboid-cz"
                        disabled={!canEdit}
                        onCommit={(v) => updateSelCenter(2, v)}
                      />
                      <NumericField
                        label={t('screen.pointcloud-3d.axis.dx')}
                        value={sel.size[0]}
                        step={0.1}
                        action="cuboid-dx"
                        disabled={!canEdit}
                        onCommit={(v) => updateSelSize(0, v)}
                      />
                      <NumericField
                        label={t('screen.pointcloud-3d.axis.dy')}
                        value={sel.size[1]}
                        step={0.1}
                        action="cuboid-dy"
                        disabled={!canEdit}
                        onCommit={(v) => updateSelSize(1, v)}
                      />
                      <NumericField
                        label={t('screen.pointcloud-3d.axis.dz')}
                        value={sel.size[2]}
                        step={0.1}
                        action="cuboid-dz"
                        disabled={!canEdit}
                        onCommit={(v) => updateSelSize(2, v)}
                      />
                      <NumericField
                        label={t('screen.pointcloud-3d.yawDeg')}
                        value={sel.yaw / DEG}
                        step={1}
                        action="cuboid-yaw"
                        disabled={!canEdit}
                        onCommit={(deg) => store.updateCuboid(sel.id, { yaw: deg * DEG })}
                      />
                    </div>

                    <p className={selInside === 0 ? 'hint error' : 'hint'}>
                      {selInside === 0
                        ? t('screen.pointcloud-3d.emptyCuboidWarn')
                        : fill(t('screen.pointcloud-3d.insideCount'), { count: intNum(selInside) })}
                    </p>
                  </section>

                  <section className="pc3d-panel">
                    <h2 className="pc3d-panel-title">{t('screen.pointcloud-3d.projections')}</h2>
                    <CuboidViews
                      cuboid={sel}
                      buffers={s.cloudBuffers}
                      rows={s.cloudMeta?.rows ?? 0}
                      editable={canEdit}
                      color={classColorByName.get(sel.label) ?? '#5ad19a'}
                      t={t}
                    />
                  </section>
                </>
              )}
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
