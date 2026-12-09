import type { SocialFolderStats, SocialModality } from '../../bridge.ts';
import { fill, moduleKey, type Lang, type Translate } from '../../i18n/index.ts';

export const SOCIAL_MODALITIES: readonly SocialModality[] = [
  'image-2d',
  'audio',
  'video',
  'pointcloud-3d',
  'text-multimodal',
  'other',
];

export function modalityLabel(modality: SocialModality, t: Translate): string {
  if (modality === 'other') return t('screen.marketplace.modality.other');
  return t(moduleKey(modality, 'title'));
}

export function formatNumber(n: number, lang: Lang): string {
  return new Intl.NumberFormat(lang).format(n);
}

export function formatDate(iso: string, lang: Lang): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(new Date(ts));
}

export function formatRelativeTime(iso: string, lang: Lang): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diffSec = Math.round((ts - Date.now()) / 1000);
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

export function formatFolderStats(stats: SocialFolderStats, lang: Lang, t: Translate): string {
  const total = formatNumber(stats.total, lang);
  const labeled = formatNumber(stats.labeled, lang);
  const key = stats.truncated ? 'screen.marketplace.folderStatsTruncated' : 'screen.marketplace.folderStats';
  return fill(t(key), { total, labeled });
}

export function parseCsvTokens(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const clean = part.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

export function errorMessage(err: unknown, t: Translate): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const idx = raw.indexOf('SOCIAL_');
  const code = idx >= 0 ? raw.slice(idx).trim() : raw;
  if (code === 'SOCIAL_INVALID_INPUT:handle_taken') return t('screen.marketplace.error.handleTaken');
  if (code === 'SOCIAL_INVALID_INPUT:handle') return t('screen.marketplace.error.handle');
  if (code === 'SOCIAL_INVALID_INPUT:name') return t('screen.marketplace.error.name');
  if (code === 'SOCIAL_INVALID_INPUT:headline') return t('screen.marketplace.error.headline');
  if (code === 'SOCIAL_INVALID_INPUT:bio') return t('screen.marketplace.error.bio');
  if (code === 'SOCIAL_INVALID_INPUT:skills') return t('screen.marketplace.error.skills');
  if (code === 'SOCIAL_INVALID_INPUT:links') return t('screen.marketplace.error.links');
  if (code === 'SOCIAL_INVALID_INPUT:title') return t('screen.marketplace.error.title');
  if (code === 'SOCIAL_INVALID_INPUT:description') return t('screen.marketplace.error.description');
  if (code === 'SOCIAL_INVALID_INPUT:tags') return t('screen.marketplace.error.tags');
  if (code === 'SOCIAL_INVALID_INPUT:modality') return t('screen.marketplace.error.modality');
  if (code === 'SOCIAL_INVALID_INPUT:comment') return t('screen.marketplace.error.comment');
  if (code === 'SOCIAL_INVALID_INPUT:profiles_limit' || code === 'SOCIAL_INVALID_INPUT:projects_limit') {
    return t('screen.marketplace.error.limit');
  }
  if (code.startsWith('SOCIAL_FORBIDDEN')) return t('screen.marketplace.error.forbidden');
  if (code.startsWith('SOCIAL_NO_PROFILE')) return t('screen.marketplace.error.noProfile');
  if (code.startsWith('SOCIAL_NOT_FOUND')) return t('screen.marketplace.error.notFound');
  if (code.startsWith('SOCIAL_FOLDER_UNREADABLE')) return t('screen.marketplace.error.folderUnreadable');
  if (code.startsWith('SOCIAL_MEDIA_FAILED')) return t('screen.marketplace.error.mediaFailed');
  return t('screen.marketplace.error.generic');
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return [...parts[0]][0]?.toUpperCase() ?? '?';
  const a = [...parts[0]][0] ?? '';
  const b = [...parts[parts.length - 1]][0] ?? '';
  return (a + b).toUpperCase();
}

export function Avatar({
  url,
  name,
  size,
  className = '',
}: {
  url: string | null;
  name: string;
  size: 28 | 40 | 120;
  className?: string;
}) {
  const cls = `social-avatar social-avatar-${size}${className ? ` ${className}` : ''}`;
  if (url) {
    return <img className={cls} src={url} alt={name} width={size} height={size} />;
  }
  return (
    <span className={`${cls} social-avatar-fallback`} aria-hidden="true">
      {initialsOf(name)}
    </span>
  );
}

export function HeartIcon({ filled }: { filled: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M12 20.4 4.7 13.5a5.1 5.1 0 0 1 7.2-7.2L12 6.4l.1-.1a5.1 5.1 0 0 1 7.2 7.2L12 20.4Z"
        fill={filled ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function CommentIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M4 5.5h16a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 20 17.5H9.5L5 21v-3.5H4A1.5 1.5 0 0 1 2.5 16V7A1.5 1.5 0 0 1 4 5.5Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function LocalInfoIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="4" width="18" height="13" rx="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M8 20h8M12 17v3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function FolderIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.7l2 2h8.3A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5v-11Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ExternalIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M14 5h5v5M19 5l-9 9M10 6H6a1.5 1.5 0 0 0-1.5 1.5v10.5A1.5 1.5 0 0 0 6 19.5h10.5A1.5 1.5 0 0 0 18 18v-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ModalityIcon({ modality, size = 28 }: { modality: SocialModality; size?: number }) {
  if (modality === 'image-2d') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="2" fill="none" stroke="currentColor" strokeWidth="1.7" />
        <rect x="7" y="8" width="7" height="6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray="2 1.5" />
        <circle cx="16.5" cy="9" r="1.3" fill="currentColor" />
      </svg>
    );
  }
  if (modality === 'audio') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M4 12v0M8 8v8M12 5v14M16 9v6M20 11v2"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (modality === 'video') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="5" width="14" height="14" rx="2" fill="none" stroke="currentColor" strokeWidth="1.7" />
        <path d="M17 10l4-2.5v9L17 14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
      </svg>
    );
  }
  if (modality === 'pointcloud-3d') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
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
  if (modality === 'text-multimodal') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M4 6h16M4 11h12M4 16h14M17 15l3 3-3 3"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" strokeWidth="1.7" />
      <path d="M8.5 12h7M12 8.5v7" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}
