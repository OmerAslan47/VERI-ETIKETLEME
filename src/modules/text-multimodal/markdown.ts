// Safe, dependency-free Markdown AST parser (pure TypeScript, no DOM/React imports, Node-tested).
// Produces a small AST for React rendering (MarkdownView.tsx). Raw HTML is always plain text nodes;
// only explicit http:// and https:// URLs become link nodes. Guaranteed linear time on pathological inputs.

export type InlineNode =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: InlineNode[] }
  | { type: 'em'; children: InlineNode[] }
  | { type: 'link'; href: string; children: InlineNode[] };

export interface ListItemNode {
  children: InlineNode[];
  sublist?: ListBlock;
}

export interface ListBlock {
  type: 'list';
  ordered: boolean;
  items: ListItemNode[];
}

export type BlockNode =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: InlineNode[] }
  | { type: 'paragraph'; children: InlineNode[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'blockquote'; children: BlockNode[] }
  | ListBlock
  | { type: 'table'; headers: InlineNode[][]; rows: InlineNode[][][] }
  | { type: 'hr' };

/**
 * Validates that a URL uses strictly `http:` or `https:`. Returns normalized href or null.
 * Rejects `javascript:`, `data:`, `vbscript:`, `file:`, protocol-relative, and malformed URLs.
 */
export function safeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096) return null;
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function pushText(out: InlineNode[], text: string) {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.type === 'text') last.text += text;
  else out.push({ type: 'text', text });
}

/**
 * Linear-time inline Markdown parser: inline code, bold, italic, bold+italic, and http/https links.
 * Raw HTML tags remain untouched text nodes.
 */
export function parseInline(input: string, depth = 0): InlineNode[] {
  const out: InlineNode[] = [];
  const len = input.length;
  if (depth >= 6) {
    if (len > 0) out.push({ type: 'text', text: input });
    return out;
  }

  // Track delimiters known to have no closing match ahead so pathological repeats stay O(n).
  const exhausted: Record<string, boolean> = {};
  let i = 0;

  while (i < len) {
    const ch = input[i];

    // Backslash escape for ASCII punctuation
    if (ch === '\\' && i + 1 < len && /[\\`*_{}[\]()#+\-.!|<>]/.test(input[i + 1])) {
      pushText(out, input[i + 1]);
      i += 2;
      continue;
    }

    // Inline code: `...`
    if (ch === '`' && !exhausted['`']) {
      let tickEnd = i;
      while (tickEnd < len && input[tickEnd] === '`') tickEnd++;
      const delim = input.slice(i, tickEnd);
      const close = input.indexOf(delim, tickEnd);
      if (close !== -1) {
        out.push({ type: 'code', text: input.slice(tickEnd, close) });
        i = close + delim.length;
        continue;
      }
      if (delim.length === 1) exhausted['`'] = true;
      pushText(out, delim);
      i = tickEnd;
      continue;
    }

    // Link: [label](url) — only http/https becomes a link node; anything else stays plain text
    if (ch === '[' && !exhausted['[']) {
      const closeBracket = input.indexOf(']', i + 1);
      if (closeBracket === -1) {
        exhausted['['] = true;
        pushText(out, ch);
        i++;
        continue;
      }
      if (closeBracket + 1 < len && input[closeBracket + 1] === '(') {
        const closeParen = input.indexOf(')', closeBracket + 2);
        if (closeParen !== -1) {
          const label = input.slice(i + 1, closeBracket);
          const rawUrl = input.slice(closeBracket + 2, closeParen).trim();
          const href = safeHttpUrl(rawUrl);
          if (href) {
            out.push({ type: 'link', href, children: parseInline(label, depth + 1) });
          } else {
            // Non-http(s) link (e.g. javascript:, data:) rendered strictly as plain text
            pushText(out, input.slice(i, closeParen + 1));
          }
          i = closeParen + 1;
          continue;
        }
      }
      pushText(out, ch);
      i++;
      continue;
    }

    // Bold + Italic: ***...***
    if (ch === '*' && input.startsWith('***', i) && !exhausted['***']) {
      const close = input.indexOf('***', i + 3);
      if (close > i + 3) {
        out.push({
          type: 'strong',
          children: [{ type: 'em', children: parseInline(input.slice(i + 3, close), depth + 1) }],
        });
        i = close + 3;
        continue;
      }
      exhausted['***'] = true;
    }

    // Bold: **...** or __...__
    if ((ch === '*' || ch === '_') && input[i + 1] === ch) {
      const delim = ch + ch;
      if (!exhausted[delim]) {
        const close = input.indexOf(delim, i + 2);
        if (close > i + 2) {
          out.push({ type: 'strong', children: parseInline(input.slice(i + 2, close), depth + 1) });
          i = close + 2;
          continue;
        }
        exhausted[delim] = true;
      }
      pushText(out, delim);
      i += 2;
      continue;
    }

    // Italic: *...* or _..._ (avoid splitting snake_case identifiers on '_')
    if (ch === '*' || ch === '_') {
      const prevWord = ch === '_' && i > 0 && /[a-zA-Z0-9]/.test(input[i - 1]);
      if (!prevWord && !exhausted[ch]) {
        let searchFrom = i + 1;
        let close = -1;
        while (searchFrom < len) {
          const idx = input.indexOf(ch, searchFrom);
          if (idx === -1) break;
          // Skip doubled delimiter inside italic search
          if (input[idx + 1] === ch) {
            searchFrom = idx + 2;
            continue;
          }
          if (ch === '_' && idx + 1 < len && /[a-zA-Z0-9]/.test(input[idx + 1])) {
            searchFrom = idx + 1;
            continue;
          }
          close = idx;
          break;
        }
        if (close > i + 1) {
          out.push({ type: 'em', children: parseInline(input.slice(i + 1, close), depth + 1) });
          i = close + 1;
          continue;
        }
        exhausted[ch] = true;
      }
      pushText(out, ch);
      i++;
      continue;
    }

    // Plain text run up to the next special character
    let next = i + 1;
    while (next < len) {
      const c = input[next];
      if (c === '\\' || c === '`' || c === '[' || c === '*' || c === '_') break;
      next++;
    }
    pushText(out, input.slice(i, next));
    i = next;
  }

  return out;
}

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length >= 1 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function isFenceOpen(line: string): { marker: string; lang: string } | null {
  const m = /^\s{0,3}(`{3,}|~{3,})([^\s`~]*)/.exec(line);
  if (!m) return null;
  return { marker: m[1][0].repeat(m[1].length), lang: m[2].trim() };
}

function isFenceClose(line: string, markerChar: string, markerLen: number): boolean {
  const trimmed = line.trim();
  if (trimmed.length < markerLen) return false;
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] !== markerChar) return false;
  }
  return true;
}

function parseListLine(line: string): { indent: number; ordered: boolean; content: string } | null {
  const expanded = line.replace(/\t/g, '  ');
  const mUnordered = /^( *)([-*+])\s+(.*)$/.exec(expanded);
  if (mUnordered) return { indent: mUnordered[1].length, ordered: false, content: mUnordered[3] };
  const mOrdered = /^( *)(\d{1,9})[.)]\s+(.*)$/.exec(expanded);
  if (mOrdered) return { indent: mOrdered[1].length, ordered: true, content: mOrdered[3] };
  return null;
}

function isBlockStarter(line: string, nextLine?: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (isFenceOpen(line)) return true;
  if (/^\s{0,3}#{1,6}\s+/.test(line)) return true;
  if (/^\s{0,3}>\s?/.test(line)) return true;
  if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) return true;
  if (parseListLine(line)) return true;
  if (line.includes('|') && nextLine !== undefined && isTableSeparator(nextLine)) return true;
  return false;
}

function parseListBlock(lines: string[], startIdx: number, baseIndent: number, ordered: boolean): { block: ListBlock; nextIdx: number } {
  const items: ListItemNode[] = [];
  let i = startIdx;

  while (i < lines.length) {
    const info = parseListLine(lines[i]);
    if (!info) break;
    if (info.indent < baseIndent) break;
    if (info.indent > baseIndent) {
      // Attach as nested sublist to the previous item if one exists
      if (items.length > 0) {
        const sub = parseListBlock(lines, i, info.indent, info.ordered);
        items[items.length - 1].sublist = sub.block;
        i = sub.nextIdx;
        continue;
      }
      break;
    }
    if (info.ordered !== ordered) break;
    items.push({ children: parseInline(info.content) });
    i++;
  }

  return { block: { type: 'list', ordered, items }, nextIdx: i };
}

/**
 * Parses Markdown text into a safe BlockNode AST (zero HTML execution, linear time).
 */
export function parseMarkdown(text: string, depth = 0): BlockNode[] {
  if (!text) return [];
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block (``` or ~~~)
    const fence = isFenceOpen(line);
    if (fence) {
      const codeLines: string[] = [];
      const mChar = fence.marker[0];
      const mLen = fence.marker.length;
      i++;
      while (i < lines.length && !isFenceClose(lines[i], mChar, mLen)) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // consume closing fence if present
      blocks.push({ type: 'code', lang: fence.lang, text: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // ATX heading
    const hMatch = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (hMatch) {
      const level = hMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ type: 'heading', level, children: parseInline(hMatch[2]) });
      i++;
      continue;
    }

    // Blockquote
    if (/^\s{0,3}>\s?/.test(line)) {
      const qLines: string[] = [];
      while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
        i++;
      }
      const children =
        depth < 4
          ? parseMarkdown(qLines.join('\n'), depth + 1)
          : [{ type: 'paragraph' as const, children: parseInline(qLines.join(' ')) }];
      blocks.push({ type: 'blockquote', children });
      continue;
    }

    // Simple pipe table (header + separator + 0..N rows)
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line).map((c) => parseInline(c));
      i += 2;
      const rows: InlineNode[][][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        if (isFenceOpen(lines[i])) break;
        rows.push(splitTableRow(lines[i]).map((c) => parseInline(c)));
        i++;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // List (unordered or ordered, with nested sublists)
    const listStart = parseListLine(line);
    if (listStart) {
      const { block, nextIdx } = parseListBlock(lines, i, listStart.indent, listStart.ordered);
      blocks.push(block);
      i = nextIdx;
      continue;
    }

    // Paragraph (join consecutive non-blank, non-block-starter lines)
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length && !isBlockStarter(lines[i], lines[i + 1])) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push({ type: 'paragraph', children: parseInline(paraLines.join('\n')) });
  }

  return blocks;
}
