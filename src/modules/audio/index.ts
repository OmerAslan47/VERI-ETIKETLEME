import type { ModuleManifest } from '../types.ts';

// TODO: İleride eklenecek: ses etiketleme ekranı ve slot araçları.
export default {
  id: 'audio',
  category: 'labeling',
  icon: '🎧',
  slots: ['transcription', 'diarization', 'sound-event', 'acoustic-scene', 'paralinguistic'],
} satisfies ModuleManifest;
