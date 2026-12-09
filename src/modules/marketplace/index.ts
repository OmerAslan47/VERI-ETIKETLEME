import type { ModuleManifest } from '../types.ts';

// Hazır: feed (akış), profile (yerel profil) ve my-datasets (projelerim; yalnız bu bilgisayarda).
// TODO: İleride eklenecek: kalite/temizlik eşiği kanıtı ve ücretsiz/ücretli listeleme (sunucu gerekir).
export default {
  id: 'marketplace',
  category: 'market',
  icon: '👤',
  slots: ['feed', 'profile', 'my-datasets', 'quality-gate', 'listing'],
} satisfies ModuleManifest;
