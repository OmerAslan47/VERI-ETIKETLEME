# 2B görüntü etiketleme

30 Kasım 2026. `image-2d` slotu (classification, bbox, polygon, semantic, keypoint, obb) için ön araştırma: kullanıcının kullandığı AnyLabeling'in mimarisi, güncel uygulamalar ve poligondan sonra çıkan etiketleme yöntemleri. Yöntem seçimi kullanıcının kararını bekliyor (bölüm 6).

## 1. Amaç
- Uygulamaya görüntü üzerinde etiket çizen ve düzelten gerçek bir 2B editör eklemek.
- AnyLabeling'de alışılmış akışı (klasör aç, görüntüden görüntüye geç, kısayolla çiz, yapay zekâ ile tıklayarak poligon) korumak, eksiklerini kapatmak.
- Güncel yöntemleri (tıklayarak maske, metinle ya da örnekle bütün nesneleri bulma) mevcut ön etiketleme kancası düzenine uydurmak: model uygulamaya gömülmez.

## 2. AnyLabeling mimarisi (yerel kurulum, 0.4.43)
Kaynak: `site-packages/anylabeling` (bu makinede kurulu). Lisans GPLv3, PyQt6, ~12.100 satır Python. LabelMe'den türemiş.

| Parça | Dosya | Ne yapıyor |
|---|---|---|
| Şekil modeli | `views/labeling/shape.py` | `Shape { label, text, points, group_id, shape_type, flags }`. Tipler: `polygon`, `rectangle`, `point`, `line`, `circle`, `linestrip`. Döndürülmüş kutu, maske, iskelet yok. |
| Tuval | `views/labeling/widgets/canvas.py` (1.300 satır) | İki kip: `CREATE` / `EDIT`; `create_mode` çizilecek tipi seçer. Köşe sürükleme, kenara nokta ekleme, nokta silme, çoklu seçim (Ctrl), şekil taşıma, geri alma yığını. |
| Ana pencere | `views/labeling/label_widget.py` (3.244 satır) | Dosya listesi, etiket listesi, etiket diyaloğu, otomatik kayıt, kısayollar (`P` poligon, `R` dikdörtgen, `Ctrl+Z`). |
| Dosya biçimi | `views/labeling/label_file.py` | Her görüntünün yanında bir JSON (LabelMe biçimi): `version`, `flags`, `shapes[]`, `imagePath`, `imageData` (varsayılan `store_data: false`, görüntü JSON'a gömülmez), `imageHeight`, `imageWidth`. |
| Model katmanı | `services/auto_labeling/` | `Model` taban sınıfı (`Meta.output_modes`: polygon / rectangle), `@ModelRegistry.register("tip")` dekoratörü, `models.yaml` (44 girdi: SAM 1, MobileSAM, SAM 2/2.1, SAM 3 ViT-H, YOLOv5/v8), ONNX Runtime. |
| SAM akışı | `segment_anything.py`, `sam2_onnx.py`, `sam3_onnx.py` | Görüntü kodlaması (pahalı) bir kez yapılır, 10'luk LRU önbellekte tutulur; sonraki 7 görüntü arka iş parçacığında önceden kodlanır. İpucular "mark" listesi: artı/eksi nokta, dikdörtgen. Tıklama başına yalnız hafif çözücü çalışır. |
| Maske → poligon | `segment_anything.py:175` | `findContours(RETR_EXTERNAL)` → `approxPolyDP(ε = 0,001 × çevre)` → her dış kontur ayrı poligon ya da hepsini saran dikdörtgen. |
| SAM 3 | `sam3_onnx.py` | Metin ipucu (dil kodlayıcı, CLIP belirteçleyici) ya da görsel ipucu; güven eşiği (varsayılan 0,5). Metin değişince görüntü önbelleği temizlenir. |
| Dışa aktarma | `views/labeling/utils/export_*.py` | YOLO, YOLO-seg, Pascal VOC, COCO, CreateML. |

Kopyalanmaya değer: görüntü başına yan JSON (kullanıcının mevcut etiketleri açılır), kodlama önbelleği + önceden kodlama, "nokta/kutu ipucu → maske → poligon" akışı, tek tuşla kip değiştirme, otomatik kayıt.

Düzeltilmesi gereken (kodda görüldü):
- `RETR_EXTERNAL` delikleri atar: halka biçimli nesne dolu poligon olur.
- Kopuk parçalar `group_id` olmadan ayrı şekiller olur; bir nesne birkaç nesne sayılır.
- Ortalama alanın %20'sinden küçük parçalar ve görüntünün %90'ından büyük konturlar uyarısız silinir.
- Noktalar `int()` ile tam sayıya yuvarlanır (alt piksel kaybı).
- Döndürülmüş kutu (OBB), maske/fırça, iskelet ve görüntü düzeyi sınıf etiketi bu sürümde yok.
- Kod GPLv3: biçim ve davranış örnek alınır, kod kopyalanmaz (dil de farklı: Python/Qt → TypeScript/React).

## 3. Güncel uygulamalar

| Uygulama | Şekil türleri | Yapay zekâ desteği (2025–2026) |
|---|---|---|
| CVAT | dikdörtgen, poligon, çoklu çizgi, nokta, elips, küboid, iskelet, etiket (tag), fırça ile maske | SAM 3 görsel ipucu, ardından proje etiket adlarıyla metin ipucu; video izleme sırada. |
| Label Studio | dikdörtgen, poligon, anahtar nokta, fırça; 1.21 `BitmaskLabels` (piksel maske), 1.23 `Vector` (çoklu çizgi/poligon) | ML backend ile model önerisini onaylama (ör. YOLO). |
| Roboflow Annotate | kutu, poligon, fırça | Smart Select (SAM 3, nokta ile), kutuyu Smart Polygon'a çevirme, metinle Auto Label. |
| X-AnyLabeling 4.x | AnyLabeling türleri + döndürülmüş kutu | SAM 1/2/3 (metin ve görsel ipucu, yerel ONNX), "her şeyi böl" (SAM 2 otomatik maske), sihirli değnek (Ağustos 2026), görüntü etiketleme (tag), RT-DETRv2-OBB. |
| V7 Darwin, Supervisely | kutu, poligon, fırça, kalem, maske, anahtar nokta, çoklu çizgi, küboid | V7: SAM 3 metin ipucu ve otomatik izleme (Şubat 2026). |

Ortak desen: şekil türleri yıllardır aynı; 2025–2026'daki bütün yenilik "şekli kim çiziyor" tarafında: tıklama, kutu, örnek nesne ya da metinle modelin taslak çizmesi, insanın onaylayıp düzeltmesi.

## 4. Makaleler: poligondan sonra gelen etiketleme yöntemleri
Yeni bir şekil türü çıkmadı; çıkan, poligonu ve maskeyi daha az emekle üreten giriş yöntemleri.

| Yöntem | Ne veriyor | Ölçülen kazanç | Kaynak |
|---|---|---|---|
| Uç nokta tıklama (extreme clicking) | Nesnenin en sol/sağ/üst/alt 4 noktası → kutu | Kutu başına ~7 sn, klasik çizimde ~35 sn (5 kat) | Papadopoulos vd., ICCV 2017 |
| DEXTR | Aynı 4 uç nokta → maske | Uç nokta maliyetine tam maske | Maninis vd., CVPR 2018 |
| Nokta denetimi | Kutu + kutu içinde 10 etiketli nokta | Nesne başına 16 sn, COCO poligonunda 79,2 sn (~5 kat); tam denetimin %94–98'i | Cheng, Parkhi, Kirillov, CVPR 2022 |
| Tıklayarak maske (SAM 1/2) | Artı/eksi nokta ya da kutu → maske → poligon | Maske başına 2,1 sn (SAM 1) ve 1,6 sn (SAM 2, dizi), poligonla 9,7 sn; 14 uzman | ARAMSAM, Frontiers in AI, Ocak 2026 |
| Karalama (scribble) | Fırça darbeleri + tıklama → maske | Bir sonraki en iyi yönteme göre %28 daha kısa süre | ScribblePrompt, ECCV 2024 |
| Kavramla bölme (SAM 3) | Kısa metin ("baret") ya da bir örnek kutu → görüntüdeki bütün örnekler, artı/eksi örnekle düzeltme | Tek örnek kutuyla COCO'da T-Rex2'den +18,3 AP+ | Carion vd., SAM 3, ICLR 2026; SAM 3.1 (Mart 2026) videoda hızlanma |

Notlar:
- Hız rakamlarının çoğu düzeltme süresini dışarıda bırakır (ARAMSAM etkileşim süresini ölçer). Uygulamada model taslağı hep düzenlenebilir poligon olarak gelmeli.
- "Her şeyi böl" (otomatik maske) ayar ister: ARAMSAM'da F2 0,05'ten 0,74'e ancak ayarla çıktı.
- Kullanıcının kurulu AnyLabeling'inde SAM 3 ViT-H zaten tanımlı; yani metinle etiketleme bu makinede denenebilir.

## 5. Projede hazır olan parçalar
- `prelabel-hooks`: yerel model kancası sözleşmesi (`info`, `predict`; HTTP loopback ya da stdio). Tıklayarak maske için `segment` işlemi eklenebilir: istek `imageId` + nokta/kutu/metin ipucu, yanıt poligonlar. Görüntü kodlamasını kanca `imageId` ile önbelleğe alır (AnyLabeling'deki LRU'nun karşılığı).
- `convert.js`: COCO ve YOLO okuyucu/yazıcıları ve ara veri seti; LabelMe JSON okuyucu + yazıcı eklenirse editörün çıktısı mevcut dönüştürme ve sınıf eşleştirme araçlarına girer.
- `imageSize` (PNG/JPEG başlığı + EXIF yönü): editörün koordinat çerçevesi bununla aynı olmalı.

## 6. Yöntem seçenekleri (A seçildi, 30 Kasım 2026)

**A. Kendi editörümüz (öneri).** React + HTML Canvas 2D ile tuval; görüntü başına LabelMe/AnyLabeling uyumlu JSON; yapay zekâ mevcut kanca sözleşmesine `segment` eklenerek. Yeni bağımlılık yok, 7 dil ve sağdan sola düzen bizim elimizde, kullanıcının eski AnyLabeling etiketleri açılır. Bedeli: tuval kodunu sıfırdan yazmak (AnyLabeling'de tuval 1.300, ana pencere 3.244 satır).

**B. Hazır web bileşeni gömmek** (Label Studio ön yüzü, Annotorious vb.). Başlangıç hızlı; ama büyük bağımlılık, kendi veri modeli, 7 dil + Arapça yön desteği bizim kontrolümüzde değil, model köprüsü yine bizim işimiz.

**C. AnyLabeling'i dış araç olarak bırakmak**, uygulamada yalnız dosyaları okumak/dönüştürmek. En ucuz; ama uygulamada etiketleme olmaz, `image-2d` slotu boş kalır.

## 7. A seçilirse önerilen sıra
1. Editör çekirdeği: klasör açma (görüntüler ana süreçte), görüntüden görüntüye geçiş, yakınlaştırma/kaydırma, kutu ve poligon çizme/düzenleme, etiket listesi, geri alma, LabelMe JSON okuma/yazma, otomatik kayıt. (`bbox`, `polygon`)
2. Tıklayarak maske: kancaya `segment`; artı/eksi nokta ve kutu ipucu; delikleri ve kopuk parçaları koruyan maske → poligon. Örnek kanca: SAM 2.1 ONNX.
3. Metin ve örnekle bütün nesneler (SAM 3): taslaklar "inceleme bekliyor" durumunda gelir.
4. Döndürülmüş kutu (`obb`), anahtar nokta/iskelet (`keypoint`), görüntü sınıfı (`classification`), fırça ile maske (`semantic`).
5. Dışa aktarma: LabelMe → mevcut YOLO/COCO yazıcıları.

### 7.1 1. aşama tasarımı (kutu + poligon editörü)
Kapsam içi: klasör açma, görüntü listesi, kutu ve poligon çizme/düzenleme, etiket listesi, geri alma/yineleme, LabelMe JSON okuma/yazma, otomatik kayıt. Kapsam dışı: yapay zekâ, dışa aktarma, diğer şekil türleri.
- Ana süreç (`electron/labelme.js`, Electron'suz, Node testli): klasör alt klasörleriyle taranır (AnyLabeling `os.walk` gibi), doğal sırayla (`frame2` < `frame10`); `.jpg .jpeg .png .bmp .webp`. Etiket dosyası görüntünün yanında `<ad>.json`. Okuma: `rectangle` (2 ya da 4 nokta) ve `polygon` (sondaki tekrar eden ilk nokta atılır) düzenlenebilir; diğer tipler ve bozuk şekiller dokunulmadan korunur, sayısı gösterilir. Yazma: dosya diskte yeniden okunur, her şeklin bilinmeyen alanları (`group_id`, `flags`, `text`, `description`, `score` …) ve üst düzey alanlar (`imageData` dahil) korunur, yalnız `label`, `points`, `shape_type` değişir. Geçici dosya + yeniden adlandırma. Dosya, yüklendikten sonra başka bir programda değiştiyse yazılmaz (`LABEL_CONFLICT`); bozuk JSON'un üzerine yazılmaz (`LABEL_INVALID`).
- Sayfa yalnız görüntünün sırasını gönderir; yollar ana süreçte kalır. Görüntü baytları IPC ile gelir, `createImageBitmap` ile çözülür (EXIF yönü uygulanır, AnyLabeling ile aynı çerçeve); CSP değişmez.
- Etkileşim (AnyLabeling ve CVAT'tan): `R` kutu (sürükle ya da iki tık), `P` poligon (tıkla, ilk noktaya tıkla ya da `Enter` ile kapat, `Backspace` son nokta, `Esc` vazgeç), `V`/`Esc` seçim; seçim kipinde boşlukta sürükleme kaydırır, tekerlek imleç noktasına yakınlaştırır, `F` sığdırır; köşe sürükleme, kenara çift tık nokta ekler, `Shift`+tık nokta siler, `Delete` şekli siler; `1`–`9` etiket seçer ya da seçili şeklin etiketini değiştirir; `A`/`D` önceki/sonraki görüntü; `Ctrl+Z`/`Ctrl+Y`.
- Kayıt: değişiklikten 0,5 sn sonra, görüntü değişmeden önce ve `Ctrl+S` ile. Kayıt başarısızsa görüntü değişmez, hata gösterilir.

## 8. Açık sorular
- Kullanıcı AnyLabeling ile ne tür görüntüleri, hangi model için etiketliyordu; en çok ne yavaşlattı? (İlk aşamada kutu mu, poligon + SAM mı öne alınmalı?)
- Elde AnyLabeling ile yapılmış JSON etiketler var mı? (Varsa birebir uyumluluk 1. aşamanın parçası.)

## 9. Kaynaklar
- AnyLabeling 0.4.43 kaynak kodu (yerel kurulum); proje: https://github.com/vietanhdev/anylabeling
- X-AnyLabeling: https://github.com/CVHub520/X-AnyLabeling , sürümler: https://github.com/CVHub520/X-AnyLabeling/releases
- SAM 3: https://arxiv.org/abs/2511.16719 ; ICLR 2026: https://proceedings.iclr.cc/paper_files/paper/2026/hash/e0982cbc81401df3430ee1ff780dc7a2-Abstract-Conference.html
- SAM 3.1 sürüm notu: https://raw.githubusercontent.com/facebookresearch/sam3/main/RELEASE_SAM3p1.md
- Extreme clicking: https://arxiv.org/abs/1708.02750 ; DEXTR: https://arxiv.org/abs/1711.09081
- Pointly-supervised: https://arxiv.org/abs/2104.06404
- ARAMSAM: https://www.frontiersin.org/articles/10.3389/frai.2025.1748468/full
- ScribblePrompt: https://arxiv.org/abs/2312.07381
- CVAT şekil türleri: https://docs.cvat.ai/docs/annotation/manual-annotation/shapes/types-of-shapes/ ; SAM 3 metin ipucu: https://www.cvat.ai/resources/changelog/sam3-text-prompts
- Label Studio sürüm notları: https://labelstud.io/blog/categories/release-notes
- Roboflow SAM 3 Smart Select: https://docs.roboflow.com/changelog/explore-by-month/november-2025/use-sam-3-in-smart-select
- V7 SAM 3: https://www.v7labs.com/changelog/sam-3-text-prompt-segmentation-and-auto-tracking
