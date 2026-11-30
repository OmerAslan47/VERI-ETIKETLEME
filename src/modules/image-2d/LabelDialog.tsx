import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Lang, Translate } from '../../i18n/index.ts';
import { labelColor } from './Canvas.tsx';
import * as store from './store.ts';

const GAP = 8; // px between the dialog and the window edge

// The label dialog (AnyLabeling's label popup): it opens next to the pointer when a shape is finished, or for
// Ctrl+E. Enter accepts, Esc cancels (a new shape is then dropped); arrows walk the label list.
export default function LabelDialog({ t, lang }: { t: Translate; lang: Lang }) {
  const s = useSyncExternalStore(store.subscribe, store.getState);
  const ask = s.ask;
  if (!ask) return null;
  const relabel = 'id' in ask ? s.shapes.find((shape) => shape.id === ask.id)?.label : undefined;
  return <Dialog key={keyOf(ask)} ask={ask} labels={s.labels} initial={relabel ?? s.active ?? ''} t={t} lang={lang} />;
}

// Each opening gets a fresh dialog; the store keeps the same Ask object while the dialog stays open.
const keys = new WeakMap<store.Ask, number>();
let opened = 0;
function keyOf(ask: store.Ask) {
  if (!keys.has(ask)) keys.set(ask, ++opened);
  return keys.get(ask);
}

type Props = { ask: store.Ask; labels: string[]; initial: string; t: Translate; lang: Lang };

function Dialog({ ask, labels, initial, t, lang }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [text, setText] = useState(initial);
  const [filter, setFilter] = useState<string | null>(null); // null until the user types: the whole list shows
  const [row, setRow] = useState(labels.indexOf(initial));
  const lower = (x: string) => x.toLocaleLowerCase(lang);
  const shown = filter === null ? labels : labels.filter((label) => lower(label).startsWith(lower(filter.trim())));

  // Opened modal next to the pointer, kept inside the window.
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const { width, height } = dialog.getBoundingClientRect();
    const left = Math.min(Math.max(ask.at[0] + 12, GAP), innerWidth - width - GAP);
    const top = Math.min(Math.max(ask.at[1] + 12, GAP), innerHeight - height - GAP);
    const rtl = document.documentElement.dir === 'rtl';
    dialog.style.insetInlineStart = `${rtl ? innerWidth - left - width : left}px`;
    dialog.style.insetBlockStart = `${top}px`;
    input.current!.select();
  }, [ask]);

  const accept = (label: string) => label.trim() && store.answer(label);
  const move = (delta: number) => {
    if (!shown.length) return;
    const next = (Math.max(shown.indexOf(text), delta > 0 ? -1 : 0) + delta + shown.length) % shown.length;
    setRow(labels.indexOf(shown[next]));
    setText(shown[next]);
  };

  return (
    <dialog
      ref={ref}
      className="label-dialog"
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        store.cancelAsk();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          accept(text);
        }}
      >
        <label id={id} htmlFor={`${id}-input`}>
          {t('screen.image-2d.dialog.title')}
        </label>
        <input
          ref={input}
          id={`${id}-input`}
          value={text}
          maxLength={256}
          autoComplete="off"
          onChange={(e) => {
            setText(e.target.value);
            setFilter(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              move(e.key === 'ArrowDown' ? 1 : -1);
            }
          }}
        />
        {shown.length > 0 && (
          <ul className="label-dialog-list" role="listbox" aria-label={t('screen.image-2d.labels')}>
            {shown.map((label) => (
              <li key={label} role="option" aria-selected={labels.indexOf(label) === row}>
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => {
                    setText(label);
                    setRow(labels.indexOf(label));
                    input.current!.focus();
                  }}
                  onDoubleClick={() => accept(label)}
                >
                  <span className="swatch" style={{ background: labelColor(label) }} aria-hidden="true" />
                  <span className="editor-name">{label}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="label-dialog-buttons">
          <button type="button" onClick={store.cancelAsk}>
            {t('screen.image-2d.dialog.cancel')}
          </button>
          <button type="submit" className="primary" disabled={!text.trim()}>
            {t('screen.image-2d.dialog.ok')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
