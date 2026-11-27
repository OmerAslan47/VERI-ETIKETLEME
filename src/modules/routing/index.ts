import type { ModuleManifest } from '../types.ts';

// TODO: İleride eklenecek: her etiketleme modülü için ayrı öneri/yönlendirme ajanı. Model eğitimi yapmaz, yalnızca öneri gösterir.
export default {
  id: 'routing',
  category: 'routing',
  icon: '🧭',
  // One agent slot per labeling module id (checked in registry.test.ts).
  slots: ['image-2d', 'audio', 'pointcloud-3d', 'video', 'text-multimodal'],
} satisfies ModuleManifest;
