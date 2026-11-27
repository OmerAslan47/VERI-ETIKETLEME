// Source dictionary. The other locales are typed against `Dict`, so a missing or extra key fails the build.
// Module texts follow the registry: module.<id>.title / .desc / .slot.<slot> (checked by i18n.test.ts).
const tr = {
  'app.name': 'Veri Etiketleme',
  'nav.label': 'Modüller',
  'lang.label': 'Dil',
  'theme.toDark': 'Koyu temaya geç',
  'theme.toLight': 'Açık temaya geç',
  'placeholder.badge': 'Henüz uygulanmadı',
  'placeholder.planned': 'Planlanan özellikler',
  'placeholder.later': 'İleride',

  'category.labeling': 'Etiketleme',
  'category.local': 'Yerel araçlar',
  'category.routing': 'Yönlendirme',
  'category.market': 'Profil ve pazar',

  'module.image-2d.title': '2B görüntü',
  'module.image-2d.desc': 'Görüntülerde sınıflandırma, kutu, poligon, bölütleme ve kilit nokta etiketleme.',
  'module.image-2d.slot.classification': 'Görüntü sınıflandırma',
  'module.image-2d.slot.bbox': 'Sınırlayıcı kutu',
  'module.image-2d.slot.polygon': 'Poligon ve örnek bölütleme',
  'module.image-2d.slot.semantic': 'Semantik bölütleme',
  'module.image-2d.slot.keypoint': 'Nokta ve kilit nokta',
  'module.image-2d.slot.obb': 'Yönlendirilmiş kutu (OBB)',

  'module.audio.title': 'Ses',
  'module.audio.desc': 'Konuşma ve ses kayıtlarında transkripsiyon, konuşmacı ve olay etiketleme.',
  'module.audio.slot.transcription': 'Transkripsiyon (ASR)',
  'module.audio.slot.diarization': 'Konuşmacı ayırma ve kimliği',
  'module.audio.slot.sound-event': 'Ses olayı algılama',
  'module.audio.slot.acoustic-scene': 'Akustik sahne sınıflandırma',
  'module.audio.slot.paralinguistic': 'Tonlama, duygu ve paralinguistik',

  'module.pointcloud-3d.title': '3B ve nokta bulutu',
  'module.pointcloud-3d.desc': 'Nokta bulutu ve 3B modellerde kutu, bölütleme ve yüzey etiketleme.',
  'module.pointcloud-3d.slot.bbox-3d': '3B sınırlayıcı kutu',
  'module.pointcloud-3d.slot.segmentation-3d': '3B nokta bulutu bölütleme',
  'module.pointcloud-3d.slot.mesh': '3B mesh ve yüzey etiketleme',

  'module.video.title': 'Video',
  'module.video.desc': 'Videolarda zamansal olay, nesne takibi ve uzay-zamansal etiketleme.',
  'module.video.slot.temporal-action': 'Zamansal aksiyon ve olay',
  'module.video.slot.object-tracking': 'Nesne takibi (track ID)',
  'module.video.slot.spatiotemporal': 'Uzay-zamansal etiketleme',

  'module.text-multimodal.title': 'Metin ve çok kipli',
  'module.text-multimodal.desc': 'Metin, görsel-dil (VLM), zaman serisi ve tercih verisi etiketleme.',
  'module.text-multimodal.slot.nlp': 'NLP: varlık (NER) ve ilişki',
  'module.text-multimodal.slot.vlm-agent': 'VLM ve ajan verisi',
  'module.text-multimodal.slot.time-series': 'Zaman serisi ve sensör',
  'module.text-multimodal.slot.preference': 'Tercih ve RLHF',

  'module.data-prep.title': 'Veri hazırlama',
  'module.data-prep.desc': 'Ücretsiz yerel araçlarla kare ve parça hazırlama, format ve şema dönüştürme.',
  'module.data-prep.slot.frame-extract': 'Videodan kare ayırma',
  'module.data-prep.slot.audio-cut': 'Ses kesme ve hazırlama',
  'module.data-prep.slot.format-3d': '3B format hazırlama',
  'module.data-prep.slot.prelabel-hooks': 'Otomatik ön-etiketleme kancaları',
  'module.data-prep.slot.format-convert': 'YOLO, COCO ve şema dönüştürme',
  'module.data-prep.slot.class-map': 'Sınıf eşleştirme',

  'module.quality.title': 'Temizlik ve kalite',
  'module.quality.desc': 'Kopya, sızıntı, tutarlılık ve sınıf dengesi denetimi; başarı ve temizlik eşiği.',
  'module.quality.slot.duplicates': 'Kopya ve benzer kayıt tespiti',
  'module.quality.slot.split-leakage': 'train/val sızıntı kontrolü',
  'module.quality.slot.label-consistency': 'Etiket tutarlılığı',
  'module.quality.slot.class-balance': 'Sınıf dengesizliği',
  'module.quality.slot.threshold': 'Başarı ve temizlik eşiği',

  'module.versioning.title': 'Sürüm ve durum',
  'module.versioning.desc': 'Taslak, incelendi ve onaylı durumu, sürüm geçmişi ve kesintiye dayanıklı yerel kayıt.',
  'module.versioning.slot.review-status': 'Taslak, incelendi, onaylı',
  'module.versioning.slot.history': 'Sürüm geçmişi',
  'module.versioning.slot.local-save': 'Kesintiye dayanıklı yerel kayıt',

  'module.routing.title': 'Yönlendirme ajanı',
  'module.routing.desc': 'Her etiketleme türü için veriye ve etiketlere bakarak model önerir; model eğitmez.',
  'module.routing.slot.image-2d': 'Görüntü ajanı',
  'module.routing.slot.audio': 'Ses ajanı',
  'module.routing.slot.pointcloud-3d': '3B ajanı',
  'module.routing.slot.video': 'Video ajanı',
  'module.routing.slot.text-multimodal': 'Metin ve diğerleri ajanı',

  'module.marketplace.title': 'Profil ve veri seti pazarı',
  'module.marketplace.desc': 'GitHub benzeri profil; eşiği geçen veri setlerini ücretsiz ya da ücretli paylaşma.',
  'module.marketplace.slot.profile': 'Profil',
  'module.marketplace.slot.my-datasets': 'Veri setlerim',
  'module.marketplace.slot.quality-gate': 'Kalite eşiği kanıtı',
  'module.marketplace.slot.listing': 'Ücretsiz ve ücretli listeleme',
};

export default tr;
export type Dict = Record<keyof typeof tr, string>;
