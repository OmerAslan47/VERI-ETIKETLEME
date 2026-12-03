import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type UIEvent,
} from 'react';
import type {
  PrefCandidate,
  PrefChatMessage,
  PrefExportFormat,
  PrefItemSummary,
  PrefRankEntry,
} from '../../bridge.ts';
import { fill, type Key, type Lang, type Translate } from '../../i18n/index.ts';
import MarkdownView from './MarkdownView.tsx';
import {
  ALL_EXPORT_FORMATS,
  SUGGESTED_TAGS,
  acceptPendingSuggestion,
  choosePairwise,
  confirmCurrentOrderRanking,
  connectHook,
  copyCandidateToEdit,
  discardPendingSuggestion,
  disconnectHook,
  getDisplayStrength,
  getPrefState,
  moveCandidateRank,
  openExportOutput,
  openItem,
  pickDataset,
  pickHookPython,
  pickHookScript,
  pickRubric,
  predictCurrentItem,
  redo,
  reloadFromDisk,
  runExport,
  saveNow,
  setCandidateRating,
  setDisplayStrength,
  setEditPreview,
  setEditedResponse,
  setHookTransport,
  setHookUrl,
  setRationale,
  setSideTab,
  submitAndAdvance,
  subscribePref,
  toggleAspects,
  toggleCandidateBad,
  toggleCandidateTieWithPrev,
  toggleEditDrawer,
  toggleExportFormat,
  toggleRawMode,
  toggleRubric,
  toggleSidePanel,
  toggleTag,
  undo,
} from './pref-store.ts';

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const STRENGTH_STEPS = [-3, -2, -1, 0, 1, 2, 3];
const LIKERT_SCORES = [0, 1, 2, 3, 4];
const ITEM_ROW_H = 34;

function isTextInput(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return type !== 'checkbox' && type !== 'radio' && type !== 'button' && type !== 'submit';
  }
  return false;
}

function wordCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

// ---------- Memoized Prompt Box ----------

const PromptBox = memo(function PromptBox({
  prompt,
  rawMode,
  collapsed,
  onToggleCollapse,
  t,
}: {
  prompt: string | PrefChatMessage[];
  rawMode: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  t: Translate;
}) {
  return (
    <section className="pref-prompt">
      <div className="pref-prompt-head">
        <strong>{t('screen.text-multimodal.pref.promptTitle')}</strong>
        <button type="button" className="pref-mini-btn" onClick={onToggleCollapse}>
          {collapsed ? t('screen.text-multimodal.pref.expand') : t('screen.text-multimodal.pref.collapse')}
        </button>
      </div>
      {!collapsed && (
        <div className="pref-prompt-body" dir="auto">
          {typeof prompt === 'string' ? (
            <MarkdownView text={prompt} raw={rawMode} />
          ) : (
            <div className="pref-chat-turns">
              {prompt.map((msg, i) => (
                <div key={i} className={`pref-chat-turn pref-role-${msg.role.toLowerCase()}`}>
                  <span className="pref-chat-role">{msg.role}</span>
                  <div className="pref-chat-content" dir="auto">
                    <MarkdownView text={msg.content} raw={rawMode} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
});

// ---------- Memoized Response Card (never re-parses 200 KB markdown on unrelated UI edits) ----------

const ResponseCard = memo(function ResponseCard({
  candidate,
  letter,
  rawMode,
  showModel,
  isSelected,
  isPending,
  isMulti,
  rankPos,
  totalCands,
  rankEntry,
  prevRank,
  readOnly,
  lang,
  t,
  onPickPairwise,
  onMoveUp,
  onMoveDown,
  onToggleTie,
  onToggleBad,
  onCopyToEdit,
}: {
  candidate: PrefCandidate;
  letter: string;
  rawMode: boolean;
  showModel: boolean;
  isSelected: boolean;
  isPending: boolean;
  isMulti: boolean;
  rankPos: number;
  totalCands: number;
  rankEntry: PrefRankEntry | null;
  prevRank: number | null;
  readOnly: boolean;
  lang: Lang;
  t: Translate;
  onPickPairwise: (slot: 'A' | 'B') => void;
  onMoveUp: (id: string) => void;
  onMoveDown: (id: string) => void;
  onToggleTie: (id: string) => void;
  onToggleBad: (id: string) => void;
  onCopyToEdit: (id: string) => void;
}) {
  const numFmt = useMemo(() => new Intl.NumberFormat(lang), [lang]);
  const chars = candidate.text.length;
  const words = useMemo(() => wordCount(candidate.text), [candidate.text]);
  const isTiedWithPrev = rankEntry !== null && prevRank !== null && rankEntry.rank === prevRank;

  return (
    <article
      className={`pref-cand-card${isSelected ? ' selected' : ''}${isPending ? ' pending' : ''}${rankEntry?.bad ? ' bad' : ''}`}
      data-cand-id={candidate.id}
    >
      <header className="pref-cand-header">
        <div className="pref-cand-title">
          <span className="pref-cand-letter">{fill(t('screen.text-multimodal.pref.responseLabel'), { letter })}</span>
          {isMulti && rankEntry && <span className="pref-rank-pill">#{rankEntry.rank}</span>}
          {isMulti && rankEntry?.bad && <span className="pref-bad-pill">{t('screen.text-multimodal.pref.badBadge')}</span>}
          {showModel && candidate.model && (
            <span className="pref-cand-model">
              <bdi dir="ltr">{candidate.model}</bdi>
            </span>
          )}
          <span className="pref-cand-meta">
            {fill(t('screen.text-multimodal.pref.charWordCount'), {
              chars: numFmt.format(chars),
              words: numFmt.format(words),
            })}
          </span>
        </div>
        <div className="pref-cand-actions">
          {!isMulti && (letter === 'A' || letter === 'B') && (
            <button
              type="button"
              className="pref-mini-btn"
              disabled={readOnly}
              aria-pressed={isSelected}
              onClick={() => onPickPairwise(letter)}
            >
              {fill(t('screen.text-multimodal.pref.chooseLetter'), { letter })}
            </button>
          )}
          {isMulti && (
            <div className="pref-rank-controls">
              <button
                type="button"
                className="pref-mini-btn pref-rank-up"
                disabled={readOnly || rankPos === 0}
                title={t('screen.text-multimodal.pref.moveUp')}
                onClick={() => onMoveUp(candidate.id)}
              >
                ↑
              </button>
              <button
                type="button"
                className="pref-mini-btn pref-rank-down"
                disabled={readOnly || rankPos >= totalCands - 1}
                title={t('screen.text-multimodal.pref.moveDown')}
                onClick={() => onMoveDown(candidate.id)}
              >
                ↓
              </button>
              {rankPos > 0 && (
                <button
                  type="button"
                  className="pref-mini-btn pref-rank-tie"
                  disabled={readOnly}
                  aria-pressed={isTiedWithPrev}
                  title={t('screen.text-multimodal.pref.tieWithPrev')}
                  onClick={() => onToggleTie(candidate.id)}
                >
                  =
                </button>
              )}
              <button
                type="button"
                className="pref-mini-btn pref-rank-bad"
                disabled={readOnly}
                aria-pressed={rankEntry?.bad ?? false}
                onClick={() => onToggleBad(candidate.id)}
              >
                {t('screen.text-multimodal.pref.markBad')}
              </button>
            </div>
          )}
          <button
            type="button"
            className="pref-mini-btn"
            disabled={readOnly}
            onClick={() => onCopyToEdit(candidate.id)}
          >
            {t('screen.text-multimodal.pref.copyToEdit')}
          </button>
        </div>
      </header>
      <div className="pref-cand-body" dir="auto">
        <MarkdownView text={candidate.text} raw={rawMode} />
      </div>
    </article>
  );
});

// ---------- Virtualized Item List Row ----------

const ItemRow = memo(function ItemRow({
  idx,
  item,
  active,
  top,
  onSelect,
}: {
  idx: number;
  item: PrefItemSummary;
  active: boolean;
  top: number;
  onSelect: (index: number) => void;
}) {
  return (
    <li className="pref-item-li" style={{ top }}>
      <button
        type="button"
        className="pref-item-row"
        aria-current={active ? 'true' : undefined}
        onClick={() => onSelect(idx)}
      >
        <span className={`editor-mark${item.labeled ? (item.pending ? ' pending' : ' on') : ''}`} aria-hidden="true">
          {item.labeled ? (item.pending ? '?' : '✓') : ''}
        </span>
        <span className="pref-item-num">{idx + 1}.</span>
        <span className="pref-item-preview" dir="auto">{item.preview || item.itemId}</span>
      </button>
    </li>
  );
});

const VirtualItemList = memo(function VirtualItemList({
  items,
  currentIndex,
  onSelect,
  t,
}: {
  items: PrefItemSummary[];
  currentIndex: number;
  onSelect: (index: number) => void;
  t: Translate;
}) {
  const [filter, setFilter] = useState<'all' | 'unlabeled' | 'labeled' | 'pending'>('all');
  const [query, setQuery] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(320);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const h = entries[0]?.contentRect.height;
      if (h && h > 0) setHeight(h);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out: { idx: number; item: PrefItemSummary }[] = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (filter === 'unlabeled' && it.labeled) continue;
      if (filter === 'labeled' && (!it.labeled || it.pending)) continue;
      if (filter === 'pending' && !it.pending) continue;
      if (q && !it.itemId.toLowerCase().includes(q) && !it.preview.toLowerCase().includes(q)) continue;
      out.push({ idx: i, item: it });
    }
    return out;
  }, [items, filter, query]);

  const onScroll = useCallback((e: UIEvent<HTMLDivElement>) => {
    setScrollTop(e.currentTarget.scrollTop);
  }, []);

  const overscan = 6;
  const start = Math.max(0, Math.floor(scrollTop / ITEM_ROW_H) - overscan);
  const end = Math.min(filtered.length, Math.ceil((scrollTop + height) / ITEM_ROW_H) + overscan);
  const visible = filtered.slice(start, end);

  return (
    <div className="pref-items-pane">
      <input
        type="search"
        className="pref-search"
        value={query}
        placeholder={t('screen.image-2d.search')}
        onChange={(e) => {
          setQuery(e.target.value);
          setScrollTop(0);
        }}
      />
      <div className="pref-filter-row">
        {(['all', 'unlabeled', 'labeled', 'pending'] as const).map((f) => (
          <button
            key={f}
            type="button"
            className="pref-mini-btn"
            aria-pressed={filter === f}
            onClick={() => {
              setFilter(f);
              setScrollTop(0);
            }}
          >
            {t(`screen.text-multimodal.pref.filter.${f}` as Key)}
          </button>
        ))}
      </div>
      <div ref={boxRef} className="pref-item-list" onScroll={onScroll}>
        {filtered.length === 0 ? (
          <p className="hint">{t('screen.image-2d.noMatch')}</p>
        ) : (
          <ul style={{ height: filtered.length * ITEM_ROW_H }}>
            {visible.map(({ idx, item }, i) => (
              <ItemRow
                key={item.itemId}
                idx={idx}
                item={item}
                active={idx === currentIndex}
                top={(start + i) * ITEM_ROW_H}
                onSelect={onSelect}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
});

// ---------- Main Preference Editor ----------

export default function PrefEditor({ t, lang }: { t: Translate; lang: Lang }) {
  const st = useSyncExternalStore(subscribePref, getPrefState, getPrefState);
  const [promptCollapsed, setPromptCollapsed] = useState(false);
  const [customTag, setCustomTag] = useState('');
  const rationaleRef = useRef<HTMLTextAreaElement>(null);
  const numFmt = useMemo(() => new Intl.NumberFormat(lang), [lang]);

  const isMulti = st.candidates.length >= 3;
  const isDecided = st.review === 'accepted' && (st.decision !== null || st.ranking.length > 0);
  const showModel = isDecided && st.blindRevealed;
  const displayStrength = getDisplayStrength(st);
  const readOnly = Boolean(st.readOnly);

  // Order candidates for display: in 3+ ranking mode, show in active ranking order once ranked.
  const orderedCards = useMemo(() => {
    if (isMulti && st.ranking.length === st.candidates.length) {
      const byId = new Map(st.candidates.map((c) => [c.id, c]));
      const letterById = new Map(st.candidates.map((c, i) => [c.id, LETTERS[i] ?? String(i + 1)]));
      return st.ranking
        .map((r) => ({ cand: byId.get(r.id), rankEntry: r, letter: letterById.get(r.id) ?? '?' }))
        .filter((x): x is { cand: PrefCandidate; rankEntry: PrefRankEntry; letter: string } => Boolean(x.cand));
    }
    return st.candidates.map((cand, i) => ({
      cand,
      rankEntry: st.ranking.find((r) => r.id === cand.id) ?? null,
      letter: LETTERS[i] ?? String(i + 1),
    }));
  }, [st.candidates, st.ranking, isMulti]);

  const handleToggleCollapse = useCallback(() => setPromptCollapsed((c) => !c), []);
  const handlePickPairwise = useCallback((slot: 'A' | 'B') => choosePairwise(slot), []);
  const handleMoveUp = useCallback((id: string) => moveCandidateRank(id, -1), []);
  const handleMoveDown = useCallback((id: string) => moveCandidateRank(id, 1), []);
  const handleSelectIndex = useCallback((idx: number) => void openItem(idx), []);

  // Keyboard shortcuts (e.code; disabled in text inputs except Ctrl+S, Ctrl+Enter, Esc)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const inText = isTextInput(e.target);

      if (mod && e.code === 'KeyS') {
        e.preventDefault();
        void saveNow();
        return;
      }
      if (mod && e.code === 'Enter') {
        e.preventDefault();
        void submitAndAdvance();
        return;
      }
      if (e.code === 'Escape') {
        if (inText && e.target instanceof HTMLElement) {
          e.target.blur();
          return;
        }
        if (st.showRubric) {
          e.preventDefault();
          toggleRubric(false);
          return;
        }
        if (st.showEditDrawer) {
          e.preventDefault();
          toggleEditDrawer(false);
          return;
        }
        return;
      }
      if (inText) return;

      if (mod && e.code === 'KeyU') {
        e.preventDefault();
        void pickDataset(t('screen.text-multimodal.pref.datasetFilter'));
        return;
      }
      if (mod && e.code === 'KeyZ') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && e.code === 'KeyY') {
        e.preventDefault();
        redo();
        return;
      }
      if (mod) return;

      if (e.altKey && e.code === 'ArrowLeft') {
        e.preventDefault();
        void openItem(st.index - 1);
        return;
      }
      if (e.altKey && e.code === 'ArrowRight') {
        e.preventDefault();
        void openItem(st.index + 1);
        return;
      }
      if (e.altKey) return;

      switch (e.code) {
        case 'Digit1':
          e.preventDefault();
          choosePairwise('A');
          break;
        case 'Digit2':
          e.preventDefault();
          choosePairwise('B');
          break;
        case 'Digit3':
          e.preventDefault();
          choosePairwise('tie');
          break;
        case 'Digit4':
          e.preventDefault();
          choosePairwise('both_bad');
          break;
        case 'Digit5':
          e.preventDefault();
          choosePairwise('skip');
          break;
        case 'Enter':
          if (e.target instanceof HTMLButtonElement) return;
          e.preventDefault();
          if (st.review === 'pending') acceptPendingSuggestion();
          else void submitAndAdvance();
          break;
        case 'KeyA':
          e.preventDefault();
          void openItem(st.index - 1);
          break;
        case 'KeyD':
          e.preventDefault();
          void openItem(st.index + 1);
          break;
        case 'KeyM':
          e.preventDefault();
          toggleRawMode();
          break;
        case 'KeyG':
          e.preventDefault();
          toggleRubric();
          break;
        case 'KeyR':
          e.preventDefault();
          rationaleRef.current?.focus();
          break;
        case 'KeyE':
          e.preventDefault();
          toggleEditDrawer();
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [st.index, st.review, st.showRubric, st.showEditDrawer, t]);

  const saveLabel =
    st.save === 'saving'
      ? t('screen.image-2d.save.saving')
      : st.save === 'dirty'
        ? t('screen.image-2d.save.dirty')
        : st.save === 'error'
          ? t('screen.image-2d.save.error')
          : t('screen.image-2d.save.saved');

  const formatLabel = st.session
    ? t(`screen.text-multimodal.pref.format.${st.session.formatDetected}` as Key)
    : '';

  const customTagsOnly = st.tags.filter((tg) => !(SUGGESTED_TAGS as readonly string[]).includes(tg));

  const addCustomTag = () => {
    const clean = customTag.trim();
    if (!clean) return;
    if (!st.tags.includes(clean)) toggleTag(clean);
    setCustomTag('');
  };

  return (
    <div className="pref-editor">
      {/* Top Toolbar */}
      <div className="pref-toolbar">
        <button
          type="button"
          className="pref-open-btn"
          onClick={() => void pickDataset(t('screen.text-multimodal.pref.datasetFilter'))}
        >
          {t('screen.text-multimodal.pref.openDataset')}
        </button>

        {st.session && (
          <>
            <span className="pref-filename">
              <bdi dir="ltr">{st.session.fileName}</bdi>
            </span>
            <span className="pref-format-badge">{formatLabel}</span>
            <span className="pref-progress">
              {numFmt.format(st.index + 1)} / {numFmt.format(st.session.count)} (
              {fill(t('screen.text-multimodal.pref.labeledCount'), { count: numFmt.format(st.labeledCount) })})
            </span>
            <span className={`pref-save-status ${st.save}`}>{saveLabel}</span>

            <div className="pref-toolbar-group">
              <button
                type="button"
                className="pref-mini-btn"
                disabled={st.index <= 0}
                onClick={() => void openItem(st.index - 1)}
              >
                {t('screen.image-2d.prev')}
              </button>
              <button
                type="button"
                className="pref-mini-btn"
                disabled={st.index + 1 >= st.session.count}
                onClick={() => void openItem(st.index + 1)}
              >
                {t('screen.image-2d.next')}
              </button>
              <button type="button" className="pref-mini-btn" disabled={!st.canUndo || readOnly} onClick={undo}>
                {t('screen.image-2d.undo')}
              </button>
              <button type="button" className="pref-mini-btn" disabled={!st.canRedo || readOnly} onClick={redo}>
                {t('screen.image-2d.redo')}
              </button>
              <button type="button" className="pref-mini-btn" disabled={readOnly || st.save === 'saved'} onClick={() => void saveNow()}>
                {t('screen.image-2d.saveNow')}
              </button>
            </div>

            <div className="pref-toolbar-group">
              <button
                type="button"
                className="pref-mini-btn pref-raw-toggle"
                aria-pressed={st.rawMode}
                onClick={toggleRawMode}
              >
                {st.rawMode ? t('screen.text-multimodal.pref.modeRaw') : t('screen.text-multimodal.pref.modeMarkdown')}
              </button>
              <button
                type="button"
                className="pref-mini-btn pref-rubric-toggle"
                aria-pressed={st.showRubric}
                onClick={() => toggleRubric()}
              >
                {t('screen.text-multimodal.pref.rubricBtn')}
              </button>
              <button
                type="button"
                className="pref-mini-btn"
                aria-pressed={st.showSidePanel && st.sideTab === 'items'}
                onClick={() => toggleSidePanel('items')}
              >
                {t('screen.text-multimodal.pref.tabItems')}
              </button>
              <button
                type="button"
                className="pref-mini-btn"
                aria-pressed={st.showSidePanel && st.sideTab === 'hook'}
                onClick={() => toggleSidePanel('hook')}
              >
                {t('screen.text-multimodal.pref.tabHook')}
              </button>
              <button
                type="button"
                className="pref-mini-btn"
                aria-pressed={st.showSidePanel && st.sideTab === 'export'}
                onClick={() => toggleSidePanel('export')}
              >
                {t('screen.text-multimodal.pref.tabExport')}
              </button>
            </div>
          </>
        )}
      </div>

      {/* Banners & Warnings */}
      {st.banner && (
        <div className="pref-banner error" role="alert">
          <span>
            {t(st.banner.key)}
            {st.banner.detail ? ` ${st.banner.detail}` : ''}
          </span>
        </div>
      )}
      {st.readOnly && (
        <div className="pref-banner warn" role="alert">
          <span>
            {t('screen.image-2d.readOnly')} — {t(st.readOnly)}
          </span>
          <button type="button" className="pref-mini-btn" onClick={() => void reloadFromDisk()}>
            {t('screen.image-2d.reload')}
          </button>
        </div>
      )}
      {st.saveError && !st.readOnly && (
        <div className="pref-banner error" role="alert">
          <span>{t(st.saveError)}</span>
          <button type="button" className="pref-mini-btn pref-reload-btn" onClick={() => void reloadFromDisk()}>
            {t('screen.image-2d.reload')}
          </button>
        </div>
      )}
      {st.session && (st.session.warnings.badLines > 0 || st.session.warnings.truncated || st.session.warnings.rubricError) && (
        <div className="pref-banner info">
          {st.session.warnings.badLines > 0 && (
            <span>
              {fill(t('screen.text-multimodal.pref.warnBadLines'), {
                count: numFmt.format(st.session.warnings.badLines),
              })}
            </span>
          )}
          {st.session.warnings.truncated && <span>{t('screen.text-multimodal.pref.warnTruncated')}</span>}
          {st.session.warnings.rubricError && (
            <span>{t(`screen.text-multimodal.pref.error.${st.session.warnings.rubricError}` as Key)}</span>
          )}
        </div>
      )}

      {/* Empty State */}
      {!st.session && (
        <div className="pref-empty">
          <p>{t('screen.text-multimodal.pref.emptyHint')}</p>
          <button
            type="button"
            onClick={() => void pickDataset(t('screen.text-multimodal.pref.datasetFilter'))}
          >
            {t('screen.text-multimodal.pref.openDataset')}
          </button>
        </div>
      )}

      {/* Main Workspace */}
      {st.session && (
        <div className={`pref-workspace${st.showSidePanel ? ' with-side' : ''}`}>
          <div className="pref-main">
            {/* Rubric Drawer */}
            {st.showRubric && (
              <aside className="pref-rubric-drawer">
                <div className="pref-drawer-head">
                  <strong>
                    {t('screen.text-multimodal.pref.rubricTitle')}
                    {st.rubricName ? (
                      <>
                        {' '}
                        — <bdi dir="ltr">{st.rubricName}</bdi>
                      </>
                    ) : null}
                  </strong>
                  <div className="pref-drawer-actions">
                    <button
                      type="button"
                      className="pref-mini-btn"
                      onClick={() => void pickRubric(t('screen.text-multimodal.pref.rubricFilter'))}
                    >
                      {t('screen.text-multimodal.pref.pickRubric')}
                    </button>
                    <button type="button" className="pref-mini-btn"
                      aria-label={t('screen.text-multimodal.pref.closeDrawer')}
                      title={t('screen.text-multimodal.pref.closeDrawer')}
                      onClick={() => toggleRubric(false)}>
                      <span aria-hidden="true">×</span>
                    </button>
                  </div>
                </div>
                <div className="pref-rubric-body" dir="auto">
                  {st.rubricText ? (
                    <MarkdownView text={st.rubricText} raw={false} />
                  ) : (
                    <p className="hint">
                      {fill(t('screen.text-multimodal.pref.noRubric'), { file: `${st.session?.fileName ?? ''}.rubric.md` })}
                    </p>
                  )}
                </div>
              </aside>
            )}

            {/* Pending Hook Suggestion Banner */}
            {st.review === 'pending' && st.suggestion && (
              <div className="pref-pending-bar">
                <span className="pref-pending-badge">
                  {t('screen.text-multimodal.pref.pendingSuggestion')} ({st.suggestion.modelId}
                  {st.suggestion.score !== undefined && st.suggestion.score !== null
                    ? ` · ${Math.round(st.suggestion.score * 100)}%`
                    : ''}
                  )
                </span>
                <div className="pref-pending-actions">
                  <button
                    type="button"
                    className="pref-mini-btn pref-accept-btn"
                    disabled={readOnly}
                    onClick={acceptPendingSuggestion}
                  >
                    {t('screen.text-multimodal.pref.acceptSuggestion')}
                  </button>
                  <button
                    type="button"
                    className="pref-mini-btn"
                    disabled={readOnly}
                    onClick={discardPendingSuggestion}
                  >
                    {t('screen.text-multimodal.pref.discardSuggestion')}
                  </button>
                </div>
              </div>
            )}

            {/* Prompt */}
            <PromptBox
              prompt={st.prompt}
              rawMode={st.rawMode}
              collapsed={promptCollapsed}
              onToggleCollapse={handleToggleCollapse}
              t={t}
            />

            {/* Candidates Side-by-Side (or Stacked below 900px) */}
            <section className={`pref-cand-grid${isMulti ? ' multi' : ''}`}>
              {orderedCards.map(({ cand, rankEntry, letter }, idx) => {
                const isWinner = st.winnerId === cand.id || (!isMulti && st.decision === cand.id);
                const prevRank = idx > 0 ? orderedCards[idx - 1].rankEntry?.rank ?? null : null;
                return (
                  <ResponseCard
                    key={cand.id}
                    candidate={cand}
                    letter={letter}
                    rawMode={st.rawMode}
                    showModel={showModel}
                    isSelected={isWinner}
                    isPending={isWinner && st.review === 'pending'}
                    isMulti={isMulti}
                    rankPos={idx}
                    totalCands={orderedCards.length}
                    rankEntry={rankEntry}
                    prevRank={prevRank}
                    readOnly={readOnly}
                    lang={lang}
                    t={t}
                    onPickPairwise={handlePickPairwise}
                    onMoveUp={handleMoveUp}
                    onMoveDown={handleMoveDown}
                    onToggleTie={toggleCandidateTieWithPrev}
                    onToggleBad={toggleCandidateBad}
                    onCopyToEdit={copyCandidateToEdit}
                  />
                );
              })}
            </section>

            {/* Decision Controls */}
            <section className="pref-decision-bar">
              <div className="pref-decision-buttons">
                {!isMulti ? (
                  <>
                    <button
                      type="button"
                      className="pref-btn-a"
                      disabled={readOnly}
                      aria-pressed={st.candidates[0] !== undefined && st.decision === st.candidates[0].id}
                      onClick={() => choosePairwise('A')}
                    >
                      1: {t('screen.text-multimodal.pref.decisionA')}
                    </button>
                    <button
                      type="button"
                      className="pref-btn-b"
                      disabled={readOnly}
                      aria-pressed={st.candidates[1] !== undefined && st.decision === st.candidates[1].id}
                      onClick={() => choosePairwise('B')}
                    >
                      2: {t('screen.text-multimodal.pref.decisionB')}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="pref-btn-confirm-rank"
                    disabled={readOnly}
                    aria-pressed={st.ranking.length > 0 && st.decision !== 'tie' && st.decision !== 'both_bad' && st.decision !== 'skip'}
                    onClick={confirmCurrentOrderRanking}
                  >
                    {t('screen.text-multimodal.pref.confirmOrder')}
                  </button>
                )}
                <button
                  type="button"
                  className="pref-btn-tie"
                  disabled={readOnly}
                  aria-pressed={st.decision === 'tie'}
                  onClick={() => choosePairwise('tie')}
                >
                  3: {t('screen.text-multimodal.pref.decisionTie')}
                </button>
                <button
                  type="button"
                  className="pref-btn-both-bad"
                  disabled={readOnly}
                  aria-pressed={st.decision === 'both_bad'}
                  onClick={() => choosePairwise('both_bad')}
                >
                  4: {isMulti ? t('screen.text-multimodal.pref.decisionAllBad') : t('screen.text-multimodal.pref.decisionBothBad')}
                </button>
                <button
                  type="button"
                  className="pref-btn-skip"
                  disabled={readOnly}
                  aria-pressed={st.decision === 'skip'}
                  onClick={() => choosePairwise('skip')}
                >
                  5: {t('screen.text-multimodal.pref.decisionSkip')}
                </button>
                <button
                  type="button"
                  className="pref-btn-submit"
                  disabled={readOnly}
                  onClick={() => void submitAndAdvance()}
                >
                  {t('screen.text-multimodal.pref.submitNext')}
                </button>
              </div>

              {/* Strength (-3..+3) + Toggles */}
              <div className="pref-secondary-row">
                {!isMulti && (
                  <div className="pref-strength-bar" role="group" aria-label={t('screen.text-multimodal.pref.strengthLabel')}>
                    <span className="pref-field-label">{t('screen.text-multimodal.pref.strengthLabel')}:</span>
                    {STRENGTH_STEPS.map((v) => (
                      <button
                        key={v}
                        type="button"
                        className="pref-mini-btn pref-strength-btn"
                        disabled={readOnly}
                        aria-pressed={displayStrength === v}
                        onClick={() => setDisplayStrength(v)}
                      >
                        {v > 0 ? `+${v}` : String(v)}
                      </button>
                    ))}
                  </div>
                )}

                <div className="pref-drawer-toggles">
                  <button
                    type="button"
                    className="pref-mini-btn pref-aspects-toggle"
                    aria-pressed={st.showAspects}
                    onClick={toggleAspects}
                  >
                    {t('screen.text-multimodal.pref.aspectsToggle')}
                  </button>
                  <button
                    type="button"
                    className="pref-mini-btn pref-edit-toggle"
                    aria-pressed={st.showEditDrawer}
                    onClick={() => toggleEditDrawer()}
                  >
                    {t('screen.text-multimodal.pref.editResponseBtn')}
                    {st.editedResponse && st.editedResponse.trim() ? ' •' : ''}
                  </button>
                </div>
              </div>

              {/* Optional Likert Aspect Panel (off by default) */}
              {st.showAspects && (
                <div className="pref-aspects-panel">
                  <div className="pref-aspects-grid">
                    {st.candidates.map((cand, ci) => {
                      const letter = LETTERS[ci] ?? String(ci + 1);
                      const candRatings = st.ratings[cand.id] ?? {};
                      return (
                        <div key={cand.id} className="pref-aspect-card">
                          <strong>{fill(t('screen.text-multimodal.pref.responseLabel'), { letter })}</strong>
                          {st.aspects.map((asp) => {
                            const labelKey = `screen.text-multimodal.pref.aspect.${asp}` as Key;
                            const label =
                              asp === 'helpfulness' ||
                              asp === 'correctness' ||
                              asp === 'coherence' ||
                              asp === 'complexity' ||
                              asp === 'verbosity'
                                ? t(labelKey)
                                : asp;
                            return (
                              <div key={asp} className="pref-aspect-row">
                                <span className="pref-aspect-name">{label}</span>
                                <div className="pref-likert-group">
                                  {LIKERT_SCORES.map((score) => (
                                    <button
                                      key={score}
                                      type="button"
                                      className="pref-mini-btn pref-likert-btn"
                                      disabled={readOnly}
                                      aria-pressed={candRatings[asp] === score}
                                      onClick={() => setCandidateRating(cand.id, asp, score)}
                                    >
                                      {score}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Error Tags + Rationale */}
              <div className="pref-tags-row">
                <span className="pref-field-label">{t('screen.text-multimodal.pref.tagsLabel')}:</span>
                {SUGGESTED_TAGS.map((tg) => (
                  <button
                    key={tg}
                    type="button"
                    className="pref-tag-chip"
                    disabled={readOnly}
                    aria-pressed={st.tags.includes(tg)}
                    onClick={() => toggleTag(tg)}
                  >
                    {t(`screen.text-multimodal.pref.tag.${tg}` as Key)}
                  </button>
                ))}
                {customTagsOnly.map((tg) => (
                  <button
                    key={tg}
                    type="button"
                    className="pref-tag-chip custom"
                    disabled={readOnly}
                    aria-pressed="true"
                    onClick={() => toggleTag(tg)}
                  >
                    {tg} ×
                  </button>
                ))}
                <form
                  className="pref-tag-add"
                  onSubmit={(e) => {
                    e.preventDefault();
                    addCustomTag();
                  }}
                >
                  <input
                    type="text"
                    value={customTag}
                    disabled={readOnly}
                    placeholder={t('screen.text-multimodal.pref.addTagPlaceholder')}
                    onChange={(e) => setCustomTag(e.target.value)}
                  />
                  <button type="submit" className="pref-mini-btn" disabled={readOnly || !customTag.trim()}>
                    +
                  </button>
                </form>
              </div>

              <div className="pref-rationale-wrap">
                <textarea
                  ref={rationaleRef}
                  className="pref-rationale"
                  dir="auto"
                  rows={2}
                  disabled={readOnly}
                  value={st.rationale}
                  placeholder={t('screen.text-multimodal.pref.rationalePlaceholder')}
                  onChange={(e) => setRationale(e.target.value)}
                />
              </div>

              {/* Edit a Better Response Drawer (exported to sft.jsonl) */}
              {st.showEditDrawer && (
                <div className="pref-edit-drawer">
                  <div className="pref-drawer-head">
                    <strong>{t('screen.text-multimodal.pref.editDrawerTitle')}</strong>
                    <div className="pref-drawer-actions">
                      {st.candidates.map((cand, ci) => {
                        const letter = LETTERS[ci] ?? String(ci + 1);
                        return (
                          <button
                            key={cand.id}
                            type="button"
                            className="pref-mini-btn"
                            disabled={readOnly}
                            onClick={() => copyCandidateToEdit(cand.id)}
                          >
                            {fill(t('screen.text-multimodal.pref.copyFromLetter'), { letter })}
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        className="pref-mini-btn"
                        aria-pressed={st.editPreview}
                        onClick={() => setEditPreview(!st.editPreview)}
                      >
                        {st.editPreview
                          ? t('screen.text-multimodal.pref.editModeWrite')
                          : t('screen.text-multimodal.pref.editModePreview')}
                      </button>
                      <button type="button" className="pref-mini-btn"
                      aria-label={t('screen.text-multimodal.pref.closeDrawer')}
                      title={t('screen.text-multimodal.pref.closeDrawer')}
                      onClick={() => toggleEditDrawer(false)}>
                        <span aria-hidden="true">×</span>
                      </button>
                    </div>
                  </div>
                  <p className="hint">{t('screen.text-multimodal.pref.sftNote')}</p>
                  {st.editPreview ? (
                    <div className="pref-edit-preview" dir="auto">
                      <MarkdownView text={st.editedResponse ?? ''} raw={false} />
                    </div>
                  ) : (
                    <textarea
                      className="pref-edit-textarea"
                  dir="auto"
                      rows={5}
                      disabled={readOnly}
                      value={st.editedResponse ?? ''}
                      placeholder={t('screen.text-multimodal.pref.editPlaceholder')}
                      onChange={(e) => setEditedResponse(e.target.value)}
                    />
                  )}
                </div>
              )}

              <p className="pref-keys-hint">{t('screen.text-multimodal.pref.keysHint')}</p>
            </section>
          </div>

          {/* Collapsible Right Rail: Items / Judge Hook / Export */}
          {st.showSidePanel && (
            <aside className="pref-side-panel">
              <div className="pref-side-tabs" role="tablist">
                {(['items', 'hook', 'export'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={st.sideTab === tab}
                    onClick={() => setSideTab(tab)}
                  >
                    {t(
                      tab === 'items'
                        ? 'screen.text-multimodal.pref.tabItems'
                        : tab === 'hook'
                          ? 'screen.text-multimodal.pref.tabHook'
                          : 'screen.text-multimodal.pref.tabExport',
                    )}
                  </button>
                ))}
              </div>

              {st.sideTab === 'items' && (
                <VirtualItemList items={st.items} currentIndex={st.index} onSelect={handleSelectIndex} t={t} />
              )}

              {st.sideTab === 'hook' && (
                <div className="pref-hook-panel">
                  <p className="hint">{t('screen.text-multimodal.pref.hookHint')}</p>
                  <div className="pref-radio-row">
                    <label>
                      <input
                        type="radio"
                        name="pref-hook-transport"
                        checked={st.hookTransport === 'http'}
                        onChange={() => setHookTransport('http')}
                      />
                      HTTP
                    </label>
                    <label>
                      <input
                        type="radio"
                        name="pref-hook-transport"
                        checked={st.hookTransport === 'stdio'}
                        onChange={() => setHookTransport('stdio')}
                      />
                      Python stdio
                    </label>
                  </div>

                  {st.hookTransport === 'http' ? (
                    <input
                      type="text"
                      value={st.hookUrl}
                      placeholder="http://127.0.0.1:8765"
                      onChange={(e) => setHookUrl(e.target.value)}
                    />
                  ) : (
                    <div className="pref-hook-stdio">
                      <button
                        type="button"
                        className="pref-mini-btn"
                        onClick={() => void pickHookScript(t('screen.text-multimodal.vlm.pickScript'))}
                      >
                        {t('screen.text-multimodal.vlm.pickScript')}
                      </button>
                      {st.hookScriptName && (
                        <span className="pref-hook-file">
                          <bdi dir="ltr">{st.hookScriptName}</bdi>
                        </span>
                      )}
                      <button
                        type="button"
                        className="pref-mini-btn"
                        onClick={() => void pickHookPython(t('screen.text-multimodal.vlm.pickPython'))}
                      >
                        {t('screen.text-multimodal.vlm.pickPython')}
                      </button>
                      {st.hookPythonName && (
                        <span className="pref-hook-file">
                          <bdi dir="ltr">{st.hookPythonName}</bdi>
                        </span>
                      )}
                    </div>
                  )}

                  <div className="pref-hook-actions">
                    {!st.hookInfo ? (
                      <button type="button" disabled={st.hookBusy} onClick={() => void connectHook()}>
                        {t('screen.text-multimodal.vlm.connect')}
                      </button>
                    ) : (
                      <>
                        <button type="button" onClick={() => void disconnectHook()}>
                          {t('screen.text-multimodal.vlm.disconnect')}
                        </button>
                        <button
                          type="button"
                          className="pref-hook-predict-btn"
                          disabled={st.hookBusy || readOnly}
                          onClick={() => void predictCurrentItem()}
                        >
                          {t('screen.text-multimodal.pref.runJudge')}
                        </button>
                      </>
                    )}
                  </div>

                  {st.hookInfo && (
                    <p className="pref-hook-connected">
                      <bdi dir="ltr">
                        {st.hookInfo.modelId} ({st.hookInfo.modelVersion})
                      </bdi>{' '}
                      — {st.hookInfo.tasks.join(', ')}
                    </p>
                  )}

                  {st.hookError && (
                    <p className="pref-error-text" role="alert">
                      {t(st.hookError.key)}
                      {st.hookError.detail ? ` ${st.hookError.detail}` : ''}
                    </p>
                  )}
                </div>
              )}

              {st.sideTab === 'export' && (
                <div className="pref-export-panel">
                  <p className="hint">{t('screen.text-multimodal.pref.exportHint')}</p>
                  <div className="pref-export-formats">
                    {ALL_EXPORT_FORMATS.map((fmt: PrefExportFormat) => (
                      <label key={fmt} className="pref-check-row">
                        <input
                          type="checkbox"
                          checked={st.exportFormats.includes(fmt)}
                          onChange={() => toggleExportFormat(fmt)}
                        />
                        <span>{t(`screen.text-multimodal.pref.exp.${fmt}` as Key)}</span>
                      </label>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="pref-export-btn"
                    disabled={st.exportBusy || st.exportFormats.length === 0}
                    onClick={() => void runExport()}
                  >
                    {t('screen.text-multimodal.pref.exportBtn')}
                  </button>

                  {st.exportError && (
                    <p className="pref-error-text" role="alert">
                      {t(st.exportError.key)}
                      {st.exportError.detail ? ` ${st.exportError.detail}` : ''}
                    </p>
                  )}

                  {st.exportResult && (
                    <div className="pref-export-result">
                      <p>
                        <strong>
                          <bdi dir="ltr">{st.exportResult.dir}</bdi>
                        </strong>
                      </p>
                      <p>
                        {fill(t('screen.text-multimodal.pref.exportSummary'), {
                          accepted: numFmt.format(st.exportResult.acceptedItems),
                          files: numFmt.format(st.exportResult.written.length),
                        })}
                      </p>
                      {st.exportResult.written.length > 0 && (
                        <ul className="pref-export-counts">
                          {st.exportResult.written.map((f) => (
                            <li key={f}>
                              <bdi dir="ltr">{f}</bdi>: {numFmt.format(st.exportResult!.counts[f] ?? 0)}
                            </li>
                          ))}
                        </ul>
                      )}
                      <p className="hint">
                        {fill(t('screen.text-multimodal.pref.exportSkipped'), {
                          tie: numFmt.format(st.exportResult.warnings.skippedTie),
                          bothBad: numFmt.format(st.exportResult.warnings.skippedBothBad),
                          skip: numFmt.format(st.exportResult.warnings.skippedSkip),
                          pending: numFmt.format(st.exportResult.warnings.skippedPending),
                        })}
                      </p>
                      <button type="button" className="pref-mini-btn" onClick={() => void openExportOutput()}>
                        {t('screen.text-multimodal.vlm.openOutput')}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </aside>
          )}
        </div>
      )}
    </div>
  );
}
