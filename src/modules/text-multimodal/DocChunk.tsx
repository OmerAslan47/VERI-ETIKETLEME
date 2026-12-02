import { Fragment, memo, useCallback, useLayoutEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import type { TextSpan } from '../../bridge.ts';
import {
  EMPTY_SPANS,
  labelColor,
  sameLineSpans,
  sliceLine,
  type DocLine,
  type LineChunk,
  type OffsetTable,
} from './offsets.ts';

type LineRowProps = {
  line: DocLine;
  text: string;
  table: OffsetTable;
  spans: readonly TextSpan[];
  selectedSpanId: string | null;
  relationFromId: string | null;
  isSearchLine: boolean;
  onSpanClick: (e: MouseEvent, ids: string[]) => void;
  onHoverSpan: (id: string | null) => void;
};

function areLinePropsEqual(a: LineRowProps, b: LineRowProps): boolean {
  return (
    a.line === b.line &&
    a.text === b.text &&
    a.table === b.table &&
    a.selectedSpanId === b.selectedSpanId &&
    a.relationFromId === b.relationFromId &&
    a.isSearchLine === b.isSearchLine &&
    a.onSpanClick === b.onSpanClick &&
    a.onHoverSpan === b.onHoverSpan &&
    sameLineSpans(a.spans, b.spans)
  );
}

export const DocLineRow = memo(function DocLineRow({
  line,
  text,
  table,
  spans,
  selectedSpanId,
  relationFromId,
  isSearchLine,
  onSpanClick,
  onHoverSpan,
}: LineRowProps) {
  let content: ReactNode;
  if (line.text.length === 0) {
    content = <br />;
  } else if (spans.length === 0) {
    content = (
      <span className="text-seg" data-u16-start={line.u16Start} data-u16-end={line.u16End}>
        {line.text}
      </span>
    );
  } else {
    const slices = sliceLine(line, text, table, spans);
    content = slices.map((slice) => {
      if (slice.spans.length === 0) {
        return (
          <span
            key={slice.u16Start}
            className="text-seg"
            data-u16-start={slice.u16Start}
            data-u16-end={slice.u16End}
          >
            {slice.text}
          </span>
        );
      }
      const ids = slice.spans.map((sp) => sp.id);
      const isSelected = selectedSpanId !== null && ids.includes(selectedSpanId);
      const isRelSource = relationFromId !== null && ids.includes(relationFromId);
      const isPending = slice.spans.some((sp) => sp.review === 'pending');
      const topSpan = slice.spans[slice.spans.length - 1];
      const topColor = labelColor(topSpan.label);
      // Stacked underlines for overlapping/nested spans.
      const shadows = slice.spans.map((sp, idx) => `0 ${(idx + 1) * 3}px 0 0 ${labelColor(sp.label)}`).join(', ');
      const endingHere = slice.spans.filter((sp) => sp.end === slice.cpEnd);
      const classes = [
        'text-span',
        isSelected ? 'selected' : '',
        isRelSource ? 'rel-source' : '',
        isPending ? 'pending' : '',
      ]
        .filter(Boolean)
        .join(' ');
      return (
        <Fragment key={slice.u16Start}>
          <span
            className={classes}
            data-u16-start={slice.u16Start}
            data-u16-end={slice.u16End}
            data-span-ids={ids.join(' ')}
            style={{
              boxShadow: shadows,
              backgroundColor: `color-mix(in srgb, ${topColor} ${isSelected || isRelSource ? 28 : 14}%, transparent)`,
              borderColor: isPending ? topColor : undefined,
            }}
            onClick={(e) => onSpanClick(e, ids)}
            onMouseEnter={() => onHoverSpan(topSpan.id)}
            onMouseLeave={() => onHoverSpan(null)}
          >
            {slice.text}
          </span>
          {endingHere.map((sp: TextSpan) => (
            <bdi
              key={sp.id}
              className={sp.review === 'pending' ? 'text-badge pending' : 'text-badge'}
              data-badge="1"
              data-span-id={sp.id}
              style={{ backgroundColor: labelColor(sp.label) }}
              title={`${sp.label}${sp.score !== undefined ? ` (${sp.score.toFixed(2)})` : ''}`}
              onClick={(e) => onSpanClick(e, [sp.id])}
              onMouseEnter={() => onHoverSpan(sp.id)}
              onMouseLeave={() => onHoverSpan(null)}
            >
              {sp.label}
            </bdi>
          ))}
        </Fragment>
      );
    });
  }

  return (
    <div
      className={isSearchLine ? 'text-line search-hit' : 'text-line'}
      data-start={line.u16Start}
      data-line={line.index}
    >
      {content}
    </div>
  );
}, areLinePropsEqual);

function hasSpanId(spans: readonly TextSpan[], id: string): boolean {
  for (let i = 0; i < spans.length; i++) {
    if (spans[i].id === id) return true;
  }
  return false;
}

export type DocChunkProps = {
  chunk: LineChunk;
  lines: readonly DocLine[];
  text: string;
  table: OffsetTable;
  lineSpans: ReadonlyMap<number, TextSpan[]>;
  rendered: boolean;
  placeholderHeight: number;
  selectedSpanId: string | null;
  relationFromId: string | null;
  searchLineIndex: number | null;
  onSpanClick: (e: MouseEvent, ids: string[]) => void;
  onHoverSpan: (id: string | null) => void;
  onRegisterEl: (chunkIndex: number, el: HTMLDivElement | null) => void;
  onMeasure: (chunkIndex: number, height: number) => void;
};

function areChunkPropsEqual(a: DocChunkProps, b: DocChunkProps): boolean {
  if (a.rendered !== b.rendered) return false;
  if (a.chunk !== b.chunk || a.onRegisterEl !== b.onRegisterEl) return false;
  if (!a.rendered) {
    return a.placeholderHeight === b.placeholderHeight;
  }
  if (
    a.lines !== b.lines ||
    a.text !== b.text ||
    a.table !== b.table ||
    a.selectedSpanId !== b.selectedSpanId ||
    a.relationFromId !== b.relationFromId ||
    a.searchLineIndex !== b.searchLineIndex ||
    a.onSpanClick !== b.onSpanClick ||
    a.onHoverSpan !== b.onHoverSpan ||
    a.onMeasure !== b.onMeasure
  ) {
    return false;
  }
  if (a.lineSpans === b.lineSpans) return true;
  for (let i = a.chunk.startLine; i < a.chunk.endLine; i++) {
    if (!sameLineSpans(a.lineSpans.get(i), b.lineSpans.get(i))) return false;
  }
  return true;
}

const DocChunk = memo(function DocChunk({
  chunk,
  lines,
  text,
  table,
  lineSpans,
  rendered,
  placeholderHeight,
  selectedSpanId,
  relationFromId,
  searchLineIndex,
  onSpanClick,
  onHoverSpan,
  onRegisterEl,
  onMeasure,
}: DocChunkProps) {
  const elRef = useRef<HTMLDivElement | null>(null);
  const setRef = useCallback(
    (el: HTMLDivElement | null) => {
      elRef.current = el;
      onRegisterEl(chunk.index, el);
    },
    [chunk.index, onRegisterEl],
  );

  useLayoutEffect(() => {
    if (!rendered || !elRef.current) return;
    const h = elRef.current.getBoundingClientRect().height;
    if (h > 0) onMeasure(chunk.index, h);
  }, [rendered, chunk.index, lineSpans, text, table, onMeasure]);

  let rows: ReactNode = null;
  if (rendered) {
    const items: ReactNode[] = [];
    for (let i = chunk.startLine; i < chunk.endLine; i++) {
      const line = lines[i];
      const active = lineSpans.get(i) ?? EMPTY_SPANS;
      const lineSelected =
        selectedSpanId !== null && active.length > 0 && hasSpanId(active, selectedSpanId) ? selectedSpanId : null;
      const lineRelFrom =
        relationFromId !== null && active.length > 0 && hasSpanId(active, relationFromId) ? relationFromId : null;
      items.push(
        <DocLineRow
          key={line.index}
          line={line}
          text={text}
          table={table}
          spans={active}
          selectedSpanId={lineSelected}
          relationFromId={lineRelFrom}
          isSearchLine={searchLineIndex === line.index}
          onSpanClick={onSpanClick}
          onHoverSpan={onHoverSpan}
        />,
      );
    }
    rows = items;
  }

  return (
    <div
      ref={setRef}
      data-chunk={chunk.index}
      data-chunk-start={chunk.u16Start}
      data-chunk-end={chunk.u16End}
      style={rendered ? undefined : { height: placeholderHeight }}
    >
      {rows}
    </div>
  );
}, areChunkPropsEqual);

export default DocChunk;
