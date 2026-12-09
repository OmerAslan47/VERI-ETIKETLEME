import type { ModuleManifest } from '../types.ts';

export default {
  id: 'quality',
  category: 'local',
  icon: '🧹',
  slots: ['duplicates', 'split-leakage', 'label-consistency', 'class-balance', 'threshold'],
} satisfies ModuleManifest;
