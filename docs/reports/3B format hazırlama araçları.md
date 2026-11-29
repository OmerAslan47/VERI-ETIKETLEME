# 3B format hazırlama araçları

Araştırma raporu, 28 Kasım 2026. `data-prep` modülünün boş `format-3d` yuvası için hazırlandı. Bu aşamada kod yazılmadı ve bağımlılık eklenmedi.

## 1. Amaç

Nokta bulutu ve mesh dosyalarını, etiketleriyle birlikte, 3B etiketleme modülünün (`pointcloud-3d`: 3B kutu, nokta bulutu bölütleme, mesh) ve eğitim araçlarının okuyabileceği biçimlere çevirmek, denetlemek ve paketlemek. Bunun için önce şunlara bakıldı: bu işi bugün hangi programlar yapıyor, hangi modern mimarileri kullanıyorlar, hangi makaleler ve standartlar öne çıkıyor, kullanıcılar nerede zorlanıyor. Bu rapor yöntemi önerir; uygulama sizin onayınızdan sonra başlar.

## 2. Bu işi yapan güncel programlar

Sürüm, tarih ve lisanslar 28 Kasım 2026'da kaynağından okundu. "(bilinen)" yazan lisanslar bu oturumda yeniden doğrulanmadı.

### 2.1 Nokta bulutu motorları ve kütüphaneleri

| Araç | Ne yapar | Son durum | Lisans | Bizim için |
|---|---|---|---|---|
| PDAL | Okuyucu → süzgeç → yazıcı hattı (pipeline); destekleyen aşamalarda akış (stream) kipi; COPC, EPT, Arrow okuyucuları | 2.10.2 (Haziran 2026); 2.9.0 (19 Haziran 2025) | BSD | Yalnız yerel ikili (conda, OSGeo4W). İsteğe bağlı dış araç olabilir |
| Open3D | C++/Python 3B işleme, tensör API, GPU | 0.20.0 (16 Eylül 2026): Gaussian splat okuma (PLY, SPLAT, SPZ), paket 335 MB küçüldü | MIT | Yalnız isteğe bağlı Python işçisinde |
| CloudCompare | Masaüstü görüntüleme ve işleme, komut satırı kipi | 2.13.2 kararlı (8 Temmuz 2024); 2.14 beta (21 Kasım 2026) | GPL | Pakete konamaz; kullanıcının kendi aracı olarak kalır |
| laspy (+lazrs) | Python ile LAS/LAZ/COPC | 2.7.0 (14 Ocak 2026) | BSD (bilinen) | Doğrulama betiğinde başvuru okuyucu |
| laz-perf | LAZ çözücü; WASM derlemesi Node'da ve tarayıcıda çalışır | npm paketi 0.0.7 (Şubat 2025); C++ kütüphanesi 3.4.0 (çırağın notu) | Apache-2.0 | Ana süreçte LAZ çözmek için aday |
| copc.js | COPC/LAS/LAZ/EPT okuyucu (TypeScript), laz-perf ile çözer | 0.0.9 (Ağustos 2026) | MIT | COPC için aday. Dosyayı bayt aralıklarıyla okur; Node'da yerel dosya için hazır okuyucusu var (kaynak kodunda doğrulandı) |
| PotreeConverter 2 / Potree-Next | Dev bulutları oktree'ye böler; Potree-Next WebGPU görüntüleyici | 2.1.5 (23 Eylül 2026); Potree-Next, WebGPU Linux ve mobilde yaygınlaşınca Potree 3.0 olacak | PotreeConverter BSD-2 (bilinen); Potree-Next AGPL-3.0 | Ayrıntı düzeyi (LOD) ve oktree fikrinin kaynağı; Potree-Next'in kodu alınamaz |
| Rerun | Çok kipli kayıt ve görüntüleme; Apache Arrow sütunlu parçalar | 0.32/0.33 (2026) | MIT/Apache-2.0 (bilinen) | Sütunlu ara model örneği; README milyonlarca noktada yavaşlığı kendisi yazıyor |
| Lichtblick | Foxglove Studio'nun açık çatalı (BMW, 2024); MCAP, ROS, Velodyne | Foxglove 2.0 açık kaynağı bırakınca doğdu | MPL-2.0 | Sürüş kayıtlarını görüntüleme örneği |

### 2.2 Mesh ve splat araçları

| Araç | Ne yapar | Son durum | Lisans | Bizim için |
|---|---|---|---|---|
| MeshLab / PyMeshLab | Mesh onarma, sadeleştirme, dönüştürme | 2025.07 (22 Temmuz 2025), 3MF desteği | GPL-3.0 (bilinen) | Pakete konamaz |
| Assimp | ~57 mesh biçimi okur, tek veri yapısına çevirir | 6.0.6 (Kasım 2026; 6.0 serisi Mayıs 2025'te başladı) | BSD-3 (bilinen) | Yerel kütüphane; Node'a bağlamak ek iş |
| glTF-Transform | Node içinde glTF okuma, işleme, sıkıştırma | 4.x; `optimize` artık varsayılan olarak Meshopt kullanıyor | MIT | Çekirdeği saf JS, ana süreçte doğrudan çalışır. Meshopt (MIT) ve Draco (Apache-2.0) sıkıştırması WASM modülleriyle |
| `KHR_gaussian_splatting` | Gaussian splat'ları glTF içinde saklama standardı | SIGGRAPH 2025'te duyuruldu, Şubat 2026'da aday sürüm; Khronos deposunda durumu artık "Complete, Ratified" (onay tarihi ve duyurusu bulunamadı) | Khronos | SPZ (MIT) splat'ları PLY'ye göre %90'a kadar küçültüyor |

### 2.3 Veri seti ve etiket dönüştürücüleri

| Araç | Ne yapar | Son durum | Bizim için |
|---|---|---|---|
| Datumaro | `kitti_raw` ↔ `sly_pointcloud` (3B kutu izleri) | Artık open-edge-platform altında; CVAT kendi çatalını kullanıyor | CVAT'ın 3B içe ve dışa aktarımı buna dayanıyor |
| MMDetection3D | KITTI, nuScenes, Waymo, Lyft için `create_data` dönüştürücüleri | Son sürüm v1.4.0 (8 Ocak 2024); Ağustos 2025'te 90 gündür etkinlik yok | Kutu kuralları için fiilî başvuru, ama durgun |
| Pointcept | Veri seti başına ön işleme betikleri; Sonata (CVPR 2025) | Etkin | Eğitim tarafının beklediği düzenin örneği |
| FiftyOne | `.fo3d` sahneleri: PCD nokta bulutu; GLTF, OBJ, PLY, STL, FBX mesh | 0.24'ten beri | Nokta bulutu ve mesh'i tek sahnede tutma örneği |
| VCD (Vicomtech) | ASAM OpenLABEL 1.0 başvuru kütüphanesi | Python 6.0.3 (MIT, Kasım 2023), TypeScript `vcd-ts` | OpenLABEL yazıp okumak için hazır başvuru |

### 2.4 3B etiketleme araçları ne alıp ne veriyor

| Araç | Girdi ve çıktı | Durum |
|---|---|---|
| CVAT (MIT) | 3B görevlerde yalnız küboid (kutu); nokta bölütleme yok; KITTI Raw ve Supervisely Point Cloud (Datumaro üzerinden) | Etkin |
| Xtreme1 (Apache-2.0) | LiDAR + kamera füzyonu | Depo, geliştirici ekibin dağıldığını ve geliştirmenin durduğunu yazıyor |
| labelCloud (GPL-3.0) | .pcd, .ply, .pts, .xyz, .xyzrgb, .xyzn, .bin; çok sayıda etiket biçimi | 1.1.1 |
| SUSTechPOINTS (GPL-3.0) | pcd/bin nokta bulutu + jpg/png görüntü | Sürüm yayımlanmamış |
| ParaLabel (Kitware, Apache-2.0) | ParaView eklentisi; etiketler tek XML dosyasında, KITTI3D'nin zamansız bir türevi | 3 Mart 2025 |
| SALT | Yarı otomatik LiDAR etiketleme | Mart 2025, erken aşama |
| Supervisely (ticari) | .pcd, .ply, .las, .laz; nuScenes, KITTI 3D, KITTI-360, Lyft içe aktarımı | Etkin |
| Segments.ai (ticari) | KITTI/nuScenes .bin; PLY splat desteklenmiyor | 2 Ekim 2025'te Uber satın aldı |

### 2.5 Tablodan çıkan gözlemler

1. Dönüştürme, denetleme ve paketlemeyi birlikte yapan açık bir araç yok. Motorlar (PDAL, Open3D, CloudCompare) geometriyi işliyor; veri seti araçları (Datumaro, mmdet3d, Pointcept) belli veri setlerinin etiketlerini çeviriyor; her etiketleme aracı birkaç sabit düzen kabul ediyor. Yerel bir aracın dolduracağı boşluk burası.
2. İki önemli açık proje durdu (Xtreme1, MMDetection3D), ticari bir oyuncu satın alındı (Segments.ai). Tek bir araca değil, açık belirtimlere (LAS/COPC, PCD, KITTI, nuScenes, OpenLABEL, glTF) dayanmak daha güvenli.
3. Electron ana süreci için saf JS ya da WASM seçenekleri var: LAS/LAZ/COPC için laz-perf ve copc.js, mesh için glTF-Transform, sayfada PCD/PLY için three.js yükleyicileri. PDAL ve Open3D yalnız isteğe bağlı işçi olarak uygun.
4. CloudCompare, MeshLab, labelCloud ve SUSTechPOINTS GPL, Potree-Next AGPL lisanslı: fikir alınabilir, kodları uygulamaya konamaz. LAStools'un işleme araçları kapalı kaynak ve ücretli (çırağın notu); onun yerine Apache-2.0 lisanslı LAZ çözücüleri var.

## 3. Modern mimariler ve biçimler

Bu bölüm çırağın mimari taramasına ve benim program taramama dayanıyor. Kararı etkileyen sürüm, lisans ve sayıları kaynağından kontrol ettim; neyin doğrulandığı Kaynaklar bölümünde yazıyor.

### 3.1 Güncel araçların ortak kalıpları

| # | Kalıp | Ne demek | Kullananlar | Bize etkisi |
|---|---|---|---|---|
| 1 | İşleme ile görüntülemeyi ayırmak | Kayıpsız veri bir biçimde kalır (LAZ/COPC, Parquet, .npy); ekran için ayrıca ayrıntı düzeyli (LOD), parçalı, sıkıştırılmış bir kopya üretilir | Potree, 3D Tiles/Cesium, FiftyOne, splat hatları | Kullanıcının dosyası hiç değişmez; etiketleme ekranı hazırlanmış parçaları okur |
| 2 | Tek dosyada dizinli kap | Binlerce küçük dosya yerine tek dosya ve içinde bayt adresli dizin | COPC (EPT klasörlerinin yerine), Potree 2.0 (3 dosya), MCAP, Zarr v3 | Çıktı tek ya da az sayıda dosya olmalı; Windows'ta binlerce küçük dosya yavaş (çırağın çıkarımı) |
| 3 | Sütunlu öznitelikler | Her öznitelik (x, y, z, yoğunluk, sınıf) ayrı ve bitişik bir tipli dizi | Apache Arrow/Parquet, Waymo v2, Argoverse 2, loaders.gl, Pointcept | İş parçacıkları arasında kopyasız aktarım, three.js'e doğrudan yükleme |
| 4 | Parça parça akış | Dosya sabit boyutlu parçalarla okunur, işlenir, yazılır. Akışa uymayan işlem (komşuluk gerektiren süzgeç gibi) önceden tespit edilir | PDAL stream kipi, copc.js, MCAP, parquet-wasm | V8'in dize sınırı ve iş parçacığı belleği aşılmaz |
| 5 | Uzay doldurma eğrileri | Noktalar Morton/Hilbert sırasına dizilir; yakın noktalar diskte ve bellekte yan yana durur | TileDB, PotreeConverter, Point Transformer V3 | Sıkıştırma, çizim ve eğitim aynı sıradan yararlanır (sonraki iş) |
| 6 | Tek iç model, açık koordinat çerçevesi | İçeride tek kutu kuralı ve çerçeve kaydı; her dış biçim ince bir çevirici | OpenLABEL, MMDetection3D, Datumaro, trajdata, ScenarioNet | KITTI, nuScenes ve Waymo farkları tek yerde ve testle çözülür |

Mevcut YOLO ↔ COCO dönüştürücümüz 6. kalıbı kullanıyor (okuyucu → ara veri seti → yazıcı) ve işi ayrı iş parçacığında yapıyor. 4. kalıbı ise kullanmıyor: COCO dosyasını tek dize olarak okuyor (çok büyük COCO uyarısı bu yüzden var) ve veri setini okuma ile yazma arasında bellekte tutuyor. 3B'de 4. kalıp zorunlu; 1. ve 3. kalıp ile açık çerçeve kaydı da eklenmeli.

### 3.2 Nokta bulutu ve mesh biçimleri

| Biçim | Ne için | Uygulamamızda nasıl okunur |
|---|---|---|
| LAS 1.4 / LAZ | Hava ve yersel LiDAR. Sabit alanlar (sınıf, yoğunluk, dönüş sayısı) ve "extra bytes" ile ek alanlar | LAS: kendi okuyucumuz (düz ikili). LAZ: laz-perf (WASM) |
| COPC | LAZ 1.4 (nokta biçimi 6–8) ve içinde oktree dizini. LAZ 1.4 okuyabilen her okuyucu açar; COPC bilen okuyucu yalnız gereken düğümü çeker | copc.js + laz-perf; yerel dosyayı bayt aralığıyla okur (doğrulandı) |
| PCD | Robotik (PCL, ROS). ASCII, ikili ve sıkıştırılmış ikili | Kendi okuyucumuz. Sıkıştırılmış ikili tür tek bir LZF bloğu ve veriyi sütun sütun saklar: akışla okunamaz, bütün blok bellekte açılır (boyut alanı 32 bit, en fazla 4 GiB) |
| PLY | Tarayıcılar, fotogrametri, mesh. ASCII ya da ikili, istenen kadar alan | Kendi akışlı okuyucumuz |
| KITTI .bin | Sürüş verileri; nokta başına 4 float32 (x, y, z, yansıma) | Kendi okuyucumuz (en basiti) |
| XYZ / TXT | Sütunlu metin | Kendi akışlı okuyucumuz |
| E57 | Yersel tarayıcı arşivi; çok istasyonlu, poz bilgili | npm'de `three-e57-loader` (MIT) ve dayandığı `web-e57` (Apache-2.0) var, denenmedi. Olmazsa isteğe bağlı PDAL |
| MCAP (ROS 2 kaydı) | Zaman damgalı, çok sensörlü kayıt; içinde dizin var | @mcap/core (MIT, 2.4.0), sonraki aşama |
| Parquet / Feather | Waymo v2, Argoverse 2, eğitim tabloları | apache-arrow (Apache-2.0, 21.2.0), parquet-wasm (MIT/Apache-2.0, 0.9.0), sonraki aşama |
| glTF / GLB | Mesh için çalışma biçimi; Draco ve Meshopt sıkıştırması; nokta da tutabilir | glTF-Transform (MIT, 4.5.1) |
| OBJ (+MTL), STL | Yaygın mesh biçimleri | glTF-Transform okumaz; küçük bir okuyucu gerekir |
| Gaussian splat (.ply, .splat, .spz, KHR_gaussian_splatting) | Yeni yakalama türü | Gelecek yuva |

"Kendi okuyucumuz" yazan biçimlerin başlığı basit ve belgeli. Sıkıştırılmış ikili PCD dışındakilerin akışlı okuyucuları bağımlılık olmadan yazılabilir; satır sayısı uygulamada ölçülecek.

### 3.3 Etiket biçimleri

| Etiket türü | Biçim | Kural |
|---|---|---|
| 3B kutu | KITTI label_2 (+ calib) | Kamera çerçevesi (x sağ, y aşağı, z ileri), kutunun taban ortası, boyut sırası h, w, l, dönüş yalnız dikey eksende |
| 3B kutu | nuScenes | Geometrik merkez, boyut sırası w, l, h, dönüş dördey (quaternion) |
| 3B kutu | Waymo | Geometrik merkez, boyut sırası l, w, h, yön açısı (heading) |
| 3B kutu | OpenPCDet ve MMDetection3D "custom" | Satır başına `x y z dx dy dz yön sınıf`; `ImageSets`, `points`, `labels` klasörleri; kamera gerektirmez. Eksenler ve kutu merkezi iki belgede de tanımlı değil (doğrulanacak) |
| 3B kutu | MMDetection3D LiDAR | x ileri, y sol, z yukarı; boyut (l, w, h); açı yukarıdan bakınca saat yönünün tersine artar, 0 = +x (doğrulandı) |
| 3B kutu, çok sensör | ASAM OpenLABEL 1.0 | Koordinat sistemleri, aralarındaki dönüşümler ve sensör akışları dosyanın içinde |
| Nokta bölütleme | SemanticKITTI .label | Nokta başına 32 bit: alt 16 bit sınıf, üst 16 bit örnek kimliği |
| Nokta bölütleme | LAS sınıf alanı | Coğrafi verilerde standart |
| Nokta bölütleme | Pointcept | Öznitelik başına .npy dosyası (`coord.npy`, `color.npy`, `segment.npy`) |
| Mesh etiketi | glTF `EXT_mesh_features` | Köşe ya da doku başına özellik kimliği; 3D Tiles 1.1 de bunu kullanıyor |

MMDetection3D satırını projenin kendi belgesinden doğruladım. KITTI, nuScenes, Waymo, OpenPCDet ve SemanticKITTI satırları bilinen belgelerden ve çırağın notundan geliyor; uygulamada başvuru verisiyle test edilecekler.

### 3.4 Tasarımı belirleyen sınırlar

- **V8 dize sınırı:** Node 24.22.1'de 536.870.888 karakter (UTF-16 kod birimi; ölçtüm). Düz ASCII dosyada bu kadar bayt eder; Türkçe ya da Çince karakterli UTF-8 metinde bayt sayısı farklıdır. Büyük ASCII PLY, PCD, XYZ ya da JSON tek dize olarak okunamaz.
- **İş parçacığı belleği:** 4 GB civarı. Önceki ölçümümüzde bellek taşması bazen yalnız iş parçacığını, bazen bütün süreci düşürdü.
- **WASM belleği (laz-perf):** 32 bit, en fazla 4 GiB (çırağın çıkarımı).
- **WebGPU:** varsayılan arabellek sınırı 256 MiB ve noktalar her zaman 1 piksel (WebGPU belirtimi, çırağın notu). Ekrana giden veri parçalara bölünmeli.
- **float32 hassasiyeti:** yaklaşık 7 anlamlı basamak. UTM gibi büyük koordinatlar (ör. 500.000,123 m) GPU'da milimetreyi kaybeder. Bu yüzden ekran için orijin çıkarılmış float32, saklama için float64 kullanılmalı.

## 4. Makaleler ve standartlar

| Kaynak | Ne gösteriyor | Bize dersi |
|---|---|---|
| Schütz, Ohrhallinger, Wimmer. *Fast Out-of-Core Octree Generation for Massive Point Clouds.* Computer Graphics Forum 39(7), 2020 | Bellekten büyük bulutu diskte parça parça sıralayıp oktreeye diziyor; çıktı tek veri dosyası | Büyük bulut için LOD üretimi bellek sınırına takılmadan yapılabilir |
| Schütz, Kerbl, Wimmer. *Software Rasterization of 2 Billion Points in Real Time.* PACMCGIT 5(3), HPG 2022 | Noktaları GPU hesaplama gölgelendiricisiyle çizmek, donanımın nokta çiziminden çok daha hızlı | Etiketleme ekranı büyüdüğünde WebGPU ile atılacak adım |
| Schütz, Herzberger, Wimmer. *SimLOD: Simultaneous LOD Generation and Rendering for Point Clouds.* PACMCGIT 7(1), I3D 2024 | LOD'u görüntülerken aynı anda kuruyor | "Aç ve hemen bak" deneyimi; tam hazırlık arka planda sürer |
| Kerbl ve ark. *3D Gaussian Splatting for Real-Time Radiance Field Rendering.* ACM TOG 42(4), SIGGRAPH 2023 | Splat'lar yeni bir 3B veri türü oldu | Ara modelde öznitelik kümesi sabit kodlanmamalı (yalnız XYZ+RGB değil) |
| Wu ve ark. *Point Transformer V3.* CVPR 2024 | Noktaları uzay doldurma eğrisine göre sıralamak komşu aramanın yerini alıyor; Pointcept'in veri düzeni | Eğitime çıkışta öznitelik başına .npy |
| Ivanovic ve ark. *trajdata.* NeurIPS 2023 | Farklı veri setlerini bir kez ortak önbelleğe çeviriyor | Okuyucular ince çevirici, içeride tek model |
| Li ve ark. *ScenarioNet.* NeurIPS 2023 | Çok kaynaklı sürüş verisini tek senaryo tanımına indiriyor | Aynı ders |
| Wilson ve ark. *Argoverse 2.* NeurIPS Datasets and Benchmarks (arXiv 2023) | LiDAR taramaları ve kutular Feather/Parquet'te | Eğitim tarafında sütunlu biçim standartlaşıyor |
| COPC 1.0 belirtimi (2021) | Tek dosyada LAZ ve oktree | Büyük coğrafi bulutlar için hazırlama ve görüntüleme biçimi |
| OGC 3D Tiles 1.1 (22-025r4, 2023) | Döşemeler artık glTF; özellik kimlikleri `EXT_mesh_features` ile | Mesh, nokta bulutu ve etiket aynı standartta |
| ASAM OpenLABEL 1.0.0 (2021) | Çok sensörlü etiket; koordinat sistemleri ve akışlar dosyada | Çok sensörlü dışa aktarım için ortak biçim |
| MCAP belirtimi | ROS 2'nin varsayılan kayıt biçimi; dizinle zaman damgasına atlanır | Robot ve araç kayıtlarından kare çekmek (sonraki iş) |
| glTF 2.0 ve `KHR_gaussian_splatting` (Khronos) | Mesh, nokta ve splat tek kapta | Mesh ve splat için ana biçim |
| W3C WebGPU belirtimi | Varsayılan arabellek 256 MiB; 1 piksel nokta | Ekrana giden parçaların boyut sınırı |

İlk üç makalenin künyesini Crossref'ten doğruladım.

## 5. Son kullanıcı sorunları

Kaynak: çırağın taraması, 40 kaynak. Bunların 34'ü GitHub konusu (CVAT, Xtreme1, labelCloud, SUSTechPOINTS, PDAL, Open3D, CloudCompare, MMDetection3D, OpenPCDet, PotreeConverter, laspy, Datumaro, FiftyOne, LAStools); kalanlar 2 CloudCompare forum konusu, 2 GIS StackExchange ve 2 Stack Overflow sorusu. 36 kaynak 2024–2026 tarihli. G2, Capterra, TrustRadius ve Reddit araçlarımıza kapalıydı (HTTP 403 ya da güvenlik engeli). G2'de tek tek yorum sayfalarını uygulama içi tarayıcıyla açabildim. Kendim doğruladığım örnekler "(doğrulandı)" diye işaretli; diğerleri çırağın notundan.

| # | Sorun | Ne oluyor | Örnek | Sıklık |
|---|---|---|---|---|
| 1 | Biçim uyumsuzluğu, öznitelik kaybı | Yoğunluk, sınıf, zaman, renk ya da özel alanlar sessizce düşüyor ya da daha dar tipe çevriliyor | Open3D #6642: özel öznitelik PLY'de kalıyor, PCD'ye yazınca sessizce kayboluyor (doğrulandı). CloudCompare #2045: LAS'taki double ve uint64 alanlar float'a çevriliyor, değerler taşıyor (doğrulandı) | Yüksek |
| 2 | Koordinat çerçevesi, kutu kuralı, CRS | Eksen, açı yönü, boyut sırası ve kutu merkezi araçtan araca değişiyor; kutular bir araçta doğru, ötekinde ters | MMDetection3D #443: MMDetection3D kutuları saat yönünde, OpenPCDet ters yönde döndürüyordu (2021, doğrulandı). Xtreme1 #308: BasicAI JSON'dan KITTI'ye kutu çevirisi belirsiz | Yüksek |
| 3 | Büyük dosya, bellek, çökme | Okuyucular bütün dosyayı belleğe alıyor; web araçları görülen kareleri bırakmıyor | Open3D #7402: 1,2 milyar noktalık 18 GB PCD, 600 GB'tan fazla bellekli makinede çöküyor (doğrulandı). SUSTechPOINTS #220: 1000'den fazla karelik klasörde tarayıcı 200. kare civarında çöküyor (doğrulandı) | Yüksek |
| 4 | Etiketten eğitime aktarım | Eğitim araçları katı klasör düzeni ve gizli dosyalar bekliyor; dışa aktarılan etiketler eğitimi çökertiyor | MMDetection3D #2605: belgedeki özel veri seti yolu "desteklenmiyor" hatası veriyor (40 yorum). SUSTechPOINTS #193: dışa aktarılan KITTI etiketleri OpenPCDet eğitimini çökertiyor | Yüksek |
| 5 | Kurulum ve bağımlılık | Python, CUDA, NumPy 2 ve derleme sürümleri çakışıyor; Windows daha çok etkileniyor | MMDetection3D #2759: mmcv/PyTorch sürüm bağımlılığı ve bozuk demo şikâyeti, 105 tepki (doğrulandı). Open3D #7318: Python 3.13 paketi yok, 42 tepki | Yüksek |
| 6 | Etiketleme arayüzü eksikleri | Nokta bölütleme yok, seyrek bulutta nokta boyu ayarlanmıyor, sonraki kareye etiket taşınmıyor | CVAT #8318: 3B'de nokta bölütleme yok. FiftyOne #4204: bölütleme etiketleri renge gömülüyor, yoğunluk görülemiyor. Xtreme1 #221: sonraki kareye etiket kopyalama yok | Yüksek |
| 7 | Sessiz dönüştürme hataları | Hata vermeden yanlış çıktı üretiliyor | Datumaro #1578: KITTI dışa aktarımında h ve w yer değiştirmiş (doğrulandı). labelCloud #163: sahneler arasında gidip gelince kutu yüksekliği kayıyor | Orta |
| 8 | Çok sensörlü kalibrasyon | Dış parametre matrisinin yönü ve düzeni karışıyor; izdüşüm kayıyor | Xtreme1 #292: kamera dış parametre matrisi verilince kamera sahnede yanlış yere konuyor; matrisin LiDAR'dan kameraya olması gerekiyor (doğrulandı). Stack Overflow 77807199: LiDAR'dan görüntüye izdüşümde 0,5–1 m kayma | Orta |
| 9 | Boyut, sıkıştırma, döşeme | COPC yazma ve büyük bulutu döşeme araçlarda eksik ya da kırılgan | laspy: COPC yazma desteklenmiyor (GIS StackExchange). PotreeConverter #672: 40–60 GB bulutlarda eksik çıktı | Orta |
| 10 | Mesh hazırlama | Mesh etiketleme yok denecek kadar az; doku ve malzeme bağlantıları kopuyor | CVAT #6900: 3B kipte mesh etiketlenemiyor (2023). Open3D #6954: çok dokulu mesh OBJ'ye tek malzemeyle yazılıyor | Orta |
| 11 | Lisans ve ticari kısıtlar | Ücretli lisans sınırları belirsiz; açık sürümde bazı özellikler yok | LAStools #222: lasmerge'ün 3 milyon noktadan sonra ücretli lisans isteyip istemediği belirsiz. Xtreme1 #221: kare kopyalama bulut sürümünde var, açık sürümde yok | Düşük (açık kaynak takipçilerinde) |

**Ticari araç yorumu (G2):** Segments.ai'ın G2 sayfasında 22 yorum var; satıcının verdiği ekip planı fiyatı yıllık 9.600 $. Bir araştırma görevlisi (9 Haziran 2023, 4/5) 3B görünümün hesaplama yükü yüzünden zaman zaman takıldığını yazıyor. Aynı kişi aynı noktaya birden çok örnek kimliği verilebilmesini istiyor; örneği tarımdan: hem bitki hem yaprak kimliği (doğrulandı). Ticari araçlar için yorum verisi az; bu bölümün ağırlığı açık kaynak takipçilerinde.

**Kullanıcıların en sık istedikleri:**
1. Renge gömülmeyen, ayrı kanalda nokta bölütleme etiketleri.
2. Eğitim biçimlerine (KITTI, nuScenes, OpenPCDet, MMDetection3D) tek adımda ve denetlenmiş dönüşüm.
3. Dönüşümde bütün özniteliklerin korunması (float64, uint64, yoğunluk, PCD rengi, LAS ek alanları).
4. Bellek taşırmadan akışlı işleme; döşeme ve COPC okuma-yazma.
5. Kalibrasyon ve koordinat çerçevesini önizleyerek denetleme.
6. Sekans özelliklerinin yerelde ve ücretsiz olması (sonraki kareye kopyalama, seyrek bulutta nokta boyu).
7. Mesh etiketleme ve dokuyu bozmayan düzenleme.
8. Windows'ta kurulumsuz çalışan yerel paket.

## 6. Modern çözüm önerileri

| Sorun | Çözüm | Teknoloji ve yöntem |
|---|---|---|
| 1. Öznitelik kaybı | Şemalı ara model. Hedef biçim bir alanı tutamıyorsa ya da daraltıyorsa (float64 → float32 gibi) yazmadan önce uyarı ve etkilenen nokta sayısı | Her öznitelik: ad, tip, anlam. Her yazıcının bir yetenek tablosu var. Uyarılar mevcut WARNINGS raporuna eklenir |
| 2. Koordinat ve kutu kuralları | İçeride tek kutu kuralı, her veri setinde açık çerçeve kaydı. Her biçim için çift yönlü çevirici ve gidiş-dönüş testi | Sağ elli, z yukarı, x ileri; geometrik merkez, (l, w, h), dördey. KITTI, OpenPCDet, OpenLABEL, sonra nuScenes ve Waymo |
| 2b. Büyük coğrafi koordinatlar | Konumlar ara modelde float64; ekran için orijin çıkarılmış float32. Orijin çıktıyla birlikte yazılır | CloudCompare'in "global shift" fikrinin açık ve geri alınabilir hali |
| 3. Büyük dosya ve bellek | Tek akışlı iş: parça oku → dönüştür → parça yaz. Bütün bulut hiçbir zaman bellekte durmaz | Mevcut iş parçacığı altyapısı (tek iş, ilerleme, iptal, SOURCE_LOST) kalır. Ama veri setini okuma ile yazma arasında bellekte tutan `read` / `keep` / `write` akışı 3B'ye uymaz; okuma yalnız başlığı ve özeti çıkarır, yazma diskten diske parça parça akar. Kopyasız ArrayBuffer aktarımı yalnız iş parçacığından ekrana önizleme gönderirken gerekir |
| 3b ve 9. Dev bulutlar | Görüntüleme için COPC (LOD içinde hazır). LAS/LAZ → COPC dönüşümü isteğe bağlı PDAL işçisiyle | copc.js düğüm düğüm okur |
| 4. Eğitime aktarım | Hedef aracın beklediği düzeni birebir üreten yazıcılar ve ön denetim | Kamerasız veride KITTI yerine "custom" düzeni: OpenPCDet ve MMDetection3D aynı klasörleri ve aynı satır biçimini kullanıyor (noktalar OpenPCDet'te .npy, MMDetection3D'de .bin). Sahte kalibrasyon dosyası yazılmaz |
| 6. Nokta bölütleme etiketleri | Etiketler ayrı dizide, nokta sırasına bağlı; renge gömülmez. Sınıf ve örnek kimliği ayrı tutulur | SemanticKITTI .label, LAS sınıf alanı, Pointcept .npy; nokta ve etiket sayısı karşılaştırılır |
| 7. Sessiz hatalar | Ön denetim raporu ve başvuru okuyucularla dış denetim betiği | NaN ya da sonsuz koordinat, boş kare, sıfır boyutlu kutu, etiket sayısı uyuşmazlığı. `scripts/verify-3d.py` |
| 8. Kalibrasyon | Dış parametreler yönüyle adlandırılır (`lidar_to_camera`); matris boyutu ve düzeni denetlenir | İzdüşüm önizlemesi sonra, etiketleme modülünde |
| 10. Mesh | glTF çalışma biçimi; doku ve malzeme bağlantıları denetlenir. glTF öznitelikleri köşe başınadır: köşe etiketi doğrudan öznitelik olur; yüz etiketi için ya köşeler yüz başına ayrılır ya da yüz sırasına bağlı ayrı bir dizi tutulur | glTF-Transform. OBJ ve STL için küçük okuyucu. Draco sıkıştırması köşe ve yüz sırasını değiştirir: etiketler sıkıştırmadan önce özniteliğe yazılır ki köşelerle birlikte taşınsın; dışarıda ayrı dizi tutulacaksa sıkıştırma kullanılmaz |
| 5 ve 11. Kurulum ve lisans | Çekirdek saf JS/WASM. Ağır araçlar isteğe bağlı, algılanan dış işçi. GPL, AGPL ya da kapalı kod yok | copc + laz-perf + glTF-Transform. PDAL Windows'ta conda ya da OSGeo4W ile kurulan ayrı bir program (PyPI paketi yalnız kaynak kodu, derleme ister); uygulama `pdal` komutunu ffmpeg gibi algılar. Open3D pip ile kurulur, kullanıcının Python 3.12 ortamında aranır |

### 6.1 Önerilen ara model (taslak, onayınıza bağlı)

```text
Nokta parçası:  count; positions: Float64Array (x,y,z); attrs: { ad → tipli dizi }
Şema:           [{ ad, tip, anlam }]   anlam: yoğunluk | renk | sınıf | örnek | özel
Meta:           kaynak biçim, LAS ölçek ve kaydırması, çerçeve adı, birim
Kutu:           merkez (geometrik, m), boyut (l, w, h), dönüş (dördey), çerçeve, sınıf, örnek kimliği
Çerçeve kaydı:  ad → 4x4 dönüşüm, adı yönünü söyler (lidar_to_ego, lidar_to_camera)
```

- LAS'ın ölçek ve kaydırma değerleri saklanır ki LAS → LAS dönüşümü birebir olsun.
- Dönüş dördey olarak tutulur. Yalnız yön açısı tutan bir hedefe (KITTI, Waymo) yazarken kutunun yalpa ya da yunuslama açısı sıfır değilse uyarı verilir.
- Ekrana gidecek veri bu modelden üretilir; model ekran için değiştirilmez.

## 7. Yöntem ve plan önerisi

Her aşama ayrı yapılır, iki aşamalı doğrulamadan geçer ve siz isteyince commit edilir. Çırak (en güçlü model) okuyucuları, yazıcıları ve testleri yazar. Ben farkı okurum, testleri yeniden koşarım, başvuru okuyucularla dış denetimi yapar ve uygulamada denerim.

**Sıra, 29 Kasım 2026'daki cevaplarınıza göre güncellendi:** önce sürüş tipi LiDAR kareleri, hedef OpenPCDet ve MMDetection3D, mesh sonra, dış araçlar isteğe bağlı. İki araç KITTI, nuScenes ve Waymo'yu kendi dönüştürücüleriyle zaten okuyor. Bizim işimiz, sizin kendi verinizi ve etiketlerinizi onların okuduğu düzene denetlenmiş olarak sokmak.

1. **Sürüş karesi nokta bulutları (bağımlılık yok).**
   - Okuma: `.bin` (float32; KITTI ve MMDetection3D için 4 sütun, nuScenes için 5), OpenPCDet `.npy`, PCD (ASCII, ikili, sıkıştırılmış ikili), PLY (ASCII, ikili; yalnız noktalar).
   - Yazma: `.bin` ve `.npy` (x, y, z, yoğunluk; float32), PCD ikili, PLY ikili.
   - Klasör girildiğinde kareler tek tek işlenir; büyük tek dosya parça parça okunur.
   - Şemalı ara model ve öznitelik kaybı uyarıları; kaynakta yoğunluk yoksa 0 yazılır ve uyarılır. İlerleme ve iptal; `format-3d` ekranı 7 dilde.
   - Bitti sayılır: Node testleri ve gidiş-dönüşler, büyük ASCII dosyayla uçtan uca deneme, pypcd4, plyfile ve numpy ile dış denetim, uygulamada elle deneme. (Planda Open3D vardı; paketi yüzlerce MB olduğu için onayınızla ~3 MB'lık pypcd4 + plyfile seçildi.)
   - **Durum (29 Kasım 2026): tamam.** `npm test` 63/63; dış denetim 48 kaynak/hedef çiftinde değerleri, tipleri, alan adlarını, uyarıları ve atılan alanları birebir doğruladı ve bilerek bozulan dönüştürücüyü yakaladı. 654 MB'lık ASCII PCD (29 milyon nokta) .bin'e çevrildi ve her değer numpy ile tuttu. Uygulamada uçtan uca deneme (seçme, 4 hedef, hata, ilerleme, durdurma, 7 dil) geçti; en küçük pencerede seçim kutusu taşması bulunup düzeltildi.
   - **Bilinen sınır:** dosya 16 MiB'lık parçalarla okunur (tek dev dize yok), ama her kare bellekte bütünüyle durur (nokta × alan baytı; 30 milyon noktalık kare ~720 MB). Ölçüm doğrusal: nokta başına ~0,54 µs. Tek dev dosyayı akışla işlemek 5. aşamaya (LAS/LAZ) kaldı.
2. **3B kutular ve eğitim paketi.**
   - İç kutu modeli ve çerçeve kaydı.
   - KITTI (label_2 + calib; kameralı veri) okuma ve yazma.
   - "custom" düzeni okuma ve yazma: OpenPCDet ile MMDetection3D aynı klasörleri (`ImageSets/train.txt`, `val.txt`, `points/`, `labels/`) ve aynı satırı (`x y z dx dy dz yön sınıf`) kullanıyor. Tek fark nokta dosyası: OpenPCDet'te `.npy`, MMDetection3D'de `.bin`. Kalibrasyon gerekmez.
   - Eğitim/doğrulama bölmesi ve ön denetim: sıfır boyutlu kutu, NaN, listede olmayan sınıf, boş etiket dosyası, nokta aralığı dışındaki kutu.
   - Başlamadan doğrulanacak: iki araçta kutu merkezinin tanımı (iki belge de söylemiyor) ve MMDetection3D'nin `create_data.py custom` komutunun çalışıp çalışmadığı.
   - Bitti sayılır: gidiş-dönüş testleri, elle hesaplanmış köşe koordinatlarıyla doğru cevap testleri, paket düzenini okuyan dış denetim.
3. **Nokta bölütleme etiketleri.** SemanticKITTI `.label` okuma ve yazma; nokta ve etiket sayısı denetimi.
4. **ROS 2 kayıtlarından kare çıkarma (gerekirse).** MCAP kaydındaki LiDAR mesajlarını kare kare PCD ya da `.bin` olarak çıkarma (`@mcap/core`, MIT). Ham veri kayıt olarak geliyorsa öne alınır.
5. **LAS / LAZ / COPC.** LAS okuma ve yazma (ek alanlar dahil), LAZ okuma (`laz-perf`, Apache-2.0), COPC okuma (`copc`, MIT), LAS sınıf alanı. PDAL kuruluysa LAZ/COPC yazma, E57 ve CRS dönüşümü onunla yapılır.
6. **Mesh.** glTF/GLB (glTF-Transform, MIT), OBJ (+MTL), PLY mesh, STL. Doku ve malzeme denetimi; köşe etiketleri glTF özniteliğinde, yüz etiketleri 6. bölümdeki yolla. Open3D kuruluysa mesh onarımı ve sadeleştirme onunla yapılır.

Dış araçlar ayrı bir aşama değil, ilgili aşamaya bağlı. Kurulu olmayan için ekran neyin eksik olduğunu söyler.

Sonraya kalanlar: XYZ/TXT, OpenLABEL, nuScenes ve Waymo yazma, Gaussian splat, Waymo v2 Parquet. Büyük bulutu WebGPU ile çizmek etiketleme modülünün işi.

## 8. Test planı

1. **Birim testleri.** Her okuyucu ve yazıcı için test içinde üretilen küçük örnekler; indirme yok. ASCII ve ikili, küçük ve büyük endian, boş bulut, NaN, ek alanlar.
2. **Gidiş-dönüş.** A → ara model → A birebir aynı olmalı (konumlar float64 olarak eşit, öznitelikler bit bit aynı). A → B → A'da kayıp yalnız raporlanan alanlarda olmalı.
3. **Kutularda doğru cevap.** Elle hesaplanmış köşe koordinatları; her biçim için açı yönü ve boyut sırası ayrı ayrı test edilir.
4. **Büyük dosya.** 600 MB'tan büyük ASCII PCD/PLY ve birkaç GB'lık ikili dosya; bellek tepe değeri ölçülür (COCO'daki 638 MB'lık deneme gibi).
5. **Dış denetim betiği (`scripts/verify-3d.py`).** Çıktıları Open3D (PCD, PLY), laspy (LAS, LAZ) ve numpy (.bin, .label, .npy) ile okur. Nokta sayısını ve özniteliklerin en küçük, en büyük ve toplam değerlerini girdiyle karşılaştırır. Open3D'de özel alanlar için tensör okuyucusu (`o3d.t.io`) kullanılır, çünkü eski okuyucu özel alanları düşürüyor (Open3D #6642 ve #7402 hâlâ açık); gerekirse `pypcd4` ikinci okuyucu olur. Bu okuyucular kutu biçimlerini tanımaz: kutular için köşe koordinatları, devkit formülleriyle (KITTI `computeBox3D`, nuScenes `Box.corners`) ayrıca yazılmış bir Python fonksiyonuyla hesaplanıp karşılaştırılır. Betik bilerek bozulmuş örnekleri yakalamalıdır. Python paketleri yalnız geliştirmede ve onayınızla kurulur. 1. aşamada okuyucular numpy, pypcd4 1.5.1 ve plyfile 1.1.5 oldu (Open3D kurulmadı); laspy LAS aşamasında eklenecek.
6. **Gerçek örnek veri.** Küçük kamu örnekleri: bir KITTI karesi, PDAL'ın test COPC dosyası, Khronos glTF örnek modelleri. Her indirme için ayrıca onay istenir. Lisansları (KITTI ticari olmayan kullanım) yüzünden uygulamaya konmazlar.

## 9. Riskler ve açık sorular

**Riskler**
- COPC olmayan büyük LAZ: laz-perf'in JS arayüzü bütün sıkıştırılmış dosyayı WASM belleğine istiyor olabilir. Parça tablosuyla okuma denenecek; olmazsa dış işçi kullanılır. Henüz denenmedi.
- LAZ ve COPC yazma: JS'de yapılıp yapılamayacağı doğrulanmadı.
- E57: npm'deki `three-e57-loader` / `web-e57` denenmedi; olgun değilse PDAL'a kalır.
- Sıkıştırılmış ikili PCD akışla okunamaz; büyük dosyada bellek sınırına takılabilir.
- Kutu kuralı hataları en sinsi hata türü. Testi olmayan çevirici yazılmayacak.
- Veri seti lisansları: KITTI, Waymo ve Argoverse verileri ticari olmayan kullanım içindir; örnek veri pakete konmaz.
- Durgun projeler (MMDetection3D, Xtreme1): araçlara değil, belirtimlere dayanılacak.
- Gaussian splat biçimleri yeni oturuyor; bu yüzden sonraya bırakıldı.

**Cevaplanan sorular (29 Kasım 2026)**
1. Önce sürüş tipi LiDAR kareleri: KITTI `.bin`, PCD, PLY ve 3B kutular.
2. Hedef eğitim araçları: OpenPCDet ve MMDetection3D.
3. Mesh sonra.
4. İsteğe bağlı dış araçlar kullanılacak (PDAL, Open3D); uygulama yalnız algılar, kurmaz.

**Açık kalanlar**
- Ham veriler ROS kaydı (MCAP ya da bag) olarak mı geliyor? Öyleyse 4. aşama öne alınabilir.
- "custom" düzeninde kutu merkezi: z kutunun ortası mı, tabanı mı? OpenPCDet ve MMDetection3D belgeleri söylemiyor; 2. aşamadan önce kaynak koddan doğrulanacak.
- MMDetection3D belgesi `tools/create_data.py custom` komutunu gösteriyor. Çırağın notundaki #2605'e göre bu komut "desteklenmiyor" hatası veriyor (bunu doğrulamadım). Çalışmıyorsa .pkl bilgi dosyalarını üreten küçük bir betik gerekebilir.

## 10. Bu rapor nasıl doğrulandı

- **Program taraması** benim; sürüm, tarih ve lisanslar kaynağından okundu. İki bilgi çırağın notuyla düzeltildi: PotreeConverter 2.1.5 ve `KHR_gaussian_splatting`'in onaylanması.
- **Kullanıcı sorunları** çırağın taraması. 8 GitHub konusunu API'den ya da sayfasından kontrol ettim, hepsi tuttu (5. bölümde "doğrulandı" yazanlar). Xtreme1 #292'nin yorum sayısını doğrulayamadım; rapora koymadım.
- **Mimari ve makaleler** çırağın taraması. 14 iddiayı kontrol ettim, hepsi tuttu: Node dize sınırı, 6 npm paketinin sürüm ve lisansı, 3 makale künyesi, splat uzantısının durumu, PotreeConverter sürümü, Potree-Next lisansı ve MMDetection3D kutu kuralları.
- **Çırağın denetimi (ikinci aşama):** raporun ilk hâlini en güçlü modelle, notlara ve 25 kaynağa karşı denetledi. 12 bulgu çıktı: 6 yanlış, 1 eskimiş, 1 dayanaksız, 4 belirsiz. Hepsini kendim doğruladım ve düzelttim (ayrıntı: `agy-report-audit.md`). En önemlileri: mevcut dönüştürücü parça parça akış kullanmıyor; mevcut iş parçacığı protokolü 3B'ye olduğu gibi uymuyor; PDAL Windows'ta pip ile değil conda ya da OSGeo4W ile kurulur; glTF'te yüz başına öznitelik yok; dize sınırı bayt değil karakter. Çırağın tek yanlışı: `web-e57`'nin lisansı MIT değil Apache-2.0 (npm'den baktım). G2 yorumunu çırak açamadı; ben uygulama içi tarayıcıda açmıştım.
- "Çırağın notu" ya da "çırağın çıkarımı" yazan bilgiler doğrulanmadı.

## Kaynaklar

Tam listeler araştırma notlarında: `docs/research_notes/3B format hazırlama araçları/` içinde `tools-landscape.md` (54 kaynak), `agy-user-problems.md` (40 kaynak), `agy-architectures.md` (40 kaynak). Aşağıda bu raporda kullanılanlar var; "doğrulandı" yazanları kendim kontrol ettim.

**Biçimler, paketler, belirtimler**
1. COPC 1.0 belirtimi: https://copc.io/
2. copc.js: https://github.com/connormanning/copc.js (getter ve okuma kodu okundu; npm 0.0.9, MIT, doğrulandı)
3. laz-perf: https://github.com/hobuinc/laz-perf (Apache-2.0; npm 0.0.7, doğrulandı)
4. glTF-Transform: https://gltf-transform.dev/ (npm 4.5.1, MIT, doğrulandı)
5. MCAP: https://mcap.dev/spec (@mcap/core 2.4.0, MIT, doğrulandı)
6. Apache Arrow: https://github.com/apache/arrow (npm apache-arrow 21.2.0, Apache-2.0, doğrulandı)
7. parquet-wasm: https://github.com/kylebarron/parquet-wasm (npm 0.9.0, MIT veya Apache-2.0, doğrulandı)
8. PDAL: https://github.com/PDAL/PDAL (BSD, doğrulandı)
9. PotreeConverter sürümleri: https://github.com/potree/PotreeConverter/releases (2.1.5, doğrulandı)
10. Potree-Next lisansı: https://github.com/m-schuetz/Potree-Next (AGPL-3.0, LICENSE dosyası okundu)
11. `KHR_gaussian_splatting`: https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_gaussian_splatting ("Complete, Ratified", doğrulandı)
12. MMDetection3D koordinat sistemleri: https://github.com/open-mmlab/mmdetection3d/blob/main/docs/en/user_guides/coord_sys_tutorial.md (doğrulandı)
13. OGC 3D Tiles 1.1: https://docs.ogc.org/cs/22-025r4/22-025r4.html
14. ASAM OpenLABEL 1.0.0: https://www.asam.net/standards/detail/openlabel/
15. W3C WebGPU: https://www.w3.org/TR/webgpu/
16. Waymo Open Dataset: https://github.com/waymo-research/waymo-open-dataset
17. Node dize sınırı: yerel ölçüm, `node -e "require('buffer').constants.MAX_STRING_LENGTH"` → 536870888 karakter (Node 24.22.1)

**Makaleler**
18. Schütz, Ohrhallinger, Wimmer (2020): https://doi.org/10.1111/cgf.14134 (Crossref, doğrulandı)
19. Schütz, Kerbl, Wimmer (2022): https://doi.org/10.1145/3543863 (Crossref, doğrulandı)
20. Schütz, Herzberger, Wimmer (2024), SimLOD: https://doi.org/10.1145/3651287 (Crossref, doğrulandı)
21. Kerbl ve ark. (2023), 3D Gaussian Splatting: https://arxiv.org/abs/2308.04079
22. Wu ve ark. (2024), Point Transformer V3: https://arxiv.org/abs/2312.10035
23. Ivanovic ve ark. (2023), trajdata: https://arxiv.org/abs/2307.13924
24. Li ve ark. (2023), ScenarioNet: https://arxiv.org/abs/2306.12241
25. Wilson ve ark., Argoverse 2: https://arxiv.org/abs/2301.00493

**Kullanıcı sorunları**
26. Open3D #6642 (doğrulandı): https://github.com/isl-org/Open3D/issues/6642
27. CloudCompare #2045 (doğrulandı): https://github.com/CloudCompare/CloudCompare/issues/2045
28. MMDetection3D #443 (doğrulandı): https://github.com/open-mmlab/mmdetection3d/issues/443
29. Xtreme1 #308: https://github.com/xtreme1-io/xtreme1/issues/308
30. Open3D #7402 (doğrulandı): https://github.com/isl-org/Open3D/issues/7402
31. SUSTechPOINTS #220 (doğrulandı): https://github.com/naurril/SUSTechPOINTS/issues/220
32. MMDetection3D #2605: https://github.com/open-mmlab/mmdetection3d/issues/2605
33. SUSTechPOINTS #193: https://github.com/naurril/SUSTechPOINTS/issues/193
34. MMDetection3D #2759 (doğrulandı): https://github.com/open-mmlab/mmdetection3d/issues/2759
35. Open3D #7318: https://github.com/isl-org/Open3D/issues/7318
36. CVAT #8318: https://github.com/cvat-ai/cvat/issues/8318
37. FiftyOne #4204: https://github.com/voxel51/fiftyone/issues/4204
38. Xtreme1 #221: https://github.com/xtreme1-io/xtreme1/issues/221
39. Datumaro #1578 (doğrulandı): https://github.com/open-edge-platform/datumaro/issues/1578
40. labelCloud #163: https://github.com/ch-sa/labelCloud/issues/163
41. Xtreme1 #292 (doğrulandı): https://github.com/xtreme1-io/xtreme1/issues/292
42. Stack Overflow 77807199: https://stackoverflow.com/questions/77807199/shift-in-2dimage-when-converting-from-lidar-point-cloud-to-2d-image
43. GIS StackExchange 480878: https://gis.stackexchange.com/questions/480878/writing-copc-is-not-supported-laspy
44. PotreeConverter #672: https://github.com/potree/PotreeConverter/issues/672
45. CVAT #6900: https://github.com/cvat-ai/cvat/issues/6900
46. Open3D #6954: https://github.com/isl-org/Open3D/issues/6954
47. LAStools #222: https://github.com/LAStools/LAStools/issues/222
48. G2, Segments.ai yorumu (doğrulandı): https://www.g2.com/products/segments-ai/reviews/segments-ai-review-8198336
49. G2, Segments.ai sayfası (yorum sayısı ve fiyat, doğrulandı): https://www.g2.com/products/segments-ai/reviews

**Denetimde eklenenler**
50. Assimp son sürüm: https://github.com/assimp/assimp/releases/latest (v6.0.6, doğrulandı)
51. PyPI pdal (yalnız kaynak paketi): https://pypi.org/pypi/pdal/json (doğrulandı)
52. npm `three-e57-loader` (MIT) ve `web-e57` (Apache-2.0): https://www.npmjs.com/package/three-e57-loader (doğrulandı)
53. PCD biçimi (sıkıştırılmış ikili, LZF): https://github.com/PointCloudLibrary/pcl/blob/master/doc/tutorials/content/pcd_file_format.rst
54. `EXT_mesh_features` (köşe ya da doku başına kimlik): https://github.com/CesiumGS/glTF/tree/3d-tiles-next/extensions/2.0/Vendor/EXT_mesh_features
55. Çırağın denetim raporu: `docs/research_notes/3B format hazırlama araçları/agy-report-audit.md`

**Sıra güncellemesinde eklenenler (29 Kasım 2026)**
56. OpenPCDet özel veri seti rehberi: https://github.com/open-mmlab/OpenPCDet/blob/master/docs/CUSTOM_DATASET_TUTORIAL.md (klasörler, `.npy`, satır biçimi, `create_custom_infos`; okundu)
57. MMDetection3D özel veri seti rehberi: https://github.com/open-mmlab/mmdetection3d/blob/main/docs/en/advanced_guides/customize_dataset.md (klasörler, float32 `.bin`, satır biçimi, kalibrasyonsuz düzen; okundu)
