# Ses etiketleme: açık kaynak araçlar nasıl kurulmuş, kullanıcılar neyden şikâyetçi

Label Studio sesi, kendi yazdığı AudioUltra motoruyla çizen bir React/MobX etiketidir. Bölge (`start`, `end`, `channel`) bir kez saklanır. Etiket, metin ve seçim ayrı sonuç satırlarıdır ve aynı bölge kimliğini (`id`) paylaşır [3][13][24]. Öteki programların hepsi aynı fikre dayanır: dalga biçimi (çoğu zaman spektrogram da) üstünde zamana bağlı katmanlar. Dosya biçimleri basittir: Audacity TXT, Praat TextGrid, ELAN EAF, RTTM, DCASE TSV [25][28][91][94]. Kullanıcı şikâyetlerinden 11 tanesi için kanıt bulundu. En sık görülenler uzun dosyada oynatma ile dalga biçiminin ayrışması, çakışan bölgeler ve büyük dosya sınırlarıdır [54][58][60]. Spektrogram isteği yaklaşık beş yılda karşılandı [65]. Modeller tarafında lisansı temiz seçenekler belli: Whisper large-v3-turbo (MIT), faster-whisper (MIT), pyannote community-1 (CC-BY-4.0, kapılı), emotion2vec+ (ağırlık lisansı belirsiz) [83][84][89][102][103]. Notlarda PANNs, AST, BEATs ve CLAP için kaynak açılmadı. Bu eksik bu raporda boşluk olarak bırakıldı. Yöntem, plan ve test bölümlerini uygulama geliştiricisi yazacak.

## 1 Amaç

Bu rapor VERI-ETIKETLEME uygulamasının ses etiketleme modülü için yazıldı. Modülün beş yuvası var: transkripsiyon/ASR, konuşmacı ayrıştırma ve kimlik, ses olayı tespiti, akustik sahne sınıflandırma, duygu/tonlama/parasözel özellikler. Rapor üç soruya cevap verir. Label Studio ve öteki popüler ses etiketleme programları nasıl kurulmuş (mimari, veri modeli, biçimler)? Kullanıcıları ne için şikâyet ediyor ve her şikâyet nasıl çözülür? 2022-2026 arasındaki hangi makale, yöntem ve model her yuvada işe yarar?

Notlardaki durum 30 Kasım 2026 tarihlidir. "(checked)" işareti kaynağın o oturumda açılıp okunduğu, "(unverified)" işareti yalnızca arama özeti, ikinci el kaynak veya çıkarım olduğu anlamına gelir. Bu ayrım rapor boyunca korundu: kaynak listesinde (bölüm 12) her kaynağın yanında "checked" veya "unverified" yazar. Not: notlardaki sayfaları okuyan araç sayfaları özetleyerek döndürüyordu. Bu yüzden alıntılar özetten gelir, kod satır numaraları yoktur. Koda kopyalanacak sabitler depoda yeniden okunmalıdır.

### Yerel ortam

Geliştiricinin makinesinde 2026-11-30 tarihinde ölçülen durum:

- Python 3.12 içinde kurulu: label-studio 1.23.2, label-studio-sdk 2.1.2, numpy 2.2.6, transformers 5.23.0.
- Kurulu değil: torch, openai-whisper, faster-whisper, whisperx, pyannote.*, jiwer, sed_eval, praatio, textgrid, pympi-ling, librosa, soundfile.
- ffmpeg 9.0.2 çalışıyor.
- 1 saatlik, 44,1 kHz stereo MP3 dosyasını Node içinde mono 16 bit PCM'e çevirmek 4,97 s sürdü.
- ffmpeg `showspectrumpic` ile 30 saniyelik pencerenin görüntüsü 0,37 s, bir saatin tamamının görüntüsü 7,9 s sürdü.

Bu sayılar bu raporun ölçümü değildir, geliştiricinin verdiği ölçümlerdir. Sonuç: model çalıştırmak için torch ve ilgili paketler önce kurulmalı. Kod ve dosya çözme tarafında ffmpeg yeterince hızlı görünüyor.

### Bu raporda eksik kalanlar (kısa)

- Notlar, kullanıcı şikâyeti için "15 sorun" aramış, ama kanıt bulunan sorun sayısı 11. Ayrıntı bölüm 5'te.
- PANNs, AST, BEATs, CLAP, Whisper makalesi ve pyannote makaleleri açılmadı. Bu yüzden bu modellerin lisansı ve sonuçları bu raporda yok.
- Konuşmacı kimliği (kayıt ve gömme eşleştirme) modelleri araştırılmadı.

## 2 Güncel programlar

"Kaynak" sütunu bölüm 12'deki numaralardır. Sürüm veya tarih notlarda yoksa "alınmadı" yazıldı.

| Program | Sürüm / tarih | Lisans | Veri modeli | Dikkat çeken özellik | Kaynak |
|---|---|---|---|---|---|
| Label Studio | 1.23.2, 2026-09-29 (checked) | Apache-2.0; editör (`web/libs/editor`) için ayrı lisans bulunmadı, depoya bağlı sayılıyor (unverified) | Bölge (`start`,`end`,`channel`) + aynı `id`'li ayrı sonuç satırları (etiket, metin, seçim) | AudioUltra motoru, isteğe bağlı mel spektrogram, 3 çözücü, ML backend `/predict` | [1][2][3][13][24] |
| label-studio-ml-backend | sürüm alınmadı | Apache-2.0 | `/predict` ile `{"results":[...]}` | Whisper veya diarization örneği yok; yalnız `nemo_asr` ve `deepgram` | [19][21][22] |
| Audacity | geliştirmede (Audacity 4 üzerinde çalışılıyor), son itme 2026-11-30; sürüm numarası alınmadı | GPLv3 (çoğu dosya GPLv2-veya-sonrası, istisnalar var); GitHub API NOASSERTION | Etiket izi: sekmeyle ayrılmış satırlar; genişletilmiş biçimde frekans aralığı | Spektral seçim etiketleri | [25][26][27] |
| Praat | sürüm alınmadı | Kaynağın çoğu GPL v2-veya-sonrası; "tamamı GPL v3 veya sonrası" diyor; üçüncü taraf kod içerir | TextGrid: aralık ve nokta katmanları | Bitişik aralık kuralı | [28][48] |
| ELAN | 7.1 (tarih görünmüyor) (checked); eski sayfa 2.6.3 diyor (eski) | GPL; sürüm resmi sayfadan doğrulanmadı (GPL-3 iddiası arama özetinden) | EAF XML: tipli katmanlar, kısıtlar, kontrollü sözlük | Katman hiyerarşisi | [29][30][31] |
| Sonic Visualiser | 5.2.1, 21 Mart 2025 (checked) | GPL-2.0 (`COPYING` GPL v2 metni; "veya sonrası" doğrulanmadı) | Panel > katman (dalga, spektrogram, zaman noktası, bölge, metin) | Katman dışa aktarımı `.csv .txt .svl .ttl .mid` | [32][33][49] |
| Raven Pro/Lite | alınmadı | alınmadı | Zaman x frekans kutusu; seçim tablosu | Yalnız üçüncü taraf özetleri | [34] (unverified) |
| Aegisub | sürüm alınmadı | alınmadı | Altyazı satırı (başlangıç/bitiş/metin) | Dalga + spektrum, klavye ile sınır dinleme | [35] |
| Subtitle Edit | 5 (Avalonia) beta (unverified); son itme 2026-11-30 | MIT | Altyazı satırı | Dalga/spektrogram/birleşik mod, ayarlanabilir kısayol | [36][37] |
| oTranscribe | alınmadı | README'de yok | `.otr` JSON: `text`, `media`, `media-source`, `media-time` | Klavye öncelikli, `localStorage`'a otomatik kayıt | [38][81] |
| Express Scribe | alınmadı | ticari (NCH) | alınmadı | Otomatik geri sarma, ayak pedalı (hepsi unverified) | [39] |
| Audino | son itme 2026-02-03, 1148 yıldız | Çelişki: `LICENSE` dosyası MIT, README CC BY-NC 4.0, GitHub API NOASSERTION; çözülmedi | CVAT türevi yığın (cvat_server, cvat_db, Redis, Docker) | VAD, diarization, konuşmacı kimliği, ASR, duygu için etiketleme | [40][41][50] |
| Encord | alınmadı | ticari | Audio Region + Transcript özniteliği | Saatlik dosya için `audiowaveform` JSON önerisi | [42] |
| Labelbox | alınmadı | ticari | Ontoloji sınıflandırması (global, zamansal, iç içe) | Seçili aralıkta Whisper transkripsiyonu | [43] |
| SuperAnnotate | alınmadı | ticari | bulunamadı | Editör belgesi bulunamadı (`audio-editor` sayfası 404) | [44] |
| wavesurfer.js | son itme 2026-11-24, ~10,5 bin yıldız | BSD-3-Clause | Kütüphane (bölge, zaman çizelgesi, spektrogram eklentileri) | Önceden hesaplanmış tepe noktalarıyla akış | [45][51][52] |
| peaks.js (BBC) | son itme 2026-10-21 | LGPL-3.0 (README geliştirmenin Codeberg'e taşındığını söylüyor) | Kütüphane (nokta ve segment API'si) | `audiowaveform` `.dat`/JSON okur | [46][47] |

Açık çelişkiler ve eksikler:

- **Audino lisansı:** `LICENSE` dosyası MIT ("Copyright (c) 2020 MIDAS, IIIT Delhi"), README'nin lisans bölümü CC BY-NC 4.0 diyor. Notlar bunu çözmedi, bu rapor da çözmüyor [41][50].
- **Label Studio spektrogramı hangi sürümde çıktı:** Sorun #384'ün tartışması v1.20'yi gösteriyor (PR #7400, 2025-07-07 kapandı) [65]. Araç mimarisi notu ise hangi numaralı sürümün spektrogramı ilk getirdiğini bulamadı ve bunu doğrulanmamış bıraktı. PR #7740 (2025-06-13 birleşti) #7400'ü gösteriyor [15]. Sürüm numarası bu raporda doğrulanmış sayılmaz.
- **Label Studio editörünün ayrı lisansı:** `web/libs/editor` için dizin bazlı lisans açılmadı [1].
- ELAN'ın GPL sürümü, Sonic Visualiser'in "veya sonrası" ifadesi ve Raven'ın resmi belirtimi doğrulanmadı.

Lisans sonucu (çıkarım): kapalı bir Electron uygulaması için wavesurfer.js (BSD-3) ve Label Studio fikirleri/kodu (Apache-2.0, NOTICE korunmalı) güvenli. peaks.js (LGPL-3.0) paketlemede dikkat ister. Audacity, Praat, ELAN, Sonic Visualiser kodu GPL olmayan uygulamaya kopyalanmamalı, dosya biçimleri ise okunup yazılabilir. Bu hukuki tavsiye değildir.

## 3 Label Studio ses mimarisi

### Bileşenler

Label Studio'da ses, `<Audio>` nesne etiketidir. React/MobX editörünün içinde çalışır ve kendi motoru AudioUltra'yı sarar. AudioUltra dizinleri: `Analysis, Common, Controls, Cursor, Interaction, Media, Regions, Timeline, Tooltip, Visual, hooks, react`, ayrıca `Waveform.ts` ve `index.ts` [14]. `Waveform.ts` şunları bir araya getirir: `MediaLoader` (yükle/çöz), `Visualizer` (katmanlar, yakınlaştırma, kaydırma), bir `Player` (`Html5Player` veya `WebAudioPlayer`), `Timeline`, `Regions`, `Cursor`, `Tooltip` [6]. Seçenekler: `decoderType` (webaudio/ffmpeg/wasm-stream/none), `playerType`, `splitChannels`, `followCursor` ("center"/"paged"/false), `seekStep` (varsayılan 1 s), `rate`, `volume`, `amp`. Olaylar: play, pause, seek, zoom, scroll, load, error ve bölge olayları [6]. ffmpeg ve wasm-stream çözücülerinde oynatıcı zorla HTML5 olur [6].

`<Audio>` etiketinin belgelenen parametreleri [3][4]:

| Parametre | Varsayılan / açıklama |
|---|---|
| `defaultspeed` | 1 (aralık 0,5-2) |
| `defaultscale` | 1 (y genliği) |
| `defaultzoom` | 1 (belgede aralık 1-1500) |
| `defaultvolume` | 1 (0-1) |
| `hotkey` | oynat/duraklat |
| `sync` | eşlenecek nesnenin adı |
| `height` / `waveheight` | 96 / 32 |
| `spectrogram` | false; yüklenirken spektrogramı gösterir |
| `splitchannels` | false; "daha çok bellek ister" |
| `decoder` | `webaudio` (varsayılan), `ffmpeg`, `none`; kodda `wasm-stream` de var, belgede yok |
| `player` | `html5` (varsayılan) veya `webaudio` |

Belgesiz model özellikleri koddan: `muted`, `zoom`, `volume`, `speed`, `showlabels`, `showscores`, `cursorwidth`, `cursorcolor`, `autocenter`, `scrollparent` [4].

### AudioUltra: çözme

- **`webaudio` (varsayılan):** Dosyanın tamamı `XMLHttpRequest` ile `arraybuffer` olarak indirilir. `AudioContext.decodeAudioData` onu çözer. Her kanal tek bir tam `Float32Array` olarak bellekte kalır. `multiChannel` (= `splitchannels`) yoksa mono karışım yapılır. Akış yoktur; tüm çözülmüş dosya bellekte durur. Belgenin `splitchannels` için bellek uyarısının nedeni budur (çıkarım) [7].
- **`wasm-stream`:** URL'den 10 s'lik parçalarla akar (`samplesPerChunk = sampleRate * 10`). Her parça `@humansignal/audio-file-decoder` paketinin WASM işçisinde (`decode-audio.wasm`) istek üzerine çözülür. Parça deposu `rawChunks[kanal][parça]` Float32Array'leridir. Sınır `MAX_CACHED_CHUNKS = 200` ve LRU ile atılır. Yalnızca görünen pencere en çok `loadingThreshold ?? 1800` s ise yükler. 30 s geri, 90 s ileri pay bırakır, sonraki 2 ve önceki 1 parçayı önceden getirir. Önbellekte yoksa sessiz yer tutucu çizer. 3 denemeden sonra sessizlik koyar. S3/GCS/Azure imzalı URL'lerinin süresi dolunca yeniler. İşçi tek iş parçacıklıdır ve sıralıdır [8].
- **`decoder="none"`:** Büyük dosyayı hızlı yükler, dalga biçimini kapatır. `MediaLoader` HTML5 oynatmaya zorlar ve yalnız meta veriyi okur (`audioElement.preload = "metadata"`) [3][5].
- Kodda `wasm-stream`'in WAV olmayan dosyalar için seçimi bir özellik bayrağının arkasındadır. Bayrak adları kamuya açık ayar değildir [6].

### AudioUltra: çizim

Görünür tek bir `main` tuval vardır. Ekran dışı katmanlar (`background`, `waveform`, `waveform-resize` `difference` karışımıyla, `regions` LayerGroup; spektrogram bayrağı açıksa `spectrogram`, `spectrogram-resize`, `progress`, `spectrogram-grid`) her karede ana tuvale birleştirilir, sonra oynatma imleci çizilir. Düzen: üstte zaman çizelgesi, onun altında dalga, altında spektrogram [9].

Pencereli çizim: tuval yalnızca kapsayıcı genişliğindedir ve `position: sticky` durur. `fullWidth + 1 px` genişliğinde bir doldurucu `div` yerel kaydırmayı sağlar, görünen pencere yeniden çizilir. `zoomedWidth = width * zoom`. `maxZoom` varsayılanı 1500, `ceil(dataLength / width)` ile yeniden hesaplanır (piksel başına en çok bir örnek). `setZoom` 1..maxZoom'a sıkıştırır. Ctrl/Cmd+tekerlek yakınlaştırması `requestAnimationFrame` içindedir. `RateLimitedRenderer` birleştirmeyi kısar, `devicePixelRatio` katmanlara uygulanır [9]. Dalga için piksel başına min/maks kullanılıp kullanılmadığı `WaveformRenderer`'da; o dosya açılmadı (boşluk) [9].

Spektrogram: `spectrogram` parametresi ve (okunan kod sürümünde) `FF_AUDIO_SPECTROGRAMS` özellik bayrağı ile denetlenir. Seçenekler: `spectrogramScale` varsayılan `"mel"`, `spectrogramHopFactor` 2, renk şeması VIRIDIS, `spectrogramFftSamples`, `numberOfMelBands`, `spectrogramWindowingFunction` (Hann varsayılan), `spectrogramMinDb`, `spectrogramMaxDb`. `FFTProcessor` `webfft` kullanır, çağıran iş parçacığında çalışır (işçi yok), çıkış bini `fftSamples/2+1`, genlik FFT boyutuna bölünür, mel banka önbelleği vardır [10]. Çıkarım: bir masaüstü uygulaması bunu ana süreçte veya işçide yaparak daha iyi sonuç alabilir.

### Veri modeli ve sonuç JSON'u

Bölge serileştirmesi (`AudioRegionModel.js`): `{original_length: ws.duration, value:{start, end, channel}}`, `channel` varsayılan 0. `id`, `from_name`, `to_name`, `type` genel alan/sonuç katmanında eklenir [13]. Zaman birimi saniye (float). Yeni bölge, etiket seçili değilse `Segment`, seçiliyse `Region` olur. Çakışmaya izin verilir (çakışma denetimi görülmedi) [11].

Paketle gelen `automatic-speech-recognition-using-segments` şablonundan gerçek bir sonuç örneği (iki satır, aynı `id`; şablon açıklamasındaki eski biçimli örnek) [24]:

```json
{"original_length":3.77437641723356,"value":{"start":0.9167245904503621,"end":2.4340618436095824,"labels":["Speech"]},"id":"wavesurfer_8q3en87p138","from_name":"labels","to_name":"audio","type":"labels"}
{"original_length":3.77437641723356,"value":{"start":0.9167245904503621,"end":2.4340618436095824,"text":["Wow wow wow!!!...."]},"id":"wavesurfer_8q3en87p138","from_name":"transcription","to_name":"audio","type":"textarea"}
```

`wavesurfer_<rastgele>` kimlikleri eski wavesurfer tabanlı editörden gelir. Yeni dışa aktarımlarda kimlik stili farklı olabilir (unverified) [24]. Bölge başına seçim: `value:{start,end,choices:["Question"]}`, `type:"choices"`, aynı `id`. Tüm dosya için metin kutusunda `start/end/original_length` yoktur. Tüm dosya değerlendirmesi örneği: `{"value":{"rating":8},"type":"rating"}` [24].

Paketle gelen şablonlar (`audio-speech-processing/`) [24]:

- `automatic-speech-recognition`: `<Audio>` + tek `<TextArea>`; sonuç yalnız `textarea`, zaman yok.
- `automatic-speech-recognition-using-segments`: `<Labels>` (Speech, Noise) + bölge başına `<TextArea perRegion="true">`.
- `intent-classification`: bölge başına `<Choices>` (Question, Request, Satisfied, Interested, Unsatisfied).
- `signal-quality-detection`: `<Rating maxRating="10">`.
- `sound-event-detection`, `speaker-segmentation`: yalnız `<Labels>` ve renkli etiketler.
- `speech-transcription`: `whenTagName`/`whenLabelValue` ile koşullu bölge alanı, duygu seçimi (Positive/Neutral/Negative).
- `conversational-analysis`: `<Paragraphs audioUrl="$audio" sync="audio" layout="dialogue" ...>` ve `<ParagraphLabels>`. Görev verisinde `text`, `{author,text,start,end}` dizisidir (bazı kayıtlarda `end` yerine `duration`).

`whenTagName`/`whenLabelValue` TextArea belgesinde, `granularity` Paragraphs belgesinde yer almaz (belgesiz ama pakette kullanılıyor) [17][18][24]. `<Paragraphs>` parametreleri: `valueType`, `audioUrl`, `sync`, `showPlayer`, `saveTextResult`, `layout`, `nameKey`, `textKey`, `contextScroll` [17]. Eşleme: `SyncableMixin` ile `play`, `pause`, `seek`, `speed` olayları. `contextscroll="true"` iken paragraf bölümleri dalgada kilitli, dış bölge olarak yüklenir [4].

### Kısayollar

"Audio / Audio Segmentation" grubunda `region:delete`, `segment:delete` (seçileni temizle) ve `region:delete-all` kayıtlıdır. Kalıcı varsayılan ayar adları `audio:playpause`, `audio:step-backward`, `audio:step-forward`'dır. Bu üçünün tuş değerleri görülmedi (boşluk). Etiketin `hotkey` parametresi `togglePlay()` çağırır. Şablonlarda görülen kısayollar: `ctrl+enter`, `space`. Bölge seçiminde Ctrl/Cmd çoklu seçim yapar [12][24]. Yakınlaştırma Ctrl/Cmd+tekerlek ile yapılır [9][68]. Bölge oluşturma: tuvalde 5 pikselden fazla sürüklemek bölge açar, sıfır uzunlukta bölge fare bırakınca silinir, hover'daki bölge üstünde fare basmak Shift olmadan yeni bölge başlatmaz, yakalama yoktur [11].

### Uzun dosya yolu

İki yol var: `decoder="none"` ile yalnız meta veri okuyup HTML5 oynatma (dalga yok) veya `wasm-stream` ile 10 s'lik parça akışı. `wasm-stream`'de 30 dakikayı aşan dosyada görünüm otomatik 300-1200 s'lik pencereye yakınlaştırılır [6]. Kullanıcı tarafı: arayüzden içe aktarma 200 MB ile sınırlı, 2 GB üstü WAV dosyalarında 206 hatası ve yüksek istemci yükü bildirildi, bakımcılar bulut depolama önerdi [60].

### ML backend

Flask sunucusu `label_studio_ml/api.py` içinde: `POST /predict`, `POST /setup`, `POST /webhook`, `GET /health` ve `/`, `GET /metrics` [19]. `/predict` isteği: `tasks`, `label_config`, `project`, `params` (`context` içinde `annotation_id`, `draft_id`, `user_id`, `result`). Yanıt: `{"results": [ ... ]}` ve her eleman bir tahmin. Python kancası: `predict(self, tasks, context, **kwargs)`; eğitim için `fit(self, event, data, **kwargs)` (`ANNOTATION_CREATED/UPDATED` web kancaları) [19][20].

ASR örneği (`examples/nemo_asr/model.py`): görevin `data` alanını okur, `get_local_path`, `_model.transcribe(audio=paths)` çağırır ve görev başına şunu döner: `{"result":[{"from_name":<TextArea adı>,"to_name":<Audio adı>,"type":"textarea","value":{"text":[metin]}}],"score":1.0,"model_version":"<Sınıf>-v0.0.1"}`. Yalnız tüm dosya metni, segment zamanı yok [21]. Örnek dizininde (26 dizin) konuşmayla ilgili yalnız `nemo_asr` ve `deepgram` var; Whisper ve pyannote örneği yok [22]. Segment ön etiketlemesi için etiket + metin satırlarının aynı `id`'yi paylaşması gerekir. Bu şablon sonucundan çıkarımdır, resmî örnek yok (unverified) [24].

HumanSignal, 2026-01-23 tarihli blogunda yalnız Enterprise sürümünde yeni bir transkripsiyon arayüzü anlatıyor: solda ses, sağda eşzamanlı döküm, çakışan segmentler için otomatik "yüzme şeritleri", segment taşıma/bölme/birleştirme ve kısayollar. Açık kaynak editörde yok [23].

### Çıkarımlar

- Kopyalanacak editör tasarımı: kapsayıcı genişliğinde tek sticky tuval + yerel kaydırma doldurucusu + ekran dışı katmanlar, `rAF` içinde birleştirme, piksel başına bir örneğe kadar zoom; kısa dosyada bütün çözme, uzun dosyada 10 s parça + LRU.
- Kopyalanacak veri modeli: bölge geometrisi bir kez, her alan aynı `id`'yi taşıyan ayrı satır, ayrıca `original_length` ile tutarlılık denetimi.
- Boşluklar: `audio:playpause` vb. tuş değerleri, `WaveformRenderer` algoritması, bölge çakışma kuralları, çok kanallı bölge kanal ataması, `wasm-stream` ve spektrogramın ilk sürüm numarası [12][9][16].

## 4 Diğer programların mimarileri

**Audacity.** Etiket izi düz metin, sekmeyle ayrılmış: başlangıç (s), bitiş (s), isteğe bağlı metin. Nokta etiketinde başlangıç = bitiş. Genişletilmiş biçim (seçenek "Exported Label Style") ikinci bir satır ekler; satır ters bölüyle başlar ve alt/üst frekansı Hz olarak taşır: `\<TAB>6928.456055<TAB>6928.456055`. Tanımsız frekans `-1.000000`'dır. UTF-8 önerilir [25]. Depo canlı geliştirmede; README "Audacity 4 üzerinde çalışıyoruz" diyor, 3.x yamaları `audacity3` dalına gidiyor [26][27].

**Praat TextGrid.** Uzun metin biçimi: başlık `File type = "ooTextFile"`, `Object class = "TextGrid"`, `xmin`, `xmax`, `tiers? <exists>`, `size`, sonra `item []:` altında `item [n]:` blokları. `IntervalTier` aralıkları bitişik olmalı: her aralık öncekinin bittiği yerde başlar, süre pozitif, en az bir aralık (boşluksuz bölümleme). `TextTier` (nokta) için `number` ve `mark`; zamanlar kesin artan. Metin içindeki tırnak ikilenir (`""`). Kısa biçim açılmadı [28].

**ELAN.** EAF, katman tabanlı XML. Aynı katmandaki ek açıklamalar çakışamaz. Katman tiplerinin kısıtları: None, Time Subdivision, Symbolic Subdivision, Symbolic Association (ve Included In) [29]. Yapının ayrıntısı (`ANNOTATION_DOCUMENT` > `HEADER`, `TIME_ORDER` içinde `TIME_SLOT` (ms), `TIER`, `ALIGNABLE_ANNOTATION`/`REF_ANNOTATION`, `LINGUISTIC_TYPE`, `CONTROLLED_VOCABULARY`) doğrulanmamıştır, çünkü PDF ikili döndü (unverified) [29]. Kısayol listesi ve XSD öznitelik tabloları okunamadı.

**Sonic Visualiser.** Paneller dikey dizilir, zaman eksenleri hizalıdır. Her panelde katmanlar yığılır ve yakınlaştırmayı paylaşır. Katman tipleri: Waveform (piksel başına tepe+ortalama; doğrusal/dB/ölçer; ayrı/ortalama/kelebek kanal; fazla yakınlaşınca örnekleri çizer), Time Ruler, Spectrogram, Time Instants, Regions (süre, değer, etiket), Text. Spektrogram parametreleri: pencere boyutu, örtüşme, 1/2/4/8x aşırı örnekleme, pencere şekli (Hann varsayılan), renk ölçeği, normalleştirme, kazanç, renk haritası, eşik, doğrusal/log eksen; önayarlar Plain, Melodic Range, Peak Frequency. Katman dışa aktarma uzantıya göre: `.csv`, `.txt`, `.svl` (XML), `.ttl` (RDF), `.mid`. Oturum `.sv` ses dosyasını değil, ona referansı saklar [32].

**Raven Pro/Lite.** Yalnız üçüncü taraf özeti var: seçim tablosu sütunları `Selection, View, Channel, Begin Time (s), End Time (s), Low Freq (Hz), High Freq (Hz)` ve dosya sütunları. Ayırıcı (sekme) ve resmî belirtim doğrulanmadı. Model: spektrogramda çizilen zaman x frekans kutusu, satır = seçim, kullanıcı sütunlarıyla not (unverified) [34].

**Aegisub ve Subtitle Edit.** Aegisub: yüksekliği sürüklenebilir dalga, spektrum çözümleyici modu (FFTW3 kaliteyi artırır). Sol tık başlangıç, sağ tık bitiş. Shift ile diğer satır ve anahtar karelere yapışma, Ctrl ile ortak sınır sürükleme, Alt ile seçilenlerin hepsini taşıma. Varsayılan tuşlar: `s` seçimi oynat, `q` seçim başından 500 ms önceyi, `w` seçim sonundan 500 ms sonrasını, `e` ilk 500 ms'yi, `d` son 500 ms'yi oynat, `g` onayla, `z`/`x` kaydetmeden önceki/sonraki satır. İsteğe bağlı "onayda sonraki satıra git", otomatik onay, hece bazlı karaoke modu [35]. Subtitle Edit 5 (Avalonia, beta): yalnız dalga, yalnız spektrogram ve birleşik mod; "Seek silence"; kaydırma = hareket, Ctrl+tekerlek yatay, Shift+tekerlek dikey zoom, orta tuş sürükleme = pan; boş alanda sürükleyince satır oluşur; kısayollar `.shortcuts` JSON dosyasına dışa aktarılır (arama özeti, açılmadı) [36][37].

**Transkripsiyon oynatıcıları.** oTranscribe: klavye öncelikli (Esc duraklat, F1 geri, F2 ileri, F3/F4 hız), `contentEditable` metin, her saniye `localStorage`'a otomatik kayıt, `.otr` JSON; webpack + Workbox [38]. Esc oynat/duraklat, Ctrl+J zaman damgası ekler, zaman damgaları tıklanabilir, kayıt elle (otomatik geri sarma belgelenmemiş) [81]. Express Scribe: "Auto Backstep on Stop" milisaniye cinsinden (ör. 1500 = 1,5 s geri, 0 kapalı, en çok 60000), diğer uygulamalarda yazarken genel kısayollar, değişken hız, ayak pedalı klavye tuşu taklit eder (hepsi arama özeti, unverified) [39].

**Audino.** Depo `midas-research/audino` ("midas-network" yolu 404). "İnsanlar için açık kaynak ses etiketleme aracı", 1148 yıldız, arşivlenmemiş, son itme 2026-02-03. README `main` dalının aktif geliştirildiğini söylüyor. Güncel yığın CVAT türevi (cvat_server, cvat_db, Redis, Docker) ve ayrı `audino-frontend`. Özellikler: VAD, diarization, konuşmacı kimliği, ASR, duygu tanıma için etiketleme. wavesurfer anılmıyor, dışa aktarma biçimleri listelenmemiş [40][41]. 2020'deki eski Audino'nun Flask + React + wavesurfer.js olduğu bilgisi doğrulanmadı (unverified).

**Ticari editörler (yalnız belgeler).** Encord: Audio Region nesneleri ve Transcript özellikleri. Dalga veya zaman çizelgesinde sürükle-bırak, Speaker + Transcription alanları, sağda kronolojik Transcription bölmesi, Ctrl/Cmd+C/V ile bölge kopyalama, aralık kısayolları (Alt+V imlece kadar doldur, Alt+Sağ/Sol sağ kenarı büyüt/küçült, Alt+Shift+Sol/Sağ sol kenarı büyüt/küçült), çakışan bölgeler gizlenebilir. Bir saat veya daha uzun dosyalar için dalga dosyası üretmeyi "STRONGLY recommend" ile öneriyor: `audiowaveform -i ./input.mp3 -o ./waveform-output.json`, ses dosyasıyla aynı taban ad ve aynı depolama konumunda [42]. Labelbox: veri satırı başına dalga + spektrogram, zaman çizelgesi çözünürlüğü varsayılan 500 ms, ontoloji sınıflandırmaları (radyo/onay kutusu/serbest metin; global, zamansal, iç içe), seçili aralıkta Whisper tabanlı transkripsiyon, 10 s geri/ileri düğmeleri, hız kontrolü, Space oynat/duraklat, oklar bir kare, Shift+fare kare seçer, Cmd/Ctrl+/ kısayolları gösterir. Dışa aktarma biçimi ayrı geliştirici kılavuzlarında, açılmadı [43]. SuperAnnotate: editör belgesi bulunamadı, boşluk [44].

### Ortak tasarım ögeleri ve uzun kayıt

Ortak olanlar: ortak zaman ekseninde dalga (çoğu zaman spektrogram), bölge listesi ile bölge başına metin/etiket, hız ayarlı oynatma ve kısa atlama adımları, klavye öncelikli çalışma. Dalga + spektrogram yığını: Label Studio, Labelbox, Sonic Visualiser, Aegisub, Subtitle Edit [9][32][35][37][43]. Bölge listesi + bölge başına metin ve konuşmacı: Label Studio, Encord, HumanSignal Enterprise, Audino [18][23][40][42].

Uzun kayıtlar için ortak yol: tepe noktalarını önceden hesapla, oynatmayı medya öğesinden akıt, yalnız görünen pencereyi çiz.

- `audiowaveform` `.dat` biçimi: küçük endian başlık (sürüm, bayraklar [bit0 = 8 bit], örnek hızı, piksel başına örnek, uzunluk, v2'de kanal sayısı), sonra piksel ve kanal başına iç içe min/maks int8 veya int16 çiftleri. Belgede bir ofset tutarsızlığı var (v2 için veri muhtemelen bayt 24'te başlıyor) [53].
- peaks.js: Konva tabanlı tuval, genel bakış + yakın görünüm, `audiowaveform` `.dat` veya JSON (`dataUri`) okur. WebAudio çözme "kısa dosyalara uygun" çünkü dosyanın tamamını indirir. Ses `<audio>/<video>` ile çalar. Bağımlılıklar `waveform-data.js` ve Konva [47].
- wavesurfer.js: Web Audio çözme büyük kliplerde bellek sınırlarından başarısız olabilir. Önceden çözülmüş tepe noktaları önerilir; akış "yalnız önceden çözülmüş tepe noktaları ve süre ile" desteklenir. Spektrogram eklentisinin `rendering: 'windowed'` modu yalnız görünen aralığı çizer. Eklentiler: Regions, Timeline, Minimap, Envelope, Record, Hover [51]. Belge sayfası v7 ve v8 konusunda tutarsızdı.
- Dalga başına 1000-2000 nokta genel bakış için yeterli, 60 dakikalık stereonun çözülmesi 500 MB RAM'i aşabilir, tuval genişliği 8000 piksele sınırlı, çok geniş zoom sekmeyi çökertebilir [52].
- Ölçüm yok: hiçbir araç için saatlik dosyada bellek veya yükleme süresi ölçümü bulunamadı. Tarayıcıda çözme yaklaşık 30 s'ye karşı önceden hesaplanmış tepe ile 50 ms'lik rakam bir arama özetinden (unverified) [79].

Çıkarım (notlardan): ana süreçte ffmpeg ile bir kez (a) oynatma için küçük bir vekil (ör. 16 kHz mono veya Opus/AAC) ve (b) çok çözünürlüklü tepe dosyası (ör. piksel başına 256/1024/4096 örnek) üretmek, sayfanın yalnız görünen pencereyi çizmesi. Bu, peaks.js/audiowaveform, Encord ve wavesurfer önerileriyle uyumlu. Bu bir mimari önerisi değil, notların çıkarımıdır; mimari bölüm 8'de geliştirici tarafından yazılacak. Zaman birimi: saniye (LS, Audacity, Praat, SV), tamsayı milisaniye (ELAN zaman dilimleri, Encord SDK arama özetine göre) [25][28][32][29][42].

## 5 Kullanıcı şikâyetleri ve çözümleri

Kanıt bulunan sorun sayısı **11**, istenen 15 değil. Sayı şişirilmedi. Sıralama notları yazanın yargısıdır (bağımsız rapor sayısı, güncellik, ağırlık). Veri incedir ve Label Studio'ya yanlıdır, çünkü onun takipçisi etkin aranabildi. Çözüm sütunu "ffmpeg ana süreçte çalışan masaüstü uygulaması" için çıkarımdır; kaynak numaraları sorunun kanıtını gösterir.

| # | Sorun | Kaynak | Ne sıklıkla | Satıcı durumu | Masaüstü çözümü (çıkarım) |
|---|---|---|---|---|---|
| P1 | Oynatma, dalga ve bölgelerle ayrışıyor, özellikle uzun dosyada | [54][55][56][57][58][76] | Yaklaşık 7 sorun (#699, #3010, #3924, #825, #9658, #10061) + Subtitle Edit forumu (unverified) | #3924 (2023) 1.7.2, 1.12.0 ve 1.18'de tekrar bildirildi, 2025-11-27'de düzeltme sürümü belirtilmeden kapandı. #9658 (2026-03) ve #10061 (2026-11-22) açık. #699 ve #3010 kapandı | Tarayıcı çözücüsüne güvenme. ffmpeg ile tek PCM/WAV üret, tek saat (örnek tabanlı) kullan |
| P2 | Çakışan bölgeler oluşturmak ve seçmek zor | [59][58] | 2 sorun (#325, #10061) | #325 (2020) 2024-12-09'da değişiklik tarif edilmeden kapandı. #10061 açık | Etiket başına şerit (lane), kilit ve göz düğmesi |
| P3 | Uzun/büyük ses: boyut sınırı, yüksek istemci yükü, hata | [60][61][51][52][62][63][64] | 3 sorun (#9103, #8576, #5343) + ELAN çökme başlıkları (unverified) | #9103 açık, bakımcı bulut depolama önerdi. #8576, #5343 açık (yalnız liste kaydı, gövde okunmadı) | Dosyayı sayfaya yüklemeden ana süreçte işle: vekil dosya + tepe dosyası + pencere |
| P4 | Spektrogram yok veya zayıf | [65][66] | 1 uzun başlık (39 yorum) + #7235, #7267 (liste kaydı) | #384 2020-08'de açıldı. 2021 prototipi 3 dakikalık dosyada zoom başına 12-14 s sürdü. 2025'te bir kullanıcı ekibinin başka araca geçtiğini yazdı. v1.20'de çıktı (PR #7400, 2025-07-07 kapandı); yaklaşık 5 yıl. İlk sürüm numarası başka notta doğrulanmadı [16] | ffmpeg `showspectrumpic` (30 s pencere 0,37 s, saat boyu 7,9 s) ile döşeme veya ana süreçte FFT; açık/kapalı düğmesi |
| P5 | Klavye kısayolları yok veya bozuluyor | [67][58] | 2 sorun (#9697, #10061) | #9697 açık, "inceleniyor". #10061 boşluk tuşunun oynat/duraklat yapmadığını da listeliyor | Boşluk ile oynat/duraklat, yeniden atanabilir tuşlar, kısayol çakışma denetimi |
| P6 | Yakınlaştırma ve kaydırma bulunamıyor veya sıfırlanıyor | [68][58] | 2 sorun (#3543, #10061) | #3543 koda dokunulmadan cevaplandı (Ctrl/Cmd+tekerlek). #10061 açık | Görünür zoom düğmeleri; zoom'un imleç yerine seçime sabitlenmesi |
| P7 | Çok kanallı sesin bir kanalını tek başına çalamama | [69][55] | 1 istek (#4587, 2023-08) + 1.7.0'da kaybolan stereo dalga bildirimi | #4587 atanmış, açık. Audacity'de var diye belirtilmiş | ffmpeg ile kanal ayır/sessize al (`pan`/`channelsplit`), kanal başına çal/sessiz düğmesi |
| P8 | Bölge sınırı veya kayıt hatası iş kaybettiriyor | [70] | 1 sorun (#6061, LS 1.12.1) | Beşinci etiketli, metinli bölgede Django hatası. 2024-08-01'de doğrulandı, hâlâ açık | Çalışmayı yerel diske sürekli kaydet; kayıt hatasını kullanıcıya göster |
| P9 | Dışa aktarma biçimi eksik (RTTM, TextGrid, iz başına) | [71][25][72] | Audino #129 (2024-05-22) + Audacity sınırları (unverified) | Audino #129 açık, "belki yol haritası". Audacity tek etiket izini dışa aktaramaz | RTTM, TextGrid, Audacity TXT, DCASE TSV yazıcıları (bölüm 7) |
| P10 | Biçim/yükleme desteği (OPUS, data URL) | [61] | 2 küçük kayıt (#6513, #4736) | İkisi de açık (yalnız liste kaydı) | ffmpeg ile her girdiyi vekile çevir |
| P11 | Elle segmentleme ve transkripsiyon yavaş | [73][74][75] | Araç hatası değil, araştırma bulgusu (unverified) | Uygulanamaz | ffmpeg `silencedetect` ile ön bölütleme; ASR taslağı (bölüm 6'daki sınırla) |

Ek bilgiler:

- Label Studio'nun ses editörü iki kez yeniden yazıldı: wavesurfer, sonra 1.7.0'ın yeni ses motoru, sonra AudioUltra. wavesurfer "kullanım dışı" olarak anılıyor; AudioUltra (`AudioNext` etiketi, `WaveformRenderer`) güncel çizicidir (özellik bayrağı FF_DEV_2715 kapalı değilse) [55][77]. Bayrak adını kaynak açıklamasından aldım, kod doğrulaması yok.
- Her motor değişikliğinde senkron hataları geri döndü (çıkarım). 2026-09-10 tarihli "ses dalgası kendi panelinde yaşasın" (#9934) kaydı aynı gün kapandı, 0 yorum; anlamı doğrulanmadı [78].
- Düzeltme sürümü belirtilmeyenler: #3924 ve #325 [54][59].

### Kanıt bulunamayan umut edilen sorunlar

Notlar 15 sorun aramıştı, 11'i için kanıt buldu. Kanıt bulunamayanlar:

- Sıfır geçişe veya sessizliğe yapışma (snapping) şikâyeti.
- Toplu konuşmacı yeniden adlandırma veya birleştirme şikâyeti.
- Otomatik geri sarma (auto-rewind) şikâyeti.
- Otomatik kayıt/iş kaybı şikâyeti (yalnız #6061 var, onun dışında yok).

Ek olarak: duygu/parasözel araç şikâyeti, Labelbox/Encord/SuperAnnotate ses şikâyeti, community.labelstud.io başlıkları (arama sonuç vermedi), Reddit (erişim kapalı), G2 (yalnız 1-2 Label Studio yorumu, ses yorumu yok) için de kanıt yok. Subtitle Edit GitHub takipçisi, Praat posta listesi ve ELAN başlıklarının tamamı açılmadı. Not edilen çıkarımların bir kısmı (otomatik geri sarma, konuşmacı birleştirme, sıfır geçişe yapışma, otomatik kayıt aralığı) notlarda "yaygın uygulama, kaynak yok" olarak işaretli; bu yüzden olgu sayılmadı. Otomatik geri sarma için yalnız Aegisub'un 500 ms öncesini oynatma tuşları (checked) [35] ve Express Scribe'ın geri adım ayarı (unverified) [39] var.

## 6 Makaleler ve güncel yöntemler

Bu bölümde yalnız notlarda açılmış kaynaklar kullanıldı. Whisper makalesinin kendisi ve pyannote makaleleri açılmadı. Bu yüzden bu bölüm "makale tarama" değil, "model kartı, depo ve yarışma sayfası" taramasıdır. Notlarda dönem içi (2022-2026) makaleler: Gorisch ve Schmidt (LREC-COLING 2024) [105], DCASE 2024-2026 [94][98][99], MSP-Podcast ile ilgili arXiv 2509.09791 (özet) [104]. Rodd ve ark. 2021 [73] dönem dışı.

### 6.1 Transkripsiyon / ASR

| Model | Kod lisansı | Ağırlık lisansı | Not | Kaynak |
|---|---|---|---|---|
| Whisper large-v3-turbo | MIT | MIT | ~809M parametre, çözücü 32'den 4 katmana indirilmiş ("küçük kalite kaybı", kartta hız sayısı yok), 99 dil, `return_timestamps="word"` ile kelime zamanı. Kart çeviri konusunda tutarsız; çeviri için güvenme | [83] |
| faster-whisper | MIT | Whisper ağırlıkları | openai/whisper'dan 4 kata kadar hızlı (iddia), `word_timestamps=True`, Silero VAD (`vad_filter=True`, 2 s'den uzun sessizliği atar), `BatchedInferencePipeline`, distil-large-v3 desteği | [84] |
| WhisperX | BSD-2-Clause | wav2vec2 hizalama modelleri (lisansları açılmadı) | Whisper zamanları söyleşi bazlı ve saniyelerce kayık olabilir; wav2vec2 ile hizalar; large-v2 ile ~70x gerçek zaman; "2014." gibi karakterleri sözlükte olmayan kelimelere zaman vermez; çakışan konuşmayı kötü işler; README'de güven skoru yok; diarization için pyannote community-1 ve HF belirteci gerekir | [85] |
| NVIDIA Parakeet-tdt-0.6b-v3 | NeMo | CC-BY-4.0 | 0,6B, 25 Avrupa dili, 14 Ağu 2025, kelime/segment zamanı, noktalama, Open ASR Leaderboard ortalama WER %6,34 (LibriSpeech test-clean 1,93; AMI 11,31; Earnings-22 11,42); A100 80GB'de tam dikkatle 24 dk'ya, yerel dikkatle 3 saate kadar ses | [86] |
| NVIDIA Canary-1b-v2 | NeMo | CC-BY-4.0 | ~978M, 25 Avrupa dili, ASR + çeviri, 14 Ağu 2025; kelime ve segment zamanı yalnız transkripsiyonda; NeMo 2.5'e kadar NeMo ana dalı gerekti; Fleurs WER %8,40, Open ASR Leaderboard ortalaması %7,15 | [87] |

Dil kapsamı (çıkarım): Türkçe, Arapça, Hintçe ve Çince Parakeet/Canary'nin 25 Avrupa dili listesinde değil; bu dillerde yukarıdakiler arasında yalnız Whisper kalır. Whisper'ın dil başına WER'i için kaynak açılmadı.

Etiketleme araçlarına bağlanma: Label Studio ML backend `nemo_asr` örneği tüm dosya metnini `textarea` olarak döner [21]. Label Studio'nun dışa aktarma sayfası ASR_MANIFEST (NeMo biçimi: `audio_filepath`, `text`, `offset`, `duration`) sunar [88]. Labelbox seçili aralıkta Whisper transkripsiyonu çalıştırır [43]. Boşluklar: large-v3 ve turbo çıkış tarihleri kartta yok. Kelime başına güven için WhisperX README'sinde kayıt yok, faster-whisper sayfasında anılmıyor (kodda olduğu bilgisi bellekten, doğrulanmadı). Whisper'ın sessizlikte uydurma davranışı araştırılmadı. Son sürüm numaraları ve tarihleri sayfalarda görünmedi.

Metrikler ve referans araçlar: WER kitaplığı olarak jiwer yerelde kurulu değil (ölçüm geliştiriciden); notlarda WER için kaynak açılmadı. Open ASR Leaderboard WER değerleri model kartlarından alındı [86][87].

İnsan-döngüde bulgular: Gorisch ve Schmidt (LREC-COLING 2024): sıfırdan yazma ve otomatik dökümü düzeltme eşit uzun sürdü, ortalama **~7x gerçek zaman** (görüşme, günlük konuşma, lehçe ve tarihî kayıtlar), karmaşık veri daha çok düzeltme süresi ister. ASR sistemi ve WER özet sayfasında yok [105]. WER eşiği çapraz doğrulaması: CMU altyazı düzenleme çalışması işçilerin yaklaşık %45 WER'de sıfırdan yazmaya geçtiğini söyler (arama özeti) [106]; TRITON 2021 makalesi bir kitle kaynaklı sonuca atıfla %30 WER'in altında son düzenlemeyi önerir (unverified) [107]; Althingi (İzlanda parlamentosu) son düzenlemenin daha hızlı ve doğru olduğunu bildirir (unverified) [108]. LREC 2024 başka bir yerde okunan gerçek zamanın 9 katından (okunan konuşma) 47 katına (zor çok katılımcılı) kadar değer bildirir (unverified) [75]. LDC Quick Transcription ~5 saat/ses saati (unverified) [74]. Üç WER eşiği iddiası için özgün makaleler açılmalı. Çıkarım: ön etiketleme her zaman zaman kazandırmaz; dosya başına güven veya zorluk göster, kullanıcı sıfırdan moda geçebilsin, dosya başına süre günlüğü tut.

### 6.2 Konuşmacı ayrıştırma ve kimlik

| Model / araç | Kod / ağırlık lisansı | Not | Kaynak |
|---|---|---|---|
| pyannote/speaker-diarization-community-1 | CC-BY-4.0 (kart), pyannote.audio 4.x gerekir; kod lisansı için depo açılmadı | Kapılı: koşulları kabul + HF belirteci; bir kez klonlanınca çevrimdışı çalışır (git-lfs); mono 16 kHz; çıkış `speaker_diarization` ve `exclusive_speaker_diarization` (metne hizalama için tasarlanmış); `num_speakers`, `min_speakers`, `max_speakers` | [89] |
| NVIDIA diar_streaming_sortformer_4spk-v2 | CC-BY-4.0 | Akışlı, en çok 4 konuşmacı (5+ bozulur; daha yeni Nemotron-3-Diarization 8'e kadar), 0,08 s karelerde T x S olasılık matrisi, mono 16 kHz, 30,4 s gecikmede DER: DIHARD III 18,85, CALLHOME 9,54 | [90] |

pyannote DER karşılaştırması (yüzde, collar yok, çakışma atlanmaz), 3.1 / community-1 / precision-2 (ticari): AliMeeting 24,5/20,3/15,2; AVA-AVD 49,7/44,6/37,1; CALLHOME part 2 28,5/26,7/16,6; RAMC 22,2/20,8/10,5; VoxConverse v0.3 11,2/11,2/8,5; REPERE 7,9/8,9/7,4. Kart Eylül 2025'te güncellendi [89]. Kullanım: dönüş `(tur, konuşmacı)` çiftleri; konuşmacı etiketleri `SPEAKER_00` gibi anonim [89].

Metrikler ve referans araçlar: **dscore** (BSD-2-Clause): RTTM boşlukla ayrılmış, satır başına bir tur, on alan, tür her zaman `SPEAKER`, kanal her zaman `1`; UEM satırı (dosya, kanal, başlangıç, bitiş) `-u` ile verilir; DER = kaçırılan konuşma + yanlış alarm + konuşmacı hatası (NIST md-eval.pl); varsayılan collar 0 ms (`--collar 0.100` ile 100 ms); çakışma varsayılan olarak dahil (`--ignore_overlaps` ile hariç); JER = 1 eksi Macar eşlemeli konuşmacılar üzerinde ortalama Jaccard; `validate_rttm.py` dosya denetler [91]. **pyannote.metrics** (MIT): `DiarizationErrorRate(collar=0.0, skip_overlap=False)`, UEM `uem` Timeline bağımsız değişkeniyle; JER aynı `collar`/`skip_overlap`; DER = (yanlış alarm + kaçırma + karışıklık) / toplam referans konuşma [92][93].

Çıkarımlar: Anonim etiketler küme kimliğidir, kimlik değildir. "Kimlik" proje başına ayrı bir kullanıcı atamalı ad tablosu olmalı. Notlarda konuşmacı tanımlama (kayıt ve gömme eşleştirme) için hiçbir kaynak bulunmadı (boşluk). Düzeltilmiş sonucu ön etiketlemeyle karşılaştırmak için collar 0 ve 0,25 s birlikte kullanılabilir (0,25 s notların önerisi, açılan kaynakta yok); çakışma dahil kalmalı. Boşluklar: diarization düzeltme süresi çalışması yok; pyannote 3.x ve 4.0 çıkış tarihleri ve depo kod lisansı açılmadı; DIHARD/NIST puanlama kuralları (NIST RT için 0,25 s collar) doğrulanmadı; iki etiketleyici arasında segment uyumunu ölçmek için DER/JER'den başka sınır toleranslı ölçüler (örn. alpha-U) araştırılmadı.

### 6.3 Ses olayı tespiti (SED)

DCASE görev 4 (2024'e kadar): zayıf, güçlü ve yumuşak etiketli SED. 2025 ve 2026'da sade SED görevi yok; doğrulayabildiğim son SED kurulumu 2024 görev 4 [94][98][99].

- DCASE 2024 görev 4 (DESED + MAESTRO Real): DESED 10 s'lik klipler, 10 sınıf, zayıf küme 1578 klip, etiketsiz 14.412, sentetik güçlü 10.000. MAESTRO Real ~3 dakikalık kayıtlar, kitle kaynaklı görüşlerden yumuşak etiketler. "People talking" -> "Speech" ve "Cutlery & dishes" -> "dishes" birleştirildi [94].
- Etiket dosyaları sekmeyle ayrılmış: zayıf `filename<TAB>label1,label2`; güçlü `filename<TAB>onset<TAB>offset<TAB>event_label` (saniye); yumuşak = güçlü + sonda bir float; 0,5'te eşikleme sert etiket verir [94].
- Metrikler: 1 s'lik segmentlerde segment tabanlı F1 (sed_eval; mikro F1, hata oranı, makro F1, sınıf başına en iyi eşikli makro F1); pAUC (FPR sınırı 0,1, sed_scores_eval); PSDS-senaryo1 (DTC 0,7, GTC 0,7, alpha_ST 1, alpha_CT 0, e_max 100); collar tabanlı F1 (200 ms onset, 200 ms veya %20 offset); sıralama = pAUC_M (MAESTRO) + PSDS (DESED), enerji tüketimi de etkili [94].
- Referans taban çizgisi: Mean-Teacher + BEATs kare gömmeleri CRNN ile birleşik; dev PSDS1 0,50, ortalama pAUC 0,637. İzin verilen harici modeller: BEATs, PANNs, AST, PaSST, BYOL-A, COLA, OpenL3, VGGish, YAMNet [94]. Bunların lisansları, makaleleri ve ağırlıkları bu oturumda açılmadı.
- sed_eval: segment tabanlı (`SegmentBasedMetrics`) ve olay tabanlı (`EventBasedMetrics`) ölçüler, kesinlik/duyarlılık/F, hata oranı, csv metin için `load_event_list`; `t_collar` ve `percentage_of_length` parametre tanımları sayfada görülmedi [95][96]. sed_scores_eval (MIT, fgnt): tüm eşikleri birlikte kare/segment skorlarından değerlendirir, kesişim ve collar ölçütleri, PSD-ROC ve PSDS, eşikten bağımsız piPSDS; girdi dosya başına TSV (`onset`, `offset`, sınıf başına bir sütun; çakışmayan, boşluksuz pencereler), referans `filename, onset, offset, event_label`, isteğe bağlı süre dosyası `filename, duration` [97]. psds_eval deposu tahmin ettiğim URL'de 404 verdi; PSDS tanımı yalnız DCASE ve sed_scores_eval üzerinden okundu.
- Araçlara bağlanma: Label Studio şablonu `sound-event-detection` yalnız `<Labels>` ile bölge etiketler [24]. Ön etiketleme çıkarımı: bir ses etiketleyici (PANNs, BEATs tabanlı, AST) klip veya kare skoru verir, eşik ve medyan süzgeç güçlü satır üretir; sed_scores_eval'in skor TSV'si inceleme sıralaması için doğal biçimdir. CLAP sıfır-atış etiketleme ve AudioSet sınıfı ayrıntıları açılmadı (çıkarım ve boşluk).
- DCASE 2025 görevleri: ASC (görev 1), anormal ses tespiti, stereo SELD, uzamsal anlamsal ses sahnesi bölütleme, ses soru-cevap, dil tabanlı ses getirme; saf SED yok [98]. DCASE 2026 (1 Nis - 15 Haz 2026, sonuçlar 30 Haz): yedi görev; uzamsal anlamsal bölütleme ve SELD için anlamsal akustik görüntüleme; 421 gönderim [99][100]. "2025 görev 4 SED yumuşak etiketli" adresi 404 verdi, görev yok gibi görünüyor.

İnsan-döngüde: olay bölütleri için bulunan doğrulanmış çalışma yok. Uyum ölçüsü çıkarımı: iki etiketleyici arasında segment tabanlı F1 (sed_eval) [95].

### 6.4 Akustik sahne sınıflandırma (ASC)

- DCASE 2025 görev 1 "Low-Complexity ASC with Device Information": TAU Urban Acoustic Scenes 2022 Mobile'ın alt kümesi (%25 bölme, ~18 saat dev eğitimi), 10 sınıf (airport, bus, metro, metro_station, park, public_square, shopping_mall, street_pedestrian, street_traffic, tram), kayıt başına tek etiket, 1 s analiz segmentleri, sınıf bazlı makro ortalama doğruluk ile sıralama, log loss da raporlanır, cihazlar A, B, C, S1-S3 ve "unknown" [101].
- Sistem çıkış dosyası: başlıklı, sekmeyle ayrılmış; satırda dosya adı, tahmin edilen sahne etiketi ve sınıf başına olasılık; sistem başına meta veri YAML'ı [101].
- DCASE 2026 görev 1 "Heterogeneous Audio Classification": Broad Sound Taxonomy, 5 üst ve 23 ikinci düzey kategori, veri kümeleri BSD10k-v1.2 ve BSD35k-CS (Freesound), her iki düzeydeki kaçırmayı yalnız ikinci düzey kaçırmadan çok cezalandıran hiyerarşi duyarlı ölçüt [99].
- Çıkarım: sahne etiketi klip başına tek seçimli (veya sabit segment); arayüz bir radyo seçimi ve isteğe bağlı cihaz alanı. 2026 iki düzeyli sınıflandırma, etiketin bir yol (üst/ikinci) olması demektir. Geliştirme kümesi meta veri biçimi (filename, scene_label, city, device) ve 2026 sonuçları doğrulanmadı.
- Ön etiketleme modelleri ve lisansları bu oturumda açılmadı (boşluk).

### 6.5 Duygu, tonlama ve parasözel özellikler

- emotion2vec: README'de MIT rozeti var (kod MIT görünüyor). Ağırlık lisansı README'de yok, HF kartı `emotion2vec_plus_large` için lisans metni vermiyor, yalnız "model-license" etiketi. **Ağırlık koşulları belirsiz**, ModelScope ve HF Files sekmesindeki LICENSE bakılmalı [102][103].
- 9 sınıf: angry, disgusted, fearful, happy, neutral, other, sad, surprised, unknown. Sürümler: emotion2vec taban (özellikler), Ocak 2024 ince ayarlı 9 sınıf, emotion2vec+ seed (201 saat), base (~90M, 4788 saat), large (~300M, 42.526 saat sahte etiketli), Mayıs 2024'te yayımlandı ve Ocak 2024 modeline tercih ediliyor. FunASR `AutoModel(model="iic/emotion2vec_plus_large")` `labels` ve `scores` döner. Ayrıntı düzeyi "utterance" veya "frame", özellikler 768 boyutlu [102].
- MSP-Podcast: konuşma turu başına en az beş değerlendirici; birincil duygu kategorisi + ikincil küme, valans/uyarılma/baskınlık için yedi puanlı ölçek, uzlaşma yoksa "No Agreement" (arama özeti) [104].
- Uyum rakamları ikinci el makaleden: MSP-Podcast kategorik Fleiss' kappa 0,23; Krippendorff alfa uyarılma 0,27, valans 0,33, baskınlık 0,21; IEMOCAP uyarılma 0,68; MSP-Conversation Cronbach alfa 0,50/0,54/0,41. Kaynak makale belirlenemedi (unverified) [104]. Birincil makaleden doğrulanmış MSP-Podcast uyum sayıları okunmadı.
- Çıkarımlar: etiket şeması kategorik (proje yapılandırmasından, "other/unknown" ile), isteğe bağlı boyutsal değerler, etiketleyici başına kayıt ve öğe başına uyum alanı (kategoriler için Fleiss' kappa, ölçekler için Krippendorff alfa) içermeli. Anlaşmazlık saklanmalı, tek etikete indirilmemeli. emotion2vec+ yalnız öneri olarak kullanılır; büyük modeli sahte etiketle eğitildi, doğruluğunu ölçen kaynak yok. Label Studio'nun `speech-transcription` şablonu bölge başına duygu seçimi (Positive/Neutral/Negative) içerir [24].
- Boşluklar: IEMOCAP etiket kümesi ve protokolü araştırılmadı. Yaş, cinsiyet, kahkaha, konuşma bozukluğu gibi diğer parasözel özellikler için modeller ve etiketler araştırılmadı.

## 7 Biçimler

Her biçim için: içe/dışa aktarma yönü, örnek satır, tanımlayıcı okuyucu. "Örnek (örnekleyici)" olarak işaretli satırlar notları yazanın doğrulanmış belirtime göre kendi yazdığı satırlardır, gerçek dosyadan kopya değildir.

**Transkripsiyon / ASR**

| Biçim | Örnek satır | Tanımlayıcı okuyucu | Kaynak |
|---|---|---|---|
| NeMo ASR manifest JSONL | `{"audio_filepath": "/path/to/audio.wav", "text": "the transcription of the utterance", "duration": 23.147}` (NeMo belgesinden) | NeMo ASR veri kümesi okuyucusu. Label Studio ASR_MANIFEST ayrıca `offset` yazar; NeMo'nun `offset` anlamı doğrulanmadı | [109][88] |
| Label Studio JSON | Bölüm 3'teki iki satır (`labels` + `textarea`, aynı `id`). `value` alanları etikete özgü; bu sayfalarda `start/end/channel/labels/text` değerleri bulunamadı, örnek şablon yorumlarından alındı | Label Studio içe aktarma/dışa aktarma [88][24] | [88][111][24] |
| WebVTT | `00:00:01.200 --> 00:00:03.500` sonra `<v Speaker 1>Hello there.` (örnekleyici) | W3C WebVTT belirtimi (20 Mayıs 2026 taslağı); `WEBVTT` başlığı, zamanlar `hh:mm:ss.ttt` (saat isteğe bağlı, tam üç kesir hanesi), `<v Ad>` konuşmacı etiketi | [110] |
| SRT | Doğrulanmadı. İşaretleme (sıra no, `hh:mm:ss,mmm --> ...`, metin) ve konuşmacı kuralı için hiçbir kaynak açılmadı | yok | boşluk |
| Praat TextGrid | `intervals [1]:` / `xmin = 0` / `xmax = 0.6` / `text = "hello"` | Praat'ın kendisi; belirtim [28] | [28] |
| ELAN EAF | XML: kök `ANNOTATION_DOCUMENT`, `TIME_ORDER` > `TIME_SLOT`, `TIER` > `ALIGNABLE_ANNOTATION`/`REF_ANNOTATION`. Gerçek asgari örnek ve öznitelik adları (`TIME_SLOT_ID`, `TIME_VALUE`, `ANNOTATION_ID`, `TIME_SLOT_REF1/2`) belirtimden okunmadı (unverified); XSD adresi mpi.nl/tools/elan/EAFv3.0.xsd (arama özeti) | ELAN | [29] |

**Konuşmacı ayrıştırma ve kimlik**

| Biçim | Örnek satır | Tanımlayıcı okuyucu | Kaynak |
|---|---|---|---|
| RTTM | `SPEAKER meeting01 1 12.340 3.200 <NA> <NA> SPK_A <NA> <NA>` (örnekleyici; kimlik adının sekizinci alanda durduğu NIST belirtiminden, açılmadı: unverified) | dscore `score.py` ve `validate_rttm.py`; pyannote.metrics de RTTM yükler (nasıl olduğu README'de yok: unverified) | [91][92][93] |
| UEM | `meeting01 1 0.000 600.000` (örnekleyici; düzen doğrulandı) | dscore `-u` | [91] |
| Audacity etiketleri | `3.400000	6.100000	region label from 3.4 to 6.1 seconds` (kılavuzdan) | Audacity | [25] |
| TextGrid | Konuşmacı başına bir `IntervalTier`; boşluklar boş metinli aralıkla doldurulur | Praat | [28] |
| EAF | Konuşmacı başına bir katman (aynı katmanda çakışma yasak) | ELAN | [29] |

**Ses olayı tespiti**

| Biçim | Örnek satır | Tanımlayıcı okuyucu | Kaynak |
|---|---|---|---|
| DCASE güçlü TSV | `clip_0001.wav	1.250	3.870	Speech` (örnekleyici) | sed_eval `load_event_list`; sed_scores_eval `read_ground_truth_events` | [94][95][97] |
| DCASE zayıf TSV | `clip_0001.wav	Speech,Dishes` (örnekleyici) | aynı | [94] |
| sed_scores_eval skor TSV'si | Dosya başına `onset`, `offset`, sınıf sütunları; ayrı süre dosyası `filename, duration` | sed_scores_eval | [97] |
| Audacity etiketleri | Yukarıdaki örnek; genişletilmiş biçimde `\` ile frekans satırı | Audacity | [25] |

**Akustik sahne sınıflandırma**

| Biçim | Örnek satır | Tanımlayıcı okuyucu | Kaynak |
|---|---|---|---|
| DCASE sistem çıkışı | Başlık `filename	scene_label	airport	bus	...`, satır `audio/a001.wav	tram	0.01	0.07	...` (örnekleyici, düzen doğrulandı) | DCASE değerlendirme betikleri (adı kaynakta yok) | [101] |
| Geliştirme meta verisi CSV | Doğrulanmadı (`filename, scene_label, city, device` tahmini) | yok | boşluk |

**Duygu / parasözel**

Bu yuva için doğrulanmış bir dosya biçimi yok. Notlar yalnız şunu verir: emotion2vec çıkışı FunASR'da `labels` ve `scores` (utterance veya frame ayrıntısı) [102]; MSP-Podcast etiketleri kategori + valans/uyarılma/baskınlık (7 puan) ve değerlendirici başına kayıt [104]. Label Studio'da duygu `<Choices perRegion="true">` olarak saklanır, ayrı sonuç satırı `type:"choices"` ve aynı `id` ile [24].

Ortak çıkarımlar (notlardan): RTTM, SED TSV, Audacity ve NeMo satır başına bir segmenttir (düz). TextGrid ve EAF katmanlıdır. TextGrid bitişik aralık ister (boşluk boş metinle doldurulur), EAF aynı katmanda çakışmayı yasaklar. İkisinde de çakışan konuşmacılar için konuşmacı başına bir katman gerekir. WebVTT/SRT yalnız bölüt başına metin tutar, kelime zamanı tutmaz; altyazı dışa aktarımı olarak kullanılır, ana kayıt olarak değil.

Boşluklar: SRT, EAF asgari gerçek örnek, NIST RTTM belirtim sayfası, DCASE sahne geliştirme CSV'si, Praat kısa metin biçimi açılmadı.

## 8 Önerilen mimari

Bu bölümü Claude yazdı (30 Kasım 2026). Notlardaki iki iddia ayrıca kaynağından denetlendi:
- PR #7740'ın başlığı "feat: FIT-173: Audio spectrograms" ve 13 Haziran 2025'te `develop` dalına birleşmiş. Ancak `spectrogram` özelliği `AudioPlus` bileşenine eklenmiş; notlardaki "AudioUltra" ifadesi bu ayrıntıda düzeltilmeli.
- faster-whisper lisansı MIT, telif "Copyright (c) 2023 SYSTRAN".
- Label Studio sonuç JSON'unun okunuşu, yerelde kurulu `label_studio_sdk` 2.1.2 koduyla doğrulandı (`converter.py` `annotation_result_from_task`, `label_interface` `validate_task`). Bölüm 10'daki dış okuyucu denetimi bunu kullanır.

Seçilen yol: kendi editörümüzü yazıyoruz. Label Studio'nun veri modelini (bölge = `start`/`end` + kontrol başına sonuç) ve kısayol düzenini örnek alıyoruz. Arayüz kodunu kopyalamıyoruz: dalga ve spektrogram ana süreçte ffmpeg ile hazırlanıyor, çünkü 11 şikâyetin dördü (P1, P3, P4, P10) tarayıcıda çözme yolundan doğuyor. wavesurfer.js (BSD-3) bağımlılık olarak eklenmedi; kendi tuval kodumuz yaklaşık aynı uzunlukta ve yeni paket onayı gerektirmiyor.

**Süreçler ve dosyalar**

| Parça | Nerede | Ne yapar |
|---|---|---|
| Yan dosya, kayıt, dışa aktarma, kanca denetimi | `electron/audio-labels.js` (Electron'suz, Node testli) | `<ses dosyası>.json` okur/yazar; RTTM, UEM, NeMo, DCASE, CSV, WebVTT, Audacity ve Label Studio dosyalarını üretir |
| Dalga ve spektrogram | `electron/audio.js` `audioPeaks`, `spectrogramPng` | ffmpeg ile mono 16-bit çözüm, saniyede 1000 kovaya kadar min/max; görünen pencerenin `showspectrumpic` PNG'si |
| IPC ve oynatma | `electron/audio-labels-ipc.js` | Klasör ve dosya yolları ana süreçte kalır. `veri-media://audio/<klasör>/<sıra>` adresi dosyayı bayt aralıklarıyla akıtır |
| Ekran | `src/modules/audio/` | Tuval zaman çizelgesi, bölge düzenleyici, 7 dil |

**Oynatma (P1, P3).** Ses `<audio>` öğesiyle çalınır, kaynak `veri-media://` adresidir. Dosya sayfaya hiç yüklenmez; Chromium yalnız istediği baytları alır. İmleç ve bölge oynatma her karede `currentTime` değerinden çizilir; ikinci bir saat yok. Bu, P1'deki ayrışmanın kaynağı olan "dalga bir yerden, ses başka yerden" düzenini ortadan kaldırır. Hız 0,5–2× arası, `preservesPitch` açık. CSP'ye yalnız `media-src 'self' veri-media:` eklenir.

**Dalga (P3).** Kova sayısı en fazla ~4 milyon: 1 saatlik dosyada saniyede 1000 kova (1 ms), daha uzunda daha az. Ölçüm: 1 saatlik 44,1 kHz MP3'te 4,25 sn, 3,6 milyon kova. Sayfa her yakınlaştırmada bu kovaları piksele toplar; genlik dosyanın en yüksek değerine göre ölçeklenir.

**Spektrogram (P4).** Yalnız görünen pencere hesaplanır (30 sn: 0,63 sn). Kaydırma ve yakınlaştırma bitince 250 ms beklenir, eski istek iptal edilir (ffmpeg öldürülür). Renk viridis, üst frekans 8 kHz ya da tam bant seçilebilir. Pencere 10 dakikadan uzunsa spektrogram istenmez, ekranda nedeni yazar.

**Veri modeli.** Bir ses dosyası = bir yan dosya. Örnek:

```json
{ "format": "veri-etiketleme-audio", "version": 1, "audio": "call01.wav", "duration": 61.2, "scene": "office",
  "regions": [
    { "id": "a1", "lane": "speech", "start": 1.2, "end": 3.4, "label": "Ayşe", "text": "merhaba", "emotion": "neutral",
      "tags": ["laughter"], "source": "manual", "review": "accepted" },
    { "id": "a2", "lane": "event", "start": 5.0, "end": 5.6, "label": "door_slam", "text": "", "emotion": "", "tags": [],
      "source": "auto", "review": "pending", "score": 0.81 } ] }
```

Başka bir aracın aynı adlı JSON'u (`format` alanı yoksa) salt okunur gösterilir, üzerine yazılmaz. Editörün tanımadığı alanlar ve bölgeler olduğu gibi korunur. Kayıt 2B editördeki gibi: son değişiklikten 0,5 sn sonra, dosya değişirken açılmışsa `LABEL_CONFLICT`, geçici dosya + yeniden adlandırma (P8).

**Slot eşlemesi**

| Slot | Nerede tutulur | Dışa aktarma |
|---|---|---|
| Transkripsiyon | `speech` bölgesinin `text` alanı | NeMo manifest (`offset` ile), WebVTT, LS `textarea` |
| Konuşmacı ayırma ve kimliği | `speech` bölgesinin `label` alanı (konuşmacı adı); dosyada toplu yeniden adlandırma/birleştirme | RTTM + UEM, LS `labels` |
| Ses olayı | `event` bölgesi, `label` = olay sınıfı (güçlü etiket) | DCASE TSV (`filename onset offset event_label`), Audacity TXT, LS `labels` |
| Akustik sahne | dosya düzeyinde `scene` | `scenes.tsv` (`filename scene_label`), LS `choices` |
| Tonlama, duygu, paralinguistik | `speech` bölgesinin `emotion` (tek seçim; öneri listesi emotion2vec'in 9 sınıfı) ve `tags` (çoklu: gülme, nefes, öksürük, fısıltı, yükselen tonlama...) | `regions.csv`, LS `choices` |

**Şeritler (P2).** Her etiket kendi satırında çizilir: önce konuşmacılar, sonra olaylar. Çakışan iki konuşmacı ya da konuşma üstüne olay ayrı satırlarda görünür ve ayrı seçilir.

**Klavye (P5, P6).** Boşluk oynat/duraklat, Shift+Boşluk seçili bölgeyi çal, Ctrl+Enter yazı kutusundayken de oynat/duraklat, ←/→ 1 sn (Shift ile 5 sn) atla, 1–9 etiket seç ya da seçili bölgeyi yeniden etiketle, S imleçte böl, Delete sil, Ctrl+Z/Ctrl+Y geri/ileri al, Ctrl+S kaydet, A/D önceki/sonraki dosya. Yakınlaştırma görünür düğmelerle ve Ctrl+tekerlekle yapılır.

**Ön bölütleme ve ön etiketleme (P11).**
- Model gerektirmeyen yol: ffmpeg `silencedetect` (zaten `audio.js` içinde) sesli parçaları `speech` bölgesi olarak önerir.
- Model yolu: mevcut ön etiketleme kancası (HTTP loopback ya da Python stdio) ses sözleşmesiyle kullanılır:
  - `info` yanıtı: `{schemaVersion: 1, modelId, modelVersion, tasks: [...]}`. `tasks`, beş slot adının bir alt kümesidir.
  - `predict` isteği: `{schemaVersion: 1, kind: "audio", audioId, audioPath, durationSec, tasks}`. Görüntüden farklı olarak bayt yerine yol gider: bir saatlik ses base64 ile yaklaşık 150 MB eder, kanca yerel çalışır.
  - Yanıt: `{schemaVersion: 1, modelId, modelVersion, regions: [{lane, start, end, label, text?, emotion?, tags?, score?}], scene?}`.
- Gelen bölgeler `source: auto`, `review: pending` olur ve kesik çizgiyle çizilir. Onaylanmamış bölge dışa aktarımlara girmez; Label Studio'ya `predictions` olarak gider, LS'nin kendi ayrımıyla aynı.
- Bölüm 6.1'deki bulguya göre ASR taslağı ancak WER düşükken zaman kazandırır. Bu yüzden ön etiketleme isteğe bağlıdır ve dosya başına çalışır.

**Bilerek dışarıda kalanlar (1. aşama):**
- Kanalları ayrı çizme ve tek kanal çalma (P7).
- TextGrid ve EAF yazıcıları: yerelde okuyucu yok, doğrulanamaz.
- Kelime düzeyinde zaman damgası.
- Boyutsal duygu (arousal/valence).
- Klasörün tamamında toplu model çalıştırma.
- Uygulamaya gömülü model.

## 9 Aşamalı plan

1. **1. aşama (bu iş):** bölüm 8'in tamamı.
   - Çekirdek ve Node testleri.
   - ffmpeg dalga ve spektrogram.
   - `veri-media` akışı.
   - Editör ekranı, 7 dil.
   - Sessizlikten bölme, ses kancası sözleşmesi, 9 dışa aktarma dosyası.
2. **2. aşama:**
   - Kanal başına çizim ve solo çalma (P7).
   - TextGrid ve EAF (okuyucu paketleri `praatio`, `pympi-ling` için indirme onayı gerekir).
   - Örnek faster-whisper ve pyannote kanca betikleri. Model indirmesi için ayrı onay gerekir; pyannote community-1 kapılıdır.
   - WhisperX ile kelime hizalama.
3. **3. aşama:**
   - Boyutsal duygu.
   - Klasör boyu toplu ön etiketleme.
   - `quality` modülünde iki işaretleyici arasında uyum (DER, olay F1).

## 10 Test planı

Sahte veri yok. Test sesleri ffmpeg ile üretilir: ton, sessizlik ve gürültü içeren, bilinen sınırları olan gerçek dosyalar.

1. **Node birim testleri (`electron/audio-labels.test.js`):**
   - Klasör tarama: alt klasör, doğal sıra, `labeled`.
   - Okuma ve yazma: çakışma, yabancı JSON'u reddetme, bilinmeyen alanları koruma, kimliksiz bölgeye kimlik verme, boş dosya oluşturmama.
   - `checkAudioEdit` sınırları, kanca `info` ve yanıt denetimi, `byteRange`.
   - Her dışa aktarma dosyasının satırları, beklenen metinle birebir karşılaştırılır.
2. **ffmpeg testleri:**
   - Sessizlik + ton dosyasında tepe değerleri, sessiz kısmın sıfır olduğunu ve tonun doğru saniyede başladığını gösterir.
   - Spektrogram geçerli bir PNG döndürür.
   - İptal ffmpeg'i durdurur.
3. **Dış okuyucu:**
   - Dışa aktarılan `labelstudio.json` ve `labelstudio-config.xml` yerel `label_studio_sdk` 2.1.2 ile denetlenir: `LabelInterface.validate_prediction` (annotation ve prediction için; SDK'daki `validate_task` 2.1.2'de argümansız `validate_annotation()` çağırıp hata verdiği için kullanılamadı) ve `Converter` JSON_MIN.
   - Betik, bilerek bozulmuş bir kopyayı yakaladığını da gösterir.
   - RTTM, DCASE ve NeMo için yerelde okuyucu yok (pyannote.core, sed_eval, nemo kurulu değil). Bunlar birim testinde biçim tanımına göre denetlenir ve "dış okuyucuyla doğrulanmadı" diye yazılır.
4. **Uygulamada uçtan uca (CDP):**
   - Üretilmiş WAV/MP3/FLAC/OGG klasörü açılır; bölge çizilir, etiketlenir, yazılır, kaydedilir.
   - Yeniden açınca aynı bölgeler gelir.
   - Oynatma hızı ve imleç ilerlemesi ölçülür; spektrogram çizilir; sessizlikten bölme ve dışa aktarma çalışır.
   - Test kancası (sabit yanıt veren küçük Python betiği, yalnız test için) ön etiketleme yolunu dener.
   - 7 dil 800×560'ta taşmaya bakılır; Arapçada zaman ekseni soldan sağa kalır.
5. **İkinci aşama denetimi:** agy kotası 72 saat kapalı olduğu için Claude'un kodunu bağımsız bir alt ajan denetler. Her bulgu düzeltilmeden önce yeniden üretilir.

### 10.1 Sonuçlar (30 Kasım 2026)

- **Birim testleri:** `npm test` 127/127 geçti (ses çekirdeği 12, ffmpeg ses testleri 11, zaman çizelgesi yardımcıları 6 test dahil; denetimden sonra). İki tip kontrolü (`tsconfig.json`, `tsconfig.node.json`) temiz; `npm run build` başarılı.
- **Derleme uyarısı:** ana JS parçası 461,6 kB'tan 528,6 kB'a çıktı ve Vite'ın 500 kB uyarısını aşıyor (ölçüldü: önceki commit ayrı bir kopyada derlendi). Artışı 7 dildeki yeni ses metinleri getiriyor; uygulama diskten yüklendiği için yalnız uyarı. Dil dosyalarını istenince yüklemek ayrı bir iş.
- **Dış okuyucu:** `scripts/verify-audio-ls.py` 19 kontrolün hepsini geçti; bilerek bozulan dışa aktarıcıyı yakaladı. Ayrıca uygulamanın ekrandan yazdığı `labelstudio.json` ve `labelstudio-config.xml` aynı SDK ile denetlendi: 6 annotation ve 5 prediction sonucu hatasız. RTTM, UEM, NeMo ve DCASE çıktıları biçim tanımına göre birim testli; gerçek okuyucularıyla denenmedi.
- **Uygulamada uçtan uca (CDP, derlenmiş uygulama, üretim CSP'si açık):** beş koşu; ilk üçü test betiğindeki eksikleri ve aşağıdaki spektrogram hatasını buldu, düzeltmelerden sonraki son iki koşu 0 hata. Ölçülenler: 1× oynatmada 1,2 sn duvar saatinde 0,82–1,18 sn ilerleme (ilk başlatma akışı bekleyebiliyor), 2× hızda 1,01 sn'de 1,95 sn; cetvelle 6,000 sn'ye atlama; `veri-media` yanıtı 206; dalga biçiminde ses sütunu 80/84 piksel, sessizlik 1 piksel; çizilen bölge 0,500–2,500 sn; MP3, FLAC ve Ogg Opus çalıyor; başka programın JSON'u bayt bayt aynı kaldı; yeniden açınca 4 bölge ve sahne geri geldi; 7 dilde 800×560'ta taşma ve ham anahtar yok, Arapçada zaman çizelgesi soldan sağa.
- **Uçtan uca denemenin bulduğu hata:** ffmpeg `showspectrumpic` filtresinin `stop` seçeneği 110 ve 220 piksel yükseklikte tonları ~%8 yukarı çiziyordu (440 Hz, 201. satırda; beklenen 210). Ses önce `aresample=2×maxHz` ile yeniden örneklenerek düzeltildi: 64–1024 piksel arası her yükseklikte ±1 satır. Bu hatayı yakalayan birim testi eklendi; eski kodda testin düştüğü denendi.
- **Model kancası:** gerçek bir modelle denenmedi. Uygulamada yalnız sabit yanıt veren bir protokol test betiğiyle (model değil) stdio yolu denendi: bağlanma, ön etiketleme, geçersiz bölgenin atılması, sahnenin dolması.
- **2. aşama, bağımsız denetim:** agy kotası dolu olduğu için denetimi agy değil, kodu yazmayan ayrı bir Claude alt ajanı yaptı (salt okuma; uygulamayı açmadı, kurulum yapmadı). Altı orta/yüksek ve altı düşük bulgu getirdi; her biri yeniden üretildi:
  - Bölge oynatma bölge sonunda durmuyordu, oynatma çizgisi donuyordu (oynarken atlama `seeked` ile çizim döngüsünü kesiyordu).
  - Spektrum bandı değişince kapatılmış görüntü çiziliyor, ekran çöküyordu.
  - Metin yazılırken zaman çizelgesinde başka bölgeye tıklanınca yazılan metin yanlış bölgeye gidiyordu.
  - Ses kısalınca süresi dışında kalan tek bölge bütün kayıtları engelliyordu.
  - Sınırı aşan duygu, sahne, etiket ya da metin bütün kayıtları engelliyordu.
  - Aynı adlı `talk.wav` ve `talk.mp3` RTTM/UEM'de aynı kimliği alıyor; `a/b.wav` ile `a__b.wav` aynı altyazı dosyasına yazılıyordu.
  - Kanca yanıtındaki boşluklu model adı reddediliyordu.
  - Çok satırlı kanca hatasının ayrıntısı gösterilmiyordu.
  
  İlk üç bulgu, düzeltmeler geri alınmış kodla uygulamada koşturuldu ve üçü de görüldü: oynatma 3,62 sn'de hâlâ sürüyordu; metin 5. saniyedeki bölgeye yazıldı; bant değişince yakalanmamış hata çıktı ve ekran gitti. Kalan bulgular Node betikleriyle görüldü. Hepsi düzeltildi, yeni birim testleri ve uçtan uca adımlar eklendi. Düzeltilmiş kodla uçtan uca koşu 0 hata verdi: bölge 2,900'de durdu, metin kendi bölgesinde kaldı, bant değişti, konsolda hata yok. Label Studio okuyucusu yeniden geçti.

  Bilerek değiştirilmeyenler:
  - Kancanın duyurmadığı türde bölge döndürmesi kabul ediliyor; öneriler zaten onay bekliyor.
  - Oynarken görünüm oynatma çizgisini izliyor.
  - Tekerlek, zaman çizelgesi üzerinde yatay kaydırıyor.
  
  Düzeltmesiz koşuda ilk oynatma 1,2 sn'de 0,38 sn ilerledi (eşik 0,4; akışın ilk başlaması). Düzeltmeli koşuda 0,75 sn'ydi; bu ortam gecikmesi, düzeltmelerle ilgisi yok.

## 11 Riskler ve açık sorular

Notlardan çıkan riskler ve cevaplanmamış sorular:

- **Lisans çelişkisi (Audino).** MIT dosyası ile CC BY-NC README'si çelişiyor. Çözülmeden Audino koduna dayanılamaz [41][50].
- **Lisansı belirsiz ağırlıklar.** emotion2vec+ ağırlık lisansı çözülmedi [102][103]. Parakeet ve Canary CC-BY-4.0 (atıf gerekir). pyannote community-1 CC-BY-4.0 ve kapılı (belirteç + koşul kabulü); kapılı erişim çevrimdışı dağıtımı ve kullanıcıya düşen adımları etkiler [86][87][89].
- **Spektrogramın ilk sürümü.** Label Studio'da spektrogramın hangi numaralı sürümle çıktığı iki not arasında doğrulanmadı: biri v1.20 diyor [65], öteki bulamadı [16].
- **Yerel ortam eksikleri.** torch ve model paketleri kurulu değil. Hangi model hangi donanımda çalışır, bu raporda ölçülmedi.
- **Dönem içi makale eksikliği.** PANNs, AST, BEATs, CLAP, Whisper, pyannote makaleleri ve lisansları açılmadı. SED ve ASC için model seçimi bu rapordan yapılamaz.
- **Konuşmacı kimliği.** Kayıt ve gömme eşleştirme modelleri araştırılmadı.
- **Ön etiketlemenin zaman kazancı.** ASR düzeltmenin ancak WER düşükken kazandırdığına dair kanıt zayıf ve üç eşik değerinin hepsi doğrulanmamış [105][106][107][108]. Diarization düzeltme süresi çalışması yok.
- **Taraflılık.** Şikâyet kanıtı Label Studio takipçisine yanlı [bölüm 5]. Ticari araçlar ve Reddit/G2 kaynakları kapalıydı.
- **Doğrulanmamış kaynaklar çok.** Raven, ELAN EAF ayrıntısı, SRT, Express Scribe, Subtitle Edit 5, Praat LongSound, ELAN forum başlıkları ve WER eşik makaleleri yalnız arama özeti veya ikinci el. Kod sabitleri (satır numaraları, bayrak adları) özet araçla okundu, kopyalanmadan önce depodan yeniden okunmalı.
- **Boşluklar listesi.** `audio:playpause` ve adım tuşlarının değerleri, `WaveformRenderer` algoritması, bölge çakışma kuralları, ELAN kısayolları, pitch koruyan hız ve `preservesPitch` varsayılanı (bellekten, doğrulanmadı), ayak pedalı varsayılanları, saatlik dosyada ölçülmüş bellek veya süre değerleri.

## 12 Kaynaklar

Durum: "checked" = notları yazan oturumda sayfa, dosya veya API yanıtı açılıp okundu. "unverified" = yalnız arama özeti, liste kaydı veya ikinci el. Sayfaları okuyan araç özet döndürdü, bu yüzden alıntılar özet kaynaklıdır.

1. Label Studio deposu (README, Apache-2.0): https://github.com/HumanSignal/label-studio (checked)
2. Label Studio son sürüm API'si (1.23.2, 2026-09-29): https://api.github.com/repos/HumanSignal/label-studio/releases/latest (checked)
3. `<Audio>` etiketi belgesi: https://labelstud.io/tags/audio (checked)
4. `Audio/model.js`: https://raw.githubusercontent.com/HumanSignal/label-studio/develop/web/libs/editor/src/tags/object/Audio/model.js (checked)
5. `MediaLoader.ts`: https://raw.githubusercontent.com/HumanSignal/label-studio/develop/web/libs/editor/src/lib/AudioUltra/Media/MediaLoader.ts (checked)
6. `Waveform.ts`: https://raw.githubusercontent.com/HumanSignal/label-studio/develop/web/libs/editor/src/lib/AudioUltra/Waveform.ts (checked)
7. `WebAudioDecoder.ts`: https://raw.githubusercontent.com/HumanSignal/label-studio/develop/web/libs/editor/src/lib/AudioUltra/Media/WebAudioDecoder.ts (checked)
8. `WasmStreamingDecoder.ts`: https://raw.githubusercontent.com/HumanSignal/label-studio/develop/web/libs/editor/src/lib/AudioUltra/Media/WasmStreamingDecoder.ts (checked)
9. `Visualizer.ts`: https://raw.githubusercontent.com/HumanSignal/label-studio/develop/web/libs/editor/src/lib/AudioUltra/Visual/Visualizer.ts (checked)
10. `FFTProcessor.ts`: https://raw.githubusercontent.com/HumanSignal/label-studio/develop/web/libs/editor/src/lib/AudioUltra/Analysis/FFTProcessor.ts (checked)
11. `Regions.ts`: https://raw.githubusercontent.com/HumanSignal/label-studio/develop/web/libs/editor/src/lib/AudioUltra/Regions/Regions.ts (checked)
12. `Audio/view.tsx`: https://raw.githubusercontent.com/HumanSignal/label-studio/develop/web/libs/editor/src/tags/object/Audio/view.tsx (checked)
13. `AudioRegionModel.js`: https://raw.githubusercontent.com/HumanSignal/label-studio/develop/web/libs/editor/src/regions/AudioRegion/AudioRegionModel.js (checked)
14. AudioUltra dizin listesi (contents API): https://api.github.com/repos/HumanSignal/label-studio/contents/web/libs/editor/src/lib/AudioUltra?ref=develop (checked)
15. PR #7740 "FIT-173: Audio spectrograms": https://api.github.com/repos/HumanSignal/label-studio/pulls/7740 (checked)
16. Spektrogram/ses sorun araması (PR #7922, #8116, #7820, sorun #9658, #7267, #8963): https://api.github.com/search/issues?q=repo:HumanSignal/label-studio+spectrogram+audio&per_page=8 (checked, liste kaydı)
17. `<Paragraphs>` belgesi: https://labelstud.io/tags/paragraphs (checked)
18. `<TextArea>` belgesi: https://labelstud.io/tags/textarea (checked)
19. ML backend `api.py`: https://raw.githubusercontent.com/HumanSignal/label-studio-ml-backend/master/label_studio_ml/api.py (checked)
20. ML backend oluşturma kılavuzu: https://labelstud.io/guide/ml_create (checked)
21. `nemo_asr/model.py`: https://raw.githubusercontent.com/HumanSignal/label-studio-ml-backend/master/label_studio_ml/examples/nemo_asr/model.py (checked)
22. ML backend örnek dizini: https://api.github.com/repos/HumanSignal/label-studio-ml-backend/contents/label_studio_ml/examples?ref=master (checked)
23. HumanSignal blogu, 2026-01-23: https://humansignal.com/blog/building-a-better-ui-for-audio-transcription-at-scale/ (checked)
24. Yerel paketle gelen şablonlar, `label_studio/annotation_templates/audio-speech-processing/` (label-studio 1.23.2 kurulumu, diskten okundu): yerel dosya, URL yok (checked)
25. Audacity kılavuzu, etiket içe/dışa aktarma: https://manual.audacityteam.org/man/importing_and_exporting_labels.html (checked)
26. Audacity README: https://raw.githubusercontent.com/audacity/audacity/master/README.md (checked)
27. Audacity depo API'si: https://api.github.com/repos/audacity/audacity (checked)
28. Praat TextGrid dosya biçimleri: https://www.fon.hum.uva.nl/praat/manual/TextGrid_file_formats.html (checked)
29. EAF 3.0 belirtimi (PDF ikili döndü, içerik okunmadı): https://www.mpi.nl/tools/elan/EAF_Annotation_Format_3.0_and_ELAN.pdf (unverified)
30. ELAN indirme sayfası (7.1): https://archive.mpi.nl/tla/elan/download (checked)
31. MPI ELAN sayfası (eski, 2.6.3): https://www.mpi.nl/tools/elan.html (checked, eski)
32. Sonic Visualiser başvuru kılavuzu 4.0: https://www.sonicvisualiser.org/doc/reference/4.0/en/ (checked)
33. Sonic Visualiser ana sayfa (5.2.1, 21 Mart 2025): https://www.sonicvisualiser.org/ (checked)
34. Raven seçim tablosu (Rraven vinyeti): https://cran.r-project.org/web/packages/Rraven/vignettes/Rraven.html (unverified, arama özeti)
35. Aegisub zamanlama belgesi: https://aegisub.org/docs/latest/timing/ (checked)
36. Subtitle Edit depo API'si: https://api.github.com/repos/SubtitleEdit/subtitleedit (checked)
37. Subtitle Edit (Avalonia) ses görselleştirici: https://niksedk.github.io/subtitleedit-avalonia/features/audio-visualizer.html (unverified)
38. oTranscribe README: https://raw.githubusercontent.com/oTranscribe/oTranscribe/master/README.md (checked)
39. Express Scribe, NCH bilgi tabanı (arama özeti): https://www.nch.com.au/scribe/ (unverified; notlarda tam URL verilmedi, adres bu raporda tahmindir)
40. Audino depo API'si: https://api.github.com/repos/midas-research/audino (checked)
41. Audino depo sayfası: https://github.com/midas-research/audino (checked)
42. Encord ses belgesi: https://docs.encord.com/platform-documentation/Annotate/annotate-label-editor/annotate-audio (checked)
43. Labelbox ses editörü: https://docs.labelbox.com/docs/audio-editor (checked)
44. SuperAnnotate (404): https://docs.superannotate.com/docs/audio-editor (checked, 404)
45. wavesurfer.js depo API'si (BSD-3-Clause): https://api.github.com/repos/katspaugh/wavesurfer.js (checked)
46. peaks.js depo API'si (LGPL-3.0): https://api.github.com/repos/bbc/peaks.js (checked)
47. peaks.js README: https://raw.githubusercontent.com/bbc/peaks.js/master/README.md (checked)
48. Praat README: https://raw.githubusercontent.com/praat/praat/master/README.md (checked)
49. Sonic Visualiser `COPYING`: https://raw.githubusercontent.com/sonic-visualiser/sonic-visualiser/master/COPYING (checked)
50. Audino `LICENSE`: https://raw.githubusercontent.com/midas-research/audino/master/LICENSE (checked)
51. wavesurfer belgeleri: https://wavesurfer.xyz/docs/ (checked, v7/v8 tutarsız)
52. wavesurfer performans belgesi: https://wavesurfer.xyz/docs/performance/ (checked)
53. audiowaveform `DataFormat.md`: https://raw.githubusercontent.com/bbc/audiowaveform/master/doc/DataFormat.md (checked)
54. Label Studio sorun #3924: https://github.com/HumanSignal/label-studio/issues/3924 (checked)
55. Label Studio sorun #3010: https://github.com/HumanSignal/label-studio/issues/3010 (checked)
56. Label Studio sorun #699: https://github.com/HumanSignal/label-studio/issues/699 (checked)
57. Label Studio sorun #9658: https://github.com/HumanSignal/label-studio/issues/9658 (checked)
58. Label Studio sorun #10061: https://github.com/HumanSignal/label-studio/issues/10061 (checked)
59. Label Studio sorun #325: https://github.com/HumanSignal/label-studio/issues/325 (checked)
60. Label Studio sorun #9103: https://github.com/HumanSignal/label-studio/issues/9103 (checked)
61. Çok kanallı/stereo sorun araması (#8576, #5343, #6513, #4736): https://api.github.com/search/issues?q=repo:HumanSignal/label-studio+audio+multichannel+OR+stereo+is:issue&per_page=20 (checked, yalnız liste kayıtları)
62. Praat LongSound: https://www.fon.hum.uva.nl/praat/manual/LongSound.html (unverified)
63. ELAN çökme forumu: https://archive.mpi.nl/forums/t/v6-3-frequent-crashing-on-windows/3490 (unverified)
64. ELAN TLA başlığı: https://tla.mpi.nl/topic/bug-elan-freezes-crashes/ (unverified)
65. Label Studio sorun #384 (spektrogram): https://github.com/HumanSignal/label-studio/issues/384 (checked)
66. Dalga biçimi sorun listesi (#7235, #7267): https://api.github.com/search/issues?q=repo:HumanSignal/label-studio+audio+waveform+is:issue&per_page=40&sort=comments&order=desc (checked, liste kaydı)
67. Label Studio sorun #9697: https://github.com/HumanSignal/label-studio/issues/9697 (checked)
68. Label Studio sorun #3543: https://github.com/HumanSignal/label-studio/issues/3543 (checked)
69. Label Studio sorun #4587: https://github.com/HumanSignal/label-studio/issues/4587 (checked)
70. Label Studio sorun #6061: https://github.com/HumanSignal/label-studio/issues/6061 (checked)
71. Audino sorun #129 (RTTM): https://github.com/midas-research/audino/issues/129 (checked)
72. Audacity forumu, çoklu etiket izi: https://forum.audacityteam.org/t/multiple-label-tracks-export/137608 (unverified)
73. Rodd ve ark. 2021 (POnSS): https://pure.mpg.de/pubman/item/item_3240668_6/component/file_3318713/Rodd_etal_2021_A%20tool%20for%20efficient%20and%20accurate%20segmentation%20of%20speech%20data.pdf (unverified, arama özeti; dönem dışı)
74. LDC Quick Transcription belgesi: https://Catalog.ldc.upenn.edu/docs/LDC2013T08/TranscriptionMethods.pdf (unverified)
75. LREC 2024 ana kitap makalesi: https://aclanthology.org/2024.lrec-main.582.pdf (unverified, arama özeti)
76. VideoHelp Subtitle Edit başlığı: https://forum.videohelp.com/threads/416396-waveform-problem-in-Subtitle-Edit (unverified)
77. Label Studio sorun #7809: https://github.com/HumanSignal/label-studio/issues/7809 (checked)
78. Son açılan ses sorunları listesi (#9934): https://api.github.com/search/issues?q=repo:HumanSignal/label-studio+audio+(spectrogram+OR+%22long+audio%22+OR+speed+OR+memory+OR+AudioUltra)+is:issue&per_page=40&sort=created&order=desc (checked, liste kaydı; anlamı doğrulanmadı)
79. waveform-playlist, ses yükleme kılavuzu: https://naomiaro.github.io/waveform-playlist/docs/guides/loading-audio (unverified)
80. ELAN kılavuzu: https://www.mpi.nl/corpus/html/elan/ch01.html (unverified)
81. oTranscribe sitesi: https://otranscribe.com/ (checked)
82. Fearless Steps, Interspeech 2019: https://www.isca-archive.org/interspeech_2019/fallgren19_interspeech.html (unverified)
83. Hugging Face openai/whisper-large-v3-turbo: https://huggingface.co/openai/whisper-large-v3-turbo (checked)
84. faster-whisper: https://github.com/SYSTRAN/faster-whisper (checked)
85. WhisperX: https://github.com/m-bain/whisperX (checked)
86. nvidia/parakeet-tdt-0.6b-v3: https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3 (checked)
87. nvidia/canary-1b-v2: https://huggingface.co/nvidia/canary-1b-v2 (checked)
88. Label Studio dışa aktarma kılavuzu: https://labelstud.io/guide/export#JSON (checked)
89. pyannote/speaker-diarization-community-1: https://huggingface.co/pyannote/speaker-diarization-community-1 (checked)
90. nvidia/diar_streaming_sortformer_4spk-v2: https://huggingface.co/nvidia/diar_streaming_sortformer_4spk-v2 (checked)
91. dscore: https://github.com/nryant/dscore (checked)
92. pyannote.metrics başvurusu: https://pyannote.github.io/pyannote-metrics/reference.html (checked)
93. pyannote.metrics GitHub: https://github.com/pyannote/pyannote-metrics (checked)
94. DCASE 2024 görev 4: https://dcase.community/challenge2024/task-sound-event-detection-with-heterogeneous-training-dataset-and-potentially-missing-labels (checked)
95. sed_eval belgeleri: https://tut-arg.github.io/sed_eval/ (checked)
96. sed_eval io sayfası: https://tut-arg.github.io/sed_eval/io.html (checked)
97. sed_scores_eval: https://github.com/fgnt/sed_scores_eval (checked)
98. DCASE 2025: https://dcase.community/challenge2025/ (checked)
99. DCASE 2026: https://dcase.community/challenge2026/ (checked)
100. DCASE 2026 görev listesi: https://dcase.community/articles/challenge-tasks-for-dcase2026 (checked)
101. DCASE 2025 görev 1: https://dcase.community/challenge2025/task-low-complexity-acoustic-scene-classification-with-device-information (checked)
102. emotion2vec: https://github.com/ddlBoJack/emotion2vec (checked)
103. emotion2vec_plus_large (HF): https://huggingface.co/emotion2vec/emotion2vec_plus_large (checked)
104. arXiv 2509.09791 (MSP-Podcast uyum, arama özeti): https://arxiv.org/html/2509.09791v1 (unverified)
105. Gorisch ve Schmidt, LREC-COLING 2024: https://aclanthology.org/2024.lrec-main.582 (checked)
106. CMU, ASR eşiği: https://www.cs.cmu.edu/~fmetze/interACT/Publications_files/publications/asr_threshold_w4a.pdf (unverified)
107. TRITON 2021: https://preview.aclanthology.org/moar-dois/2021.triton-1.23.pdf (unverified)
108. Althingi, arXiv 1807.11893: https://arxiv.org/pdf/1807.11893 (unverified)
109. NeMo ASR veri kümeleri: https://docs.nvidia.com/nemo-framework/user-guide/latest/nemotoolkit/asr/datasets.html (checked)
110. W3C WebVTT: https://www.w3.org/TR/webvtt1/ (checked)
111. Label Studio `audio_regions` şablonu: https://labelstud.io/templates/audio_regions (checked)
