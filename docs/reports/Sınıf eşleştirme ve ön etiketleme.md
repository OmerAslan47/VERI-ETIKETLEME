# Sınıf eşleştirme ve ön etiketleme

Araştırma raporu, 29 Kasım 2026. `data-prep` modülünün boş kalan iki yuvası (`class-map` ve `prelabel-hooks`) için hazırlandı. Bu aşamada kod yazılmadı, paket kurulmadı ve dosya indirilmedi.

## 1. Amaç

Mevcut YOLO ↔ COCO dönüştürücünün (`electron/convert.js`) üstüne iki yerel araç kurmak için ön araştırma yapmak:

1. **`class-map` (sınıf eşleştirme):** Tek ya da birden çok veri setinde sınıf adlarını yeniden adlandırmak, birleştirmek, elemek ve sınıf kimliği sırasını bozmadan çıktı almak.
2. **`prelabel-hooks` (otomatik ön etiketleme kancaları):** Uygulamanın içine model gömmeden, kullanıcının kendi yerel modelini ya da dış servisini dürüst bir sözleşmeyle çağırıp incelemeye hazır ön etiketler üretmek.

Bu rapor güncel araçları, lisansları, kullanıcı sorunlarını, en küçük uygulanabilir tasarımı ve hangi yuvanın önce kodlanması gerektiğini ortaya koyar. Uygulama kullanıcı onayından sonra başlar.

## 2. Güncel araçlar

Sürüm, tarih ve lisans bilgileri 29 Kasım 2026'da birincil kaynaklarından (kaynak kod, lisans dosyası, resmi belge, PyPI/npm) doğrudan okunarak doğrulandı.

### 2.1 Sınıf eşleştirme (`class-map`)

| Araç | İşlemler ve eşleme biçimi | Ad eşleştirme ve rapor | Son durum ve lisans | Kaynak |
|---|---|---|---|---|
| Datumaro (`remap_labels`) | Yeniden adlandırma (`eski:yeni`), birleştirme, silme (`eski:`), eşleşmeyenler için `default='keep'` veya `'delete'`. Python `dict`/liste ya da CLI `-l` | Tam ve büyük/küçük harfe duyarlı eşleme. Yapılandırılmış rapor yok; yalnız `log.debug` çıktısı verir | v1.13.14 (2026-11-26), MIT | [1] |
| FiftyOne (`map_labels`, `merge_samples`) | `MapLabels(field, map)` görünüm aşamasıyla yeniden adlandırma ve birleştirme; silme ayrı süzgeçle. `merge_samples` dosya yolu ya da anahtar alanla birleştirir | Tam sözlük eşlemesi; eşleşmeyenler kalır. `map_labels` doğrudan rapor üretmez | v1.22.1 (2026-09-29), Apache-2.0 | [2] |
| Roboflow (`Modify Classes` + `Filter Null`) | Sürüm üretirken kaynak veriyi bozmadan ad değiştirme (`Override`), birleştirme, çıkarma (`Include`). Boş kalan görüntüler `Filter Null` ile yönetilir | Arayüz satırı veya düzenli ifade (regex). `Dataset Health Check` sınıf sayılarını gösterir | Ticari SaaS | [3] |
| CVAT | Otomatik etiketleme penceresinde model sınıfları görev sınıflarına eşlenir. Görev içinde sınıf sırasını doğrudan değiştirmek desteklenmez | Ad eşleme + arayüzden elle eşleme. Ayrı sınıf eşleme fark raporu yok | v2.84.0 (2026-11-24), MIT | [5], [6], [25] |
| Label Studio | Sınıflar proje XML tanımında tutulur. COCO dışa aktarımında kimlikler varsayılan olarak alfabetik atanır (YOLO'da etiket dosyaları doğru, yalnız `classes.txt` sırası etkilenir); XML `category` özelliği gerekir | Tam etiket metni. Dışa aktarım dosyası dışında rapor yok | Apache-2.0 | [24] |
| Ultralytics / YOLO | YOLO `.txt` yalnız 0 tabanlı tamsayı kimlik tutar; adlar `data.yaml` `names` içindedir. Hazır sınıf birleştirme aracı yoktur; kullanıcı betik yazar | `data.yaml` indeks sırası. Ayrı eşleme raporu yok | v8.4.220 (2026-11-26), AGPL-3.0 | [8], [26] |
| Supervision (`DetectionDataset.merge`) | Çoklu veri seti birleştirir; `merge_class_lists` tüm sınıf adlarını alfabetik sıralar (`sorted`), sonra kimlikleri yeniden eşler. Yinelenen görüntü yolunu reddeder | Tam ve büyük/küçük harfe duyarlı (`in target_classes`). Sessiz yeniden indeksleme yapar, rapor vermez | v0.32.3 (2026-11-26), MIT | [9], [23] |
| X-AnyLabeling | Her model YAML dosyasında sıralı `classes:` listesi ve YOLO için `classes.txt` kullanır; ayrı bir sınıf eşleştirme aracı yoktur | Konumsal indeks (`0..N-1`). Rapor yok | v4.3.4 (2026-11-26), GPL-3.0 | [10] |
| Lightly `labelformat` (2024–2026) | `Category(id, name)` ara modeliyle biçimler arası dönüşüm yapar; sınıf eşleme Python koduyla ara model üstünde yapılır | Tam `id`/`name` alanları. Dönüşüm çıktısı dışında rapor yok | v0.1.18 (2026-11-26), MIT | [11] |

### 2.2 Otomatik ön etiketleme (`prelabel-hooks`)

| Araç | Kanca yapısı ve girdi/çıktı | İşaretleme ve inceleme | Son durum ve lisans | Kaynak |
|---|---|---|---|---|
| CVAT (Nuclio sunucusuz) | `function.yaml` `spec` ile sınıf bildirir; `main.py` base64 görüntü ve `threshold` alır, JSON şekil listesi (`confidence`, `label`, `type`, `points`) döner | Şekiller `auto` kaynağıyla eklenir; ilerleme ve iptal vardır. `Clean old annotations` elle yapılanları da siler | v2.84.0 (2026-11-24), MIT | [5], [6], [27] |
| Label Studio ML Backend | HTTP `POST /predict`: görevler ve `label_config` gider; `ModelResponse` içinde `model_version`, `score` ve `result` döner | Tahminler insan etiketlerinden ayrı tutulur; sürüm ve skorla süzülür, onaylanınca etikete dönüşür | Apache-2.0 | [7], [29] |
| X-AnyLabeling | Yerel ONNX modellerini YAML (`model_path`, `conf_threshold`, `iou_threshold`, `classes`) ile masaüstünde çalıştırır | Etiketler doğrudan tuvale gelir. GPL-3.0 yüzünden kodu uygulamamıza alınamaz | v4.3.4 (2026-11-26), GPL-3.0 | [10] |
| Ultralytics `auto_annotate` | Klasörde YOLO kutu + SAM maske çalıştırıp doğrudan YOLO `.txt` yazar (`conf=0.25`, `classes` süzgeci) | `.txt` dosyasında skor ya da model kimliği tutulmaz. AGPL-3.0 yüzünden çekirdeğe konamaz | v8.4.220 (2026-11-26), AGPL-3.0 | [8] |
| Autodistill | Temel model (ontoloji: istem → sınıf) ile klasörü etiketler; SAHI dilimleme ve NMS destekler, YOLO çıktısı üretir | YOLO `.txt` skor tutmadığı için `confidence-<ad>.txt` yan dosyaları yazar; inceleme için Roboflow'a yükleme seçeneği vardır | v0.1.29 (2024-11-26), Apache-2.0 | [12] |
| Roboflow `Label Assist` | Tarayıcıda sihirli değnek ile bulut modelinden tahmin çeker (platform kredisi harcar) | Görüntü açılınca tahminler gelir; kullanıcı düzeltip onaylar | Ticari SaaS | [4] |
| SAM 2 / SAM 3 | Etkileşimli nokta/kutu/maske (SAM 2) ve metinle açık sözlüklü kavram bölütleme (SAM 3) | Etkileşimli maske üretimi için kanca arkasında çalıştırılabilir; ağırlıklar yüzlerce MB'tır | SAM 2 Apache-2.0; SAM 3 `SAM License` (2025-11-19) | [19], [20] |

### 2.3 Windows 11 Electron için yerel çıkarım ve model lisansları

**Yerel çıkarım seçenekleri:**

| Seçenek | Çalıştığı yer | Windows 11 donanım desteği | Uygulamamız için durum | Kaynak |
|---|---|---|---|---|
| `onnxruntime-node` (v1.31.1, MIT) | Ana süreç / iş parçacığı | Hazır ikili: CPU ve DirectML (x64/arm64). Windows için hazır CUDA ikilisi yok | Yerel `.node` eklentisi ve kullanıcı onayı ister. DirectML artık "sustained engineering" aşamasında; yeni Windows özellikleri WinML'e taşındı | [13], [14] |
| `onnxruntime-web` + WebGPU (v1.31.1, MIT) | Sayfa (Chromium) | WebGPU (Windows'ta D3D12) + WASM CPU yedeği | C++ derlemesi gerektirmez; ancak sayfa-ana süreç veri aktarımı ve model başına ön/son işleme kodu ister | [15] |
| Kullanıcının Python 3.12 işçisi (stdio) | Ana sürecin başlattığı alt süreç | Kullanıcının kurduğu sürücü/kütüphane (CPU, CUDA, DirectML) | Uygulamaya sıfır bağımlılık ekler; uygulama yalnız algılar, paket kurmaz | [28] |
| Yerel HTTP uç noktası (`127.0.0.1`) | Kullanıcının başlattığı ayrı yerel servis | Herhangi bir motor (PyTorch, ONNX, TensorRT, Label Studio ML uyumlu köprü) | Sıfır bağımlılık (Node yerleşik `fetch`). GPL/AGPL/CUDA çakışmalarını uygulama dışına yalıtır | [6], [7] |

**Model kodu ve ağırlık lisansları (kaynağından doğrulandı):**

| Model / Çerçeve | Kod lisansı | Hazır ağırlık lisansı | Çekirdeğe konabilir mi? | Kaynak |
|---|---|---|---|---|
| Ultralytics (YOLO) | AGPL-3.0 | AGPL-3.0 (veya ücretli kurumsal lisans) | Hayır | [8] |
| RT-DETR (`lyuwenyu/RT-DETR`) | Apache-2.0 | `COCO` ve `COCO + Objects365` ağırlıkları ayrı; Objects365 türevi ticari risk taşır | Yalnız dış kanca; Objects365 ağırlığı gömülmez | [16], [17] |
| D-FINE (`Peterande/D-FINE`) | Apache-2.0 | Bakım geliştiricisi (`#357`, 2026-08-19): `*_coco.pth` Apache-2.0; `*_obj365.pth` ve `*_obj2coco.pth` Objects365 akademik kısıtı yüzünden ticari kullanıma açık değil | Kod ve COCO ağırlığı serbest; Objects365 ağırlığı gömülmez | [17] |
| YOLOX (`Megvii-BaseDetection/YOLOX`) | Apache-2.0 | Aynı depodaki standart COCO ağırlıkları Apache-2.0 altında | Serbest; yine de ağırlık gömülmez, kancayla çağrılır | [18] |
| SAM 2 (`facebookresearch/sam2`) | Apache-2.0 | Apache-2.0 (README açıkça ağırlıkları da kapsar) | Lisans serbest; boyut yüzünden yalnız kullanıcı kancasıyla | [19] |
| SAM 3 (`facebookresearch/sam3`) | `SAM License` (2025-11-19) | `SAM License` (tersine mühendislik yasağı ve ticaret/ITAR/askeri kullanım kısıtları içerir; Apache-2.0 değil) | Hayır (çekirdek dışı; yalnız kullanıcı kancası) | [20] |
| Grounding DINO (`IDEA-Research`) | Apache-2.0 | Belirsiz: `#466` (2026-10-20) açık konusunda `groundingdino_swint_ogc.pth` için açık ticari lisans beyanı bulunmadığı belirtilmiş | Hayır; ağırlık lisansı netleşmeden gömülmez | [21] |
| OWL-ViT (`google/owlvit-base-patch32`) | Apache-2.0 | Apache-2.0 (Hugging Face model kartında açık) | Lisans serbest; kullanıcı kancasıyla | [22] |

## 3. Mimari kalıplar

| # | Kalıp | Ne yapar | Kullananlar | Bize etkisi | Kaynak |
|---|---|---|---|---|---|
| 1 | Ara veri seti üstünde saf dönüşüm | Biçim okuyucusu ortak veri yapısını doldurur; sınıf eşleme yalnız o ara yapıyı dönüştürür; mevcut yazıcı diske yazar | Datumaro, FiftyOne, Lightly `labelformat` | `electron/convert.js` okuyucu ve yazıcıları birebir yeniden kullanılır | [1], [2], [11] |
| 2 | Kaynağı bozmayan kopya ve taşınabilir kural dosyası | Ham etiketlere dokunulmaz; kurallar ayrı bir JSON dosyasında saklanır ve yeni çıktı klasörüne uygulanır | Roboflow `Modify Classes`, Datumaro | Yanlış eşlemede veri kaybı olmaz; aynı kural dosyası tekrar kullanılır | [1], [3] |
| 3 | Açık hedef sırası ve açık varsayılan kural | Sınıf sırası alfabetik dayatılmaz; eşleşmeyen sınıflar ve boş kalan görüntüler için kural açıktır (`keep`/`drop`) | Datumaro (`default`), Roboflow (`Filter Null`) | Sessiz kimlik kayması ve gizli arka plan şişmesi önlenir | [1], [3], [9], [24] |
| 4 | Kanca el sıkışması + tek görüntü çağrısı | Model önce kimliğini ve sınıf listesini bildirir; sonra görüntü başına eşikle çağrılır | CVAT Nuclio (`function.yaml` + `main.py`), Label Studio ML (`/predict`) | Uygulama modele, dile ve GPU sürücüsüne bağımlı olmaz | [6], [7] |
| 5 | Tahmin ile insan etiketini ayırma | Model çıktısı `score`, `modelId`, `modelVersion`, `source: "auto"` ve `reviewStatus: "pending"` taşır; insan etiketlerinin üstüne yazmaz | Label Studio ML Backend (`ModelResponse`) | Modeli yeniden çalıştırmak elle düzeltmeleri silmez | [7], [27], [29] |
| 6 | Görüntü başına akış ve devam ettirme | Her tamamlanan görüntü eklemeli JSONL dosyasına yazılır; durdurma veya hata sonrası kalanlardan devam edilir | CVAT iptal akışı, büyük toplu iş dersleri | Yüzlerce görüntülük işte ağ veya süreç hatasında emek kaybolmaz | [5], [30] |

Mevcut `electron/convert.js` 1. kalıbı zaten kurmuş durumda (`readCoco`, `readYolo` → `Dataset` → `writeYolo`, `writeCoco`) ve iş parçacığıyla (`convert-worker.js`) ana süreci kilitlemeden çalışıyor. `class-map` bu kalıba doğrudan oturur; `prelabel-hooks` ise 4., 5. ve 6. kalıpları ekler.

## 4. Kullanıcı sorunları

Aşağıdaki sorunlar birincil GitHub konuları ve resmi araç belgelerinden derlendi (`class-map`: 6 madde, `prelabel-hooks`: 8 madde; yuva başına 12 sınırının altında).

| Sorun | Örnek kaynak | Sıklık |
|---|---|---|
| `[class-map]` Veri seti birleştirirken sınıf kimliği kayması: YOLO `.txt` ad değil tamsayı tuttuğu için iki veri seti birleştirilirken kimlikler çarpışıyor | Ultralytics `#3066` (2023-06-07, 40 yorum) [26]; Supervision `merge` [9] | Yüksek |
| `[class-map]` Dışa aktarım veya birleştirmede alfabetik yeniden indeksleme: araçlar proje sırasını bozup kimlikleri A–Z sırasına alıyor | Label Studio `#4129` (2023-05-02) [24]; Supervision `merge_class_lists` (`sorted`) [9] | Yüksek |
| `[class-map]` Kesintili sınıf kimlikleri ve `data.yaml` boşlukları: `names: {1: cat, 2: dog}` gibi boşluklu sözlükler sessizce yanlış sınıfa eşleniyor | Supervision `#2980` (2026-11-13) [23] | Orta |
| `[class-map]` Sınıf sırasını değiştirememe: görev içindeki sınıf kimliklerini elle değiştirmek mevcut etiketleri kaybettiriyor | CVAT `#9436` (2025-05-18) [25] | Orta |
| `[class-map]` Sınıf elenince boş kalan görüntüler: nesnesi kalmayan görüntünün arka plan mı sayılacağı yoksa çıkarılacağı belirsiz kalıyor | Roboflow `Modify Classes` ve `Filter Null` belgesi [3] | Orta |
| `[class-map]` Büyük/küçük harf, boşluk ve eşanlamlı uyuşmazlıkları (`Helmet`/`helmet`): araçlar tam eşleme yaptığı için sınıflar sessizce bölünüyor | Roboflow `Modify Classes` [3]; Datumaro `RemapLabels` [1]; Supervision [9] | Yüksek |
| `[prelabel-hooks]` Windows'ta GPU/CUDA kurulum hatası ve sessizce CPU'ya düşme: RTX 4090 ve CUDA 12.6 varken `onnxruntime-gpu` çalışmıyor; `onnxruntime-node` Windows CUDA ikilisi vermiyor | X-AnyLabeling `#786` (2025-01-07) [28]; ONNX Runtime Node tablosu [13] | Yüksek |
| `[prelabel-hooks]` DirectML belirsizliği ve CPU hızı: DirectML artık bakım kipinde (yeni işler WinML'de); saf CPU büyük klasörlerde yavaş kalıyor | ONNX Runtime DirectML belgesi [14]; WebGPU belgesi [15] | Orta |
| `[prelabel-hooks]` Model sınıflarıyla proje sınıflarının uyuşmaması: önceden eğitilmiş 80 sınıflı model çıktısı her koşumda elle eşleniyor | CVAT otomatik etiketleme belgesi [5]; Nuclio `function.yaml` [6] | Yüksek |
| `[prelabel-hooks]` Eşik ayarı ve YOLO `.txt` içinde güven skorunun kaybolması: kötü eşik gürültü üretiyor; YOLO `.txt` skor alanı taşımadığı için yan dosyalar gerekiyor | CVAT [5]; Ultralytics `auto_annotate` [8]; X-AnyLabeling [10]; Autodistill `confidence-*.txt` [12] | Yüksek |
| `[prelabel-hooks]` Tahminlerin insan etiketlerini silmesi: `Clean old annotations` elle düzeltilen etiketleri de otomatik etiketlerle birlikte temizliyor | CVAT `#10933` (2026-07-22) [27] | Yüksek |
| `[prelabel-hooks]` Model sürümü takibi ve çoklu modelde tahminlerin atlanması: `model_version` izlenmeyince ikinci modelin tahminleri çekilmiyor | Label Studio `#6933` (2025-01-20) [29]; Label Studio ML `ModelResponse` [7] | Orta |
| `[prelabel-hooks]` Büyük toplu işlerde ağ/kayıt hatası ve kaldığı yerden devam edememe: ~800–900 görüntülü otomatik etiketli görevde kayıt `Network Err` ile düşüyor | CVAT `#9776` (2025-09-01) [30]; CVAT otomatik etiketleme [5] | Orta |
| `[prelabel-hooks]` Ağırlık lisansı tuzakları: Apache-2.0 kodlu projelerde Objects365 ağırlıkları ticari kullanıma kapalı, SAM 3 özel lisanslı, Grounding DINO ağırlığı belirsiz | D-FINE `#357` (2026-08-19) [17]; SAM 3 lisansı (2025-11-19) [20]; Grounding DINO `#466` (2026-10-20) [21]; Ultralytics [8] | Yüksek |

## 5. Önerilen yöntem

Her iki yuva da sıfır yeni bağımlılıkla, Electron'suz iş mantığı modülü (`electron/<ad>.js`, Node testli) + ince IPC (`electron/<ad>-ipc.js`) + `window.bridge` kalıbıyla kurulur. Sayfa hiçbir zaman dosya yolu göndermez.

### 5.1 Sınıf eşleştirme (`class-map`) — `electron/convert.js` üstüne

- **Girdiler:** Bir ya da daha fazla kaynak (yerel diyalogla seçilen COCO JSON veya YOLO klasörü). Her kaynak doğrudan mevcut `readCoco` ve `readYolo` ile okunur (`convert-worker.js` iş parçacığında).
- **Saf dönüştürme (`electron/class-map.js`):** `applyClassMap(datasets, spec)` yeni bir `Dataset` ve ayrıntılı rapor döndürür:
  - **İşlemler:** Yeniden adlandırma (`eski → yeni`), birleştirme (birden çok eski ad aynı hedef ada), eleme (`null`), açık hedef kimlik sırası (`targetClasses: string[]`, kesinlikle alfabetik zorlama yok), eşleşmeyen sınıflar için açık kural (`defaultAction: 'keep' | 'drop'`), boş kalan görüntüler için açık kural (`emptyImages: 'keep' | 'drop'`).
  - **Eşzamanlı uygulama:** Kurallar kaynak kategori indeksinden hedef kategori indeksine tek geçişte uygulanır; böylece `kedi → köpek` ve `köpek → kedi` yer değiştirmesi çakışmaz.
  - **Ad eşleştirme:** Varsayılan tam eşleme. Başta/sonda boşluk veya harf büyüklüğü dışında aynı olan kaynak sınıflar (`Helmet`/`helmet`) sessizce birleştirilmez; arayüzde uyarı olarak gösterilir ve kullanıcı isterse kural ekler (Türkçe `I`/`ı`/`İ`/`i` bozulmasını önlemek için kör `.toLowerCase()` yapılmaz).
- **Taşınabilir kural dosyası (`class-map.json`):**

```json
{
  "schemaVersion": 1,
  "defaultAction": "keep",
  "emptyImages": "keep",
  "targetClasses": ["arac", "insan"],
  "rules": {
    "car": "arac",
    "truck": "arac",
    "person": "insan",
    "traffic light": null
  }
}
```

- **Çıktı düzeni ve rapor:** Kaynak klasöre dokunulmaz. Yeni `<kaynak>_mapped_yolo` veya `<kaynak>_mapped_coco` (`-2`, `-3` …) klasörüne mevcut `writeYolo` veya `writeCoco` ile yazılır (poligon desteği korunur). Yanına `class-map-report.json` bırakılır; ayrıca kullanıcı "Yaz"a basmadan önce canlı önizleme görür (sınıf başına önce/sonra nesne sayısı, yeni kimlikler, boş kalan görüntüler).
- **Uyarılar (`WARNINGS` uzantısı):** `unmappedSourceClasses`, `unusedRules` (girdide hiç bulunmayan kural — yazım hatasını yakalar), `caseOrSpaceCollisions`, `emptyTargetClasses` (0 nesneli hedef sınıf), `droppedObjects`, `becameEmptyImages` (baştan boş olanlarla karıştırılmaz), `duplicateImageFile` (çoklu birleştirmede aynı göreli görüntü yolu varsa sessizce üstüne yazılmaz; kullanıcı ya kaynak klasör adıyla önekler ya da işlemi durdurur).
- **Uç durumlar:** Tüm sınıflar elenirse `nc: 0` bozuk dosya yazılmaz, `MAP_NO_CLASSES` hatası verilir. NTFS büyük/küçük harf kuralı (`a.jpg` / `A.jpg`) `writeYolo` içinde zaten denetlenir; birleştirmede aynı denetim kaynaklar arasında da yapılır.

### 5.2 Otomatik ön etiketleme kancaları (`prelabel-hooks`) — modelsiz, dürüst sözleşme

- **Model gömülmez ve indirilmez.** Çekirdek koda GPL/AGPL ya da ticari belirsiz ağırlık girmez.
- **1. aşama aktarım katmanı (sıfır npm bağımlılığı):**
  1. **Yerel HTTP kancası (`http://127.0.0.1:<port>`):** Node'un yerleşik `fetch` işleviyle yalnız yerel geri döngü adresine bağlanır (yanlışlıkla buluta veri gönderilmez). Kullanıcı isterse kendi Python/ONNX/PyTorch servisini ya da Label Studio ML `/predict` uyumlu küçük bir köprüyü burada çalıştırır.
  2. **İsteğe bağlı yerel komut kancası (kullanıcının Python 3.12 betiği):** Aynı JSON sözleşmesini `stdin`/`stdout` satırlarıyla konuşur; HTTP sunucusu açmak istemeyen kullanıcılar için.
  - *İleride isteğe bağlı 2. aşama (yalnız kullanıcı onayıyla):* `onnxruntime-node` ya da `onnxruntime-web` ile doğrudan ONNX dosyası çalıştırma.
- **En küçük sözleşme (`schemaVersion: 1`):**
  - **El sıkışma (`GET /info` veya `{"op":"info"}`):** Kanca `{ schemaVersion: 1, modelId, modelVersion, runtime, tasks: ["bbox" | "polygon"], classes: [...] }` döner. Eksik ya da ulaşılamaz kancada açık hata (`HOOK_UNREACHABLE`, `HOOK_INVALID_RESPONSE`); asla sahte sonuç üretilmez.
  - **Görüntü çağrısı (`POST /predict` veya `{"op":"predict", ...}`):** Ana süreç görüntünün boyutunu `convert.js`'teki `imageSize` ile (EXIF yönlü) okur ve `{ schemaVersion: 1, imageId, width, height, mime, imageBase64, threshold, iouThreshold }` gönderir. Kanca `{ schemaVersion: 1, modelId, modelVersion, detections: [{ className, score, bbox, polygon? }] }` döner. Uygulama `score` aralığını (`0..1`), eşik değerini ve kutu/poligon geçerliliğini istemci tarafında da doğrular (`clipBox`); geçersiz tahminleri uyarılarda sayar.
- **`class-map` yeniden kullanımı:** `GET /info` ile gelen model `classes` listesi doğrudan `class-map` kurallarına verilir (varsayılan `defaultAction: "drop"`, böylece istenmeyen COCO sınıfları veri setini kirletmez). Kullanılan `class-map.json` kopyası koşum kaydına (`run.json`) yazılır.
- **İnceleme için saklama ve devam ettirme:**
  - Mevcut insan etiketlerine asla dokunulmaz. Çıktı yeni `<kaynak>_prelabels` klasörüne yazılır.
  - Her tamamlanan görüntü eklemeli `prelabels.jsonl` dosyasına hemen yazılır (`imageId`, `modelId`, `modelVersion`, `threshold`, her nesnede `score`, `source: "auto"`, `reviewStatus: "pending"`). İş durdurulursa ya da bir görüntüde kanca çökerse aynı klasörden kaldığı yerden devam edilebilir.
  - İnceleme ve aktarım için iki çıktı: (a) `writeCoco` düzenini kullanan ve `score`/`model_id`/`model_version`/`source`/`review_status` alanlarını koruyan `prelabels_coco.json` (ileride `image-2d` açıldığında insan etiketlerinden ayrı katman olarak yüklenir; yeniden koşum yalnız ilgili `model_id`'nin `auto` katmanını yeniler), (b) kullanıcının açık seçimiyle eşik + `class-map` uygulanmış temiz 5 sütunlu YOLO dışa aktarımı (`writeYolo`; `convert.js`'in reddettiği 6 sütunlu tahmin dosyası üretilmez).

## 6. Hangisi önce ve neden

**Önce `data-prep/class-map` yapılmalı, ardından `data-prep/prelabel-hooks` gelmeli.**

Dört somut neden:

1. **Sıfır bağımlılık ve en düşük risk:** `class-map`, `electron/convert.js` ve `convert-worker.js` üstüne yazılan saf bir Node/JS dönüşümüdür. Dış servis, GPU sürücüsü, Python paketi ya da yeni npm bağımlılığı istemez.
2. **`prelabel-hooks` doğrudan `class-map`'e dayanır:** Her model kendi sınıf listesiyle (örneğin 80 COCO sınıfı) gelir [5], [6]. Önce `class-map` ve `class-map.json` sözleşmesi kurulursa, `prelabel-hooks` aynı eşleştirme motorunu ve arayüzünü yeniden kullanır; iki kez kod yazılmaz.
3. **`image-2d` henüz boşken bile hemen değer üretir:** `CODE_MAP.md`'ye göre 2B etiketleme ekranı (`image-2d`) henüz uygulanmadı. Kullanıcı `class-map` ile bugün elindeki YOLO/COCO veri setlerini temizleyip birleştirerek eğitime hazırlayabilir. Buna karşılık `prelabel-hooks`, `image-2d` inceleme katmanı ve `versioning/review-status` gelmeden yalnız toplu ön etiket paketi üretebilir; tam insan-döngülü inceleme değeri `image-2d` ile ortaya çıkar.
4. **Açık tasarım ve lisans kararları daha azdır:** `class-map` için lisans riski yoktur. `prelabel-hooks` öncesinde kullanıcının hangi çıkarım yolunu (HTTP / Python stdio / onaylı `onnxruntime`) önceliklendirdiği netleşmelidir.

## 7. Aşamalı plan

Her aşama ayrı uygulanır, iki aşamalı doğrulamadan (çırak + Claude bağımsız kontrol) geçer ve kullanıcı onayı olmadan bağımlılık eklenmez.

1. **Aşama 1 — `class-map` çekirdeği ve tek veri seti (bağımlılık yok):**
   - `electron/class-map.js` (saf, Electron'suz): yeniden adlandırma, birleştirme, eleme, eşzamanlı yer değiştirme, özel hedef sırası, `defaultAction`, `emptyImages`, `class-map.json` okuma/yazma/doğrulama, önizleme ve `class-map-report.json`.
   - `convert-worker.js` uzantısı (veya `class-map-ipc.js`), `preload.cjs`, `src/bridge.ts` ve `data-prep` içinde `ClassMapTool.tsx` (7 dil, Arapça RTL dahil).
   - Bitti sayılır: `npm test` + `npm run build` + gerçek YOLO/COCO girdileriyle `scripts/verify-readers.py` dış doğrulaması + uygulamada 7 dilde uçtan uca deneme.
2. **Aşama 2 — `class-map` çoklu veri seti birleştirme (bağımlılık yok):**
   - İki ya da daha fazla COCO/YOLO kaynağını tek hedef şemada birleştirme; çakışan göreli görüntü yollarında kaynak klasör öneki veya açık reddetme; kaynak başına nesne dökümü.
   - Bitti sayılır: çakışan kimlikli iki veri setinin birleştirme + gidiş-dönüş testleri ve `verify-readers.py` doğrulaması.
3. **Aşama 3 — `prelabel-hooks` sözleşmesi ve toplu çalıştırıcı (bağımlılık yok):**
   - `electron/prelabel.js` + `electron/prelabel-ipc.js`: yerel `127.0.0.1` HTTP kancası (`GET /info`, `POST /predict`) + isteğe bağlı Python 3.12 JSONL stdio kancası; `class-map` entegrasyonu; eklemeli `prelabels.jsonl` ile durdurma ve kaldığı yerden devam ettirme; `prelabels_coco.json` ve isteğe bağlı temiz `writeYolo` çıktısı.
   - `PrelabelTool.tsx` (7 dil), gerçek kanca yokken dürüst "kanca bağlı değil" durumu.
   - Bitti sayılır: yerel gerçek HTTP sunucusu ve gerçek Python 3.12 test betiğiyle uçtan uca testler (sahte veri yok).
4. **Aşama 4 — İnceleme katmanı ve isteğe bağlı yerel ONNX (sonraki iş, ayrı onay gerektirir):**
   - `image-2d` ekranı yazıldığında `prelabels_coco.json`'un `source: "auto"` katmanı olarak açılması, kabul/düzenle/red akışı ve `versioning/review-status` bağlantısı.
   - Kullanıcı ayrıca onaylarsa, seçili açık lisanslı modeller için `onnxruntime-node` veya `onnxruntime-web` eklentisi (model ağırlıkları yine gömülmez).

## 8. Test planı

Hiçbir testte sahte başarı bayrağı ya da uydurma model çıktısı kullanılmaz; her test gerçek dosya okuma/yazma ve gerçek süreç/HTTP çağrısı yapar.

1. **`class-map` birim ve gidiş-dönüş testleri (`electron/class-map.test.js`):**
   - Gerçek küçük PNG/JPEG görüntüler ve gerçek `readCoco`/`readYolo`/`writeYolo`/`writeCoco` ile: yeniden adlandırma, birleştirme, eleme, eşzamanlı yer değiştirme (`a ↔ b`), alfabetik olmayan özel sınıf sırası, `defaultAction: 'keep'` vs `'drop'`, `emptyImages: 'keep'` vs `'drop'` (baştan boş vs eleme sonrası boş ayrımı).
   - Poligonların sınıf eşleme boyunca bozulmadan taşınması.
   - Hata ve uyarılar: `unusedRules`, `caseOrSpaceCollisions` (Türkçe `İ`/`ı` karakterleri dahil), `emptyTargetClasses`, tüm sınıflar elenince `MAP_NO_CLASSES`, bozuk `class-map.json` reddi, çoklu birleştirmede NTFS büyük/küçük harf yol çakışması.
2. **Dış okuyucu doğrulaması (`scripts/verify-readers.py`):**
   - `class-map` ile üretilen COCO ve YOLO çıktılarının `pycocotools` ve Ultralytics veri yükleyicisiyle sıfır uyarı ve beklenen sınıf sırası/nesne sayısıyla okunduğunun doğrulanması.
3. **`prelabel-hooks` gerçek protokol testleri (`electron/prelabel.test.js`):**
   - Test içinde Node `http.createServer` ile `127.0.0.1`'de çalışan gerçek bir test kancası ve sistemdeki Python 3.12 ile çalışan gerçek bir stdio test betiği (görüntü baytlarını gerçekten okuyup boyutunu doğrulayan ve sabit belirlenimli kutular dönen).
   - Doğrulanacak akışlar: `GET /info` el sıkışma, kanca kapalıyken `HOOK_UNREACHABLE`, bozuk JSON veya `0..1` dışı `score` için `HOOK_INVALID_RESPONSE` / uyarı sayacı, görüntü dışına taşan kutunun `clipBox` ile kırpılması, istemci tarafı `threshold` süzmesi, `class-map` uygulayıp istenmeyen sınıfları eleme.
   - Durdurma ve devam ettirme: 10 görüntülük klasörde 4. görüntüde `AbortSignal` ile durdurma → `prelabels.jsonl`'de tam 4 geçerli satır → aynı klasörde devam ettirme → ilk 4 görüntünün tekrar sorulmadığının (sunucu istek sayacıyla kanıtlı) ve toplam 10 satırla tamamlandığının doğrulanması.
   - İnsan etiketi koruması: girdi klasöründeki mevcut etiket dosyalarının bayt bayt değişmediğinin doğrulanması.
4. **Arayüz ve dil testleri:** `npm test` (`i18n.test.ts` + `registry.test.ts`), `npm run build`, 7 dilde (Arapça RTL dahil) 800×560 en küçük pencerede taşma kontrolü.

## 9. Riskler ve açık sorular

**Riskler**

- **Çoklu veri setinde görüntü adı çakışması:** Farklı klasörlerden gelen iki veri seti `images/0001.jpg` içeriyorsa çıktı yolları çakışır. Varsayılan olarak sessiz üstüne yazma yasaklanmalı, önek veya hata seçilmelidir.
- **V8 bellek sınırı:** `convert.js` COCO dosyasını tek dize okur (~512 MB dize sınırı, 95 MB dosya ~400–500 MB yığın). Birleştirilen çok büyük COCO dosyaları bu sınıra takılabilir (`COCO_TOO_LARGE` açıkça bildirilir).
- **DirectML yön değişimi:** ONNX Runtime belgeleri DirectML'in "sustained engineering" aşamasında olduğunu ve yeni Windows işlerinin WinML'e taşındığını belirtiyor [14]. Doğrudan DirectML'e bağımlı kod yazmak erken eskime riski taşır; bu yüzden 1. aşamada bağımlılıksız HTTP/stdio kancası daha güvenlidir.
- **Ağırlık lisansı karmaşası:** Apache-2.0 kodlu projelerde dahi Objects365 ağırlıkları ticari kullanıma açık değil [17], SAM 3 özel lisanslı [20], Grounding DINO ağırlığı belirsiz [21]. Uygulama hiçbir ağırlık indirip gömmediği sürece bu risk kullanıcı ortamında yalıtılır.
- **Ön etiket inceleme ekranının eksikliği:** `image-2d` henüz boş olduğu için 3. aşamada üretilen ön etiketler uygulama içinde kutu kutu düzeltilemez; ancak COCO/JSONL olarak saklanıp başka araçta ya da ileride `image-2d`'de açılabilir.

**Açık sorular (kodlamadan önce kullanıcı kararı gerekir)**

1. `class-map` ilk sürümünde tek veri seti eşleme + `class-map.json` yeterli mi, yoksa çoklu veri seti birleştirme de hemen 1. aşamaya alınsın mı?
2. `class-map` çoklu birleştirmede aynı göreli görüntü adı (`images/0001.jpg`) çakışınca varsayılan davranış ne olsun: kaynak adıyla önek eklemek mi, yoksa işlemi durdurup kullanıcıyı uyarmak mı?
3. `prelabel-hooks` için hangi kanca biçimi öncelikli: yerel HTTP (`127.0.0.1`), kullanıcının Python 3.12 betiği (stdio), yoksa Label Studio ML `/predict` uyumlu bir köprü mü?
4. İleride uygulama içi ONNX çalıştırma (`onnxruntime-node` ya da `onnxruntime-web`) isteniyor mu, yoksa model çalıştırma işi tamamen dış kancada mı kalsın?

## 10. Kaynaklar

Claude'un bağımsız denetimi (29 Kasım 2026, tasarımı etkileyen iddialar): [1] Datumaro `RemapLabels` (`default` keep/delete, tam ad eşlemesi), [9] Supervision `merge_class_lists` (`sorted`) ve [23] Supervision #2980 kaynağından doğrulandı; [24] kısmen doğrulandı (alfabetik kimlik yalnız COCO'da) ve metin buna göre düzeltildi.

Toplam **30 kaynak**; **30'u doğrudan açılıp okundu (`checked`), 0'ı doğrulanmamış (`unverified`)**. İngilizce ayrıntılı notlar: `docs/research_notes/Sınıf eşleştirme ve ön etiketleme/class-map.md` ve `docs/research_notes/Sınıf eşleştirme ve ön etiketleme/prelabel-hooks.md`.

**Sınıf eşleştirme ve veri seti araçları (1–11)**
1. Datumaro `RemapLabels` kaynak kodu ve MIT lisansı (PyPI v1.13.14, 2026-11-26): https://github.com/open-edge-platform/datumaro/blob/develop/src/datumaro/plugins/transforms.py (checked)
2. FiftyOne `MapLabels` ve `merge_samples` kaynak kodu, Apache-2.0 (PyPI v1.22.1, 2026-09-29): https://github.com/voxel51/fiftyone/blob/develop/fiftyone/core/stages.py (checked)
3. Roboflow `Modify Classes` ve `Filter Null` belgesi: https://docs.roboflow.com/datasets/versions/dataset-versions/image-preprocessing (checked)
4. Roboflow `Label Assist` belgesi: https://docs.roboflow.com/datasets/annotate/annotate/ai-labeling/model-assisted-labeling (checked)
5. CVAT otomatik etiketleme belgesi (etiket eşleme, eşik, `Clean old annotations`, ROI, iptal): https://docs.cvat.ai/docs/annotation/auto-annotation/automatic-annotation/ (checked)
6. CVAT sunucusuz Nuclio `function.yaml` ve `main.py`, MIT lisansı (v2.84.0, 2026-11-24): https://github.com/cvat-ai/cvat/blob/develop/serverless/onnx/WongKinYiu/yolov7/nuclio/function.yaml (checked)
7. Label Studio ML Backend `/predict` protokolü (`api.py`, `response.py`) ve Apache-2.0 lisansı: https://github.com/HumanSignal/label-studio-ml-backend/blob/master/label_studio_ml/api.py (checked)
8. Ultralytics `auto_annotate` (YOLO + SAM) ve AGPL-3.0 lisansı (PyPI v8.4.220, 2026-11-26): https://github.com/ultralytics/ultralytics/blob/main/ultralytics/data/annotator.py (checked)
9. Supervision `merge_class_lists` ve `DetectionDataset.merge`, MIT lisansı (PyPI v0.32.3, 2026-11-26): https://github.com/roboflow/supervision/blob/main/supervision/dataset/utils.py (checked)
10. X-AnyLabeling yerel ONNX yapılandırması (`yolov8n.yaml`) ve GPL-3.0 lisansı (v4.3.4, 2026-11-26): https://github.com/CVHub520/X-AnyLabeling/blob/main/anylabeling/configs/auto_labeling/yolov8n.yaml (checked)
11. Lightly `labelformat` (`Category(id, name)`) ve MIT lisansı (PyPI v0.1.18, 2026-11-26): https://github.com/lightly-ai/labelformat (checked)

**Ön etiketleme araçları, yerel çıkarım ve model/ağırlık lisansları (12–22)**
12. Autodistill `DetectionBaseModel.label()` ve Apache-2.0 lisansı (PyPI v0.1.29, 2024-11-26): https://github.com/autodistill/autodistill/blob/main/autodistill/detection/detection_base_model.py (checked)
13. ONNX Runtime Node.js (`onnxruntime-node` v1.31.1, MIT; Windows CPU + DirectML tablosu): https://onnxruntime.ai/docs/get-started/with-javascript/node.html (checked)
14. ONNX Runtime DirectML yürütme sağlayıcısı (sustained engineering, WinML geçiş notu): https://onnxruntime.ai/docs/execution-providers/DirectML-ExecutionProvider.html (checked)
15. ONNX Runtime WebGPU yürütme sağlayıcısı (`onnxruntime-web` v1.31.1, MIT): https://onnxruntime.ai/docs/tutorials/web/ep-webgpu.html (checked)
16. RT-DETR kodu (Apache-2.0) ve `COCO` / `COCO + Objects365` ağırlık notları: https://github.com/lyuwenyu/RT-DETR (checked)
17. D-FINE `#357` (2026-08-19, kapalı): bakım geliştiricisi `RicePasteM` açıklaması (kod ve `*_coco.pth` Apache-2.0; Objects365 türevli ağırlıklar ticari kullanıma açık değil): https://github.com/Peterande/D-FINE/issues/357 (checked)
18. YOLOX kodu (Apache-2.0) ve ağırlık tablosu: https://github.com/Megvii-BaseDetection/YOLOX (checked)
19. SAM 2 kodu ve ağırlıkları (Apache-2.0, son güncelleme 2026-05-30): https://github.com/facebookresearch/sam2 (checked)
20. SAM 3 lisansı (`SAM License`, son güncelleme 2025-11-19; Apache-2.0 değil): https://github.com/facebookresearch/sam3/blob/main/LICENSE (checked)
21. Grounding DINO `#466` (2026-10-20, açık): kod Apache-2.0, ancak `groundingdino_swint_ogc.pth` ağırlıkları için açık ticari lisans beyanı yok: https://github.com/IDEA-Research/GroundingDINO/issues/466 (checked)
22. OWL-ViT model kartı (`google/owlvit-base-patch32`, Apache-2.0 kod ve ağırlık): https://huggingface.co/google/owlvit-base-patch32 (checked)

**Kullanıcı sorunları — GitHub konuları (23–30)**
23. Supervision `#2980` (2026-11-13, kapalı): `data.yaml` `names` sözlüğünde indeks boşluğu varken `from_yolo` sessizce yanlış sınıfa eşliyor: https://github.com/roboflow/supervision/issues/2980 (checked)
24. Label Studio `#4129` (2023-05-02, kapalı): COCO dışa aktarımında sınıf kimlikleri proje sırası yerine alfabetik atanıyor; YOLO'da sonraki bir yoruma göre etiket dosyaları doğru, yalnız `classes.txt` sırası etkileniyor: https://github.com/HumanSignal/label-studio/issues/4129 (checked)
25. CVAT `#9436` (2025-05-18, kapalı): sınıf sırasını doğrudan değiştirmek görevlerdeki etiketleri kaybettiriyor: https://github.com/cvat-ai/cvat/issues/9436 (checked)
26. Ultralytics `#3066` (2023-06-07, kapalı, 40 yorum): özel sınıfları COCO'nun 80 sınıfıyla birleştirme ve sınıf kimliği hizalama sorunu: https://github.com/ultralytics/ultralytics/issues/3066 (checked)
27. CVAT `#10933` (2026-07-22, kapalı): `Clean old annotations` elle düzeltilen etiketleri de siliyor; kaynağa göre (`auto`/`semi-auto`/`manual`) silme yok: https://github.com/cvat-ai/cvat/issues/10933 (checked)
28. X-AnyLabeling `#786` (2025-01-07, kapalı): Windows'ta RTX 4090 ve CUDA 12.6 varken GPU kullanılamıyor (`ONNX Runtime Version: None`): https://github.com/CVHub520/X-AnyLabeling/issues/786 (checked)
29. Label Studio `#6933` (2025-01-20, kapalı): iki farklı ML modeli bağlandığında `model_version` nedeniyle ikinci modelin tahminleri atlanıyor: https://github.com/HumanSignal/label-studio/issues/6933 (checked)
30. CVAT `#9776` (2025-09-01, kapalı): ~800–900 görüntülü otomatik etiketli büyük görevde toplu kayıt sırasında `Network Err`: https://github.com/cvat-ai/cvat/issues/9776 (checked)
