// Paginated group list with up to 6 lazy thumbnails per group (shared by Duplicates and Split-Leakage tabs).
import { useState } from 'react';
import type { QualityGroup, QualityReport, QualitySplitName } from '../../bridge.ts';
import { fill, type Key, type Translate } from '../../i18n/index.ts';

const PAGE_SIZE = 50;
const MAX_THUMBS = 6;

function Thumb({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <div className="quality-thumb-fallback" aria-hidden="true" />;
  return (
    <img
      className="quality-thumb-img"
      src={src}
      alt={alt}
      width={96}
      height={72}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}

type Props = {
  groups: QualityGroup[];
  report: QualityReport;
  emptyKey: Key;
  t: Translate;
  num: (n: number) => string;
};

export default function GroupList({ groups, report, emptyKey, t, num }: Props) {
  const [shown, setShown] = useState(PAGE_SIZE);

  if (groups.length === 0) {
    return <p className="hint">{t(emptyKey)}</p>;
  }

  const visible = groups.slice(0, shown);
  const remaining = groups.length - visible.length;

  return (
    <div className="quality-groups">
      {visible.map((group, groupIdx) => {
        const uniqueSplits = Array.from(new Set(group.splits));
        const previewItems = group.items.slice(0, MAX_THUMBS);
        const extraCount = group.items.length - previewItems.length;

        return (
          <div key={groupIdx} className="quality-group-card">
            <div className="quality-group-head">
              <strong>{fill(t('screen.quality.group.label'), { index: num(groupIdx + 1) })}</strong>
              <span className="quality-meta">{fill(t('screen.quality.group.items'), { count: num(group.items.length) })}</span>
              <span className="quality-chip">
                {fill(t('screen.quality.group.distance'), { value: num(group.distance) })}
              </span>
              {uniqueSplits.map((split: QualitySplitName) => (
                <span key={split} className={`quality-chip quality-split-${split}`}>
                  {t(`screen.quality.split.${split}` as Key)}
                </span>
              ))}
            </div>

            <div className="quality-thumbs">
              {previewItems.map((itemIdx) => {
                const item = report.items[itemIdx];
                const rel = item?.rel ?? `#${itemIdx}`;
                const split = item?.split ?? null;
                return (
                  <figure key={`${report.runId}:${itemIdx}`} className="quality-thumb">
                    <div className="quality-thumb-frame">
                      <Thumb src={`veri-media://quality/${report.runId}/${itemIdx}`} alt={rel} />
                    </div>
                    <figcaption className="quality-thumb-cap">
                      <bdi dir="ltr">{rel}</bdi>
                      {split && (
                        <span className={`quality-chip quality-split-${split}`}>
                          {t(`screen.quality.split.${split}` as Key)}
                        </span>
                      )}
                    </figcaption>
                  </figure>
                );
              })}
            </div>

            {extraCount > 0 && (
              <p className="hint quality-more-items">
                {fill(t('screen.quality.group.moreItems'), { count: num(extraCount) })}
              </p>
            )}
          </div>
        );
      })}

      {remaining > 0 && (
        <div className="actions">
          <button type="button" onClick={() => setShown((n) => n + PAGE_SIZE)}>
            {fill(t('screen.quality.group.showMore'), { count: num(remaining) })}
          </button>
        </div>
      )}
    </div>
  );
}
