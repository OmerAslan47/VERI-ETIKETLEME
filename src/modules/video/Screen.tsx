import { useState } from 'react';
import { moduleKey } from '../../i18n/index.ts';
import type { ScreenProps } from '../../screens.ts';
import manifest from './index.ts';
import VideoEditor, { type VideoSlot } from './VideoEditor.tsx';

const ALL_SLOTS = ['temporal-action', 'object-tracking', 'spatiotemporal'] as const;

export default function Screen({ t, lang }: ScreenProps) {
  const [slot, setSlot] = useState<VideoSlot>('temporal-action');

  return (
    <article className="editor-screen video-screen">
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
              aria-selected={slot === id}
              onClick={() => setSlot(id)}
            >
              {t(moduleKey(manifest.id, `slot.${id}`))}
            </button>
          ))}
        </nav>
      </header>

      <VideoEditor t={t} lang={lang} slot={slot} />
    </article>
  );
}
