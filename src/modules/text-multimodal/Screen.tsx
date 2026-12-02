import { useState } from 'react';
import { PlannedSlots } from '../../Placeholder.tsx';
import { moduleKey } from '../../i18n/index.ts';
import type { ScreenProps } from '../../screens.ts';
import manifest from './index.ts';
import NerEditor from './NerEditor.tsx';
import PrefEditor from './PrefEditor.tsx';
import TsEditor from './TsEditor.tsx';
import VlmEditor from './VlmEditor.tsx';

// All four text-multimodal slots are implemented.
const IMPLEMENTED_SLOTS = ['nlp', 'vlm-agent', 'time-series', 'preference'] as const;
type ActiveSlot = (typeof IMPLEMENTED_SLOTS)[number];

export default function Screen({ t, lang }: ScreenProps) {
  const [slot, setSlot] = useState<ActiveSlot>('nlp');

  return (
    <article className="editor-screen text-screen">
      <header className="editor-head">
        <h1>
          <span aria-hidden="true">{manifest.icon}</span> {t(moduleKey(manifest.id, 'title'))}
        </h1>
        <nav className="slot-tabs" role="tablist" aria-label={t(moduleKey(manifest.id, 'title'))}>
          {IMPLEMENTED_SLOTS.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={slot === id}
              onClick={() => setSlot(id)}
            >
              {t(moduleKey(manifest.id, `slot.${id}`))}
            </button>
          ))}
        </nav>
      </header>

      {slot === 'nlp' && <NerEditor t={t} lang={lang} />}
      {slot === 'vlm-agent' && <VlmEditor t={t} lang={lang} />}
      {slot === 'time-series' && <TsEditor t={t} lang={lang} />}
      {slot === 'preference' && <PrefEditor t={t} lang={lang} />}

      <section className="text-planned">
        <PlannedSlots manifest={manifest} t={t} ready={IMPLEMENTED_SLOTS} />
      </section>
    </article>
  );
}
