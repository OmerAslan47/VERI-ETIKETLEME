import {
  memo,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
} from 'react';
import type {
  AgentAction,
  AgentActionType,
  StepErrorType,
  StepVerdict,
  VlmMessage,
  VlmMessageRole,
  VlmRegion,
  VlmTask,
} from '../../bridge.ts';
import { fill, type Lang, type Translate } from '../../i18n/index.ts';
import VlmCanvas, { vlmViewCommand, vlmZoomStore } from './VlmCanvas.tsx';
import {
  AGENT_ACTION_TYPES,
  STEP_ERROR_TYPES,
  countImagePending,
  firstErrorStep,
  regionColor,
  summarizeAction,
} from './vlm-helpers.ts';
import * as store from './vlm-store.ts';

type SideTab = 'main' | 'auto' | 'files';

// A ref callback runs when a row becomes active, so the row that A/D or W/S moved to stays in view.
const keepInView = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' });

const ZoomBadge = memo(function ZoomBadge() {
  const z = useSyncExternalStore(vlmZoomStore.subscribe, vlmZoomStore.get);
  return <span className="vlm-zoom-badge">{Math.round(z * 100)}%</span>;
});

const FileRow = memo(function FileRow({
  index,
  rel,
  labeled,
  active,
  labeledLabel,
}: {
  index: number;
  rel: string;
  labeled: boolean;
  active: boolean;
  labeledLabel: string;
}) {
  return (
    <button
      type="button"
      ref={active ? keepInView : undefined}
      className={`editor-item vlm-file-row${active ? ' active' : ''}`}
      aria-current={active ? 'true' : undefined}
      onClick={() => void store.openAt(index)}
    >
      <bdi dir="ltr" className="vlm-file-name">
        {rel}
      </bdi>
      {labeled && (
        <span className="vlm-dot-labeled" title={labeledLabel} aria-label={labeledLabel}>
          ●
        </span>
      )}
    </button>
  );
});

const StepRow = memo(function StepRow({
  stepIndex,
  summary,
  verdict,
  hasCorrection,
  isPending,
  active,
  verdictTitle,
  correctedTitle,
}: {
  stepIndex: number;
  summary: string;
  verdict: StepVerdict;
  hasCorrection: boolean;
  isPending: boolean;
  active: boolean;
  verdictTitle: string;
  correctedTitle: string;
}) {
  const badgeClass =
    verdict === 'correct'
      ? 'vlm-badge-ok'
      : verdict === 'incorrect'
        ? 'vlm-badge-err'
        : verdict === 'unsure'
          ? 'vlm-badge-unsure'
          : 'vlm-badge-none';
  return (
    <button
      type="button"
      ref={active ? keepInView : undefined}
      className={`vlm-step-row${active ? ' active' : ''}${isPending ? ' pending' : ''}`}
      aria-current={active ? 'step' : undefined}
      onClick={() => store.selectStep(stepIndex)}
    >
      <span className="vlm-step-num">#{stepIndex + 1}</span>
      <span className="vlm-step-sum">{summary}</span>
      <span className={`vlm-step-badge ${badgeClass}`} title={verdictTitle}>
        {verdict === 'correct' ? '✓' : verdict === 'incorrect' ? '✕' : verdict === 'unsure' ? '?' : '·'}
      </span>
      {hasCorrection && (
        <span className="vlm-step-corr-dot" title={correctedTitle}>
          ✎
        </span>
      )}
    </button>
  );
});

const RegionRow = memo(function RegionRow({
  region,
  selected,
  readOnly,
  t,
}: {
  region: VlmRegion;
  selected: boolean;
  readOnly: boolean;
  t: Translate;
}) {
  const color = regionColor(region.label || region.id);
  const coords =
    region.type === 'bbox'
      ? `${Math.round(region.points[0][0])},${Math.round(region.points[0][1])}–${Math.round(region.points[1][0])},${Math.round(region.points[1][1])}`
      : `${Math.round(region.points[0][0])},${Math.round(region.points[0][1])}`;
  return (
    <div
      className={`vlm-region-row${selected ? ' selected' : ''}${region.review === 'pending' ? ' pending' : ''}`}
      onClick={() => store.selectRegion(region.id)}
    >
      <span className="vlm-region-id" style={{ backgroundColor: color }}>
        {region.id}
      </span>
      <input
        type="text"
        className="vlm-region-label-input" dir="auto"
        value={region.label}
        disabled={readOnly}
        aria-label={t('screen.text-multimodal.vlm.regionLabel')}
        onChange={(e) => store.renameRegion(region.id, e.target.value)}
        onClick={(e) => e.stopPropagation()}
      />
      <span className="vlm-region-coords" dir="ltr">
        {coords}
      </span>
      <button
        type="button"
        className="vlm-chip-insert-btn"
        disabled={readOnly}
        title={t('screen.text-multimodal.vlm.insertChip')}
        onClick={(e) => {
          e.stopPropagation();
          store.insertChipIntoSelectedMessage(region.id);
        }}
      >
        +[{region.id}]
      </button>
      {region.review === 'pending' && (
        <button
          type="button"
          className="vlm-accept-btn"
          disabled={readOnly}
          onClick={(e) => {
            e.stopPropagation();
            store.acceptRegion(region.id);
          }}
        >
          ✓
        </button>
      )}
      <button
        type="button"
        className="vlm-del-btn"
        disabled={readOnly}
        title={t('screen.text-multimodal.delete')}
        onClick={(e) => {
          e.stopPropagation();
          store.deleteRegion(region.id);
        }}
      >
        ×
      </button>
    </div>
  );
});

const MessageRow = memo(function MessageRow({
  msg,
  index,
  total,
  selected,
  highlighted,
  readOnly,
  t,
}: {
  msg: VlmMessage;
  index: number;
  total: number;
  selected: boolean;
  highlighted: boolean;
  readOnly: boolean;
  t: Translate;
}) {
  return (
    <div
      className={`vlm-msg-row${selected ? ' selected' : ''}${highlighted ? ' highlighted' : ''}${msg.review === 'pending' ? ' pending' : ''}`}
      onClick={() => store.selectMessage(msg.id)}
    >
      <div className="vlm-msg-head">
        <select
          className="vlm-msg-role"
          value={msg.role}
          disabled={readOnly}
          aria-label={t('screen.text-multimodal.vlm.msgRole')}
          onChange={(e) => store.updateMessageRole(msg.id, e.target.value as VlmMessageRole)}
        >
          <option value="user">{t('screen.text-multimodal.vlm.role.user')}</option>
          <option value="assistant">{t('screen.text-multimodal.vlm.role.assistant')}</option>
          <option value="tool">{t('screen.text-multimodal.vlm.role.tool')}</option>
        </select>
        {msg.review === 'pending' && (
          <span className="vlm-pending-pill">{t('screen.text-multimodal.pendingMark')}</span>
        )}
        <div className="vlm-msg-actions">
          {msg.review === 'pending' && (
            <button
              type="button"
              className="vlm-accept-btn"
              disabled={readOnly}
              onClick={() => store.acceptMessage(msg.id)}
            >
              {t('screen.text-multimodal.accept')}
            </button>
          )}
          <button
            type="button"
            disabled={readOnly || index === 0}
            title={t('screen.text-multimodal.vlm.moveUp')}
            onClick={() => store.moveMessage(msg.id, -1)}
          >
            ↑
          </button>
          <button
            type="button"
            disabled={readOnly || index === total - 1}
            title={t('screen.text-multimodal.vlm.moveDown')}
            onClick={() => store.moveMessage(msg.id, 1)}
          >
            ↓
          </button>
          <button
            type="button"
            className="vlm-del-btn"
            disabled={readOnly}
            title={t('screen.text-multimodal.delete')}
            onClick={() => store.deleteMessage(msg.id)}
          >
            ×
          </button>
        </div>
      </div>
      <textarea
        className="vlm-msg-text" dir="auto"
        rows={2}
        value={msg.text}
        disabled={readOnly}
        placeholder={t('screen.text-multimodal.vlm.msgPlaceholder')}
        onChange={(e) => store.updateMessageText(msg.id, e.target.value)}
      />
      {msg.regionIds.length > 0 && (
        <div className="vlm-msg-chips">
          {msg.regionIds.map((rid) => (
            <button
              key={rid}
              type="button"
              className="vlm-chip-tag"
              onClick={(e) => {
                e.stopPropagation();
                store.selectRegion(rid);
              }}
            >
              [{rid}]
            </button>
          ))}
        </div>
      )}
    </div>
  );
});

export default function VlmEditor({ t, lang }: { t: Translate; lang: Lang }) {
  const s = useSyncExternalStore(store.subscribe, store.getState);
  const nf = useMemo(() => new Intl.NumberFormat(lang), [lang]);
  const num = (n: number) => nf.format(n);
  const [sideTab, setSideTab] = useState<SideTab>('main');
  const [fileQuery, setFileQuery] = useState('');
  const [transport, setTransport] = useState<'http' | 'stdio'>('http');
  const [hookUrl, setHookUrl] = useState('http://127.0.0.1:8765');
  const [hookTask, setHookTask] = useState<VlmTask | ''>('');
  const [hookPrompt, setHookPrompt] = useState('');

  const readOnly = Boolean(s.readOnly);
  const currentItem = s.folder?.items[s.index] ?? null;
  const currentStep = s.mode === 'trajectory' ? (s.steps[s.stepIndex] ?? null) : null;
  const currentReview = s.mode === 'trajectory' ? (s.review[s.stepIndex] ?? null) : null;

  const pendingCount = useMemo(() => {
    if (s.mode === 'image-chat') {
      return countImagePending(s.regions, s.messages, s.caption, s.captionReview);
    }
    return s.review.filter((r) => r.review === 'pending').length;
  }, [s.mode, s.regions, s.messages, s.caption, s.captionReview, s.review]);

  const filteredFiles = useMemo(() => {
    if (!s.folder) return [];
    const q = fileQuery.trim().toLowerCase();
    return s.folder.items
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => !q || item.rel.toLowerCase().includes(q));
  }, [s.folder, fileQuery]);

  const stepSummaries = useMemo(
    () => s.steps.map((step) => summarizeAction(step.action)),
    [s.steps],
  );

  const visibleSteps = useMemo(() => {
    return s.steps
      .map((step, i) => ({ step, rev: s.review[i], summary: stepSummaries[i] }))
      .filter(({ rev }) => !s.filterErrorsOnly || rev?.verdict === 'incorrect');
  }, [s.steps, s.review, stepSummaries, s.filterErrorsOnly]);

  const errorCount = useMemo(
    () => s.review.filter((r) => r.verdict === 'incorrect').length,
    [s.review],
  );

  // Global keyboard shortcuts (e.code; blocked inside text inputs except Ctrl+S, Ctrl+Enter, Esc)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inText = Boolean(
        target &&
          (target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable ||
            (target.tagName === 'INPUT' &&
              !['checkbox', 'radio', 'button'].includes((target as HTMLInputElement).type))),
      );

      const ctrl = e.ctrlKey || e.metaKey;

      if (ctrl && e.code === 'KeyS') {
        e.preventDefault();
        void store.saveNow();
        return;
      }

      if (ctrl && (e.code === 'Enter' || e.code === 'NumpadEnter')) {
        e.preventDefault();
        const st = store.getState();
        if (st.mode === 'image-chat') {
          store.addMessage();
        } else if (st.steps.length > 0) {
          store.acceptSelectedPending();
          store.moveStep(1);
        }
        return;
      }

      if (e.code === 'Escape') {
        if (inText && target) target.blur();
        store.setTool('select');
        store.selectRegion(null);
        return;
      }

      if (inText) return;

      if (ctrl && e.code === 'KeyU') {
        e.preventDefault();
        void store.openFolder();
        return;
      }
      if (ctrl && e.code === 'KeyZ' && !e.shiftKey) {
        e.preventDefault();
        store.undo();
        return;
      }
      if (ctrl && (e.code === 'KeyY' || (e.shiftKey && e.code === 'KeyZ'))) {
        e.preventDefault();
        store.redo();
        return;
      }
      if (ctrl || e.altKey) return;

      const st = store.getState();
      switch (e.code) {
        case 'KeyA':
          e.preventDefault();
          store.stepItem(-1);
          break;
        case 'KeyD':
          e.preventDefault();
          store.stepItem(1);
          break;
        case 'KeyW':
        case 'ArrowUp':
          if (st.mode === 'trajectory') {
            e.preventDefault();
            store.moveStep(-1);
          }
          break;
        case 'KeyS':
        case 'ArrowDown':
          if (st.mode === 'trajectory') {
            e.preventDefault();
            store.moveStep(1);
          }
          break;
        case 'KeyR':
          e.preventDefault();
          store.setTool('bbox');
          break;
        case 'KeyK':
          e.preventDefault();
          store.setTool('point');
          break;
        case 'KeyV':
          e.preventDefault();
          store.setTool('select');
          break;
        case 'Digit1':
          if (st.mode === 'trajectory') {
            e.preventDefault();
            store.setStepVerdict('correct');
          }
          break;
        case 'Digit2':
          if (st.mode === 'trajectory') {
            e.preventDefault();
            store.setStepVerdict('incorrect');
          }
          break;
        case 'Digit3':
          if (st.mode === 'trajectory') {
            e.preventDefault();
            store.setStepVerdict('unsure');
          }
          break;
        case 'KeyF':
          e.preventDefault();
          vlmViewCommand('fit');
          break;
        case 'Equal':
        case 'NumpadAdd':
          e.preventDefault();
          vlmViewCommand('in');
          break;
        case 'Minus':
        case 'NumpadSubtract':
          e.preventDefault();
          vlmViewCommand('out');
          break;
        case 'Enter':
        case 'NumpadEnter':
          e.preventDefault();
          store.acceptSelectedPending();
          break;
        case 'Delete':
          e.preventDefault();
          if (st.mode === 'image-chat' && st.selectedRegionId) {
            store.deleteRegion(st.selectedRegionId);
          } else if (st.mode === 'trajectory') {
            store.clearCorrectedAction();
          }
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Helper to update correctedAction form fields
  function patchCorrectionField(patch: Partial<AgentAction>, coalesceKey?: string) {
    if (!currentStep || !currentReview) return;
    const base: AgentAction = currentReview.correctedAction ?? {
      type: currentStep.action.type,
      ...(currentStep.action.point ? { point: [...currentStep.action.point] as [number, number] } : {}),
      ...(currentStep.action.bbox ? { bbox: [...currentStep.action.bbox] as [number, number, number, number] } : {}),
    };
    store.setCorrectedAction({ ...base, ...patch }, coalesceKey);
  }

  function onCorrCoordChange(kind: 'px' | 'py' | 'bx1' | 'by1' | 'bx2' | 'by2', e: ChangeEvent<HTMLInputElement>) {
    const val = Number(e.target.value);
    if (!Number.isFinite(val)) return;
    const cur = currentReview?.correctedAction;
    if (kind === 'px' || kind === 'py') {
      const p: [number, number] = cur?.point ? [...cur.point] : [0, 0];
      if (kind === 'px') p[0] = val;
      else p[1] = val;
      patchCorrectionField({ point: p }, 'corr-point');
    } else {
      const b: [number, number, number, number] = cur?.bbox ? [...cur.bbox] : [0, 0, Math.max(10, s.width), Math.max(10, s.height)];
      if (kind === 'bx1') b[0] = val;
      else if (kind === 'by1') b[1] = val;
      else if (kind === 'bx2') b[2] = val;
      else b[3] = val;
      patchCorrectionField({ bbox: b }, 'corr-bbox');
    }
  }

  const corr = currentReview?.correctedAction ?? null;

  return (
    <section className="vlm-editor">
      {/* Top sticky toolbar */}
      <div className="vlm-top-bar">
        <div className="vlm-mode-tabs" role="tablist" aria-label={t('screen.text-multimodal.vlm.modeLabel')}>
          <button
            type="button"
            role="tab"
            className="vlm-mode-btn vlm-mode-image"
            aria-selected={s.mode === 'image-chat'}
            onClick={() => void store.setMode('image-chat')}
          >
            {t('screen.text-multimodal.vlm.mode.imageChat')}
          </button>
          <button
            type="button"
            role="tab"
            className="vlm-mode-btn vlm-mode-trajectory"
            aria-selected={s.mode === 'trajectory'}
            onClick={() => void store.setMode('trajectory')}
          >
            {t('screen.text-multimodal.vlm.mode.trajectory')}
          </button>
        </div>

        <button type="button" className="vlm-open-btn" onClick={() => void store.openFolder()}>
          {t('screen.image-2d.openFolder')}
        </button>

        {s.folder && (
          <>
            <div className="vlm-nav-group">
              <button
                type="button"
                className="vlm-prev-btn"
                disabled={s.index <= 0}
                onClick={() => store.stepItem(-1)}
              >
                {t('screen.image-2d.prev')}
              </button>
              <span className="vlm-pos">
                {fill(t('screen.text-multimodal.vlm.position'), {
                  current: num(s.index + 1),
                  total: num(s.folder.items.length),
                })}
              </span>
              <button
                type="button"
                className="vlm-next-btn"
                disabled={s.index >= s.folder.items.length - 1}
                onClick={() => store.stepItem(1)}
              >
                {t('screen.image-2d.next')}
              </button>
            </div>

            <div className="vlm-tool-group" role="toolbar" aria-label={t('screen.text-multimodal.vlm.tools')}>
              <button
                type="button"
                className="vlm-tool-btn vlm-tool-select"
                aria-pressed={s.tool === 'select'}
                onClick={() => store.setTool('select')}
              >
                {s.mode === 'image-chat'
                  ? t('screen.text-multimodal.vlm.tool.select')
                  : t('screen.text-multimodal.vlm.tool.inspect')}
              </button>
              <button
                type="button"
                className="vlm-tool-btn vlm-tool-bbox"
                aria-pressed={s.tool === 'bbox'}
                disabled={readOnly}
                onClick={() => store.setTool('bbox')}
              >
                {s.mode === 'image-chat'
                  ? t('screen.text-multimodal.vlm.tool.bbox')
                  : t('screen.text-multimodal.vlm.tool.corrBbox')}
              </button>
              <button
                type="button"
                className="vlm-tool-btn vlm-tool-point"
                aria-pressed={s.tool === 'point'}
                disabled={readOnly}
                onClick={() => store.setTool('point')}
              >
                {s.mode === 'image-chat'
                  ? t('screen.text-multimodal.vlm.tool.point')
                  : t('screen.text-multimodal.vlm.tool.corrPoint')}
              </button>
              <button type="button" className="vlm-zoom-out-btn" onClick={() => vlmViewCommand('out')}>
                −
              </button>
              <ZoomBadge />
              <button type="button" className="vlm-zoom-in-btn" onClick={() => vlmViewCommand('in')}>
                +
              </button>
              <button type="button" className="vlm-fit-btn" onClick={() => vlmViewCommand('fit')}>
                {t('screen.text-multimodal.vlm.fit')}
              </button>
            </div>

            <div className="vlm-save-group">
              <button
                type="button"
                className="vlm-undo-btn"
                disabled={s.undo.length === 0 || readOnly}
                onClick={() => store.undo()}
              >
                {t('screen.image-2d.undo')}
              </button>
              <button
                type="button"
                className="vlm-redo-btn"
                disabled={s.redo.length === 0 || readOnly}
                onClick={() => store.redo()}
              >
                {t('screen.image-2d.redo')}
              </button>
              <button
                type="button"
                className="vlm-save-btn"
                disabled={readOnly || s.save === 'saving'}
                onClick={() => void store.saveNow()}
              >
                {t('screen.image-2d.saveNow')}
              </button>
              <span className={`vlm-save-status save-${s.save}`}>
                {t(`screen.image-2d.save.${s.save}` as Parameters<Translate>[0])}
              </span>
              {pendingCount > 0 && !readOnly && (
                <button
                  type="button"
                  className="vlm-accept-all-btn"
                  onClick={() => store.acceptAllPending()}
                >
                  {fill(t('screen.text-multimodal.acceptAll'), { count: num(pendingCount) })}
                </button>
              )}
            </div>
          </>
        )}
      </div>

      {/* Banners (errors, read-only, truncated, kept, notice) */}
      {(s.error || s.readOnly || s.folder?.truncated || s.kept > 0 || s.notice) && (
        <div className="vlm-banners">
          {s.error && (
            <div className="vlm-banner error" role="alert">
              <span>
                {t(s.error)}
                {s.errorDetail ? ` (${s.errorDetail})` : ''}
              </span>
              {s.folder && (
                <button type="button" className="vlm-reload-btn" onClick={() => void store.reloadCurrent()}>
                  {t('screen.image-2d.reload')}
                </button>
              )}
            </div>
          )}
          {s.readOnly && s.readOnly !== s.error && (
            <div className="vlm-banner warn" role="status">
              <span>
                {t('screen.image-2d.readOnly')}: {t(s.readOnly)}
              </span>
              <button type="button" className="vlm-reload-btn" onClick={() => void store.reloadCurrent()}>
                {t('screen.image-2d.reload')}
              </button>
            </div>
          )}
          {s.folder?.truncated && (
            <div className="vlm-banner warn">
              {fill(t('screen.text-multimodal.vlm.truncated'), { count: num(s.folder.items.length) })}
            </div>
          )}
          {s.kept > 0 && (
            <div className="vlm-banner info">
              {fill(t('screen.text-multimodal.vlm.kept'), { count: num(s.kept) })}
            </div>
          )}
          {s.notice && (
            <div className="vlm-banner info">
              {fill(
                t(s.notice.key),
                Object.fromEntries(
                  Object.entries(s.notice.values).map(([k, v]) => [k, typeof v === 'number' ? num(v) : v]),
                ),
              )}
            </div>
          )}
        </div>
      )}

      {/* Empty state when no folder is open */}
      {!s.folder ? (
        <div className="vlm-empty-state">
          <p>
            {s.mode === 'image-chat'
              ? t('screen.text-multimodal.vlm.emptyImage')
              : t('screen.text-multimodal.vlm.emptyTraj')}
          </p>
          <p className="vlm-format-hint">{t('screen.text-multimodal.vlm.formatHint')}</p>
        </div>
      ) : (
        <div className={`vlm-workspace mode-${s.mode}`}>
          {/* Left step strip in trajectory mode */}
          {s.mode === 'trajectory' && (
            <aside className="vlm-step-strip" aria-label={t('screen.text-multimodal.vlm.steps')}>
              <div className="vlm-step-strip-head">
                <label className="vlm-inline-check">
                  <input
                    type="checkbox"
                    className="vlm-filter-errors"
                    checked={s.filterErrorsOnly}
                    onChange={(e) => store.setFilterErrorsOnly(e.target.checked)}
                  />
                  <span>
                    {fill(t('screen.text-multimodal.vlm.onlyErrors'), { count: num(errorCount) })}
                  </span>
                </label>
                <button
                  type="button"
                  className="vlm-jump-error"
                  disabled={errorCount === 0}
                  onClick={() => {
                    const idx = firstErrorStep(s.review);
                    if (idx >= 0) store.selectStep(idx);
                  }}
                >
                  {t('screen.text-multimodal.vlm.jumpFirstError')}
                </button>
              </div>
              <div className="vlm-step-list">
                {visibleSteps.length === 0 ? (
                  <p className="vlm-muted">{t('screen.text-multimodal.vlm.noSteps')}</p>
                ) : (
                  visibleSteps.map(({ step, rev, summary }) => (
                    <StepRow
                      key={step.stepIndex}
                      stepIndex={step.stepIndex}
                      summary={summary}
                      verdict={rev?.verdict ?? null}
                      hasCorrection={Boolean(rev?.correctedAction)}
                      isPending={rev?.review === 'pending'}
                      active={s.stepIndex === step.stepIndex}
                      verdictTitle={
                        rev?.verdict
                          ? t(`screen.text-multimodal.vlm.verdict.${rev.verdict}` as Parameters<Translate>[0])
                          : t('screen.text-multimodal.vlm.verdict.none')
                      }
                      correctedTitle={t('screen.text-multimodal.vlm.correctedBadge')}
                    />
                  ))
                )}
              </div>
            </aside>
          )}

          {/* Center canvas */}
          <div className="vlm-center-col">
            {currentItem && (
              <div className="vlm-item-title">
                <bdi dir="ltr">{currentItem.rel}</bdi>
                {s.mode === 'trajectory' && currentStep && (
                  <span className="vlm-step-crumb">
                    {' '}
                    ·{' '}
                    {fill(t('screen.text-multimodal.vlm.stepPos'), {
                      current: num(s.stepIndex + 1),
                      total: num(s.steps.length),
                    })}
                  </span>
                )}
              </div>
            )}
            <VlmCanvas t={t} lang={lang} />
          </div>

          {/* Right side panel */}
          <aside className="vlm-side text-side">
            <div className="text-side-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                className="vlm-side-tab-main"
                aria-selected={sideTab === 'main'}
                onClick={() => setSideTab('main')}
              >
                {s.mode === 'image-chat'
                  ? t('screen.text-multimodal.vlm.tab.chat')
                  : t('screen.text-multimodal.vlm.tab.review')}
              </button>
              <button
                type="button"
                role="tab"
                className="vlm-side-tab-auto"
                aria-selected={sideTab === 'auto'}
                onClick={() => setSideTab('auto')}
              >
                {t('screen.text-multimodal.tab.auto')}
              </button>
              <button
                type="button"
                role="tab"
                className="vlm-side-tab-files"
                aria-selected={sideTab === 'files'}
                onClick={() => setSideTab('files')}
              >
                {fill(t('screen.text-multimodal.tab.files'), { count: num(s.folder.items.length) })}
              </button>
            </div>

            <div className="text-pane vlm-pane">
              {/* TAB 1: IMAGE-CHAT */}
              {sideTab === 'main' && s.mode === 'image-chat' && (
                <div className="vlm-chat-panel">
                  <div className="vlm-section-head">
                    <h3>{t('screen.text-multimodal.vlm.caption')}</h3>
                    {s.captionReview === 'pending' && (
                      <button
                        type="button"
                        className="vlm-accept-btn"
                        disabled={readOnly}
                        onClick={() => store.acceptCaption()}
                      >
                        {t('screen.text-multimodal.accept')}
                      </button>
                    )}
                  </div>
                  <textarea
                    dir="auto"
                    className={`vlm-caption-input${s.captionReview === 'pending' ? ' pending' : ''}`}
                    rows={2}
                    value={s.caption}
                    disabled={readOnly}
                    placeholder={t('screen.text-multimodal.vlm.captionPlaceholder')}
                    onChange={(e) => store.setCaption(e.target.value)}
                  />

                  <div className="vlm-section-head">
                    <h3>{fill(t('screen.text-multimodal.vlm.messages'), { count: num(s.messages.length) })}</h3>
                    <button
                      type="button"
                      className="vlm-add-msg-btn"
                      disabled={readOnly}
                      onClick={() => store.addMessage()}
                    >
                      + {t('screen.text-multimodal.vlm.addMessage')}
                    </button>
                  </div>
                  <div className="vlm-msg-list">
                    {s.messages.length === 0 ? (
                      <p className="vlm-muted">{t('screen.text-multimodal.vlm.noMessages')}</p>
                    ) : (
                      s.messages.map((msg, idx) => (
                        <MessageRow
                          key={msg.id}
                          msg={msg}
                          index={idx}
                          total={s.messages.length}
                          selected={s.selectedMessageId === msg.id}
                          highlighted={Boolean(s.selectedRegionId && msg.regionIds.includes(s.selectedRegionId))}
                          readOnly={readOnly}
                          t={t}
                        />
                      ))
                    )}
                  </div>

                  <div className="vlm-section-head">
                    <h3>{fill(t('screen.text-multimodal.vlm.regions'), { count: num(s.regions.length) })}</h3>
                  </div>
                  <div className="vlm-region-list">
                    {s.regions.length === 0 ? (
                      <p className="vlm-muted">{t('screen.text-multimodal.vlm.noRegions')}</p>
                    ) : (
                      s.regions.map((r) => (
                        <RegionRow
                          key={r.id}
                          region={r}
                          selected={s.selectedRegionId === r.id}
                          readOnly={readOnly}
                          t={t}
                        />
                      ))
                    )}
                  </div>
                </div>
              )}

              {/* TAB 1: TRAJECTORY REVIEW */}
              {sideTab === 'main' && s.mode === 'trajectory' && (
                <div className="vlm-review-panel">
                  <h3>{t('screen.text-multimodal.vlm.goal')}</h3>
                  <p className="vlm-goal-text" dir="auto">{s.goal || '—'}</p>

                  {currentStep && currentReview ? (
                    <>
                      {currentStep.thought && (
                        <>
                          <h3>{t('screen.text-multimodal.vlm.thought')}</h3>
                          <p className="vlm-thought-text" dir="auto">{currentStep.thought}</p>
                        </>
                      )}

                      <h3>{t('screen.text-multimodal.vlm.origAction')}</h3>
                      <pre className="vlm-code-block" dir="ltr">
                        {JSON.stringify(currentStep.action, null, 2)}
                      </pre>

                      {currentStep.action.toolCall && (
                        <>
                          <h3>{t('screen.text-multimodal.vlm.toolCall')}</h3>
                          <pre className="vlm-code-block" dir="ltr">
                            {`${currentStep.action.toolCall.name}(${currentStep.action.toolCall.arguments})`}
                          </pre>
                        </>
                      )}

                      {currentStep.action.toolResult && (
                        <>
                          <h3>{t('screen.text-multimodal.vlm.toolResult')}</h3>
                          <pre className="vlm-code-block" dir="ltr">
                            {currentStep.action.toolResult}
                          </pre>
                        </>
                      )}

                      <div className="vlm-section-head">
                        <h3>{t('screen.text-multimodal.vlm.verdictTitle')}</h3>
                        {currentReview.review === 'pending' && (
                          <button
                            type="button"
                            className="vlm-accept-btn"
                            disabled={readOnly}
                            onClick={() => store.acceptSelectedPending()}
                          >
                            {t('screen.text-multimodal.accept')}
                          </button>
                        )}
                      </div>
                      <div className="vlm-verdict-row">
                        <button
                          type="button"
                          className="vlm-verdict-btn vlm-verdict-correct"
                          aria-pressed={currentReview.verdict === 'correct'}
                          disabled={readOnly}
                          onClick={() => store.setStepVerdict('correct')}
                        >
                          1 · {t('screen.text-multimodal.vlm.verdict.correct')}
                        </button>
                        <button
                          type="button"
                          className="vlm-verdict-btn vlm-verdict-incorrect"
                          aria-pressed={currentReview.verdict === 'incorrect'}
                          disabled={readOnly}
                          onClick={() => store.setStepVerdict('incorrect')}
                        >
                          2 · {t('screen.text-multimodal.vlm.verdict.incorrect')}
                        </button>
                        <button
                          type="button"
                          className="vlm-verdict-btn vlm-verdict-unsure"
                          aria-pressed={currentReview.verdict === 'unsure'}
                          disabled={readOnly}
                          onClick={() => store.setStepVerdict('unsure')}
                        >
                          3 · {t('screen.text-multimodal.vlm.verdict.unsure')}
                        </button>
                      </div>

                      {currentReview.verdict === 'incorrect' && (
                        <label className="vlm-field">
                          <span>{t('screen.text-multimodal.vlm.errorType')}</span>
                          <select
                            className="vlm-error-type-select"
                            value={currentReview.errorType ?? ''}
                            disabled={readOnly}
                            onChange={(e) =>
                              store.setStepErrorType((e.target.value || null) as StepErrorType)
                            }
                          >
                            <option value="">—</option>
                            {STEP_ERROR_TYPES.map((et) => (
                              <option key={et} value={et}>
                                {t(`screen.text-multimodal.vlm.errType.${et}` as Parameters<Translate>[0])}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}

                      <div className="vlm-section-head">
                        <h3>{t('screen.text-multimodal.vlm.corrAction')}</h3>
                        {corr && (
                          <button
                            type="button"
                            className="vlm-clear-corr-btn"
                            disabled={readOnly}
                            onClick={() => store.clearCorrectedAction()}
                          >
                            {t('screen.text-multimodal.vlm.clearCorrection')}
                          </button>
                        )}
                      </div>
                      <div className="vlm-corr-form">
                        <label className="vlm-field">
                          <span>{t('screen.text-multimodal.vlm.actionType')}</span>
                          <select
                            className="vlm-corr-type"
                            value={corr?.type ?? ''}
                            disabled={readOnly}
                            onChange={(e) => {
                              const v = e.target.value as AgentActionType | '';
                              if (!v) store.clearCorrectedAction();
                              else patchCorrectionField({ type: v });
                            }}
                          >
                            <option value="">—</option>
                            {AGENT_ACTION_TYPES.map((at) => (
                              <option key={at} value={at}>
                                {at}
                              </option>
                            ))}
                          </select>
                        </label>

                        <div className="vlm-coord-grid">
                          <label className="vlm-field">
                            <span>X</span>
                            <input
                              type="number"
                              className="vlm-corr-px"
                              value={corr?.point ? corr.point[0] : ''}
                              disabled={readOnly}
                              onChange={(e) => onCorrCoordChange('px', e)}
                            />
                          </label>
                          <label className="vlm-field">
                            <span>Y</span>
                            <input
                              type="number"
                              className="vlm-corr-py"
                              value={corr?.point ? corr.point[1] : ''}
                              disabled={readOnly}
                              onChange={(e) => onCorrCoordChange('py', e)}
                            />
                          </label>
                        </div>

                        <label className="vlm-field">
                          <span>{t('screen.text-multimodal.vlm.actionText')}</span>
                          <input
                            type="text"
                            className="vlm-corr-text"
                            value={corr?.text ?? ''}
                            disabled={readOnly}
                            onChange={(e) =>
                              patchCorrectionField({ text: e.target.value || null }, 'corr-text')
                            }
                          />
                        </label>
                      </div>

                      <label className="vlm-field">
                        <span>{t('screen.text-multimodal.vlm.note')}</span>
                        <textarea
                          className="vlm-step-note" dir="auto"
                          rows={2}
                          value={currentReview.note}
                          disabled={readOnly}
                          onChange={(e) => store.setStepNote(e.target.value)}
                        />
                      </label>
                    </>
                  ) : (
                    <p className="vlm-muted">{t('screen.text-multimodal.vlm.noSteps')}</p>
                  )}
                </div>
              )}

              {/* TAB 2: HOOK & EXPORT */}
              {sideTab === 'auto' && (
                <div className="vlm-auto-panel">
                  <div className="vlm-hook-panel">
                    <h3>{t('screen.text-multimodal.vlm.hookTitle')}</h3>
                    <div className="vlm-radio-row">
                      <label>
                        <input
                          type="radio"
                          name="vlm-transport"
                          checked={transport === 'http'}
                          onChange={() => setTransport('http')}
                        />{' '}
                        HTTP
                      </label>
                      <label>
                        <input
                          type="radio"
                          name="vlm-transport"
                          checked={transport === 'stdio'}
                          onChange={() => setTransport('stdio')}
                        />{' '}
                        Python stdio
                      </label>
                    </div>

                    {transport === 'http' ? (
                      <input
                        type="text"
                        className="vlm-hook-url"
                        dir="ltr"
                        value={hookUrl}
                        onChange={(e) => setHookUrl(e.target.value)}
                        placeholder="http://127.0.0.1:8765"
                      />
                    ) : (
                      <div className="vlm-hook-stdio-row">
                        <button
                          type="button"
                          className="vlm-pick-script-btn"
                          onClick={() => void store.pickHookScript('Python')}
                        >
                          {s.scriptName || t('screen.text-multimodal.vlm.pickScript')}
                        </button>
                        <button
                          type="button"
                          className="vlm-pick-python-btn"
                          onClick={() => void store.pickHookPython('Python')}
                        >
                          {s.pythonName || t('screen.text-multimodal.vlm.pickPython')}
                        </button>
                      </div>
                    )}

                    <div className="vlm-hook-actions">
                      {!s.hook ? (
                        <button
                          type="button"
                          className="vlm-connect-btn"
                          disabled={s.work !== null}
                          onClick={() =>
                            void store.connectHook(
                              transport === 'http' ? { transport: 'http', url: hookUrl } : { transport: 'stdio' },
                            )
                          }
                        >
                          {t('screen.text-multimodal.vlm.connect')}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="vlm-disconnect-btn"
                          onClick={() => void store.disconnectHook()}
                        >
                          {t('screen.text-multimodal.vlm.disconnect')}
                        </button>
                      )}
                    </div>

                    {s.hook && (
                      <div className="vlm-hook-connected">
                        <p className="vlm-hook-info" dir="ltr">
                          {s.hook.modelId} @ {s.hook.modelVersion}
                        </p>
                        <label className="vlm-field">
                          <span>{t('screen.text-multimodal.vlm.hookTask')}</span>
                          <select
                            className="vlm-hook-task-select"
                            value={hookTask || s.hook.tasks[0]}
                            onChange={(e) => setHookTask(e.target.value as VlmTask)}
                          >
                            {s.hook.tasks.map((tk) => (
                              <option key={tk} value={tk}>
                                {tk}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="vlm-field">
                          <span>{t('screen.text-multimodal.vlm.hookPrompt')}</span>
                          <input
                            type="text"
                            className="vlm-hook-prompt" dir="auto"
                            value={hookPrompt}
                            onChange={(e) => setHookPrompt(e.target.value)}
                          />
                        </label>
                        <button
                          type="button"
                          className="vlm-predict-btn"
                          disabled={s.work !== null || readOnly}
                          onClick={() =>
                            void store.predictCurrent((hookTask || s.hook!.tasks[0]) as VlmTask, hookPrompt)
                          }
                        >
                          {t('screen.text-multimodal.vlm.runPredict')}
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="vlm-export-panel">
                    <h3>{t('screen.text-multimodal.vlm.exportTitle')}</h3>
                    {s.mode === 'image-chat' && (
                      <label className="vlm-inline-check">
                        <input
                          type="checkbox"
                          className="vlm-embed-images-toggle"
                          checked={s.embedImages}
                          onChange={(e) => store.setEmbedImages(e.target.checked)}
                        />
                        <span>{t('screen.text-multimodal.vlm.embedImages')}</span>
                      </label>
                    )}
                    <button
                      type="button"
                      className="vlm-export-btn"
                      disabled={s.work !== null}
                      onClick={() => void store.runExport()}
                    >
                      {t('screen.text-multimodal.vlm.exportBtn')}
                    </button>

                    {s.exported && (
                      <div className="vlm-export-result">
                        <p>
                          {fill(t('screen.text-multimodal.vlm.exportSummary'), {
                            dir: s.exported.dir,
                            exported: num(s.exported.exportedCount),
                            rejected: num(s.exported.rejectedCount),
                            skipped: num(s.exported.skippedCount),
                            pending: num(s.exported.pendingCount),
                          })}
                        </p>
                        {s.exported.written.length > 0 && (
                          <p className="vlm-muted" dir="ltr">
                            {s.exported.written.join(', ')}
                          </p>
                        )}
                        {s.exported.warnings.includes('OPENAI_RELATIVE_PATHS') && (
                          <p className="vlm-banner warn">
                            {t('screen.text-multimodal.vlm.warnOpenaiRelative')}
                          </p>
                        )}
                        <button
                          type="button"
                          className="vlm-open-output-btn"
                          onClick={() => void store.openExportOutput()}
                        >
                          {t('screen.text-multimodal.vlm.openOutput')}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 3: FILES */}
              {sideTab === 'files' && (
                <div className="vlm-files-panel">
                  <input
                    type="search"
                    className="vlm-file-search"
                    value={fileQuery}
                    onChange={(e) => setFileQuery(e.target.value)}
                    placeholder={t('screen.image-2d.search')}
                  />
                  <div className="vlm-file-list">
                    {filteredFiles.length === 0 ? (
                      <p className="vlm-muted">{t('screen.image-2d.noMatch')}</p>
                    ) : (
                      filteredFiles.map(({ item, idx }) => (
                        <FileRow
                          key={item.rel}
                          index={idx}
                          rel={item.rel}
                          labeled={item.labeled}
                          active={s.index === idx}
                          labeledLabel={t('screen.image-2d.labeled')}
                        />
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          </aside>
        </div>
      )}
    </section>
  );
}
