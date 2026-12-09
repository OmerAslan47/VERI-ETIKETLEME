import { useEffect, useState, useSyncExternalStore } from 'react';
import type { VersioningAutoMinutes } from '../../bridge.ts';
import { fill, moduleKey } from '../../i18n/index.ts';
import { ModuleHeader, PlannedSlots } from '../../Placeholder.tsx';
import type { ScreenProps } from '../../screens.ts';
import { AUTO_MINUTES, formatDateTime, formatRelativeTime } from './helpers.ts';
import HistoryTab from './HistoryTab.tsx';
import manifest from './index.ts';
import SafetyTab from './SafetyTab.tsx';
import StatusTab from './StatusTab.tsx';
import {
  addFolder,
  getVersioningState,
  loadFolders,
  openFolder,
  removeFolder,
  setFolderAuto,
  setTab,
  subscribeVersioning,
  type VersioningTab,
} from './store.ts';

const SLOTS: readonly VersioningTab[] = ['review-status', 'history', 'local-save'];

export default function Screen({ t, lang }: ScreenProps) {
  const s = useSyncExternalStore(subscribeVersioning, getVersioningState);
  const [confirmRemoveKey, setConfirmRemoveKey] = useState<string | null>(null);
  const [deleteHistory, setDeleteHistory] = useState(false);

  useEffect(() => {
    if (!s.initialized) void loadFolders();
  }, [s.initialized]);

  const num = new Intl.NumberFormat(lang).format;
  const openedFolderMeta = s.opened ? (s.folders.find((f) => f.key === s.opened!.key) ?? null) : null;

  return (
    <article className="screen ver-screen">
      <ModuleHeader manifest={manifest} t={t} />
      <p className="hint ver-scope">{t('screen.versioning.scope')}</p>

      <section className="tool" aria-labelledby="ver-folders-title">
        <div className="ver-section-head">
          <h2 id="ver-folders-title">{t('screen.versioning.folders.title')}</h2>
          <button type="button" className="primary" onClick={() => void addFolder()} disabled={s.busy}>
            {t('screen.versioning.folders.add')}
          </button>
        </div>

        {s.folders.length === 0 ? (
          <p className="hint">{t('screen.versioning.folders.empty')}</p>
        ) : (
          <ul className="ver-folder-list">
            {s.folders.map((folder) => {
              const isOpened = s.opened?.key === folder.key;
              const isConfirming = confirmRemoveKey === folder.key;
              const lastVerTitle = folder.lastVersionAt ? formatDateTime(folder.lastVersionAt, lang) : '';
              const lastVerRel = folder.lastVersionAt ? formatRelativeTime(folder.lastVersionAt, lang) : '';
              const lastVerLabel = folder.lastVersionAt
                ? fill(t('screen.versioning.folders.lastVersion'), {
                    time: lastVerRel ? `${lastVerRel} (${lastVerTitle})` : lastVerTitle,
                  })
                : t('screen.versioning.folders.noVersion');

              return (
                <li
                  key={folder.key}
                  className={`ver-folder-item${isOpened ? ' ver-folder-active' : ''}`}
                  data-folder-key={folder.key}
                >
                  <div className="ver-folder-main">
                    <div className="ver-folder-info">
                      <div className="ver-folder-name-row">
                        <strong className="ver-folder-name">
                          <bdi dir="ltr">{folder.name}</bdi>
                        </strong>
                        {!folder.exists && (
                          <span className="ver-chip ver-chip-err">
                            {t('screen.versioning.folders.missing')}
                          </span>
                        )}
                      </div>
                      <span className="ver-meta" title={lastVerTitle || undefined}>
                        {lastVerLabel}
                      </span>
                    </div>

                    <div className="ver-folder-controls">
                      <label className="check ver-auto-toggle">
                        <input
                          type="checkbox"
                          checked={folder.auto.enabled}
                          disabled={s.busy}
                          onChange={(e) =>
                            void setFolderAuto(folder.key, e.target.checked, folder.auto.minutes)
                          }
                        />
                        <span>{t('screen.versioning.folders.autoLabel')}</span>
                      </label>

                      <select
                        className="ver-interval-select"
                        aria-label={t('screen.versioning.folders.intervalLabel')}
                        value={folder.auto.minutes}
                        disabled={s.busy}
                        onChange={(e) =>
                          void setFolderAuto(
                            folder.key,
                            folder.auto.enabled,
                            Number(e.target.value) as VersioningAutoMinutes,
                          )
                        }
                      >
                        {AUTO_MINUTES.map((m) => (
                          <option key={m} value={m}>
                            {fill(t('screen.versioning.folders.minutes'), { minutes: num(m) })}
                          </option>
                        ))}
                      </select>

                      <button
                        type="button"
                        className={`ver-btn-compact${isOpened ? ' primary' : ''}`}
                        disabled={s.busy}
                        onClick={() => {
                          setConfirmRemoveKey(null);
                          void openFolder(folder.key);
                        }}
                      >
                        {isOpened ? t('screen.versioning.folders.opened') : t('screen.versioning.folders.open')}
                      </button>

                      <button
                        type="button"
                        className="ver-btn-compact"
                        disabled={s.busy}
                        onClick={() => {
                          if (isConfirming) {
                            setConfirmRemoveKey(null);
                          } else {
                            setDeleteHistory(false);
                            setConfirmRemoveKey(folder.key);
                          }
                        }}
                      >
                        {t('screen.versioning.folders.remove')}
                      </button>
                    </div>
                  </div>

                  {isConfirming && (
                    <div
                      className="ver-confirm-row"
                      role="region"
                      aria-label={t('screen.versioning.folders.remove')}
                    >
                      <p>{t('screen.versioning.folders.removePrompt')}</p>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={deleteHistory}
                          disabled={s.busy}
                          onChange={(e) => setDeleteHistory(e.target.checked)}
                        />
                        <span>{t('screen.versioning.folders.deleteHistory')}</span>
                      </label>
                      <div className="ver-row-actions">
                        <button
                          type="button"
                          className="ver-btn-compact ver-btn-danger"
                          disabled={s.busy}
                          onClick={() => {
                            const del = deleteHistory;
                            setConfirmRemoveKey(null);
                            void removeFolder(folder.key, del);
                          }}
                        >
                          {t('screen.versioning.folders.confirmRemove')}
                        </button>
                        <button
                          type="button"
                          className="ver-btn-compact"
                          disabled={s.busy}
                          onClick={() => setConfirmRemoveKey(null)}
                        >
                          {t('screen.versioning.folders.cancel')}
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {s.errorTarget === 'folders' && s.error && (
          <p className="error" role="alert">
            {t(s.error)}
          </p>
        )}
      </section>

      {s.opened && (
        <section
          className="tool ver-opened"
          data-opened-key={s.opened.key}
          aria-labelledby="ver-opened-title"
        >
          <div className="ver-section-head">
            <div className="ver-folder-name-row">
              <h2 id="ver-opened-title">
                <bdi dir="ltr">{s.opened.name}</bdi>
              </h2>
              {!s.opened.exists && (
                <span className="ver-chip ver-chip-err">{t('screen.versioning.folders.missing')}</span>
              )}
            </div>
            <button
              type="button"
              className="ver-btn-compact"
              disabled={s.busy}
              onClick={() => void openFolder(s.opened!.key, true)}
            >
              {t('screen.versioning.open.refresh')}
            </button>
          </div>

          <dl className="facts ver-facts">
            <div>
              <dt>{t('screen.versioning.open.items')}</dt>
              <dd>{num(s.opened.items.length)}</dd>
            </div>
            <div>
              <dt>{t('screen.versioning.open.labelFiles')}</dt>
              <dd>{num(s.opened.labelFiles)}</dd>
            </div>
            <div>
              <dt>{t('screen.versioning.open.tooLarge')}</dt>
              <dd>{num(s.opened.tooLarge)}</dd>
            </div>
          </dl>

          {!s.opened.exists && (
            <p className="map-notice ver-notice-warn" role="status">
              {t('screen.versioning.open.missingNotice')}
            </p>
          )}
          {s.opened.truncated && (
            <p className="map-notice" role="status">
              {t('screen.versioning.open.truncated')}
            </p>
          )}
          {s.opened.recovered && (
            <p className="map-notice ver-notice-warn" role="status">
              {t('screen.versioning.open.recovered')}
            </p>
          )}

          {s.errorTarget === 'open' && s.error && (
            <p className="error" role="alert">
              {t(s.error)}
            </p>
          )}

          <nav className="slot-tabs ver-tabs" role="tablist" aria-label={t(moduleKey(manifest.id, 'title'))}>
            {SLOTS.map((slotId) => (
              <button
                key={slotId}
                id={`ver-tab-${slotId}`}
                type="button"
                role="tab"
                aria-selected={s.tab === slotId}
                aria-controls={`ver-panel-${slotId}`}
                onClick={() => setTab(slotId)}
              >
                {t(moduleKey(manifest.id, `slot.${slotId}`))}
              </button>
            ))}
          </nav>

          <div
            id={`ver-panel-${s.tab}`}
            role="tabpanel"
            aria-labelledby={`ver-tab-${s.tab}`}
          >
            {s.tab === 'review-status' && (
              <StatusTab
                opened={s.opened}
                statusFilter={s.statusFilter}
                kindFilter={s.kindFilter}
                search={s.search}
                visibleLimit={s.visibleLimit}
                selectedRels={s.selectedRels}
                busy={s.busy}
                t={t}
                lang={lang}
                num={num}
              />
            )}
            {s.tab === 'history' && (
              <HistoryTab
                key={s.opened.key}
                opened={s.opened}
                versions={s.versions}
                log={s.log}
                noteDraft={s.noteDraft}
                snapshotNotice={s.snapshotNotice}
                diffVersionId={s.diffVersionId}
                diffEntries={s.diffEntries}
                diffLoading={s.diffLoading}
                diffSelectedRels={s.diffSelectedRels}
                restoreResult={s.restoreResult}
                busy={s.busy}
                t={t}
                lang={lang}
                num={num}
              />
            )}
            {s.tab === 'local-save' && (
              <SafetyTab
                opened={s.opened}
                folder={openedFolderMeta}
                health={s.health}
                selectedTemps={s.selectedTemps}
                selectedBroken={s.selectedBroken}
                repairResult={s.repairResult}
                busy={s.busy}
                t={t}
                lang={lang}
                num={num}
              />
            )}
          </div>
        </section>
      )}

      <PlannedSlots manifest={manifest} t={t} ready={manifest.slots} />
    </article>
  );
}
