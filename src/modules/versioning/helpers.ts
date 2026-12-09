// Pure DOM-free helpers for the versioning screen (status summaries, filtering, formatting, error mapping).
import type { Key, Lang } from '../../i18n/index.ts';

export type HelperStatus = 'unlabeled' | 'draft' | 'reviewed' | 'approved';
export type HelperAutoMinutes = 5 | 10 | 30 | 60;
export type HelperItem = {
  rel: string;
  kind: string;
  labeled: boolean;
  status: HelperStatus;
  at: string | null;
};

export const STATUS_ORDER: readonly HelperStatus[] = ['unlabeled', 'draft', 'reviewed', 'approved'];
export const AUTO_MINUTES: readonly HelperAutoMinutes[] = [5, 10, 30, 60];
export const STATUS_PAGE_SIZE = 300;
export const MAX_NOTE_LEN = 200;

export type StatusFilter = 'all' | HelperStatus;
export type KnownKind = 'image' | 'audio' | 'video' | 'text' | 'pointcloud' | 'mesh' | 'timeseries' | 'other';
export type BrokenReasonKey = 'empty' | 'invalidJson' | 'unreadable' | 'unknown';

export type StatusSummary = {
  total: number;
  counts: Record<HelperStatus, number>;
  pct: Record<HelperStatus, number>;
};

export function summarizeStatuses(items: readonly Pick<HelperItem, 'status'>[]): StatusSummary {
  const counts: Record<HelperStatus, number> = {
    unlabeled: 0,
    draft: 0,
    reviewed: 0,
    approved: 0,
  };
  for (const item of items) {
    if (item.status in counts) counts[item.status] += 1;
  }
  const total = items.length;
  const pct: Record<HelperStatus, number> = {
    unlabeled: total > 0 ? (counts.unlabeled / total) * 100 : 0,
    draft: total > 0 ? (counts.draft / total) * 100 : 0,
    reviewed: total > 0 ? (counts.reviewed / total) * 100 : 0,
    approved: total > 0 ? (counts.approved / total) * 100 : 0,
  };
  return { total, counts, pct };
}

export function filterItems<T extends HelperItem>(
  items: readonly T[],
  filter: { status: StatusFilter; kind: string; search: string },
): T[] {
  const query = filter.search.trim().toLowerCase();
  return items.filter((item) => {
    if (filter.status !== 'all' && item.status !== filter.status) return false;
    if (filter.kind !== 'all' && item.kind !== filter.kind) return false;
    if (query && !item.rel.toLowerCase().includes(query)) return false;
    return true;
  });
}

export function collectKinds(items: readonly Pick<HelperItem, 'kind'>[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (!seen.has(item.kind)) {
      seen.add(item.kind);
      out.push(item.kind);
    }
  }
  return out;
}

export function normalizeKind(raw: string): KnownKind {
  const k = raw.trim().toLowerCase();
  if (k === 'image' || k === 'image-2d' || k === 'img') return 'image';
  if (k === 'audio') return 'audio';
  if (k === 'video') return 'video';
  if (k === 'text' || k === 'nlp' || k === 'txt' || k === 'preference') return 'text';
  if (k === 'pointcloud' || k === 'point-cloud' || k === 'pointcloud-3d' || k === 'cloud') return 'pointcloud';
  if (k === 'mesh') return 'mesh';
  if (k === 'timeseries' || k === 'time-series' || k === 'series' || k === 'ts') return 'timeseries';
  return 'other';
}

export function normalizeBrokenReason(raw: string): BrokenReasonKey {
  const r = raw.trim().toLowerCase();
  if (r === 'empty' || r.includes('empty')) return 'empty';
  if (r.includes('json') || r.includes('parse') || r.includes('syntax')) return 'invalidJson';
  if (r.includes('unread') || r.includes('read') || r.includes('enoent') || r.includes('eperm')) return 'unreadable';
  return 'unknown';
}

export function parseVersioningError(err: unknown): Key {
  const text = err instanceof Error ? err.message : String(err ?? '');
  if (text.includes('VERSION_CORRUPT')) return 'screen.versioning.error.VERSION_CORRUPT' as Key;
  return 'screen.versioning.error.VERSIONING_FAILED' as Key;
}

export function formatDateTime(value: string | number | null | undefined, lang: Lang): string {
  if (value === null || value === undefined || value === '') return '';
  const ts = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(ts)) return typeof value === 'string' ? value : '';
  return new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ts));
}

export function formatRelativeTime(value: string | number | null | undefined, lang: Lang, nowMs = Date.now()): string {
  if (value === null || value === undefined || value === '') return '';
  const ts = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(ts)) return typeof value === 'string' ? value : '';
  const diffSec = Math.round((ts - nowMs) / 1000);
  const abs = Math.abs(diffSec);
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
  if (abs < 60) return rtf.format(diffSec, 'second');
  const diffMin = Math.round(diffSec / 60);
  if (Math.abs(diffMin) < 60) return rtf.format(diffMin, 'minute');
  const diffHr = Math.round(diffSec / 3600);
  if (Math.abs(diffHr) < 24) return rtf.format(diffHr, 'hour');
  const diffDay = Math.round(diffSec / 86400);
  if (Math.abs(diffDay) < 30) return rtf.format(diffDay, 'day');
  const diffMonth = Math.round(diffDay / 30);
  if (Math.abs(diffMonth) < 12) return rtf.format(diffMonth, 'month');
  return rtf.format(Math.round(diffDay / 365), 'year');
}

export function formatBytes(bytes: number, lang: Lang): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  const fmt = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  if (bytes < 1024) return `${fmt.format(Math.round(bytes))} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${fmt.format(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${fmt.format(mb)} MB`;
  return `${fmt.format(mb / 1024)} GB`;
}
