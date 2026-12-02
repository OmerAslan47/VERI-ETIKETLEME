# Video etiketleme (zamansal aksiyon, nesne takibi, uzay-zamansal): araştırma ve tasarım raporu

Bu rapor `video` modülünün üç slotu için hazırlandı: `temporal-action` (zamansal aksiyon ve olay), `object-tracking` (nesne takibi, track ID) ve `spatiotemporal` (uzay-zamansal etiketleme). Kaynaklar 3 Aralık 2026'da web aramasıyla tarandı. Arama özetinden gelen ve sayfası açılmayan bilgiler "(özet)" diye işaretlidir.

## 1 Amaç

- **Hedef:** `src/modules/video/index.ts` içindeki üç slot. Bugün modül boş (`// TODO: İleride eklenecek`).
- **1. aşama teslimi:** Yerel video klasörünü açan, **kare doğru** (frame-accurate) oynatıcısı olan tek bir video editörü. Üç slot aynı editörü ve aynı yan dosyayı paylaşır; slot sekmesi yalnız araç setini değiştirir.
- **Kapsam:**
  - Zamansal: kare aralığı segmentleri (çakışabilir, çok etiketli), anlık olaylar, oynatırken tuşla başlat/bitir.
  - Takip: kutu izleri (track ID), anahtar kare + doğrusal ara değer, `outside`/`occluded`, böl/birleştir/ID değiştir.
  - Uzay-zamansal: izlerin üzerine iz başına aksiyon aralıkları ve AVA tarzı 1 Hz anahtar kare kipi.
- **Kanca ve dışa aktarma:** Model gömülmez. Mevcut kanca deseni (`electron/prelabel.js`: loopback HTTP veya Python stdio) öneri üretir, öneriler `review: pending` gelir. Dışa aktarma: ActivityNet JSON, segment CSV, kare başına etiket, MOTChallenge `gt.txt`, CVAT for video 1.1 XML, AVA CSV + etiket haritası.

## 2 Güncel programlar

| Program | Tür | Zamansal | Takip | Uzay-zamansal | Not | Kaynak |
|---|---|---|---|---|---|---|
| CVAT | Açık kaynak (MIT) | Etiket (tag) | İz + anahtar kare + doğrusal ara değer, `outside`/`occluded`, böl/birleştir, SAM 2 izleyici | İz öznitelikleri | Videoyu sunucuda kare yığınlarına (chunk) böler | [1][2][3][4][12] |
| Label Studio | Açık kaynak (Apache-2.0) | `TimelineLabels` | `VideoRectangle` (anahtar kare + ara değer) | Sınırlı | Oynatıcı `<video>`; `frameRate` elle girilir | [5][6][7][8][9] |
| X-AnyLabeling | Açık kaynak (GPL-3.0) | Yok | SAM2/3-Video, ByteTrack, Bot-SORT; toplu `track_id` düzenleme | Yok | Sunucu bileşeni gerekir (özet) | [10] |
| FEVA | Açık kaynak (araştırma) | Tuşla başlat/bitir, tepki süresi düzeltmesi | Yok | Yok | ELAN, VIA, ANVIL'den %36 daha az etkileşim (makale) | [11] |
| VIA (VGG) | Açık kaynak | Zaman segmenti, CSV | Yok | Yok | Kararsızlık bildirilmiş (Microsoft tarifi) | [13] |
| AVA araç zinciri | Veri kümesi biçimi | Yok | Yok | 1 Hz anahtar kare, kişi kutusu + çok etiketli aksiyon | Kamuya açık üretim aracı yok (2022 makalesi) | [14][15] |

**Lisans notu:** CVAT (MIT) ve Label Studio (Apache-2.0) fikirleri ve veri modelleri serbestçe izlenebilir. X-AnyLabeling (GPL-3.0) kodundan kopya alınmaz, yalnız iş akışı fikri kullanılır.

## 3 Mimari

### 3.1 CVAT: iz (track) merkezli model

- **İz:** Bir nesne birçok karede yaşar. Kullanıcı yalnız anahtar karelerde kutuyu düzeltir; aradaki kareler doğrusal ara değerle (konum, boyut, açı) dolar [2][3].
- **`outside`:** Nesne kareden çıktı; iz o kareden itibaren görünmez, sonraki görünür anahtar karede geri gelir.
- **`occluded`:** Nesne sahnede ama örtülü [4].
- **Düzeltme araçları:** Böl (split: kareden sonrası yeni ID), birleştir (merge/join: ardışık iki iz tek iz) [12].
- **Video verisi:** Sunucu videoyu kare yığınlarına (chunk) çevirir. İstemci yığınları indirip çözer [1][16].

### 3.2 Label Studio: `<video>` + zaman çizelgesi

- **Oynatıcı ve zaman çizelgesi:** `Video` etiketi tarayıcının `<video>` öğesini kullanır. `TimelineLabels` video altında satırlar halinde segment verir [6].
- **Kare eşleme:** Kare ↔ zaman eşlemesi kullanıcının yazdığı `frameRate` değerine dayanır. Belge değişken kare hızında (VFR) sapma olabileceğini, sabit hıza dönüştürmeyi önerir [5].
- **Ara kareler:** İzlerin ara kareleri yalnız `interpolate_key_frames` seçeneğiyle dışa çıkar [8].

### 3.3 FEVA: olay odaklı hızlı etiketleme

- **Tuşla etiketleme:** Oynatma sürerken aynı tuşa iki kez basmak etiketin başını ve sonunu işaretler.
- **Tepki süresi:** Kaydedilen zamanlar etiketçinin tepki süresi kadar geri kaydırılır.
- **Fare/klavye eşliği:** Her fare eyleminin klavye karşılığı var. Zaman çizelgesinde etiket başına bir satır bulunur [11].

### 3.4 AVA: uzay-zamansal biçim

- **Satır yapısı:** Her satır bir kişinin bir anahtar karedeki bir aksiyonudur: `video_id, middle_frame_timestamp (sn), x1, y1, x2, y2 (0–1), action_id, person_id`.
- **Örnekleme:** Anahtar kareler 1 Hz, çok etiket ayrı satırlar [14][15].

### 3.5 Tarayıcıda kare doğruluğu (tasarım girdisi)

- **`currentTime` kesin değil:** `currentTime` ile kare kare ilerlemek kare atlatabilir; tarayıcılar kare kesin aramayı garanti etmez [17][18].
- **`mediaTime` kesin:** `requestVideoFrameCallback` (rVFC) ekranda gösterilen karenin sunum zaman damgasını (`mediaTime`) verir. Kareyi kesin tanımak için doğru alan budur; ancak bir vsync gecikmeli olabilir [18].
- **Kare → zaman tablosu:** VFR'de kare hızından hesap yanlış olur. Kare → zaman tablosu kaptaki (container) sunum zaman damgalarından (pts) kurulmalıdır [17].

## 4 Kullanıcı sorunları ve çözümleri

| # | Sorun | Araç | Kaynak | Uygulamamız nasıl önler |
|---|---|---|---|---|
| 1 | Oynatıcı bir kare atlıyor, etiketler bir kare kayık görünüyor (kare 1'den, zaman 0'dan başlıyor) | Label Studio | [#6593](https://github.com/HumanSignal/label-studio/issues/6593) [7] | Doğruluk kaynağı 0 tabanlı kare indeksi. Ekrandaki kare rVFC `mediaTime` ile pts tablosundan bulunur. Ekran yalnız gerçekten gösterilen kareyi yazar. Dışa aktarmada 1 tabanlı biçimlere (MOT) dönüşüm tek yerde yapılır ve testlenir. |
| 2 | `frameRate` dosyayla uyuşmuyor; VFR videoda dışa aktarılan zaman arayüzle tutmuyor ve kurtarılamıyor | Label Studio | [5][9] | `frameRate` sorulmaz. ffprobe paket pts tablosu kurulur, VFR algılanır ve rozetle gösterilir. Zamanlar tablodan hesaplanır. |
| 3 | Ara değerli kutular ara karelerde (0,0)'da çıkıyor | Label Studio | [#5559](https://github.com/HumanSignal/label-studio/issues/5559) | Ara değer saf fonksiyon (`boxAt(track, frame)`), Node testinde her kare için denetlenir. |
| 4 | Ara kareleri dışa aktarma başarısız (`ZeroDivisionError`) | Label Studio | [#3355](https://github.com/HumanSignal/label-studio/issues/3355) | Aynı anahtar kare iki kez yazılamaz (kare benzersiz). Dışa aktarma sıfır aralığa bölmez; testte tek anahtar kareli iz var. |
| 5 | Yığın (chunk) sınırlarında takılma, her 4/10/36 karede bekleme | CVAT | [#9519](https://github.com/cvat-ai/cvat/issues/9519) [#1507](https://github.com/cvat-ai/cvat/issues/1507) [#8302](https://github.com/cvat-ai/cvat/issues/8302) | Kare yığını yok. Video yerel dosyadan `veri-media:` ile Range isteğiyle akar ve tarayıcının donanım çözücüsünü kullanır. |
| 6 | 4K / H.265 videoda büyük yığınlar oynatmayı yavaşlatıyor; dosyanın kendisi akıcı oynuyor | CVAT | [#8913](https://github.com/cvat-ai/cvat/issues/8913) | Dosyanın kendisi oynatılır. Çözülemeyen kodek (ör. MPEG-4 Part 2 AVI) için tek seferlik H.264 vekil (proxy) dosya üretilir (ilerleme + iptal). |
| 7 | 20 dakikalık videoda kare yüklemesi dakikalar sürüyor | CVAT | [#4687](https://github.com/cvat-ai/cvat/issues/4687) | Sunucu ve ağ yok. pts tablosu tek ffprobe geçişiyle çıkar, bellekte önbelleklenir; uzun videoda ilerleme gösterilir. |
| 8 | ID değişimi (iki kişi kesişince kimlik takası), parçalı izler | CVAT | [12][19] | Kareden böl, iki izi birleştir, "bu kareden sonra ID'leri takas et" ve ID değiştir. Hepsi geri alınabilir. |
| 9 | İz son anahtar kareden sonra videonun sonuna kadar sürüyor, unutulunca yanlış kutu | CVAT davranışı | [2] | Zaman çizelgesinde iz çubuğu son kareye kadar açıkça çizilir. `O` ile "burada bitir" (`outside`). Dışa aktarmada sonu açık iz sayısı uyarı olarak gösterilir. |
| 10 | SAM2 izlerinde kalıcı üst veri ve sınıf yönetimi yok | SAM2 araçları | [20] | İz = kalıcı ID + sınıf + anahtar kareler, yan JSON'da. Kanca önerileri aynı modele gelir. |
| 11 | Uzun videoda etiketleme yorucu, çok tıklama | FEVA görüşmeleri | [11] | Oynatırken etiket tuşuna iki kez basma, ayarlanabilir tepki süresi, her fare eyleminin kısayolu. |
| 12 | Uzay-zamansal veri kümesi için üretim aracı yok; ffmpeg + YOLO + DeepSORT betikleriyle yapılıyor | AVA | [15] | İz + iz başına aksiyon + 1 Hz anahtar kare kipi tek ekranda. AVA CSV doğrudan yazılır. |
| 13 | Yönlendirilmiş (döndürülmüş) videoda kutular kayık | Genel | [21] | ffprobe döndürme bilgisiyle dik boyut kullanılır (`probeVideo` zaten yapıyor). Kutular gösterilen (döndürülmüş) koordinatta tutulur ve testlenir. |

## 5 Biçimler

### 5.1 Yan dosya (doğruluk kaynağı)

`<video tam adı>.video.json`, videonun yanında. Biçim `veri-etiketleme-video`, sürüm 1. Kare indeksleri 0 tabanlıdır, aralık uçları dahildir. Kutular gösterilen video pikselinde `[x1, y1, x2, y2]` biçimindedir.

```json
{
  "format": "veri-etiketleme-video", "version": 1,
  "video": { "name": "mac.mp4", "frames": 750, "fps": 25, "width": 1280, "height": 720, "durationSec": 30, "vfr": false },
  "videoLabels": ["futbol"],
  "segments": [ { "id": "s1", "label": "kosma", "start": 10, "end": 85, "note": "", "source": "manual", "review": "accepted" } ],
  "events": [ { "id": "e1", "label": "gol", "frame": 300, "source": "manual", "review": "accepted" } ],
  "tracks": [ {
    "id": 1, "label": "insan", "source": "manual", "review": "accepted",
    "keyframes": [ { "frame": 0, "box": [100, 80, 180, 300], "outside": false, "occluded": false },
                   { "frame": 40, "box": [140, 82, 220, 302], "outside": false, "occluded": true },
                   { "frame": 90, "box": [140, 82, 220, 302], "outside": true, "occluded": false } ],
    "actions": [ { "id": "a1", "label": "yurume", "start": 0, "end": 60 } ]
  } ]
}
```

Kurallar:
- **Kare dışı veri:** `frames` dışında kalan segment ve anahtar kareler korunur ama düzenlenmez.
- **Anahtar kareler:** İzde anahtar kare kareleri benzersiz ve sıralıdır.
- **İz görünürlüğü:** İz, ilk anahtar karesinden ilk `outside` anahtar karesine kadar (CVAT gibi) ya da son kareye kadar görünür. `outside`tan sonra gelen görünür bir anahtar kare izi yeniden başlatır.
- **Bilinmeyen alanlar:** Bilinmeyen üst/kayıt alanları korunur.
- **Yazma:** Mevcut desenle: yazmadan önce yeniden oku + `mtimeMs:size` (`LABEL_CONFLICT`), başka programın JSON'u salt okunur (`LABEL_INVALID`), geçici dosya + yeniden adlandır.

### 5.2 Dışa aktarma

| Slot | Biçim | Ayrıntı |
|---|---|---|
| Zamansal | ActivityNet JSON | `database.<video>.{duration, subset, annotations:[{segment:[s,e], label}]}`. `s = pts[start]`, `e = pts[end] + kare süresi` |
| Zamansal | Segment CSV | `video,label,start_frame,end_frame,start_sec,end_sec` + olaylar `video,label,frame,sec` |
| Zamansal | Kare başına | Her video için `<ad>.txt`: bir satır bir kare, çakışan etiketler `+` ile, boş kare `background` |
| Takip | MOTChallenge | `gt/gt.txt`: `frame(1 tabanlı),id,x,y,w,h,1,class,visibility` (`occluded` → 0,5, aksi 1). Ayrıca `gt/labels.txt` ve `seqinfo.ini` [22] |
| Takip | CVAT for video 1.1 XML | `<track id label>` içinde `<box frame xtl ytl xbr ybr outside occluded keyframe>` [23]. Yalnız anahtar kareler ve `outside` kareleri yazılır; CVAT ara değeri kendisi kurar |
| Uzay-zamansal | AVA CSV | Her tam saniye `t` için o karede görünen ve aksiyonu `t` karesini kapsayan iz başına aksiyon başına bir satır. Kutular 0–1'e normalleştirilir, `person_id` = iz ID. Ayrıca `label_map.pbtxt` (`item { name id }`) [14] |
| Hepsi | Kare başına JSON satırı | `{frame, sec, objects:[{id,label,box,occluded,actions}]}`, kanca ve eğitim betikleri için |

## 6 Önerilen mimari

### 6.1 Dosyalar

- **`electron/video.js` (Electron'suz, Node testli):**
  - `listVideos(dir)`
  - `frameTable(file)`: ffprobe `packet=pts_time` → sıralı `Float64Array`, VFR algısı
  - `playableHint(info)`
  - `makeProxy(file, out, {signal, onProgress})`: H.264 MP4, `-fps_mode passthrough`, ses yok
- **`electron/media-protocol.js`:** `veri-media:` işleyicisi tek yerde. Ses (`audio`) ve video (`video`) kendi çözücülerini kaydeder; şema yalnız bir kez `protocol.handle` ile bağlanabildiği için ortaklaştırılır.
- **`electron/video-labels.js` (Node testli):** Yan JSON okuma/yazma, doğrulama, çakışma denetimi.
- **`electron/video-export.js` (Node testli):** Bölüm 5.2'deki tüm biçimler, pts tablosuyla.
- **`electron/video-ipc.js`:** Klasör seç, aç (bilgi + pts tablosu + etiketler + medya URL'si), kaydet, vekil üret/iptal, dışa aktar, kanca.
- **Köprü:** `preload.cjs` ve `src/bridge.ts` → `window.bridge.video`.
- **`src/modules/video/`:**
  - `Screen.tsx`: slot sekmeleri, `PlannedSlots` yok
  - `VideoEditor.tsx`
  - `store.ts`: bileşen dışı, 100 adım geri al, 0,5 sn otomatik kayıt, `close-guard`
  - `video-core.ts` (saf, testli): pts arama, `boxAt`, iz işlemleri, segment satırları
  - `VideoStage.tsx`: `<video>` + kutu tuvali
  - `VideoTimeline.tsx`: cetvel, segment/olay/iz satırları, anahtar kare elmasları, oynatma çizgisi

### 6.2 Kare doğru oynatma

1. **pts tablosu:** Açılışta ana süreç pts tablosunu çıkarır (uzun videoda ilerleme + iptal) ve sayfaya gönderir. Tablo, 3 saatlik 60 fps videoda 648.000 değer, yaklaşık 5 MB eder.
2. **Kareye gitme:** `currentTime = (pts[i] + pts[i+1]) / 2`, son karede `pts[i] + kare süresi / 2`.
3. **Gösterilen kare:** rVFC `mediaTime` gelir, `j = pts ≤ mediaTime` olan en büyük indeks bulunur. Ekrandaki kare numarası her zaman `j`'dir.
4. **Başlangıç kayması:** İlk karede `mediaTime - pts[0]` farkı ölçülür ve aramada kullanılır. Düzenleme listesi (edit list) ve sıfır olmayan `start_time` için gerekir; test videosuyla doğrulanır.
5. **Oynatılamayan dosya:** `<video>` `error` verirse "oynatılamıyor, H.264 kopya üret" düğmesi gelir. Vekil dosya uygulama önbelleğine yazılır, kaynak dosyaya dokunulmaz.

### 6.3 Ekran ve kısayollar

- **Üst şerit:** Dosya, `Kare 120 / 749 · 00:04.800`, fps, VFR rozeti, kayıt durumu.
- **Sahne:** Video sahnesi kalan yüksekliği doldurur. Zaman serisinde yapılan ölçüm düzeltmesi burada da kullanılır.
- **Oynatma şeridi:** Oynat/duraklat, ±1 ve ±10 kare, hız 0,25–4×, aralık döngüsü.
- **Zaman çizelgesi** ve **sağ panel** (Etiketler, Segmentler/İzler, Otomatik ve Dışa aktar, Dosyalar).

| Kısayol | Eylem |
|---|---|
| `Boşluk` | Oynat/duraklat |
| `←` / `→` (`Shift` ile ±10) | Kare adımı |
| `Home` / `End` | Videonun başı / sonu |
| `1`–`9` | Etiket seç; zamansal slotta oynarken iki basış segment açar ve kapatır (tepki süresi ayarı 0–1000 ms) |
| `[` / `]` | Seçili segmentin başını / sonunu bu kareye çek |
| `E` | Olay ekle |
| `N` | Yeni iz (kutu çiz) |
| `K` | Anahtar kare aç/kapa |
| `O` | Burada bitir (`outside`) |
| `C` | Örtülü (`occluded`) |
| `,` / `.` | Önceki / sonraki anahtar kare |
| `Ctrl+Z` / `Y`, `Ctrl+S`, `Delete`, `+` / `-` / `F` | Geri al / yinele, kaydet, sil, çizelge yakınlaştır / uzaklaştır / sığdır |
| `A` / `D` | Önceki / sonraki dosya |

- **Uzay-zamansal kip:** `→` ile 1 sn (ayarlanabilir) ileri gidilir. Görünen her izin yanında aksiyon onay kutuları vardır; işaretlemek o izin aksiyonunu o saniyeyi kapsayacak şekilde genişletir.

### 6.4 Kanca

Kanca, mevcut `prelabel.js` taşıyıcısını kullanır. İstek videonun yolunu ana süreçte taşır (sayfa yol görmez). Yanıt `segments`, `events`, `tracks` içerebilir; hepsi doğrulanır ve `review: pending` gelir. Ölümcül hatada bağlantı temizlenir, geç gelen yanıt başka dosyaya geçildiyse atılır (VLM ve tercih modüllerindeki koruma).

## 7 Aşamalı plan (agy yazar, Claude doğrular)

1. **Brief V1, ana süreç:**
   - `video.js`, `media-protocol.js` (ses dahil, ses testleri geçmeli), `video-labels.js`, `video-export.js`, `video-ipc.js`, köprü tipleri.
   - Gerçek ffmpeg ile üretilen videolarla Node testleri: CFR H.264 B kareli, VFR, VP9 WebM, MPEG-4 Part 2 AVI, döndürülmüş, sıfır olmayan `start_time`.
2. **Brief V2, sayfa çekirdeği + zamansal slot:** Oynatıcı, zaman çizelgesi, dosya listesi, segment/olay araçları, dışa aktarma paneli, 7 dil.
3. **Brief V3, takip slotu:** Kutu izleri, anahtar kare, ara değer, böl/birleştir/ID, MOT ve CVAT XML dışa aktarma düğmeleri.
4. **Brief V4, uzay-zamansal slot:** İz aksiyonları, 1 Hz kip, AVA dışa aktarma.
5. **Her brieften sonra:** Claude diff'i okur, testleri yeniden çalıştırır, CDP uçtan uca testini yazar ve koşturur. agy, Claude'un düzeltmelerini denetler.

**Kapsam dışı (1. aşama):** Döndürülmüş kutu/poligon/maske izleri, uygulama içi izleyici modeli, ses dalga biçimi, çok kameralı eşleme, CVAT XML içe aktarma.

## 8 Test planı

- **Node:**
  - pts tablosu (CFR, VFR, B kare, `start_time`)
  - `boxAt` her kare
  - böl/birleştir/takas
  - yan dosya çakışması ve yabancı JSON
  - her dışa aktarma biçimi için bağımsız okuyucu: Python ile MOT, XML (`ElementTree`), AVA CSV ve ActivityNet
- **CDP (uygulamada):**
  - Kare indeksi bit blokları olarak görüntüye işlenmiş test videosu üretilir; `←`/`→`, arama ve oynatma sonrası tuvalden okunan indeks beklenen kareyle karşılaştırılır.
  - VFR video
  - oynatılamayan AVI → vekil
  - 7 dil 800×560
  - kapatırken kayıt
  - 1 saatlik videoda açılış süresi ve adım gecikmesi

## 9 Açık sorular

- Electron'un Chromium'u bu makinede H.265 (HEVC) çözüyor mu? Donanıma bağlı. Uygulama denemeyle anlar ve çözemezse vekil önerir.
- Kare numarası arayüzde 0 tabanlı gösterilir (CVAT gibi). Kullanıcı 1 tabanlı isterse yalnız gösterim değişir, depolama değişmez.

## 10 Kaynaklar

1. CVAT GitHub, "Data streaming using chunks" PR #1007: https://github.com/cvat-ai/cvat/pull/1007 (özet)
2. CVAT Academy, Track mode: https://www.cvat.ai/academy/track-mode (özet)
3. CVAT belgeleri, Track mode basics: https://docs.cvat.ai/docs/annotation/manual-annotation/modes/track-mode-basics/ (özet)
4. CVAT SAM 2 izleyici: https://docs.cvat.ai/docs/annotation/auto-annotation/segment-anything-2-tracker/ (özet)
5. Label Studio, Video object tracking şablonu: https://labelstud.io/templates/video_object_detector (özet)
6. Label Studio, TimelineLabels: https://labelstud.io/tags/timelinelabels (özet)
7. Label Studio sorun #6593: https://github.com/HumanSignal/label-studio/issues/6593 (özet)
8. Label Studio sorun #6453: https://github.com/HumanSignal/label-studio/issues/6453 (özet)
9. Label Studio topluluk, CSV zamanı uyuşmazlığı: https://community.labelstud.io/t/inconsistent-time-value-in-csv-export-compared-to-the-time-in-timeline-ui/587 (özet)
10. X-AnyLabeling SAM3 video izleme yazısı: https://dev.to/jack_wang_d47b1f7f781c64f/just-added-sam3-video-object-tracking-to-x-anylabeling-33md (özet)
11. FEVA, arXiv 2301.00482: https://arxiv.org/abs/2301.00482 (özet)
12. CVAT iz kimliği düzeltme rehberi: https://mrinalcs.github.io/cvat-tracking-id-correction (özet)
13. Microsoft computervision-recipes, video annotation: https://microsoft.github.io/computervision-recipes/scenarios/action_recognition/video_annotation (özet)
14. AVA indirme ve biçim: https://research.google.com/ava/download.html (özet)
15. Uzay-zamansal veri kümesi yöntemi, arXiv 2204.10160: https://arxiv.org/abs/2204.10160 (özet)
16. CVAT sorunları #9519, #1507, #8302, #8913, #4687: https://github.com/cvat-ai/cvat/issues/9519 (özet)
17. W3C 2021 medya üretim çalıştayı, medya öğesi doğruluğu: https://w3.org/2021/03/media-production-workshop/talks/sacha-guddoy-media-element-accuracy.html (özet)
18. web.dev, requestVideoFrameCallback: https://web.dev/articles/requestvideoframecallback-rvfc (özet)
19. CVAT MOT biçimi: https://docs.cvat.ai/docs/manual/advanced/formats/format-mot (özet)
20. SAMannot, arXiv 2601.11301: https://arxiv.org/abs/2601.11301 (özet)
21. Bu projenin `electron/frames.js` `probeVideo` döndürme işleyişi (kod).
22. TrackEval MOTChallenge biçimi: https://github.com/JonathonLuiten/TrackEval/blob/master/docs/MOTChallenge-Official/Readme.md (özet)
23. CVAT XML biçimi: https://docs.cvat.ai/docs/other/xml_format (özet)
