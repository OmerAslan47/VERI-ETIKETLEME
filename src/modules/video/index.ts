import type { ModuleManifest } from '../types.ts';

// Hazır: temporal-action, object-tracking, spatiotemporal.
export default {
  id: 'video',
  category: 'labeling',
  icon: '🎬',
  slots: ['temporal-action', 'object-tracking', 'spatiotemporal'],
} satisfies ModuleManifest;
