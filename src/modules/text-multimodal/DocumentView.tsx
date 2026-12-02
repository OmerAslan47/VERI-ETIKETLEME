import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
} from 'react';
import type { TextRelation } from '../../bridge.ts';
import type { Translate } from '../../i18n/index.ts';
import DocChunk from './DocChunk.tsx';
import {
  buildLineChunks,
  CHUNK_SIZE,
  chunkForLine,
  estimateChunkHeight,
  mapSpansToLines,
  snapSelection,
  spansByLine,
  splitLines,
  type OffsetTable,
} from './offsets.ts';
import * as store from './store.ts';

const INITIAL_VISIBLE: ReadonlySet<number> = new Set([0]);
const EMPTY_RELS: readonly TextRelation[] = Object.freeze([]);
const EMPTY_CHUNKS: ReadonlySet<number> = new Set();

function closestData(node: Node | null, attr: string): HTMLElement | null {
  let cur: Node | null = node;
  while (cur) {
    if (cur instanceof HTMLElement && cur.hasAttribute(attr)) return cur;
    cur = cur.parentNode;
  }
  return null;
}

/** Resolves a DOM (node, offset) point inside the document container to a UTF-16 offset in the raw document text. */
function domPointToU16(container: HTMLElement, node: Node, offset: number, totalU16: number): number | null {
  if (!container.contains(node)) return null;

  // If the browser anchored inside a non-selectable label badge, map to the preceding slice's end.
  const badge = closestData(node, 'data-badge');
  if (badge) {
    let prev = badge.previousElementSibling;
    while (prev) {
      if (prev instanceof HTMLElement && prev.hasAttribute('data-u16-end')) return Number(prev.dataset.u16End);
      prev = prev.previousElementSibling;
    }
    const line = closestData(badge, 'data-start');
    return line ? Number(line.dataset.start) : null;
  }

  const seg = closestData(node, 'data-u16-start');
  if (seg) {
    const start = Number(seg.dataset.u16Start);
    const end = Number(seg.dataset.u16End ?? start);
    if (node.nodeType === Node.TEXT_NODE) return Math.min(end, start + offset);
    return offset === 0 ? start : end;
  }

  const line = closestData(node, 'data-start');
  if (line) {
    const children = line.childNodes;
    for (let i = offset; i < children.length; i++) {
      const child = children[i];
      if (child instanceof HTMLElement && child.hasAttribute('data-u16-start')) return Number(child.dataset.u16Start);
    }
    for (let i = Math.min(offset, children.length) - 1; i >= 0; i--) {
      const child = children[i];
      if (child instanceof HTMLElement && child.hasAttribute('data-u16-end')) return Number(child.dataset.u16End);
    }
    return Number(line.dataset.start);
  }

  const chunkEl = closestData(node, 'data-chunk');
  if (chunkEl) {
    const children = chunkEl.childNodes;
    for (let i = offset; i < children.length; i++) {
      const child = children[i];
      if (child instanceof HTMLElement && child.hasAttribute('data-start')) return Number(child.dataset.start);
    }
    if (offset === 0 && chunkEl.hasAttribute('data-chunk-start')) return Number(chunkEl.dataset.chunkStart);
    if (chunkEl.hasAttribute('data-chunk-end')) return Number(chunkEl.dataset.chunkEnd);
  }

  if (node === container) {
    const children = container.childNodes;
    for (let i = offset; i < children.length; i++) {
      const child = children[i];
      if (child instanceof HTMLElement) {
        if (child.hasAttribute('data-start')) return Number(child.dataset.start);
        if (child.hasAttribute('data-chunk-start')) return Number(child.dataset.chunkStart);
      }
    }
    return totalU16;
  }

  return null;
}

/** Reads the active browser selection inside `container` as snapped Unicode code point offsets, or null. */
export function readDocSelection(container: HTMLElement | null): { start: number; end: number } | null {
  const s = store.getState();
  if (!container || !s.text || !s.table) return null;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  const a = domPointToU16(container, range.startContainer, range.startOffset, s.text.length);
  const b = domPointToU16(container, range.endContainer, range.endOffset, s.text.length);
  if (a === null || b === null || a === b) return null;
  return snapSelection(s.text, s.table, a, b, s.wordSnap);
}

type Arrow = {
  id: string;
  label: string;
  direction: TextRelation['direction'];
  pending: boolean;
  selected: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  cx: number;
  cy: number;
};

function sameArrows(a: Arrow[], b: Arrow[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.label !== y.label ||
      x.direction !== y.direction ||
      x.pending !== y.pending ||
      x.selected !== y.selected ||
      x.x1 !== y.x1 ||
      x.y1 !== y.y1 ||
      x.x2 !== y.x2 ||
      x.y2 !== y.y2 ||
      x.cx !== y.cx ||
      x.cy !== y.cy
    ) {
      return false;
    }
  }
  return true;
}

function sameNumberSet(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) {
    if (!b.has(x)) return false;
  }
  return true;
}

function findSpanElement(container: HTMLElement, spanId: string, lineIndex?: number): HTMLElement | null {
  if (lineIndex !== undefined) {
    const lineEl = container.querySelector<HTMLElement>(`[data-line="${lineIndex}"]`);
    if (lineEl) {
      const nodes = lineEl.querySelectorAll<HTMLElement>('[data-span-ids]');
      for (const el of nodes) {
        if (el.dataset.spanIds?.split(' ').includes(spanId)) return el;
      }
    }
  }
  const nodes = container.querySelectorAll<HTMLElement>('[data-span-ids]');
  for (const el of nodes) {
    if (el.dataset.spanIds?.split(' ').includes(spanId)) return el;
  }
  return null;
}

function findSpanRect(container: HTMLElement, spanId: string, lineIndex?: number): DOMRect | null {
  return findSpanElement(container, spanId, lineIndex)?.getBoundingClientRect() ?? null;
}

function handleSpanClick(e: MouseEvent, ids: string[]) {
  // If user just dragged a text selection, let mouseUp create the span instead of selecting.
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed) return;
  e.stopPropagation();
  const st = store.getState();

  // If relation-linking mode is active, link relationFromId -> clicked span.
  if (st.relationFromId) {
    const targetId = ids.find((id) => id !== st.relationFromId);
    if (!targetId) {
      store.cancelRelationMode();
      return;
    }
    if (st.activeRelLabel) {
      store.createRelation(st.relationFromId, targetId, st.activeRelLabel);
    } else {
      store.openAsk({ kind: 'relation', from: st.relationFromId, to: targetId, at: [e.clientX, e.clientY] });
    }
    return;
  }

  // Clicking an overlapping slice cycles through its covering spans (innermost/shortest first).
  const ordered = [...ids].reverse();
  const curIdx = st.selectedSpanId ? ordered.indexOf(st.selectedSpanId) : -1;
  const pick = curIdx >= 0 ? ordered[(curIdx + 1) % ordered.length] : ordered[0];
  store.selectSpan(pick);
}

function handleDocClick() {
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed) return;
  store.selectSpan(null);
  store.cancelRelationMode();
}

type Props = {
  t: Translate;
  docRef: React.RefObject<HTMLDivElement | null>;
  searchMatch: { lineIndex: number; u16Start: number; u16End: number } | null;
  scrollTarget: { spanId: string; seq: number } | null;
};

export default function DocumentView({ t, docRef, searchMatch, scrollTarget }: Props) {
  const s = useSyncExternalStore(store.subscribe, store.getState);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const chunkElsRef = useRef(new Map<number, HTMLDivElement>());
  const heightCacheRef = useRef(new WeakMap<OffsetTable, Map<number, number>>());
  const scrollTargetStateRef = useRef<{ table: OffsetTable | null; seq: number }>({ table: null, seq: -1 });

  const [arrows, setArrows] = useState<Arrow[]>([]);
  const [svgSize, setSvgSize] = useState({ width: 0, height: 0 });
  const [visState, setVisState] = useState<{ table: OffsetTable | null; chunks: ReadonlySet<number> }>(() => ({
    table: null,
    chunks: INITIAL_VISIBLE,
  }));

  const lines = useMemo(() => (s.text !== null && s.table ? splitLines(s.text, s.table) : []), [s.text, s.table]);
  const chunks = useMemo(() => buildLineChunks(lines, CHUNK_SIZE), [lines]);
  const lineSpans = useMemo(() => spansByLine(lines, s.spans), [lines, s.spans]);
  const spanLocations = useMemo(() => mapSpansToLines(lines, s.spans, CHUNK_SIZE), [lines, s.spans]);
  const spanLocationsRef = useRef(spanLocations);
  spanLocationsRef.current = spanLocations;

  const chunkHeights = useMemo(() => {
    if (!s.table) return new Map<number, number>();
    let m = heightCacheRef.current.get(s.table);
    if (!m) {
      m = new Map<number, number>();
      heightCacheRef.current.set(s.table, m);
    }
    return m;
  }, [s.table]);
  const activeHeightsRef = useRef(chunkHeights);
  activeHeightsRef.current = chunkHeights;

  if (scrollTarget && scrollTarget.seq !== scrollTargetStateRef.current.seq) {
    scrollTargetStateRef.current = { table: s.table, seq: scrollTarget.seq };
  }
  const currentScrollTarget =
    scrollTarget && scrollTargetStateRef.current.table === s.table ? scrollTarget : null;

  // Focus span for SVG relation arrows: selected span, selected relation's source, or hovered span.
  const focusRels = useMemo<readonly TextRelation[]>(() => {
    if (s.relations.length === 0) return EMPTY_RELS;
    if (s.selectedRelId) {
      const r = s.relations.find((x) => x.id === s.selectedRelId);
      return r ? [r] : EMPTY_RELS;
    }
    const focusId = s.selectedSpanId ?? s.hoveredSpanId;
    if (!focusId) return EMPTY_RELS;
    const matched = s.relations.filter((r) => r.from === focusId || r.to === focusId);
    return matched.length > 0 ? matched : EMPTY_RELS;
  }, [s.relations, s.selectedSpanId, s.selectedRelId, s.hoveredSpanId]);

  // Chunks that must be rendered synchronously for search jumps, side-panel span jumps, and focused relation arrows.
  const pinnedChunks = useMemo<ReadonlySet<number>>(() => {
    if (chunks.length === 0) return EMPTY_CHUNKS;
    const pinned = new Set<number>();
    if (searchMatch) {
      const idx = chunkForLine(searchMatch.lineIndex, chunks.length, CHUNK_SIZE);
      if (idx >= 0) pinned.add(idx);
    }
    if (currentScrollTarget) {
      const loc = spanLocations.get(currentScrollTarget.spanId);
      if (loc) {
        for (let c = loc.firstChunk; c <= loc.lastChunk; c++) pinned.add(c);
      }
    }
    for (const rel of focusRels) {
      const fromLoc = spanLocations.get(rel.from);
      if (fromLoc) pinned.add(fromLoc.firstChunk);
      const toLoc = spanLocations.get(rel.to);
      if (toLoc) pinned.add(toLoc.firstChunk);
    }
    return pinned.size > 0 ? pinned : EMPTY_CHUNKS;
  }, [chunks.length, searchMatch, currentScrollTarget, focusRels, spanLocations]);

  const visibleChunks = visState.table === s.table ? visState.chunks : INITIAL_VISIBLE;

  const registerChunkEl = useCallback((chunkIndex: number, el: HTMLDivElement | null) => {
    if (el) chunkElsRef.current.set(chunkIndex, el);
    else chunkElsRef.current.delete(chunkIndex);
  }, []);

  const handleMeasure = useCallback((chunkIndex: number, height: number) => {
    if (height > 0) activeHeightsRef.current.set(chunkIndex, height);
  }, []);

  const handleMouseUp = useCallback(
    (e: MouseEvent) => {
      if (!store.editable()) return;
      const picked = readDocSelection(docRef.current);
      if (!picked) return;
      const st = store.getState();
      window.getSelection()?.removeAllRanges();
      if (st.activeLabel) {
        store.createSpan(picked.start, picked.end, st.activeLabel);
      } else {
        store.openAsk({ kind: 'span', start: picked.start, end: picked.end, at: [e.clientX, e.clientY] });
      }
    },
    [docRef],
  );

  // Reset scroll position when switching documents.
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [s.table]);

  // Observe chunk wrappers within ~1 viewport of the scroll container's visible area.
  useEffect(() => {
    const scroller = scrollRef.current;
    const table = s.table;
    if (!scroller || !table || chunks.length === 0) return;

    const intersecting = new Set<number>();
    const io = new IntersectionObserver(
      (entries) => {
        if (scroller.clientHeight === 0) return;
        for (const entry of entries) {
          const idx = Number((entry.target as HTMLElement).dataset.chunk);
          if (!Number.isInteger(idx)) continue;
          if (entry.isIntersecting) {
            intersecting.add(idx);
          } else {
            if (intersecting.has(idx) && entry.boundingClientRect.height > 0) {
              activeHeightsRef.current.set(idx, entry.boundingClientRect.height);
            }
            intersecting.delete(idx);
          }
        }
        setVisState((prev) => {
          const cur = prev.table === table ? prev.chunks : INITIAL_VISIBLE;
          if (sameNumberSet(cur, intersecting)) return prev;
          return { table, chunks: new Set(intersecting) };
        });
      },
      { root: scroller, rootMargin: '100% 0px 100% 0px', threshold: 0 },
    );

    for (let i = 0; i < chunks.length; i++) {
      const el = chunkElsRef.current.get(i);
      if (el) io.observe(el);
    }

    return () => io.disconnect();
  }, [s.table, chunks.length]);

  // Scroll to active search match line (target chunk is already pinned and rendered above).
  useLayoutEffect(() => {
    if (!searchMatch || !docRef.current) return;
    const el = docRef.current.querySelector<HTMLElement>(`[data-line="${searchMatch.lineIndex}"]`);
    el?.scrollIntoView({ block: 'center', behavior: 'instant' });
  }, [searchMatch, docRef]);

  // Scroll to a span clicked in the side panel (target chunk is already pinned and rendered above).
  useLayoutEffect(() => {
    if (!currentScrollTarget || !docRef.current) return;
    const loc = spanLocationsRef.current.get(currentScrollTarget.spanId);
    const el = findSpanElement(docRef.current, currentScrollTarget.spanId, loc?.firstLine);
    el?.scrollIntoView({ block: 'center', behavior: 'instant' });
  }, [currentScrollTarget, docRef]);

  // Recompute SVG relation arrows only for the focused span/relation.
  useLayoutEffect(() => {
    const doc = docRef.current;
    const stage = stageRef.current;
    if (!doc || !stage || focusRels.length === 0) {
      setArrows((prev) => (prev.length ? [] : prev));
      return;
    }
    const compute = () => {
      const stageRect = stage.getBoundingClientRect();
      const w = stage.scrollWidth;
      const h = stage.scrollHeight;
      setSvgSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      const next: Arrow[] = [];
      focusRels.forEach((rel, idx) => {
        const fromRect = findSpanRect(doc, rel.from, spanLocations.get(rel.from)?.firstLine);
        const toRect = findSpanRect(doc, rel.to, spanLocations.get(rel.to)?.firstLine);
        if (!fromRect || !toRect) return;
        const x1 = fromRect.left + fromRect.width / 2 - stageRect.left;
        const y1 = fromRect.top - stageRect.top;
        const x2 = toRect.left + toRect.width / 2 - stageRect.left;
        const y2 = toRect.top - stageRect.top;
        const dist = Math.hypot(x2 - x1, y2 - y1);
        const lift = Math.min(72, Math.max(22, dist * 0.18)) + idx * 14;
        const cx = (x1 + x2) / 2;
        const cy = Math.min(y1, y2) - lift;
        next.push({
          id: rel.id,
          label: rel.label,
          direction: rel.direction,
          pending: rel.review === 'pending',
          selected: rel.id === s.selectedRelId,
          x1,
          y1,
          x2,
          y2,
          cx,
          cy,
        });
      });
      setArrows((prev) => (sameArrows(prev, next) ? prev : next));
    };
    compute();
    const scroller = scrollRef.current;
    scroller?.addEventListener('scroll', compute, { passive: true });
    addEventListener('resize', compute);
    return () => {
      scroller?.removeEventListener('scroll', compute);
      removeEventListener('resize', compute);
    };
  }, [focusRels, s.selectedRelId, s.spans, s.direction, spanLocations, visibleChunks, docRef]);

  if (s.text === null || !s.table) {
    return (
      <div className="text-doc-scroll">
        <p className="hint">{t('screen.text-multimodal.noDoc')}</p>
      </div>
    );
  }

  const selLoc = s.selectedSpanId ? spanLocations.get(s.selectedSpanId) : undefined;
  const relFromLoc = s.relationFromId ? spanLocations.get(s.relationFromId) : undefined;
  const searchChunk = searchMatch ? chunkForLine(searchMatch.lineIndex, chunks.length, CHUNK_SIZE) : -1;

  return (
    <div ref={scrollRef} className="text-doc-scroll">
      <div ref={stageRef} className="text-doc-stage">
        {arrows.length > 0 && (
          <svg
            className="text-rel-svg"
            width={svgSize.width}
            height={svgSize.height}
            aria-hidden="true"
          >
            <defs>
              <marker id="text-arrow-end" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M 0 1 L 7 4 L 0 7 z" className="text-rel-head" />
              </marker>
              <marker id="text-arrow-start" viewBox="0 0 8 8" refX="1" refY="4" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M 8 1 L 1 4 L 8 7 z" className="text-rel-head" />
              </marker>
            </defs>
            {arrows.map((a) => {
              const mx = 0.25 * a.x1 + 0.5 * a.cx + 0.25 * a.x2;
              const my = 0.25 * a.y1 + 0.5 * a.cy + 0.25 * a.y2;
              return (
                <g key={a.id} className={a.selected ? 'text-rel-arc selected' : a.pending ? 'text-rel-arc pending' : 'text-rel-arc'}>
                  <path
                    d={`M ${a.x1} ${a.y1} Q ${a.cx} ${a.cy} ${a.x2} ${a.y2}`}
                    markerEnd={a.direction === 'right' || a.direction === 'bi' ? 'url(#text-arrow-end)' : undefined}
                    markerStart={a.direction === 'left' || a.direction === 'bi' ? 'url(#text-arrow-start)' : undefined}
                  />
                  <text x={mx} y={my - 4} textAnchor="middle" className="text-rel-label">
                    {a.label}
                  </text>
                </g>
              );
            })}
          </svg>
        )}

        <div
          ref={docRef}
          className={s.relationFromId ? 'text-doc linking' : 'text-doc'}
          dir={s.direction}
          onMouseUp={handleMouseUp}
          onClick={handleDocClick}
        >
          {chunks.map((chunk) => {
            const c = chunk.index;
            const rendered = visibleChunks.has(c) || pinnedChunks.has(c);
            const chunkSelId = selLoc && c >= selLoc.firstChunk && c <= selLoc.lastChunk ? s.selectedSpanId : null;
            const chunkRelFromId =
              relFromLoc && c >= relFromLoc.firstChunk && c <= relFromLoc.lastChunk ? s.relationFromId : null;
            const chunkSearchLine = searchChunk === c && searchMatch ? searchMatch.lineIndex : null;
            const placeholderHeight = rendered
              ? 0
              : (chunkHeights.get(c) ?? estimateChunkHeight(chunk.endLine - chunk.startLine));
            return (
              <DocChunk
                key={c}
                chunk={chunk}
                lines={lines}
                text={s.text!}
                table={s.table!}
                lineSpans={lineSpans}
                rendered={rendered}
                placeholderHeight={placeholderHeight}
                selectedSpanId={chunkSelId}
                relationFromId={chunkRelFromId}
                searchLineIndex={chunkSearchLine}
                onSpanClick={handleSpanClick}
                onHoverSpan={store.setHoveredSpan}
                onRegisterEl={registerChunkEl}
                onMeasure={handleMeasure}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}
