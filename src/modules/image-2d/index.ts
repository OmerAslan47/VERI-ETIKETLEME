import type { ModuleManifest } from '../types.ts';

// Screen: Screen.tsx (classification, bbox, polygon, obb and keypoint skeleton editor).
// TODO: İleride eklenecek: semantic (fırça ile maske).
export default {
  id: 'image-2d',
  category: 'labeling',
  icon: '🖼️',
  slots: ['classification', 'bbox', 'polygon', 'semantic', 'keypoint', 'obb'],
} satisfies ModuleManifest;
