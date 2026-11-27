import { moduleKey, type Translate } from './i18n/index.ts';
import type { ModuleManifest } from './modules/types.ts';

// Shared screen for every module that has no real screen yet (see src/screens.ts).
export default function Placeholder({ manifest, t }: { manifest: ModuleManifest; t: Translate }) {
  return (
    <article className="screen">
      <p className="badge">{t('placeholder.badge')}</p>
      <h1>
        <span aria-hidden="true">{manifest.icon}</span> {t(moduleKey(manifest.id, 'title'))}
      </h1>
      <p className="desc">{t(moduleKey(manifest.id, 'desc'))}</p>
      <h2>{t('placeholder.planned')}</h2>
      <ul className="slots">
        {manifest.slots.map((slot) => (
          <li key={slot}>
            <span>{t(moduleKey(manifest.id, `slot.${slot}`))}</span>
            <span className="later">{t('placeholder.later')}</span>
          </li>
        ))}
      </ul>
    </article>
  );
}
