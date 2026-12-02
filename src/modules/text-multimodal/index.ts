import type { ModuleManifest } from '../types.ts';

// Hazır: nlp (NER span + yönlü ilişki editörü, 1. aşama), vlm-agent (VLM ve ajan verisi editörü, 1. aşama), time-series (zaman serisi ve sensör etiketleme, 1. aşama), preference (tercih ve RLHF/DPO karşılaştırma editörü, 1. aşama).
export default {
  id: 'text-multimodal',
  category: 'labeling',
  icon: '📝',
  slots: ['nlp', 'vlm-agent', 'time-series', 'preference'],
} satisfies ModuleManifest;
