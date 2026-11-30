import type { ModuleManifest } from '../types.ts';

// Screen: Screen.tsx (timeline editor; files and IPC in electron/audio-labels*.js). Models connect through the
// pre-labeling hook; no model ships with the app.
export default {
  id: 'audio',
  category: 'labeling',
  icon: '🎧',
  slots: ['transcription', 'diarization', 'sound-event', 'acoustic-scene', 'paralinguistic'],
} satisfies ModuleManifest;
