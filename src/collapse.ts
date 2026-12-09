// Pure, DOM-free helpers for collapsible sections, editor side columns, and sidebar drawer persistence.

export const COLLAPSE_STORAGE_KEY = 'ui.collapse';
export const SIDEBAR_STORAGE_KEY = 'ui.sidebar';

export type SidebarState = 'open' | 'rail';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface PanelSectionLike {
  classList?: Iterable<string>;
  className?: string;
  dataset?: { readonly agentCard?: string };
}

const GENERIC_SECTION_CLASSES = new Set(['dock', 'pc3d-panel', 'tool']);

function safeLocalStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  return storage === undefined ? safeLocalStorage() : storage;
}

function readClasses(section: PanelSectionLike): string[] {
  if (section.classList) {
    const out: string[] = [];
    for (const c of section.classList) {
      const trimmed = c.trim();
      if (trimmed) out.push(trimmed);
    }
    return out;
  }
  if (typeof section.className === 'string') {
    return section.className
      .split(/\s+/)
      .map((c) => c.trim())
      .filter(Boolean);
  }
  return [];
}

/** Extract the active module id from a location hash like "#/image-2d". */
export function moduleIdFromHash(hash: string, fallback = 'image-2d'): string {
  const match = /^#\/([^/?#]+)/.exec(hash.trim());
  return match && match[1] ? match[1] : fallback;
}

/** Base section kind class among dock / pc3d-panel / tool. */
export function sectionKind(section: PanelSectionLike): string {
  const classes = readClasses(section);
  return classes.find((c) => GENERIC_SECTION_CLASSES.has(c)) ?? 'section';
}

/** Most specific non-generic class on a section (e.g. "dock-semantic"), or null if only generic classes exist. */
export function specificSectionClass(section: PanelSectionLike): string | null {
  const classes = readClasses(section);
  for (let i = classes.length - 1; i >= 0; i--) {
    const cls = classes[i];
    if (!GENERIC_SECTION_CLASSES.has(cls) && !cls.startsWith('collapse-')) {
      return cls;
    }
  }
  return null;
}

/**
 * Deterministic persistence key for a collapsible section.
 * Uses `<module>:<specificClass>` (with `:agentCard` if present on repeated agent cards),
 * otherwise `<module>:<kind>#<index>` where index is among same-kind generic sections on the screen.
 */
export function panelKey(moduleId: string, section: PanelSectionLike, index: number): string {
  const mod = moduleId.trim() || 'app';
  const specific = specificSectionClass(section);
  if (specific) {
    const agentCard = section.dataset?.agentCard?.trim();
    return agentCard ? `${mod}:${specific}:${agentCard}` : `${mod}:${specific}`;
  }
  const kind = sectionKind(section);
  const safeIndex = Number.isFinite(index) && index >= 0 ? Math.trunc(index) : 0;
  return `${mod}:${kind}#${safeIndex}`;
}

/** Persistence key for an editor's collapsible side column. */
export function sideKey(moduleId: string, variant?: 'start'): string {
  const mod = moduleId.trim() || 'app';
  return variant === 'start' ? `${mod}:side-start` : `${mod}:side`;
}

/** Build a valid deterministic HTML id base from a panel key. */
export function elementIdForKey(key: string): string {
  const cleaned = key.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return `collapse-${cleaned || 'panel'}`;
}

/** Load collapsed panel keys from localStorage (`ui.collapse`). Corrupt or non-array values yield an empty set. */
export function loadCollapsed(storage?: StorageLike | null): Set<string> {
  const store = resolveStorage(storage);
  if (!store) return new Set();
  try {
    const raw = store.getItem(COLLAPSE_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    const out = new Set<string>();
    for (const entry of parsed) {
      if (typeof entry === 'string') {
        const trimmed = entry.trim();
        if (trimmed) out.add(trimmed);
      }
    }
    return out;
  } catch {
    return new Set();
  }
}

/** Save collapsed panel keys as a deduplicated JSON string array under `ui.collapse`. */
export function saveCollapsed(keys: Iterable<string>, storage?: StorageLike | null): void {
  const store = resolveStorage(storage);
  if (!store) return;
  const unique = new Set<string>();
  for (const key of keys) {
    if (typeof key === 'string') {
      const trimmed = key.trim();
      if (trimmed) unique.add(trimmed);
    }
  }
  try {
    store.setItem(COLLAPSE_STORAGE_KEY, JSON.stringify([...unique]));
  } catch {
    // Ignore storage quota or restricted-environment errors.
  }
}

/** Return a new set with `key` toggled. */
export function toggleCollapsedKey(keys: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(keys);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

/** Load sidebar drawer state from `ui.sidebar` ('open' | 'rail'); defaults to 'open'. */
export function loadSidebarState(storage?: StorageLike | null): SidebarState {
  const store = resolveStorage(storage);
  if (!store) return 'open';
  try {
    return store.getItem(SIDEBAR_STORAGE_KEY) === 'rail' ? 'rail' : 'open';
  } catch {
    return 'open';
  }
}

/** Save sidebar drawer state under `ui.sidebar`. */
export function saveSidebarState(state: SidebarState, storage?: StorageLike | null): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.setItem(SIDEBAR_STORAGE_KEY, state);
  } catch {
    // Ignore storage quota or restricted-environment errors.
  }
}
