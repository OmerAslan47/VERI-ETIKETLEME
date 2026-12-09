import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseInline, parseMarkdown, safeHttpUrl, type BlockNode, type InlineNode } from './markdown.ts';

function collectLinks(nodes: BlockNode[]): string[] {
  const out: string[] = [];
  const walkInline = (inlines: InlineNode[]) => {
    for (const n of inlines) {
      if (n.type === 'link') {
        out.push(n.href);
        walkInline(n.children);
      } else if (n.type === 'strong' || n.type === 'em') {
        walkInline(n.children);
      }
    }
  };
  const walkBlocks = (blocks: BlockNode[]) => {
    for (const b of blocks) {
      if (b.type === 'heading' || b.type === 'paragraph') walkInline(b.children);
      else if (b.type === 'blockquote') walkBlocks(b.children);
      else if (b.type === 'list') {
        for (const item of b.items) {
          walkInline(item.children);
          if (item.sublist) walkBlocks([item.sublist]);
        }
      } else if (b.type === 'table') {
        b.headers.forEach(walkInline);
        b.rows.forEach((r) => r.forEach(walkInline));
      }
    }
  };
  walkBlocks(nodes);
  return out;
}

describe('src/modules/text-multimodal/markdown.ts', () => {
  it('keeps raw HTML as plain text and blocks javascript:/data:/file: links', () => {
    const payload = [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '[click](javascript:alert(1))',
      '[data](data:text/html,<script>alert(1)</script>)',
      '[file](file:///C:/Windows/win.ini)',
      '[safe](https://example.com/path?a=1)',
    ].join('\n\n');

    const ast = parseMarkdown(payload);
    const links = collectLinks(ast);
    assert.deepEqual(links, ['https://example.com/path?a=1']);

    // Verify raw HTML tags survive literally as text nodes (never dropped or parsed as HTML)
    assert.equal(ast[0].type, 'paragraph');
    if (ast[0].type === 'paragraph') {
      assert.equal(ast[0].children[0].type, 'text');
      if (ast[0].children[0].type === 'text') {
        assert.equal(ast[0].children[0].text, '<script>alert(1)</script>');
      }
    }
    assert.equal(ast[1].type, 'paragraph');
    if (ast[1].type === 'paragraph') {
      assert.equal(ast[1].children[0].type, 'text');
      if (ast[1].children[0].type === 'text') {
        assert.equal(ast[1].children[0].text, '<img src=x onerror=alert(1)>');
      }
    }

    assert.equal(safeHttpUrl('javascript:alert(1)'), null);
    assert.equal(safeHttpUrl('JAVASCRIPT:alert(1)'), null);
    assert.equal(safeHttpUrl('http://127.0.0.1:8080/a'), 'http://127.0.0.1:8080/a');
  });

  it('parses headings, bold/italic, inline code, fenced code blocks, nested lists, blockquotes and tables', () => {
    const md = [
      '# Title',
      '',
      'A **bold** and *italic* and `code` line with snake_case_name.',
      '',
      '> Quoted **text**',
      '',
      '- item 1',
      '  - nested a',
      '  - nested b',
      '- item 2',
      '',
      '| Col A | Col B |',
      '| --- | --- |',
      '| 1 | **2** |',
      '',
      '```python',
      'def f(x):',
      '    return x + 1',
      '```',
    ].join('\n');

    const ast = parseMarkdown(md);
    assert.equal(ast[0].type, 'heading');
    if (ast[0].type === 'heading') assert.equal(ast[0].level, 1);

    assert.equal(ast[1].type, 'paragraph');
    if (ast[1].type === 'paragraph') {
      const types = ast[1].children.map((n) => n.type);
      assert.ok(types.includes('strong'));
      assert.ok(types.includes('em'));
      assert.ok(types.includes('code'));
      // snake_case_name must stay plain text, not italic
      const last = ast[1].children[ast[1].children.length - 1];
      assert.equal(last.type, 'text');
      if (last.type === 'text') assert.ok(last.text.includes('snake_case_name'));
    }

    assert.equal(ast[2].type, 'blockquote');
    assert.equal(ast[3].type, 'list');
    if (ast[3].type === 'list') {
      assert.equal(ast[3].items.length, 2);
      assert.ok(ast[3].items[0].sublist);
      assert.equal(ast[3].items[0].sublist?.items.length, 2);
    }

    assert.equal(ast[4].type, 'table');
    if (ast[4].type === 'table') {
      assert.equal(ast[4].headers.length, 2);
      assert.equal(ast[4].rows.length, 1);
    }

    assert.equal(ast[5].type, 'code');
    if (ast[5].type === 'code') {
      assert.equal(ast[5].lang, 'python');
      assert.equal(ast[5].text, 'def f(x):\n    return x + 1');
    }
  });

  it('processes 100 KB unclosed code blocks and pathological inline delimiters in linear time (< 1000 ms)', () => {
    // Alone this takes ~16-50 ms; npm test runs files in parallel and was measured at 72-322 ms (2026-12-09, a loaded
    // machine). A quadratic parser takes seconds on 100 KB, so 1000 ms still catches it without failing on load.
    const unclosedFence = '```js\n' + 'const x = 1;\n'.repeat(8000);
    const t0 = performance.now();
    const ast1 = parseMarkdown(unclosedFence);
    const dt1 = performance.now() - t0;
    assert.equal(ast1.length, 1);
    assert.equal(ast1[0].type, 'code');
    assert.ok(dt1 < 1000, `unclosed 100KB code block took ${dt1.toFixed(1)} ms`);

    const badDelims = '*'.repeat(50_000) + '['.repeat(50_000);
    const t1 = performance.now();
    const inlines = parseInline(badDelims);
    const dt2 = performance.now() - t1;
    assert.ok(inlines.length >= 1);
    assert.ok(dt2 < 1000, `100KB pathological delimiters took ${dt2.toFixed(1)} ms`);
  });
});
