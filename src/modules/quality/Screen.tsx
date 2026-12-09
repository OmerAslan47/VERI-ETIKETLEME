import { useSyncExternalStore } from 'react';
import type { QualityCleanChoices, QualityFormat, QualityProgress, QualitySplitName } from '../../bridge.ts';
import { fill, moduleKey, type Key, type Translate } from '../../i18n/index.ts';
import { ModuleHeader, PlannedSlots } from '../../Placeholder.tsx';
import type { ScreenProps } from '../../screens.ts';
import { cleanUnionCount, evaluateGates, overall } from './gates.ts';
import manifest from './index.ts';
import {
  cancelQuality,
  getQualityState,
  openCleanOutput,
  parseNearThreshold,
  pickFolder,
  runAnalysis,
  runClean,
  saveQualityReport,
  setChoice,
  setFormat,
  setNearThresholdDraft,
  setTab,
  subscribeQuality,
  type QualityTab,
} from './store.ts';
import { BalanceTab, DuplicatesTab, IssuesTab, LeakageTab, ThresholdTab } from './Tabs.tsx';

const FORMATS: readonly QualityFormat[] = ['yolo', 'coco', 'labelme'];
const SLOTS: readonly QualityTab[] = ['duplicates', 'split-leakage', 'label-consistency', 'class-balance', 'threshold'];
const SPLITS: readonly QualitySplitName[] = ['train', 'val', 'test', 'none'];
const CLEAN_KEYS: readonly (keyof QualityCleanChoices)[] = ['exact', 'near', 'leaks', 'labelErrors'];

function ProgressRow({
  progress,
  t,
  num,
}: {
  progress: QualityProgress;
  t: Translate;
  num: (n: number) => string;
}) {
  const phaseLabel = t(`screen.quality.phase.${progress.phase}` as Key);
  return (
    <div className="actions">
      <progress
        max={progress.total || undefined}
        value={progress.total ? progress.done : undefined}
        aria-label={phaseLabel}
      />
      <span>
        {progress.total > 0
          ? fill(t('screen.quality.progress'), {
              phase: phaseLabel,
              done: num(progress.done),
              total: num(progress.total),
            })
          : phaseLabel}
      </span>
      <button type="button" onClick={cancelQuality}>
        {t('screen.quality.cancel')}
      </button>
    </div>
  );
}

export default function Screen({ t, lang }: ScreenProps) {
  const s = useSyncExternalStore(subscribeQuality, getQualityState);
  const num = new Intl.NumberFormat(lang).format;
  const nearValid = parseNearThreshold(s.nearThresholdDraft) !== null;

  const gates = s.report ? evaluateGates(s.report, s.limits) : [];
  const applicableGates = gates.filter((g) => g.pass !== null);
  const failedCount = applicableGates.filter((g) => g.pass === false).length;
  const passedCount = applicableGates.length - failedCount;
  const isPass = s.report ? overall(gates) : false;

  const unionCount = s.report ? cleanUnionCount(s.report.cleanPlan, s.choices) : 0;

  return (
    <article className="screen quality-screen">
      <ModuleHeader manifest={manifest} t={t} />
      <p className="hint quality-scope">{t('screen.quality.scope')}</p>

      <section className="tool" aria-labelledby="quality-dataset-title">
        <h2 id="quality-dataset-title">{t('screen.quality.datasetTitle')}</h2>
        <div className="actions">
          <button type="button" onClick={pickFolder} disabled={s.busy}>
            {t('screen.quality.pickFolder')}
          </button>
        </div>

        {s.source && (
          <>
            <dl className="facts">
              <div>
                <dt>{t('screen.quality.folder')}</dt>
                <dd>
                  <bdi dir="ltr">{s.source.name}</bdi>
                </dd>
              </div>
              <div>
                <dt>{t('screen.quality.format')}</dt>
                <dd>
                  <div className="quality-format-wrap">
                    <select
                      id="quality-format"
                      aria-label={t('screen.quality.format')}
                      value={s.format}
                      onChange={(e) => setFormat(e.target.value as QualityFormat)}
                      disabled={s.busy}
                    >
                      {FORMATS.map((fmt) => (
                        <option key={fmt} value={fmt}>
                          {t(`screen.quality.format.${fmt}` as Key)}
                        </option>
                      ))}
                    </select>
                    <span className="hint">
                      {fill(t('screen.quality.detected'), {
                        format: t(`screen.quality.format.${s.source.format}` as Key),
                      })}
                    </span>
                  </div>
                </dd>
              </div>
              <div>
                <dt>{t('screen.quality.images')}</dt>
                <dd>{num(s.source.images)}</dd>
              </div>
            </dl>

            <div className="field">
              <label htmlFor="quality-near-threshold">{t('screen.quality.nearThreshold')}</label>
              <input
                id="quality-near-threshold"
                type="number"
                min={0}
                max={32}
                step={1}
                value={s.nearThresholdDraft}
                onChange={(e) => setNearThresholdDraft(e.target.value)}
                disabled={s.busy}
                aria-invalid={!nearValid}
              />
            </div>
            <p className="hint">{t('screen.quality.nearThresholdHint')}</p>
            {!nearValid && (
              <p className="hint error" role="alert">
                {t('screen.quality.invalidThreshold')}
              </p>
            )}

            <div className="actions">
              <button
                type="button"
                className="primary"
                onClick={(e) => e.detail > 1 || runAnalysis()}
                disabled={s.busy || !nearValid}
              >
                {t('screen.quality.run')}
              </button>
            </div>
          </>
        )}

        {s.busy && s.busyOp === 'analyze' && s.progress && <ProgressRow progress={s.progress} t={t} num={num} />}

        {s.noticeTarget === 'dataset' && s.cancelled && (
          <div className="result" role="status">
            <p>{t('screen.quality.cancelled')}</p>
          </div>
        )}
        {s.noticeTarget === 'dataset' && s.error && (
          <p className="error" role="alert">
            {t(s.error)}
          </p>
        )}
      </section>

      {s.report && (
        <>
          <section className="tool quality-summary" aria-label={t(moduleKey(manifest.id, 'title'))}>
            <div className={`quality-verdict ${isPass ? 'quality-verdict-pass' : 'quality-verdict-fail'}`} role="status">
              <strong>
                {isPass
                  ? fill(t('screen.quality.verdict.pass'), {
                      passed: num(passedCount),
                      total: num(applicableGates.length),
                    })
                  : fill(t('screen.quality.verdict.fail'), {
                      failed: num(failedCount),
                      total: num(applicableGates.length),
                    })}
              </strong>
            </div>

            <dl className="facts">
              <div>
                <dt>{t('screen.quality.fact.images')}</dt>
                <dd>{num(s.report.counts.images)}</dd>
              </div>
              <div>
                <dt>{t('screen.quality.fact.labeled')}</dt>
                <dd>{num(s.report.counts.labeled)}</dd>
              </div>
              <div>
                <dt>{t('screen.quality.fact.background')}</dt>
                <dd>{num(s.report.counts.background)}</dd>
              </div>
              <div>
                <dt>{t('screen.quality.fact.objects')}</dt>
                <dd>{num(s.report.counts.objects)}</dd>
              </div>
              <div>
                <dt>{t('screen.quality.fact.unreadable')}</dt>
                <dd>{num(s.report.counts.unreadable)}</dd>
              </div>
              {SPLITS.filter((sp) => (s.report!.counts.bySplit[sp] ?? 0) > 0).map((sp) => (
                <div key={sp}>
                  <dt>{t(`screen.quality.split.${sp}` as Key)}</dt>
                  <dd>{num(s.report!.counts.bySplit[sp])}</dd>
                </div>
              ))}
            </dl>

            {!s.report.nearChecked && (
              <p className="map-notice">
                {t(
                  s.report.nearSkipReason === 'FFMPEG_NOT_FOUND'
                    ? 'screen.quality.nearSkip.FFMPEG_NOT_FOUND'
                    : s.report.nearSkipReason === 'TOO_MANY'
                      ? 'screen.quality.nearSkip.TOO_MANY'
                      : 'screen.quality.nearSkip.unknown',
                )}
              </p>
            )}

            <nav className="slot-tabs quality-tabs" role="tablist" aria-label={t(moduleKey(manifest.id, 'title'))}>
              {SLOTS.map((slotId) => (
                <button
                  key={slotId}
                  id={`quality-tab-${slotId}`}
                  type="button"
                  role="tab"
                  aria-selected={s.tab === slotId}
                  aria-controls={`quality-panel-${slotId}`}
                  onClick={() => setTab(slotId)}
                >
                  {t(moduleKey(manifest.id, `slot.${slotId}`))}
                </button>
              ))}
            </nav>

            <div
              id={`quality-panel-${s.tab}`}
              role="tabpanel"
              aria-labelledby={`quality-tab-${s.tab}`}
            >
              {s.tab === 'duplicates' && <DuplicatesTab report={s.report} t={t} num={num} />}
              {s.tab === 'split-leakage' && <LeakageTab report={s.report} t={t} num={num} />}
              {s.tab === 'label-consistency' && (
                <IssuesTab key={s.report.runId} report={s.report} t={t} num={num} />
              )}
              {s.tab === 'class-balance' && (
                <BalanceTab report={s.report} limits={s.limits} t={t} lang={lang} num={num} />
              )}
              {s.tab === 'threshold' && (
                <ThresholdTab gates={gates} limits={s.limits} t={t} lang={lang} num={num} />
              )}
            </div>
          </section>

          <section className="tool" aria-labelledby="quality-clean-title">
            <h2 id="quality-clean-title">{t('screen.quality.clean.title')}</h2>
            <p className="hint">{t('screen.quality.clean.note')}</p>

            <div className="quality-clean-list">
              {CLEAN_KEYS.map((key) => {
                const count = s.report!.cleanPlan[key].length;
                return (
                  <label key={key} className="check">
                    <input
                      type="checkbox"
                      data-clean-choice={key}
                      checked={s.choices[key]}
                      onChange={(e) => setChoice(key, e.target.checked)}
                      disabled={s.busy || count === 0}
                    />
                    <span>{fill(t(`screen.quality.clean.${key}` as Key), { count: num(count) })}</span>
                  </label>
                );
              })}
            </div>

            <p className="quality-clean-union">
              <strong>{fill(t('screen.quality.clean.union'), { count: num(unionCount) })}</strong>
            </p>

            <div className="actions">
              <button
                type="button"
                className="primary"
                onClick={(e) => e.detail > 1 || runClean()}
                disabled={s.busy || unionCount === 0}
              >
                {t('screen.quality.clean.run')}
              </button>
              <button
                type="button"
                onClick={() => saveQualityReport(gates, isPass)}
                disabled={s.busy}
              >
                {t('screen.quality.report.save')}
              </button>
            </div>

            {s.busy && s.busyOp === 'clean' && s.progress && <ProgressRow progress={s.progress} t={t} num={num} />}

            <div className="result" role="status">
              {s.noticeTarget === 'clean' && s.cancelled && <p>{t('screen.quality.cancelled')}</p>}
              {s.cleanResult && (
                <>
                  <p>
                    {fill(t('screen.quality.clean.done'), {
                      copied: num(s.cleanResult.copied),
                      removed: num(s.cleanResult.removed),
                    })}{' '}
                    {t('screen.quality.clean.folder')}{' '}
                    <bdi className="path" dir="ltr">
                      {s.cleanResult.folder}
                    </bdi>
                  </p>
                  <button type="button" onClick={openCleanOutput}>
                    {t('screen.quality.clean.openFolder')}
                  </button>
                </>
              )}
              {s.savedReport && (
                <p>
                  {t('screen.quality.report.saved')}{' '}
                  <bdi className="path" dir="ltr">
                    {s.savedReport.folder}
                  </bdi>
                </p>
              )}
            </div>

            {s.noticeTarget === 'clean' && s.error && (
              <p className="error" role="alert">
                {t(s.error)}
              </p>
            )}
          </section>
        </>
      )}

      <PlannedSlots manifest={manifest} t={t} ready={manifest.slots} />
    </article>
  );
}
