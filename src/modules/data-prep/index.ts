import type { ModuleManifest } from '../types.ts';

// TODO: İleride eklenecek: ücretsiz yerel araçlarla (ffmpeg, Python) veri hazırlama ve format/şema dönüştürme.
export default {
  id: 'data-prep',
  category: 'local',
  icon: '🛠️',
  slots: ['frame-extract', 'audio-cut', 'format-3d', 'prelabel-hooks', 'format-convert', 'class-map'],
} satisfies ModuleManifest;
