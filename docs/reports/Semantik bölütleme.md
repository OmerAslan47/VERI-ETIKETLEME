# Semantik bölütleme: açık kaynak ve ticari araçlar, biçimler ve `image-2d` için mimari

Bu rapor `VERI-ETIKETLEME` uygulamasının 2B görüntü etiketleme modülündeki (`image-2d`) son planlı yuva olan `semantic` (piksel boyayarak semantik bölütleme) için hazırlanmıştır. Araştırma tarihi 2 Aralık 2026'dır. Kaynak listesinde (bölüm 10) doğrudan açılıp okunan sayfalar `(checked)`, yalnızca arama özetinden veya genel standart bilgisinden gelen noktalar `(unverified)` olarak işaretlenmiştir.

## 1 Amaç

- `image-2d` modülünün beş yuvası (`classification`, `bbox`, `polygon`, `obb`, `keypoint`) hazırdır; kalan tek yuva `semantic`'tir.
- Bu çalışma, mevcut 2B editörün (`Canvas.tsx`, `store.ts`, `electron/labelme.js`) üstüne piksel tabanlı semantik maske boyama yeteneğinin nasıl ekleneceğini belirler.
- **1. aşama teslimi:** Sıfır harici bağımlılıkla (`node:zlib`) 8-bit indeksli PNG maske depolama ve çakışma korumalı yan dosya kaydı; fırça, silgi, dolgu kovası, poligondan maske, `ignore (255)` sınıfı, saydamlık ve mevcut etiketleri koruma (`preserve`) kipi; kirli dikdörtgen (dirty-rect) çizimi ve yama tabanlı geri alma ile 4K görüntülerde akıcı çalışma; üç dışa aktarım biçimi (indeksli PNG + palet, COCO RLE, konturdan YOLO-seg).
- Uygulama içine yapay zekâ modeli gömülmez ve indirilmez; model yardımı yalnızca mevcut yerel kanca kalıbıyla (`prelabel.js`: loopback HTTP veya Python stdio) 2. aşamada bağlanır.

## 2 Güncel programlar

Açık kaynak araçların lisansları doğrudan depolarındaki `LICENSE` dosyalarından, son sürümler ve arşiv durumları GitHub `/releases` sayfalarından okunmuştur (2 Aralık 2026).

| Program | Tür | Lisans | Son sürüm ve tarih | Semantik maske desteği | Arşiv / durum | Kaynak |
|---|---|---|---|---|---|---|
| CVAT | Açık kaynak | MIT | `v2.84.0`, 2026-11-24 | Fırça, silgi, poligondan maske (ekle/çıkar), alttaki pikselleri silme, z-sırası, RLE maske, PASCAL VOC/COCO/Datumaro dışa aktarım, Nuclio AI araçları | Etkin | [1][2][20] |
| Label Studio | Açık kaynak | Apache-2.0 | `1.23.2`, 2026-09-29 (`nightly` 2026-12-02) | `BrushLabels` (RGBA RLE), `BitmaskLabels` (base64 PNG), `MagicWand`, ML backend `/predict`, PNG/NumPy/COCO dışa aktarım | Etkin | [3][4][21][22][L1][L3] |
| LabelMe | Açık kaynak | GPL-3.0 | `v7.11.1`, 2026-11-25 | 5.x'ten beri `shape_type: "mask"` (kutu kırpması + base64 PNG), SAM tabanlı AI maske; elle fırça aracı yok | Etkin | [5][6][U2] |
| X-AnyLabeling | Açık kaynak | GPL-3.0 | `v4.3.4`, 2026-11-26 | Maskeler JSON poligonu olarak tutulur; `custom_to_mask` / `mask_to_custom` ile ikili/renkli PNG dönüştürme, SAM/SAM2/SAM3; elle fırça yok | Etkin | [7][8][23] |
| napari | Açık kaynak | BSD-3-Clause | `v0.10.1rc2`, 2026-11-23 | N-boyutlu tam sayı `Labels` katmanı; fırça, silgi, dolgu kovası (`contiguous`), `preserve_labels`, geri alma | Etkin | [9][10][24] |
| ISAT with segment anything | Açık kaynak | Apache-2.0 | `v1.5.2`, 2025-12-31 | SAM/SAM2/SAM3 ile etkileşimli bölütleme; poligon JSON ve indeksli PNG maske dışa aktarımı | Etkin | [11][12] |
| PixelAnnotationTool | Açık kaynak | LGPL-3.0 | `v1.5.0`, 2022-11-21 | Fırça + OpenCV Watershed tabanlı semantik maske boyama, indeksli ve renkli PNG kaydı | Arşivlenmemiş ama 4 yıldır sürüm yok (durgun) | [13][14] |
| Segments.ai | Ticari (SaaS) | Ticari (Python SDK açık) | Sürekli bulut sürümü | `segmentation-bitmap` (32-bit RGBA PNG), ML tabanlı Superpixels / Autosegment, 8-bit `semantic` PNG / `semantic-color` / COCO panoptic dışa aktarım | Etkin | [27][U3] |
| Supervisely | Ticari (SaaS/Kurumsal) | Ticari (Python SDK açık) | Sürekli bulut/kurumsal sürüm | `bitmap` (zlib+PNG base64 + `origin`), fırça, silgi, akıllı araç, `masks_machine` PNG içe/dışa aktarım | Etkin | [25][U4] |

**Lisans notu:** LabelMe ve X-AnyLabeling GPL-3.0, PixelAnnotationTool LGPL-3.0 lisanslıdır. Bu projelerden kod kopyalanmaz; yalnızca dosya biçimleri ve kullanıcı akışları incelenir. CVAT (MIT), Label Studio (Apache-2.0) ve napari (BSD-3-Clause) fikir ve mimari inceleme açısından temizdir; uygulamamızda kendi hafif TypeScript/Node kodumuz yazılır.

## 3 Mimari

### 3.1 CVAT

- **Veri modeli ve kayıt örneği:** CVAT maskeleri tam görüntü boyutunda saklamak yerine maskeyi çevreleyen en dar dikdörtgen (`left`, `top`, `width`, `height`) içinde satır öncelikli ikili RLE dizisi olarak tutar (`unverified`, arama özetinden [U1]). `cvat-core` API/SDK tarafında RLE dizisinin son 4 elemanı `[left, top, right, bottom]` sınır kutusudur; CVAT XML dışa aktarımında ise sınırlar öznitelik olarak yer alır:

```json
{
  "type": "mask",
  "label_id": 2,
  "frame": 0,
  "z_order": 0,
  "source": "manual",
  "points": [17, 10, 27, 15, 79, 304, 118, 343]
}
```

*(Not: Yukarıdaki JSON nesnesi arama özetindeki `cvat-core` RLE + `[xtl, ytl, xbr, ybr]` kuralından kurulmuştur; CVAT'ın dahili `object-utils.ts` dosyası açılmadığı için alan adları `unverified` [U1].)*

- **Depolama düzeni:** İstemci-sunucu mimarisi kullanır (Django + PostgreSQL + Redis + React/TypeScript `cvat-ui` ve `cvat-canvas`). Kareler sunucuda öbekler (chunk) hâlinde tutulur, maskeler veri tabanında `LabeledShape` kaydıdır; PASCAL VOC, COCO ve Datumaro dışa aktarımları sunucuda üretilir.
- **Arayüz akışı ve kısayollar:** Resmi fırça kılavuzundan (`site/content/en/docs/annotation/manual-annotation/shapes/annotation-with-brush-tool.md` [20], `checked`):
  - Sol denetim şeridinden **Brush** seçilir, sınıf atanıp **Shape** düğmesine basılır; üstte taşınabilir bir fırça çubuğu açılır.
  - Araçlar: **Save mask** (`N` tuşu — maskeyi nesne kenar çubuğuna kaydeder), **Save mask and continue** (kaydedip hemen yeni maskeye geçer), **Brush**, **Eraser**, **Add poly** (poligondan maskeye), **Remove poly** (poligon alanı çıkarma), **Brush size** (piksel), **Brush shape** (daire veya kare), **Remove underlying pixels** (alttaki diğer maskelerin çakışan piksellerini otomatik siler), **Hide mask** (maskeyi geçici gizler), sınıf açılır listesi.
  - Fırça aracı çok parçalı (ör. ağaç arkasında bölünmüş araba) ve iç delikli nesneleri destekler.
- **Büyük girdiler:** Maske yalnızca dolu sınırlayıcı kutu (ROI) kırpması olarak saklanır; görüntüler sunucudan sıkıştırılmış kare yığınları olarak akar. Ancak tek görevde çok sayıda yoğun maske ve katman biriktiğinde tarayıcı belleği ve z-sırası çakışma maliyeti artar [15].
- **ML kancası:** CVAT **AI Tools** (Nuclio sunucusuz işlevleri) üzerinden etkileşimli tıklama/kutu veya otomatik bölütleme çalıştırır; model çıktısı RLE maske veya poligon olarak editöre döner [20].

### 3.2 Label Studio

- **Veri modeli ve iki maske etiketi:** Yerel kurulu `label_studio_sdk` 2.1.2 (`label_interface/control_tags.py` [L3], `converter/brush.py` [L1], `checked`) ve belge sayfaları (`labelstud.io/tags/brushlabels` [21], `labelstud.io/tags/bitmasklabels` [22]) iki ayrı kontrol etiketi gösterir:
  1. **`BrushLabels` (`format: "rle"`):** Fırça ve `MagicWand` araçları bunu üretir. Maskeyi `@thi.ng/rle-pack` bit akışı algoritmasıyla kodlanmış `0..255` tam sayı dizisi olarak JSON içine gömer (`brush.py` [L1]). Kritik tasarım detayı: kodlanan tampon 1 kanallı ikili maske değil, **tam görüntü boyutunda 4 kanallı RGBA dizisidir (`height × width × 4`)**; maske yalnızca alfa kanalından (`[:, :, 3]`) okunur (`brush.py` satır 127 [L1]). Başlıkta 32-bit eleman sayısı, 5-bit `wordSize-1` ve dört adet 4-bit `rleSizes-1` bulunur.
  2. **`BitmaskLabels` (`imageDataURL`):** Tek piksel hassasiyetli bölütleme için eklenmiştir (`smoothing="false"` önerilir). Maskeyi şeffaf zemin üstünde siyah pikseller içeren `data:image/png;base64,...` dizesi olarak saklar (`control_tags.py` `BitmaskLabelsTag` [L3]).

Gerçek şema kurallarına uygun (`control_tags.py` [L3]) iki minimal JSON örneği:

```json
{
  "id": "b1",
  "from_name": "tag",
  "to_name": "image",
  "type": "brushlabels",
  "original_width": 640,
  "original_height": 480,
  "image_rotation": 0,
  "value": {
    "format": "rle",
    "rle": [0, 18, 192, 0, 7, 35, 119, 255],
    "brushlabels": ["Car"]
  }
}
```

```json
{
  "id": "bm1",
  "from_name": "tag",
  "to_name": "image",
  "type": "bitmasklabels",
  "original_width": 640,
  "original_height": 480,
  "value": {
    "format": "base64",
    "imageDataURL": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "bitmasklabels": ["Car"]
  }
}
```

- **Depolama düzeni:** Tüm sonuçlar görev JSON'u içinde veri tabanında (SQLite/PostgreSQL) tutulur. Dışa aktarımda `label_studio_sdk` (`brush.py` [L1], `brush_to_coco.py` [L2]) RLE'yi 4 kanallı NumPy dizisine açar, alfa kanalını tekil `.png`/`.npy` dosyalarına yazar veya `cv2.findContours(..., RETR_EXTERNAL, CHAIN_APPROX_SIMPLE)` ile COCO poligonuna çevirir.
- **Arayüz akışı ve kısayollar:** React/MobX + Konva tuval üstünde her fırça bölgesi ayrı bir nesnedir. Aynı piksel birden fazla bölge tarafından boyanabilir; piksellerin tek sınıfa ait olduğu yerleşik semantik dışlayıcı kip yoktur (sorun `#1464` [16]).
- **Büyük girdiler:** Yüksek çözünürlüklü görüntülerde her bölge için tam `H × W × 4` RGBA RLE dizisi JSON gövdesini megabaytlarca şişirir; veri tabanı filtrelemesi yavaşlar (`#1710` [16]). `BitmaskLabels` PNG sıkıştırmasıyla yükü hafifletir ama yine de JSON içine base64 gömer.
- **ML kancası:** Flask tabanlı `label-studio-ml-backend` (`POST /predict`) aynı `brushlabels` RLE veya `bitmasklabels` PNG data URL formatında ön etiket döndürür.

### 3.3 İncelenen diğer araçların mimari notları

- **LabelMe 5.x–7.x (`shape_type: "mask"`):** `points` alanında iki karşı köşe (`[[x1, y1], [x2, y2]]`) ve `mask` alanında bu kutuya kırpılmış ikili maskenin base64 PNG dizesini saklar (`unverified`, raw `label_file.py` ve `_label_file.py` 404 döndü; arama özetinden [U2]). Elle fırça boyama yerine ağırlıklı olarak SAM tabanlı otomatik maske üretimi için tasarlanmıştır; kesirli sınır yuvarlama (`#2479`) ve `uint8`/`bool` uyumsuzlukları (`#1569`) yaşanmıştır [17].
- **X-AnyLabeling (`label_converter.py` [23], `checked`):** Yerleşik fırça aracı yoktur; maskeler LabelMe JSON'unda poligon olarak tutulur. `custom_to_mask` poligonları ikili veya renkli `.png` dosyasına çizer (`cv2.imencode(".png", ...)`), `mask_to_custom` ise PNG maskeden `cv2.findContours` + `cv2.approxPolyDP` (`epsilon_factor` ile) kullanarak poligon üretir.
- **napari (`Labels` katmanı [24]):** Tüm görüntü tek bir tam sayı dizisidir (`uint8`/`int32`, `0` = arka plan). Fırça, silgi, dolgu kovası (`contiguous` seçeneğiyle yalnız bitişik veya tüm eşleşen pikseller) ve mevcut etiketlerin üstüne yazmayı engelleyen `preserve_labels` (`b` tuşu) kipi sunar (`unverified`, arama özetinden [U5]). Geri alma `Ctrl+Z` / `Ctrl+Shift+Z` ile çalışır.
- **Segments.ai (ticari [27][U3]):** `segmentation-bitmap` görev tipi, her pikselin 24-bit RGB değerinin nesne kimliği olduğu 32-bit RGBA PNG (`alpha = 255`, `0` = etiketsiz) + `annotations: [{id, category_id, track_id}]` JSON eşlemesi kullanır (`unverified`, arama özetinden). Boyamayı hızlandırmak için kenar duyarlı ML **Superpixels** aracı sunar; dışa aktarımda 8-bit `semantic` PNG, `semantic-color`, COCO instance/panoptic üretir.
- **Supervisely (ticari, `supervisely/geometry/bitmap.py` [25], `checked`):** Her maske en dar dolu kutuya kırpılır (`_find_mask_tight_bbox`); `bitmap.origin` üst-sol `[col, row]` koordinatını, `bitmap.data` ise `base64(zlib.compress(PNG_bytes))` dizesini taşır (`data_2_base64`, satır 418–420). Alternatif olarak `masks_machine/` klasöründe tek kanallı PNG + `obj_class_to_machine_color.json` destekler (`unverified` [U4]).

## 4 Kullanıcı sorunları ve çözümleri

Aşağıdaki 15 şikâyetin tamamı ilgili depoların GitHub sorun arama sayfalarından doğrudan doğrulanmıştır (`checked` [15]–[19]).

| # | Araç | Sorun ve bağlantı | Tarih / yorum / durum | Bizim uygulamamız nasıl önler |
|---|---|---|---|---|
| 1 | CVAT | Üst üste binen / çakışan maske etiketleri ([#6686](https://github.com/cvat-ai/cvat/issues/6686)) | 2023-08-16 · 12 yorum · kapalı | Tek kanallı `Uint8Array` etiket haritasında her piksel tam bir sınıfa aittir; çakışma yapısal olarak oluşmaz, `preserve` kipi mevcut sınıfları korur. |
| 2 | CVAT | COCO dışa aktarımında maskelerin her zaman `iscrowd: 1` çıkması ([#7030](https://github.com/cvat-ai/cvat/issues/7030)) | 2023-10-19 · 18 yorum · kapalı | Semantik indeksli PNG, COCO RLE (`iscrowd: 1` açıkça belgeli, isteğe bağlı kontur poligonu `iscrowd: 0`) ve YOLO-seg ayrı hedefler olarak sunulur. |
| 3 | CVAT | Delikli maskelerin Segmentation Mask 1.1 içe aktarımında fazladan etiket üretmesi ([#5137](https://github.com/cvat-ai/cvat/issues/5137)) | 2022-10-17 · 6 yorum · açık | Çalışma biçimi doğrudan 8-bit indeksli PNG'dir; delikler doğal olarak arka plan (`0`) veya başka sınıf pikselidir, fazladan şekil üretilmez. |
| 4 | CVAT | `category_id: 0` içeren COCO JSON'un yüklenememesi ([#4750](https://github.com/cvat-ai/cvat/issues/4750)) | 2022-07-14 · 11 yorum · açık | Dışa aktarımda `category_id` 1'den başlar (`convert.js` kuralı); olası içe aktarımlarda `0` kimliği sayı sırasıyla kabul edilir. |
| 5 | CVAT | Özel maske RLE biçiminin belgesiz kalması ([#5828](https://github.com/cvat-ai/cvat/issues/5828)) | 2023-03-09 · 5 yorum · kapalı | Özel RLE yerine standart 8-bit paletli PNG (PASCAL VOC / Cityscapes uyumlu) ve açık şemalı `semantic.json` kullanılır. |
| 6 | Label Studio | `BrushLabels` için piksel dışlayıcı semantik bölütleme kipinin olmaması ([#1464](https://github.com/HumanSignal/label-studio/issues/1464)) | 2021-09-15 · 14 yorum · açık | Semantik katman baştan piksel başına tek `uint8` sınıf kimliği tutar; yeni boyama üstüne yazar veya `preserve` açıkken yalnız arka planı boyar. |
| 7 | Label Studio | JSON içine gömülü dev RLE dizilerinin filtrelemeyi aşırı yavaşlatması ([#1710](https://github.com/HumanSignal/label-studio/issues/1710)) | 2021-11-09 · 16 yorum · kapalı | Maske baytları JSON'a gömülmez; kayıpsız ayrı `.mask.png` dosyasında tutulur, yan JSON yalnızca birkaç yüz baytlık meta veridir. |
| 8 | Label Studio | Fırça maskelerinden YOLO poligon/seg dışa aktarımı eksikliği ([#3457](https://github.com/HumanSignal/label-studio/issues/3457)) | 2022-12-17 · 17 yorum · kapalı | 1. aşamada yerleşik kontur çıkarıcı (Moore + Ramer-Douglas-Peucker) ile indeksli maskeden doğrudan YOLO-seg `.txt` + `data.yaml` yazılır. |
| 9 | Label Studio | Tuvalde fırça bölgesi üstüne gelince yinelenen bölge çizim hatası ([#7654](https://github.com/HumanSignal/label-studio/issues/7654)) | 2025-05-29 · 13 yorum · açık | Her darbe ayrı sahne düğümü oluşturmaz; tek ekran dışı maske tuvali (`ImageData`) çizilir, fare geçişi nesne çoğaltmaz. |
| 10 | LabelMe | Ters çizilen kutu koordinatlarının `shape_to_mask` içinde sıralanmadan çökmesi ([#1520](https://github.com/wkentaro/labelme/issues/1520)) | 2024-12-11 · 4 yorum · kapalı | Poligon/kutu rasterleştiricisinde tüm koordinatlar sıralanıp görüntü sınırına kırpılır; sıfır veya negatif alan atlanır. |
| 11 | LabelMe | 5.8.1 `"mask"` çıktılarının dış araç setleriyle (`uint8`/`bool`) uyumsuz olması ([#1569](https://github.com/wkentaro/labelme/issues/1569)) | 2025-03-26 · 3 yorum · kapalı | Dışa aktarımlar standart 8-bit indeksli PNG, COCO RLE ve YOLO-seg verir; birim testleri ve isteğe bağlı Python `PIL`/`pycocotools` denetimiyle doğrulanır. |
| 12 | LabelMe | Kesirli maske sınırlarının okuma doğrulaması ile dışa aktarım arasında uyuşmaması ([#2479](https://github.com/wkentaro/labelme/issues/2479)) | 2026-08-07 · 2 yorum · kapalı | Maske daima tam görüntü çözünürlüğünde (`width × height`) tam sayı piksel ızgarasındadır; kesirli kırpma kutusu farkı oluşmaz. |
| 13 | napari | Renk haritalı etiket katmanında fırça çiziminin ciddi performans düşüşü ([#6579](https://github.com/napari/napari/issues/6579)) | 2024-01-08 · 27 yorum · kapalı | Boyama sırasında yalnız değişen dikdörtgen (dirty rect) 256 girdili `Uint32Array` LUT ile güncellenip `putImageData` ile basılır; tam 4K tuval taranmaz. |
| 14 | X-AnyLabeling | Maske dışa aktarımında `imageWidth` eksikliği / hatası ([#477](https://github.com/CVHub520/X-AnyLabeling/issues/477)) | 2024-06-26 · 7 yorum · kapalı | Genişlik ve yükseklik hem çözülen görüntüden hem `imageSize` yedeğinden doğrulanır; uyuşmazlıkta kayıt/dışa aktarım açık hata kodu verir. |
| 15 | X-AnyLabeling | Elle çizilen poligonların boş YOLO-seg `.txt` dosyaları üretmesi ([#1197](https://github.com/CVHub520/X-AnyLabeling/issues/1197)) | 2025-11-12 · 11 yorum · kapalı | Maskeden YOLO-seg yazıcı küçük/dejenere bileşenleri sessizce yutmaz, uyarı sayaçlarıyla (`tinyComponent`, `holeDropped`) raporlar ve sıfır-boşluk testiyle korunur. |

## 5 Biçimler

### 5.1 İndeksli 8-bit PNG + sınıf tablosu (PASCAL VOC / Cityscapes / ADE20K)

- **Kullanım:** Uygulamamızın birincil depolama ve dışa aktarım biçimi.
- **Kural:** Tek kanallı 8-bit PNG (`colorType = 3` paletli `PLTE` bloğu ile; PyTorch/PIL/OpenCV doğrudan `0..255` sınıf indeksini okur, görüntüleyiciler renkli gösterir).
- **Özel kimlikler:** `0` = arka plan / etiketsiz (PASCAL VOC ve ADE20K kuralı); `1..254` = kullanıcı sınıfları; **`255` = yok say (`ignore` / void)** — `cityscapesScripts/helpers/labels.py` [26] (`checked`: `trainId = 255`, `ignoreInEval = True`, *"Note that you might want to ignore labels with ID 255 during training"*).
- **Minimal sınıf tablosu örneği (`classes.json`):**

```json
{
  "schemaVersion": 1,
  "backgroundId": 0,
  "ignoreId": 255,
  "classes": [
    { "id": 1, "name": "yol", "color": "#804080" },
    { "id": 2, "name": "araba", "color": "#00008e" }
  ]
}
```

### 5.2 COCO RLE (`annotations.json`)

- **Kullanım:** Dışa aktarım (MMDetection, Detectron2, `pycocotools`).
- **Alanlar:** `images` (`id`, `file_name`, `width`, `height`), `categories` (`id` ≥ 1, `name`), `annotations` (`id`, `image_id`, `category_id`, `segmentation: { size: [height, width], counts: [...] }`, `area`, `bbox: [x, y, w, h]`, `iscrowd: 1`).
- **Önemli kural:** COCO RLE **sütun öncelikli (Fortran / column-major)** tarar ve her zaman `0` (arka plan) koşusuyla başlar; `size` `[height, width]` sırasındadır (`unverified`, `pycocotools` standardı [U6]). `ignore (255)` pikselleri COCO nesnesi olarak yazılmaz. Mevcut `electron/convert.js` kuralıyla dosya saf ASCII kaçışlı UTF-8 yazılır (Windows `cp1254` `pycocotools` koruması).
- **Minimal örnek (4×3 görüntüde 2×2 kare):**

```json
{
  "images": [{ "id": 1, "file_name": "img01.jpg", "width": 4, "height": 3 }],
  "categories": [{ "id": 1, "name": "yol" }],
  "annotations": [
    {
      "id": 1,
      "image_id": 1,
      "category_id": 1,
      "segmentation": { "size": [3, 4], "counts": [3, 2, 1, 2, 4] },
      "area": 4,
      "bbox": [1, 0, 2, 2],
      "iscrowd": 1
    }
  ]
}
```

### 5.3 YOLO-seg (kontur tabanlı `.txt` + `data.yaml`)

- **Kullanım:** Dışa aktarım (Ultralytics YOLOv8/v11-seg; `electron/convert.js` `writeYolo` ve X-AnyLabeling `label_converter.py` [23] ile uyumlu).
- **Alanlar:** Görüntü başına `labels/<göreli ad>.txt`; her bağlı bileşen için bir satır: `<class_idx> <x1> <y1> <x2> <y2> ...` (`0`–`1` normalize, 6 ondalık, en az 3 köşe). `data.yaml`: `nc` ve `names` (`0..n-1`, UTF-8).
- **Kısıt:** YOLO-seg tek dış kontur taşır; iç delikler (halka şeklindeki maskeler) dış konturda kaybedilir (`holeDropped` uyarısı sayılır). `ignore (255)` pikselleri dışarıda bırakılır.
- **Minimal örnek (`labels/img01.txt` ve `data.yaml`):**

```text
0 0.200000 0.300000 0.590000 0.300000 0.590000 0.690000 0.200000 0.690000
```

```yaml
nc: 2
names:
  0: yol
  1: araba
```

### 5.4 Karşılaştırma / ileride içe aktarım biçimleri

- **LabelMe 5.x `"mask"` (`unverified` [U2]):** `<ad>.json` içindeki `shapes` dizisinde `shape_type: "mask"`, `points: [[x1, y1], [x2, y2]]`, `mask: "<base64 PNG>"`.

```json
{ "label": "araba", "points": [[10, 20], [50, 60]], "shape_type": "mask", "mask": "iVBORw0KGgo...", "group_id": null, "flags": {} }
```

- **Supervisely `bitmap` (`supervisely/geometry/bitmap.py` [25], `checked`):** `geometryType: "bitmap"`, `bitmap: { origin: [col, row], data: "<base64(zlib(PNG))>" }`.

```json
{ "classTitle": "araba", "geometryType": "bitmap", "bitmap": { "origin": [10, 20], "data": "eJwB..." } }
```

- **Label Studio `BrushLabels` / `BitmaskLabels` (`control_tags.py` [L3], `checked`):** Bölüm 3.2'deki örnekler.

## 6 Önerilen mimari

### 6.1 Depolama kararı ve `convert.js` uyumu

**Karar: LabelMe `"mask"` JSON içi yerine ayrı 8-bit paletli PNG (`<tam-görüntü-adı>.mask.png`) + küçük yan JSON (`<tam-görüntü-adı>.mask.json`) + klasör şeması (`semantic.json`).**

Neden bu seçim?

1. **LabelMe `"mask"` şekli semantik bölütlemeye uymaz:** Kutu kırpması başına ikili maske tutar; sınıfların üst üste binmesini engellemez, `ignore (255)` kavramı yoktur, 4K maskede JSON'u base64 ile %33 şişirir ve her 0,5 sn otomatik kayıtta megabaytlarca `JSON.stringify` çalıştırır (Label Studio `#1710`, LabelMe `#1569`, `#2479`).
2. **Standart eğitim çerçeveleriyle doğrudan uyum:** 8-bit paletli PNG doğrudan PyTorch `CrossEntropyLoss(ignore_index=255)`, MMSegmentation, Hugging Face Transformers ve PIL/OpenCV tarafından ek dönüşüm olmadan okunur.
3. **Çakışmasız adlandırma (`audio-labels.js` kuralı):** `<tam-dosya-adı>.mask.png` (`foto.jpg.mask.png` ve `foto.png.mask.png`) kullanıldığı için aynı klasörde uzantısı farklı aynı adlı iki görüntü (`a.jpg`, `a.png`) birbiriyle çakışmaz.
4. **Mevcut `labelme.js` ve `convert.js` (`readLabelme`) ile uyum (kritik ayrıntı):** Hem `electron/labelme.js` hem `electron/convert.js` klasördeki tüm `.png` dosyalarını girdi görüntüsü olarak tarar (`IMAGE_EXTENSIONS`). Bu yüzden her iki `listImages` fonksiyonunda **`*.mask.png` dosyaları görüntü listesinden dışlanmalıdır**. Bu tek satırlık kural sayesinde mevcut 2B vektör editörü ve LabelMe → YOLO/YOLO-OBB/COCO dönüştürücüsü (`readLabelme`) hiç bozulmadan çalışmaya devam eder; vektör etiketler `<ad>.json`'da, semantik maske `<tam-ad>.mask.png` + `<tam-ad>.mask.json`'da birbirine değmeden yaşar.

### 6.2 Veri modeli (JSON örnekleri)

**Klasör şeması (`<klasör>/semantic.json`, `keypoints.json` kalıbında):**

```json
{
  "schemaVersion": 1,
  "backgroundId": 0,
  "ignoreId": 255,
  "classes": [
    { "id": 1, "name": "yol", "color": "#804080" },
    { "id": 2, "name": "kaldırım", "color": "#f423e8" },
    { "id": 3, "name": "araba", "color": "#00008e" }
  ]
}
```

**Görüntü başına yan JSON (`<tam-dosya-adı>.mask.json`):**

```json
{
  "format": "veri-etiketleme-semantic",
  "version": 1,
  "image": "sokak_01.jpg",
  "mask": "sokak_01.jpg.mask.png",
  "width": 1920,
  "height": 1080,
  "source": "manual",
  "review": "accepted",
  "presentIds": [1, 2, 3, 255]
}
```

- **Çakışma koruması (`audio-labels.js` ve `labelme.js` gibi):** `readMask`, hem `.mask.json` hem `.mask.png` için `{ jsonMtime, pngMtime }` çiftinden oluşan `stamp` döndürür. `writeMask` yazmadan önce her iki dosyayı diskten yeniden `stat` + doğrular; `stamp` değiştiyse, dosya dışarıdan oluştuysa veya silindiyse yazmaz (`MASK_CONFLICT`). Başka bir programın `format` alanı olmayan JSON'unun veya bozuk PNG'nin üzerine yazılmaz (`MASK_INVALID`, salt okunur açılır). Tüm pikselleri `0` olan görüntüde dosya açılmaz. Önce `.mask.png.<pid>.tmp` → `rename`, sonra `.mask.json.<pid>.tmp` → `rename` ile atomik yazılır.

### 6.3 Sıfır bağımlılıklı Node PNG kodlayıcı/çözücü (`node:zlib`)

Yeni npm bağımlılığı eklenmez. Node'un yerleşik `node:zlib` modülü (`deflateSync` / `inflateSync`) ile `electron/semantic.js` içinde ~150 satırlık saf PNG modülü yazılır:

- **Kodlama (`encodeIndexedPng(labels, width, height, palette)`):** 8 baytlık PNG imzası (`89 50 4E 47 0D 0A 1A 0A`), `IHDR` (`bitDepth = 8`, `colorType = 3` paletli, `compression = 0`, `filter = 0`, `interlace = 0`), 768 baytlık `PLTE` (256 × RGB; `0` siyah, `1..254` sınıf renkleri, `255` nötr gri `#c8c8c8`), her satırın başına `0` (`None`) veya `1` (`Sub`) filtre baytı eklenip `zlib.deflateSync` ile sıkıştırılmış `IDAT`, ve `IEND`. Her öbekte 256 girdili tabloyla IEEE CRC32 hesaplanır.
- **Çözme (`decodeIndexedPng(buffer)`):** İmza, `IHDR` (en çok `16384 × 16384`, `bitDepth = 8`, `colorType` `3` veya `0`, `interlace = 0`), CRC doğrulaması; `zlib.inflateSync(idat, { maxOutputLength: height * (width + 1) })` ile PNG zip-bomb koruması; satır filtre geri çözümü (`None`, `Sub`, `Up`, `Average`, `Paeth` — dış araçların yazdığı indeksli PNG'leri de okuyabilmek için).
- **Boyut tahmini:** 4K (3840×2160) maske ham bellekte 8,29 MB iken, sabit bölgeli semantik maskede `zlib` sıkıştırmasıyla diskte tipik olarak 20–150 KB yer kaplar.

### 6.4 Araçlar, kurallar, geri alma belleği ve 4K tuval performansı

- **Araçlar (1. aşama):**
  - **Fırça (`B`):** Dairesel veya kare uç, 1–200 piksel yarıçap; hızlı sürüklemede boşluk kalmaması için ardışık imleç konumları arası çizgi/kapsül taraması yapılır.
  - **Silgi (`E`):** Pikselleri `0` (arka plan) yapar; aynı uç ve boyut ayarlarını kullanır.
  - **Dolgu kovası (`G`):** Özyinelemesiz 4-bağlı tarama çizgisi (scanline stack) taşma dolgusu; 4K görüntüde yığın taşması (stack overflow) yaratmaz.
  - **Poligondan maske (`L`):** Çokgen köşeleri tıklanır (`Enter` veya çift tık ile kapanır), tarama çizgisi rasterleştiricisiyle iç pikseller etkin sınıfa boyanır (`Alt` veya silgi kipinde poligon içi `0`'a silinir — CVAT "Add/Remove poly" akışı).
  - **Süperpiksel:** 1. aşamada yok (bölüm 7).
- **Sınıf çakışması ve `ignore (255)`:**
  - Her piksel tek bir `uint8` değer taşır (z-sırası karmaşası yok).
  - **Mevcut etiketleri koru (`preserve`, `Shift+M`):** Açıkken fırça, dolgu ve poligondan maske yalnızca `0` (arka plan) piksellerini yazar; önceden boyanmış sınıflara ve `255` yok say piksellerine dokunmaz (napari `preserve_labels` kuralı).
  - **`ignore (255)`:** Sınıf listesinin en altında sabit özel satırdır; ekranda yarı saydam diyagonal/gri tonla ayırt edilir (`I` tuşu ile seçilir).
- **Saydamlık ve gizleme:** `%0–%100` sürgü (varsayılan `%50`, `localStorage`'da saklanır) + `M` tuşuyla maskeyi tek basışta gizle/göster.
- **4K+ görüntülerde geri alma (Undo) belleği:**
  - Tam 4K kopya (8,29 MB × 100 adım = 829 MB) yerine **yama tabanlı geri alma (`dirtyRect` + `before: Uint8Array` + `after: Uint8Array`)** kullanılır.
  - Tipik bir 160×160 fırça darbesi yalnız `25,6 KB × 2 = 51 KB` tutar. Toplam yığın sınırı **en çok 100 adım veya 64 MB** olarak sabitlenir; sınır aşılınca en eski adımlar düşürülür.
- **Tuval performansı (`Canvas.tsx` entegrasyonu):**
  - `store.ts` görüntü başına bir `labels: Uint8Array(W * H)` ve 256 girdili `Uint32Array(256)` RGBA renk arama tablosu (`lut`) tutar (`0` → tamamen saydam `0x00000000`).
  - `Canvas.tsx` ekran dışı tek bir `maskCanvas` (`W × H`) ve ona ait tek `ImageData` tamponu tutar.
  - Fırça hareketinde yalnızca değişen dikdörtgen `[x0, y0, x1, y1]` içinde `labels` ve `rgba32[idx] = lut[id]` güncellenir, sonra `maskCtx.putImageData(maskImgData, 0, 0, x0, y0, w, h)` çağrılır.
  - Ana `draw()` (`requestAnimationFrame`) mevcut `view` matrisiyle görüntüyü çizdikten sonra tek bir `ctx.save(); ctx.globalAlpha = maskOpacity; ctx.imageSmoothingEnabled = false; ctx.drawImage(maskCanvas, 0, 0); ctx.restore();` basar. Tam 4K görüntüde her karede yalnız kirli kutu CPU'da güncellenir, ölçekleme/kaydırma GPU'da yapılır (napari `#6579` sorunu önlenir).

### 6.5 Dosya yerleşimi ve IPC kanalları

Ana süreçte iki yeni dosya (`AGENTS.md` kuralına uygun; sayfa asla dosya yolu göndermez, `folderId` + `index` ile çalışır):

- `electron/semantic.js` (Electron'suz, Node testli): `encodeIndexedPng`, `decodeIndexedPng`, `readSemanticSchema`, `writeSemanticSchema`, `readMask`, `writeMask`, `maskToCocoRle`, `maskToContours`, `exportSemantic`, `validateSemanticInfo`, `checkSemanticPrediction`.
- `electron/semantic-ipc.js`: `image2d-ipc.js` içindeki açık klasör kaydını paylaşır (`getOpenFolder(folderId)` yardımcısıyla) ve şu kanalları açar:
  - `semantic:read-schema` (`folderId` → `{ schema, error? }`)
  - `semantic:save-schema` (`{ folderId, schema }` → `{ schema }`)
  - `semantic:open` (`{ folderId, index }` → `{ labelsPng: Uint8Array | null, meta, stamp, error? }`)
  - `semantic:save` (`{ folderId, index, edit: { stamp, width, height, labelsPng: Uint8Array, presentIds } }` → `{ stamp }`)
  - `semantic:pick-export-dir` (native klasör diyaloğu)
  - `semantic:export` (`{ folderId, format: 'png-indexed' | 'coco-rle' | 'yolo-seg', includeEmpty, epsilon }` → rapor; ilerleme olayı `semantic:export-progress`, iptal `semantic:export-cancel`, klasör açma `semantic:open-output`)
  - 2. aşama kanca kanalları: `semantic:hook-connect`, `semantic:hook-disconnect`, `semantic:hook-predict` (mevcut `electron/prelabel.js` `httpHook` / `stdioHook` aktarımlarını yeniden kullanır).

### 6.6 Model kancası sözleşmesi (2. aşama, gömülü model yok)

Mevcut `electron/prelabel.js` aktarım kuralları (loopback HTTP `GET /info` + `POST /predict`, veya `<python> -u <betik> --stdio` tek satır JSONL, 120 sn zaman aşımı) aynen kullanılır:

- `info` yanıtı: `{ "schemaVersion": 1, "modelId": "...", "modelVersion": "...", "tasks": ["semantic"], "classes": ["yol", "araba"] }`
- `predict` isteği: `{ "schemaVersion": 1, "kind": "semantic", "imageId": "sokak_01.jpg", "width": 1920, "height": 1080, "mime": "image/jpeg", "imageBase64": "..." }`
- `predict` yanıtı: `{ "schemaVersion": 1, "modelId": "...", "modelVersion": "...", "maskPngBase64": "<8-bit indeksli PNG>", "classMap": { "1": "yol", "2": "araba" } }`

Ana süreç yanıt PNG'sini `decodeIndexedPng` ile çözer, boyutun `width × height` ile eşleştiğini doğrular ve kancanın `classMap` adlarını klasörün `semantic.json` kimliklerine eşler; eşleşmeyen sınıf pikselleri `0` yapılır ve uyarı sayacı (`unknownClass`) gösterilir.

### 6.7 Ekran düzeni ve klavye kısayolları

Mevcut `src/modules/image-2d/Screen.tsx` düzeni korunur:

- **Sol araç şeridi:** Mevcut `P` / `R` / `O` / `K` / `V` araçlarının altına ayırıcı çizgiyle **Fırça (`B`)**, **Silgi (`E`)**, **Dolgu (`G`)**, **Poligondan maske (`L`)** düğmeleri eklenir.
- **Üst maske alt şeridi (yalnız maske aracı seçiliyken görünür):** Fırça boyutu sürgüsü (1–200 px), uç şekli (daire/kare), saydamlık sürgüsü (`%0–%100`), "Mevcut etiketleri koru" kutusu, "Maskeyi gizle" düğmesi, "Dışa aktar…" düğmesi.
- **Sağ panel ("Semantik sınıflar" bölümü):** Klasörün `semantic.json` sınıfları (ID rozeti, renk kutusu, ad, tek sınıf gizleme gözü), sınıf ekleme/renk değiştirme ve en altta sabit `255 — Yok say (ignore)` satırı.

Mevcut `Canvas.tsx` kısayollarıyla (`P, R, O, K, V, A, D, F, Z, X, C, N, H, 1-9, Shift+1-9`) çakışmayan kısayollar (`e.code` ile):

| Tuş | İşlev |
|---|---|
| `B` | Fırça aracı |
| `E` | Silgi aracı |
| `G` | Dolgu kovası (flood fill) |
| `L` | Poligondan maske (`Alt` ile maskeden çıkar) |
| `[` / `]` | Fırça yarıçapını küçült / büyüt (`Alt`+tekerlek de desteklenir) |
| `M` | Maske katmanını geçici gizle / göster |
| `Shift+M` | Mevcut etiketleri koru (`preserve`) aç / kapat |
| `I` | `ignore (255)` sınıfını seç |
| `0` | Arka plan / silme değerini (`0`) seç |
| `Ctrl+Z` / `Ctrl+Y` | Maske ve vektör ortak geri al / yinele |
| `Ctrl+S` | Anında kaydet (ek olarak 0,5 sn gecikmeli otomatik kayıt) |

## 7 Aşamalı plan

### 1. aşama (şimdi yapılacak en küçük yararlı sürüm)

1. `electron/semantic.js` + `electron/semantic.test.js`: saf `node:zlib` 8-bit paletli PNG kodlayıcı/çözücü, `semantic.json` okuma/yazma, `<tam-ad>.mask.png` + `<tam-ad>.mask.json` okuma/yazma/çakışma kontrolü (`MASK_CONFLICT`, `MASK_INVALID`), COCO RLE ve kontur tabanlı YOLO-seg dışa aktarıcıları.
2. `electron/labelme.js` ve `electron/convert.js`: `listImages` içinde `*.mask.png` dosyalarının görüntü listesinden dışlanması ve buna ait test.
3. `electron/semantic-ipc.js`, `electron/preload.cjs` ve `src/bridge.ts`: güvenli IPC köprüsü ve hata kodları.
4. `src/modules/image-2d/` (`store.ts`, `Canvas.tsx`, `Screen.tsx`, `icons.tsx`, yeni saf yardımcı `mask.ts` + `mask.test.ts`): `Uint8Array` katmanı, 256 LUT + kirli dikdörtgen çizimi, yama tabanlı geri alma (64 MB / 100 adım), fırça, silgi, dolgu kovası, poligondan maske, `preserve`, `ignore (255)`, saydamlık ve gizleme, dışa aktarma penceresi.
5. 7 dilde (`tr, en, zh, ru, hi, de, ar`) i18n anahtarları, Arapça RTL düzen kontrolü ve `CODE_MAP.md` güncellemesi (`image-2d` tüm 6 slotu hazır olur).

### 2. aşama ve sonrası

- **2. aşama:** Yerel model kancası (`prelabel.js` ile `tasks: ["semantic"]`, isteğe bağlı dış SAM / SegFormer örnek Python kanca betiği); mevcut vektör poligonları tek tıkla maskeye aktarma; harici indeksli PNG ve LabelMe `"mask"` şekli içe aktarma; Web Worker içinde isteğe bağlı SLIC süperpiksel aracı.
- **3. aşama:** 8K+ dev görüntüler için 512×512 karo tabanlı tuval ve geri alma; `quality` modülünde sınıf piksel dengesi ve iki işaretleyici arası mIoU ölçümü.

### Kapsam dışı (explicit out-of-scope)

- Uygulamaya gömülü yapay zekâ modeli veya otomatik ağırlık indirme.
- 16-bit/24-bit panoptik veya örnek-kimlikli maske boyama (örnek bölütleme zaten `polygon` + `group_id` ile mevcut).
- Video kareler arası maske takibi (`video` modülü kapsamı).
- 3B/tıbbi hacimsel maskeler (DICOM, NIfTI, Zarr).
- Yumuşak / kenar yumuşatmalı (anti-aliased) olasılık haritaları.

## 8 Test planı

### 8.1 Node birim testleri (`electron/semantic.test.js` ve `src/modules/image-2d/mask.test.ts`)

1. **PNG kodlama/çözme gidiş-dönüş:** `16×12` ve `3840×2160` boyutlu `Uint8Array` (`0`, `1`, `2`, `255` değerleri) `encodeIndexedPng` → `decodeIndexedPng` ile bayt bayt eşit; ilk 8 bayt `89 50 4E 47 0D 0A 1A 0A`, `colorType === 3`, `PLTE` uzunluğu `768` bayt. Bozuk CRC, yanlış `bitDepth` ve şişirilmiş sahte `IDAT` (zip-bomb) `MASK_INVALID` fırlatır.
2. **Şema doğrulama (`semantic.json`):** `1..254` aralığı geçerli; `0` veya `255` kullanıcı sınıfı olarak reddedilir (`SEMANTIC_SCHEMA_INVALID`), tekrarlanan ID/ad reddedilir, Türkçe UTF-8 adlar (`yol`, `kaldırım`, `ağaç`) korunur.
3. **Klasör ve çakışma:** `a.jpg`, `a.png`, `a.jpg.mask.png`, `a.png.mask.png` bulunan klasörde `labelme.listImages` tam **2** görüntü döndürür. Yazmadan önce diskteki `.mask.png` değiştirilirse `writeMask` `MASK_CONFLICT` fırlatır ve dosyayı ezmez. Tümü `0` olan maskede yeni dosya oluşmaz. Yabancı JSON (`format` yok) salt okunur açılır.
4. **Fırça, dolgu, poligon ve geri alma (`mask.test.ts`):**
   - `20×20` ızgarada `(2,2)→(10,2)` yarıçap 1 fırça kesintisiz çizgi üretir; `preserve: true` açıkken mevcut `1` piksellerini `2` ile boyamak **0** pikseli değiştirir.
   - Kapalı çerçeve içinde `floodFill` yalnız iç pikselleri boyar (ör. `10×10` çerçevede iç `8×8` = tam **64** piksel).
   - `3840×2160` ızgarada `10×10` darbenin geri alma yaması ≤ **1 KB** tutar; 64 MB tavanı aşılınca en eski adımlar atılır.
5. **COCO RLE:** `4×3` maskede `[1..2] × [0..1]` karesi → `size: [3, 4]`, `counts: [3, 2, 1, 2, 4]`, `area: 4`, `bbox: [1, 0, 2, 2]`, `iscrowd: 1`; görüntüdeki `255` pikselleri çıktıya **0** nesne ekler.
6. **YOLO-seg kontur çıkarımı:** `100×100` maskede `[20..60) × [30..70)` dolu kare → tam **1** satır, koordinatlar `[0, 1]` içinde; iki ayrık kare → **2** satır; ortasında `10×10` delik bulunan kare → `warnings.holeDropped === 1`.
7. **İsteğe bağlı dış doğrulama (`scripts/verify-semantic.py`, elle):** Üretilen `.mask.png` dosyalarını Python `PIL.Image` ile açıp `mode == "P"` ve piksel dizisini birebir doğrular; COCO RLE çıktısını `pycocotools.mask.decode` ile geri açıp piksel farkının **0** olduğunu gösterir.

### 8.2 Uygulamada uçtan uca denetim (CDP)

Derlenmiş uygulamada (`npm run build` sonrası), ffmpeg ile üretilmiş gerçek `256×256` iki test görüntüsü ve `3840×2160` bir 4K görüntüyle Claude'un çalıştıracağı adımlar:

1. **Sınıf oluşturma ve boyama:** Klasör açılır, `yol` (id=1) ve `araba` (id=2) eklenir. `B` ile `(50, 50)→(100, 50)` yarıçap 6 fırça sürüklenir; `Ctrl+S` sonrası diskteki `<ad>.mask.png` okunur: sınıf `1` piksel sayısı **> 500**, sınıf `2` = **0**.
2. **Üstüne yazma, geri alma ve `preserve`:** `preserve` kapalıyken sınıf `2` ile `(75, 50)` boyanır (sınıf `2` **> 50**, sınıf `1` azalır). `Ctrl+Z` basılır: sınıf `2` tekrar **0**, sınıf `1` ilk değerine birebir döner. `Shift+M` (`preserve` açık) ile `(75, 50)` üstüne sınıf `2` boyanır: sınıf `1` piksel sayısı **değişmez (fark = 0)**.
3. **Dolgu, silgi, poligondan maske ve `ignore (255)`:** `L` ile `(140,140)-(200,140)-(200,200)-(140,200)` karesi sınıf `2` olarak doldurulur (yaklaşık **3600** piksel ±120); `I` ile köşeye `ignore` boyanır; `E` ile merkezden bir şerit silinir; kaydedilen PNG'de `255` piksel sayısı **> 0** doğrulanır.
4. **Gizleme ve yeniden açma:** `M` tuşuna basınca maske görünmez olur, tekrar `M` ile görünür. Sonraki görüntüye (`D`) geçip geri (`A`) dönünce piksel sayıları birebir aynı kalır.
5. **Çakışma koruması:** Diskteki `.mask.png` dışarıdan değiştirilir, tuvalde yeni darbe yapılıp kaydedilmeye çalışılır → ekranda `MASK_CONFLICT` uyarısı görünür ve dışarıdan yazılan dosya **değişmez**.
6. **Dışa aktarma:** İndeksli PNG + palet (`2` PNG + `classes.json`), COCO RLE (`annotations.json`, `ignore` yok) ve YOLO-seg (`2` `.txt` + `data.yaml`) klasörleri oluşturulur; beklenen dosya sayıları ve sıfır konsol hatası doğrulanır.
7. **4K akıcılık ve bellek:** `3840×2160` görüntü açılır, 50 fare hareketli fırça darbesinde ortalama kare süresi **< 33 ms** ve iş parçacığı bellek artışı **< 100 MB** ölçülür.
8. **7 dil ve RTL:** 800×560 pencerede 7 dilin tamamında taşma ve ham anahtar yok; Arapçada (`ar`) tuval ve sınıf renk/ID satırları bozulmaz.

## 9 Açık sorular

1. **Maske dosya konumu:** `<tam-ad>.mask.png` ve `<tam-ad>.mask.json` görüntünün hemen yanında mı dursun (`listImages` `*.mask.png`'yi dışlayarak), yoksa klasör kökünde ayrı bir `masks/` alt klasöründe mi toplansın?
2. **`0` sınıfının anlamı:** `0` her zaman sabit `background` (etiketsiz) mı kalsın, yoksa Cityscapes tarzı `0 = road` (etiketsiz pikseller `255`) seçeneği 1. aşamada gerekli mi?
3. **COCO RLE biçimi:** Dışa aktarımda okunması kolay uncompressed RLE (`counts: [int, ...]`) mi yoksa `pycocotools`'un LEB128 sıkıştırılmış dize RLE'si (`counts: "..."`) mi varsayılan olsun?
4. **Mevcut vektör poligonlardan maskeye aktarım:** 1. aşamada yalnızca fırça içindeki "poligondan maske (`L`)" aracı mı olsun, yoksa görüntüde önceden çizilmiş vektör `polygon` şekillerini tek tıkla maskeye rasterleştirme düğmesi de eklensin mi?
5. **Dışa aktarma giriş noktası:** Semantik dışa aktarma doğrudan `image-2d` ekranında mı (`audio` editörü gibi), `data-prep` / `format-convert` aracında mı, yoksa ikisinde birden mi yer alsın?

## 10 Kaynaklar

### Doğrudan açılıp okunan web kaynakları (`checked`)

1. CVAT `LICENSE` (MIT): https://raw.githubusercontent.com/cvat-ai/cvat/HEAD/LICENSE
2. CVAT sürümler (`v2.84.0`, 2026-11-24): https://github.com/cvat-ai/cvat/releases
3. Label Studio `LICENSE` (Apache-2.0): https://raw.githubusercontent.com/HumanSignal/label-studio/HEAD/LICENSE
4. Label Studio sürümler (`1.23.2`, 2026-09-29; `nightly` 2026-12-02): https://github.com/HumanSignal/label-studio/releases
5. LabelMe `LICENSE` (GPL-3.0): https://raw.githubusercontent.com/wkentaro/labelme/HEAD/LICENSE
6. LabelMe sürümler (`v7.11.1`, 2026-11-25): https://github.com/wkentaro/labelme/releases
7. X-AnyLabeling `LICENSE` (GPL-3.0): https://raw.githubusercontent.com/CVHub520/X-AnyLabeling/HEAD/LICENSE
8. X-AnyLabeling sürümler (`v4.3.4`, 2026-11-26): https://github.com/CVHub520/X-AnyLabeling/releases
9. napari `LICENSE` (BSD-3-Clause): https://raw.githubusercontent.com/napari/napari/HEAD/LICENSE
10. napari sürümler (`v0.10.1rc2`, 2026-11-23): https://github.com/napari/napari/releases
11. ISAT with segment anything `LICENSE` (Apache-2.0): https://raw.githubusercontent.com/yatengLG/ISAT_with_segment_anything/HEAD/LICENSE
12. ISAT with segment anything sürümler (`v1.5.2`, 2025-12-31): https://github.com/yatengLG/ISAT_with_segment_anything/releases
13. PixelAnnotationTool `LICENSE` (LGPL-3.0): https://raw.githubusercontent.com/abreheret/PixelAnnotationTool/HEAD/LICENSE
14. PixelAnnotationTool sürümler (`v1.5.0`, 2022-11-21): https://github.com/abreheret/PixelAnnotationTool/releases
15. CVAT fırça/maske sorun araması (`#7030, #6686, #4750, #5137, #5828`): https://github.com/cvat-ai/cvat/issues?q=is%3Aissue+brush+mask+sort%3Acomments-desc
16. Label Studio `BrushLabels`/`BitmaskLabels` sorun araması (`#3457, #1710, #1464, #7654`): https://github.com/HumanSignal/label-studio/issues?q=is%3Aissue+BrushLabels+OR+BitmaskLabels+sort%3Acomments-desc
17. LabelMe `shape_type mask` sorun araması (`#1520, #1569, #2479`): https://github.com/wkentaro/labelme/issues?q=is%3Aissue+shape_type+mask+sort%3Acomments-desc
18. napari `Labels` fırça sorun araması (`#6579`): https://github.com/napari/napari/issues?q=is%3Aissue+labels+brush+OR+paint+sort%3Acomments-desc
19. X-AnyLabeling maske/fırça sorun araması (`#1197, #477`): https://github.com/CVHub520/X-AnyLabeling/issues?q=is%3Aissue+mask+OR+brush+sort%3Acomments-desc
20. CVAT fırça aracı belgesi (`annotation-with-brush-tool.md`): https://raw.githubusercontent.com/cvat-ai/cvat/HEAD/site/content/en/docs/annotation/manual-annotation/shapes/annotation-with-brush-tool.md
21. Label Studio `BrushLabels` sayfası (giriş bölümü okundu): https://labelstud.io/tags/brushlabels
22. Label Studio `BitmaskLabels` sayfası (giriş bölümü okundu): https://labelstud.io/tags/bitmasklabels
23. X-AnyLabeling `label_converter.py` (`custom_to_mask`, `mask_to_custom`, `cv2.findContours`): https://raw.githubusercontent.com/CVHub520/X-AnyLabeling/HEAD/anylabeling/views/labeling/label_converter.py
24. napari `Labels` katmanı kılavuzu (sayfa açıldı, gövde özeti [U5]): https://napari.org/stable/howtos/layers/labels.html
25. Supervisely Python SDK `bitmap.py` (`Bitmap`, `origin`, `zlib`+PNG+Base64): https://raw.githubusercontent.com/supervisely/supervisely/HEAD/supervisely/geometry/bitmap.py
26. Cityscapes `labels.py` (`trainId = 255`, `ignoreInEval`, palet): https://raw.githubusercontent.com/mcordts/cityscapesScripts/HEAD/cityscapesscripts/helpers/labels.py
27. Segments.ai `label-types` belgesi (sayfa açıldı, gövde özeti [U3]): https://docs.segments.ai/reference/label-types

### Yerel diskten doğrulanan kaynaklar (`checked`, web isteği yok)

- **[L1]** `label_studio_sdk` 2.1.2 `converter/brush.py` (`@thi.ng/rle-pack` RGBA RLE kodlama/çözme).
- **[L2]** `label_studio_sdk` 2.1.2 `converter/exports/brush_to_coco.py` (`RETR_EXTERNAL` konturdan COCO dönüşümü).
- **[L3]** `label_studio_sdk` 2.1.2 `label_interface/control_tags.py` (`BrushLabelsTag`, `BitmaskLabelsTag`, `MagicWandTag` JSON şemaları).
- **[L4]** `label_studio` 1.23.2 `annotation_templates/computer-vision/semantic-segmentation-with-masks/config.yml`.
- **[L5]** Proje kaynak dosyaları: `CODE_MAP.md`, `electron/labelme.js`, `electron/image2d-ipc.js`, `electron/convert.js`, `electron/audio-labels.js`, `src/modules/image-2d/store.ts`, `src/modules/image-2d/Canvas.tsx`.

### Arama özeti veya 404 nedeniyle doğrudan metni okunamayan noktalar (`unverified`)

- **[U1]** CVAT dahili `rle2Mask` / `points` son 4 eleman `[xtl, ytl, xbr, ybr]` ve XML `<mask>` yapısı (arama özetinden; `docs.cvat.ai/docs/manual/advanced/annotation-with-masks/` 404 döndü).
- **[U2]** LabelMe 5.x–7.x `shape_type: "mask"` `points` + base64 PNG `mask` alanı (`raw.githubusercontent.com/wkentaro/labelme/HEAD/labelme/label_file.py` ve `_label_file.py` 404 döndü; arama özetinden).
- **[U3]** Segments.ai `segmentation-bitmap` 32-bit RGBA PNG + `annotations` JSON biçimi ve Superpixels 2.0 ayrıntıları (`docs.segments.ai/reference/label-types` açıldı ama gezinme menüsü ötesi kesildi; arama özetinden).
- **[U4]** Supervisely `masks_machine/` PNG klasör düzeni (arama özetinden).
- **[U5]** napari `Labels` katmanı `preserve_labels` (`b`), `contiguous` ve `Ctrl+Z` kısayol ayrıntıları (`napari.org/stable/howtos/layers/labels.html` açıldı ama gezinme menüsü ötesi kesildi; arama özetinden).
- **[U6]** COCO RLE sütun öncelikli (Fortran) ve LEB128 sıkıştırılmış RLE kuralı (genel `pycocotools` belirtimi; `cocodataset.org` açılmadı).
