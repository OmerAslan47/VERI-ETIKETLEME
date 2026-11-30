import type { ModuleManifest } from '../types.ts';

// Screen: Screen.tsx (bbox and polygon editor).
// TODO: İleride eklenecek: classification, semantic, keypoint ve obb araçları.
export default {
  id: 'image-2d',
  category: 'labeling',
  icon: '🖼️',
  slots: ['classification', 'bbox', 'polygon', 'semantic', 'keypoint', 'obb'],
} satisfies ModuleManifest;
