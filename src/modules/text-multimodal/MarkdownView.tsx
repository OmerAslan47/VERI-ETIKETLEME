import { createElement, memo, useMemo, type ReactNode } from 'react';
import { bridge } from '../../bridge.ts';
import { parseMarkdown, type BlockNode, type InlineNode, type ListBlock } from './markdown.ts';

function renderInline(nodes: InlineNode[], keyPrefix: string): ReactNode[] {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case 'text':
        return node.text;
      case 'code':
        return (
          <code key={key} className="md-inline-code" dir="ltr">
            {node.text}
          </code>
        );
      case 'strong':
        return <strong key={key}>{renderInline(node.children, key)}</strong>;
      case 'em':
        return <em key={key}>{renderInline(node.children, key)}</em>;
      case 'link':
        return (
          <a
            key={key}
            href={node.href}
            className="md-link"
            rel="noopener noreferrer"
            onClick={(e) => {
              e.preventDefault();
              void bridge.pref.openExternal(node.href).catch(() => {});
            }}
          >
            {renderInline(node.children, key)}
          </a>
        );
    }
  });
}

function renderList(block: ListBlock, key: string): ReactNode {
  const Tag = block.ordered ? 'ol' : 'ul';
  return (
    <Tag key={key} className="md-list">
      {block.items.map((item, idx) => (
        <li key={`${key}-li-${idx}`}>
          {renderInline(item.children, `${key}-li-${idx}`)}
          {item.sublist ? renderList(item.sublist, `${key}-sub-${idx}`) : null}
        </li>
      ))}
    </Tag>
  );
}

function renderBlocks(blocks: BlockNode[], keyPrefix: string): ReactNode[] {
  return blocks.map((block, idx) => {
    const key = `${keyPrefix}-b-${idx}`;
    switch (block.type) {
      case 'heading':
        return createElement(`h${block.level}`, { key, className: `md-h md-h${block.level}` }, renderInline(block.children, key));
      case 'paragraph':
        return (
          <p key={key} className="md-p">
            {renderInline(block.children, key)}
          </p>
        );
      case 'code':
        return (
          <pre key={key} className="md-code-block" dir="ltr">
            <code>{block.text}</code>
          </pre>
        );
      case 'blockquote':
        return (
          <blockquote key={key} className="md-quote">
            {renderBlocks(block.children, key)}
          </blockquote>
        );
      case 'list':
        return renderList(block, key);
      case 'table':
        return (
          <div key={key} className="md-table-wrap">
            <table className="md-table">
              <thead>
                <tr>
                  {block.headers.map((cell, ci) => (
                    <th key={`${key}-h-${ci}`}>{renderInline(cell, `${key}-h-${ci}`)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, ri) => (
                  <tr key={`${key}-r-${ri}`}>
                    {row.map((cell, ci) => (
                      <td key={`${key}-r-${ri}-c-${ci}`}>{renderInline(cell, `${key}-r-${ri}-c-${ci}`)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case 'hr':
        return <hr key={key} className="md-hr" />;
    }
  });
}

/**
 * Memoized safe Markdown / Raw text renderer.
 * Never uses dangerouslySetInnerHTML; raw and rendered modes are mutually exclusive (never double-rendered).
 * Fenced code blocks always have dir="ltr".
 */
const MarkdownView = memo(function MarkdownView({ text, raw }: { text: string; raw: boolean }) {
  const ast = useMemo(() => (raw ? null : parseMarkdown(text)), [text, raw]);
  if (raw) {
    return <pre className="pref-raw-text">{text}</pre>;
  }
  return <div className="md-body">{renderBlocks(ast ?? [], 'md')}</div>;
});

export default MarkdownView;
