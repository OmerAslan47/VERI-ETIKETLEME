import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { Lang, Translate } from './i18n/index.ts';

export type ScreenProps = { t: Translate; lang: Lang };

// Real module screens. They are registered here, not in the manifests, because Node tests and
// tsconfig.node.json read the manifests and cannot compile .tsx files.
// A module without an entry shows the shared Placeholder screen; a new screen is one more line.
export const SCREENS: Partial<Record<string, LazyExoticComponent<ComponentType<ScreenProps>>>> = {
  'image-2d': lazy(() => import('./modules/image-2d/Screen.tsx')),
  'data-prep': lazy(() => import('./modules/data-prep/Screen.tsx')),
  'audio': lazy(() => import('./modules/audio/Screen.tsx')),
  'video': lazy(() => import('./modules/video/Screen.tsx')),
  'text-multimodal': lazy(() => import('./modules/text-multimodal/Screen.tsx')),
  'pointcloud-3d': lazy(() => import('./modules/pointcloud-3d/Screen.tsx')),
  'marketplace': lazy(() => import('./modules/marketplace/Screen.tsx')),
  'quality': lazy(() => import('./modules/quality/Screen.tsx')),
  'versioning': lazy(() => import('./modules/versioning/Screen.tsx')),
  'routing': lazy(() => import('./modules/routing/Screen.tsx')),
};
