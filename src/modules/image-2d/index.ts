import type { ModuleManifest } from '../types.ts';

// Screen: Screen.tsx (classification, bbox, polygon, obb and point editor).
// TODO: İleride eklenecek: semantic ve keypoint iskeleti.
export default {
  id: 'image-2d',
  category: 'labeling',
  icon: '🖼️',
  slots: ['classification', 'bbox', 'polygon', 'semantic', 'keypoint', 'obb'],
} satisfies ModuleManifest;
