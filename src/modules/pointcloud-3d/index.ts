import type { ModuleManifest } from '../types.ts';

// TODO: İleride eklenecek: 3B ve nokta bulutu etiketleme ekranı ve slot araçları.
export default {
  id: 'pointcloud-3d',
  category: 'labeling',
  icon: '🧊',
  slots: ['bbox-3d', 'segmentation-3d', 'mesh'],
} satisfies ModuleManifest;
