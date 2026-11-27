import type { ModuleManifest } from '../types.ts';

// TODO: İleride eklenecek: metin, çok kipli (VLM) ve diğer etiketleme türlerinin ekranı ve slot araçları.
export default {
  id: 'text-multimodal',
  category: 'labeling',
  icon: '📝',
  slots: ['nlp', 'vlm-agent', 'time-series', 'preference'],
} satisfies ModuleManifest;
