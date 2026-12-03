import { useState } from 'react';
import { moduleKey } from '../../i18n/index.ts';
import type { ScreenProps } from '../../screens.ts';
import manifest from './index.ts';
import MeshEditor from './MeshEditor.tsx';
import Pc3dEditor, { type Pc3dSlot } from './Pc3dEditor.tsx';

const ALL_SLOTS: readonly Pc3dSlot[] = ['bbox-3d', 'segmentation-3d', 'mesh'];

export default function Screen({ t, lang }: ScreenProps) {
  const [slot, setSlot] = useState<Pc3dSlot>('bbox-3d');

  return (
    <article className="editor-screen pc3d-screen">
      <header className="editor-head">
        <h1>
          <span aria-hidden="true">{manifest.icon}</span> {t(moduleKey(manifest.id, 'title'))}
        </h1>
        <nav className="slot-tabs" role="tablist" aria-label={t(moduleKey(manifest.id, 'title'))}>
          {ALL_SLOTS.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              data-slot-tab={id}
              aria-selected={slot === id}
              onClick={() => setSlot(id)}
            >
              {t(moduleKey(manifest.id, `slot.${id}`))}
            </button>
          ))}
        </nav>
      </header>

      {slot === 'mesh' ? (
        <MeshEditor t={t} lang={lang} />
      ) : (
        <Pc3dEditor t={t} lang={lang} slot={slot} />
      )}
    </article>
  );
}
