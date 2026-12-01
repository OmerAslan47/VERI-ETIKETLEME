import type { ModuleManifest } from '../types.ts';

// Screen: Screen.tsx (classification, bbox, polygon and obb editor).
// TODO: İleride eklenecek: semantic ve keypoint araçları.
export default {
  id: 'image-2d',
  category: 'labeling',
  icon: '🖼️',
  slots: ['classification', 'bbox', 'polygon', 'semantic', 'keypoint', 'obb'],
} satisfies ModuleManifest;
