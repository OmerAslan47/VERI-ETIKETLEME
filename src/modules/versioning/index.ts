import type { ModuleManifest } from '../types.ts';

export default {
  id: 'versioning',
  category: 'local',
  icon: '🗂️',
  slots: ['review-status', 'history', 'local-save'],
} satisfies ModuleManifest;
