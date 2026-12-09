# Temizlik ve kalite (`quality`)

Tarih: 9 Aralık 2026. Kaynaklı ayrıntı: `docs/research_notes/Temizlik ve kalite/agy-tools-methods.md` (agy, 12 kaynak; iki varsayılan Claude tarafından kaynak koddan yeniden okundu: Datumaro `DEFAULT_IMBALANCE_RATIO_THR = 50`, imagededup `max_distance_threshold = 10`).

## 1. Amaç
Eğitime girmeden önce bir görüntü veri setindeki sorunları bulmak ve kaynağa dokunmadan temiz bir kopya çıkarmak. Beş slot:
- `duplicates`: birebir ve benzer kopyalar
- `split-leakage`: train/val/test arasında sızan görüntüler
- `label-consistency`: bozuk, tanımsız, taşan, çift ya da çelişen etiketler
- `class-balance`: sınıf dağılımı ve dengesizlik
- `threshold`: kullanıcının ayarladığı eşiklerle geçti/kaldı kararı

Kısıt: uygulama tamamen çevrimdışı çalışır. Yeni npm paketi, Python paketi, model ya da indirme yoktur. ffmpeg zaten uygulamanın bağımlılığıdır (PATH ya da `FFMPEG_DIR`).

## 2. Güncel araçlar ne yapıyor
| Araç | Kopya / benzer | Sızıntı | Etiket denetimi | Denge |
|---|---|---|---|---|
| imagededup | pHash 32×32 DCT, 64 bit, Hamming ≤ 10 varsayılan | yok | yok | yok |
| CleanVision | MD5 (çözülmüş piksel) birebir; pHash aynı özet = benzer | yok | yok | yok |
| FiftyOne Brain | dosya özeti birebir; ResNet18 gömme + kosinüs 0,2 | `compute_leaky_splits` (aynı gömme, farklı bölüm) | yok | yok |
| Deepchecks | satır kopyası oranı ≤ 0,05 (uyarı) | aHash Hamming < 4, koşul 0 (kaldı) | yok | en az/en çok oranı |
| Datumaro | yok | yok | tanımsız sınıf, < 1 px kutu, NaN, sınıf ortalamasından 5σ uzak | dengesizlik oranı ≥ 50, az örnek ≤ 1 |
| Ultralytics | yok | yok | koordinat ≤ 1,01, < 10 px görüntü bozuk, birebir aynı satır silinir | yok |
| Roboflow Health Check | yok | yok | yok | ortalamanın %75'inden az = "under" |

Gömme tabanlı yöntemler (FiftyOne, fastdup, cleanlab) model ister. Bu yüzden çevrimdışı ve bağımlılıksız kurala uymazlar. Hiçbir araç "aynı kutu, farklı sınıf" durumunu denetlemiyor (Datumaro ve Ultralytics'te doğrulandı); bunu biz ekliyoruz.

## 3. Mimari kalıp
Projedeki dönüştürme aracının kalıbı aynen kullanılır:
- Okuyucular `convert.js` ara veri setini doldurur. `readYolo`, `readCoco` ve `readLabelme` yeniden kullanılır. Onlara yalnız isteğe bağlı bir `onIssue` geri çağırması, etiket dosyası yolu ve COCO görüntü kimliği eklenir, böylece her sorun hangi dosyada olduğuyla bildirilir.
- Ağır iş (okuma, özet çıkarma, n² karşılaştırma, temiz kopya) bir iş parçacığında (`quality-worker.js`, mevcut `convert-client.js`) çalışır. Durdurma ve ilerleme vardır; ana süreç donmaz.
- Görüntü yolları ana süreçte kalır. Sayfa yalnız göreli adları ve küçük resimleri (`veri-media://quality/<çalışma>/<sıra>`) görür.

## 4. Kullanıcı sorunları ve karşılığı
- Kopyalar ve sızıntı başarıyı şişirir (val'deki görüntü train'de de varsa model onu ezberden bilir). Karşılığı: train'dekini tutup val/test kopyasını çıkaran temiz kopya.
- Kopya grubunun üyeleri farklı etiketlenmişse bu tutarsızlıktır (`inconsistentDuplicate`).
- Taşan ya da bozuk satırlar Ultralytics'te sessizce düşer ya da kırpılır, kullanıcı fark etmez. Bunlar dosya adıyla listelenir.
- Az örnekli ve kullanılmayan sınıflar eğitimde sessiz başarısızlık yaratır. Bunlar sınıf başına ve bölüm başına gösterilir.

## 5. Seçilen yöntem
- **Birebir kopya:** dosya baytlarının SHA-256'sı (FiftyOne gibi). Yalnız üst verisi farklı kopyayı benzer kopya taraması yakalar (uzaklık 0).
- **Benzer kopya:** imagededup PHash. ffmpeg görüntüyü 32×32 griye indirir (önce boyut, sonra gri). 2B DCT alınır, sol üst 8×8 katsayı kullanılır. Bir bit, katsayı DC hariç 63 katsayının ortancasına eşit ya da büyükse 1'dir. Hamming ≤ 10 varsayılandır ve ekrandan değiştirilir. Ölçüm (bu makine, ffmpeg 9): görüntü başına tek başına 80–130 ms, 40 paralelde 1080p için ~14 ms. Varsayılan eşzamanlılık `max(2, min(8, çekirdek − 2))`. ffmpeg yoksa benzer kopya ve sızıntının benzer kısmı atlanır ve ekranda nedeni yazılır.
- **Karşılaştırma:** her birebir gruptan bir temsilci alınır, tüm çiftler n² karşılaştırılır (tip dizileri ve popcount), çiftler birleştir-bul ile gruplanır. 100.000 temsilcinin üstünde benzer tarama atlanır.
- **Sızıntı:** birebir ya da benzer grup iki farklı bölüme yayılıyorsa (FiftyOne `find_leaks` gibi). Bölüm yol bileşeninden (`train`, `val`/`valid`, `test` ve sonu sayılı biçimleri) ya da COCO dosyasının klasöründen/adından çıkar.
- **Etiket denetimleri:**
  - Hata:
    - okuyucunun bulduğu bozukluklar: tanımsız sınıf, geçersiz kutu ya da poligon, bozuk etiket dosyası, eksik görüntü, okunamayan görüntü
    - 1 pikselden küçük kutu (Datumaro)
    - 10 pikselden küçük görüntü (Ultralytics)
  - Uyarı:
    - görüntüden taşan kutu
    - aynı sınıfta IoU ≥ 0,95 olan çift etiket (Ultralytics birebir aynısını siliyor)
    - farklı sınıfta IoU ≥ 0,95 olan çelişen etiket
    - sınıf ortalamasından 5σ uzak boyut (Datumaro'nun eşiği, kutu boyları çarpık dağıldığı için log ölçekte)
    - birebir kopyalarda farklı etiket
  - Bilgi: etiketsiz (arka plan) görüntü, anahtar nokta ve görüntü bayrağı gibi okunup kullanılmayan alanlar.
- **Denge:**
  - Sınıf başına örnek ve görüntü sayısı, ayrıca bölüm başına dağılım.
  - Dengesizlik oranı: en çok / en az (Datumaro).
  - Normalleştirilmiş entropi.
  - Kullanılmayan sınıf.
  - Az temsil edilen sınıf: ortalamanın %75'inden az (Roboflow).
  - Train'de olup val ya da test'te olmayan sınıf.
- **Eşikler (varsayılan, ekrandan değişir):**
  - birebir kopya ≤ %5 (Deepchecks `DataDuplicates`)
  - benzer kopya ≤ %5
  - sızan görüntü ≤ 0 (Deepchecks `SimilarImageLeakage`)
  - hatalı görüntü ≤ %0 (Datumaro: hata önemindeki her rapor)
  - dengesizlik oranı ≤ 50
  - en küçük sınıf ≥ 2 örnek (Datumaro `few_samples_thr` 1)
  - val'de eksik sınıf ≤ 0

  Uygulanamayan eşik (örneğin tek bölüm varken sızıntı) karara katılmaz.
- **Temiz kopya:** kaynak klasör değişmez. Yanına `<kaynak>_clean` (`-2`, `-3` …) açılır ve tüm ağaç kopyalanır. Çıkarılan görüntüler, onların etiket dosyaları, maskeleri ve Ultralytics `*.cache` dosyaları kopyaya alınmaz. COCO JSON dosyaları süzülerek yazılır. Dört seçenek vardır: birebir kopya (biri kalır), benzer kopya (biri kalır), sızıntı (en öncelikli bölüm kalır: train > val > test), etiket hatalı görüntüler.
- **Rapor:** `quality-report.json` (eşikler ve karar dahil) ve `quality-issues.csv` (Excel için BOM'lu UTF-8). İleride pazardaki `quality-gate` kanıtı bu JSON'dan beslenebilir.

## 6. Kapsam dışı (dürüst sınır)
- Ses, video, metin ve 3B veri setlerinin kalite denetimi ileride; ekran bunu yazar.
- Gömme modeliyle anlamsal benzerlik, etiket hatası tahmini (cleanlab) ve model gerektiren her şey çevrimdışı ve modelsiz kurala uymadığı için yok.
- Döndürülmüş (EXIF) kopyalar ayrı görüntü sayılabilir: ffmpeg özeti EXIF yönünü uygulamaz.
- Özet önbelleği yok; her denetim görüntüleri yeniden okur.

## 7. Plan
1. Çekirdek (agy, Claude Opus 5.5 High): `electron/quality.js`, `quality-worker.js`, testler, `convert.js`'e isteğe bağlı `onIssue`/`labelFile`/`sourceId`, `convert-client.js`'te `phase`.
2. Ekran (agy, Gemini 4 Neon XHigh, aynı anda, ayrık dosyalar): `quality-ipc.js`, köprü, `src/modules/quality/` (ekran, durum, saf `gates.ts` + test), 7 dil, CSS, CODE_MAP.
3. Claude 2. aşama: diff okuma, `npm test` ve `npm run build`, CDP ile uçtan uca deneme (gerçek YOLO, LabelMe ve COCO klasörleri, 7 dil 800×560).

## 8. Test planı
- Birim (gerçek dosyalarla):
  - biçim algılama (Roboflow ve COCO-2017 düzenleri dahil)
  - birebir ve benzer kopya: JPEG q=10 ve %50 küçültmede uzaklık ≤ 8, farklı resimlerde ≥ 20
  - sızıntı grupları
  - her etiket denetimi, denge sayıları, temizlik listeleri
  - üç biçimde temiz kopya; kaynak bayt bayt aynı kalmalı
  - özet çıkarırken durdurma
  - ffmpeg yokken davranış
- Uçtan uca (CDP):
  - klasör seçme ve denetim, ilerleme, durdurma
  - beş sekmenin sayıları elle hazırlanmış veri setiyle eşleşmeli
  - küçük resimler görünmeli
  - eşik değişince kararın canlı değişmesi
  - temiz kopya ve klasör içeriği
  - rapor dosyaları
  - 7 dilde 800×560 taşma ve ham anahtar kontrolü
  - konsol hatası olmamalı
