# Zaman serisi ve sensör etiketleme: araştırma ve tasarım raporu

Bu rapor VERI-ETIKETLEME uygulamasındaki `text-multimodal` modülünün `time-series` slotu için hazırlandı. Mevcut açık kaynak ve ticari araçlar, gerçek kullanıcı sorunları, veri biçimleri ve uygulamaya uygun mimari incelendi. Doğrudan açılan sayfalar `(checked)`, yalnızca arama özetinden veya genel bilgiden alınan noktalar `(unverified)` olarak işaretlendi. Tarih: 2 Aralık 2026.

## 1 Amaç

- **Hedef slot:** `text-multimodal` modülü içindeki `time-series` slotu (`src/modules/text-multimodal/index.ts`). Kalan `nlp`, `vlm-agent` ve `preference` slotları `PlannedSlots` ile boş kalır.
- **1. aşama teslimi:** Milyonlarca satırlık çok kanallı CSV/JSONL sensör dosyalarını ana süreç iş parçacığında akışla okuyup piksel başına en küçük/en büyük (min-max) özetle çizen yerel masaüstü editörü.
- **Etiketleme kapsamı:** Segment etiketleri (`start`, `end`, `label`), nokta olaylar (`at`, `label`), anomali işaretleme (`review: pending` / `accepted`), bağımsız kanal Y ölçekleme ve dosya yanına çakışma denetimli JSON kayıt.
- **Kanca ve dışa aktarma:** Uygulamaya model gömmeden mevcut `electron/prelabel.js` kanca deseni (loopback HTTP veya Python stdio) ile ön etiketleme; `segments.csv`, örnek başına etiket sütunlu CSV ve Label Studio TimeSeries JSON + XML dışa aktarımı.
- **Yeniden kullanım:** `src/modules/audio/Timeline.tsx` ve `timeline.ts` içindeki yapışkan tuval, yakınlaştırma, çakışan bölge seçimi ve kısayol kalıplarının düzensiz zaman ekseni ve çok kanallı çizime uyarlanması.

**Yerel ortam (2026-12-02 ölçümü):** Python 3.12 içinde `numpy 2.2.6`, `pandas 3.0.3`, `pyarrow 24.0.0`, `label_studio 1.23.2` ve `label_studio_sdk 2.1.2` kurulu. `wfdb`, `scipy` ve `duckdb` kurulu değil. Uygulama `package.json` tarafında yalnızca `react` ve `react-dom` bağımlılıklarına sahip; ağır grafik veya veri kütüphanesi yok.

## 2 Güncel programlar

Açık kaynak araçların lisansları doğrudan depolarındaki `LICENSE` dosyalarından okundu [1][3][5][7][9][11][15].

| Program | Tür | Lisans (`LICENSE` dosyası) | Son sürüm / tarih | Zaman serisi ve sensör desteği | Arşivli / ölü | Kaynak |
|---|---|---|---|---|---|---|
| Label Studio (`<TimeSeries>`) | Açık kaynak | Apache-2.0 | `1.23.2` (2026-09-29; nightly 2026-12-02) | CSV/JSON çok kanallı çizim, genel bakış (brush) çubuğu, segment ve anlık (`instant`) etiket, video/ses eşleme (`sync`), ML backend `/predict` | Etkin | [1][2][17][31] |
| TRAINSET (Geocene) | Açık kaynak | MIT | Yayın etiketi yok (README Node 24 / Heroku-26 geçişini içeriyor) | Tarayıcıda CSV (`series,timestamp,value,label`) yükleme, fırça/seçimle aralık etiketleme, referans seri gösterimi, örnek başına etiketli CSV dışa aktarma | Arşivli değil (düşük etkinlik) | [3][4][18] |
| MAD-GUI (`mad-lab-fau`) | Açık kaynak | MIT | `v1.0.2` (2023-06-03) | PyQt5/PyQtGraph masaüstü arayüzü; çok kanallı IMU/sensör, bölge ve nokta olay etiketleri, video eşleme (`python-vlc`, unverified), eklentiyle algoritma/ML ve dışa aktarıcı | Arşivli değil (2023'ten beri sürüm yok) | [5][6][13][19] |
| Microsoft TagAnomaly | Açık kaynak | MIT | Yayın etiketi yok | Çoklu zaman serisi anomali etiketleme aracı (R/Shiny, unverified) | **Arşivli** (salt okunur) | [7][8] |
| Baidu Curve | Açık kaynak | Apache-2.0 | Yayın etiketi yok | Tek/çoklu zaman serisinde etkileşimli anomali etiketleme ve örüntü önerisi (Python/Flask + JS, unverified) | **Arşivli** (salt okunur) | [9][10][28] |
| Grafana (Annotations) | Açık kaynak | AGPLv3 | `v13.3.2` (2026-11-24) | Pano/panel üzerinde nokta ve aralık (`time`, `timeEnd`) ek açıklamaları, etiket (`tags`) süzme, SQLite/MySQL/Postgres deposu, HTTP API (`/api/annotations`, v13'te `/apis` geçişi) | Etkin | [11][12][29][30] |
| NOVA (`hcmlab/nova`) | Açık kaynak | GPLv3 | `1.3.0.6` (2026-02-24) | Çok kipli masaüstü etiketleyici: sürekli sensör akışları, video eşleme, ayrık ve sürekli etiketler, etkileşimli ML desteği (detaylar arama özeti, unverified) | Etkin | [15][16] |
| Edge Impulse | Ticari | Ticari (bulut/Studio) | Bulut hizmeti | Data Acquisition (Dataset, Data Explorer, Labeling queue, AI labeling, CSV Wizard); uzun sensör kayıtlarında çoklu etiketleme (multi-label, unverified) | Etkin | [21] |
| SensiML Data Studio (eski Data Capture Lab) | Ticari | Ticari | Masaüstü + bulut | Çok eksenli sensör + MP4/MOV video eşleme, spektrogram, otomatik bölümleme (ürün sayfası 404 döndü; tüm özellikler arama özetinden, **unverified**) | Etkin (unverified) | [22] |

**Lisans notu:** Kapalı veya izinli bir Electron uygulaması için Label Studio (Apache-2.0), TRAINSET (MIT) ve MAD-GUI (MIT) yaklaşımları güvenlidir. Grafana (AGPLv3) ve NOVA (GPLv3) kaynak kodları kopyalanmamalı, yalnızca veri modeli ve arayüz fikirleri incelenmelidir.

## 3 Mimari

Bu bölümde alanın iki önde gelen açık kaynak yaklaşımı incelenir: web/JSON merkezli **Label Studio (`<TimeSeries>`)** ve masaüstü/sensör+video merkezli **MAD-GUI**. MAD-GUI yerelde JSON yerine Python `pickle` kullandığı için, JSON tabanlı ikinci gerçek depolama örneği olarak **Grafana Annotations API** yanıtı da eklendi.

### 3.1 Label Studio (`<TimeSeries>`)

- **Bileşenler ve veri yükleme:** `<TimeSeries>` nesne etiketi `HumanSignal/label-studio` deposunda `web/libs/editor/src/tags/object/TimeSeries` altında React + MobX-State-Tree + D3.js ile kuruludur (dosya içeriği açılmadı, dizin yapısı ve D3 kullanımı belge ve arama özetinden, unverified) [17]. Girdi `valueType="url"` (CSV/TSV dosyası, `sep` ayırıcı) veya `valueType="json"` olabilir. `<TimeSeries>` belgesine göre zaman ekseni artan sırada olmalıdır; sıralı olmayan veride etiket çalışmaz. `timeColumn` verilmezse otomatik sıra numarası kullanılır [17]. Her kanal `<Channel column="..." units="..." displayFormat="..." strokeColor="..." legend="..."/>` ile tanımlanır; alt genel bakış çubuğunda hangi kanalların çizileceği `overviewChannels` ile seçilir [17][31].
- **Veri modeli ve gerçek kayıt JSON'u:** Segmentler (`instant: false`) ve anlık nokta olayları (`instant: true`, `start === end`) aynı `timeserieslabels` sonuç şemasını kullanır. `timeFormat` verildiyse `start`/`end` biçimlendirilmiş zaman dizesidir; verilmediyse sayısal indeks/zamandır. Bölge başına ek nitelikler (`choices`, `rating`) aynı `id` alanıyla ayrı sonuç satırları olarak saklanır. Aşağıdaki örnek, yerelde kurulu `label_studio 1.23.2` paketindeki `annotation_templates/time-series-analysis/activity-recognition/config.xml` ve `change-point-detection/config.xml` dosyalarından alınmıştır [31]:

```json
{
  "annotations": [
    {
      "result": [
        {
          "value": {
            "start": "2020-01-04 00:00:00.000000",
            "end": "2020-01-11 00:00:00.000000",
            "instant": false,
            "timeserieslabels": ["Run"]
          },
          "id": "kbNNRWV2xs",
          "from_name": "label",
          "to_name": "ts",
          "type": "timeserieslabels"
        },
        {
          "value": {
            "start": "2020-01-12 00:00:00.000000",
            "end": "2020-01-12 00:00:00.000000",
            "instant": true,
            "timeserieslabels": ["Change"]
          },
          "id": "vspOsiWrt-",
          "from_name": "label",
          "to_name": "ts",
          "type": "timeserieslabels"
        }
      ]
    }
  ]
}
```

- **Depolama ve dosya düzeni:** Görev verisi CSV URL'si veya gömülü JSON olarak Django veritabanında tutulur; etiketler proje veritabanında JSON dizisi (`annotations[].result`) olarak saklanır. Dosyanın yanına yan JSON yazmaz.
- **Arayüz akışı, eşleme ve kısayollar:** Üstte seçilen etiket paleti (`<TimeSeriesLabels>`), ortada kanal grafikleri, altta yakınlaştırma/kaydırma fırçası (`overviewChannels`) bulunur [31]. Grafikte sürükleme segment açar, tek tık anlık nokta (`instant: true`) oluşturabilir (unverified). Video veya ses ile eşleme `<TimeSeries sync="...">` özelliğiyle yapılır (belgede göreli saniyeler ilk CSV zaman damgasına göre hizalanır, unverified). Zaman serisine özel klavye kısayol tablosu bu oturumda kaynak koddan doğrulanmadı (boşluk).
- **Büyük girdiler:** CSV/JSON dosyasının tamamı tarayıcıya indirilir ve istemcide ayrıştırılır. Akışlı okuma veya ikili sütunlu biçim (Feather/Parquet) yerleşik değildir; bu durum büyük CSV'lerde çizim kaybı, çökme ve ikili biçim isteklerine yol açmıştır (#1703, #2889) [23].
- **ML destek kancası:** Tüm etiket türlerinde olduğu gibi harici `label-studio-ml-backend` HTTP sunucusuna `POST /predict` gönderilir; yanıt aynı `timeserieslabels` şemasında `predictions` olarak arayüze yansır (önceki `Ses etiketleme.md` raporunda `api.py` doğrulandı; zaman serisine özel bir örnek model bu oturumda açılmadı, unverified).

### 3.2 MAD-GUI (`mad-lab-fau/mad-gui`) ve Grafana JSON depolama karşılaştırması

- **Bileşenler ve eklenti mimarisi:** MAD-GUI, FAU MaD Lab tarafından geliştirilmiş Python (PyQt/PySide + PyQtGraph) tabanlı bir masaüstü paketidir (`Sensors 2022, 22, 5849`) [19]. Çekirdek yalnızca çizim ve etiket etkileşimini sağlar; dosya okuma (`Importer`), otomatik etiketleme/analiz (`BaseAlgorithm`) ve dışa aktarma (`Exporter`) eklenti olarak `start_gui(plugins=[...], labels=[...])` ile enjekte edilir [19] (eklenti sınıf adları arama özetinden, unverified).
- **Veri modeli ve depolama:** Etiketler bölge (`start`, `stop`, etiket türü ve açıklama) ve olay işaretçisi olarak bellekte tutulur. Oturum ve etiketler yerleşik olarak Python `pickle` (`.mad_gui`) biçiminde kaydedilir; yerleşik dışa aktarıcı Excel (`.xlsx`) yazar (arama özeti, unverified). Bu yapı Python dışı araçlarla paylaşımı ve metin tabanlı fark takibini zorlaştırır.
- **JSON tabanlı alternatif (Grafana Annotations API):** JSON depolama tarafında en yaygın gerçek zaman damgası şeması Grafana'nın ek açıklama modelidir. Veriler SQLite/MySQL/Postgres'te tutulur; HTTP API (`GET/POST /api/annotations`, Grafana 13'te `/apis` geçişinde) milisaniye epoch `time` ve bölge için `timeEnd` kullanır. Aşağıdaki gerçek örnek doğrudan Grafana Annotations HTTP API belgesinden alınmıştır [30]:

```json
{
  "id": 1124,
  "dashboardUID": "uGlb_lG7z",
  "panelId": 2,
  "userId": 1,
  "userName": "",
  "time": 1507266395000,
  "timeEnd": 1507266395000,
  "text": "test"
}
```
(Not: Belgede `tags` dizisi sorgu parametresi olarak ve kuruluş/pano ek açıklamalarının süzülmesi için tanımlanır; yanıt gövdesinin geri kalanı 4200 bayt sınırından sonra kesildi [30].)

- **Arayüz akışı, video eşleme ve kısayollar (MAD-GUI):** Çok kanallı IMU/sensör grafikleri PyQtGraph ile donanım hızlandırmalı çizilir; isteğe bağlı eşlikçi video (`python-vlc`) yan pencerede zaman çizelgesiyle eşlenir (arama özeti, unverified). Sürükleme bölge açar, `Ctrl`+tıklama olay işaretçisi koyar (unverified). Ancak kısayolların belgelenmemesi (#22) ve algoritma çalıştıktan sonra video eşlemesinin bozulması (#11) açık sorun olarak bildirilmiştir [26].
- **Büyük girdiler ve ML destek kancası (MAD-GUI):** PyQtGraph büyük dizilerde tarayıcı SVG/DOM'undan hızlıdır; ancak eklenti veri çerçevesini tümüyle belleğe yükler. ML desteği yan panelden tetiklenen `BaseAlgorithm` eklentileriyle doğrudan uygulama içinde çalışır; bu da kullanıcının Python ortamına bağımlı olmasını gerektirir [19].

### 3.3 Teknik konuların özeti (tasarım girdisi)

- **Büyük CSV/Parquet (milyonlarca satır):** Tarayıcı/DOM'a ham satır göndermek çökmeye yol açar (Label Studio #1703, TRAINSET #109/#117). Çözüm: dosyayı iş parçacığında akışla okuyup her piksel sütunu için `(min, max)` çiftleri üretmektir (ses editöründeki `audioPeaks` + `waveColumns` yaklaşımı). Min-max kova özeti sivri anomalileri (spike) asla kaybetmez; görsel yumuşatma istenirse 2. aşamada LTTB (Largest-Triangle-Three-Buckets, unverified — makale açılmadı) eklenebilir.
- **Çok kanallı çizim ve ölçekleme:** İvmeölçer (±16 g), jiroskop (±2000 °/s) ve sıcaklık (20–40 °C) aynı Y ekseninde çizilirse küçük genlikli kanallar düz çizgiye döner. Bu yüzden 1. aşamada kanal başına ayrı yığılmış şerit + bağımsız Y ekseni (görünür pencereye veya tüm dosyaya göre otomatik ölçek + elle min/maks kilidi) gerekir; üst üste bindirme (overlay) ve Z-score normalleştirme 2. aşamaya bırakılır.
- **Segment, nokta olay ve örnek başına etiket:** Etkileşimli düzenleme ve kayıt her zaman **aralık (`segment`) + nokta (`point`)** tabanlı olmalıdır. Örnek başına (per-sample) etiket listesini düzenleme sırasında tutmak milyonlarca satırda belleği ve disk dosyasını şişirir; örnek başına etiket sütunu yalnızca dışa aktarma sırasında aralıkların zaman eksenine izdüşümüyle üretilir.
- **Zaman damgası, saat dilimi ve düzensiz örnekleme:** Sensör kayıtlarında paket kaybı, değişken örnekleme hızı, milisaniye/mikrosaniye hassasiyet ve saat dilimi (`Z`, `+03:00`) yaygındır. Ses editörünün sabit `rate` varsayımı burada çalışmaz. Her satırın zamanı ikili arama yapılabilir `Float64Array` (UTC epoch milisaniye veya göreli saniye) olarak tutulmalı, orijinal biçim ve saat dilimi üst veride saklanmalıdır.
- **Video eşleme (IMU + video):** Sensör kaydı ve video genelde farklı anlarda başlar. Tek saat olarak `<video>` öğesi (mevcut `veri-media://` Range akışı) ve kullanıcı/üst veri tarafından ayarlanan tek bir `videoOffsetSec` sapması (`sensorTime = video.currentTime + videoOffsetSec`) kullanmak eşleme kaymasını önler.

## 4 Kullanıcı sorunları ve çözümleri

Aşağıdaki 14 sorunun tamamı doğrudan GitHub sorun sayfalarından doğrulanmıştır [23][24][25][26][27][28]. Not: GitHub'ın gömülü HTML listesi açılış tarihi ve durumu verir; tepki sayıları ham sayıda değil, Label Studio ve Grafana listelerinde `sort:reactions-+1-desc` sıralamasıyla doğrulanmıştır.

| # | Sorun | Araç | GitHub bağlantısı | Tarih / durum | Uygulamamız bunu nasıl önler? |
|---|---|---|---|---|---|
| 1 | Büyük veride arka plan çizgileri kayboluyor ve sona doğru yakınlaştırınca modül çöküyor | Label Studio | [#1703](https://github.com/HumanSignal/label-studio/issues/1703) | 2021-11-05 (kapalı) | Ham satırları sayfaya gönderme; ana süreç iş parçacığında akışla oku, yalnız görünen pencere için piksel başına min-max kova çiz |
| 2 | 5 MB'lık CSV dosyası bile yüklenemiyor | TRAINSET | [#109](https://github.com/Geocene/trainset/issues/109) | 2021-05-19 (kapalı) | Tarayıcı bellek/yükleme sınırı yerine Electron ana süreçte yerel dosya yolu + akışlı `fs.createReadStream` okuma |
| 3 | `getMinMax` içinde `"Maximum call stack size exceeded"` çökmesi (`Math.min(...arr)` yayma hatası) | TRAINSET | [#117](https://github.com/Geocene/trainset/issues/117) | 2021-11-29 (kapalı) | Tüm istatistik ve kova hesaplarını sabit bellekli `for` döngüleriyle yap, dizi yayma (`...`) kullanma |
| 4 | Bilimsel gösterimdeki (`1.2e-5`) ondalıklı sayıların katı ayrıştırıcıyla reddedilmesi | TRAINSET | [#103](https://github.com/Geocene/trainset/issues/103) | 2021-04-01 (kapalı) | Standart IEEE-754 sayı ayrıştırma (`Number()` + sonluluk denetimi), `NaN`/boş hücreleri çökmeden boşluk olarak çiz |
| 5 | Sıralı olmayan veya eksik veride grafikte veri kaybı / görünmeme | Label Studio | [#1752](https://github.com/HumanSignal/label-studio/issues/1752) | 2021-11-18 (açık) | Yüklemede zaman monotonluğunu denetle; azalan veya karışık zaman damgasında sessizce bozulma yerine açık uyarı ve sıralama seçeneği sun |
| 6 | Y ekseni min/maks ölçekleme ve yakınlaştırma eksiklikleri | Label Studio | [#498](https://github.com/HumanSignal/label-studio/issues/498) | 2020-11-24 (kapalı) | Kanal başına bağımsız Y ekseni: görünür pencereye göre otomatik ölçek, tüm dosya ölçeği ve elle min/maks sabitleme |
| 7 | Bir kanalda veya grafikte birden fazla seriyi birlikte / üst üste görememe | Label Studio / TRAINSET | [LS #2373](https://github.com/HumanSignal/label-studio/issues/2373), [TS #140](https://github.com/Geocene/trainset/issues/140) | 2022-05-19 / 2023-03-06 (kapalı) | 1. aşamada ortak X ekseninde dikey yığılmış çoklu kanal + kanal gizle/göster; 2. aşamada aynı şeritte üst üste bindirme (overlay) |
| 8 | İkili sütunlu (Feather/Parquet) görev dosyası desteği yok | Label Studio | [#2889](https://github.com/HumanSignal/label-studio/issues/2889) | 2022-09-01 (açık) | Okuyucu katmanını biçimden bağımsız `TimeSeriesStore` arayüzüne ayır; 1. aşama CSV/JSONL, 2. aşama doğrudan Parquet okuyucu |
| 9 | Video ile zaman serisini birlikte izleyerek etiketleme ihtiyacı | Label Studio | [#4827](https://github.com/HumanSignal/label-studio/issues/4827) | 2023-09-26 (kapalı) | 2. aşamada mevcut `veri-media://` Range akışıyla `<video>` oynatıcıyı `videoOffsetSec` sapmasıyla zaman çizelgesine bağla |
| 10 | MP4 video yüklenemiyor ve bazı videolarda eşleme bozuluyor | MAD-GUI | [#23](https://github.com/mad-lab-fau/mad-gui/issues/23), [#10](https://github.com/mad-lab-fau/mad-gui/issues/10) | 2023-05-31 / 2022-05-17 (kapalı) | Harici `python-vlc` yerine Electron/Chromium `<video>` + gerekirse `electron/ffmpeg.js` ile H.264/MP4 doğrulama |
| 11 | Otomatik algoritma çalıştırdıktan sonra eşleme (sync) kopuyor | MAD-GUI | [#11](https://github.com/mad-lab-fau/mad-gui/issues/11) | 2022-05-30 (açık) | Model kancası yalnızca öneri bölgeleri (`source: auto`, `review: pending`) ekler; oynatıcı saati ve `view` durumuna dokunmaz |
| 12 | Klavye kısayolları belgelenmemiş ve keşfedilemiyor | MAD-GUI | [#22](https://github.com/mad-lab-fau/mad-gui/issues/22) | 2023-04-27 (açık) | `image-2d` ve `audio` editörleri gibi düğme ipuçlarında kısayolları göster ve 7 dilde tutarlı `e.code` kısayol haritası kur |
| 13 | Çakışan bölge ek açıklamalarının ipuçları ve seçimi birbirini örtüyor | Grafana | [#21435](https://github.com/grafana/grafana/issues/21435) | 2020-01-10 (kapalı) | `audio/Timeline.tsx` gibi etiket başına ayrı satır (`rowsFor`) ve aynı satırda en kısa bölgenin önde seçilmesi (`hitRegion`) |
| 14 | Zaman bölgesi özelliğinde saat dilimi (timezone) desteği yok | Grafana | [#14400](https://github.com/grafana/grafana/issues/14400) | 2018-12-07 (açık) | İç gösterimi UTC epoch ms olarak sakla, dosya başlığındaki saat dilimi/ofseti koru ve cetvelde UTC/yerel/göreli görünüm seçimi sun |

Ek doğrulanan notlar: Baidu Curve #75 (2019-12-09, açık) yükleme/ön işleme ekranında takılma sorununu bildirir [28]; iptal edilebilir iş parçacığı ve ilerleme çubuğu (`AbortSignal`) ile önlenir. Label Studio #8176 (2025-08-18) `overviewChannels` kırılmasını [24], #7889 (2025-07-01) MobX yaşam döngüsü hatasını bildirir [23]; bizde MobX yerine basit dış depo (`useSyncExternalStore`) kullanılır. Arama özetinde görülen Label Studio #7948 (milisaniye altı damga) ve #6589 (saat dilimi takılması) bu oturumda doğrudan açılmadığı için tabloya alınmadı (unverified).

## 5 Biçimler

### 5.1 Girdi (Import) biçimleri

1. **Geniş çok kanallı CSV / TSV (birincil, 1. aşama):** İlk satır sütun başlıkları; bir zaman sütunu (ISO-8601, Unix epoch s/ms veya sayısal indeks) ve bir ya da daha çok sayısal kanal sütunu. Ayırıcı `,`, `;` veya `\t`. Kaynak: Label Studio `<TimeSeries>` belgesi [17].
```csv
timestamp,ax,ay,az
2026-05-01T10:00:00.000Z,0.02,-0.01,9.81
2026-05-01T10:00:00.020Z,0.15,-0.03,9.79
```

2. **Uzun (long) TRAINSET CSV (1. aşama opsiyonel algılama):** Tam 4 sütun: `series,timestamp,value,label` (`timestamp` ISO-8601 + saat dilimi, `label` isteğe bağlı sınıf/0-1). Okuyucu `series` değerine göre kanallara ayırır. Kaynak: TRAINSET README [18] ve biçim özeti (unverified).
```csv
series,timestamp,value,label
temp_a,2026-05-01T10:00:00Z,24.1,0
temp_b,2026-05-01T10:00:00Z,21.8,0
```

3. **JSON Lines (`.jsonl` / `.ndjson`, 1. aşama):** Satır başına tek JSON nesnesi; bir zaman anahtarı ve sayısal kanal alanları. Akışla satır satır okunur.
```json
{"timestamp":"2026-05-01T10:00:00.000Z","ax":0.02,"ay":-0.01,"az":9.81}
{"timestamp":"2026-05-01T10:00:00.020Z","ax":0.15,"ay":-0.03,"az":9.79}
```

4. **Apache Parquet (`.parquet`, 2. aşama):** Sütunlu ikili biçim; milyonlarca satırda CSV'den çok daha küçük ve hızlıdır. Yalnızca seçilen zaman ve kanal sütunları okunur. Şema alanları CSV ile aynıdır (`timestamp` `TIMESTAMP(MILLIS/MICROS/NANOS)` veya `DOUBLE`/`INT64`, kanallar `FLOAT`/`DOUBLE`/`INT`). Yerelde `pyarrow 24.0.0` doğrulandı.

### 5.2 Çıktı (Export) biçimleri

1. **Segmentler ve olaylar CSV (`segments.csv`, 1. aşama):** Yalnız onaylı (`review === "accepted"`) kayıtlar. Alanlar: `file,kind,start,end,label,channels,note,source,score`. Nokta olaylarda `kind=point` ve `end=start`; tüm kanalları kapsayan bölgede `channels` boştur, belirli kanallarda `;` ile ayrılır.
```csv
file,kind,start,end,label,channels,note,source,score
imu_01.csv,segment,2026-05-01T10:00:00.000Z,2026-05-01T10:00:02.500Z,walk,,duz yuruyus,manual,
imu_01.csv,point,2026-05-01T10:00:04.120Z,2026-05-01T10:00:04.120Z,impact,az,ani darbe,auto,0.94
```

2. **Örnek başına etiket sütunlu CSV (`<dosya>_labeled.csv`, 1. aşama):** Kaynak CSV/JSONL satırları değiştirilmeden kopyalanır, sona `label` sütunu eklenir. Bir örneğe denk gelen onaylı segment/nokta yoksa boş bırakılır; birden çok etiket çakışırsa alfabetik sırada `;` ile birleştirilir (ör. `anomaly;walk`).
```csv
timestamp,ax,ay,az,label
2026-05-01T10:00:00.000Z,0.02,-0.01,9.81,walk
2026-05-01T10:00:04.120Z,4.20,-0.40,18.90,impact
```

3. **Label Studio TimeSeries JSON + `labelstudio-config.xml` (1. aşama):** Kaynak: yereldeki `label_studio 1.23.2` şablonları [31] ve `label_studio_sdk 2.1.2` `control_tags.py` (`TimeSeriesLabelsTag`: zorunlu alanlar `start`, `end`, `instant`, `timeserieslabels`) [32]. **Önemli SDK uyarısı:** `label_studio_sdk 2.1.2` içindeki `to_json_schema()` `start` ve `end` için yalnızca sayı (`integer`/`number`) kabul ederken [32], `timeFormat` kullanan XML şablonları dize zaman damgası yazar [31]. Bu yüzden dışa aktarmada sayısal zaman modunda sayı (SDK doğrulamasıyla tam uyumlu), zaman damgası modunda ISO/formatlı dize yazılır ve iki durum testlerde ayrı denetlenir. Onaylı kayıtlar `annotations`, bekleyenler (`review: "pending"`) `predictions` içine gider (`audio-labels.js` ile aynı).
```json
[
  {
    "data": { "csv": "imu_01.csv" },
    "annotations": [
      {
        "result": [
          {
            "id": "r1",
            "from_name": "label",
            "to_name": "ts",
            "type": "timeserieslabels",
            "value": { "start": 0.0, "end": 2.5, "instant": false, "timeserieslabels": ["walk"] }
          },
          {
            "id": "r2",
            "from_name": "label",
            "to_name": "ts",
            "type": "timeserieslabels",
            "value": { "start": 4.12, "end": 4.12, "instant": true, "timeserieslabels": ["impact"] }
          }
        ]
      }
    ],
    "predictions": []
  }
]
```

4. **WFDB ek açıklamaları (PhysioNet `annot(5)`, 2. aşama / kapsam dışı):** Kaynak: `https://physionet.org/physiotools/wag/annot-5.htm` [20]. MIT ikili biçiminde her kayıt çift bayttır (küçük endian): üst 6 bit `A` (olay/vuruş tür kodu, `ecgcodes.h`), alt 10 bit `I` (önceki kayıttan örnek aralığı). Özel kodlar: `SKIP=59` (sonraki 4 bayt PDP-11 uzun tamsayı aralık), `NUM=60`, `SUB=61`, `CHN=62`, `AUX=63` (`I` bayt ek metin, tekse sonuna boş bayt), `A=I=0` dosya sonu [20]. Metin gösterimi (`rdann`, unverified): `Time  Sample#  Type  Sub  Chan  Num  Aux`. Örnek metin satırı (unverified):
```text
 0:00.214       77     N    0    0    0
 0:01.028      370     V    0    0    0  PVC
```
Yerelde `wfdb` kütüphanesi kurulu olmadığı ve ikili biçim sabit örnekleme hızlı biyomedikal kayıtlar (ECG/PPG) için tasarlandığı için 1. aşamada yazılmaz; 2. aşamada `wfdb` okuyucu doğrulamasıyla eklenir.

## 6 Önerilen mimari

Mevcut `audio` ve `data-prep` modüllerinin yerleşik kalıpları izlenir. Tüm dosya G/Ç ve ayrıştırma Electron ana süreçte (ve ağır okuma iş parçacığında) çalışır; sayfa asla dosya yolu göndermez, yalnızca `folderId` ve `index` kullanır.

### 6.1 Dosya yerleşimi ve sorumluluklar

- `electron/timeseries.js` (Electron'suz, Node testli): CSV/TSV ve JSONL akışlı okuyucu (`createReadStream` + 16 MiB parçalar, BOM ve CRLF güvenli), zaman damgası ayrıştırıcı (ISO-8601 + saat dilimi / Unix epoch / sayısal indeks / satır no), monotonluk kontrolü, sütun tipi algılama, görünür pencere için ikili aramayla piksel başına min-max kova çıkarıcı (`windowPeaks`) ve tam nokta döndürücü (penceredeki örnek ≤ 2×piksel ise ham çizgi).
- `electron/timeseries-worker.js`: `convert-client.js` kalıbıyla tek iş parçacığı; büyük CSV/JSONL indeksini (`Float64Array` zaman + kanal dizileri veya 2. aşamada önbellek) burada tutar, ana sürecin olay döngüsünü kilitlemez, `cancel` mesajıyla durur.
- `electron/timeseries-labels.js` (Electron'suz, Node testli): klasör tarama (`listTimeSeries`, alt klasörler, doğal sıra, en çok 100.000 dosya, `.csv .tsv .jsonl .ndjson`), yan JSON okuma/yazma (`<tam dosya adı>.json`, ör. `imu_01.csv.json`), `readCurrent` (`stat` sonra `readFile`), yeniden okuyup `stamp` karşılaştırmalı çakışma kontrolü (`LABEL_CONFLICT`), yabancı JSON'u salt okunur açma (`LABEL_INVALID`), bilinmeyen üst/bölge alanlarını ve kapsam dışı kalan bölgeleri koruma, geçici dosya + `rename` ile atomik kayıt, kanca doğrulayıcıları (`validateTsInfo`, `checkTsPrediction`), 3 dışa aktarıcı (`segments.csv`, `<dosya>_labeled.csv`, `labelstudio.json` + `labelstudio-config.xml`).
- `electron/timeseries-ipc.js`: yerel diyaloglar, açık klasör/dosya eşlemi, iş parçacığı yönetimi, tekil pencere çizim istekleri (yenisi eskisini iptal eder), kanca yaşam döngüsü (`will-quit` kapanışı dahil), 2. aşamada `veri-media://ts-video/<folderId>/<index>` Range akışı.
- `src/modules/text-multimodal/Screen.tsx`, `store.ts`, `Timeline.tsx`, `timeline.ts` (saf DOM'suz yardımcılar + Node test): `src/screens.ts` içine `'text-multimodal'` olarak bağlanır; `PlannedSlots` `ready={['time-series']}` verir, böylece `nlp`, `vlm-agent` ve `preference` dürüst boş slot olarak kalır.

### 6.2 `src/modules/audio/Timeline.tsx` üzerinden yeniden kullanılabilecekler

- **Doğrudan yeniden kullanılabilir (ortak yardımcıya çekilebilir):**
  - `timeline.ts`: `View` (`start`, `pxPerSec`), `fitView`, `clampView`, `zoomAround`, `tickStep`, `hitRegion` (çakışmada en kısa bölge önde), `splitRegion`.
  - `Timeline.tsx`: geniş kaydırma izinde (`MAX_TRACK_PX = 30_000_000`) yapışkan `<canvas dir="ltr">`, `ResizeObserver`, `devicePixelRatio` ölçekleme, `Ctrl`+tekerlek imleçte yakınlaştırma, tema `MutationObserver`, `labelColor` deterministik renk üretici, fare sürükleme durum makinesi (`seek` / `create` / `start` / `end` / `body`).
- **Uyarlanması / yeni yazılması gerekenler:**
  - Sabit örnekleme hızlı tek mono `AudioPeaks` (`Int16Array`) yerine **düzensiz zamanlı çok kanallı çizim**: kanal başına dikey şerit (örn. 72 px yükseklik, daraltılabilir), sol kenarda Y ekseni değer etiketleri, eksik/NaN boşlukları (çizgi kesilir), piksel başına `(yMin, yMax)` dikey şerit veya yakınlaşmada ham kırık çizgi + nokta.
  - **Nokta olaylar (`kind: "point"`):** `AudioRegion`'da `end > start` zorunludur. Zaman serisinde `point` kayıtları (`start === end`) dikey kesik çizgi + tepe elmas tutamacıyla çizilir ve `EDGE_PX` yarıçapıyla seçilip yatay taşınır.
  - **Takvim zamanı cetveli:** `fmtTime` yalnız `dk:sn.ms` yazar; epoch zaman damgalı dosyalarda cetvel `YYYY-MM-DD HH:mm:ss.SSS` (yakınlaşmaya göre yıl/gün/saat/ms) gösterir ve UTC / dosya ofseti / göreli saniye arasında geçiş yapar.

### 6.3 Veri modeli (yan JSON örneği)

Dosya yolu: `<veri dosyasının tam adı>.json` (ör. `imu_01.csv.json`). Böylece `imu_01.csv` ve `imu_01.jsonl` çakışmaz.

```json
{
  "format": "veri-etiketleme-timeseries",
  "version": 1,
  "file": "imu_01.csv",
  "timeAxis": {
    "column": "timestamp",
    "mode": "epoch_ms",
    "timezone": "Z",
    "start": 1777629600000,
    "end": 1777629660000,
    "samples": 3000
  },
  "seriesLabel": null,
  "regions": [
    {
      "id": "r1",
      "kind": "segment",
      "start": 1777629600000,
      "end": 1777629602500,
      "label": "walk",
      "channels": [],
      "note": "duz yuruyus",
      "source": "manual",
      "review": "accepted"
    },
    {
      "id": "r2",
      "kind": "point",
      "start": 1777629604120,
      "end": 1777629604120,
      "label": "impact",
      "channels": ["az"],
      "note": "ani darbe",
      "source": "auto",
      "review": "pending",
      "score": 0.94
    }
  ]
}
```

`timeAxis.mode`: `"epoch_ms"` (UTC milisaniye), `"seconds"` (göreli saniye) veya `"index"` (satır numarası). `seriesLabel`: tüm dosya için isteğe bağlı sınıf (ses editöründeki `scene` gibi). `channels: []` tüm kanalları kapsar; belirli sensör kanallarına bağlı anomalilerde kanal adları listelenir.

### 6.4 Ön etiketleme kancası (model gömülmez)

Mevcut `electron/prelabel.js` içindeki `httpHook` (yalnız loopback `127.0.0.1` / `localhost` / `[::1]`, `GET /info` + `POST /predict`) ve `stdioHook` (`<python> -u <betik> --stdio`, satır başına JSONL) doğrudan yeniden kullanılır. Uygulama hiçbir model barındırmaz veya indirmez.

- **`info` yanıtı:** `{ "schemaVersion": 1, "modelId": "ts-anom", "modelVersion": "1.0", "tasks": ["segment", "point", "anomaly"] }` (`tasks ⊆ ["segment", "point", "anomaly", "classification"]`, en az biri).
- **`predict` isteği:** `{ "schemaVersion": 1, "kind": "timeseries", "seriesId": "alt/imu_01.csv", "filePath": "C:\\...\\imu_01.csv", "timeColumn": "timestamp", "channels": ["ax", "ay", "az"], "tasks": ["anomaly"] }`. Ses kancasında olduğu gibi ham dosya baytları yerine yerel tam yol gönderilir.
- **`predict` yanıtı:** `{ "schemaVersion": 1, "modelId": "...", "modelVersion": "...", "regions": [{ "kind": "segment" | "point", "start": ..., "end": ..., "label": "anomaly", "channels": ["az"], "note": "", "score": 0.94 }], "seriesLabel": null }`. Gelen kayıtlar `source: "auto"`, `review: "pending"` olur, kesik çizgiyle gösterilir; onaylanmadan CSV dışa aktarımına girmez.

### 6.5 IPC kanalları

| Kanal | Yön | Görev |
|---|---|---|
| `tslab:pick-folder` | sayfa → ana | Klasör diyaloğu, `.csv/.tsv/.jsonl/.ndjson` listesi ve etiket sözlüğü |
| `tslab:open` | sayfa → ana | Dosyayı iş parçacığında indeksle (`{ folderId, index, options? }`), meta veri + yan JSON döndür |
| `tslab:window` | sayfa → ana | Görünür `[start, end]`, `widthPx` ve seçili kanallar için piksel başına min-max / ham örnek döndür |
| `tslab:save` | sayfa → ana | `edit: { stamp, seriesLabel, regions }` doğrula ve çakışma denetimiyle yan JSON yaz |
| `tslab:export` | sayfa → ana | Çıktı klasörü diyaloğu + `segments.csv`, `*_labeled.csv`, `labelstudio.json` + XML yazımı |
| `tslab:hook-pick-script` / `tslab:hook-pick-python` | sayfa → ana | Python kanca betiği ve yürütücü seçimi |
| `tslab:hook-connect` / `tslab:hook-disconnect` / `tslab:hook-predict` | sayfa → ana | HTTP/stdio kanca bağlantısı ve açık dosya için ön etiketleme |
| `tslab:cancel` | sayfa → ana | Süren büyük dosya indekslemesini veya dışa aktarmayı durdur |
| `tslab:progress` | ana → sayfa | Büyük dosya okuma veya dışa aktarma ilerleme yüzdesi |

### 6.6 Ekran yerleşimi ve klavye kısayolları

**Yerleşim:**
- **Üst şerit:** Dosya adı, sıra (`3 / 24`), satır/kanal özeti, saat dilimi/zaman kipi seçici, kayıt durumu ve uyarılar (`LABEL_CONFLICT` için "Diskten yeniden yükle", sırasız zaman uyarısı).
- **Araç çubuğu:** Klasör aç, önceki/sonraki dosya, araç kipi (`Segment` / `Nokta` / `Seç`), Y ölçeği (`Pencere` / `Dosya` / `Kilitli`), yakınlaştır/uzaklaştır/sığdır, geri al/yinele, kaydet.
- **Orta tuval (`dir="ltr"`):** Üstte zaman cetveli, ortada her açık kanal için dikey şeritler (sol kenarda kanal adı, birim ve Y değerleri), altta etiket başına bir bölge/nokta satırı (`rowsFor`) ve en altta mini genel bakış şeridi.
- **Sağ panel:** Seçili bölge/nokta düzenleyici (tür, etiket, başlangıç/bitiş, bağlı kanallar, not, onayla/böl/sil), bölge listesi (+ "Tüm önerileri onayla"), kanal aç/kapa listesi, etiket paleti, dosya sınıfı, model kancası, dışa aktarma ve dosya listesi.

**Klavye kısayolları (`e.code` tabanlı; metin kutusunda yalnız `Ctrl+S`, `Ctrl+U`, `Esc`):**
- `1`–`9`: Etiket seç (bölge seçiliyse yeniden etiketle).
- `R` / `P` / `V`: Segment çizme / nokta olay koyma / seçim kipi (`Esc` seçimi veya sürüklemeyi iptal eder).
- `S`: Seçili segmenti imleç zamanından böl.
- `Delete` / `Backspace`: Seçili bölgeyi veya noktayı sil.
- `←` / `→`: Görünür pencereyi %10 kaydır (`Shift` ile %50); bölge seçiliyken kenarı 1 örnek/adım oynat.
- `Ctrl`+tekerlek, `+`/`-`, `F`: İmleçte yakınlaştır / uzaklaştır / tüm dosyayı sığdır.
- `A` / `D`: Önceki / sonraki dosya.
- `Ctrl+U`, `Ctrl+S`, `Ctrl+Z`, `Ctrl+Y` (`Ctrl+Shift+Z`): Klasör aç, kaydet, geri al, yinele.

**Bağımlılık kararı:** 1. aşamada **hiçbir yeni npm paketi eklenmez**. CSV/JSONL akışlı okuyucu, min-max özet ve Canvas 2D doğrudan yazılır. 2. aşamada Parquet için iki seçenek vardır: (a) yerelde zaten kurulu `pyarrow` üzerinden hafif bir Python stdio okuyucu, veya (b) saf JS bir Parquet okuyucu (eklemeden önce kendi `LICENSE` dosyası kontrol edilmelidir).

## 7 Aşamalı plan

### 1. aşama (şimdi yapılacak en küçük yararlı sürüm)

1. `electron/timeseries.js` + `electron/timeseries-worker.js`: akışlı CSV/TSV (geniş + TRAINSET uzun biçimi) ve JSONL okuyucu, ISO-8601/epoch/indeks zaman ayrıştırıcı, kanal istatistikleri, piksel başına min-max pencere çıkarıcı ve Node testleri.
2. `electron/timeseries-labels.js` + `electron/timeseries-ipc.js`: klasör tarama, `<dosya>.json` yan dosya (`stamp` çakışma kontrolü, bilinmeyen alan koruma, atomik yazım), kanca doğrulayıcıları, `segments.csv`, `*_labeled.csv` ve Label Studio TimeSeries JSON + XML dışa aktarımı.
3. `src/modules/text-multimodal/`: `timeline.ts`, çok kanallı Canvas `Timeline.tsx` (segment + nokta + bağımsız Y ölçeği + mini genel bakış), `store.ts` (100 adımlı geri alma, 0,5 sn otomatik kayıt) ve `Screen.tsx` (`PlannedSlots` ile kalan 3 slot korunur).
4. Mevcut `electron/prelabel.js` aktarımlarıyla HTTP loopback / Python stdio zaman serisi kancası bağlantısı ve onay (`pending` → `accepted`) akışı.
5. 7 dil (`tr, en, zh, ru, hi, de, ar`) metinleri, RTL düzen kontrolü ve `CODE_MAP.md` güncellemesi.

### 2. aşama ve sonrası

- **Parquet okuma:** Sütun seçiciyle büyük `.parquet` dosyalarını doğrudan açma.
- **Eşlikçi video eşleme (IMU + video):** `veri-media://` Range akışıyla `<video>` oynatıcı, `videoOffsetSec` sapma ayarı ve çift yönlü zaman kaydırma.
- **Gelişmiş çizim:** Aynı şeritte çoklu kanal üst üste bindirme (overlay), Z-score/0–1 normalleştirme ve isteğe bağlı LTTB alt örnekleme.
- **WFDB dışa aktarma:** Yerel `wfdb` okuyucusu kurulum onayıyla MIT ikili `.atr` + `rdann` metin yazımı.
- **Toplu iş ve kalite:** Klasör boyu devam edilebilir ön etiketleme ve `quality` modülünde olay F1 / segment IoU uyum ölçümü.

### Bilerek kapsam dışı bırakılanlar

- Seri port, BLE, MQTT veya ağ üzerinden canlı sensör verisi yakalama.
- Uygulama içine gömülü veya otomatik indirilen yapay zekâ / anomali modeli.
- Kaynak sinyali değiştiren DSP işlemleri (alçak geçiren filtre, yeniden örnekleme, boşluk doldurma — kaynak dosyalar salt okunur kalır).
- Harici zaman serisi veritabanı bağlantısı (InfluxDB, TimescaleDB, Prometheus) veya bulut senkronizasyonu.

## 8 Test planı

Sahte veya uydurma veri yok; test dosyaları Node test betiklerinde bilinen zaman sınırları, frekanslar ve sentetik sivri tepelerle gerçek CSV/JSONL olarak üretilir.

### 8.1 Node birim testleri

1. **`electron/timeseries.test.js`:**
   - **Büyük akış testi:** 1.000.000 satırlı, 3 kanallı (500.000. satırda tek örnekli `+100.0` sivri tepe içeren) CSV iş parçacığında okunur; `widthPx = 1000` penceresinde tam 1000 kova döner ve `+100.0` tepesinin ilgili kovada `max === 100.0` olarak korunduğu doğrulanır (downsampling anomaliyi yutmaz).
   - **Zaman damgası ve saat dilimi:** `2026-05-01T10:00:00.005Z`, `2026-05-01T13:00:00.005+03:00` (aynı UTC epoch ms çıkmalı), bilimsel gösterimli sayı (`1.5e-4`), `NaN`/boş hücre, düzensiz örnekleme aralığı (10 ms → 500 ms atlama) ve geriye giden zaman damgasında monotonluk uyarısı.
   - **TRAINSET uzun biçimi ve JSONL:** 2 serili uzun CSV'nin 2 kanala ayrılması; kesik/bozuk JSONL satırının `TS_INVALID` veya satır uyarısıyla yakalanması; okuma ortasında `cancel` çağrısının işi temiz bitirmesi.
2. **`electron/timeseries-labels.test.js`:**
   - **Yan dosya ve çakışma:** Klasör tarama (`a.csv` + `a.jsonl` ayrı `.json` alır), yabancı JSON'da `LABEL_INVALID`, eşzamanlı dış değişiklikte `LABEL_CONFLICT`, bilinmeyen üst/bölge alanlarının ve süre dışı bölgelerin gidiş-dönüş korunması, etiketsiz dosyada `.json` açılmaması.
   - **Dışa aktarma doğrulaması:** 2 segment + 1 nokta olay + 1 `pending` öneri içeren dosyada: `segments.csv` başlık + tam 3 veri satırı (`pending` hariç); `*_labeled.csv` kaynakla birebir aynı satır sayısı ve çakışan aralıkta `a;b` birleşimi; `labelstudio.json` içinde `annotations` 3, `predictions` 1 sonuç.
   - **Kanca sözleşmesi:** Gerçek yerel Node HTTP sunucusu ve Python stdio betiğiyle `info`/`predict` doğrulama, bilinmeyen/bozuk bölgenin atılması, model kimliği değişince `HOOK_INVALID_RESPONSE`.
3. **`src/modules/text-multimodal/timeline.test.ts`:** `fitView`/`clampView`/`zoomAround`, nokta olay `hitRegion` (5 px isabet), çakışan iki segmentte en kısanın seçilmesi, `splitRegion`.
4. **Dış okuyucu doğrulaması (Python, elle):** Yereldeki `label_studio_sdk 2.1.2` ile sayısal zaman modunda üretilen `labelstudio.json` + `labelstudio-config.xml` üzerinde `LabelInterface.validate_prediction` koşulur (0 hata) ve bilerek bozulan kopyayı (eksik `instant` alanı) yakaladığı gösterilir.

### 8.2 Uygulamada uçtan uca doğrulama (CDP)

1. **Büyük dosya ve tepki süresi:** 500.000 satırlı, 3 kanallı CSV klasörü açılır; ana süreç olay döngüsü gecikmesi `< 100 ms` kalır, 3 kanal şeridi ve sol Y ekseni etiketleri çizilir.
2. **Segment + nokta çizme ve kalıcılık:** Tuvalde `[10.000, 25.000]` sn aralığında `walk` segmenti ve `42.500` sn'de `impact` noktası oluşturulur, not eklenir, kaydedilir. Başka dosyaya geçip dönüldüğünde 2 kayıt birebir zamanlarla geri gelir; diskteki `*.csv.json` `format: "veri-etiketleme-timeseries"` taşır.
3. **Yakınlaştırma ve çakışma:** `Ctrl`+tekerlek ile 10× yakınlaştırılıp `F` ile sığdırılır; aynı satırda `[10, 25]` içinde `[14, 16]` çizilir ve `15` sn'ye tıklanınca kısa bölge (`[14, 16]`) seçilir.
4. **Kanca ve dışa aktarma:** Sabit yanıt veren küçük Python stdio test betiğiyle 1 `pending` anomali önerisi alınır, onaylanır ve dışa aktarılır; çıktı klasöründe `segments.csv`, `*_labeled.csv`, `labelstudio.json` ve `labelstudio-config.xml` satır sayıları beklenene eşit çıkar.
5. **7 dil ve RTL:** 800×560 pencerede 7 dilin tamamında yatay taşma ve ham i18n anahtarı yok; Arapçada (`ar`) kenar çubuğu sağda, zaman çizelgesi tuvali `dir="ltr"` kalır.

## 9 Açık sorular

1. **Ortak zaman çizelgesi kodu:** `src/modules/audio/timeline.ts` içindeki `View`/`zoomAround`/`tickStep` yardımcıları `src/components/timeline/` altına mı çıkarılsın, yoksa 1. aşamada `audio` modülüne hiç dokunmadan `text-multimodal` içinde mi yazılsın?
2. **Sıralı olmayan CSV zaman sütunu:** Zaman damgaları artan sırada olmayan bir CSV dosyası açıldığında uygulama salt okunur hata mı vermeli, yoksa iş parçacığında bellek içi sıralama seçeneği mi sunmalı?
3. **Çok kanallı büyük dosya belleği:** 1. aşamada en büyük dosya hedefi nedir (ör. 2 milyon satır × 8 kanal ≈ 128 MB `Float64Array` bellek içi yeterli mi, yoksa 1. aşamadan itibaren disk tabanlı sayfalama/indeks dosyası mı isteniyor)?
4. **Örnek başına CSV dışa aktarmada çakışan etiketler:** Aynı zamana denk gelen birden fazla etiket tek `label` sütununda `;` ile mi birleştirilsin, yoksa her etiket sınıfı için ayrı `0/1` sütun seçeneği de 1. aşamaya girsin mi?
5. **Parquet önceliği:** 1. aşama yalnızca CSV/TSV/JSONL ile mi çıksın, yoksa yerelde `pyarrow 24.0.0` kurulu olduğu için Python okuyucu üzerinden Parquet 1. aşamaya mı alınsın?

## 10 Kaynaklar

`(checked)` = bu oturumda açılıp okunan URL veya yerel kurulu paket dosyası. `(unverified)` = yalnızca arama özetinden veya genel bilgiden alınan kaynak/bilgi.

1. Label Studio `LICENSE` (Apache-2.0): https://raw.githubusercontent.com/HumanSignal/label-studio/develop/LICENSE (checked)
2. Label Studio sürümleri (`1.23.2`, 2026-09-29): https://github.com/HumanSignal/label-studio/releases (checked)
3. TRAINSET `LICENSE` (MIT): https://raw.githubusercontent.com/Geocene/trainset/master/LICENSE (checked)
4. TRAINSET deposu: https://github.com/Geocene/trainset (checked)
5. MAD-GUI `LICENSE` (MIT): https://raw.githubusercontent.com/mad-lab-fau/mad-gui/main/LICENSE (checked)
6. MAD-GUI deposu: https://github.com/mad-lab-fau/mad-gui (checked)
7. Microsoft TagAnomaly `LICENSE` (MIT): https://raw.githubusercontent.com/microsoft/TagAnomaly/master/LICENSE (checked)
8. Microsoft TagAnomaly deposu (arşivli): https://github.com/microsoft/TagAnomaly (checked)
9. Baidu Curve `LICENSE` (Apache-2.0): https://raw.githubusercontent.com/baidu/Curve/master/LICENSE (checked)
10. Baidu Curve deposu (arşivli): https://github.com/baidu/Curve (checked)
11. Grafana `LICENSE` (AGPLv3): https://raw.githubusercontent.com/grafana/grafana/main/LICENSE (checked)
12. Grafana sürümleri (`v13.3.2`, 2026-11-24): https://github.com/grafana/grafana/releases (checked)
13. MAD-GUI sürümleri (`v1.0.2`, 2023-06-03): https://github.com/mad-lab-fau/mad-gui/releases (checked)
14. TRAINSET sürümleri (boş): https://github.com/Geocene/trainset/releases (checked)
15. NOVA `LICENSE` (GPLv3): https://raw.githubusercontent.com/hcmlab/nova/master/LICENSE (checked)
16. NOVA sürümleri (`1.3.0.6`, 2026-02-24): https://github.com/hcmlab/nova/releases (checked)
17. Label Studio `<TimeSeries>` belgesi: https://labelstud.io/tags/timeseries (checked)
18. TRAINSET `README.md`: https://raw.githubusercontent.com/Geocene/trainset/master/README.md (checked)
19. MAD-GUI `README.md` (Sensors 2022, 22, 5849): https://raw.githubusercontent.com/mad-lab-fau/mad-gui/main/README.md (checked)
20. PhysioNet WFDB `annot(5)` belirtimi: https://physionet.org/physiotools/wag/annot-5.htm (checked)
21. Edge Impulse Data Acquisition belgesi: https://docs.edgeimpulse.com/studio/projects/data-acquisition (checked, yönlendirme kaynağı `https://docs.edgeimpulse.com/docs/edge-impulse-studio/data-acquisition`)
22. SensiML Data Studio ürün sayfası (404): https://sensiml.com/products/data-studio/ (checked, 404; özellik özeti arama sonuçlarından, unverified)
23. Label Studio TimeSeries sorunları (tepki sıralı: #2373, #1752, #4827, #498, #2889, #1703, #7889 vb.): https://github.com/HumanSignal/label-studio/issues?q=is%3Aissue+TimeSeries+sort%3Areactions-%2B1-desc (checked)
24. Label Studio TimeSeries sorunları (yorum sıralı: #8176, #7736 vb.): https://github.com/HumanSignal/label-studio/issues?q=is%3Aissue+TimeSeries+sort%3Acomments-desc (checked)
25. TRAINSET sorunları (#140, #117, #109, #103, #93 vb.): https://github.com/Geocene/trainset/issues?q=is%3Aissue (checked)
26. MAD-GUI sorunları (#23, #22, #14, #11, #10 vb.): https://github.com/mad-lab-fau/mad-gui/issues?q=is%3Aissue (checked)
27. Grafana Annotations sorunları (tepki sıralı: #21435, #14400 vb.): https://github.com/grafana/grafana/issues?q=is%3Aissue+label%3Aarea%2Fannotations+sort%3Areactions-%2B1-desc (checked)
28. Baidu Curve sorunları (#75 vb.): https://github.com/baidu/Curve/issues?q=is%3Aissue (checked)
29. Grafana Legacy Annotations HTTP API HTML: https://grafana.com/docs/grafana/latest/developer-resources/api-reference/http-api/api-legacy/annotations/ (checked, yönlendirme kaynağı `https://grafana.com/docs/grafana/latest/developers/http_api/annotations/`)
30. Grafana Legacy Annotations HTTP API Markdown: https://grafana.com/docs/grafana/latest/developer-resources/api-reference/http-api/api-legacy/annotations.md (checked)
31. Yerel kurulu `label_studio 1.23.2` şablonları (`annotation_templates/time-series-analysis/*/config.xml`): diskten okundu, URL yok (checked)
32. Yerel kurulu `label_studio_sdk 2.1.2` (`label_interface/control_tags.py`, `TimeSeriesLabelsTag`): diskten okundu, URL yok (checked)
