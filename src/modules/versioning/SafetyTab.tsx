// Local-save safety tab (slot: local-save): durable write info, auto-version controls, health check and repair.
import type {
  VersioningAutoMinutes,
  VersioningHealthResult,
  VersioningOpenedFolder,
  VersioningRepairResult,
  VersioningTrackedFolder,
} from '../../bridge.ts';
import { fill, type Key, type Lang, type Translate } from '../../i18n/index.ts';
import {
  AUTO_MINUTES,
  formatBytes,
  formatDateTime,
  formatRelativeTime,
  normalizeBrokenReason,
} from './helpers.ts';
import {
  runHealthCheck,
  runRepair,
  setAllBrokenSelected,
  setAllTempsSelected,
  setFolderAuto,
  toggleBrokenRel,
  toggleTempRel,
} from './store.ts';

type Props = {
  opened: VersioningOpenedFolder;
  folder: VersioningTrackedFolder | null;
  health: VersioningHealthResult | null;
  selectedTemps: string[];
  selectedBroken: string[];
  repairResult: VersioningRepairResult | null;
  busy: boolean;
  t: Translate;
  lang: Lang;
  num: (n: number) => string;
};

export default function SafetyTab({
  opened,
  folder,
  health,
  selectedTemps,
  selectedBroken,
  repairResult,
  busy,
  t,
  lang,
  num,
}: Props) {
  const autoEnabled = folder?.auto.enabled ?? true;
  const autoMinutes: VersioningAutoMinutes = folder?.auto.minutes ?? 10;
  const lastAutoAt = folder?.lastAutoAt ?? null;
  const lastAutoFormatted = lastAutoAt
    ? `${formatDateTime(lastAutoAt, lang)} · ${formatRelativeTime(lastAutoAt, lang)}`
    : t('screen.versioning.safety.noAutoYet');

  const tempSet = new Set(selectedTemps);
  const brokenSet = new Set(selectedBroken);
  const allTempsSelected =
    Boolean(health && health.temps.length > 0) && health!.temps.every((item) => tempSet.has(item.rel));
  const allBrokenSelected =
    Boolean(health && health.broken.length > 0) && health!.broken.every((item) => brokenSet.has(item.rel));
  const totalSelected = selectedTemps.length + selectedBroken.length;

  return (
    <div className="ver-panel">
      <div className="map-notice ver-safety-notes">
        <p>{t('screen.versioning.safety.atomicNote')}</p>
        <p>
          {autoEnabled
            ? fill(t('screen.versioning.safety.autoNoteOn'), { minutes: num(autoMinutes) })
            : t('screen.versioning.safety.autoNoteOff')}
        </p>
      </div>

      {folder && (
        <div className="ver-auto-box">
          <div className="ver-auto-controls">
            <label className="check">
              <input
                type="checkbox"
                checked={autoEnabled}
                disabled={busy}
                onChange={(e) => void setFolderAuto(folder.key, e.target.checked, autoMinutes)}
              />
              <span>{t('screen.versioning.folders.autoLabel')}</span>
            </label>
            <select
              aria-label={t('screen.versioning.folders.intervalLabel')}
              value={autoMinutes}
              disabled={busy}
              onChange={(e) =>
                void setFolderAuto(folder.key, autoEnabled, Number(e.target.value) as VersioningAutoMinutes)
              }
            >
              {AUTO_MINUTES.map((m) => (
                <option key={m} value={m}>
                  {fill(t('screen.versioning.folders.minutes'), { minutes: num(m) })}
                </option>
              ))}
            </select>
          </div>
          <p className="hint">
            {fill(t('screen.versioning.safety.lastAuto'), { time: lastAutoFormatted })}
          </p>
        </div>
      )}

      <div className="ver-row-actions">
        <button
          type="button"
          className="primary"
          disabled={busy || !opened.exists}
          onClick={() => void runHealthCheck()}
        >
          {t('screen.versioning.safety.check')}
        </button>
      </div>

      {repairResult && (
        <div className="map-notice ver-repair-result" role="status">
          <p>
            {fill(t('screen.versioning.safety.repairResult'), {
              deleted: num(repairResult.deleted),
              restored: num(repairResult.restored),
              unrecoverable: num(repairResult.unrecoverable),
            })}
          </p>
          {repairResult.unrecoverableFiles.length > 0 && (
            <>
              <p className="hint">{t('screen.versioning.safety.unrecoverableList')}</p>
              <ul>
                {repairResult.unrecoverableFiles.map((rel) => (
                  <li key={rel}>
                    <bdi dir="ltr">{rel}</bdi>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {health && (
        <div className="ver-health-results">
          {health.temps.length === 0 && health.broken.length === 0 ? (
            <p className="ver-clean-banner" role="status">
              {t('screen.versioning.safety.clean')}
            </p>
          ) : (
            <>
              {health.temps.length > 0 && (
                <div className="ver-health-group">
                  <div className="ver-health-head">
                    <h3>{fill(t('screen.versioning.safety.tempsTitle'), { count: num(health.temps.length) })}</h3>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={allTempsSelected}
                        disabled={busy}
                        onChange={(e) => setAllTempsSelected(e.target.checked)}
                      />
                      <span>{t('screen.versioning.safety.selectAllTemps')}</span>
                    </label>
                  </div>
                  <ul className="ver-list">
                    {health.temps.map((item) => (
                      <li key={item.rel} className="ver-health-row" data-temp-rel={item.rel}>
                        <label className="ver-row-check">
                          <input
                            type="checkbox"
                            checked={tempSet.has(item.rel)}
                            disabled={busy}
                            aria-label={item.rel}
                            onChange={(e) => toggleTempRel(item.rel, e.target.checked)}
                          />
                        </label>
                        <span className="ver-item-rel">
                          <bdi dir="ltr">{item.rel}</bdi>
                        </span>
                        <span className="ver-meta">{formatBytes(item.size, lang)}</span>
                        <span className="ver-item-time">{formatDateTime(item.mtimeMs, lang)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {health.broken.length > 0 && (
                <div className="ver-health-group">
                  <div className="ver-health-head">
                    <h3>{fill(t('screen.versioning.safety.brokenTitle'), { count: num(health.broken.length) })}</h3>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={allBrokenSelected}
                        disabled={busy}
                        onChange={(e) => setAllBrokenSelected(e.target.checked)}
                      />
                      <span>{t('screen.versioning.safety.selectAllBroken')}</span>
                    </label>
                  </div>
                  <ul className="ver-list">
                    {health.broken.map((item) => (
                      <li key={item.rel} className="ver-health-row" data-broken-rel={item.rel}>
                        <label className="ver-row-check">
                          <input
                            type="checkbox"
                            checked={brokenSet.has(item.rel)}
                            disabled={busy}
                            aria-label={item.rel}
                            onChange={(e) => toggleBrokenRel(item.rel, e.target.checked)}
                          />
                        </label>
                        <span className="ver-item-rel">
                          <bdi dir="ltr">{item.rel}</bdi>
                        </span>
                        <span className="ver-chip ver-chip-err">
                          {t(`screen.versioning.safety.reason.${normalizeBrokenReason(item.reason)}` as Key)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <p className="hint">{t('screen.versioning.safety.repairHint')}</p>
              <div className="ver-row-actions">
                <button
                  type="button"
                  className="primary"
                  disabled={busy || totalSelected === 0 || !opened.exists}
                  onClick={() => void runRepair()}
                >
                  {t('screen.versioning.safety.repair')}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
