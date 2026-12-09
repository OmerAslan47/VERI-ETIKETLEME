// Review-status tab (slot: review-status): summary bar, filters, paginated item list and bulk status actions.
import type { VersioningItem, VersioningOpenedFolder } from '../../bridge.ts';
import { fill, type Key, type Lang, type Translate } from '../../i18n/index.ts';
import {
  STATUS_ORDER,
  collectKinds,
  filterItems,
  formatDateTime,
  normalizeKind,
  summarizeStatuses,
  type KnownKind,
  type StatusFilter,
} from './helpers.ts';
import {
  applyBulkStatus,
  clearItemSelection,
  setKindFilter,
  setSearch,
  setStatusFilter,
  setVisibleSelection,
  showMoreItems,
  toggleItemRel,
} from './store.ts';

function KindIcon({ kind }: { kind: KnownKind }) {
  if (kind === 'image') {
    return (
      <svg className="ver-kind-icon" width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
        <circle cx="9" cy="10" r="1.5" fill="currentColor" />
        <path d="M4 17l5-5 4 4 3-3 4 4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === 'audio') {
    return (
      <svg className="ver-kind-icon" width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 12v0M8 8v8M12 5v14M16 9v6M20 11v2" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === 'video') {
    return (
      <svg className="ver-kind-icon" width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="5" width="14" height="14" rx="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
        <path d="M17 10l4-2.5v9L17 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === 'pointcloud' || kind === 'mesh') {
    return (
      <svg className="ver-kind-icon" width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3ZM12 12 4 7.5M12 12l8-4.5M12 12v9"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (kind === 'timeseries') {
    return (
      <svg className="ver-kind-icon" width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M3 17l5-6 4 3 5-8 4 5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg className="ver-kind-icon" width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M6 4h9l4 4v12H6V4Zm8 0v5h5M9 13h6M9 17h4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

type Props = {
  opened: VersioningOpenedFolder;
  statusFilter: StatusFilter;
  kindFilter: string;
  search: string;
  visibleLimit: number;
  selectedRels: string[];
  busy: boolean;
  t: Translate;
  lang: Lang;
  num: (n: number) => string;
};

export default function StatusTab({
  opened,
  statusFilter,
  kindFilter,
  search,
  visibleLimit,
  selectedRels,
  busy,
  t,
  lang,
  num,
}: Props) {
  const pctFmt = new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 1 }).format;
  const summary = summarizeStatuses(opened.items);
  const kinds = collectKinds(opened.items);
  const filtered = filterItems(opened.items, { status: statusFilter, kind: kindFilter, search });
  const visibleItems: VersioningItem[] = filtered.slice(0, visibleLimit);
  const remaining = Math.max(0, filtered.length - visibleItems.length);

  const selectedSet = new Set(selectedRels);
  const allVisibleSelected = visibleItems.length > 0 && visibleItems.every((item) => selectedSet.has(item.rel));
  const canMutate = opened.exists && !busy && selectedRels.length > 0;

  return (
    <div className="ver-panel">
      <div className="ver-summary-box">
        <div className="ver-stacked-bar" role="presentation" aria-hidden="true">
          {STATUS_ORDER.map((st) => {
            const w = summary.pct[st];
            if (w <= 0) return null;
            return <div key={st} className={`ver-bar-seg ver-seg-${st}`} style={{ inlineSize: `${w}%` }} />;
          })}
        </div>
        <ul className="ver-legend">
          {STATUS_ORDER.map((st) => (
            <li key={st} className="ver-legend-item" data-status-summary={st}>
              <span className={`ver-swatch ver-seg-${st}`} aria-hidden="true" />
              <span>
                {fill(t('screen.versioning.status.summaryItem'), {
                  label: t(`screen.versioning.status.${st}` as Key),
                  count: num(summary.counts[st]),
                  pct: pctFmt(summary.total > 0 ? summary.counts[st] / summary.total : 0),
                })}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <div className="ver-filter-bar">
        <div className="ver-filter-chips" role="group" aria-label={t('module.versioning.slot.review-status')}>
          <button
            type="button"
            className="ver-chip-btn"
            aria-pressed={statusFilter === 'all'}
            onClick={() => setStatusFilter('all')}
          >
            {fill(t('screen.versioning.status.filterChip'), {
              label: t('screen.versioning.status.all'),
              count: num(summary.total),
            })}
          </button>
          {STATUS_ORDER.map((st) => (
            <button
              key={st}
              type="button"
              className={`ver-chip-btn ver-chip-filter-${st}`}
              aria-pressed={statusFilter === st}
              onClick={() => setStatusFilter(st)}
            >
              {fill(t('screen.versioning.status.filterChip'), {
                label: t(`screen.versioning.status.${st}` as Key),
                count: num(summary.counts[st]),
              })}
            </button>
          ))}
        </div>

        <div className="ver-filter-inputs">
          <label className="ver-inline-field" htmlFor="ver-kind-filter">
            <span>{t('screen.versioning.status.kindFilter')}</span>
            <select
              id="ver-kind-filter"
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value)}
            >
              <option value="all">{t('screen.versioning.status.kindAll')}</option>
              {kinds.map((k) => (
                <option key={k} value={k}>
                  {t(`screen.versioning.kind.${normalizeKind(k)}` as Key)}
                </option>
              ))}
            </select>
          </label>

          <label className="ver-inline-field ver-search-field" htmlFor="ver-item-search">
            <span>{t('screen.versioning.status.searchLabel')}</span>
            <input
              id="ver-item-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('screen.versioning.status.searchPlaceholder')}
            />
          </label>
        </div>
      </div>

      <div className="ver-bulk-bar">
        <label className="check">
          <input
            type="checkbox"
            checked={allVisibleSelected}
            disabled={visibleItems.length === 0 || !opened.exists || busy}
            onChange={(e) => setVisibleSelection(visibleItems.map((i) => i.rel), e.target.checked)}
          />
          <span>{t('screen.versioning.status.selectVisible')}</span>
        </label>

        <span className="ver-meta">
          {fill(t('screen.versioning.status.selectedCount'), { count: num(selectedRels.length) })}
        </span>

        {selectedRels.length > 0 && (
          <button type="button" className="ver-btn-compact" onClick={clearItemSelection} disabled={busy}>
            {t('screen.versioning.status.clearSelection')}
          </button>
        )}

        <div className="ver-bulk-actions">
          <button
            type="button"
            className="ver-btn-compact"
            data-bulk-status="draft"
            disabled={!canMutate}
            onClick={() => applyBulkStatus('draft', false)}
          >
            {t('screen.versioning.status.actionDraft')}
          </button>
          <button
            type="button"
            className="ver-btn-compact"
            data-bulk-status="reviewed"
            disabled={!canMutate}
            onClick={() => applyBulkStatus('reviewed', false)}
          >
            {t('screen.versioning.status.actionReviewed')}
          </button>
          <button
            type="button"
            className="ver-btn-compact primary"
            data-bulk-status="approved"
            disabled={!canMutate}
            onClick={() => applyBulkStatus('approved', false)}
          >
            {t('screen.versioning.status.actionApproved')}
          </button>
          <button
            type="button"
            className="ver-btn-compact ver-btn-warn"
            data-bulk-status="return"
            disabled={!canMutate}
            onClick={() => applyBulkStatus('draft', true)}
          >
            {t('screen.versioning.status.actionReturn')}
          </button>
        </div>
      </div>

      {opened.items.length === 0 ? (
        <p className="hint">{t('screen.versioning.status.empty')}</p>
      ) : filtered.length === 0 ? (
        <p className="hint">{t('screen.versioning.status.noMatch')}</p>
      ) : (
        <>
          <ul className="ver-list">
            {visibleItems.map((item) => {
              const kind = normalizeKind(item.kind);
              const checked = selectedSet.has(item.rel);
              return (
                <li key={item.rel} className="ver-item-row" data-rel={item.rel} data-status={item.status}>
                  <label className="ver-row-check">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!opened.exists || busy}
                      aria-label={item.rel}
                      onChange={(e) => toggleItemRel(item.rel, e.target.checked)}
                    />
                  </label>
                  <span className="ver-kind-badge">
                    <KindIcon kind={kind} />
                    <span>{t(`screen.versioning.kind.${kind}` as Key)}</span>
                  </span>
                  <span className="ver-item-rel">
                    <bdi dir="ltr">{item.rel}</bdi>
                  </span>
                  <span className={`ver-chip ver-status-${item.status}`}>
                    {t(`screen.versioning.status.${item.status}` as Key)}
                  </span>
                  <span className="ver-item-time">
                    {item.at ? formatDateTime(item.at, lang) : t('screen.versioning.status.neverChanged')}
                  </span>
                </li>
              );
            })}
          </ul>

          {remaining > 0 && (
            <div className="ver-more-row">
              <button type="button" onClick={showMoreItems}>
                {fill(t('screen.versioning.status.showMore'), { count: num(remaining) })}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
