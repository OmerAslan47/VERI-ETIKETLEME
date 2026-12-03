# 3B etiketleme (sınırlayıcı kutu, nokta bulutu bölütleme, mesh yüzeyi): araştırma ve tasarım raporu

Bu rapor `pointcloud-3d` modülünün üç slotu için hazırlandı: `bbox-3d` (3B sınırlayıcı kutu / küboid), `segmentation-3d` (nokta başına anlamsal ve örnek bölütleme) ve `mesh` (mesh yüzeyinde yüz başına etiket). Kaynaklar 3 Aralık 2026'da web aramasıyla tarandı. Araç ve biçim taramasının büyük kısmı `docs/reports/3B format hazırlama araçları.md` raporunda (2.4, 3.3 ve 5. bölüm) zaten var; burada yalnız etiketlemeye özgü olanlar eklendi. Arama özetinden gelen ve sayfası açılmayan bilgiler "(özet)" diye işaretlidir.

## 1 Amaç

- **Hedef:** `src/modules/pointcloud-3d/index.ts` içindeki üç slot. Bugün modül boş, ekranda "Planlanan özellikler … İleride" görünüyor.
- **1. aşama teslimi:** Yerel bir klasör açan tek bir 3B editör. `bbox-3d` ve `segmentation-3d` aynı nokta bulutu görünümünü ve aynı yan dosyayı paylaşır; `mesh` aynı görünüm motorunu mesh dosyalarıyla kullanır. Slot sekmesi yalnız araç setini değiştirir (video modülündeki gibi).
- **Kapsam:**
  - Kutu: 7 serbestlik dereceli küboid (merkez, boyut, yalnız dikey eksende dönüş), üst/yan/ön izdüşüm panelleri, noktalara sığdırma, önceki kareden kopyalama.
  - Nokta bölütleme: kement (lasso), dikdörtgen ve fırça seçimi, silgi, koruma kipi, etiketlileri gizleme, yükseklik kırpması, kutunun içini boyama, sınıf + örnek kimliği.
  - Mesh: görünen yüzlerde fırça ve kement, açı eşikli bölge doldurma, silgi, koruma kipi, sınıf + örnek kimliği.
- **Dışa aktarma:** OpenPCDet/MMDetection3D özel biçimi, KITTI `label_2` (kalibrasyon dosyası varsa), nuScenes tarzı JSON; SemanticKITTI `.label`, Pointcept `.npy`, etiketli PLY; mesh için yüz etiketli PLY, sınıf gruplu OBJ + MTL ve yüz başına `.npy`.

## 2 Güncel programlar

| Program | Tür | Kutu | Nokta bölütleme | Mesh | Not | Kaynak |
|---|---|---|---|---|---|---|
| CVAT | Açık kaynak (MIT) | Küboid; perspektif + seçili nesneye bağlı üst/yan/ön izdüşüm; eksen okları | Yok (CVAT #8318) | Yok (CVAT #6900) | Ana görünüm ile izdüşümler arasında geçişte kamera sıfırlanıyordu, sonradan düzeltildi | [1][2][3] |
| SUSTechPOINTS | Açık kaynak (GPL-3.0) | Küboid; seçince 3 izdüşüm penceresi (kuş bakışı, yan, arka), her biri iki ekseni ayarlar; `r`/`f` sığdırarak döndürür, çift tık kutuyu içteki noktalara daraltır | Yok | Yok | Bölge büyütme zemine takılıyor, kuş bakışına yakın açı öneriliyor | [4][5] |
| labelCloud | Açık kaynak (GPL-3.0) | "Seç" (ön üst kenar + tekerlekle dönüş) ve "Ger" (4 köşe) kipleri; varsayılan yalnız z dönüşü | Yok | Yok | Python/OpenGL masaüstü; #163 yeniden açınca kutu yüksekliği kayıyor | [6][7] |
| Segments.ai | Ticari | Küboid | Fırça (`b`), poligon (`g`), kutu (`m`), silgi (`e`), koruma kipi (`r`: başka nesnedeki noktaları seçmez), sınırlayıcı küboid (görünümü kutuya kırpar, yükseklik sınırı) | Yok | GPU'lu Chrome önerir; G2'de 3B görünümün takıldığı yazıyor | [8][9] |
| BasicAI | Ticari | Küboid | Kement, poligon, dikdörtgen, tek nokta; nokta ekle/çıkar; etiketsiz noktaları kırmızıyla bulma; model çalıştırma | Yok | | [10] |
| Supervisely | Ticari | Küboid | Var | PLY, STL, OBJ; köşe ve yüz boyama fırçası, yarıçap tekerlekle; köşe başına `class_id`/`object_id` PLY dışa aktarımı | Mesh desteği olan az sayıdaki araçtan | [11] |
| Pointly | Ticari (coğrafi) | Planlı | Segment bulucu + poligon kement; derinliği sınırlayan 3B kutu | Yok | Ağır işi otomatik segment bulucu yapıyor (üretici iddiası) | [12] |
| 3D-BAT | Açık kaynak (MIT) | Web, küboid, kamera + LiDAR | Yok | Yok | TUMTraf veri setlerinde kullanıldı | [13] |
| ScanNet / SSTK | Araştırma (WebGL) | Yok | Yok | Önceden normal tabanlı graf kesimiyle bölünmüş segmentleri sürükleyerek boyama; `*.segs.json` köşe başına segment, `*.aggregation.json` segment grupları | Boyama birimi üçgen değil segment: hızlı | [14][15] |
| SUM Parts | Araştırma | Yok | Yok | Yüz tabanlı fırça, çizgi ve kement; şablon eşleme | Kentsel mesh | [16] |

**Lisans notu:** CVAT, 3D-BAT (MIT) ve ScanNet fikirleri serbestçe izlenebilir. SUSTechPOINTS ve labelCloud GPL: yalnız iş akışı fikri alınır, kod alınmaz.

## 3 Mimari

### 3.1 Görüntüleme

- **Ortak kalıp:** Web tabanlı araçların hepsi (CVAT, SUSTechPOINTS, 3D-BAT, Segments.ai, Xtreme1) WebGL kullanıyor; çoğu three.js ile. Noktalar tek çizim çağrısında `POINTS` olarak, kutular çizgi olarak çiziliyor; seçim ekran uzayında yapılıyor.
- **Bizim yolumuz: bağımlılıksız WebGL2.** İhtiyacımız dar (nokta, çizgi, düz renkli üçgen, kimlik tamponu). Proje bağımlılık eklemiyor (PNG kodlayıcı, Markdown ayrıştırıcı kendi kodumuz); three.js'in sahne grafiği büyük bulutta bize bir şey kazandırmıyor. `src/modules/pointcloud-3d/gl/` altında küçük bir motor: matris matematiği (Node testli), yörünge kamerası, nokta/çizgi/mesh programları.
- **Renk ve etiket GPU'da:** Konumlar tek `Float32Array` (orijin çıkarılmış, orijin float64 olarak ayrı), sınıf + örnek tek `Uint32Array` niteliği. Renk, gölgelendiricide sınıf kimliğinden palet dokusuyla bulunur. Etiket değişince yalnız değişen aralık `bufferSubData` ile yüklenir: 5 milyon noktada bütün buluta yeniden renk hesaplamak gerekmez.
- **Renk kipleri:** sınıf, yükseklik (z), yoğunluk, dosyadaki RGB. Nokta boyu ayarlanır (seyrek bulut sorunu, FiftyOne #4204).
- **Nokta seçimi:** CPU'da tüm noktalar MVP matrisiyle ekrana izdüşürülür, kement/dikdörtgen/fırça çokgeniyle sınanır. Seçim derinlik boyunca bir silindir gibi çalışır (literatürdeki alışılmış kement; [17]). Derinliği sınırlamak için iki araç: yükseklik kırpması (en az/en çok z) ve "yalnız seçili kutunun içi".
- **Mesh seçimi:** Kimlik tamponu: her üçgen kendi yüz kimliğiyle ekran dışı bir çerçeve tamponuna çizilir, fırça ya da kement alanı `readPixels` ile okunur. Böylece yalnız görünen yüzler boyanır (Supervisely ve SUM ile aynı davranış) ve 1 milyon yüzde de tıklama başına iş sabit kalır.
- **Mesh bölge doldurma:** ScanNet'in segment fikrinin hafif bir hâli: tıklanan yüzden komşu yüzlere, normaller arasındaki açı eşikten (varsayılan 30°) küçük kaldıkça yayılır. Ön bölütleme dosyası gerektirmez.

### 3.2 Kutu (küboid) modeli

- **Çerçeve:** LiDAR çerçevesi, x ileri, y sol, z yukarı (OpenPCDet ve MMDetection3D'nin ortak tanımı). Kutu: geometrik merkez `[x, y, z]`, boyut `[dx, dy, dz]` (uzunluk x yönünde, genişlik, yükseklik), `yaw` radyan, +x'ten başlar, yukarıdan bakınca saat yönünün tersine artar. Diğer biçimlere çeviri yalnız dışa aktarıcıda ve testli.
- **Neden 7 serbestlik:** labelCloud'un varsayılanı ve bütün sürüş veri setleri yalnız dikey eksende dönüş kullanıyor. Eğik kutular (9 serbestlik) kapsam dışı.
- **Oluşturma:** Kuş bakışı görünümde sürükleyerek dikdörtgen çiz; yükseklik, tabandaki noktaların en küçük ve en büyük z'sinden otomatik bulunur. Ya da bir noktaya tıkla: sınıfın son kutusunun boyutuyla yeni kutu.
- **Düzenleme:** Seçili kutu için üst, yan ve ön izdüşüm panelleri (CVAT ve SUSTechPOINTS düzeni). Panellerde kutunun çevresindeki noktalar 2B tuvale çizilir; kenar ve köşe sürüklenerek boyut, üst panelde tutamakla dönüş ayarlanır. Klavye: hareket, döndürme (1°, Shift ile 15°), sığdırma.
- **Noktalara sığdırma:** Kutunun yönü korunur; kutu kendi çerçevesinde içindeki noktaların sınırlarına daraltılır (SUSTechPOINTS'in çift tık daraltması).
- **Önceki kareden kopyala:** Klasör bir kare dizisi sayılır; önceki karenin kutuları aynı kimliklerle kopyalanır (Xtreme1 #221 isteği).
- **Kalite ipuçları:** Her kutunun içindeki nokta sayısı gösterilir; boş kutu uyarı alır.

### 3.3 Nokta bölütleme modeli

- **Nokta başına 32 bit:** alt 16 bit sınıf kimliği (0 = etiketsiz), üst 16 bit örnek kimliği (0 = örnek yok). SemanticKITTI `.label` düzeninin aynısı; yan dosya doğrudan bu biçimde tutulur.
- **Sınıflar klasörde:** `pc3d-classes.json` (kimlik 1–255, ad, renk). Kutu etiketleri de aynı listeden seçilir: tek sözlük. Dosya yoksa editör bir sürüş şablonuyla oluşturmayı önerir.
- **Araçlar:** kement (`L`), dikdörtgen (`R`), fırça (`B`, ekran pikseli yarıçapı), silgi (`E`), koruma kipi (başka sınıfa ait noktaların üzerine yazmaz), etiketlileri gizle (`H`), yeni örnek (`N`), seçili kutunun içini boya. Geri al / yinele farklarla: değişen indeksler + eski değerler (100 adım, 64 MB).
- **Sayılar:** sınıf başına nokta sayısı, etiketli yüzde, etiketsiz noktaları vurgulama (BasicAI'deki "etiketsiz noktaları bul").

### 3.4 Mesh modeli

- **Okuma:** PLY (ASCII, ikili küçük/büyük endian; `vertex` + `face` liste öğesi), OBJ (`v`, `f`; çokgenler yelpazeyle üçgenlenir, `vt`/`vn` atlanır), STL (ikili ve ASCII). Köşe rengi varsa gösterilir, doku gösterilmez.
- **Yüz başına 32 bit:** aynı sınıf/örnek düzeni, kaynak dosyadaki yüz (çokgen) başına. Üçgenleme yalnız ekranda; `triFace` dizisi üçgeni kaynak yüze bağlar, böylece dörtgenli bir PLY'de etiket dörtgene yazılır.
- **Araçlar:** fırça (`B`), kement (`L`), açı eşikli doldurma (`G`), silgi (`E`), koruma kipi, yeni örnek (`N`), etiket saydamlığı.

## 4 Kullanıcı sorunları ve çözümleri

Kaynak: önceki 3B raporunun 5. bölümü (40 kaynak, 34'ü GitHub konusu) ve bu taramada eklenenler.

| # | Sorun | Örnek | Bizim çözümümüz |
|---|---|---|---|
| 1 | Kutu kuralları araçtan araca değişiyor, dışa aktarımda boyutlar yer değiştiriyor | MMDetection3D #443 (dönüş yönü), Datumaro #1578 (KITTI'de h ve w yer değiştirmiş), SUSTechPOINTS #193 (dışa aktarılan KITTI etiketleri OpenPCDet'i çökertiyor) | Tek iç kural (3.2), her dışa aktarıcı ayrı ve testli; KITTI dönüşümü Python'da OpenPCDet formülleriyle bağımsız denetlenir |
| 2 | Yeniden açınca kutu kayıyor | labelCloud #163 | Yan dosyada float64 ondalıklı değerler; gidiş-dönüş testi bayt bayt aynı kutuyu ister |
| 3 | Büyük bulutta tarayıcı takılıyor ya da çöküyor | SUSTechPOINTS #220 (200. karede çökme), Segments.ai G2 yorumu, Hitachi editörü #174 | Tek açık kare; önceki karenin tamponları bırakılır; GPU'da palet ile renk; 5 milyon noktalık performans hedefleri (6. bölüm) uygulamada ölçülür |
| 4 | Nokta bölütleme hiç yok ya da renge gömülü | CVAT #8318, FiftyOne #4204 | Ayrı 32 bitlik etiket dosyası; renk kipleri etiketten bağımsız |
| 5 | Seçim zemine ya da arkadaki nesnelere taşıyor | SUSTechPOINTS belgesi (bölge büyütme zemine takılıyor), Segments.ai'nin sınırlayıcı küboidi, Pointly'nin derinlik kutusu | Yükseklik kırpması, kutunun içini boyama, koruma kipi, etiketlileri gizleme |
| 6 | Kareler arası kopyalama yok ya da ücretli sürümde | Xtreme1 #221 | Önceki kareden kutuları kopyala (aynı kimlikler) |
| 7 | Mesh etiketleme yok ya da dokuyu bozuyor | CVAT #6900, Open3D #6954 | Mesh hiç yeniden yazılmaz; etiket ayrı dosyada, dışa aktarma yeni klasöre |
| 8 | NaN'lı (düzenli) PCD'de nokta sırası kayıyor | Önceki raporda `organized` uyarısı | Editör satırları atmaz; konumsuz noktalar gizlenir ama etiket dizisinde yerini korur, böylece `.label` kaynak dosyanın satır sırasıyla hizalı kalır |
| 9 | Başka program dosyayı değiştirince etiketler bozuluyor | Diğer modüllerdeki `LABEL_CONFLICT` deneyimi | `mtimeMs:size` damgası; kaynak bulutun nokta sayısı değişirse `LABEL_INVALID`, eski etiket dosyasının üzerine yazılmaz |

## 5 Biçimler

### 5.1 Yan dosyalar (doğruluk kaynağı)

Nokta bulutu başına `<bulut tam adı>.pc3d.json` (yalnız kutu ya da bölütleme varsa yazılır):

```json
{
  "format": "veri-etiketleme-pc3d",
  "version": 1,
  "frame": "lidar",
  "points": 120000,
  "cuboids": [
    { "id": 1, "label": "car", "center": [12.31, -3.2, -0.85], "size": [4.4, 1.85, 1.6], "yaw": 0.31 }
  ],
  "segmentation": { "file": "000001.bin.label", "stamp": "1764760000000:480000", "instances": [{ "id": 1, "classId": 1 }] }
}
```

- `points` kaynak dosyanın satır sayısıdır (konumsuz satırlar dahil). Açarken tutmazsa `LABEL_INVALID`: etiketler yanlış noktalara düşmesin.
- `<bulut tam adı>.label`: küçük endian `uint32`, satır başına bir değer, alt 16 bit sınıf, üst 16 bit örnek.
- Bilinmeyen alanlar korunur, değişmemiş dosya yeniden yazılmaz, yazım geçici dosya + yeniden adlandırma, çakışmada `LABEL_CONFLICT`. Önce `.label` yazılır, sonra damgasıyla JSON.

Mesh başına `<mesh tam adı>.mesh.json` (`veri-etiketleme-mesh`, v1, `faces`, `vertices`, `file`, `stamp`, `instances`) ve `<mesh tam adı>.facelabel` (kaynak yüz başına `uint32`, aynı düzen).

Klasör başına `pc3d-classes.json`: `{ "format": "veri-etiketleme-pc3d-classes", "version": 1, "classes": [{ "id": 1, "name": "car", "color": "#e6194b" }] }`; kimlik 1–255 benzersiz, ad benzersiz ve 1–64 karakter.

### 5.2 Dışa aktarma

Seçilen klasörde yeni `pc3d-labels` (`-2`, `-3` …) klasörü açılır. `review: "pending"` olan kutular dışlanır (ileride kanca için).

| Slot | Biçim | İçerik | Bağımsız okuyucu |
|---|---|---|---|
| bbox-3d | OpenPCDet / MMDetection3D özel | `labels/<kare>.txt`: `x y z dx dy dz yaw sınıf`, `ImageSets/all.txt` | numpy `loadtxt` + dosya sayısı |
| bbox-3d | KITTI `label_2` | Yalnız klasörde `calib/<kare>.txt` (P2, R0_rect, Tr_velo_to_cam) varsa: `type 0 0 alpha x1 y1 x2 y2 h w l x y z ry` kamera çerçevesinde, taban ortası; kalibrasyonu olmayan kareler sayılıp atlanır | Python'da OpenPCDet'in `boxes3d_kitti_camera_to_lidar` formülüyle geri çevirip ≤1e-4 eşleşme |
| bbox-3d | nuScenes tarzı JSON | `sample_annotation.json`: `sample_token` (kare adı), `translation`, `size` (w, l, h), `rotation` (dördey w, x, y, z), `category_name`, `instance_token`; sensör çerçevesinde (ego pozu yok, dosyada yazar) | Python'da dördeyden yaw'a geri çevirme |
| segmentation-3d | SemanticKITTI | `sequences/00/labels/<kare>.label` + `label_map.json` | `np.fromfile(..., '<u4')` & 0xFFFF / >> 16 |
| segmentation-3d | Pointcept | `<kare>/coord.npy` (float32 N×3), `segment.npy` (int32, etiketsiz -1), `instance.npy` (int32, -1), varsa `strength.npy`, `color.npy` | `np.load` |
| segmentation-3d | Etiketli PLY | ikili küçük endian, `x y z` float32, sınıf rengiyle `red green blue`, `label` ushort, `instance` ushort | plyfile |
| mesh | Yüz etiketli PLY | kaynak köşeler ve çokgen yüzler, yüz öğesinde `label` ve `instance` | plyfile |
| mesh | OBJ + MTL | sınıf başına `g`/`usemtl` grubu, `.mtl`'de sınıf renkleri; etiketsiz yüzler `unlabeled` grubunda | küçük bağımsız Python OBJ okuyucusu |
| mesh | NumPy | `<mesh>_face_labels.npy` (int32), `<mesh>_face_instances.npy` (int32) | `np.load` |

## 6 Önerilen mimari

### 6.1 Dosyalar

| Yol | Ne |
|---|---|
| `electron/pc3d.js` | Electron'suz: klasör tarama (bulutlar ve meshler ayrı), sınıf şeması, yan dosya okuma/yazma ve denetimi, ekran tamponu paketleme (orijin çıkarılmış float32 konumlar, yoğunluk, RGB, gizli satır maskesi) |
| `electron/mesh.js` | Electron'suz: PLY/OBJ/STL mesh okuyucu (yüzler, üçgenleme, `triFace`) |
| `electron/pc3d-export.js` | Electron'suz: 5.2'deki 9 biçim |
| `electron/pc3d-ipc.js` | `pc3d:*` kanalları, `window.bridge.pc3d` |
| `electron/pointcloud.js` | Ek seçenek: `keepNonFinite` (satır sırası korunur); varsayılan davranış değişmez |
| `scripts/verify-pc3d.py` | Bağımsız okuyucular (numpy, plyfile; `C:\venvs\v3d`) |
| `src/modules/pointcloud-3d/gl/*.ts` | Matris, kamera, WebGL2 motoru |
| `src/modules/pointcloud-3d/pc3d-core.ts` | Saf: kutu geometrisi, sığdırma, seçim, etiket farkları, mesh doldurma; dışa aktarıcıyla eşlik testli |
| `src/modules/pointcloud-3d/store.ts`, `Screen.tsx`, `Pc3dEditor.tsx`, `Pc3dView.tsx`, `CuboidViews.tsx` | Sayfa |

### 6.2 Veri yolu

Ana süreç kareyi `readPointCloud(..., { keepNonFinite: true })` ile okur, ekran tamponunu paketler ve IPC ile `Float32Array`/`Uint32Array` olarak gönderir (yapılandırılmış kopya). Sayfa dosya yolu görmez: `folderId` + `index` gönderir. Kayıt: kutular JSON, etiketler tek `Uint32Array` (yalnız kirliyse, 1 sn gecikmeli otomatik kayıt; kapanışta `close-guard.ts`).

### 6.3 Test sözleşmesi (CDP için)

- Görünüm tuvali `.pc3d-view canvas`: `data-points` (çizilen nokta), `data-faces` (mesh), `data-mvp` (16 sayı, sütun düzeni; testler bir 3B noktanın ekran yerini bununla hesaplar), `data-mode` (`perspective` / `top`), `data-color-mode`.
- Editör kökü `.pc3d-editor`: `data-file`, `data-slot`, `data-cuboids` (JSON: id, label, center, size, yaw, inside), `data-selected`, `data-label-counts` (JSON: sınıf kimliği → sayı), `data-labeled`, `data-last-op-ms` (son seçim/boyama süresi), `data-save` (`idle` / `saving` / `saved` / `error`), `data-load-ms` (açma süresi).
- İzdüşüm panelleri `.pc3d-proj[data-axis="top|side|front"]`.

### 6.4 Performans hedefleri (uygulamada ölçülecek)

| Ölçü | Hedef |
|---|---|
| 5 milyon noktalık `.bin` açma (okuma + paket + IPC + GPU) | ≤ 6 sn, ana sürecin olay döngüsü ≤ 100 ms bekler |
| 5 milyon noktada kement seçimi | ≤ 300 ms |
| 5 milyon noktada CDP fare olayıyla döndürme | olay başına ≤ 50 ms |
| 5 milyon noktada etiket kaydı | ≤ 1 sn |
| 1 milyon yüzlü mesh açma | ≤ 5 sn |
| 1 milyon yüzde fırça adımı | ≤ 50 ms |
| Editör sınırı | 20 milyon nokta, 5 milyon yüz (üstü `PC_TOO_LARGE`) |

## 7 Aşamalı plan (agy yazar, Claude doğrular)

1. **P1 ana süreç:** `pc3d.js`, `mesh.js`, `pc3d-export.js` + Node testleri, `pc3d-ipc.js`, köprü, `keepNonFinite`, `verify-pc3d.py`.
2. **P2 sayfa çekirdeği + `bbox-3d`:** WebGL2 motoru, kamera, mağaza, ekran, küboid araçları ve izdüşüm panelleri, 7 dil.
3. **P3 `segmentation-3d`:** seçim araçları, etiket tamponu, geri alma, sayaçlar.
4. **P4 `mesh`:** mesh görünümü, kimlik tamponu, fırça/kement/doldurma.

Her adımdan sonra: diff okunur, `npm test`, `tsc`, `npm run build`, uygulamada CDP denemesi.

## 8 Test planı

- **Birim:** okuyucular (NaN satırları, dörtgen yüzler, OBJ negatif indeksler, STL ikili/ASCII, bozuk girdiler), yan dosya güvenliği (`LABEL_INVALID`, `LABEL_CONFLICT`, bilinmeyen alanlar, nokta sayısı değişimi), her dışa aktarma biçimi, matris/kamera (izdüşüm ve geri izdüşüm), kutu geometrisi (köşeler, içerme, sığdırma), seçim (kement içindeki noktalar), mesh doldurma.
- **Bağımsız okuyucu:** `scripts/verify-pc3d.py` 9 biçimi numpy ve plyfile ile okur; bilerek bozulan kopyaları yakaladığı gösterilir.
- **Uçtan uca (CDP):** her slot için ayrı paket: kutu çizme, sığdırma, izdüşüm panelinde boyut ve dönüş, önceki kareden kopyalama, kayıt + yeniden açma; kement/fırça/silgi/koruma/gizleme/kutunun içini boyama + `.label` dosyasını Node'da okuma; mesh fırça/kement/doldurma + `.facelabel`; dışa aktarma ve Python okuyucuları; 7 dil 800×560 taşma ve ham anahtar; 5 milyon nokta ve 1 milyon yüz performansı; çizimin gerçekten ekranda olduğu `Page.captureScreenshot` ile.

## 9 Kapsam dışı (1. aşama)

- LAS/LAZ/COPC, E57, glTF/GLB, Gaussian splat okuma.
- Kamera görüntüsü füzyonu ve kalibrasyon önizlemesi (KITTI dışa aktarımı dışında kalibrasyon kullanılmaz).
- 9 serbestlik dereceli (eğik) kutular, kare dizilerinde ara değerli izler (yalnız kopyalama var).
- Model kancası / yapay zekâ ön etiketleme, RANSAC zemin ayırma, nokta bulutunda bölge büyütme, ön bölütleme (süper nokta) dosyaları.
- 20 milyon noktadan büyük bulutlar için oktree/LOD akışı.
- Mesh dokusunun gösterimi ve köşe başına etiket dışa aktarımı.

## 10 Kaynaklar

1. CVAT 3D çalışma alanı belgesi: https://docs.cvat.ai/docs/annotation/annotation-editor/3d-task-workspace/
2. CVAT nokta bulutu güncellemesi (kamera sıfırlama düzeltmesi, özet): https://www.cvat.ai/resources/blog/point-cloud-annotation-update
3. CVAT FERNRIDE vaka çalışması (eksen okları, özet): https://www.cvat.ai/case-study/fernride
4. SUSTechPOINTS: https://github.com/sustech-isus/SUSTechPOINTS
5. SUSTechPOINTS Gitee belgesi (3 izdüşüm, bölge büyütme ve zemin, özet): https://gitee.com/cswangrf/SUSTechPOINTS
6. labelCloud: https://github.com/ch-sa/labelCloud ve belgesi https://ch-sa.github.io/labelCloud
7. labelCloud makalesi: https://arxiv.org/abs/2103.04970
8. Segments.ai nokta bulutu bölütleme arayüzü: https://docs.segments.ai/how-to-annotate/label-3d-point-clouds/3d-point-cloud-segmentation-interface
9. Segments.ai G2 yorumları: https://www.g2.com/products/segments-ai/reviews
10. BasicAI bölütleme belgesi: https://docs.basic.ai/docs/segmentation
11. Supervisely mesh araçları: https://docs.supervisely.com/labeling/labeling-toolbox/meshes
12. Pointly (özet): https://www.gim-international.com/case-study/pointly-how-to-unlock-the-power-of-point-cloud-data
13. 3D-BAT: https://arxiv.org/pdf/1905.00525 ve TUMTraf V2X: https://arxiv.org/pdf/2403.01316
14. ScanNet makalesi (WebGL segment boyama): https://arxiv.org/pdf/1702.04405
15. SSTK tarama etiketleme hattı: https://github.com/smartscenes/sstk/wiki/Scan-Annotation-Pipeline
16. SUM Parts: https://arxiv.org/html/2503.15300v2
17. Nokta bulutu etiketlemede bakış açısı önerisi (kement = silindir seçimi): https://arxiv.org/html/2602.10871v1
18. OpenPCDet özel veri seti biçimi: https://github.com/open-mmlab/OpenPCDet ve MMDetection3D: https://mmdetection3d.readthedocs.io/en/latest/advanced_guides/customize_dataset.html
19. Önceki rapor: `docs/reports/3B format hazırlama araçları.md` (araç tablosu, etiket biçimleri, 40 kaynaklı kullanıcı sorunları)
