import type { ModuleManifest } from '../types.ts';

// Hazır: frame-extract (FramesTool.tsx, electron/frames.js), audio-cut (AudioTool.tsx, electron/audio.js),
//   format-convert (ConvertTool.tsx, electron/convert.js).
// TODO: İleride eklenecek: 3B format hazırlama, ön-etiketleme kancaları, sınıf eşleştirme.
export default {
  id: 'data-prep',
  category: 'local',
  icon: '🛠️',
  slots: ['frame-extract', 'audio-cut', 'format-3d', 'prelabel-hooks', 'format-convert', 'class-map'],
} satisfies ModuleManifest;
