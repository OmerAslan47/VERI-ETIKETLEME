import type { ModuleManifest } from '../types.ts';

// Hazır: frame-extract (Screen.tsx, electron/frames.js).
// TODO: İleride eklenecek: ses kesme, 3B format hazırlama, ön-etiketleme kancaları, YOLO/COCO/şema dönüştürme, sınıf eşleştirme.
export default {
  id: 'data-prep',
  category: 'local',
  icon: '🛠️',
  slots: ['frame-extract', 'audio-cut', 'format-3d', 'prelabel-hooks', 'format-convert', 'class-map'],
} satisfies ModuleManifest;
