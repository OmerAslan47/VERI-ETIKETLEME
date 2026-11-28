# CODE_MAP: VERI-ETIKETLEME

Projede yön bulmanın tek giriş noktası. Önce bunu oku, sonra yalnızca işine yarayan dosyayı aç.
Dosya, modül, kayıt girdisi veya dil anahtarı değiştiren her iş bu dosyayı aynı değişiklikte günceller.

## Proje
Veri etiketleme için eklenti tabanlı masaüstü uygulama: Electron 45 + Vite 8 + React 19 + TypeScript 7.
7 dil (Arapça sağdan sola), açık ve koyu tema. Çalışan özellikler: videodan kare ayırma, ses kesme/hazırlama ve YOLO ↔ COCO dönüştürme (`data-prep`). Diğer modüller bilinçli olarak boş (kurallar: `AGENTS.md`).

## Nasıl çalışır
1. `electron/main.js` pencereyi açar; `dist/index.html` (geliştirmede Vite sunucusu) yüklenir.
2. `src/main.tsx` kayıtlı (yoksa varsayılan) dil ve temayı React'ten önce uygular (`src/prefs.ts`), sonra React'i başlatır. `src/styles.css` temayı ve yerleşimi verir.
3. `src/App.tsx` kenar çubuğunu `MODULES` listesinden, `CATEGORIES` sırasıyla gruplayarak çizer.
4. Açık modül adres çubuğundaki `#/<id>` parçasından gelir. Ekran: `SCREENS[id]` varsa o, yoksa ortak `Placeholder`.
5. Metinler `t(anahtar)` ile `LOCALES[dil]` sözlüğünden gelir. Dil değişince `<html lang dir>` ve pencere başlığı güncellenir.
6. Dosya ve süreç işleri (ffmpeg) ana süreçte çalışır. Ekran onlara yalnızca `window.bridge` köprüsüyle ulaşır (`electron/preload.cjs`, tipleri `src/bridge.ts`).

## Komutlar
| Komut | Ne yapar |
|---|---|
| `npm run dev` | Vite geliştirme sunucusunu açar ve masaüstü penceresini ona bağlar. Pencere kapanınca sunucu da kapanır. |
| `npm run build` | Ön yüz ve Node tarafı tip kontrolü, ardından `dist/` üretimi. |
| `npm start` | Derlenmiş `dist/` ile masaüstü uygulamasını açar (önce `npm run build`). |
| `npm test` | Kayıt, dil, öneri kuralı ve gerçek ffmpeg ile kare ayırma, ses kesme ve biçim dönüştürme testleri (Node'un yerleşik test koşucusu). ffmpeg yoksa ffmpeg testleri atlanır ve "skipped" olarak raporlanır. |
| `npm run pack` | Derleyip paketler: `release/win-unpacked/veri-etiketleme.exe` (kurulum dosyası değil, `electron-builder --dir`). Electron `node_modules/electron/dist`'ten kopyalanır (indirme yok); exe simgesi ve sürüm bilgisi düzenlenmez, imza yok (`signAndEditExecutable: false`). Kod `app.asar` içinde; dönüştürme iş parçacığı oradan çalışır (paketli uygulamada uçtan uca denendi). ffmpeg pakete girmez: geliştirmedeki gibi PATH ya da `FFMPEG_DIR`. |

## Dosya haritası
| Yol | Sorumluluk |
|---|---|
| `electron/main.js` | Masaüstü penceresi (Electron ana süreç). Köprüyü (`preload.cjs`) yükler ve kare ayırma IPC'sini kaydeder. En küçük boyut 800×560; pencere çizilince görünür. Electron'un İngilizce menü çubuğu gizli, kısayolları menüde tanımlı kalır. Yeni pencere açmayı ve uygulama dışındaki adrese yönlenmeyi engeller. Paketli uygulama `VITE_DEV_SERVER_URL`'yi yok sayar, yalnız kendi `dist/index.html`'ini açar. |
| `electron/preload.cjs` | Köprü: `window.bridge` (kare ayırma, ses kesme ve biçim dönüştürme çağrıları). Ekran dosya yolu göndermez. |
| `electron/ffmpeg.js` | ffmpeg/ffprobe başlatma (`start`), `FFMPEG_DIR` desteği ve eksik ikili dosyada `FFMPEG_NOT_FOUND`; kare ve ses modüllerinin ortak kodu. |
| `electron/audio.js` | Ses işleri (Electron'suz, Node testli): `probeAudio`, `fixedSegments`, `detectSilences` (ffmpeg silencedetect), `soundSegments`, `exportSegments` (16-bit PCM WAV + `manifest.jsonl`). |
| `electron/convert.js` | Biçim dönüştürme (Electron'suz, Node testli): ara veri seti, `readCoco`, `readYolo`, `writeYolo`, `writeCoco`, `parseNames`/`readClassNames` (data.yaml, classes.txt), `imageSize` (PNG/JPEG başlığı + EXIF yönü, diğerleri ffprobe), uyarı sayaçları (`WARNINGS`). |
| `electron/convert-ipc.js` | Dönüştürme IPC'si: kaynak ve kayıt yeri diyalogları, okuma ve yazmayı `convert-client.js` üzerinden iş parçacığına yaptırma (biten okumaya `keep`/`drop` deme), ilerleme (`convert:progress`) ve durdurma (`convert:cancel`), çıktı klasörünü açma; başarısız ya da durdurulan dönüştürmede açtığı klasörü siler. |
| `electron/convert-client.js` | İş parçacığının ana süreç tarafı (Electron'suz, Node testli): tek iş parçacığı, aynı anda tek iş; iş parçacığı bir hatayla düşerse süren iş `SOURCE_LOST` ile biter, `onLost` bir kez çalışır (kaynak boşalır, sayfa gösterdiği kaynağı bırakır), sonraki iş yeni bir iş parçacığı açar; vazgeçilen iş parçacığının geç gelen olayları yok sayılır. Bellek tükenmesinin tek bir sonucu yok (ölçüldü: 95 MB'lık COCO, daraltılmış iş parçacığı yığını): bazen yalnız iş parçacığı düşer (`ERR_WORKER_OUT_OF_MEMORY` → `SOURCE_LOST`, uygulama kalır), bazen V8 bütün süreci kapatır. Electron'un varsayılan yığını 4192 MB; 95 MB'lık dosya 384–512 MB arası istedi (~5 kat), yani dize sınırına (~512 MB) sığan bir dosya ~2,6 GB ile bu sınırın altında kalır. |
| `electron/convert-client.test.js` | Düşen iş parçacığı: işi bir kez `SOURCE_LOST` ile biter, geç gelen `exit` olayı yeni iş parçacığına dokunmaz (bu koruma olmadan test düşer). |
| `electron/fixtures/crash-worker.js` | `convert-client.test.js` için yerine geçen iş parçacığı: istenince yakalanmamış hatayla düşer. |
| `scripts/verify-readers.py` | Gerçek okuyucu kontrolü (`npm test` dışında, elle çalıştırılır): pycocotools COCOeval (AP 1.0), Ultralytics `convert_coco` ile satır satır karşılaştırma ve Ultralytics veri yükleyicisi; Türkçe dosya ve sınıf adları kod sayfası hatalarını yakalar. Nesne sayısı ve sınıf sırası girdiyle karşılaştırılır (boş çıktı geçemez); Ultralytics günlüğünde uyarı ya da hata düzeyi ve atlanan dosya satırları hata sayılır. Geçici klasör hata olsa da silinir (`--keep` hariç). Kurulum ve kullanım dosyanın başında; çıkış kodu 0 = her kontrol geçti. |
| `scripts/verify-readers-run.mjs` | `verify-readers.py` için uygulamanın dönüştürücüsünü çalıştıran yardımcı. |
| `scripts/requirements-verify.txt` | Yalnız `verify-readers.py` için Python paketleri (sabit sürümler; ~250 MB, uygulama ve `npm test` istemez). |
| `electron/convert-worker.js` | Dönüştürme iş parçacığı (worker thread, Electron'suz): okuma ve yazma ana süreç dışında burada çalışır, veri seti iki iş arasında burada kalır (ana sürece kopyalanmaz). Biten okuma, ana süreç `keep` ya da `drop` diyene kadar aday olarak bekler: `JSON.parse` sürerken basılan durdurma iş parçacığına zamanında ulaşamaz, durdurmayı gören ana süreç karar verir. Mesajlar: `read` / `keep` / `drop` / `write` / `cancel` → `progress` / `done` / `error`. |
| `electron/convert-worker.test.js` | İş parçacığı testleri: veri seti işler arasında kalır, yalnızca `keep` denen okuma onu değiştirir (`drop` ve başarısız okuma değiştirmez), aynı anda tek iş, durdurma okumanın ortasında ulaşır, 30 MB'lık COCO çağıran iş parçacığını 150 ms'den uzun tutmaz (iş parçacığı olmadan aynı dosya 485 ms tutuyordu). |
| `electron/fixtures/data-yaml.json` | PyYAML 6 ile bir kez üretilmiş 186 data.yaml metni (yaml.dump, allow_unicode, kaydırılmış akış listesi, Ultralytics safe_dump, Roboflow repr listesi) ve her biri için yaml.safe_load'un okuduğu adlar; `convert.test.js` kullanır. |
| `electron/convert.test.js` | ffmpeg ile üretilen gerçek görüntülerle ve uç durumlu bir COCO dosyasıyla testler: sınıf eşleme, her uyarı türü, klasör dışına yazmama, aynı adlı etiketler, görüntü boyutu ve EXIF, data.yaml biçimleri (PyYAML/Ultralytics yazımları, kaçışlı adların gidiş-dönüşü), bozuk COCO girdileri, bölümlü YOLO düzeni, JPEG/PNG başlık uç durumları, poligon kipi, Windows'ta geçersiz adlar, COCO → YOLO → COCO gidiş-dönüşü, PyYAML derlemi, iki yönde rastgele (tohumlu) gidiş-dönüş, OBB/poz/güven skorlu satırlar, ilerleme ve durdurma, arka plan görüntüleri, Türkçe adlar ve NTFS büyük/küçük harf kuralı. |
| `electron/audio-ipc.js` | Ses IPC'si: dosya/klasör seçme, parça planı (`audio:plan`), dışa aktarma, durdurma, çıktı klasörünü açma; ekrandan gelen ayarları doğrular. |
| `electron/audio.test.js` | Gerçek ffmpeg ile üretilen sesle testler: sabit ve sessizlik planı, 16 kHz mono parçaların süresi, manifest, parçalar arasında durdurma, hata kodları. |
| `electron/frames-ipc.js` | Kare ayırma IPC'si: dosya/klasör seçme pencereleri, seçili video ve kayıt yerini ana süreçte tutar, ekrandan gelen sayıyı ve biçimi doğrular, iş sürerken yeni seçimi reddeder, ilerlemeyi gönderir, durdurur, hiç kare yazılmazsa açtığı klasörü siler, çıktı klasörünü açar. |
| `electron/frames.js` | ffmpeg/ffprobe işleri (Electron'suz, Node ile test edilir): `probeVideo`, `selectFilter`, `createUniqueDir`, `extractFrames`. |
| `electron/frames.test.js` | Gerçek ffmpeg ile üretilen videolarla testler: bilgi okuma, tam N kare, PNG, adında `%` olan klasör, klasörün yeniden kullanılmaması, durdurmada eksiksiz dosyalar, başlamadan iptal, çözülemeyen karelerde eksik yazım, hata kodları. |
| `vite.config.ts` | Vite ayarı: React eklentisi; `npm run dev` sırasında pencereyi açan `electron-dev` eklentisi (pencere kapanınca Vite, Vite kapanınca pencere kapanır; yapılandırma yeniden yüklenince ikinci pencere açmaz); yalnızca üretim derlemesine CSP ekleyen `csp` eklentisi. |
| `index.html` | Ön yüzün HTML kabuğu (`#root`). |
| `src/main.tsx` | Giriş noktası: dil ve temayı ilk React çiziminden önce uygular, `styles.css` dosyasını yükler, `App`'i başlatır. |
| `src/prefs.ts` | Dil ve tema tercihleri: başlangıç değeri (kayıtlı ya da Türkçe/sistem teması), `<html lang dir>`, pencere başlığı ve `data-theme` uygulaması. |
| `src/App.tsx` | Kabuk: kenar çubuğu menüsü, dil seçici, tema düğmesi, `#/<id>` ile modül geçişi. Dil ve tema yalnızca kullanıcı seçince kaydedilir (`localStorage`). |
| `src/Placeholder.tsx` | `ModuleHeader` (başlık, açıklama), `PlannedSlots` (henüz kodu olmayan slotlar; `ready` ile hazır olanlar çıkarılır) ve gerçek ekranı olmayan modüllerin ortak ekranı ("Henüz uygulanmadı" rozetiyle). |
| `src/screens.ts` | Gerçek modül ekranlarının kayıt noktası (`SCREENS`; şu an `data-prep`). `ScreenProps`: `{ t, lang }`. Manifestlerde değil burada durur, çünkü Node testleri ve `tsconfig.node.json` manifestleri okur ve `.tsx` derleyemez. |
| `src/bridge.ts` | `window.bridge` için tipler (`VideoInfo`, `ExtractionResult`, `Bridge`). |
| `src/styles.css` | Tasarım değişkenleri (`light-dark(açık, koyu)`), yazı sistemine göre fontlar, yön bağımsız (mantıksal) CSS ile yerleşim, araç kartı (`.tool`) stilleri. |
| `src/i18n/index.ts` | `LANGS` (7 dil, yerel adları ve yönü), `LOCALES`, `Key`, `Translate`, `isLang`, `fill` (`{ad}` yer tutucuları), `moduleKey`. |
| `src/i18n/locales/tr.ts` | Kaynak sözlük ve `Dict` tipi. |
| `src/i18n/locales/{en,zh,ru,hi,de,ar}.ts` | Diğer 6 dil; `satisfies Dict` ile eksik ya da fazla anahtar derlemeyi kırar. |
| `src/i18n/i18n.test.ts` | 7 dil ve yalnızca `ar` RTL; her sözlük `tr` ile aynı anahtarlara sahip, boş değer yok; her çeviri `tr` ile aynı `{yer tutucuları}` taşır; kategori/modül anahtarları kayıtla birebir aynı. |
| `src/modules/types.ts` | Modül sözleşmesi: `ModuleManifest`, `CATEGORIES`. |
| `src/modules/registry.ts` | Tüm modül slotlarının listesi (`MODULES`). Menü sırası dizi sırasıdır. |
| `src/modules/registry.test.ts` | Kayıt kuralları: benzersiz kebab-case id ve slotlar, her `src/modules/` klasörü kendi id'siyle kayıtlı, her kategoride en az bir modül, `routing` her etiketleme modülü için aynı sırada bir ajan slotu taşır. |
| `src/modules/<id>/index.ts` | Bir modül slotunun manifesti (aşağıdaki tablo). |
| `src/modules/data-prep/Screen.tsx` | Veri hazırlama sayfası: başlık, `FramesTool`, `AudioTool`, `ConvertTool` ve kalan planlı slotlar. |
| `src/modules/data-prep/ConvertTool.tsx` | YOLO ↔ COCO dönüştürme aracı: yön, kaynak özeti, uyarı listesi, poligon seçeneği, ilerleme çubuğu ve durdurma, sonuç. |
| `src/modules/data-prep/FramesTool.tsx` | Videodan kare ayırma aracı. Durumu bileşen dışında tutulur; iş sürerken başka modüle geçip dönmek hiçbir şey kaybettirmez. |
| `src/modules/data-prep/AudioTool.tsx` | Ses kesme ve hazırlama aracı (aynı durum kalıbı, tek başlat/durdur düğmesi). |
| `src/modules/data-prep/suggest.ts` | Süreye göre kare sayısı önerisi (`suggestFrames`); testi `suggest.test.ts`. |
| `src/modules/routing/agent.ts` | Yönlendirme ajanı sözleşmesi (yalnızca tipler): `LabelSummary` girdi, `Suggestion` çıktı, `RoutingAgent`. |
| `tsconfig.json` | Ön yüz tip kontrolü (`src`, DOM, `vite/client`). Node tipleri kapalı: ön yüz Node API'si kullanırsa derleme hata verir. |
| `tsconfig.node.json` | Node tarafı tip kontrolü: `vite.config.ts`, `electron/` (`.js`, `.cjs`), `src/**/*.test.ts` ve testlerin içe aktardığı dosyalar. |
| `package.json`, `.gitignore` | Komutlar, bağımlılıklar ve paketleme ayarı (`build`: çıktı `release/`; pakete `dist/` ve `electron/` girer, testler ve `electron/fixtures/` hariç; electron-builder üretim bağımlılıklarını (`react`, `react-dom`) da her zaman ekler, sayfa bunları zaten Vite paketinden kullanır); git dışı bırakılanlar (`node_modules/`, `dist/`, `release/`). |
| `AGENTS.md`, `CLAUDE.md` | Claude ve agy için proje kuralları. `CLAUDE.md` yalnızca `AGENTS.md` dosyasını içe aktarır. |
| `.agents/skills/` | Ajan skill'leri: `add-module`, `add-i18n-key`. |

## Modül kayıt mekanizması
- Her modül `src/modules/<id>/index.ts` içinde bir `ModuleManifest` dışa aktarır: `id` (benzersiz kebab-case, dil anahtarı öneki `module.<id>.*`), `category`, `icon`, `slots` (alt özelliklerin id'leri).
- Kategoriler (`CATEGORIES`, menü grubu sırası): `labeling` etiketleme, `local` yerel araçlar, `routing` yönlendirme ajanı, `market` profil ve pazar.
- Kayıt: `src/modules/registry.ts` içindeki `MODULES` dizisine bir import ve bir girdi. Klasör adı id ile aynı olmalı. Adımlar: `.agents/skills/add-module/SKILL.md`.
- Yeni bir etiketleme modülü, id'sini `routing` slotlarına `MODULES` ile aynı sırada ekler.
- Gerçek ekran: `src/modules/<id>/Screen.tsx` yazılır ve `src/screens.ts` içindeki `SCREENS` nesnesine tek satırla bağlanır. Manifest ekranı içe aktarmaz. Ekran `ModuleHeader` ve `PlannedSlots` (`ready` = hazır slotlar) ile kalan slotları göstermeye devam eder.
- Bu kuralları `npm test` zorunlu kılar.

## Modül slotları
| id | Kategori | Ne için | Slotlar | Durum |
|---|---|---|---|---|
| `image-2d` | labeling | 2B görüntü etiketleme | classification, bbox, polygon, semantic, keypoint, obb | boş |
| `audio` | labeling | Ses etiketleme | transcription, diarization, sound-event, acoustic-scene, paralinguistic | boş |
| `pointcloud-3d` | labeling | 3B ve nokta bulutu etiketleme | bbox-3d, segmentation-3d, mesh | boş |
| `video` | labeling | Video etiketleme | temporal-action, object-tracking, spatiotemporal | boş |
| `text-multimodal` | labeling | Metin, çok kipli (VLM) ve diğer türler | nlp, vlm-agent, time-series, preference | boş |
| `data-prep` | local | Veri hazırlama, format/şema dönüştürme | frame-extract, audio-cut, format-3d, prelabel-hooks, format-convert, class-map | `frame-extract`, `audio-cut` ve `format-convert` hazır, diğerleri boş |
| `quality` | local | Temizlik, benzerlik ve kalite denetimi | duplicates, split-leakage, label-consistency, class-balance, threshold | boş |
| `versioning` | local | Sürüm, durum ve yerel kayıt takibi | review-status, history, local-save | boş |
| `routing` | routing | Modaliteye göre yönlendirme/destek ajanı (model eğitmez) | image-2d, audio, pointcloud-3d, video, text-multimodal | boş |
| `marketplace` | market | Profil ve kalite onaylı veri seti pazarı | profile, my-datasets, quality-gate, listing | boş |

## Videodan kare ayırma (`data-prep` / `frame-extract`)
1. "Video seç" → yerel dosya penceresi → `probeVideo`: süre, kare hızı, çözünürlük ve tam kare sayısı (ffprobe paket sayımı).
2. Öneri (`suggestFrames`): ≤10 sn saniyede 5, ≤1 dk 2, ≤10 dk 1, daha uzun 0,5 kare; en fazla 1000 kare ve videonun kare sayısı kadar. Bu bir model değil, açık bir pratik kural. Kullanıcı sayıyı elle değiştirebilir, "Öneriyi kullan" ve "Tüm kareler" düğmeleri vardır.
3. Seçim: istenen N kare video boyunca eşit aralıkla seçilir (`select` filtresi + `-frames:v N`); N kare sayısına eşitse her kare alınır.
4. Çıktı: kayıt yerinde (varsayılan videonun klasörü) yeni bir `<video adı>_frames` klasörü (`-2`, `-3` … ile), `frame_000001.jpg|png`. Var olan dosyaların üzerine yazılmaz.
5. Durdurma: ffmpeg'e `q` gönderilir; yazılan son kare eksiksiz kalır. İş başlamadan gelen iptal ffmpeg'i hiç başlatmaz. Sonuçta kaydedilen kare sayısı gösterilir; hiç kare yazılmadıysa açılan klasör silinir.
6. Eksik kare: kare sayısı ffprobe'un paket sayımından gelir. Çözülemeyen paketler içeren bir videoda (örneğin kopyalama yoluyla kesilmiş) istenenden az kare yazılabilir; ekran bunu "kaydedilen / istenen" olarak açıkça bildirir.
7. Hata kodları: `FFMPEG_NOT_FOUND`, `VIDEO_UNREADABLE`, `EXTRACTION_FAILED` (ekranda çevrilmiş metin). ffmpeg ve ffprobe PATH'te değilse ikisinin bulunduğu klasör `FFMPEG_DIR` ortam değişkeniyle verilir.
- IPC kanalları: `frames:pick-video`, `frames:pick-output`, `frames:extract`, `frames:cancel`, `frames:open-output`, ilerleme olayı `frames:progress`.

## Ses kesme ve hazırlama (`data-prep` / `audio-cut`)
Tasarım, bu işi yapan araçların ortak yapısını izler (LosslessCut: ffmpeg üstünde parça listesi ve parçaları ayrı dışa aktarma; pydub/auditok: sessizlikten bölme; NeMo ve ASR veri hatları: 16 kHz mono 16-bit WAV ve JSONL manifest): oku → kesim noktalarını bul → parça listesi → her parçayı ayrı dosyaya aktar → manifest.
1. "Ses seç": ses ya da video dosyası; `probeAudio` süreyi, örnekleme hızını, kanal sayısını ve kodeği okur.
2. Yöntem: sabit uzunluk (1–600 sn) ya da sessizliklerden bölme (eşik -90…-10 dB, en kısa sessizlik 0,1–10 sn; 0,25 sn'den kısa parçalar atılır). "Parçaları hesapla" parça sayısını, toplamı, en kısa ve en uzun parçayı gösterir; ayar değişince plan geçersizleşir.
3. Çıkış: 16-bit PCM WAV; örnekleme hızı 16 kHz (varsayılan), 22,05/44,1/48 kHz ya da orijinal; isteğe bağlı mono (varsayılan açık).
4. Kayıt: yeni bir `<dosya adı>_audio` klasörüne `segment_0001.wav` … ve `manifest.jsonl` (`audio_filepath`, `duration`, boş `text` (etiketlenecek), `source_offset`). Var olan dosyaların üzerine yazılmaz; hiç parça yazılmazsa klasör silinir.
5. Durdurma parçalar arasında olur; yazılan her parça eksiksizdir.
6. Hata kodları: `FFMPEG_NOT_FOUND`, `AUDIO_UNREADABLE`, `EXPORT_FAILED`. IPC kanalları: `audio:pick`, `audio:pick-output`, `audio:plan`, `audio:export`, `audio:cancel`, `audio:open-output`, ilerleme olayı `audio:progress`.

## YOLO ↔ COCO dönüştürme (`data-prep` / `format-convert`)
Tasarım, güncel dönüştürücülerin ortak mimarisini izler (Datumaro/CVAT: Importer → Extractor → ortak `Dataset` → Converter; FiftyOne: biçim başına içe ve dışa aktarıcı; Ultralytics `convert_coco`): biçim başına bir okuyucu ara veri setini doldurur, biçim başına bir yazıcı onu dosyalara çevirir. Yeni bir biçim = bir okuyucu + bir yazıcı.
- Ara veri seti: `{ categories, images: [{ file, width, height, objects: [{ category, bbox (piksel), polygon? }] }], warnings }`.
- COCO okuma: nesne algılama JSON'u (`images`, `annotations`, `categories`; baştaki BOM sorun değil). Altyazı gibi başka COCO dosyaları, kimliği, dosya adı ya da sınıf adı olmayan girdiler ve tekrarlanan kimlikler reddedilir (`CONVERT_INVALID`), çünkü etiketler yanlış görüntüye ya da sınıfa giderdi. Sınıf id'leri id sırasıyla 0, 1, 2 … olur (metin olarak yazılmış sayılar da sayı sırasıyla). `iscrowd` bölgeler atlanır (Ultralytics gibi); RLE maskelerden yalnızca kutu alınır; çok parçalı poligonun en büyük parçası alınır; 3 noktadan az ya da tek sayıda koordinatlı poligon atılır, kutusu kalır; kutular görüntüye kırpılır.
- YOLO okuma: etiket dosyası Ultralytics gibi aranır: yoldaki son `images` klasörü `labels` olur (`images/train/a.jpg` → `labels/train/a.txt`; bölümlü düzende `train/images/a.jpg` → `train/labels/a.txt`), bulunamazsa düz bir görüntü klasörünün yanındaki `labels/` ya da görüntünün yanındaki `.txt`. Sınıf adları `data.yaml` `names` anahtarından (PyYAML ve Ultralytics biçimleri: numara eşlemesi, girintili ya da girintisiz liste, tek ya da çok satırlı `[…]`/`{…}`, 80 sütunda alt satıra kaydırılmış uzun adlar, tırnaklı adlar ve YAML kaçışları (PyYAML varsayılanı `ç`), yorum ve boş satırlar, BOM; okunamayan biçimde ad tahmin edilmez, `NO_CLASSES` verilir) ya da `classes.txt`/`obj.names`. Satırlar kutu (`c cx cy w h`) ya da poligon (`c x1 y1 …`; OBB satırının 4 köşesi de poligon olarak okunur); poz veri setinde (`data.yaml` `kpt_shape`, her YAML biçiminde; iki pozitif tam sayı değilse `CONVERT_INVALID`) tutulan kutu alınır, noktalar atlanır (`keypoints`); güven skorlu tahmin satırı (`c cx cy w h conf`) `badBox` sayılır; görüntü boyutu PNG/JPEG başlığından (EXIF ile 90° döndürülmüş fotoğraflarda en/boy yer değiştirir), diğer biçimlerde ffprobe ile.
- YOLO yazma: yeni `<kaynak>_yolo` klasörüne her görüntü için Ultralytics'in arayacağı yerde bir etiket dosyası (nesnesiz görüntüye boş dosya): `labels/…/<görüntü adı>.txt`, dosya yolunda `images` klasörü varsa onun yanındaki `labels/` (`train/images/a.jpg` → `train/labels/a.txt`; böylece bölümlü düzen gidiş-dönüşte korunur) ve `data.yaml` (`nc`, `names`; eğitim için `path`/`train`/`val` kullanıcı ekler). Görüntüler kopyalanmaz. Dosya adındaki sürücü harfi ve `..` atılır; Windows'ta geçersiz karakter içeren adlar atlanır. Poligon seçeneği açıkken poligonu olmayan nesnenin kutusu 4 köşeli poligon olarak yazılır: Ultralytics bir dosyada tek poligon satırı görünce tüm satırları poligon sayar.
- COCO yazma: yeni `<kaynak>_coco` klasörüne tek `annotations.json`; kategori id'leri 1'den başlar, koordinatlar 2 ondalık. Dosya yalnız ASCII'dir (Türkçe harfler JSON kaçışıyla, Python json.dump gibi): pycocotools dosyayı Windows kod sayfasıyla (cp1254) açar ve ham UTF-8 adları bozar. `data.yaml` ise Ultralytics gibi UTF-8 kalır (Ultralytics UTF-8 okur, kullanıcı elle düzenler); ekrandaki not, kendi Python betiğinde `encoding='utf-8'` ile açmayı söyler.
- Atlanan ya da sadeleştirilen her şey uyarı olarak sayılır ve ekranda gösterilir: `missingImage`, `unknownClass`, `badBox`, `badPolygon`, `crowd`, `rle`, `keypoints`, `multiPolygon`, `noSize`, `noLabels`, `duplicateName`, `badName`, `boxPolygon`.
- Hata kodları: `CONVERT_INVALID`, `COCO_TOO_LARGE` (dosya tek dizeye sığmayınca okuma RangeError verir: V8 dize sınırı ~512 MB, readFile sınırı 2 GiB; ekranda dosyayı bölme önerisi), `NO_CLASSES`, `CONVERT_FAILED`; durdurma `CANCELLED` (ekranda "durduruldu"), iş parçacığı çöktüğünde `SOURCE_LOST` (ekranda `CONVERT_FAILED` metni, kaynak bırakılır). IPC kanalları: `convert:pick`, `convert:pick-output`, `convert:run`, `convert:cancel`, `convert:open-output`, ilerleme olayı `convert:progress`.
- Uzun işler: okuma ve yazma `convert-worker.js` iş parçacığında çalışır; ana süreç yalnızca diyalogları, ilerlemeyi ve durdurmayı aktarır. YOLO klasörü okuma ve YOLO yazma görüntü başına ilerleme bildirir ve durdurulabilir; durdurulan iş hiçbir şey bırakmaz (yazılan klasör silinir). Ölçüm (Electron, olay döngüsü gecikmesi): 95 MB'lık COCO dosyası okunurken ana süreç en çok 24–32 ms bekledi (beş ölçüm) (iş parçacığından önce 0,5–1,3 sn); 4.000 görüntülük YOLO okumasında en çok ~30 ms. `JSON.parse` sürerken basılan durdurma, ayrıştırma bitince uygulanır ve sonuç atılır.

## Dil dosyaları (i18n)
- Diller: `tr` (kaynak, varsayılan), `en`, `zh`, `ru`, `hi`, `de`, `ar`. Seçicide her dil kendi adıyla görünür.
- Anahtarlar: `app.*`, `nav.*`, `lang.*`, `theme.*`, `placeholder.*`, `category.<kategori>`, `module.<id>.title`, `module.<id>.desc`, `module.<id>.slot.<slot>`. `module.*` adları kayda aittir (test fazlasını reddeder); gerçek ekranların metinleri `screen.<id>.<ad>` kullanır (şu an `screen.data-prep.*`; ses aracı `screen.data-prep.audio.*`, dönüştürme aracı `screen.data-prep.convert.*`).
- Sayılar `fill(metin, { ad: değer })` ile `{ad}` yer tutucularına yazılır ve `Intl.NumberFormat(dil)` ile biçimlenir. İngilizce, Almanca, Rusça ve Arapçada çoğul çekim hatası olmasın diye sayı iki noktadan sonra gelir ("Kaydedilen kare: {count}" kalıbı).
- Yeni metin: önce `tr.ts`, sonra diğer 6 dil (skill: `add-i18n-key`). Bileşen içine metin yazılmaz; `t('anahtar')` kullanılır.
- `ar` seçilince `<html dir="rtl">`: yerleşim aynalanır, menü sağa geçer. CSS'te sol/sağ yerine mantıksal özellikler kullanılır; dosya yolları `<bdi dir="ltr">` içinde gösterilir. `ar` metninde noktalama ile başlayan ya da biten kod parçası (`.txt`, `labels/`, `encoding='utf-8'`) `\u2066…\u2069` (soldan sağa yalıtım) içine yazılır; yoksa nokta, eğik çizgi ve tırnak yanlış yana düşer (`.txt` → `txt.`).
- Fontlar sistemden: Latin ve Kiril için Segoe UI (başlıklarda Georgia), Çince için Microsoft YaHei UI, Hintçe için Nirmala UI, Arapça için Segoe UI/Tahoma; bu üç dilde başlıklar da aynı fontu kullanır. macOS ve Linux için Noto yedekleri. İnternetten font indirilmez.

## Tema
- Değişkenler `src/styles.css` içinde `light-dark(açık, koyu)` olarak: `--bg`, `--sidebar`, `--surface`, `--border`, `--control-border`, `--text`, `--muted`, `--accent`, `--accent-soft`, `--hover`, `--danger`.
- `<html data-theme>` yokken renkler sistem temasını izler, böylece betik çalışmadan önceki ilk kare de doğru renkte olur. Açılışta `prefs.ts` kayıtlı temayı, kayıt yoksa o anki sistem temasını uygular; düğmeyle seçilen tema kaydedilir.
- Metin kontrastı iki temada da en az 4.5:1, kontrol kenarlıkları en az 3:1.
- Bilinen sınır: sistem temasının tersi kayıtlıysa açılıştaki ilk boş kare sistem renginde çizilir (ölçüldü). Tamamen kapatmak için `<head>` içinde çizimi bekleten bir başlangıç betiği gerekir; eklenmedi.

## İleride nereye ne eklenecek
- **Bir modülün gerçek ekranı:** `src/modules/<id>/Screen.tsx` + `src/screens.ts` içine bir satır + yeni `screen.<id>.*` metinleri 7 dile. Kodlanan slot, manifestteki TODO notundan düşülür ve `PlannedSlots`'a `ready` olarak verilir.
- **Ana süreç işi gereken yeni araç:** iş mantığı Electron'suz bir modülde (`electron/<ad>.js`, Node testli), IPC'si ayrı bir dosyada (`electron/<ad>-ipc.js`), köprü fonksiyonu `preload.cjs` + `src/bridge.ts`'te. Ekran dosya yolu göndermez.
- **2B görüntü etiketleme:** ayrılan `*_frames` klasörleri 2B etiketlemenin girdisi olacak. Etiketleme aracı `image-2d` modülünün `Screen.tsx` dosyasına gelir. Lisansı doğrulanmış aday kütüphaneler: Annotorious (BSD-3, 2B), wavesurfer.js (BSD-3, ses), three (MIT, 3B). Henüz kurulu değiller.
- **Diğer yerel araçlar (`data-prep`, `quality`, `versioning`):** ses kesme, format dönüştürme, kopya/benzer kare tespiti aynı ana süreç kalıbıyla ffmpeg 9 ve Python 3.12 üzerinden çalışacak (ikisi de bu makinede kurulu).
- **Yönlendirme ajanı:** her etiketleme modülü için `src/modules/routing/agent.ts` sözleşmesini uygulayan bir ajan (örneğin `src/modules/routing/agents/<id>.ts`) ve öneri paneli. Ajan yalnızca öneri verir, model eğitmez.
- **Profil ve pazar:** profil, listeleme ve ücretli paylaşım bir sunucu gerektirir. Bu yerel uygulamada sunucu yok; ekran ve sunucu bağlantısı ileride eklenecek.
- **İzin istekleri (kamera, mikrofon vb.):** yalnızca uygulamanın kendi yerel içeriği yüklendiği için şimdilik ayrı bir işleyici yok. Bir modül ilk izin istediğinde `setPermissionRequestHandler` ile izin listesi eklenecek.
- **Kurulum dosyası (.exe):** henüz yok; `npm run pack` yalnız açılmış klasörü (`release/win-unpacked/`) üretir. Paketli uygulama `VITE_DEV_SERVER_URL`'yi zaten yok sayar (`app.isPackaged`). ffmpeg uygulamayla birlikte gelmez, sistemde kurulu olmalı.

## Adım durumu
- [x] Adım 1: klasör yapısı, modül kayıt mekanizması, 10 modül slotu, bu harita.
- [x] Adım 2: 7 dil sözlüğü, `ar` için RTL, yazı sistemine göre fontlar, dil seçici.
- [x] Adım 3: kenar çubuğu menüsü, ortak yer tutucu ekran, gerçek ekran kayıt noktası, yönlendirme ajanı sözleşmesi, açık/koyu tema.
- [x] Adım 4: bu harita ve teslim özeti.
- [x] Özellik: videodan kare ayırma (`data-prep/frame-extract`): elle kare sayısı, süreye göre öneri, durdurma, 7 dil.
- [x] Özellik: YOLO ↔ COCO dönüştürme (`data-prep/format-convert`): kutu ve poligon, uyarı raporu, 7 dil.
- [x] Özellik: ses kesme ve hazırlama (`data-prep/audio-cut`): sabit uzunluk ya da sessizlikten bölme, 16 kHz mono WAV, manifest, 7 dil.
