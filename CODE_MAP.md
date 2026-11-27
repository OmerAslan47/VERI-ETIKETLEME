# CODE_MAP: VERI-ETIKETLEME

Projede yön bulmanın tek giriş noktası. Önce bunu oku, sonra yalnızca işine yarayan dosyayı aç.
Dosya, modül, kayıt girdisi veya dil anahtarı değiştiren her iş bu dosyayı aynı değişiklikte günceller.

## Proje
Veri etiketleme için eklenti tabanlı masaüstü uygulama kabuğu: Electron 45 + Vite 8 + React 19 + TypeScript 7.
7 dil (Arapça sağdan sola), açık ve koyu tema. Modüllerin içi bilinçli olarak boş (kurallar: `AGENTS.md`).

## Nasıl çalışır
1. `electron/main.js` pencereyi açar; `dist/index.html` (geliştirmede Vite sunucusu) yüklenir.
2. `src/main.tsx` kayıtlı (yoksa varsayılan) dil ve temayı React'ten önce uygular (`src/prefs.ts`), sonra React'i başlatır. `src/styles.css` temayı ve yerleşimi verir.
3. `src/App.tsx` kenar çubuğunu `MODULES` listesinden, `CATEGORIES` sırasıyla gruplayarak çizer.
4. Açık modül adres çubuğundaki `#/<id>` parçasından gelir. Ekran: `SCREENS[id]` varsa o, yoksa ortak `Placeholder`.
5. Metinler `t(anahtar)` ile `LOCALES[dil]` sözlüğünden gelir. Dil değişince `<html lang dir>` ve pencere başlığı güncellenir.

## Komutlar
| Komut | Ne yapar |
|---|---|
| `npm run dev` | Vite geliştirme sunucusunu açar ve masaüstü penceresini ona bağlar. Pencere kapanınca sunucu da kapanır. |
| `npm run build` | Ön yüz ve Node tarafı tip kontrolü, ardından `dist/` üretimi. |
| `npm start` | Derlenmiş `dist/` ile masaüstü uygulamasını açar (önce `npm run build`). |
| `npm test` | Kayıt ve dil testleri (Node'un yerleşik test koşucusu, ek paket yok). |

## Dosya haritası
| Yol | Sorumluluk |
|---|---|
| `electron/main.js` | Masaüstü penceresi (Electron ana süreç). En küçük boyut 800×560; pencere çizilince görünür. Electron'un İngilizce menü çubuğu gizli, kısayolları menüde tanımlı kalır. Yeni pencere açmayı ve uygulama dışındaki adrese yönlenmeyi engeller. |
| `vite.config.ts` | Vite ayarı: React eklentisi; `npm run dev` sırasında pencereyi açan `electron-dev` eklentisi (pencere kapanınca Vite, Vite kapanınca pencere kapanır; yapılandırma yeniden yüklenince ikinci pencere açmaz); yalnızca üretim derlemesine CSP ekleyen `csp` eklentisi. |
| `index.html` | Ön yüzün HTML kabuğu (`#root`). |
| `src/main.tsx` | Giriş noktası: dil ve temayı ilk React çiziminden önce uygular, `styles.css` dosyasını yükler, `App`'i başlatır. |
| `src/prefs.ts` | Dil ve tema tercihleri: başlangıç değeri (kayıtlı ya da Türkçe/sistem teması), `<html lang dir>`, pencere başlığı ve `data-theme` uygulaması. |
| `src/App.tsx` | Kabuk: kenar çubuğu menüsü, dil seçici, tema düğmesi, `#/<id>` ile modül geçişi. Dil ve tema yalnızca kullanıcı seçince kaydedilir (`localStorage`). |
| `src/Placeholder.tsx` | Gerçek ekranı olmayan her modülün ortak ekranı: "Henüz uygulanmadı" rozeti, başlık, açıklama, planlanan slotlar. |
| `src/screens.ts` | Gerçek modül ekranlarının kayıt noktası (`SCREENS`, şu an boş). Manifestlerde değil burada durur, çünkü Node testleri ve `tsconfig.node.json` manifestleri okur ve `.tsx` derleyemez. |
| `src/styles.css` | Tasarım değişkenleri (`light-dark(açık, koyu)`), yazı sistemine göre fontlar, yön bağımsız (mantıksal) CSS ile yerleşim. |
| `src/i18n/index.ts` | `LANGS` (7 dil, yerel adları ve yönü), `LOCALES`, `Key`, `Translate`, `isLang`, `moduleKey`. |
| `src/i18n/locales/tr.ts` | Kaynak sözlük ve `Dict` tipi. |
| `src/i18n/locales/{en,zh,ru,hi,de,ar}.ts` | Diğer 6 dil; `satisfies Dict` ile eksik ya da fazla anahtar derlemeyi kırar. |
| `src/i18n/i18n.test.ts` | 7 dil ve yalnızca `ar` RTL; her sözlük `tr` ile aynı anahtarlara sahip ve boş değer yok; kategori/modül anahtarları kayıtla birebir aynı (eksik de yok, artık da yok). |
| `src/modules/types.ts` | Modül sözleşmesi: `ModuleManifest`, `CATEGORIES`. |
| `src/modules/registry.ts` | Tüm modül slotlarının listesi (`MODULES`). Menü sırası dizi sırasıdır. |
| `src/modules/registry.test.ts` | Kayıt kuralları: benzersiz kebab-case id ve slotlar, her `src/modules/` klasörü kendi id'siyle kayıtlı, her kategoride en az bir modül, `routing` her etiketleme modülü için aynı sırada bir ajan slotu taşır. |
| `src/modules/<id>/index.ts` | Bir modül slotunun manifesti (aşağıdaki tablo). |
| `src/modules/routing/agent.ts` | Yönlendirme ajanı sözleşmesi (yalnızca tipler): `LabelSummary` girdi, `Suggestion` çıktı, `RoutingAgent`. |
| `tsconfig.json` | Ön yüz tip kontrolü (`src`, DOM, `vite/client`). Node tipleri kapalı: ön yüz Node API'si kullanırsa derleme hata verir. |
| `tsconfig.node.json` | Node tarafı tip kontrolü: `vite.config.ts`, `electron/`, `src/**/*.test.ts` ve testlerin içe aktardığı dosyalar. |
| `package.json`, `.gitignore` | Komutlar ve bağımlılıklar; git dışı bırakılanlar (`node_modules/`, `dist/`). |
| `AGENTS.md`, `CLAUDE.md` | Claude ve agy için proje kuralları. `CLAUDE.md` yalnızca `AGENTS.md` dosyasını içe aktarır. |
| `.agents/skills/` | Ajan skill'leri: `add-module`, `add-i18n-key`. |

## Modül kayıt mekanizması
- Her modül `src/modules/<id>/index.ts` içinde bir `ModuleManifest` dışa aktarır: `id` (benzersiz kebab-case, dil anahtarı öneki `module.<id>.*`), `category`, `icon`, `slots` (ileride doldurulacak alt özelliklerin id'leri).
- Kategoriler (`CATEGORIES`, menü grubu sırası): `labeling` etiketleme, `local` yerel araçlar, `routing` yönlendirme ajanı, `market` profil ve pazar.
- Kayıt: `src/modules/registry.ts` içindeki `MODULES` dizisine bir import ve bir girdi. Klasör adı id ile aynı olmalı. Adımlar: `.agents/skills/add-module/SKILL.md`.
- Yeni bir etiketleme modülü, id'sini `routing` slotlarına `MODULES` ile aynı sırada ekler.
- Gerçek ekran: `src/modules/<id>/Screen.tsx` yazılır ve `src/screens.ts` içindeki `SCREENS` nesnesine tek satırla bağlanır (`ScreenProps`: `{ t }`). Manifest ekranı içe aktarmaz.
- Bu kuralları `npm test` zorunlu kılar.

## Modül slotları (hepsi boş, ortak yer tutucu ekranla)
| id | Kategori | Ne için | Slotlar |
|---|---|---|---|
| `image-2d` | labeling | 2B görüntü etiketleme | classification, bbox, polygon, semantic, keypoint, obb |
| `audio` | labeling | Ses etiketleme | transcription, diarization, sound-event, acoustic-scene, paralinguistic |
| `pointcloud-3d` | labeling | 3B ve nokta bulutu etiketleme | bbox-3d, segmentation-3d, mesh |
| `video` | labeling | Video etiketleme | temporal-action, object-tracking, spatiotemporal |
| `text-multimodal` | labeling | Metin, çok kipli (VLM) ve diğer türler | nlp, vlm-agent, time-series, preference |
| `data-prep` | local | Veri hazırlama, format/şema dönüştürme | frame-extract, audio-cut, format-3d, prelabel-hooks, format-convert, class-map |
| `quality` | local | Temizlik, benzerlik ve kalite denetimi | duplicates, split-leakage, label-consistency, class-balance, threshold |
| `versioning` | local | Sürüm, durum ve yerel kayıt takibi | review-status, history, local-save |
| `routing` | routing | Modaliteye göre yönlendirme/destek ajanı (model eğitmez) | image-2d, audio, pointcloud-3d, video, text-multimodal |
| `marketplace` | market | Profil ve kalite onaylı veri seti pazarı | profile, my-datasets, quality-gate, listing |

## Dil dosyaları (i18n)
- Diller: `tr` (kaynak, varsayılan), `en`, `zh`, `ru`, `hi`, `de`, `ar`. Seçicide her dil kendi adıyla görünür.
- Anahtarlar: `app.*`, `nav.*`, `lang.*`, `theme.*`, `placeholder.*`, `category.<kategori>`, `module.<id>.title`, `module.<id>.desc`, `module.<id>.slot.<slot>`. `module.*` adları kayda aittir (test fazlasını reddeder); gerçek bir ekranın metinleri `screen.<id>.<ad>` kullanır.
- Yeni metin: önce `tr.ts`, sonra diğer 6 dil (skill: `add-i18n-key`). Bileşen içine metin yazılmaz; `t('anahtar')` kullanılır.
- `ar` seçilince `<html dir="rtl">`: yerleşim aynalanır, menü sağa geçer. CSS'te sol/sağ yerine mantıksal özellikler (`margin-inline`, `border-inline-end`) kullanılır.
- Fontlar sistemden: Latin ve Kiril için Segoe UI (başlıklarda Georgia), Çince için Microsoft YaHei UI, Hintçe için Nirmala UI, Arapça için Segoe UI/Tahoma; bu üç dilde başlıklar da aynı fontu kullanır. macOS ve Linux için Noto yedekleri. İnternetten font indirilmez.

## Tema
- Değişkenler `src/styles.css` içinde `light-dark(açık, koyu)` olarak: `--bg`, `--sidebar`, `--surface`, `--border`, `--control-border`, `--text`, `--muted`, `--accent`, `--accent-soft`, `--hover`.
- `<html data-theme>` yokken renkler sistem temasını izler, böylece betik çalışmadan önceki ilk kare de doğru renkte olur. Açılışta `prefs.ts` kayıtlı temayı, kayıt yoksa o anki sistem temasını uygular; düğmeyle seçilen tema kaydedilir.
- Metin kontrastı iki temada da en az 4.5:1, kontrol kenarlıkları en az 3:1.
- Bilinen sınır: sistem temasının tersi kayıtlıysa açılıştaki ilk boş kare sistem renginde çizilir (ölçüldü). Tamamen kapatmak için `<head>` içinde çizimi bekleten bir başlangıç betiği gerekir; eklenmedi.

## İleride nereye ne eklenecek
- **Bir modülün gerçek ekranı:** `src/modules/<id>/Screen.tsx` + `src/screens.ts` içine bir satır + yeni metinler 7 dile. Kodlanan slot, manifestteki TODO notundan düşülür.
- **2B görüntü, ses, 3B, video:** etiketleme araçları modülün `Screen.tsx` dosyasına ve gerekirse aynı klasöre gelir. Lisansı doğrulanmış aday kütüphaneler: Annotorious (BSD-3, 2B), wavesurfer.js (BSD-3, ses), three (MIT, 3B). Henüz kurulu değiller.
- **Yerel araçlar (`data-prep`, `quality`, `versioning`):** ağır işler (kare ayırma, ses kesme, kopya tespiti) Electron ana süreç tarafında ffmpeg 9 ve Python 3.12 ile çalışacak (ikisi de bu makinede kurulu). Ön yüzle köprü (preload + IPC) ilk gerçek ihtiyaçta eklenecek; şu an yok.
- **Yönlendirme ajanı:** her etiketleme modülü için `src/modules/routing/agent.ts` sözleşmesini uygulayan bir ajan (örneğin `src/modules/routing/agents/<id>.ts`) ve öneri paneli. Ajan yalnızca öneri verir, model eğitmez.
- **Profil ve pazar:** profil, listeleme ve ücretli paylaşım bir sunucu gerektirir. Bu yerel uygulamada sunucu yok; ekran ve sunucu bağlantısı ileride eklenecek.
- **İzin istekleri (kamera, mikrofon vb.):** yalnızca uygulamanın kendi yerel içeriği yüklendiği için şimdilik ayrı bir işleyici yok. Bir modül ilk izin istediğinde `setPermissionRequestHandler` ile izin listesi eklenecek.
- **Kurulum dosyası (.exe):** henüz yok. Eklenirken `VITE_DEV_SERVER_URL` yalnızca paketlenmemiş uygulamada (`!app.isPackaged`) okunmalı.

## Adım durumu
- [x] Adım 1: klasör yapısı, modül kayıt mekanizması, 10 modül slotu, bu harita.
- [x] Adım 2: 7 dil sözlüğü, `ar` için RTL, yazı sistemine göre fontlar, dil seçici.
- [x] Adım 3: kenar çubuğu menüsü, ortak yer tutucu ekran, gerçek ekran kayıt noktası, yönlendirme ajanı sözleşmesi, açık/koyu tema.
- [x] Adım 4: bu harita ve teslim özeti.
