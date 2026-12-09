// Tab panels for the five quality module slots: duplicates, split-leakage, label-consistency, class-balance, threshold.
import { useState } from 'react';
import type { GateId, GateResult, QualityLimits, QualityReport, QualitySplitName } from '../../bridge.ts';
import { fill, type Key, type Lang, type Translate } from '../../i18n/index.ts';
import GroupList from './GroupList.tsx';
import { activeNamedSplits, leakPairCounts, underRepresentedThreshold } from './gates.ts';
import { resetLimits, setLimit } from './store.ts';

const KNOWN_ISSUE_CODES = new Set([
  'unknownClass',
  'badBox',
  'badPolygon',
  'badLabelFile',
  'missingImage',
  'missingImageFile',
  'unreadableImage',
  'tinyBox',
  'tinyImage',
  'outOfBounds',
  'duplicateLabel',
  'conflictLabel',
  'sizeOutlier',
  'inconsistentDuplicate',
  'crowd',
  'rle',
  'multiPolygon',
  'otherShape',
  'points',
  'noLabels',
  'keypoints',
  'imageFlags',
]);

const SEVERITY_ORDER: Record<string, number> = { error: 0, warning: 1, info: 2 };
const PCT_GATES = new Set<GateId>(['exactDupPct', 'nearDupPct', 'errorImagesPct']);
const SPLIT_ORDER: readonly QualitySplitName[] = ['train', 'val', 'test', 'none'];

export function DuplicatesTab({ report, t, num }: { report: QualityReport; t: Translate; num: (n: number) => string }) {
  return (
    <div className="quality-panel">
      <h3>
        {fill(t('screen.quality.dup.exactTitle'), {
          groups: num(report.duplicates.exact.length),
          images: num(report.metrics.exactDupImages),
        })}
      </h3>
      <GroupList
        key={`${report.runId}:exact`}
        groups={report.duplicates.exact}
        report={report}
        emptyKey="screen.quality.dup.noneExact"
        t={t}
        num={num}
      />

      <h3 className="quality-subhead">
        {fill(t('screen.quality.dup.nearTitle'), {
          groups: num(report.duplicates.near.length),
          images: num(report.metrics.nearDupImages),
        })}
      </h3>
      {!report.nearChecked ? (
        <p className="hint">
          {t(
            report.nearSkipReason === 'FFMPEG_NOT_FOUND'
              ? 'screen.quality.nearSkip.FFMPEG_NOT_FOUND'
              : report.nearSkipReason === 'TOO_MANY'
                ? 'screen.quality.nearSkip.TOO_MANY'
                : 'screen.quality.nearSkip.unknown',
          )}
        </p>
      ) : (
        <GroupList
          key={`${report.runId}:near`}
          groups={report.duplicates.near}
          report={report}
          emptyKey="screen.quality.dup.noneNear"
          t={t}
          num={num}
        />
      )}
    </div>
  );
}

export function LeakageTab({ report, t, num }: { report: QualityReport; t: Translate; num: (n: number) => string }) {
  const splitCount = activeNamedSplits(report.counts.bySplit).length;
  const pairs = leakPairCounts(report.leaks);

  if (splitCount < 2) {
    return (
      <div className="quality-panel">
        <p className="hint">{t('screen.quality.leak.noSplits')}</p>
      </div>
    );
  }

  return (
    <div className="quality-panel">
      {pairs.length > 0 && (
        <div className="quality-pair-bar">
          {pairs.map(({ a, b, count }) => (
            <span key={`${a}-${b}`} className="quality-chip quality-chip-warn">
              {fill(t('screen.quality.leak.pairCount'), {
                a: t(`screen.quality.split.${a}` as Key),
                b: t(`screen.quality.split.${b}` as Key),
                count: num(count),
              })}
            </span>
          ))}
        </div>
      )}
      <GroupList
        key={`${report.runId}:leaks`}
        groups={report.leaks}
        report={report}
        emptyKey="screen.quality.leak.none"
        t={t}
        num={num}
      />
    </div>
  );
}

export function IssuesTab({ report, t, num }: { report: QualityReport; t: Translate; num: (n: number) => string }) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const rows = Object.entries(report.issues)
    .filter(([, entry]) => entry.count > 0)
    .sort(([codeA, a], [codeB, b]) => {
      const sa = SEVERITY_ORDER[a.severity] ?? 9;
      const sb = SEVERITY_ORDER[b.severity] ?? 9;
      if (sa !== sb) return sa - sb;
      if (b.count !== a.count) return b.count - a.count;
      return codeA.localeCompare(codeB);
    });

  if (rows.length === 0) {
    return (
      <div className="quality-panel">
        <p className="hint">{t('screen.quality.issues.none')}</p>
      </div>
    );
  }

  return (
    <div className="quality-panel">
      <ul className="quality-issue-list">
        {rows.map(([code, entry]) => {
          const isOpen = Boolean(expanded[code]);
          const known = KNOWN_ISSUE_CODES.has(code);
          const title = known ? t(`screen.quality.issue.${code}` as Key) : code;
          const hint = known ? t(`screen.quality.issueHint.${code}` as Key) : '';

          return (
            <li key={code} className="quality-issue-item">
              <button
                type="button"
                className="quality-issue-btn"
                aria-expanded={isOpen}
                onClick={() => setExpanded((prev) => ({ ...prev, [code]: !prev[code] }))}
              >
                <span className={`quality-chip quality-sev-${entry.severity}`}>
                  {t(`screen.quality.severity.${entry.severity}` as Key)}
                </span>
                <span className="quality-issue-text">
                  <span className="quality-issue-name">{title}</span>
                  {hint && <span className="quality-issue-hint">{hint}</span>}
                </span>
                <span className="quality-issue-count">{num(entry.count)}</span>
              </button>

              {isOpen && (
                <div className="quality-samples">
                  {entry.samples.length > 0 && (
                    <ul className="quality-sample-list">
                      {entry.samples.map((sample, idx) => {
                        const file =
                          sample.item !== null && sample.item >= 0 && sample.item < report.items.length
                            ? report.items[sample.item].rel
                            : null;
                        return (
                          <li key={idx} className="quality-sample-row">
                            <span className="quality-sample-file">
                              {file ? <bdi dir="ltr">{file}</bdi> : t('screen.quality.issues.datasetWide')}
                            </span>
                            {sample.object !== undefined && (
                              <span className="quality-chip">
                                {fill(t('screen.quality.issues.objectIndex'), { index: num(sample.object) })}
                              </span>
                            )}
                            {sample.detail && (
                              <span className="quality-sample-detail">
                                <bdi dir="ltr">{sample.detail}</bdi>
                              </span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {entry.count > entry.samples.length && (
                    <p className="hint">
                      {fill(t('screen.quality.issues.samplesShown'), {
                        shown: num(entry.samples.length),
                        total: num(entry.count),
                      })}
                    </p>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function BalanceTab({
  report,
  limits,
  t,
  lang,
  num,
}: {
  report: QualityReport;
  limits: QualityLimits;
  t: Translate;
  lang: Lang;
  num: (n: number) => string;
}) {
  const num2 = new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format;
  const num2Fixed = new Intl.NumberFormat(lang, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format;

  const { classes, imbalanceRatio, entropy, unused, missingInSplit } = report.balance;
  const rawPresent = SPLIT_ORDER.filter((s) => (report.counts.bySplit[s] ?? 0) > 0);
  const presentSplits = rawPresent.length === 1 && rawPresent[0] === 'none' ? [] : rawPresent;
  const maxInstances = classes.reduce((m, c) => Math.max(m, c.instances), 0);
  const underThr = underRepresentedThreshold(classes);

  const missingVal = new Set<number>();
  const missingTest = new Set<number>();
  for (const m of missingInSplit) {
    if (m.split === 'val') missingVal.add(m.class);
    else if (m.split === 'test') missingTest.add(m.class);
  }

  return (
    <div className="quality-panel">
      <dl className="facts">
        <div>
          <dt>{t('screen.quality.balance.imbalanceRatio')}</dt>
          <dd>{imbalanceRatio !== null ? num2(imbalanceRatio) : '—'}</dd>
        </div>
        <div>
          <dt>{t('screen.quality.balance.entropy')}</dt>
          <dd>{entropy !== null ? num2Fixed(entropy) : '—'}</dd>
        </div>
        <div>
          <dt>{t('screen.quality.balance.classes')}</dt>
          <dd>{num(classes.length)}</dd>
        </div>
        <div>
          <dt>{t('screen.quality.balance.unusedCount')}</dt>
          <dd>{num(unused.length)}</dd>
        </div>
      </dl>

      {classes.length === 0 ? (
        <p className="hint">{t('screen.quality.balance.none')}</p>
      ) : (
        <div className="table-wrap">
          <table className="map-table quality-table">
            <thead>
              <tr>
                <th scope="col">{t('screen.quality.balance.colClass')}</th>
                <th scope="col">{t('screen.quality.balance.colInstances')}</th>
                <th scope="col">{t('screen.quality.balance.colImages')}</th>
                {presentSplits.map((split) => (
                  <th key={split} scope="col">
                    {t(`screen.quality.split.${split}` as Key)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {classes.map((cls, idx) => {
                const isUnused = cls.instances === 0;
                const isUnder = cls.instances > 0 && underThr > 0 && cls.instances < underThr;
                const isFew = cls.instances > 0 && cls.instances < limits.minInstances;
                const barPct = maxInstances > 0 ? Math.min(100, (cls.instances / maxInstances) * 100) : 0;

                return (
                  <tr key={idx}>
                    <td>
                      <div className="quality-class-cell">
                        <bdi>{cls.name}</bdi>
                        <span className="quality-chips-inline">
                          {isUnused && (
                            <span className="quality-chip quality-chip-err">
                              {t('screen.quality.balance.chip.unused')}
                            </span>
                          )}
                          {isUnder && (
                            <span className="quality-chip quality-chip-warn">
                              {t('screen.quality.balance.chip.underRepresented')}
                            </span>
                          )}
                          {isFew && (
                            <span className="quality-chip quality-chip-warn">
                              {t('screen.quality.balance.chip.few')}
                            </span>
                          )}
                          {missingVal.has(idx) && (
                            <span className="quality-chip quality-chip-err">
                              {t('screen.quality.balance.chip.missingVal')}
                            </span>
                          )}
                          {missingTest.has(idx) && (
                            <span className="quality-chip quality-chip-warn">
                              {t('screen.quality.balance.chip.missingTest')}
                            </span>
                          )}
                        </span>
                      </div>
                    </td>
                    <td>
                      <div className="quality-bar-cell">
                        <span>{num(cls.instances)}</span>
                        <div className="quality-bar-track" aria-hidden="true">
                          <div className="quality-bar-fill" style={{ inlineSize: `${barPct}%` }} />
                        </div>
                      </div>
                    </td>
                    <td>{num(cls.images)}</td>
                    {presentSplits.map((split) => (
                      <td key={split}>{num(cls.bySplit[split] ?? 0)}</td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function ThresholdTab({
  gates,
  limits,
  t,
  lang,
  num,
}: {
  gates: GateResult[];
  limits: QualityLimits;
  t: Translate;
  lang: Lang;
  num: (n: number) => string;
}) {
  const [drafts, setDrafts] = useState<Partial<Record<GateId, string>>>({});
  const pctFmt = new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 2 }).format;
  const num2 = new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format;

  const formatMeasured = (g: GateResult) => {
    if (g.value === null) return '—';
    if (PCT_GATES.has(g.id)) return pctFmt(g.value / 100);
    if (g.id === 'imbalanceRatio') return num2(g.value);
    return num(g.value);
  };

  return (
    <div className="quality-panel">
      <div className="table-wrap">
        <table className="map-table quality-table">
          <thead>
            <tr>
              <th scope="col">{t('screen.quality.gate.colMetric')}</th>
              <th scope="col">{t('screen.quality.gate.colMeasured')}</th>
              <th scope="col">{t('screen.quality.gate.colRule')}</th>
              <th scope="col">{t('screen.quality.gate.colLimit')}</th>
              <th scope="col">{t('screen.quality.gate.colStatus')}</th>
            </tr>
          </thead>
          <tbody>
            {gates.map((g) => {
              const name = t(`screen.quality.gate.${g.id}` as Key);
              const draft = drafts[g.id] ?? String(limits[g.id]);
              const isFloat = PCT_GATES.has(g.id) || g.id === 'imbalanceRatio';
              const statusClass =
                g.pass === true ? 'quality-chip-pass' : g.pass === false ? 'quality-chip-err' : 'quality-chip-na';
              const statusKey: Key =
                g.pass === true
                  ? 'screen.quality.gate.status.pass'
                  : g.pass === false
                    ? 'screen.quality.gate.status.fail'
                    : 'screen.quality.gate.status.na';

              return (
                <tr key={g.id}>
                  <td>{name}</td>
                  <td>{formatMeasured(g)}</td>
                  <td aria-label={g.op}>{g.op === '<=' ? '≤' : '≥'}</td>
                  <td>
                    <input
                      type="number"
                      className="quality-limit-input"
                      min={0}
                      step={isFloat ? 'any' : 1}
                      value={draft}
                      aria-label={fill(t('screen.quality.gate.limitFor'), { name })}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setDrafts((prev) => ({ ...prev, [g.id]: raw }));
                        const trimmed = raw.trim();
                        if (trimmed !== '') {
                          const parsed = Number(trimmed);
                          if (Number.isFinite(parsed) && parsed >= 0) setLimit(g.id, parsed);
                        }
                      }}
                      onBlur={() => {
                        setDrafts((prev) => {
                          if (!(g.id in prev)) return prev;
                          const next = { ...prev };
                          delete next[g.id];
                          return next;
                        });
                      }}
                    />
                  </td>
                  <td>
                    <span className={`quality-chip ${statusClass}`}>{t(statusKey)}</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="actions">
        <button
          type="button"
          onClick={() => {
            setDrafts({});
            resetLimits();
          }}
        >
          {t('screen.quality.gate.reset')}
        </button>
      </div>
    </div>
  );
}
