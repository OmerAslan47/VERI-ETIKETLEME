import type { ModuleManifest } from '../types.ts';

// Hazır: frame-extract (FramesTool.tsx, electron/frames.js), audio-cut (AudioTool.tsx, electron/audio.js),
//   format-convert (ConvertTool.tsx, electron/convert.js), format-3d 1. aşama: sürüş karesi nokta bulutları
//   (Format3dTool.tsx, electron/pointcloud.js), class-map 1. aşama: tek veri seti sınıf eşleştirme
//   (ClassMapTool.tsx, electron/class-map.js), prelabel-hooks 1. aşama: HTTP ve stdio ön-etiketleme kancaları
//   (PrelabelTool.tsx, electron/prelabel.js).
// TODO: İleride eklenecek: format-3d'nin sonraki aşamaları (3B kutular, SemanticKITTI, LAS/LAZ, mesh),
//   class-map 2. aşama (çoklu veri seti birleştirme), prelabel-hooks 2. aşama (görüntü inceleme ekranında ön-etiket onayı).
export default {
  id: 'data-prep',
  category: 'local',
  icon: '🛠️',
  slots: ['frame-extract', 'audio-cut', 'format-3d', 'prelabel-hooks', 'format-convert', 'class-map'],
} satisfies ModuleManifest;
