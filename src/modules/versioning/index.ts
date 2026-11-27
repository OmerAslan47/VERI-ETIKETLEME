import type { ModuleManifest } from '../types.ts';

// TODO: İleride eklenecek: taslak/incelendi/onaylı durumu, sürüm geçmişi ve kesintiye dayanıklı yerel kayıt.
export default {
  id: 'versioning',
  category: 'local',
  icon: '🗂️',
  slots: ['review-status', 'history', 'local-save'],
} satisfies ModuleManifest;
