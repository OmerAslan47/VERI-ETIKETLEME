import type { ModuleManifest } from '../types.ts';

// Screen: Screen.tsx (classification, bbox, polygon, semantic mask, keypoint skeleton and obb editor).
export default {
  id: 'image-2d',
  category: 'labeling',
  icon: '🖼️',
  slots: ['classification', 'bbox', 'polygon', 'semantic', 'keypoint', 'obb'],
} satisfies ModuleManifest;
