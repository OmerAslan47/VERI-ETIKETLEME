# Sürüm ve durum (`versioning`)

Tarih: 9 Aralık 2026. Kaynaklı ayrıntı: `docs/research_notes/Sürüm ve durum/agy-versioning.md` (agy, 10 kaynak, 29 bulgu).

## 1. Amaç
Etiketleme klasörlerinde üç şeyi sağlamak:
- `review-status`: her dosyanın durumu (taslak, incelendi, onaylı).
- `history`: klasörün etiket dosyalarının sürüm geçmişi. Karşılaştırma ve geri yükleme yapılabilir.
- `local-save`: elektrik kesilse ya da uygulama çökse bile etiket kaybı olmaması.

Uygulama tamamen çevrimdışıdır: sunucu, hesap ve yeni paket yoktur.

## 2. Güncel araçlar
- **Durum modelleri:**
  - CVAT aşamayı (annotation, validation, acceptance) ve durumu (new, in progress, completed, rejected) ayırır.
  - Label Studio'da durumlar şöyledir: Initial, Annotating, Needs Review, In Review, Done. Reddedilen iş Annotating'e döner; her karar geçmişe `accepted`, `rejected` ya da `fixed_and_accepted` olarak yazılır.
  - SuperAnnotate'te durumlar şöyledir: Not Started, In Progress, Quality Check, Returned, Completed.
  - V7'de akış şöyledir: Dataset, Annotate, Review, Complete.
  - Ortak kalıp şudur: etiketleme, inceleme ve onay sırayla gelir; reddedilen iş geri gönderilir ve her geçiş kaydedilir.
- **Sürüm geçmişi:**
  - DVC dosyaları içerik özetiyle saklar (`cache/files/md5/ab/cdef…`). Aynı içerik bir kez saklanır, klasör bir yol → özet listesidir.
  - Git'te nesneler blob, tree ve commit'tir.
  - Label Studio Enterprise her açıklama olayını, o anki içeriğiyle birlikte geçmişe yazar.
- **Kesintiye dayanıklı kayıt:**
  - npm `write-file-atomic` şu sırayla çalışır: aynı klasörde geçici dosya, yazma, `fsync`, kapatma, yeniden adlandırma, hata olursa geçici dosyayı silme. Aynı dosyaya eşzamanlı yazımlar sıraya konur.
  - Windows'ta libuv'nin `rename` çağrısı `MoveFileExW(…, MOVEFILE_REPLACE_EXISTING)` kullanır; `fsync` çağrısı `FlushFileBuffers` kullanır.
  - VS Code kaydedilmemiş işi çalışma klasörünün dışında, kullanıcı veri klasöründe yedekler.

## 3. Mevcut durumun analizi
- Bütün editörler geçici dosya + yeniden adlandırma yapıyor, ama **`fsync` yok**. İşletim sistemi veriyi diske yazmadan elektrik giderse, yeniden adlandırma kalıcı olup içerik boş ya da eksik kalabilir.
  - Geçici dosya + yeniden adlandırma yapan dosyalar: `labelme.js`, `audio-labels.js`, `video-labels.js`, `text-labels.js`, `timeseries-labels.js`, `pc3d.js`, `semantic.js` (2 yer), `preference.js`, `vlm-agent.js` (2 yer), `social.js`, `video.js`, `prelabel.js`.
  - `mesh.js` iki dosyalı mesh yan dosyasını `pc3d.js`'in `writeAtomic` yardımcısıyla yazıyor. `pc3d.js`'in sınıf şablonu `link` ile (üzerine yazmadan) oluşturuluyor, `keypoints.js` ise `wx` bayrağıyla.
- Çökme anında kalan geçici dosyalar (`<dosya>.<pid>[.<zaman>[.<rastgele>]].tmp`) klasörde birikebilir. Bunları bulan bir şey yok.
- Bazı listeleyiciler (yörünge, tercih) klasördeki her `.json` dosyasını okur. Bu yüzden sürüm verisi veri seti klasörüne değil, VS Code gibi kullanıcı veri klasörüne yazılır: `<userData>/versioning/<klasör anahtarı>/`.

## 4. Seçilen yöntem
- **Klasör takibi:** kullanıcı klasör ekler. Anahtar, klasör yolunun SHA-256'sının ilk 16 karakteridir (Windows'ta küçük harfle). Tarama tüm editörlerin dosya türlerini tanır:
  - görüntü, ses, video, `.txt`, nokta bulutu, mesh, zaman serisi.
  - Etiket dosyaları:
    - `.json` yan dosyaları ve şemalar
    - `.mask.png`, `.label`, `.facelabel`
    - `labels/` altındaki YOLO `.txt` dosyaları
  - Nokta ile başlayan klasörler ve `node_modules` atlanır. 64 MB'tan büyük etiket dosyası sürüme alınmaz ve rapor edilir.
- **Durum:**
  - `taslak`, `incelendi`, `onaylı`, ayrıca türetilen `etiketsiz` (etiket dosyası yok, durum verilmemiş).
  - Toplu durum verme vardır. "Geri gönder" durumu taslağa çevirir ve günlüğe `returned` yazar (Label Studio'daki ret gibi).
  - Her değişiklik `log.jsonl` dosyasına tarih ve eylemle eklenir.
- **Sürüm:**
  - DVC ve Git gibi içerik adresli saklama: `objects/ab/cdef…` (SHA-256).
  - Her sürüm bir manifesttir: `versions/000001.json` = { tarih, tür (`manual`, `auto`, `before-restore`), not, dosyalar: yol → [özet, boy, değişme zamanı] }.
  - Değişmeyen dosya yeniden saklanmaz. Sürüm alırken yalnız boyu ya da zamanı değişen dosyalar yeniden okunur.
  - Karşılaştırma: bir sürümden bu yana değişen, silinen ve yeni eklenen etiket dosyaları listelenir.
  - Geri yükleme (tamamı ya da seçilen dosyalar): önce mevcut hâl `before-restore` olarak sürüme alınır, böylece geri yükleme de geri alınabilir. Sonra dosyalar özetleri denetlenerek yazılır.
  - Açık bir editör, dosyanın değiştiğini mevcut çakışma korumasıyla fark eder ve üzerine yazmaz.
- **Otomatik sürüm:** uygulama açıkken takip edilen her klasör için varsayılan 10 dakikada bir (5, 10, 30 ya da 60). Değişiklik yoksa sürüm oluşmaz. Son 100 otomatik sürüm tutulur; elle alınanlar ve `before-restore` sürümleri silinmez. Artık kullanılmayan nesneler temizlenir.
- **Kesintiye dayanıklı kayıt:**
  - Yeni `electron/durable.js`, write-file-atomic algoritmasını uygular: aynı klasörde geçici dosya, yazma, `FileHandle.sync()` (`FlushFileBuffers`), kapatma, yeniden adlandırma. Aynı dosyaya yazımlar sıraya konur, hata olursa geçici dosya silinir.
  - Bütün editörlerin yan dosya yazımları bu yardımcıya geçer. Her yerin hata kodları ve çakışma kuralları aynı kalır.
  - Sürüm modülünün kendi dosyaları da böyle yazılır. Bozuk bir dosya `social.json` gibi kenara alınır.
- **Kayıt sağlığı:**
  - Tarama kalan geçici dosyaları bulur (bir dakikadan eski olanlar; daha yenisi yazılmakta olabilir).
  - Boş ya da JSON'u bozuk etiket dosyalarını bulur.
  - "Onar" bozuk dosyayı, onun okunabilir kopyası olan en yeni sürümden geri getirir ve onaylanan geçici dosyaları siler.

## 5. Kapsam dışı (dürüst sınır)
- Durum yalnız bu modülün ekranından verilir. Editörlerde durum rozeti ve onaylı dosyayı kilitleme sonraki aşamadadır: her editörün IPC'sine dokunmayı gerektirir.
- Geçmiş bu bilgisayardadır (`userData`). Klasör taşınırsa ya da yeniden adlandırılırsa yeniden eklenmesi gerekir. Geçmişi dışa aktarma ileride.
- Çok kullanıcılı inceleme (kim onayladı) yok: tek yerel kullanıcı.

## 6. Plan
1. Çekirdek (agy): `electron/durable.js` + test, editörlerin yazım yerlerinin `durable.js`'e geçmesi (mevcut testler değişmeden geçmeli), `electron/versioning.js` (tarama, durum, sürüm, karşılaştırma, geri yükleme, sağlık, onarım, budama) + gerçek dosyalı testler.
2. Ekran (agy, ayrık dosyalar): `electron/versioning-ipc.js` (otomatik sürüm zamanlayıcısı dahil), köprü, `src/modules/versioning/` (klasör listesi, Durum, Geçmiş, Kayıt güvenliği sekmeleri), 7 dil, CSS, CODE_MAP.
3. Claude 2. aşama: diff okuma, testler, CDP ile uçtan uca deneme. Gerçek 2B editör klasöründe durum, sürüm, değişiklik, karşılaştırma, geri yükleme ve geri yüklemeyi geri alma; geçici ve bozuk dosya onarımı; otomatik sürüm; 7 dil.

## 7. Test planı
- `durable.js`:
  - içerik ve geçici dosya kalmaması
  - eşzamanlı yazımlarda son yazımın kazanması
  - yazma hatasında hedefin değişmemesi
  - `sync` çağrısının gerçekten yapılması (FileHandle sarmalanarak sayılır)
- `versioning.js` (gerçek klasörlerle):
  - durum gidiş-dönüşü ve günlük
  - değişmeyen dosyanın tekrar saklanmaması (nesne sayısı)
  - karşılaştırma türleri
  - tam ve tek dosya geri yükleme, `before-restore` ile geri alma
  - klasör dışına yazmama
  - 64 MB sınırı
  - otomatik sürümün değişiklik yokken oluşmaması
  - budama ve nesne temizliği
  - bozuk `status.json` kurtarma
  - geçici ve bozuk dosya bulma ve onarma; bir dakikadan yeni geçici dosyaya dokunmama
- Uçtan uca: yukarıdaki akış uygulamada; açık 2B editördeki dosya geri yüklenince editörün çakışmayı görmesi; 7 dilde 800×560.
