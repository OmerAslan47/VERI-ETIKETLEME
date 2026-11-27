import type { ModuleManifest } from '../types.ts';

// TODO: İleride eklenecek: video etiketleme ekranı ve slot araçları.
export default {
  id: 'video',
  category: 'labeling',
  icon: '🎬',
  slots: ['temporal-action', 'object-tracking', 'spatiotemporal'],
} satisfies ModuleManifest;
