// Shared export panel for all three `pointcloud-3d` slots (bbox-3d, segmentation-3d, mesh).
import { useEffect, useMemo, useState } from 'react';
import { bridge, type Pc3dExportFormat, type Pc3dExportResult } from '../../bridge.ts';
import { fill, type Key, type Lang, type Translate } from '../../i18n/index.ts';
import type { Pc3dSlot } from './Pc3dEditor.tsx';
import { pc3dErrorKey } from './store.ts';

const CLOUD_FORMATS: readonly Pc3dExportFormat[] = [
  'openpcdet',
  'kitti',
  'nuscenes',
  'semantickitti',
  'pointcept',
  'ply-labels',
];

const MESH_FORMATS: readonly Pc3dExportFormat[] = ['mesh-ply', 'mesh-obj', 'mesh-npy'];

const SKIP_REASONS = new Set(['noCalib', 'nonFiniteRows', 'degenerateFaces', 'pendingCuboids']);

function defaultFormatsFor(slot: Pc3dSlot): Pc3dExportFormat[] {
  if (slot === 'mesh') return ['mesh-ply', 'mesh-obj', 'mesh-npy'];
  if (slot === 'segmentation-3d') return ['semantickitti', 'pointcept', 'ply-labels'];
  return ['openpcdet', 'kitti', 'nuscenes'];
}

const isCancelled = (err: unknown) => {
  const s = String(err);
  return s.includes('AbortError') || s.includes('Error: CANCELLED');
};

export interface Pc3dExportPanelProps {
  t: Translate;
  lang: Lang;
  slot: Pc3dSlot;
  folderId: number;
  saveNow: () => Promise<boolean>;
  open: boolean;
  onClose: () => void;
}

export default function Pc3dExportPanel({
  t,
  lang,
  slot,
  folderId,
  saveNow,
  open,
  onClose,
}: Pc3dExportPanelProps) {
  const intNum = useMemo(() => new Intl.NumberFormat(lang, { maximumFractionDigits: 0 }).format, [lang]);
  const formats = slot === 'mesh' ? MESH_FORMATS : CLOUD_FORMATS;
  const [selected, setSelected] = useState<Pc3dExportFormat[]>(() => defaultFormatsFor(slot));
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<Pc3dExportResult | null>(null);
  const [error, setError] = useState<Key | null>(null);

  useEffect(() => {
    setSelected(defaultFormatsFor(slot));
  }, [slot]);

  useEffect(() => {
    setResult(null);
    setError(null);
    setProgress(null);
  }, [folderId]);

  useEffect(() => {
    if (!exporting || typeof bridge?.pc3d?.onProgress !== 'function') return;
    return bridge.pc3d.onProgress((p) => {
      if (p.phase === 'export') setProgress({ done: p.done, total: p.total });
    });
  }, [exporting]);

  if (!open) return null;

  const toggleFormat = (fmt: Pc3dExportFormat) => {
    setSelected((prev) => (prev.includes(fmt) ? prev.filter((x) => x !== fmt) : [...prev, fmt]));
  };

  const runExport = async () => {
    if (exporting || selected.length === 0) return;
    setError(null);
    const saved = await saveNow();
    if (!saved) return;
    setExporting(true);
    setResult(null);
    setProgress(null);
    try {
      const res = await bridge.pc3d.export(folderId, selected);
      if (res) setResult(res);
    } catch (err) {
      if (!isCancelled(err)) {
        setError(pc3dErrorKey(err, 'PC3D_FAILED'));
      }
    } finally {
      setExporting(false);
      setProgress(null);
    }
  };

  const skipEntries = result
    ? Object.entries(result.skipped).filter(([, count]) => count > 0)
    : [];

  return (
    <section className="pc3d-export-panel" aria-label={t('screen.pointcloud-3d.export')}>
      <div className="pc3d-export-head">
        <h2 className="pc3d-panel-title">{t('screen.pointcloud-3d.exportTitle')}</h2>
        <button type="button" className="pc3d-btn" onClick={onClose} disabled={exporting}>
          {t('screen.pointcloud-3d.exportClose')}
        </button>
      </div>

      <div className="pc3d-export-formats">
        {formats.map((fmt) => (
          <label key={fmt} className="pc3d-export-check">
            <input
              type="checkbox"
              data-action="export-format"
              value={fmt}
              checked={selected.includes(fmt)}
              disabled={exporting}
              onChange={() => toggleFormat(fmt)}
            />
            <span>{t(`screen.pointcloud-3d.exportFormat.${fmt}` as Key)}</span>
          </label>
        ))}
      </div>

      {slot !== 'mesh' && <p className="hint">{t('screen.pointcloud-3d.exportKittiNote')}</p>}

      <div className="pc3d-export-actions">
        <button
          type="button"
          className="primary pc3d-btn"
          data-action="export-run"
          disabled={exporting || selected.length === 0}
          onClick={() => void runExport()}
        >
          {t('screen.pointcloud-3d.exportRun')}
        </button>
        {exporting && (
          <>
            <progress
              className="pc3d-export-progress"
              value={progress && progress.total > 0 ? progress.done : undefined}
              max={progress && progress.total > 0 ? progress.total : undefined}
              aria-label={t('screen.pointcloud-3d.exportRunning')}
            />
            <button type="button" className="pc3d-btn" onClick={() => void bridge.pc3d.cancel()}>
              {t('screen.pointcloud-3d.cancel')}
            </button>
          </>
        )}
      </div>

      {error && (
        <p className="hint error" role="alert">
          {t(error)}
        </p>
      )}

      {result && (
        <div className="pc3d-export-result" data-result={JSON.stringify(result)} role="status">
          <div className="pc3d-export-result-head">
            <span>
              {t('screen.pointcloud-3d.exportDone')}: <bdi dir="ltr">{result.outDir}</bdi>
            </span>
            <button
              type="button"
              className="pc3d-btn"
              data-action="export-open"
              onClick={() => void bridge.pc3d.openOutput()}
            >
              {t('screen.pointcloud-3d.exportOpen')}
            </button>
          </div>
          <ul className="pc3d-export-counts">
            {Object.entries(result.written).map(([fmt, count]) => (
              <li key={fmt}>
                <span>{t(`screen.pointcloud-3d.exportFormat.${fmt}` as Key)}</span>
                <bdi dir="ltr" className="pc3d-badge-count">
                  {fill(t('screen.pointcloud-3d.exportWritten'), { count: intNum(count) })}
                </bdi>
              </li>
            ))}
          </ul>
          {skipEntries.length > 0 && (
            <ul className="pc3d-export-skips">
              {skipEntries.map(([reason, count]) => (
                <li key={reason} className="hint">
                  {SKIP_REASONS.has(reason)
                    ? fill(t(`screen.pointcloud-3d.exportSkip.${reason}` as Key), { count: intNum(count) })
                    : `${reason}: ${intNum(count)}`}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
