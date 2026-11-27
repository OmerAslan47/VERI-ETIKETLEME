import type { ModuleManifest } from '../types.ts';

// TODO: İleride eklenecek: 2B görüntü etiketleme ekranı ve slot araçları.
export default {
  id: 'image-2d',
  category: 'labeling',
  icon: '🖼️',
  slots: ['classification', 'bbox', 'polygon', 'semantic', 'keypoint', 'obb'],
} satisfies ModuleManifest;
