import type { ComponentType, LazyExoticComponent } from 'react';
import type { Translate } from './i18n/index.ts';

export type ScreenProps = { t: Translate };

// Real module screens. They are registered here, not in the manifests, because Node tests and
// tsconfig.node.json read the manifests and cannot compile .tsx files.
// A module without an entry shows the shared Placeholder screen.
// TODO: İleride eklenecek: modül kodlanınca tek satır, örneğin
//   'image-2d': lazy(() => import('./modules/image-2d/Screen.tsx')),
export const SCREENS: Partial<Record<string, LazyExoticComponent<ComponentType<ScreenProps>>>> = {};
