// 3D mesh face labeling editor (module `pointcloud-3d`, slot `mesh`).
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Pc3dFolder } from '../../bridge.ts';
import { fill, type Lang, type Translate } from '../../i18n/index.ts';
import * as meshStore from './mesh-store.ts';
import MeshView from './MeshView.tsx';
import Pc3dExportPanel from './Pc3dExportPanel.tsx';

const ROW = 30;

const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    (el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'range'].includes((el as HTMLInputElement).type)));

function MeshFileList({ folder, index, t }: { folder: Pc3dFolder; index: number; t: Translate }) {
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
                  onClick={() => void meshStore.openAt(i)}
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

export default function MeshEditor({ t, lang }: { t: Translate; lang: Lang }) {
  const s = useSyncExternalStore(meshStore.subscribe, meshStore.getState);
  const num = useMemo(() => new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format, [lang]);
  const intNum = useMemo(() => new Intl.NumberFormat(lang, { maximumFractionDigits: 0 }).format, [lang]);
  const pctNum = useMemo(
    () => new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 1 }).format,
    [lang],
  );
  const [newClassName, setNewClassName] = useState('');
  const [exportOpen, setExportOpen] = useState(false);

  const activeClassId = s.activeClassId ?? s.classes?.[0]?.id ?? 1;
  const activeClassInstances = useMemo(
    () => s.instances.filter((inst) => inst.classId === activeClassId),
    [s.instances, activeClassId],
  );

  // Global keyboard shortcuts (ignored while typing in text inputs, except Ctrl+S & Escape).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const ctrl = e.ctrlKey || e.metaKey;
      const run = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      if (ctrl && e.code === 'KeyS') return run(() => void meshStore.saveNow());
      if (typing(e.target)) {
        if (e.code === 'Escape') (e.target as HTMLElement).blur();
        return;
      }

      if (ctrl) {
        if (e.code === 'KeyZ') return run(e.shiftKey ? meshStore.redo : meshStore.undo);
        if (e.code === 'KeyY') return run(meshStore.redo);
        return;
      }

      if (e.altKey) return;
      if (e.code === 'PageUp') return run(() => void meshStore.stepFile(-1));
      if (e.code === 'PageDown') return run(() => void meshStore.stepFile(1));
      if (e.code === 'KeyV') return run(() => meshStore.setTool('view'));
      if (e.code === 'KeyB') return run(() => meshStore.setTool('brush'));
      if (e.code === 'KeyL') return run(() => meshStore.setTool('lasso'));
      if (e.code === 'KeyG') return run(() => meshStore.setTool('fill'));
      if (e.code === 'KeyE') return run(meshStore.toggleEraser);
      if (e.code === 'KeyN') return run(() => void meshStore.createInstance());
      if (e.code.startsWith('Digit') && e.code.length === 6) {
        const digit = Number(e.code[5]);
        if (digit >= 1 && digit <= 9) {
          const cls = meshStore.getState().classes?.[digit - 1];
          if (cls) return run(() => meshStore.selectClass(cls.id));
        }
      }
    };
    addEventListener('keydown', onKeyDown);
    return () => removeEventListener('keydown', onKeyDown);
  }, []);

  const labelCountsAttr = useMemo(() => JSON.stringify(s.labelCounts), [s.labelCounts]);
  const instancesAttr = useMemo(() => JSON.stringify(s.instances), [s.instances]);
  const originAttr = useMemo(() => (s.meshMeta ? JSON.stringify(s.meshMeta.origin) : ''), [s.meshMeta]);
  const file = s.folder?.files[s.index];
  const canEdit = meshStore.editable();
  const faceCount = s.meshMeta?.faceCount ?? 0;
  const labeledRatio = faceCount > 0 ? s.labeledCount / faceCount : 0;
  const unlabeledCount = s.labelCounts[0] ?? 0;

  const submitNewClass = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await meshStore.addClass(newClassName);
    if (ok) setNewClassName('');
  };

  return (
    <div
      className="pc3d-editor"
      data-slot="mesh"
      data-file={file?.name ?? ''}
      data-label-counts={labelCountsAttr}
      data-labeled={String(s.labeledCount)}
      data-last-op-ms={s.lastOpMs !== null ? String(s.lastOpMs) : ''}
      data-instances={instancesAttr}
      data-origin={originAttr}
      data-save={s.save}
      data-load-ms={s.loadMs !== null ? String(s.loadMs) : ''}
    >
      <div className="editor-notices">
        {s.error && (
          <p className="hint error" role="alert">
            {t(s.error)}
            {s.save === 'error' && (
              <>
                {' '}
                <button type="button" data-action="reload" onClick={() => void meshStore.reload()}>
                  {t('screen.image-2d.reload')}
                </button>
              </>
            )}
          </p>
        )}
        {s.readOnly && s.readOnly !== s.error && (
          <p className="hint" role="alert">
            <strong>{t('screen.image-2d.readOnly')}:</strong> {t(s.readOnly)}{' '}
            <button type="button" data-action="reload" onClick={() => void meshStore.reload()}>
              {t('screen.image-2d.reload')}
            </button>
          </p>
        )}
        {s.folder && s.classes === null && !s.classesError && (
          <p className="hint pc3d-classes-banner" role="status">
            <span>{t('screen.pointcloud-3d.noClasses')}</span>{' '}
            <button type="button" data-action="create-classes" onClick={() => void meshStore.createClasses()}>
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
          <p>{t('screen.pointcloud-3d.emptyMesh')}</p>
          <p className="hint">{t('screen.pointcloud-3d.formatInfoMesh')}</p>
          <button
            type="button"
            className="primary"
            data-action="open-folder"
            onClick={() => void meshStore.openFolder()}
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
              onClick={() => void meshStore.openFolder()}
              disabled={s.loading}
            >
              {t('screen.image-2d.openFolder')}
            </button>
            <button
              type="button"
              className="pc3d-btn pc3d-dense"
              data-action="prev-file"
              onClick={() => void meshStore.stepFile(-1)}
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
              onClick={() => void meshStore.stepFile(1)}
              disabled={s.index >= s.folder.files.length - 1 || s.loading}
              aria-label={t('screen.image-2d.next')}
              title={`${t('screen.image-2d.next')} (PageDown)`}
            >
              ›
            </button>

            <button
              type="button"
              className="pc3d-btn"
              data-action="tool-view"
              aria-pressed={s.tool === 'view'}
              onClick={() => meshStore.setTool('view')}
              title={`${t('screen.pointcloud-3d.tool.view')} (V)`}
            >
              {t('screen.pointcloud-3d.tool.view')}
            </button>
            <button
              type="button"
              className="pc3d-btn"
              data-action="tool-brush"
              aria-pressed={s.tool === 'brush' && s.mode === 'paint'}
              onClick={() => meshStore.setTool('brush')}
              title={`${t('screen.pointcloud-3d.tool.brush')} (B)`}
            >
              {t('screen.pointcloud-3d.tool.brush')}
            </button>
            <button
              type="button"
              className="pc3d-btn"
              data-action="tool-lasso"
              aria-pressed={s.tool === 'lasso' && s.mode === 'paint'}
              onClick={() => meshStore.setTool('lasso')}
              title={`${t('screen.pointcloud-3d.tool.lasso')} (L)`}
            >
              {t('screen.pointcloud-3d.tool.lasso')}
            </button>
            <button
              type="button"
              className="pc3d-btn"
              data-action="tool-fill"
              aria-pressed={s.tool === 'fill' && s.mode === 'paint'}
              onClick={() => meshStore.setTool('fill')}
              title={`${t('screen.pointcloud-3d.tool.fill')} (G)`}
            >
              {t('screen.pointcloud-3d.tool.fill')}
            </button>
            <button
              type="button"
              className="pc3d-btn"
              data-action="tool-eraser"
              aria-pressed={s.mode === 'erase'}
              onClick={meshStore.toggleEraser}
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
                onInput={(e) => meshStore.setBrushRadius(Number(e.currentTarget.value))}
                onChange={(e) => meshStore.setBrushRadius(Number(e.currentTarget.value))}
              />
              <bdi dir="ltr" className="pc3d-pos">
                {intNum(s.brushRadius)}px
              </bdi>
            </label>

            <label className="pc3d-inline pc3d-slider-inline">
              <span>{t('screen.pointcloud-3d.fillAngle')}</span>
              <input
                type="range"
                className="pc3d-range"
                data-action="fill-angle"
                min={5}
                max={90}
                step={1}
                value={s.fillAngleDeg}
                onInput={(e) => meshStore.setFillAngleDeg(Number(e.currentTarget.value))}
                onChange={(e) => meshStore.setFillAngleDeg(Number(e.currentTarget.value))}
              />
              <bdi dir="ltr" className="pc3d-pos">
                {intNum(s.fillAngleDeg)}°
              </bdi>
            </label>

            <label className="pc3d-inline pc3d-slider-inline">
              <span>{t('screen.pointcloud-3d.labelOpacity')}</span>
              <input
                type="range"
                className="pc3d-range"
                data-action="label-opacity"
                min={0}
                max={1}
                step={0.05}
                value={s.labelOpacity}
                onInput={(e) => meshStore.setLabelOpacity(Number(e.currentTarget.value))}
                onChange={(e) => meshStore.setLabelOpacity(Number(e.currentTarget.value))}
              />
              <bdi dir="ltr" className="pc3d-pos">
                {intNum(Math.round(s.labelOpacity * 100))}%
              </bdi>
            </label>

            <button
              type="button"
              className="pc3d-btn"
              data-action="protect"
              aria-pressed={s.protectMode}
              onClick={meshStore.toggleProtectMode}
              title={t('screen.pointcloud-3d.protectMeshTitle')}
            >
              {t('screen.pointcloud-3d.protect')}
            </button>

            <button
              type="button"
              className="pc3d-btn"
              data-action="undo"
              disabled={!canEdit || s.undo.length === 0}
              onClick={meshStore.undo}
              title={`${t('screen.image-2d.undo')} (Ctrl+Z)`}
            >
              {t('screen.image-2d.undo')}
            </button>
            <button
              type="button"
              className="pc3d-btn"
              data-action="redo"
              disabled={!canEdit || s.redo.length === 0}
              onClick={meshStore.redo}
              title={`${t('screen.image-2d.redo')} (Ctrl+Y)`}
            >
              {t('screen.image-2d.redo')}
            </button>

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
            slot="mesh"
            folderId={s.folder.folderId}
            saveNow={meshStore.saveNow}
            open={exportOpen}
            onClose={() => setExportOpen(false)}
          />

          {s.loading && (
            <div className="pc3d-progress-row">
              <progress
                value={s.progress?.phase === 'open' && s.progress.total > 0 ? s.progress.done : undefined}
                max={s.progress?.phase === 'open' && s.progress.total > 0 ? s.progress.total : undefined}
                aria-label={t('screen.pointcloud-3d.loadingMesh')}
              />
              <button
                type="button"
                className="pc3d-btn"
                data-action="cancel"
                onClick={() => void meshStore.cancelWork()}
              >
                {t('screen.pointcloud-3d.cancel')}
              </button>
            </div>
          )}

          <div className="pc3d-workspace">
            <aside className="pc3d-start">
              <MeshFileList folder={s.folder} index={s.index} t={t} />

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
                            onClick={() => meshStore.selectClass(cls.id)}
                          >
                            <span className="pc3d-swatch" style={{ background: cls.color }} aria-hidden="true" />
                            {idx < 9 && (
                              <span className="pc3d-key-hint" aria-hidden="true">
                                {idx + 1}
                              </span>
                            )}
                            <span className="editor-name">{cls.name}</span>
                            <span className="pc3d-badge-count">{intNum(cnt)}</span>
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
              <MeshView t={t} />
              {s.meshMeta && (
                <div className="pc3d-status">
                  <bdi dir="ltr" className="editor-file" title={s.meshMeta.name}>
                    {s.meshMeta.name}
                  </bdi>
                  <span>{fill(t('screen.pointcloud-3d.facesCount'), { count: intNum(s.meshMeta.faceCount) })}</span>
                  <span>
                    {fill(t('screen.pointcloud-3d.trianglesCount'), { count: intNum(s.meshMeta.triangleCount) })}
                  </span>
                  <span>
                    {fill(t('screen.pointcloud-3d.labeledPercent'), {
                      count: intNum(s.labeledCount),
                      percent: pctNum(labeledRatio),
                    })}
                  </span>
                </div>
              )}
            </div>

            <aside className="pc3d-end">
              <section className="pc3d-panel">
                <h2 className="pc3d-panel-title">{t('screen.pointcloud-3d.meshSummary')}</h2>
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
                <div className="pc3d-panel-head">
                  <h2 className="pc3d-panel-title">
                    {t('screen.pointcloud-3d.instances')} ({intNum(activeClassInstances.length)})
                  </h2>
                  <button
                    type="button"
                    className="pc3d-btn"
                    data-action="new-instance"
                    disabled={!canEdit}
                    onClick={() => void meshStore.createInstance()}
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
                      onClick={() => meshStore.selectInstance(0)}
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
                        onClick={() => meshStore.selectInstance(inst.id)}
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
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
