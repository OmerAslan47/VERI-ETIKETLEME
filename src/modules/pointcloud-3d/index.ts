import type { ModuleManifest } from '../types.ts';

// Hazır: bbox-3d, segmentation-3d, mesh.
export default {
  id: 'pointcloud-3d',
  category: 'labeling',
  icon: '🧊',
  slots: ['bbox-3d', 'segmentation-3d', 'mesh'],
} satisfies ModuleManifest;
