import { moduleKey, type Translate } from './i18n/index.ts';
import type { ModuleManifest } from './modules/types.ts';

type Props = { manifest: ModuleManifest; t: Translate };

export function ModuleHeader({ manifest, t }: Props) {
  return (
    <>
      <h1>
        <span aria-hidden="true">{manifest.icon}</span> {t(moduleKey(manifest.id, 'title'))}
      </h1>
      <p className="desc">{t(moduleKey(manifest.id, 'desc'))}</p>
    </>
  );
}

// Slots without code yet; `ready` lists the slots a real screen already implements.
export function PlannedSlots({ manifest, t, ready = [] }: Props & { ready?: readonly string[] }) {
  const planned = manifest.slots.filter((slot) => !ready.includes(slot));
  if (planned.length === 0) return null;
  return (
    <>
      <h2>{t('placeholder.planned')}</h2>
      <ul className="slots">
        {planned.map((slot) => (
          <li key={slot}>
            <span>{t(moduleKey(manifest.id, `slot.${slot}`))}</span>
            <span className="later">{t('placeholder.later')}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

// Shared screen for every module that has no real screen yet (see src/screens.ts).
export default function Placeholder({ manifest, t }: Props) {
  return (
    <article className="screen">
      <p className="badge">{t('placeholder.badge')}</p>
      <ModuleHeader manifest={manifest} t={t} />
      <PlannedSlots manifest={manifest} t={t} />
    </article>
  );
}
