import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ImageFolder } from '../../bridge.ts';
import { fill, moduleKey, type Translate } from '../../i18n/index.ts';
import { PlannedSlots } from '../../Placeholder.tsx';
import type { ScreenProps } from '../../screens.ts';
import Canvas, { labelColor, viewCommand, zoomStore } from './Canvas.tsx';
import { Icon, type IconName } from './icons.tsx';
import LabelDialog from './LabelDialog.tsx';
import manifest from './index.ts';
import { IGNORE_ID, MAX_BRUSH_RADIUS, MIN_BRUSH_RADIUS, nextSemanticColor } from './mask.ts';
import * as store from './store.ts';

const KEYS = ['tools', 'polygon', 'rotation', 'keypoint', 'semantic', 'edit', 'labels', 'classes', 'view', 'nav', 'clipboard'] as const;
const ROW = 32; // px, one row of the image list

type ToolProps = { icon: IconName; label: string; keys?: string; onClick: () => void; disabled?: boolean; pressed?: boolean };

// One icon button of the tool strip; its name and shortcut show as the tooltip.
function Tool({ icon, label, keys, onClick, disabled, pressed }: ToolProps) {
  const title = keys ? `${label} (${keys})` : label;
  return (
    <button type="button" className="strip-btn" title={title} aria-label={title} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
      <Icon name={icon} />
    </button>
  );
}

// The zoom percentage, editable: Enter (or leaving the box) applies it around the middle of the canvas.
function ZoomBox({ t, disabled }: { t: Translate; disabled: boolean }) {
  const zoom = useSyncExternalStore(zoomStore.subscribe, zoomStore.get);
  const [text, setText] = useState<string | null>(null); // while typing
  const apply = () => {
    const percent = Number(text?.replace(',', '.'));
    if (text !== null && percent > 0) viewCommand(percent / 100);
    setText(null);
  };
  return (
    <label className="strip-zoom" title={t('screen.image-2d.zoomValue')}>
      <input
        dir="ltr"
        inputMode="decimal"
        aria-label={t('screen.image-2d.zoomValue')}
        disabled={disabled}
        value={text ?? String(Math.round(zoom * 100))}
        onChange={(e) => setText(e.target.value)}
        onBlur={apply}
        onKeyDown={(e) => {
          if (e.key === 'Enter') apply();
          else if (e.key === 'Escape') setText(null);
        }}
      />
      <span aria-hidden="true">%</span>
    </label>
  );
}

// The image list renders only the rows in view, so a folder with 100 000 images stays quick. `query` filters it
// by file name.
function FileList({ folder, index, query, t }: { folder: ImageFolder; index: number; query: string; t: Translate }) {
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(400);
  const rows = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    return q ? folder.images.flatMap((image, i) => (image.name.toLocaleLowerCase().includes(q) ? [i] : [])) : null;
  }, [folder, query]);
  const count = rows ? rows.length : folder.images.length;
  useEffect(() => {
    const el = ref.current!;
    const observer = new ResizeObserver(() => setHeight(el.clientHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const el = ref.current!;
    const y = (rows ? rows.indexOf(index) : index) * ROW;
    if (y < 0) return;
    if (y < el.scrollTop || y + ROW > el.scrollTop + el.clientHeight) el.scrollTop = y - el.clientHeight / 2 + ROW / 2;
  }, [index, rows]);
  const first = Math.max(0, Math.floor(top / ROW) - 10);
  const last = Math.min(count, Math.ceil((top + height) / ROW) + 10);
  return (
    <div ref={ref} className="editor-files" onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
      {count === 0 && <p className="hint">{t('screen.image-2d.noMatch')}</p>}
      <ul style={{ height: count * ROW }}>
        {Array.from({ length: Math.max(0, last - first) }, (_, k) => {
          const row = first + k;
          const i = rows ? rows[row] : row;
          const image = folder.images[i];
          const done = image.labeled || image.masked;
          return (
            <li key={i} style={{ top: row * ROW, height: ROW }}>
              <button type="button" className="editor-item" aria-current={i === index ? 'true' : undefined} onClick={() => void store.openAt(i)} title={image.name}>
                <span className={done ? 'editor-mark on' : 'editor-mark'} title={done ? t('screen.image-2d.labeled') : undefined}>
                  {done ? '✓' : ''}
                </span>
                <bdi dir="ltr" className="editor-name">
                  {image.name}
                </bdi>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// 2D image labeling, laid out as AnyLabeling: tool strip, canvas, and the Objects, Labels and Files docks.
// Boxes, oriented boxes, polygons, points and image classes on a folder of images, saved as LabelMe / AnyLabeling JSON.
export default function Screen({ t, lang }: ScreenProps) {
  const s = useSyncExternalStore(store.subscribe, store.getState);
  const [newLabel, setNewLabel] = useState('');
  const [newClass, setNewClass] = useState('');
  const [newSemName, setNewSemName] = useState('');
  const [newSemColor, setNewSemColor] = useState('');
  const [query, setQuery] = useState('');
  const num = new Intl.NumberFormat(lang).format;
  const image = s.folder?.images[s.index];
  const canDraw = !!s.bitmap && !s.readOnly;
  const canMask = !!s.bitmap && !s.maskReadOnly && !!s.mask;
  const canEdit = canDraw && s.selected !== null;
  const maskTool = store.isMaskTool(s.tool);
  const semClasses = s.semanticSchema?.classes ?? [];
  const defaultSemColor = nextSemanticColor(semClasses);
  const semColorValue = newSemColor || defaultSemColor;
  // Radios only when single-class mode is on and at most one class is on, so multi-class files show all true flags.
  const asRadio = s.singleClass && s.classes.filter((name) => store.isOn(s.flags, name)).length <= 1;
  const activeInst = store.activeInstance(s);
  const canCreateSchema =
    !s.schema && s.schemaError !== 'screen.image-2d.error.KEYPOINTS_INVALID' && s.schemaError !== 'screen.image-2d.error.KEYPOINTS_EXISTS';
  const counts = new Map<string, number>();
  for (const shape of s.shapes) counts.set(shape.label, (counts.get(shape.label) ?? 0) + 1);

  // Ctrl+U opens a folder (AnyLabeling), also before the first folder, when the canvas and its keys are not there.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.code !== 'KeyU' || store.getState().ask) return;
      e.preventDefault();
      void store.openFolder();
    };
    addEventListener('keydown', onKeyDown);
    return () => removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <article className="editor-screen">
      <header className="editor-head">
        <h1>
          <span aria-hidden="true">{manifest.icon}</span> {t(moduleKey(manifest.id, 'title'))}
        </h1>
        {image && (
          <bdi dir="ltr" className="editor-file" title={image.name}>
            {image.name}
          </bdi>
        )}
        {s.folder && <span>{fill(t('screen.image-2d.position'), { current: num(s.index + 1), total: num(s.folder.images.length) })}</span>}
        {s.folder && (
          <span role="status" className={s.save === 'error' ? 'editor-save error' : 'editor-save'}>
            {t(`screen.image-2d.save.${s.save}`)}
          </span>
        )}
      </header>

      <div className="editor-notices">
        {s.error && (
          <p className="hint error" role="alert">
            {t(s.error)}{' '}
            {s.save === 'error' && (
              <button type="button" onClick={() => void store.reload()}>
                {t('screen.image-2d.reload')}
              </button>
            )}
          </p>
        )}
        {s.readOnly && s.readOnly !== s.error && (
          <p className="hint">
            <strong>{t('screen.image-2d.readOnly')}:</strong> {t(s.readOnly)}
          </p>
        )}
        {s.maskReadOnly && s.maskReadOnly !== s.error && s.maskReadOnly !== s.readOnly && (
          <p className="hint">
            <strong>{t('screen.image-2d.sem.readOnly')}:</strong> {t(s.maskReadOnly)}
          </p>
        )}
        {s.maskExport.error && (
          <p className="hint error" role="alert">
            {t(s.maskExport.error)}
          </p>
        )}
        {s.maskExport.result && (
          <p className="hint" role="status">
            {fill(t('screen.image-2d.sem.exportDone'), {
              dir: s.maskExport.result.dir,
              masks: num(s.maskExport.result.masks),
              annotations: num(s.maskExport.result.annotations),
            })}
            {s.maskExport.result.skipped > 0 && ` · ${fill(t('screen.image-2d.sem.exportSkipped'), { count: num(s.maskExport.result.skipped) })}`}
            {s.maskExport.result.warnings.holeDropped > 0 && ` · ${fill(t('screen.image-2d.sem.exportHoles'), { count: num(s.maskExport.result.warnings.holeDropped) })}`}
            {s.maskExport.result.warnings.unknownClass > 0 && ` · ${fill(t('screen.image-2d.sem.exportUnknown'), { count: num(s.maskExport.result.warnings.unknownClass) })}`}
            <button type="button" onClick={store.openSemanticExport}>
              {t('screen.image-2d.sem.openExport')}
            </button>
          </p>
        )}
        {s.kept > 0 && <p className="hint">{fill(t('screen.image-2d.kept'), { count: num(s.kept) })}</p>}
        {s.fileSize && (
          <p className="hint">
            {fill(t('screen.image-2d.sizeMismatch'), {
              file: `${num(s.fileSize.width)} × ${num(s.fileSize.height)}`,
              image: `${num(s.width)} × ${num(s.height)}`,
            })}
          </p>
        )}
        {s.folder?.truncated && <p className="hint">{fill(t('screen.image-2d.truncated'), { count: num(s.folder.images.length) })}</p>}
      </div>

      <div className="editor">
        <div className="editor-tools" role="toolbar" aria-orientation="vertical" aria-label={t('screen.image-2d.toolbar')}>
          <Tool icon="folder" label={t('screen.image-2d.openFolder')} keys="Ctrl+U" onClick={() => void store.openFolder()} disabled={s.loading} />
          <Tool icon="prev" label={t('screen.image-2d.prev')} keys="A" onClick={() => void store.step(-1)} disabled={!s.folder || s.index === 0} />
          <Tool icon="next" label={t('screen.image-2d.next')} keys="D" onClick={() => void store.step(1)} disabled={!s.folder || s.index >= s.folder.images.length - 1} />
          <Tool icon="save" label={t('screen.image-2d.saveNow')} keys="Ctrl+S" onClick={() => void store.saveNow()} disabled={!s.folder || s.save === 'saved' || s.save === 'saving'} />
          <hr />
          <Tool icon="polygon" label={t('screen.image-2d.tool.polygon')} keys="P" onClick={() => store.setTool('polygon')} disabled={!canDraw} pressed={s.tool === 'polygon'} />
          <Tool icon="rectangle" label={t('screen.image-2d.tool.rectangle')} keys="R" onClick={() => store.setTool('rectangle')} disabled={!canDraw} pressed={s.tool === 'rectangle'} />
          <Tool icon="rotation" label={t('screen.image-2d.tool.rotation')} keys="O" onClick={() => store.setTool('rotation')} disabled={!canDraw} pressed={s.tool === 'rotation'} />
          <Tool icon="point" label={t('screen.image-2d.tool.point')} keys="K" onClick={() => store.setTool('point')} disabled={!canDraw} pressed={s.tool === 'point'} />
          <Tool icon="select" label={t('screen.image-2d.tool.select')} keys="V, Ctrl+J" onClick={() => store.setTool('select')} pressed={s.tool === 'select'} />
          <hr />
          <Tool icon="brush" label={t('screen.image-2d.tool.brush')} keys="B" onClick={() => store.setTool('brush')} disabled={!canMask} pressed={s.tool === 'brush'} />
          <Tool icon="eraser" label={t('screen.image-2d.tool.eraser')} keys="E" onClick={() => store.setTool('eraser')} disabled={!canMask} pressed={s.tool === 'eraser'} />
          <Tool icon="fill" label={t('screen.image-2d.tool.fill')} keys="G" onClick={() => store.setTool('fill')} disabled={!canMask} pressed={s.tool === 'fill'} />
          <Tool icon="maskPolygon" label={t('screen.image-2d.tool.maskPolygon')} keys="L" onClick={() => store.setTool('mask-polygon')} disabled={!canMask} pressed={s.tool === 'mask-polygon'} />
          <hr />
          <Tool icon="editLabel" label={t('screen.image-2d.editLabel')} keys="Ctrl+E" onClick={() => store.editLabel([innerWidth / 2, innerHeight / 3])} disabled={!canEdit} />
          <Tool icon="duplicate" label={t('screen.image-2d.duplicate')} keys="Ctrl+D" onClick={() => store.duplicate(10 / zoomStore.get(), 10 / zoomStore.get())} disabled={!canEdit} />
          <Tool icon="delete" label={t('screen.image-2d.deleteShape')} keys="Delete" onClick={store.deleteSelected} disabled={!canEdit} />
          <Tool icon="undo" label={t('screen.image-2d.undo')} keys="Ctrl+Z" onClick={store.undo} disabled={!store.canUndo(s)} />
          <Tool icon="redo" label={t('screen.image-2d.redo')} keys="Ctrl+Y" onClick={store.redo} disabled={!store.canRedo(s)} />
          <hr />
          <Tool icon="zoomIn" label={t('screen.image-2d.zoomIn')} keys="+, Ctrl++" onClick={() => viewCommand('in')} disabled={!s.bitmap} />
          <ZoomBox t={t} disabled={!s.bitmap} />
          <Tool icon="zoomOut" label={t('screen.image-2d.zoomOut')} keys="−, Ctrl+−" onClick={() => viewCommand('out')} disabled={!s.bitmap} />
          <Tool icon="fit" label={t('screen.image-2d.fit')} keys="F, Ctrl+F" onClick={() => viewCommand('fit')} disabled={!s.bitmap} />
          <Tool icon="fitWidth" label={t('screen.image-2d.fitWidth')} keys="Ctrl+Shift+F" onClick={() => viewCommand('fitWidth')} disabled={!s.bitmap} />
          <Tool icon="original" label={t('screen.image-2d.original')} keys="Ctrl+0" onClick={() => viewCommand('original')} disabled={!s.bitmap} />
          <hr />
          <Tool icon="texts" label={t('screen.image-2d.showTexts')} onClick={() => store.setShowTexts(!s.showTexts)} pressed={s.showTexts} />
        </div>

        <div className="editor-stage">
          {s.folder && maskTool && (
            <div className="mask-strip" role="toolbar" aria-label={t('screen.image-2d.sem.toolbar')}>
              <label className="mask-control" title={t('screen.image-2d.sem.radius')}>
                <Icon name="brushSize" />
                <input
                  type="range"
                  min={MIN_BRUSH_RADIUS}
                  max={MAX_BRUSH_RADIUS}
                  value={s.brushRadius}
                  onChange={(e) => store.setBrushRadius(Number(e.target.value))}
                  aria-label={t('screen.image-2d.sem.radius')}
                />
                <span className="mask-val">{fill(t('screen.image-2d.sem.radiusValue'), { px: num(s.brushRadius) })}</span>
              </label>
              <div className="mask-shapes" role="group" aria-label={t('screen.image-2d.sem.tip')}>
                <button
                  type="button"
                  className="mask-icon-btn"
                  aria-pressed={s.brushShape === 'circle'}
                  aria-label={t('screen.image-2d.sem.circle')}
                  title={t('screen.image-2d.sem.circle')}
                  onClick={() => store.setBrushShape('circle')}
                >
                  <Icon name="brushCircle" />
                </button>
                <button
                  type="button"
                  className="mask-icon-btn"
                  aria-pressed={s.brushShape === 'square'}
                  aria-label={t('screen.image-2d.sem.square')}
                  title={t('screen.image-2d.sem.square')}
                  onClick={() => store.setBrushShape('square')}
                >
                  <Icon name="brushSquare" />
                </button>
              </div>
              <label className="mask-control" title={t('screen.image-2d.sem.opacity')}>
                <Icon name="opacity" />
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={s.maskOpacity}
                  onChange={(e) => store.setMaskOpacity(Number(e.target.value))}
                  aria-label={t('screen.image-2d.sem.opacity')}
                />
                <span className="mask-val">{fill(t('screen.image-2d.sem.opacityValue'), { pct: num(s.maskOpacity) })}</span>
              </label>
              <label className="mask-check" title="Shift+M">
                <input
                  type="checkbox"
                  checked={s.preserveMask}
                  onChange={(e) => store.setPreserveMask(e.target.checked)}
                />
                <span>{t('screen.image-2d.sem.preserve')}</span>
              </label>
              <button
                type="button"
                className="mask-icon-btn mask-visibility-btn"
                aria-pressed={!s.maskVisible}
                aria-label={s.maskVisible ? t('screen.image-2d.sem.hide') : t('screen.image-2d.sem.show')}
                title={`${s.maskVisible ? t('screen.image-2d.sem.hide') : t('screen.image-2d.sem.show')} (M)`}
                onClick={store.toggleMaskVisible}
              >
                <Icon name={s.maskVisible ? 'eye' : 'eyeOff'} />
              </button>
            </div>
          )}
          {s.folder ? (
            <Canvas t={t} lang={lang} name={image?.name ?? ''} />
          ) : (
            <div className="editor-empty">
              <p>{t('screen.image-2d.empty')}</p>
              <p className="hint">{t('screen.image-2d.format')}</p>
              <button type="button" className="primary" onClick={() => void store.openFolder()} disabled={s.loading}>
                {t('screen.image-2d.openFolder')}
              </button>
            </div>
          )}
        </div>

        <aside className="editor-docks">
          <section className="dock dock-semantic">
            <h2>{t('screen.image-2d.sem.title')}</h2>
            {s.semanticSchemaError && (
              <p className="hint error" role="alert">
                {t(s.semanticSchemaError)}
              </p>
            )}
            {!s.semanticSchemaError && semClasses.length === 0 && (
              <p className="hint">{t('screen.image-2d.sem.empty')}</p>
            )}
            <ul className="dock-list">
              {semClasses.map((cls, i) => (
                <li key={cls.id} className="dock-row sem-row">
                  <input
                    type="color"
                    className="sem-color"
                    value={cls.color}
                    disabled={!s.folder || !!s.semanticSchemaError}
                    aria-label={`${t('screen.image-2d.sem.color')}: ${cls.name}`}
                    title={t('screen.image-2d.sem.color')}
                    onChange={(e) => void store.setSemanticClassColor(cls.id, e.target.value)}
                  />
                  <button
                    type="button"
                    className="editor-item"
                    aria-pressed={s.activeMaskClass === cls.id}
                    onClick={() => store.selectMaskClass(cls.id)}
                  >
                    <span className="sem-id">{cls.id}</span>
                    <span className="editor-name">{cls.name}</span>
                    {i < 9 && <kbd>{i + 1}</kbd>}
                  </button>
                </li>
              ))}
              <li className="dock-row sem-row sem-ignore-row">
                <span className="swatch sem-ignore-swatch" aria-hidden="true" />
                <button
                  type="button"
                  className="editor-item"
                  aria-pressed={s.activeMaskClass === IGNORE_ID}
                  onClick={() => store.selectMaskClass(IGNORE_ID)}
                >
                  <span className="sem-id">{IGNORE_ID}</span>
                  <span className="editor-name">{t('screen.image-2d.sem.ignore')}</span>
                  <kbd>I</kbd>
                </button>
              </li>
            </ul>
            <form
              className="editor-add sem-add"
              onSubmit={(e) => {
                e.preventDefault();
                void store.addSemanticClass(newSemName, semColorValue);
                setNewSemName('');
                setNewSemColor('');
              }}
            >
              <input
                type="color"
                className="sem-color"
                value={semColorValue}
                disabled={!s.folder || !!s.semanticSchemaError || semClasses.length >= 254}
                aria-label={t('screen.image-2d.sem.color')}
                onChange={(e) => setNewSemColor(e.target.value)}
              />
              <input
                value={newSemName}
                maxLength={256}
                disabled={!s.folder || !!s.semanticSchemaError || semClasses.length >= 254}
                onChange={(e) => setNewSemName(e.target.value)}
                placeholder={t('screen.image-2d.sem.newClass')}
                aria-label={t('screen.image-2d.sem.newClass')}
              />
              <button
                type="submit"
                disabled={!s.folder || !!s.semanticSchemaError || !newSemName.trim() || semClasses.length >= 254}
              >
                {t('screen.image-2d.addLabel')}
              </button>
            </form>
            {/* Export covers every mask in the folder, so it sits with the class list, not the brush strip. */}
            <button
              type="button"
              className="dock-action mask-export-btn"
              disabled={!s.folder || !!s.semanticSchemaError || s.maskExport.busy}
              onClick={() => void store.exportSemanticMasks()}
            >
              {s.maskExport.busy ? t('screen.image-2d.sem.exporting') : t('screen.image-2d.sem.export')}
            </button>
          </section>

          <section className="dock dock-classes">
            <h2>{t('screen.image-2d.classes')}</h2>
            {s.classes.length === 0 && <p className="hint">{t('screen.image-2d.noClasses')}</p>}
            <ul className="dock-list">
              {s.classes.map((name, i) => (
                <li key={name}>
                  <label className="dock-check dock-class">
                    <input
                      type={asRadio ? 'radio' : 'checkbox'}
                      name="image-class"
                      checked={store.isOn(s.flags, name)}
                      disabled={!canDraw}
                      // A radio cannot be turned off by clicking it or pressing Space; handle both here.
                      onClick={() => store.toggleClass(name)}
                      onKeyDown={(e) => {
                        if (asRadio && e.key === ' ' && store.isOn(s.flags, name)) {
                          e.preventDefault();
                          store.toggleClass(name);
                        }
                      }}
                      onChange={() => {}}
                    />
                    <span className="editor-name">{name}</span>
                    {i < 9 && <kbd>{`Shift+${i + 1}`}</kbd>}
                  </label>
                </li>
              ))}
            </ul>
            <form
              className="editor-add"
              onSubmit={(e) => {
                e.preventDefault();
                store.addClass(newClass);
                setNewClass('');
              }}
            >
              <input
                value={newClass}
                maxLength={256}
                onChange={(e) => setNewClass(e.target.value)}
                placeholder={t('screen.image-2d.newClass')}
                aria-label={t('screen.image-2d.newClass')}
              />
              <button type="submit" disabled={!newClass.trim()}>
                {t('screen.image-2d.addLabel')}
              </button>
            </form>
            <label className="dock-check">
              <input type="checkbox" checked={s.singleClass} onChange={(e) => store.setSingleClass(e.target.checked)} />
              <span>{t('screen.image-2d.singleClass')}</span>
            </label>
          </section>

          <section className="dock dock-keypoints">
            <h2>{t('screen.image-2d.kp.title')}</h2>
            {!s.schema ? (
              <>
                {s.schemaError && (
                  <p className="hint error" role="alert">
                    {t(s.schemaError)}
                  </p>
                )}
                {canCreateSchema && (
                  <>
                    <p className="hint">{t('screen.image-2d.kp.noSchema')}</p>
                    <button
                      type="button"
                      className="dock-action"
                      disabled={!s.folder || s.loading}
                      onClick={() => void store.createKeypointSchema()}
                    >
                      {t('screen.image-2d.kp.create')}
                    </button>
                  </>
                )}
              </>
            ) : !activeInst ? (
              <>
                <p className="hint">{t('screen.image-2d.kp.hint')}</p>
                <ul className="dock-list">
                  {Object.entries(s.schema.classes).map(([cls, def]) => (
                    <li key={cls} className="kp-class-row">
                      <span className="swatch" style={{ background: labelColor(cls) }} aria-hidden="true" />
                      <span className="editor-name">{cls}</span>
                      <span className="editor-count">{fill(t('screen.image-2d.kp.count'), { count: num(def.keypoints.length) })}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <>
                <p className="kp-instance">
                  <span className="swatch" style={{ background: labelColor(activeInst.box.label) }} aria-hidden="true" />
                  <span className="editor-name">
                    {fill(t('screen.image-2d.kp.instance'), { class: activeInst.box.label, group: num(activeInst.box.group!) })}
                  </span>
                </p>
                <ul className="dock-list">
                  {activeInst.def.keypoints.map((kpName) => {
                    const pt = activeInst.points.get(kpName);
                    const kpState = pt ? (pt.difficult ? 'occluded' : 'placed') : 'missing';
                    const mark = kpState === 'placed' ? '●' : kpState === 'occluded' ? '○' : '·';
                    return (
                      <li key={kpName}>
                        <button
                          type="button"
                          className="editor-item kp-row"
                          data-keypoint={kpName}
                          data-state={kpState}
                          aria-current={s.nextKey === kpName ? 'true' : undefined}
                          aria-pressed={pt && pt.id === s.selected ? 'true' : undefined}
                          onClick={() => store.chooseKeypoint(kpName)}
                        >
                          <span className="kp-mark" aria-hidden="true">
                            {mark}
                          </span>
                          <span className="editor-name">{kpName}</span>
                          <span className="editor-count">{t(`screen.image-2d.kp.${kpState}`)}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </section>

          <section className="dock">
            <h2>{fill(t('screen.image-2d.shapes'), { count: num(s.shapes.length) })}</h2>
            <ul className="dock-list">
              {s.shapes.map((shape) => (
                <li key={shape.id} className="dock-row">
                  <input
                    type="checkbox"
                    checked={!s.hidden.includes(shape.id)}
                    onChange={() => store.toggleHidden(shape.id)}
                    aria-label={`${t('screen.image-2d.visible')}: ${shape.label}`}
                    title={t('screen.image-2d.visible')}
                  />
                  <button
                    type="button"
                    className="editor-item"
                    aria-pressed={shape.id === s.selected}
                    onClick={() => store.select(shape.id)}
                    onDoubleClick={(e) => {
                      store.select(shape.id);
                      store.editLabel([e.clientX, e.clientY]);
                    }}
                  >
                    <span className="swatch" style={{ background: labelColor(shape.label) }} aria-hidden="true" />
                    <span className="editor-name">{shape.label}</span>
                    <span className="editor-count">{t(`screen.image-2d.kind.${shape.kind}`)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className="dock dock-labels">
            <h2>{t('screen.image-2d.labels')}</h2>
            {s.labels.length === 0 && <p className="hint">{t('screen.image-2d.noLabels')}</p>}
            <ul className="dock-list">
              {s.labels.map((label, i) => (
                <li key={label}>
                  <button type="button" className="editor-item" aria-pressed={label === s.active} onClick={() => store.chooseLabel(label)}>
                    <span className="swatch" style={{ background: labelColor(label) }} aria-hidden="true" />
                    <span className="editor-name">{label}</span>
                    {counts.get(label) ? <span className="editor-count">{num(counts.get(label)!)}</span> : null}
                    {i < 9 && <kbd>{i + 1}</kbd>}
                  </button>
                </li>
              ))}
            </ul>
            <form
              className="editor-add"
              onSubmit={(e) => {
                e.preventDefault();
                store.addLabel(newLabel);
                setNewLabel('');
              }}
            >
              <input
                value={newLabel}
                maxLength={256}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder={t('screen.image-2d.newLabel')}
                aria-label={t('screen.image-2d.newLabel')}
              />
              <button type="submit" disabled={!newLabel.trim()}>
                {t('screen.image-2d.addLabel')}
              </button>
            </form>
            <label className="dock-check">
              <input type="checkbox" checked={s.autoLabel} onChange={(e) => store.setAutoLabel(e.target.checked)} />
              <span>{t('screen.image-2d.autoLabel')}</span>
            </label>
          </section>

          {s.folder && (
            <section className="dock dock-files">
              <h2>{fill(t('screen.image-2d.images'), { count: num(s.folder.images.length) })}</h2>
              <input
                type="search"
                className="dock-search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('screen.image-2d.search')}
                aria-label={t('screen.image-2d.search')}
              />
              <FileList folder={s.folder} index={s.index} query={query} t={t} />
            </section>
          )}
        </aside>
      </div>

      <details className="editor-keys">
        <summary>{t('screen.image-2d.keys')}</summary>
        <ul>
          {KEYS.map((key) => (
            <li key={key}>{t(`screen.image-2d.keys.${key}`)}</li>
          ))}
        </ul>
      </details>
      <PlannedSlots manifest={manifest} t={t} ready={['classification', 'bbox', 'polygon', 'semantic', 'keypoint', 'obb']} />
      <LabelDialog t={t} lang={lang} />
    </article>
  );
}
