import type { ModuleManifest } from '../types.ts';

// TODO: İleride eklenecek: profil, veri setlerim, kalite/temizlik eşiği kanıtı ve ücretsiz/ücretli listeleme.
export default {
  id: 'marketplace',
  category: 'market',
  icon: '👤',
  slots: ['profile', 'my-datasets', 'quality-gate', 'listing'],
} satisfies ModuleManifest;
