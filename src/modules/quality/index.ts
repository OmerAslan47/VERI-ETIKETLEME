import type { ModuleManifest } from '../types.ts';

// TODO: İleride eklenecek: kopya/benzerlik, train/val sızıntısı, etiket tutarlılığı, sınıf dengesi ve eşik denetimi.
export default {
  id: 'quality',
  category: 'local',
  icon: '🧹',
  slots: ['duplicates', 'split-leakage', 'label-consistency', 'class-balance', 'threshold'],
} satisfies ModuleManifest;
