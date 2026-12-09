// Version history tab (slot: history): manual snapshots, version list, diff/partial restore, and event log.
import { useState } from 'react';
import type {
  VersioningDiffEntry,
  VersioningLogEntry,
  VersioningOpenedFolder,
  VersioningRestoreResult,
  VersioningVersionKind,
  VersioningVersionSummary,
} from '../../bridge.ts';
import { fill, type Key, type Lang, type Translate } from '../../i18n/index.ts';
import { MAX_NOTE_LEN, formatBytes, formatDateTime, formatRelativeTime } from './helpers.ts';
import {
  restoreFromVersion,
  setAllDiffSelected,
  setNoteDraft,
  takeSnapshot,
  toggleDiff,
  toggleDiffRel,
  type SnapshotNotice,
} from './store.ts';

function versionKindKey(kind: VersioningVersionKind | string): Key {
  if (kind === 'auto') return 'screen.versioning.history.kind.auto' as Key;
  if (kind === 'before-restore') return 'screen.versioning.history.kind.beforeRestore' as Key;
  return 'screen.versioning.history.kind.manual' as Key;
}

function formatLogMessage(entry: VersioningLogEntry, t: Translate, num: (n: number) => string): string {
  const type = entry.type.toLowerCase();
  if (type === 'returned' || (type === 'status' && entry.returned)) {
    return fill(t('screen.versioning.log.returned'), { count: num(entry.count ?? 0) });
  }
  if (type === 'status' || type === 'set-status' || type === 'status-change') {
    const stKey =
      entry.status === 'draft' || entry.status === 'reviewed' || entry.status === 'approved'
        ? (`screen.versioning.status.${entry.status}` as Key)
        : ('screen.versioning.status.draft' as Key);
    return fill(t('screen.versioning.log.status'), {
      status: t(stKey),
      count: num(entry.count ?? 0),
    });
  }
  if (type === 'version' || type === 'snapshot' || type === 'create-version') {
    return fill(t('screen.versioning.log.version'), {
      kind: t(versionKindKey(entry.kind ?? 'manual')),
    });
  }
  if (type === 'restore' || type === 'restored') {
    const count =
      typeof entry.count === 'number'
        ? entry.count
        : (entry.restored ?? 0) + (entry.deleted ?? 0);
    return fill(t('screen.versioning.log.restore'), {
      count: num(count),
    });
  }
  if (type === 'repair' || type === 'repaired') {
    return fill(t('screen.versioning.log.repair'), {
      deleted: num(entry.deleted ?? 0),
      restored: num(entry.restored ?? 0),
      unrecoverable: num(entry.unrecoverable ?? 0),
    });
  }
  return fill(t('screen.versioning.log.other'), { type: entry.type });
}

type Props = {
  opened: VersioningOpenedFolder;
  versions: VersioningVersionSummary[];
  log: VersioningLogEntry[];
  noteDraft: string;
  snapshotNotice: SnapshotNotice;
  diffVersionId: string | null;
  diffEntries: VersioningDiffEntry[] | null;
  diffLoading: boolean;
  diffSelectedRels: string[];
  restoreResult: VersioningRestoreResult | null;
  busy: boolean;
  t: Translate;
  lang: Lang;
  num: (n: number) => string;
};

export default function HistoryTab({
  opened,
  versions,
  log,
  noteDraft,
  snapshotNotice,
  diffVersionId,
  diffEntries,
  diffLoading,
  diffSelectedRels,
  restoreResult,
  busy,
  t,
  lang,
  num,
}: Props) {
  const [confirmRestore, setConfirmRestore] = useState<{ id: string; mode: 'all' | 'selected' } | null>(null);
  const diffSelectedSet = new Set(diffSelectedRels);
  const allDiffSelected =
    Boolean(diffEntries && diffEntries.length > 0) &&
    diffEntries!.every((d) => diffSelectedSet.has(d.rel));

  const runConfirmedRestore = async () => {
    if (!confirmRestore) return;
    const { id, mode } = confirmRestore;
    setConfirmRestore(null);
    if (mode === 'selected') {
      await restoreFromVersion(id, diffSelectedRels);
    } else {
      await restoreFromVersion(id);
    }
  };

  return (
    <div className="ver-panel">
      <form
        className="ver-snapshot-form"
        onSubmit={(e) => {
          e.preventDefault();
          void takeSnapshot();
        }}
      >
        <label className="ver-inline-field ver-note-field" htmlFor="ver-snapshot-note">
          <span>{t('screen.versioning.history.noteLabel')}</span>
          <input
            id="ver-snapshot-note"
            type="text"
            maxLength={MAX_NOTE_LEN}
            value={noteDraft}
            disabled={busy || !opened.exists}
            placeholder={t('screen.versioning.history.notePlaceholder')}
            onChange={(e) => setNoteDraft(e.target.value)}
          />
        </label>
        <button type="submit" className="primary" disabled={busy || !opened.exists}>
          {t('screen.versioning.history.takeSnapshot')}
        </button>
      </form>

      {snapshotNotice && (
        <div className="map-notice" role="status">
          <p>
            {snapshotNotice.kind === 'unchanged'
              ? t('screen.versioning.history.noChanges')
              : fill(t('screen.versioning.history.snapshotCreated'), { id: snapshotNotice.id })}
          </p>
        </div>
      )}

      {restoreResult && (
        <div className="map-notice ver-restore-result" role="status">
          <p>
            {fill(t('screen.versioning.history.restoreResult'), {
              restored: num(restoreResult.restored),
              deleted: num(restoreResult.deleted),
            })}
            {restoreResult.backupId && (
              <>
                {' '}
                {t('screen.versioning.history.backupId')}{' '}
                <bdi dir="ltr">{restoreResult.backupId}</bdi>
              </>
            )}
          </p>
        </div>
      )}

      {versions.length === 0 ? (
        <p className="hint">{t('screen.versioning.history.empty')}</p>
      ) : (
        <ul className="ver-version-list">
          {versions.map((v) => {
            const isDiffOpen = diffVersionId === v.id;
            const isFullConfirm = confirmRestore?.id === v.id && confirmRestore.mode === 'all';
            const isPartialConfirm = confirmRestore?.id === v.id && confirmRestore.mode === 'selected';
            const dateStr = formatDateTime(v.createdAt, lang);
            const relStr = formatRelativeTime(v.createdAt, lang);

            return (
              <li key={v.id} className="ver-version-card" data-version-id={v.id}>
                <div className="ver-version-head">
                  <span className="ver-version-id">
                    <bdi dir="ltr">{v.id}</bdi>
                  </span>
                  <span className={`ver-chip ver-vkind-${v.kind}`}>{t(versionKindKey(v.kind))}</span>
                  <span className="ver-meta" title={dateStr}>
                    {dateStr}
                    {relStr ? ` · ${relStr}` : ''}
                  </span>
                  <span className="ver-meta">
                    {fill(t('screen.versioning.history.files'), { count: num(v.files) })}
                  </span>
                  <span className="ver-meta">{formatBytes(v.bytes, lang)}</span>
                  <span className="ver-delta-group">
                    <bdi dir="ltr" className="ver-delta-add">
                      +{num(v.added)}
                    </bdi>
                    <bdi dir="ltr" className="ver-delta-chg">
                      ~{num(v.changed)}
                    </bdi>
                    <bdi dir="ltr" className="ver-delta-rem">
                      −{num(v.removed)}
                    </bdi>
                  </span>
                </div>

                {v.note && <p className="ver-version-note">{v.note}</p>}

                <div className="ver-row-actions">
                  <button
                    type="button"
                    className="ver-btn-compact"
                    disabled={busy || !opened.exists}
                    aria-expanded={isDiffOpen}
                    onClick={() => {
                      setConfirmRestore(null);
                      void toggleDiff(v.id);
                    }}
                  >
                    {isDiffOpen
                      ? t('screen.versioning.history.hideCompare')
                      : t('screen.versioning.history.compare')}
                  </button>
                  <button
                    type="button"
                    className="ver-btn-compact"
                    disabled={busy || !opened.exists}
                    onClick={() =>
                      setConfirmRestore(isFullConfirm ? null : { id: v.id, mode: 'all' })
                    }
                  >
                    {t('screen.versioning.history.restore')}
                  </button>
                </div>

                {isFullConfirm && (
                  <div className="ver-confirm-row" role="region" aria-label={t('screen.versioning.history.restore')}>
                    <p>{t('screen.versioning.history.restoreConfirmText')}</p>
                    <div className="ver-row-actions">
                      <button
                        type="button"
                        className="ver-btn-compact primary"
                        disabled={busy}
                        onClick={() => void runConfirmedRestore()}
                      >
                        {t('screen.versioning.history.confirmRestore')}
                      </button>
                      <button
                        type="button"
                        className="ver-btn-compact"
                        disabled={busy}
                        onClick={() => setConfirmRestore(null)}
                      >
                        {t('screen.versioning.folders.cancel')}
                      </button>
                    </div>
                  </div>
                )}

                {isDiffOpen && (
                  <div className="ver-diff-box">
                    {diffLoading ? (
                      <p className="hint">{t('screen.versioning.history.diffLoading')}</p>
                    ) : !diffEntries || diffEntries.length === 0 ? (
                      <p className="hint">{t('screen.versioning.history.diffEmpty')}</p>
                    ) : (
                      <>
                        <div className="ver-diff-head">
                          <label className="check">
                            <input
                              type="checkbox"
                              checked={allDiffSelected}
                              disabled={busy}
                              onChange={(e) => setAllDiffSelected(e.target.checked)}
                            />
                            <span>{t('screen.versioning.history.diffSelectAll')}</span>
                          </label>
                          <span className="ver-meta">
                            {fill(t('screen.versioning.status.selectedCount'), {
                              count: num(diffSelectedRels.length),
                            })}
                          </span>
                          <button
                            type="button"
                            className="ver-btn-compact primary"
                            disabled={busy || diffSelectedRels.length === 0}
                            onClick={() =>
                              setConfirmRestore(isPartialConfirm ? null : { id: v.id, mode: 'selected' })
                            }
                          >
                            {t('screen.versioning.history.restoreSelected')}
                          </button>
                        </div>

                        {isPartialConfirm && (
                          <div
                            className="ver-confirm-row"
                            role="region"
                            aria-label={t('screen.versioning.history.restoreSelected')}
                          >
                            <p>{t('screen.versioning.history.restoreConfirmText')}</p>
                            <div className="ver-row-actions">
                              <button
                                type="button"
                                className="ver-btn-compact primary"
                                disabled={busy}
                                onClick={() => void runConfirmedRestore()}
                              >
                                {t('screen.versioning.history.confirmRestore')}
                              </button>
                              <button
                                type="button"
                                className="ver-btn-compact"
                                disabled={busy}
                                onClick={() => setConfirmRestore(null)}
                              >
                                {t('screen.versioning.folders.cancel')}
                              </button>
                            </div>
                          </div>
                        )}

                        <ul className="ver-diff-list">
                          {diffEntries.map((d) => (
                            <li key={d.rel} className="ver-diff-row" data-diff-rel={d.rel} data-change={d.change}>
                              <label className="ver-row-check">
                                <input
                                  type="checkbox"
                                  checked={diffSelectedSet.has(d.rel)}
                                  disabled={busy}
                                  aria-label={d.rel}
                                  onChange={(e) => toggleDiffRel(d.rel, e.target.checked)}
                                />
                              </label>
                              <span className={`ver-chip ver-change-${d.change}`}>
                                {t(`screen.versioning.history.change.${d.change}` as Key)}
                              </span>
                              <span className="ver-item-rel">
                                <bdi dir="ltr">{d.rel}</bdi>
                              </span>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="ver-log-section">
        <h3>{t('screen.versioning.log.title')}</h3>
        {log.length === 0 ? (
          <p className="hint">{t('screen.versioning.log.empty')}</p>
        ) : (
          <ul className="ver-log-list">
            {log.map((entry, idx) => (
              <li key={`${entry.at}-${entry.type}-${idx}`} className="ver-log-row" data-log-type={entry.type}>
                <span className="ver-log-time">{formatDateTime(entry.at, lang)}</span>
                <span className="ver-log-text">
                  {formatLogMessage(entry, t, num)}
                  {entry.id && (
                    <>
                      {' · '}
                      <bdi dir="ltr">{entry.id}</bdi>
                    </>
                  )}
                  {entry.backupId && (
                    <>
                      {' · '}
                      {t('screen.versioning.history.backupId')}{' '}
                      <bdi dir="ltr">{entry.backupId}</bdi>
                    </>
                  )}
                  {entry.note && <> — {entry.note}</>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
