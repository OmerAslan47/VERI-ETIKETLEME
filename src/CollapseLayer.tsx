import { useEffect, useRef } from 'react';
import {
  elementIdForKey,
  loadCollapsed,
  moduleIdFromHash,
  panelKey,
  saveCollapsed,
  sectionKind,
  sideKey,
  specificSectionClass,
  toggleCollapsedKey,
} from './collapse.ts';
import { fill, LOCALES, type Lang } from './i18n/index.ts';

const SECTION_SELECTOR = 'section.dock, section.pc3d-panel, section.tool';
const SIDE_SELECTOR = '.editor-docks, .audio-panels, .text-side, .pref-side-panel, .pc3d-start, .pc3d-end';
const INTERACTIVE_SELECTOR = 'button, input, label, select, textarea, a, summary';
const SKIP_ANCESTOR_SELECTOR = 'dialog, .agent-layer';
const SVG_NS = 'http://www.w3.org/2000/svg';

type ChevronKind = 'section' | 'side-end' | 'side-start' | 'side-down';

const CHEVRON_PATHS: Record<ChevronKind, string> = {
  section: 'M4 6l4 4 4-4',
  'side-end': 'M6 4l4 4-4 4',
  'side-start': 'M10 4L6 8l4 4',
  'side-down': 'M4 6l4 4 4-4',
};

function makeChevronSvg(kind: ChevronKind): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('collapse-chevron');

  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', CHEVRON_PATHS[kind]);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '2');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);
  return svg;
}

function findSectionHeader(section: HTMLElement): { headRow: HTMLElement; heading: HTMLElement } | null {
  const first = section.firstElementChild;
  if (!(first instanceof HTMLElement)) return null;
  if (first.tagName === 'H2' || first.tagName === 'H3') {
    return { headRow: first, heading: first };
  }
  if (first.tagName === 'DIV' || first.tagName === 'HEADER') {
    const h = first.querySelector(':scope > h2, :scope > h3, :scope > div > h2, :scope > div > h3');
    if (h instanceof HTMLElement) {
      return { headRow: first, heading: h };
    }
  }
  return null;
}

function headingLabelText(heading: HTMLElement): string {
  let text = '';
  for (const node of heading.childNodes) {
    if (node instanceof Element && node.classList.contains('collapse-toggle')) continue;
    text += node.textContent ?? '';
  }
  return text.replace(/\s+/g, ' ').trim();
}

function ensureElementId(el: HTMLElement, key: string): string {
  if (el.id) return el.id;
  const base = elementIdForKey(key);
  let candidate = base;
  let n = 2;
  let existing = document.getElementById(candidate);
  while (existing && existing !== el) {
    candidate = `${base}-${n++}`;
    existing = document.getElementById(candidate);
  }
  el.id = candidate;
  return candidate;
}

function setAttrIfChanged(el: Element, name: string, value: string): void {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

function setCollapsedAttr(el: HTMLElement, collapsed: boolean): void {
  if (collapsed) {
    if (el.getAttribute('data-collapsed') !== 'true') el.setAttribute('data-collapsed', 'true');
  } else if (el.hasAttribute('data-collapsed')) {
    el.removeAttribute('data-collapsed');
  }
}

function stopShortcutKeyDown(e: KeyboardEvent): void {
  // Keep native button activation on Space/Enter while preventing editors' global shortcuts from firing.
  if (e.key === ' ' || e.key === 'Enter' || e.code === 'Space' || e.code === 'NumpadEnter') {
    e.stopPropagation();
  }
}

interface Props {
  lang: Lang;
  moduleId: string;
}

/**
 * Shared DOM layer mounted once in App.tsx.
 * Attaches collapsible section toggles and editor side-column handles inside main.content
 * via a single rAF-coalesced MutationObserver without modifying module screens.
 */
export default function CollapseLayer({ lang, moduleId }: Props) {
  const langRef = useRef(lang);
  langRef.current = lang;
  const moduleIdRef = useRef(moduleId);
  moduleIdRef.current = moduleId;
  const syncRef = useRef<() => void>(() => {});

  useEffect(() => {
    const main = document.querySelector('main.content');
    if (!(main instanceof HTMLElement)) return;

    const wiredHeadings = new WeakSet<HTMLElement>();
    let observer: MutationObserver | null = null;
    let rafId = 0;

    const toggleElement = (el: HTMLElement) => {
      const key = el.dataset.collapseKey;
      if (!key) return;
      const next = toggleCollapsedKey(loadCollapsed(), key);
      saveCollapsed(next);
      sync();
    };

    const sync = () => {
      const activeLang = langRef.current;
      const dict = LOCALES[activeLang];
      const mod = moduleIdFromHash(location.hash, moduleIdRef.current);
      const collapsed = loadCollapsed();

      // 1. Target sections: section.dock, section.pc3d-panel, section.tool with an h2/h3 heading in their first child.
      const sections = main.querySelectorAll<HTMLElement>(SECTION_SELECTOR);
      const genericKindCounts = new Map<string, number>();
      const seenKeys = new Map<string, number>();

      for (const section of sections) {
        if (section.closest(SKIP_ANCESTOR_SELECTOR)) continue;
        const header = findSectionHeader(section);
        if (!header) continue;

        const { headRow, heading } = header;
        if (headRow.dataset.collapseHead !== 'true') {
          headRow.dataset.collapseHead = 'true';
        }

        const hasSpecific = specificSectionClass(section) !== null;
        let idx = 0;
        if (!hasSpecific) {
          const kind = sectionKind(section);
          idx = genericKindCounts.get(kind) ?? 0;
          genericKindCounts.set(kind, idx + 1);
        }

        let key = panelKey(mod, section, idx);
        const dup = seenKeys.get(key) ?? 0;
        seenKeys.set(key, dup + 1);
        if (dup > 0) key = `${key}#${dup}`;

        if (section.dataset.collapseKey !== key) section.dataset.collapseKey = key;
        const sectionId = ensureElementId(section, key);
        const isCollapsed = collapsed.has(key);
        setCollapsedAttr(section, isCollapsed);

        const existingToggles = heading.querySelectorAll<HTMLButtonElement>(':scope > button.collapse-toggle');
        for (let i = 1; i < existingToggles.length; i++) existingToggles[i].remove();
        let btn = existingToggles[0];

        if (!btn) {
          btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'collapse-toggle';
          btn.appendChild(makeChevronSvg('section'));
          btn.addEventListener('keydown', stopShortcutKeyDown);
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleElement(section);
          });
          heading.prepend(btn);
        } else if (heading.firstChild !== btn) {
          heading.prepend(btn);
        }

        const name = headingLabelText(heading);
        const label = fill(dict[isCollapsed ? 'ui.collapse.expand' : 'ui.collapse.collapse'], { name });
        setAttrIfChanged(btn, 'aria-expanded', isCollapsed ? 'false' : 'true');
        setAttrIfChanged(btn, 'aria-controls', sectionId);
        setAttrIfChanged(btn, 'aria-label', label);
        setAttrIfChanged(btn, 'title', label);

        if (!wiredHeadings.has(heading)) {
          wiredHeadings.add(heading);
          heading.addEventListener('click', (e) => {
            const target = e.target;
            if (target instanceof Element && target.closest(INTERACTIVE_SELECTOR)) return;
            toggleElement(section);
          });
        }
      }

      // 2. Editor side columns: .editor-docks, .audio-panels, .text-side, .pref-side-panel, .pc3d-start, .pc3d-end.
      const columns = main.querySelectorAll<HTMLElement>(SIDE_SELECTOR);
      for (const col of columns) {
        if (col.closest(SKIP_ANCESTOR_SELECTOR)) continue;

        const isStart = col.classList.contains('pc3d-start');
        const isAudio = col.classList.contains('audio-panels');
        const key = sideKey(mod, isStart ? 'start' : undefined);
        if (col.dataset.collapseKey !== key) col.dataset.collapseKey = key;
        const colId = ensureElementId(col, key);
        const isCollapsed = collapsed.has(key);
        setCollapsedAttr(col, isCollapsed);

        const existingToggles = col.querySelectorAll<HTMLButtonElement>(':scope > button.side-toggle');
        for (let i = 1; i < existingToggles.length; i++) existingToggles[i].remove();
        let btn = existingToggles[0];

        if (!btn) {
          btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'side-toggle';
          btn.appendChild(makeChevronSvg(isStart ? 'side-start' : isAudio ? 'side-down' : 'side-end'));
          btn.addEventListener('keydown', stopShortcutKeyDown);
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleElement(col);
          });
          col.prepend(btn);
        } else if (col.firstChild !== btn) {
          col.prepend(btn);
        }

        const label = dict[isCollapsed ? 'ui.side.expand' : 'ui.side.collapse'];
        setAttrIfChanged(btn, 'aria-expanded', isCollapsed ? 'false' : 'true');
        setAttrIfChanged(btn, 'aria-controls', colId);
        setAttrIfChanged(btn, 'aria-label', label);
        setAttrIfChanged(btn, 'title', label);
      }

      // Discard DOM mutations caused by sync itself so the observer never loops.
      observer?.takeRecords();
    };

    syncRef.current = sync;

    const schedule = () => {
      if (rafId !== 0) return;
      // A short timer, not requestAnimationFrame: a window that draws no frames (covered, display off) never ran the
      // rAF callback, so freshly rendered panels stayed without toggles (seen in the CDP run).
      rafId = window.setTimeout(() => {
        rafId = 0;
        sync();
      }, 16);
    };

    observer = new MutationObserver(schedule);
    observer.observe(main, { childList: true, subtree: true });
    sync();

    return () => {
      if (rafId !== 0) window.clearTimeout(rafId);
      observer?.disconnect();
      observer = null;
      syncRef.current = () => {};
    };
  }, []);

  useEffect(() => {
    syncRef.current();
  }, [lang, moduleId]);

  return null;
}
