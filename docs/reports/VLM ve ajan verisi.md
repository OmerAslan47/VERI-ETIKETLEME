# VLM ve ajan verisi: güncel araçlar, biçimler ve önerilen mimari

Bu rapor `text-multimodal` modülündeki `vlm-agent` yuvası için hazırlandı. Görsel-dil modelleri (VLM) ve arayüz/araç kullanan ajanlar için veri üretim ve inceleme araçlarını, dosya biçimlerini, kullanıcı sorunlarını ve VERI-ETIKETLEME masaüstü uygulamasına uygun mimariyi özetler.

Kaynak disiplini: 2 Aralık 2026 itibarıyla açılıp okunan sayfalar ve yerel `label-studio` 1.23.2 kurulum dosyaları "doğrulandı" olarak işaretlendi. Yalnızca arama özetiyle görülen veya açıldığında 404 dönen belgeler açıkça "doğrulanmadı (arama özeti)" diye ayrıldı.

## 1 Amaç

- **Hedef modül ve yuva:** `text-multimodal` modülündeki `vlm-agent` yuvası (şu an boş, gerçek ekranı yok; diğer yuvalar olan `nlp`, `time-series`, `preference` bu çalışmanın dışında kalır).
- **Kapsanan veri türleri:** Görüntü açıklaması (caption), görsel soru-cevap (VQA), çok turlu görüntü-metin sohbeti, metne bağlı görsel konumlandırma (referring expression + kutu/nokta), GUI-ajan yörüngeleri (adım başına ekran görüntüsü + eylem) ve araç çağrısı (tool-calling) yörüngeleri.
- **1. aşama hedefi (yerel masaüstü uygulaması):** Harici sunucu, veritabanı veya gömülü model olmadan iki çekirdek iş akışı sunmak:
  1. **Görüntü + sohbet + görsel konumlandırma editörü:** Bir görüntü klasöründe her görüntü için açıklama, çok turlu sohbet ve metin parçalarına bağlı 2B kutu/nokta çizme ve düzenleme.
  2. **Ajan yörüngesi inceleyici (trajectory reviewer):** Kaydedilmiş adım dizilerini (ekran görüntüsü + tıklama/yazma/kısayol veya araç çağrısı) adım adım gösterme, tıklama/kutu eylemini ekran görüntüsünün üstüne çizme, her adımı doğru/hatalı işaretleme ve hatalı eylem/koordinat/argümanı yerinde düzeltme.
- **Standart dışa aktarma:** LLaVA JSON, ShareGPT (çok kipli), OpenAI chat JSONL (`image_url` ve `tool_calls`), Qwen2.5-VL / Qwen3-VL grounding JSON, Florence-2 `<loc_>` ve OS-Atlas/GUI yörünge JSON çıktıları üretmek.

## 2 Güncel programlar

Açık kaynak araçların lisansları doğrudan depolarındaki `LICENSE` dosyalarından, son sürümler ise GitHub `releases` veya depo sayfalarından doğrulandı. Ticari araçların belge sayfaları doğrudan açılamadığı (404) veya yalnız arama özetinden okunduğu için satırlarında belirtildi.

| Program | Tür | Lisans (`LICENSE` dosyası) | Son sürüm ve tarih | VLM ve ajan verisi desteği | Arşiv / ölü durumu |
|---|---|---|---|---|---|
| Label Studio (`HumanSignal/label-studio`) [1][2] | Açık kaynak | Apache-2.0 | `1.23.2` (2026-09-29; `nightly` 2026-12-02) | Topluluk sürümünde `<Image>`, `<Rectangle>`, `<TextArea perRegion>`, `<Paragraphs>` ve `<Ranker>` ile caption, VQA, OCR/grounding ve diyalog. `<Chat>` etiketi ve 5 sohbet şablonu yalnız Enterprise/Starter Cloud [22][31] | Etkin |
| Argilla (`argilla-io/argilla`) [3][4] | Açık kaynak | Apache-2.0 | `v2.8.0` (2025-03-11) | `rg.Record` ile alanlar (`fields`), sorular, `responses` ve `suggestions`; çok kipli görüntü (`ImageField`) ve sohbet (`ChatField`) alanları (alan belge sayfası 404, arama özeti) [23][24] | Arşivli değil; 20 aydır yeni sürüm yok (yavaşlamış) |
| FiftyOne (`voxel51/fiftyone`) [5][6] | Açık kaynak | Apache-2.0 | `v1.22.1` (2026-09-29) | Büyük görüntü veri setlerinde gömme/benzerlik arama, açıklama, 2B kutu inceleme ve dış etiketleyicilere aktarma; yerel sohbet veya adım adım ajan yörüngesi düzenleyicisi değil (arama özeti) | Etkin |
| Langfuse (`langfuse/langfuse`) [7][8] | Açık kaynak | MIT (çekirdek; `ee/` dizini `ee/LICENSE` altında) | `v4.92.0` (2026-12-02) | Ajan izi (trace), çok adımlı araç çağrıları, çok kipli medya ekleri ve insan puanlama kuyrukları; GUI koordinat/kutu çizimi yok | Çok etkin |
| Inspect AI (`UKGovernmentBEIS/inspect_ai`) [9][10] | Açık kaynak | MIT | `0.3.294` (2026-12-01) | Ajan ve çok kipli model değerlendirme çatısı; yerleşik günlük/yörünge görüntüleyici (mesajlar, araç çağrıları, skorlar); temel odak değerlendirme, ham veri etiketleme değil (arama özeti) | Çok etkin |
| ATIF Trajectory Viewer (`Slimshilin/ATIF-trajectory-viewer`) [11][12] | Açık kaynak | Apache-2.0 | Sürüm etiketi yok (repo etkin) | Yalnız tarayıcıda çalışan React + Vite ajan yörüngesi görüntüleyici ve hata sınıflandırma aracı (ATIF / Harbor biçimleri); görüntü üstünde 2B kutu çizimi yok | Arşivli değil; erken aşama demo |
| GUI Dataset Collector (`harpreetsahota204/gui_dataset_creator`) [13][14] | Açık kaynak | Apache-2.0 | Sürüm etiketi yok | Masaüstü ekran etkileşimlerini yakalama, kutu ve tıklama noktası işaretleme, COCO biçiminde dışa aktarma | Arşivli değil; küçük topluluk aracı |
| Labelbox (Multimodal Chat Evaluation) [25] | Ticari | Kapalı kaynak | Sürüm açıklanmıyor | Canlı (en çok 10 modelle) ve çevrimdışı çok kipli sohbet editörü; görüntü/video/ses/PDF ekleri, yanıt sıralama, adım adım mantık (step reasoning) işaretleme ve yeniden yazma (doğrulanmadı: arama özeti, belge 404) | Etkin |
| Encord (Multimodal) | Ticari | Kapalı kaynak | Sürüm açıklanmıyor | Belge, görüntü, ses ve metni tek görevde birleştirme; kutu + metin bağlama ve GPT-4o/Gemini ile ön etiketleme (doğrulanmadı: arama özeti) | Etkin |
| SuperAnnotate (Multimodal Editor) | Ticari | Kapalı kaynak | Sürüm açıklanmıyor | Sürükle-bırak arayüz kurucu + gömülü Python olay betiğiyle sohbet, RLHF ve ajan verisi formları; JSONL toplu yükleme (doğrulanmadı: arama özeti) | Etkin |

**Lisans özeti:** Açık kaynak 7 aracın tamamı izinli lisanslıdır (Apache-2.0 veya MIT çekirdek). Hiçbirinin kodu kopyalanmayacak; yalnızca veri modeli ve akış dersleri alınacaktır.

## 3 Mimari

Bu bölümde alanın önde gelen iki açık kaynak aracı olan **Label Studio** ve **Argilla** incelendi.

### 3.1 Label Studio

**Bileşenler ve depolama düzeni.** Label Studio, Django tabanlı sunucu (`label_studio/tasks/models.py`) ve React/MobX ön yüzünden oluşur. Görevler (`Task.data`), insan etiketleri (`Annotation.result`) ve model tahminleri (`Prediction.result`) veritabanında (varsayılan SQLite, üretimde PostgreSQL) JSON alanı olarak saklanır [31]. Görseller yerel disk klasöründen (`/data/local-files/...`) veya bulut depolamadan (S3/GCS/Azure) URL ile okunur; etiket dosyası görüntünün yanında durmaz.

**Veri modeli ve gerçek JSON örneği.** Label Studio'da her etiketleme arayüzü XML şablonuyla tanımlanır. Önemli bulgu: 1.23.2 sürümündeki beş `<Chat>` şablonunun tamamı (`chat_eval`, `chat_llm_eval`, `chat_red_team`, `chat_rlhf`, `chatbot`) `type: enterprise` işaretlidir ve `<Chat>` etiketi yalnız Enterprise ile Starter Cloud kullanıcılarına açıktır [22][31]. Açık kaynak topluluk sürümünde VLM ve sohbet işleri `<Image>`, `<RectangleLabels>`, `<TextArea perRegion="true">` ve `<Paragraphs layout="dialogue">` bileşenleriyle kurulur [31].

Bölgeye bağlı metin (görsel konumlandırma) ve tüm görüntü açıklaması için aynı `id` (`"box1"`) paylaşımı kullanılır. Aşağıdaki JSON, yerel kurulu `label_studio_sdk` 2.1.2 `LabelInterface.validate_prediction` ile doğrulandı (`valid: True`) [31]:

```json
{
  "result": [
    {
      "id": "box1",
      "from_name": "label",
      "to_name": "image",
      "type": "rectanglelabels",
      "original_width": 1280,
      "original_height": 720,
      "image_rotation": 0,
      "value": {
        "x": 10.0,
        "y": 20.0,
        "width": 15.0,
        "height": 8.0,
        "rotation": 0,
        "rectanglelabels": ["Button"]
      }
    },
    {
      "id": "box1",
      "from_name": "ref",
      "to_name": "image",
      "type": "textarea",
      "original_width": 1280,
      "original_height": 720,
      "image_rotation": 0,
      "value": {
        "x": 10.0,
        "y": 20.0,
        "width": 15.0,
        "height": 8.0,
        "rotation": 0,
        "text": ["Sağ üstteki Kaydet düğmesi"]
      }
    },
    {
      "id": "cap1",
      "from_name": "caption",
      "to_name": "image",
      "type": "textarea",
      "value": {
        "text": ["Ayarlar penceresi ve sağ üstte yeşil Kaydet düğmesi."]
      }
    }
  ]
}
```

Dikkat çekici tasarım ayrıntısı: Label Studio 2B kutuları **0–100 yüzde** olarak saklar (`x`, `y`, `width`, `height`) ve `original_width`/`original_height` alanlarını her sonuç satırında tekrarlar. Bu alanlar içe aktarmada eksik kalırsa veya görüntü yeniden ölçeklenirse kutular kayar [28].

**Arayüz akışı ve kısayollar.** Etiketleyici görev kuyruğunda görev açar, sol/orta alanda görseli veya sohbeti görür, sağ bölmede bölge listesi ve `perRegion` metin/seçim denetimlerini doldurur. `<Chat>` şablonunda `visibleWhen="region-selected" whenRole="assistant"` ile seçilen mesaja göre değerlendirme alanları açılır; ancak içe aktarılan görev mesajları doğrudan düzenlenemez (`Annotators cannot edit messages from the imported task data`) [22]. Etiket seçiminde `1`–`9`, gönderimde `Ctrl+Enter`, silmede `Backspace/Delete` kullanılır (kısayol tam listesi doğrudan doğrulanmadı).

**Büyük girdiler.** Görseller tarayıcıya tek tek URL ile gelir; büyük çözünürlüklü görüntülerde kenar kırpma ve görünen boyut üzerinden koordinat hesaplama hataları raporlanmıştır [28]. Çok sayfalı veya çok görselli görevlerde tek bir görev JSON'ı şişer ve her sayfaya ayrı metin bağlamak zorlaşır [27][28].

**ML yardım kancası.** İki ayrı mekanizma vardır: (1) Enterprise `<Chat>` etiketinde doğrudan `llm="<provider>/<model>"` (ör. `openai/gpt-5`) özniteliğiyle kurumsal API anahtarı üzerinden canlı yanıt üretme [22]; (2) Açık kaynakta ayrı bir HTTP sunucusu olan `label-studio-ml-backend` (`POST /predict` → `{"results": [...]}` ve `Prediction` tablosu) [31].

### 3.2 Argilla

**Bileşenler ve depolama düzeni.** Argilla v2, FastAPI sunucusu, ilişkisel veritabanı (PostgreSQL/SQLite), arama dizini (Elasticsearch/OpenSearch) ve Vue ön yüzünden oluşur (sunucu yığını mimari özetinden ve GitHub sorunlarından doğrulandı) [24][29]. Kullanıcılar veri setlerini Python SDK (`argilla`) ile oluşturur, kayıtları `Dataset.records.log` ile sunucuya gönderir [24]. Etiketler dosya yanında değil sunucu veritabanında tutulur; Hugging Face Hub'a (`to_hub()`) veya diske SDK ile aktarılır.

**Veri modeli ve gerçek kayıt/yanıt yapısı.** Argilla'da her öğe bir `rg.Record` nesnesidir. Bir kayıt beş parçadan oluşur: `fields` (kullanıcıya gösterilen metin/görüntü/sohbet), `metadata` (filtreleme etiketleri), `vectors` (anlamsal arama vektörleri), `suggestions` (model ön etiketleri: `score`, `agent`) ve `responses` (insan yanıtları: `user_id`, soru adına göre değerler) [24]. `docs.argilla.io/latest/how_to_guides/record/` sayfasındaki resmi SDK modeli [24] ve arama özetinden derlenen çok kipli kayıt JSON gösterimi (sunucu JSON serileştirmesi doğrudan API sayfasından doğrulanmadı, `rg.Record` alan adları doğrulandı):

```json
{
  "external_id": "vlm_0042",
  "fields": {
    "image": "https://example.com/screen_042.png",
    "conversation": [
      { "role": "user", "content": "Ayarlar düğmesini bul ve ne yaptığını açıkla." },
      { "role": "assistant", "content": "Sağ üst köşedeki dişli simgesi ayarlar menüsünü açar." }
    ]
  },
  "metadata": { "domain": "desktop", "step": 2 },
  "suggestions": [
    { "question_name": "step_ok", "value": "correct", "score": 0.91, "agent": "judge-v1" }
  ],
  "responses": [
    { "question_name": "step_ok", "value": "incorrect", "user_id": "u_01" },
    { "question_name": "corrected_answer", "value": "Dişli simgesi sol alt köşededir.", "user_id": "u_01" }
  ]
}
```

Not: Argilla `ImageField` görüntüleri gösterir ancak üzerinde 2B kutu veya tıklama noktası çizme aracı yoktur; görsel konumlandırma (grounding) ve GUI tıklama düzeltme işlerini tek başına karşılamaz.

**Arayüz akışı ve kısayollar.** Etiketleyici kayıtları tek tek (Focus) veya toplu (Bulk) görünümde açar; solda `fields` (görüntü, sohbet), sağda `questions` (radyo, çoklu seçim, puanlama, serbest metin, sıralama) bulunur [24]. `Suggestion` değerleri formda ön doldurulmuş gelir; kullanıcı onaylar veya değiştirir. Kısayol listesi doğrudan belge sayfasından doğrulanmadı.

**Büyük girdiler.** Görseller URL veya yerel/PIL girdisi olarak `records.log` ile gönderilir. Yükleme öncesi yeniden boyutlandırma eksikliği sorun olarak açılmıştır (#5829) [29]. `vectors` ile benzerlik araması yapılabilmesi büyük metin/sohbet havuzlarında filtrelemeyi hızlandırır [24].

**ML yardım kancası.** Argilla canlı model çağıran bir ön etiketleme protokolü dayatmaz; bunun yerine çevrimdışı Python betikleri modeli çalıştırıp sonuçları `rg.Suggestion(question_name, value, score, agent)` olarak kayıtlara yazar (`records.log`) ve sunucu olaylarını dış sistemlere webhook ile bildirir [24].

## 4 Kullanıcı sorunları ve çözümleri

Aşağıdaki 15 sorun, GitHub sorun arama sayfalarından [27][28][29][30] doğrudan alınan gerçek kayıtlardır. Bütçe sınırı nedeniyle her kaydın yalnız liste bilgisi (numara, durum, tarih, başlık) doğrulandı; yorum gövdeleri açılmadı.

| # | Sorun | Araç ve kanıt | VERI-ETIKETLEME nasıl önler? |
|---|---|---|---|
| 1 | Sohbet/metin alanında Markdown düzenleme desteği yok | Label Studio [#9207](https://github.com/HumanSignal/label-studio/issues/9207) (2026-01-19, açık) | Metin ve sohbet mesajları ham metin olarak düzenlenir, isteğe bağlı güvenli önizleme (HTML çalıştırmadan) ayrı düğmeyle açılır |
| 2 | Çok kipli görevlerde farklı medya türlerini aynı ekranda birleştirmek bozuluyor veya eksik | Label Studio [#8145](https://github.com/HumanSignal/label-studio/issues/8145) (2025-08-13, açık) ve [#7326](https://github.com/HumanSignal/label-studio/issues/7326) (2025-04-03, kapalı) | XML şablon motoru yerine VLM ve yörünge için özel, sabit ve testli ekran düzeni kullanılır |
| 3 | Bölgeye bağlı metin (`<TextArea perRegion="true">`) etkileşimli akışta sorun çıkarıyor | Label Studio [#7748](https://github.com/HumanSignal/label-studio/issues/7748) (2025-06-12, açık) | Kutu ile metin bağı veri modelinde doğrudan `boxId` referansıyla kurulur; kutu seçilince bağlı metin parçası hemen vurgulanır ve düzenlenir |
| 4 | JSON içe aktarmada kutular kayıyor, `original_width`/`original_height` eksik kalıyor | Label Studio [#8436](https://github.com/HumanSignal/label-studio/issues/8436) (2025-09-15, açık) ve [#8396](https://github.com/HumanSignal/label-studio/issues/8396) (2025-09-10, kapalı) | Görüntü boyutu ana süreçte her zaman dosyadan (EXIF yönüyle) okunur ve yan JSON'a `width`/`height` zorunlu yazılır; tüm iç koordinatlar gerçek pikseldedir |
| 5 | Büyük görüntülerde kenar kırpılıyor ve koordinatlar ekrandaki boyuttan hesaplanıyor | Label Studio [#7379](https://github.com/HumanSignal/label-studio/issues/7379) (2025-04-15, kapalı) | `image-2d`'deki gibi görüntü tam çözünürlükte açılır, yakınlaştırma/kaydırma yalnız çizim dönüşümüdür; koordinatlar her zaman ham görüntü pikseline çevrilir |
| 6 | Görüntü kenarındaki kutular 0 koordinatına oturamıyor | Label Studio [#7916](https://github.com/HumanSignal/label-studio/issues/7916) (2025-07-04, açık) | Koordinat kırpma `[0, width]` ve `[0, height]` kapalı aralığında yapılır; 0 ve tam kenar pikseli birim testle garanti edilir |
| 7 | ML backend yanıt biçimi belirsiz; çoklu ön etiketlerin yalnız biri görünüyor | Label Studio [#8012](https://github.com/HumanSignal/label-studio/issues/8012) (2025-07-19, kapalı) ve [#7630](https://github.com/HumanSignal/label-studio/issues/7630) (2025-05-27, açık) | Mevcut `prelabel.js` sözleşmesi (`schemaVersion: 1`, `GET /info` + `POST /predict`) sıkı doğrulanır; geçersiz öneriler sessizce düşmek yerine sayısıyla raporlanır |
| 8 | Çok görselli/çok sayfalı görevlerde her görüntüye ayrı metin ve etiket bağlamak zor | Label Studio [#8947](https://github.com/HumanSignal/label-studio/issues/8947) (2025-12-04, açık) ve [#7245](https://github.com/HumanSignal/label-studio/issues/7245) (2025-03-18, açık) | Yörünge kipinde her adım kendi `image` yolunu, kutularını ve eylemini taşır; çok görselli sohbetlerde mesaj başına görsel referansı desteklenir |
| 9 | Bölge başına birden çok zorunlu seçim alanı (`required` + `perRegion`) çalışmıyor | Label Studio [#6562](https://github.com/HumanSignal/label-studio/issues/6562) (2024-10-27, açık) | Her yörünge adımı sabit ve bağımsız alanlar taşır (`verdict`, `errorType`, `correctedAction`, `note`); şablon çakışması olmaz |
| 10 | Büyük görselleri sunucuya göndermeden önce küçültme gerekiyor (şişen yük) | Argilla [#5829](https://github.com/argilla-io/argilla/issues/5829) (2025-05-05, kapalı) | Görüntüler diske kopyalanmaz ve base64 gömülmez; ana süreç dosya yolunu tutar ve ekrana yalnız açık görüntüyü verir |
| 11 | Sohbet alanında metin parçası işaretleme (`SpanQuestion in ChatField`) yok | Argilla [#5809](https://github.com/argilla-io/argilla/issues/5809) (2025-02-13, kapalı) | Sohbet mesajı içindeki `[ref:b1]` bağları veya seçilen ifade doğrudan görüntüdeki kutuya (`boxId`) bağlanır |
| 12 | Güvenilmeyen metin/şablon alanları ham HTML ile çizilince Stored XSS oluşuyor | Argilla [#5877](https://github.com/argilla-io/argilla/issues/5877) ve [#5876](https://github.com/argilla-io/argilla/issues/5876) (2026-10-10, açık) | React'te `dangerouslySetInnerHTML` ve ham `iframe srcdoc` yasaklanır; tüm ajan çıktıları ve sohbet metinleri düz metin olarak çizilir, üretim CSP'si korunur |
| 13 | Docker/Elasticsearch bağımlılığı yerel kurulumu kırıyor | Argilla [#5846](https://github.com/argilla-io/argilla/issues/5846) (2025-10-25, kapalı) ve [#5760](https://github.com/argilla-io/argilla/issues/5760) (2024-12-17, kapalı) | Sıfır dış servis: Electron ana süreci doğrudan yerel klasördeki dosyaları ve yan JSON'ları okur/yazar |
| 14 | Çok adımlı medya eklerinde aynı görsel baytları tekrar kopyalanıyor ve tek tek yükleniyor | Langfuse [#20807](https://github.com/langfuse/langfuse/issues/20807) (2026-11-24, açık) ve [#20471](https://github.com/langfuse/langfuse/issues/20471) (2026-11-19, açık) | Yörünge JSON'ı görsel baytı değil göreli dosya yolu tutar; arayüz yalnız o an seçili adımın ekran görüntüsünü okur |
| 15 | Uzun ajan izlerinde ilk hatanın hangi adımda başladığını bulmak ve yardımcı çağrıları ayırmak zor | Langfuse [#21023](https://github.com/langfuse/langfuse/issues/21023) (2026-11-27, açık) ve [#19941](https://github.com/langfuse/langfuse/issues/19941) (2026-11-09, kapalı) | Adım şeridinde her adımın `verdict` rengi (doğru/hatalı/beklemede) ve "ilk hatalı adıma atla" filtresi bulunur; araç çağrısı ile gözlem (tool result) ayrı bloklarda gösterilir |

## 5 Biçimler

Aşağıdaki altı biçim ailesi VLM eğitimi ve GUI-ajan incelemesinde standarttır. Her biçim için kesin alanlar ve en küçük geçerli örnek verildi.

### 5.1 LLaVA JSON

**Kaynak:** `haotian-liu/LLaVA` yükleyicisi `llava/train/train.py` (`LazySupervisedDataset` ve `preprocess_multimodal`) [15].

**Kesin alanlar:** Kök bir JSON dizisidir. Her öğede `id` (dize), `image` (göreli dosya adı; `image_folder` ile birleştirilir, isteğe bağlı), `conversations` (`from`: `"human"` | `"gpt"`, `value`: dize) bulunur. İlk insan mesajında `<image>` belirteci (`DEFAULT_IMAGE_TOKEN`) yer alır; yükleyici bunu satır başına (`"<image>\n..."`) taşır [15].

```json
[
  {
    "id": "img_0001",
    "image": "screen_001.png",
    "conversations": [
      { "from": "human", "value": "<image>\nBu ekranda aktif sekme hangisidir?" },
      { "from": "gpt", "value": "Ayarlar sekmesi aktiftir." }
    ]
  }
]
```

### 5.2 ShareGPT (Çok Kipli ve Araç Çağrılı)

**Kaynak:** `hiyouga/LLaMA-Factory` `data/README.md` [16].

**Kesin alanlar:** `conversations` dizisi (`from` / `value`; roller: `human`, `gpt`, `function_call`, `observation`, `system`), görsel listesi için `images` dizisi (sıra, metindeki `<image>` belirteç sayısıyla birebir eşleşir), isteğe bağlı `system` ve `tools` (JSON dizesi veya nesne) sütunları. Tek sıralarda `human`/`observation`, çift sıralarda `gpt`/`function_call` yer alır [16].

```json
[
  {
    "conversations": [
      { "from": "human", "value": "<image>\nKaydet düğmesine tıkla." },
      { "from": "function_call", "value": "{\"name\": \"click\", \"arguments\": {\"x\": 840, \"y\": 120}}" },
      { "from": "observation", "value": "{\"status\": \"ok\"}" },
      { "from": "gpt", "value": "Kaydet düğmesine tıklandı." }
    ],
    "images": ["step_01.png"],
    "tools": "[{\"name\": \"click\", \"parameters\": {\"type\": \"object\"}}]"
  }
]
```

### 5.3 OpenAI Chat JSONL (`image_url` ve `tool_calls`)

**Kaynak:** `image_url` ve `.jsonl` satır yapısı OpenAI Cookbook `Vision_Fine_tuning_on_GPT4o_for_Visual_Question_Answering.ipynb` dosyasından doğrulandı [17]; `tool_calls` ve `tools` alanları Chat Completions / fine-tuning arama özetinden alındı (doğrulanmadı).

**Kesin alanlar:** Her satır bağımsız bir JSON nesnesidir: `messages` dizisi (`role`: `"system"` | `"user"` | `"assistant"` | `"tool"`, `content`: dize veya `{"type": "text", "text": ...}` / `{"type": "image_url", "image_url": {"url": "https://... veya data:image/jpeg;base64,..."}}` parçaları). Araç çağrısında `assistant` mesajı `tool_calls` (`id`, `type: "function"`, `function: { name, arguments }`) içerir; yanıt `role: "tool"`, `tool_call_id` ve `content` taşır; üst düzey `tools` dizisi şemayı tanımlar.

```json
{"messages":[{"role":"system","content":"Ekrandaki görevi araç çağrısıyla tamamla."},{"role":"user","content":[{"type":"text","text":"Kaydet düğmesine tıkla."},{"type":"image_url","image_url":{"url":"data:image/png;base64,<encoded>"}}]},{"role":"assistant","tool_calls":[{"id":"call_1","type":"function","function":{"name":"click","arguments":"{\"x\":840,\"y\":120}"}}]},{"role":"tool","tool_call_id":"call_1","content":"{\"ok\":true}"},{"role":"assistant","content":"Kaydedildi."}],"tools":[{"type":"function","function":{"name":"click","description":"Verilen noktaya tıklar","parameters":{"type":"object","properties":{"x":{"type":"integer"},"y":{"type":"integer"}},"required":["x","y"]}}}]}
```

Not: Yerel çalışma dosyasında base64 tutulmaz; yalnız OpenAI JSONL dışa aktarmasında kullanıcı isterse göreli yol yerine `data:image/...;base64,...` üretilir (dosya boyutu uyarısıyla).

### 5.4 Qwen2.5-VL ve Qwen3-VL Grounding JSON (Mutlak vs 0–1000)

**Kaynak:** `QwenLM/Qwen2.5-VL/main/cookbooks/spatial_understanding.ipynb` [18] ve `QwenLM/Qwen3-VL/main/cookbooks/2d_grounding.ipynb` [19].

**Kritik koordinat farkı (doğrulandı):** `Qwen3-VL` `2d_grounding.ipynb` 0. hücresi bunu açıkça belirtir: **Qwen2.5-VL mutlak (piksel) koordinat kullanırken, Qwen3-VL varsayılan olarak 0–1000 arası göreli (normalize) koordinata geçmiştir** (`resized_w` hesabı gerekmez) [19].

**Kesin alanlar:** Kutu için `bbox_2d: [x1, y1, x2, y2]` ve `label`; nokta için `point_2d: [x, y]` ve `label` (isteğe bağlı ek öznitelikler, ör. `color`, `type`). Sıra sol-üstten sağ-alta (`x1, y1, x2, y2`) şeklindedir [18][19].

1280×720 görüntüde `(128, 144, 320, 216)` kutusu için iki dışa aktarma:

```json
// Qwen2.5-VL (mutlak piksel)
[{"bbox_2d": [128, 144, 320, 216], "label": "Kaydet düğmesi"}]

// Qwen3-VL (0-1000 göreli tamsayı: round(x / W * 1000))
[{"bbox_2d": [100, 200, 250, 300], "label": "Kaydet düğmesi"}]

// Nokta grounding (Qwen3-VL, 0-1000)
[{"point_2d": [175, 250], "label": "Kaydet düğmesi"}]
```

### 5.5 Florence-2 `<loc_>` Belirteçleri

**Kaynak:** `microsoft/Florence-2-large` `processing_florence2.py` (`BoxQuantizer` ve özel belirteçler) [20].

**Kesin kurallar (doğrulandı):**
- Özel konum belirteçleri `<loc_0>` … `<loc_999>` (1000 kova: `bins=(1000, 1000)`).
- Nicemleme (`mode="floor"`): `q = clamp(floor(coord / (size / 1000)), 0, 999)`.
- Geri dönüşüm (`dequantize`): `coord = (q + 0.5) * (size / 1000)` (kovanın merkezi) [20].
- Görev istemleri: `<CAPTION>`, `<DETAILED_CAPTION>`, `<OD>`, `<DENSE_REGION_CAPTION>`, `<CAPTION_TO_PHRASE_GROUNDING>`, `<OCR_WITH_REGION>`. Her kutu `x1, y1, x2, y2` sırasıyla dört `<loc_...>` belirteci alır [20].

1280×720 görüntüde `(128, 144, 320, 216)` kutusu için Florence-2 eğitim satırı (JSONL):

```json
{
  "image": "screen_001.png",
  "prefix": "<CAPTION_TO_PHRASE_GROUNDING>Sağ üstteki Kaydet düğmesi",
  "suffix": "Sağ üstteki Kaydet düğmesi<loc_100><loc_200><loc_250><loc_300>"
}
```

### 5.6 GUI-Ajan Veri Biçimleri (OS-Atlas ve Mind2Web)

**Kaynaklar:** `OS-Copilot/OS-Atlas-data` `README.md` [21] ve `OSU-NLP-Group/Mind2Web` `README.md` [26].

1. **OS-Atlas (tek adımlı GUI grounding — tüm alanlar doğrulandı [21]):** JSON dizisi; `img_filename` (ekran görüntüsü adı), `instruction` (ifade/görev), `bbox` (`[left, top, right, bottom]`, `[0, 1]` aralığında ondalık oran), isteğe bağlı `data_type` (öğe türü).

```json
[
  {
    "img_filename": "desktop_001.png",
    "instruction": "Ayarları kaydet düğmesine tıkla",
    "bbox": [0.1, 0.2, 0.25, 0.3],
    "data_type": "button"
  }
]
```

2. **Mind2Web / Multimodal-Mind2Web (çok adımlı görev yörüngesi):** `README.md` dosyasında doğrulanan üst alanlar: `annotation_id`, `website`, `domain`, `subdomain` ve bölünmüş dosyalar (`train_*.json`, `test_task_*.json`, `test_website_*.json`, `test_domain_*.json`); `Multimodal-Mind2Web` her HTML adımını sayfa ekran görüntüsüyle eşler [26]. Adım içi `actions`, `action_reprs`, `pos_candidates`, `backend_node_id` alanları arama özetinden derlendi (doğrulanmadı).

```json
{
  "annotation_id": "task_001",
  "website": "example.com",
  "domain": "Shopping",
  "subdomain": "General",
  "confirmed_task": "Sepete git ve siparişi onayla",
  "action_reprs": [
    "[button] Sepet -> CLICK",
    "[button] Onayla -> CLICK"
  ]
}
```

## 6 Önerilen mimari (VERI-ETIKETLEME)

Tasarım, uygulamadaki `image-2d` ve `audio` modüllerinin yerleşik kalıplarını birebir izler: sıfır harici sunucu, sıfır yeni ağır paket, tüm dosya ve süreç işleri Electron ana sürecinde, etiketler verinin yanında yan JSON dosyasında.

### 6.1 Dosya yerleşimi ve modül sınırları

- `electron/vlm-agent.js` (Electron'suz, Node testli): klasör tarama, görüntü boyutu/EXIF okuma, yan JSON okuma/yazma (`LABEL_CONFLICT` çakışma kontrolü, bilinmeyen alan koruma, geçici dosya + yeniden adlandırma), yörünge JSON okuyucu (adım dizisi + ekran görüntüsü doğrulama), 6 biçim için dışa aktarıcı (LLaVA, ShareGPT, OpenAI JSONL, Qwen2.5/Qwen3 grounding, Florence-2 `<loc_>`, OS-Atlas + yörünge JSONL), kanca sözleşme doğrulayıcı (`validateVlmInfo`, `checkVlmPrediction`).
- `electron/vlm-agent-ipc.js`: klasör/yörünge yollarını yalnız ana süreçte tutar; sayfa yalnız `folderId` + `index` gönderir; `vlm:*` IPC kanalları ve mevcut `prelabel.js` üzerinden HTTP loopback / Python stdio kancası bağlantısı.
- `electron/preload.cjs` ve `src/bridge.ts`: `window.bridge.vlm` köprüsü ve tipleri.
- `src/modules/text-multimodal/`: `Screen.tsx` (üstte iki kip: "Görüntü ve Sohbet" ve "Yörünge İnceleme"; altta `PlannedSlots` ile kalan 3 yuva `nlp`, `time-series`, `preference`), `Canvas.tsx` (kutu/nokta ve eylem katmanı çizimi; `image-2d/geometry.ts` saf geometri yardımcıları paylaşılır veya yeniden kullanılır), `store.ts` (bileşen dışı durum, 100 adımlık geri/ileri alma, 0,5 sn gecikmeli otomatik kayıt).
- **Yeni bağımlılık:** Yok (0 yeni npm paketi). Görüntü çizimi HTML5 Canvas 2D, sohbet ve araç çağrısı düzenleyicisi standart React bileşenleriyle yazılır; Markdown önizlemesi 1. aşamada düz metindir (XSS riski sıfır).

### 6.2 Yan dosya adlandırması ve çakışma güvenliği

- **Görüntü + sohbet kipinde:** Aynı klasörde `image-2d` modülünün `<ad>.json` (LabelMe) dosyası bulunabileceğinden çakışmayı önlemek için yan dosya `<görüntü tam adı>.vlm.json` olur (ör. `ekran_01.png.vlm.json`; `a.png` ve `a.jpg` de ayrı dosya alır, tıpkı `audio-labels.js`'deki `kayit.wav.json` gibi).
- **Yörünge inceleme kipinde:** Kullanıcı içinde yörünge dosyaları (ör. `episode_001.json` + `screenshots/` alt klasörü) bulunan bir klasör seçer. Orijinal yörünge dosyası **asla üzerine yazılmaz**; inceleme ve düzeltmeler yanına `<yörünge adı>.review.json` olarak yazılır.
- **Çakışma denetimi (`audio-labels.js` kalıbı):** Dosya açılırken `stamp` (mtime/boyut) alınır. Kayıt öncesi dosya diskten yeniden okunur; başka program değiştirdiyse, oluşturduysa veya sildiyse yazılmaz ve `LABEL_CONFLICT` döner ("Diskten yeniden yükle"). `format` alanı bizim şemamız olmayan JSON dosyaları salt okunur açılır (`LABEL_INVALID`), üzerine yazılmaz. Bilinmeyen üst düzey ve alt alanlar gidiş-dönüşte korunur.

### 6.3 Veri modeli (JSON örnekleri)

**1) Görüntü + Sohbet + Grounding yan dosyası (`ekran_01.png.vlm.json`):**

```json
{
  "format": "veri-etiketleme-vlm",
  "version": 1,
  "kind": "image-chat",
  "image": "ekran_01.png",
  "width": 1280,
  "height": 720,
  "caption": "Ayarlar penceresi açık, sağ üstte yeşil Kaydet düğmesi görünüyor.",
  "regions": [
    {
      "id": "r1",
      "type": "bbox",
      "points": [[128, 144], [320, 216]],
      "label": "Kaydet düğmesi",
      "source": "manual",
      "review": "accepted"
    },
    {
      "id": "r2",
      "type": "point",
      "points": [[224, 180]],
      "label": "Kaydet tıklama noktası",
      "source": "auto",
      "review": "pending",
      "score": 0.88
    }
  ],
  "messages": [
    {
      "id": "m1",
      "role": "user",
      "text": "Değişiklikleri nasıl kaydederim?",
      "regionIds": []
    },
    {
      "id": "m2",
      "role": "assistant",
      "text": "Sağ üstteki [r1] düğmesine tıklayın.",
      "regionIds": ["r1"]
    }
  ]
}
```

Tüm koordinatlar her zaman **gerçek görüntü pikselinde** saklanır (`[0, width]` ve `[0, height]` içine kırpılır). Qwen3-VL `0–1000`, Florence-2 `<loc_0..999>` ve OS-Atlas `[0, 1]` dönüşümleri yalnız dışa aktarma anında `width`/`height` kullanılarak yapılır. Böylece koordinat yuvarlama kayması birikmez.

**2) Ajan Yörüngesi İnceleme yan dosyası (`episode_001.review.json`):**

```json
{
  "format": "veri-etiketleme-vlm",
  "version": 1,
  "kind": "trajectory-review",
  "trajectoryFile": "episode_001.json",
  "goal": "Ayarlarda koyu temayı aç ve kaydet",
  "trajectoryVerdict": "partial",
  "steps": [
    {
      "stepIndex": 0,
      "image": "screenshots/step_000.png",
      "width": 1280,
      "height": 720,
      "thought": "Önce tema anahtarına tıklamalıyım.",
      "action": {
        "type": "click",
        "point": [640, 310],
        "bbox": [610, 295, 670, 325],
        "text": null,
        "toolCall": null,
        "toolResult": null
      },
      "verdict": "correct",
      "errorType": null,
      "correctedAction": null,
      "note": ""
    },
    {
      "stepIndex": 1,
      "image": "screenshots/step_001.png",
      "width": 1280,
      "height": 720,
      "thought": "Şimdi Kaydet düğmesine tıklayacağım.",
      "action": {
        "type": "click",
        "point": [950, 680],
        "bbox": null,
        "text": null,
        "toolCall": { "name": "click", "arguments": "{\"x\":950,\"y\":680}" },
        "toolResult": "{\"ok\":false,\"error\":\"no element\"}"
      },
      "verdict": "incorrect",
      "errorType": "wrong_target",
      "correctedAction": {
        "type": "click",
        "point": [224, 180],
        "bbox": [128, 144, 320, 216],
        "toolCall": { "name": "click", "arguments": "{\"x\":224,\"y\":180}" }
      },
      "note": "Kaydet düğmesi sağ altta değil sağ üstte."
    }
  ]
}
```

### 6.4 Model yardım kancası (ön etiketleme)

Uygulama model içermez ve indirmez. Mevcut `electron/prelabel.js` aktarım katmanı (yalnız `127.0.0.1` HTTP `GET /info` + `POST /predict` veya `<python> -u <betik> --stdio`) yeniden kullanılır:

- `GET /info` yanıtı: `{ schemaVersion: 1, modelId, modelVersion, runtime?, tasks ⊆ ["caption", "vqa", "grounding", "trajectory-judge"] }`.
- `POST /predict` isteği: `{ schemaVersion: 1, kind: "vlm", itemId, imagePath, width, height, prompt?, task }`. (Yerel kanca olduğu için `audio` gibi tam dosya yolu gider, base64 yollanmaz.)
- Yanıt: `{ schemaVersion: 1, modelId, modelVersion, caption?, answer?, regions?: [{ type, points, label, score? }], stepVerdict?: { verdict, reason, score? } }`.
- Gelen tüm kutular, noktalar veya öneri metinleri `source: "auto"`, `review: "pending"` olarak kesik çizgiyle/rozetle eklenir; kullanıcı onaylamadan dışa aktarımlara girmez.

### 6.5 IPC kanalları

Sayfa hiçbir zaman ham dosya yolu göndermez; yollar ana süreçte `folderId` ve `index` ile çözülür:

- `vlm:pick-folder` (`{ mode: "image-chat" | "trajectory" }` → `{ folderId, name, mode, items, truncated }`)
- `vlm:open-image` (`{ folderId, index }` → `{ bytes, width, height, labels, stamp, readOnlyReason? }`)
- `vlm:save-image` (`{ folderId, index, edit }` → `{ stamp }`)
- `vlm:open-trajectory` (`{ folderId, index }` → `{ goal, steps, review, stamp, readOnlyReason? }`)
- `vlm:open-step-image` (`{ folderId, index, stepIndex }` → `{ bytes, width, height }`)
- `vlm:save-trajectory` (`{ folderId, index, edit }` → `{ stamp }`)
- `vlm:pick-script`, `vlm:pick-python`, `vlm:connect`, `vlm:disconnect`, `vlm:predict`
- `vlm:export` (`{ folderId, format, options }` → `{ outputDir, exportedCount, skippedCount, warnings }`)
- `vlm:open-output` (`{ outputDir }`)

### 6.6 Ekran yerleşimi ve klavye kısayolları

**Yerleşim (800×560 en küçük pencereye ve Arapça RTL mantıksal CSS'e uyumlu):**
- **Üst şerit:** Kip seçici ("Görüntü ve Sohbet" / "Yörünge İnceleme"), klasör seçme, öğe sayacı, kayıt durumu, dışa aktarma ve kanca düğmeleri.
- **Görüntü ve Sohbet kipi (3 sütun, dar pencerede kaydırmalı):**
  - Sol: Dar dikey araç çubuğu (seç, kutu, nokta, sığdır, yakınlaştır/uzaklaştır, dosya listesi çekmecesi).
  - Orta: Görüntü tuvali (`dir="ltr"`), üzerinde numaralı `r1`, `r2` kutu/noktaları; tıklanan bölge sağdaki metinde vurgulanır.
  - Sağ: Üstte Görüntü Açıklaması (`caption`), ortada Çok Turlu Sohbet düzenleyici (mesaj ekle `user`/`assistant`/`tool`, `[r1]` bölge bağı ekle, sil/sırala), altta Bölgeler listesi ve Model Kancası paneli.
- **Yörünge İnceleme kipi:**
  - Sol: Adım şeridi (adım numarası, eylem özeti, renkli durum rozeti: yeşil doğru, kırmızı hatalı, gri beklemede; "Yalnız hatalılar" ve "İlk hataya atla" düğmeleri).
  - Orta: Seçili adımın ekran görüntüsü tuvali; özgün eylem (ör. tıklama artısı + kutu) kırmızı/kesikli, düzeltilmiş eylem yeşil/düz çizgiyle aynı anda çizilir. Kullanıcı düzeltme kipinde tuvale tıklayarak yeni tıklama noktasını veya kutusunu doğrudan günceller.
  - Sağ: Hedef (`goal`), adım düşüncesi (`thought`), ham araç çağrısı (`toolCall` + `toolResult`, düz metin), inceleme düğmeleri (**Doğru**, **Hatalı**, **Belirsiz**), hata türü seçimi (`wrong_target`, `wrong_action`, `hallucination`, `loop`, `other`), düzeltilmiş eylem formu ve not alanı.

**Klavye kısayolları (`e.code` ile; metin kutusu odaktayken yalnız `Ctrl+S`, `Ctrl+Enter`, `Esc` çalışır):**

| Kısayol | Görüntü ve Sohbet kipi | Yörünge İnceleme kipi |
|---|---|---|
| `Ctrl+U` | Klasör aç | Klasör aç |
| `Ctrl+S` | Şimdi kaydet | Şimdi kaydet |
| `Ctrl+Z` / `Ctrl+Y` | Geri al / Yinele (100 adım) | Geri al / Yinele (100 adım) |
| `A` / `D` | Önceki / sonraki görüntü | Önceki / sonraki yörünge |
| `W` / `S` veya `↑` / `↓` | — | Önceki / sonraki adım |
| `R` / `K` / `V` | Kutu / Nokta / Seç aracı | Düzeltme kutusu / Düzeltme noktası / İncele |
| `1` / `2` / `3` | — | Adımı Doğru / Hatalı / Belirsiz işaretle |
| `F` | Görüntüyü sığdır | Görüntüyü sığdır |
| `Delete` | Seçili bölgeyi sil | Düzeltilmiş eylemi temizle |
| `Ctrl+Enter` | Yeni sohbet turu ekle / onayla | Adımı onayla ve sonrakine geç |
| `Esc` | Seçimi / çizimi iptal et | Düzeltme kipinden çık |

## 7 Aşamalı plan

### 1. aşama (şimdi yapılacak en küçük yararlı sürüm)

1. `electron/vlm-agent.js` çekirdeği ve `electron/vlm-agent.test.js` Node birim testleri:
   - Görüntü klasörü tarama, `<görüntü>.vlm.json` okuma/yazma, `LABEL_CONFLICT` ve bilinmeyen alan koruma.
   - Yörünge klasörü tarama (standart basit JSON şeması + OS-Atlas/Mind2Web tabanlı adım listesi), `<yörünge>.review.json` okuma/yazma (ham yörüngeye dokunmaz).
   - 6 dışa aktarma yazıcısı: LLaVA JSON, ShareGPT JSON, OpenAI Chat JSONL (`image_url` + `tool_calls`), Qwen2.5-VL (mutlak px) ve Qwen3-VL (0–1000) grounding JSON, Florence-2 `<loc_0..999>` JSONL, OS-Atlas JSON + düzeltilmiş yörünge JSONL.
   - `prelabel.js` kanca doğrulayıcısı (`validateVlmInfo`, `checkVlmPrediction`).
2. `electron/vlm-agent-ipc.js`, `preload.cjs` ve `src/bridge.ts` köprüsü.
3. `src/modules/text-multimodal/Screen.tsx` + `Canvas.tsx` + `store.ts` ve `src/screens.ts` kaydı (`ready={['vlm-agent']}`), 7 dilde `screen.text-multimodal.*` anahtarları (`tr`, `en`, `zh`, `ru`, `hi`, `de`, `ar` RTL).
   - Görüntü + sohbet + metne bağlı kutu/nokta editörü.
   - Adım adım GUI/araç-çağrısı yörünge inceleyicisi (ekran görüntüsü üstünde eylem çizimi, doğru/hatalı işaretleme, tıklama/kutu/argüman düzeltme).
   - Tek öğe için kanca ile ön etiketleme (HTTP loopback ve Python stdio).
4. `CODE_MAP.md` güncellemesi ve iki aşamalı doğrulama (birim + CDP uçtan uca).

### 2. aşama ve sonrası

- **Çok görselli tek sohbet (multi-image conversation):** Tek bir sohbette birden çok görseli mesaj bazında bağlama ve karşılaştırmalı VQA.
- **Doğrudan içe aktarma dönüştürücüleri:** Mevcut LLaVA, ShareGPT, OpenAI JSONL ve ATIF/Harbor yörünge dosyalarını düzenlenebilir yan dosyalara içe aktarma.
- **Klasör boyu toplu kanca çalıştırma:** `prelabel-hooks` kalıbıyla devam edilebilir (`prelabels.jsonl`) toplu açıklama/grounding/adım yargılama.
- **Örnek yerel kanca betikleri (uygulama dışı):** Kullanıcı isterse çalıştırabileceği Qwen2.5-VL / Florence-2 / yerel OpenAI-uyumlu sunucu örnek köprü betiği.
- **Yönlendirme ajanı ve kalite denetimi:** `routing/text-multimodal` öneri ajanı ve `quality` modülünde yörünge adım tutarlılığı / eksik `<image>` belirteci denetimi.

### Kapsam dışı (bilinçli olarak yapılmayacaklar)

- Uygulamaya gömülü VLM ağırlığı veya otomatik model/Hugging Face indirmesi.
- Canlı tarayıcı/masaüstü otomasyonu (ekran kaydı yapan veya fare/klavyeyi süren ajan çalıştırıcı; bu araç **veri etiketleme ve inceleme** içindir).
- Canlı çoklu-model sohbet arenası (Labelbox Live MMC gibi bulut API anahtarı yönetimi ve paralel 10 model yarışı).
- Tercih sıralama (RLHF/DPO pairwise) ve saf metin NER/sınıflandırma (bunlar `text-multimodal` içindeki `preference` ve `nlp` yuvalarına aittir).
- Video içi kare-kare yörünge oynatma (1. aşamada yörüngeler adım başına durağan ekran görüntüsüdür; video `video` modülüne aittir).

## 8 Test planı

Sahte/hardcoded yanıt yok; test görüntüleri gerçek PNG/JPEG (Node veya ffmpeg ile üretilmiş bilinen boyutlarda) dosyalarıdır.

### 8.1 Node birim testleri (`electron/vlm-agent.test.js`)

1. **Klasör tarama ve yan dosya izolasyonu:** 3 PNG, 1 alt klasör PNG, 1 aynı adlı `a.png` + `a.jpg` ve 1 mevcut LabelMe `a.json` bulunan klasörde `a.png.vlm.json` ve `a.jpg.vlm.json` ayrılır; LabelMe `a.json` okunmaz ve değişmez.
2. **Çakışma ve bozuk dosya koruması:** `readVlmLabels` → dışarıdan dosya değiştir → `writeVlmLabels` çağrısı `LABEL_CONFLICT` fırlatır ve diski değiştirmez; yabancı `{"foo":1}` JSON'ı `LABEL_INVALID` ile salt okunur açılır; bilinmeyen alanlar gidiş-dönüşte korunur.
3. **Koordinat dönüşüm doğruluğu (1280×720 görüntü, kutu `[0, 0, 128, 720]` ve `[128, 144, 320, 216]`):**
   - Kırpma: `[-5, -1, 1300, 725]` → `[0, 0, 1280, 720]` (0 kenarı korunur).
   - Qwen2.5-VL mutlak: `[128, 144, 320, 216]`.
   - Qwen3-VL 0–1000: `[100, 200, 250, 300]`.
   - Florence-2 `<loc_>`: `<loc_100><loc_200><loc_250><loc_300>` ve kenar `(0, 0, 1280, 720)` → `<loc_0><loc_0><loc_999><loc_999>` (`floor` + `clamp(0, 999)`).
   - OS-Atlas `[0, 1]`: `[0.1, 0.2, 0.25, 0.3]`.
4. **Dışa aktarma biçim denetimi:**
   - LLaVA JSON: ilk insan turunda tek `<image>\n` ve geçerli JSON dizisi; onay bekleyen (`review: "pending"`) bölgeler/öneriler dışa aktarmaya sızmaz.
   - ShareGPT JSON: `images` uzunluğu metindeki `<image>` sayısına eşit; `function_call`/`observation` tek-çift rol sırası doğru.
   - OpenAI JSONL: her satır bağımsız `JSON.parse` geçer; `image_url` ve `tool_calls` şeması eksiksiz.
   - Yörünge JSONL: hatalı işaretli adımda `correctedAction` varsa düzeltilmiş değer yazılır, düzeltilmemiş hatalı adım ayrı filtrelenir veya bayraklanır.
5. **Kanca sözleşmesi:** Gerçek yerel Node HTTP sunucusu ve küçük Python `--stdio` test betiğiyle `GET /info` + `POST /predict`, geçersiz bölge atma ve uyarı sayacı, sözleşme dışı `info`'da bağlantıyı kapatma.

### 8.2 Uygulamada uçtan uca denetim (CDP — Claude koşar)

Derlenmiş uygulamada (`dist/`, üretim CSP'si açık, yerel diyaloglar yalnız test için bağlı) somut senaryolar ve beklenen sayılar:

1. **Görüntü + Sohbet + Grounding akışı:** 3 gerçek PNG (640×480, 1280×720, 800×600) içeren klasör açılır → dosya sayacı `1 / 3` gösterir. 1280×720 görüntüde `R` ile kutu çizilir (`r1`), açıklama yazılır, 2 turlu sohbet eklenir ve 2. mesaja `[r1]` bağlanır → `Ctrl+S` sonrası diskte `img_2.png.vlm.json` oluşur, `regions.length === 1`, `messages.length === 2`, `messages[1].regionIds` = `["r1"]`. Başka görüntüye geçip dönünce aynı 1 kutu ve 2 mesaj geri yüklenir.
2. **Geri al / yinele ve çakışma:** Yeni nokta (`K`) eklenir (`regions.length === 2`), `Ctrl+Z` ile `1`, `Ctrl+Y` ile `2` olur. Diskteki yan dosya dışarıdan değiştirilip kaydetmeye çalışınca `LABEL_CONFLICT` uyarısı çıkar ve dış değişiklik ezilmez.
3. **Yörünge İnceleme akışı:** 5 adımlı bir test yörüngesi (her adım gerçek 800×600 PNG + tıklama/araç çağrısı) açılır → adım listesi `5` satır gösterir. Adım 0 `1` tuşuyla doğru (`correct`), adım 1 `2` tuşuyla hatalı (`incorrect`) işaretlenir; tuvalde yeni tıklama noktası `(200, 150)` konur (±2 piksel tolerans). "Yalnız hatalılar" filtresi tam `1` adım gösterir. Kayıt sonrası ham `episode_001.json` bayt bayt aynı kalır, `episode_001.review.json` içinde `steps[1].verdict === "incorrect"` ve düzeltilmiş nokta yazılıdır.
4. **Dışa aktarma doğrulaması:** 6 biçimde dışa aktarma çalıştırılır → çıktı klasöründe beklenen dosyalar üretilir; Qwen3-VL dosyasında koordinatlar `0..1000`, Qwen2.5-VL'de `0..1280` / `0..720`, Florence-2'de `<loc_0>`..`<loc_999>` aralığındadır; `review: "pending"` önerisi dışa aktarmada `0` kez geçer.
5. **Kanca ve güvenlik (XSS):** Sabit yanıtlı Python `--stdio` protokol test betiği bağlanır → 1 öneri bölgesi `pending` gelir. Sohbet metnine `<img src=x onerror=alert(1)>` yazılır → DOM'da yeni `<img>` veya betik düğümü sayısı `0`, konsol hatası `0`.
6. **7 dil ve RTL (800×560 pencere):** `tr`, `en`, `zh`, `ru`, `hi`, `de`, `ar` dillerinin tamamında hem iki kipte de yatay taşma `0 px`, ham i18n anahtarı `0`, Arapçada `<html dir="rtl">` ve görüntü tuvalinde `dir="ltr"` doğrulanır.

## 9 Açık sorular

1. **Yörünge girdi şeması önceliği:** 1. aşamada yörünge inceleyici önce bizim basit ortak JSON şemamızı + OS-Atlas/Mind2Web okuyucusunu mu desteklesin, yoksa belirli bir ajan çerçevesinin (ör. OSWorld, OpenHands/ATIF, Inspect AI) ham günlük dosyasını doğrudan açmak mı gerekiyor?
2. **Mevcut `image-2d` kutularını yeniden kullanma:** Aynı görüntü klasöründe zaten `image-2d` ile çizilmiş `<ad>.json` (LabelMe) kutuları varsa, `vlm-agent` bunları tek tıkla "2B kutularını içe aktar" seçeneğiyle sohbet/grounding bölgelerine kopyalasın mı?
3. **OpenAI JSONL görsel gömme:** OpenAI fine-tuning JSONL dışa aktarmasında yerel görseller varsayılan olarak göreli yol (`file://` veya dosya adı) mı yazılsın, yoksa kullanıcı onaylı base64 `data:image/...` seçeneği mi sunulsun?
4. **Düzeltilmiş yörünge dışa aktarma politikası:** Hatalı işaretlenip düzeltme girilmemiş adımlar dışa aktarımda tamamen elensin mi, yoksa tüm yörüngeyi mi dışarıda bıraksın (veya ayrı `rejected.jsonl` dosyasına mı ayrılsın)?
5. **Çok görselli sohbet (1. aşama vs 2. aşama):** 1. aşamada "Görüntü ve Sohbet" kipi görüntü başına tek dosya (klasördeki her görsel = bir sohbet) olarak mı kalsa, yoksa aynı sohbette 2+ görsel karşılaştırma (multi-image VQA) şimdiden gerekli mi?

## 10 Kaynaklar

1. Label Studio `LICENSE` (Apache-2.0): https://raw.githubusercontent.com/HumanSignal/label-studio/develop/LICENSE (doğrulandı)
2. Label Studio sürümleri (`1.23.2`, 2026-09-29): https://github.com/HumanSignal/label-studio/releases (doğrulandı)
3. Argilla `LICENSE` (Apache-2.0): https://raw.githubusercontent.com/argilla-io/argilla/main/LICENSE (doğrulandı)
4. Argilla sürümleri (`v2.8.0`, 2025-03-11): https://github.com/argilla-io/argilla/releases (doğrulandı)
5. FiftyOne `LICENSE` (Apache-2.0): https://raw.githubusercontent.com/voxel51/fiftyone/develop/LICENSE (doğrulandı)
6. FiftyOne sürümleri (`v1.22.1`, 2026-09-29): https://github.com/voxel51/fiftyone/releases (doğrulandı)
7. Langfuse `LICENSE` (MIT çekirdek, `ee/LICENSE` ayrı): https://raw.githubusercontent.com/langfuse/langfuse/main/LICENSE (doğrulandı)
8. Langfuse sürümleri (`v4.92.0`, 2026-12-02): https://github.com/langfuse/langfuse/releases (doğrulandı)
9. Inspect AI `LICENSE` (MIT): https://raw.githubusercontent.com/UKGovernmentBEIS/inspect_ai/main/LICENSE (doğrulandı)
10. Inspect AI sürümleri (`0.3.294`, 2026-12-01): https://github.com/UKGovernmentBEIS/inspect_ai/releases (doğrulandı)
11. ATIF Trajectory Viewer `LICENSE` (Apache-2.0): https://raw.githubusercontent.com/Slimshilin/ATIF-trajectory-viewer/main/LICENSE (doğrulandı)
12. ATIF Trajectory Viewer deposu: https://github.com/Slimshilin/ATIF-trajectory-viewer (doğrulandı)
13. GUI Dataset Collector `LICENSE` (Apache-2.0): https://raw.githubusercontent.com/harpreetsahota204/gui_dataset_creator/main/LICENSE (doğrulandı)
14. GUI Dataset Collector deposu: https://github.com/harpreetsahota204/gui_dataset_creator (doğrulandı)
15. LLaVA veri yükleyicisi (`llava/train/train.py`): https://raw.githubusercontent.com/haotian-liu/LLaVA/main/llava/train/train.py (doğrulandı)
16. LLaMA-Factory veri biçimleri (`data/README.md` — ShareGPT, çok kipli, araç çağrısı, OpenAI): https://raw.githubusercontent.com/hiyouga/LLaMA-Factory/main/data/README.md (doğrulandı)
17. OpenAI Cookbook GPT-4o Vision Fine-Tuning (`.jsonl`, `image_url`): https://raw.githubusercontent.com/openai/openai-cookbook/main/examples/multimodal/Vision_Fine_tuning_on_GPT4o_for_Visual_Question_Answering.ipynb (doğrulandı)
18. Qwen2.5-VL Spatial Understanding Cookbook: https://raw.githubusercontent.com/QwenLM/Qwen2.5-VL/main/cookbooks/spatial_understanding.ipynb (doğrulandı)
19. Qwen3-VL 2D Grounding Cookbook (`0-1000` vs Qwen2.5-VL mutlak koordinat): https://raw.githubusercontent.com/QwenLM/Qwen3-VL/main/cookbooks/2d_grounding.ipynb (doğrulandı)
20. Microsoft Florence-2 işlemcisi (`processing_florence2.py`, `<loc_0..999>`, `BoxQuantizer`): https://huggingface.co/microsoft/Florence-2-large/raw/main/processing_florence2.py (doğrulandı)
21. OS-Atlas GUI Grounding veri seti (`README.md`): https://huggingface.co/datasets/OS-Copilot/OS-Atlas-data/raw/main/README.md (doğrulandı)
22. Label Studio `<Chat>` etiketi belgesi (Enterprise kısıtı, `llm`, `editable`, `whenRole`): https://labelstud.io/tags/chat (doğrulandı)
23. Argilla alanlar kılavuzu (`field/`): https://docs.argilla.io/latest/how_to_guides/field/ (404; `ImageField`/`ChatField` bilgileri arama özetinden)
24. Argilla kayıtlar kılavuzu (`rg.Record`, `fields`, `suggestions`, `responses`): https://docs.argilla.io/latest/how_to_guides/record/ (doğrulandı)
25. Labelbox Offline Multimodal Chat belgesi: https://docs.labelbox.com/docs/offline-multimodal-chat (404; Labelbox, Encord ve SuperAnnotate özellikleri arama özetinden)
26. Mind2Web deposu (`README.md`, `Multimodal-Mind2Web` ve üst alanlar): https://raw.githubusercontent.com/OSU-NLP-Group/Mind2Web/main/README.md (doğrulandı)
27. Label Studio sorun listesi (chat/multimodal/perRegion TextArea: #9207, #8145, #7748, #7326, #7245, #6562): https://github.com/HumanSignal/label-studio/issues?q=is%3Aissue+chat+OR+multimodal+OR+perRegion+TextArea (doğrulandı, liste kaydı)
28. Label Studio sorun listesi (Image/bounding box/caption: #8947, #8436, #8396, #8012, #7916, #7630, #7379): https://github.com/HumanSignal/label-studio/issues?q=is%3Aissue+Image+bounding+box+OR+VLM+OR+caption (doğrulandı, liste kaydı)
29. Argilla sorun listesi (ImageField/ChatField/multimodal: #5877, #5876, #5846, #5829, #5809, #5760): https://github.com/argilla-io/argilla/issues?q=is%3Aissue+ImageField+OR+ChatField+OR+multimodal+OR+image (doğrulandı, liste kaydı)
30. Langfuse sorun listesi (annotation/multimodal/image/trajectory: #21023, #20807, #20471, #19941): https://github.com/langfuse/langfuse/issues?q=is%3Aissue+annotation+OR+multimodal+OR+image+OR+trajectory (doğrulandı, liste kaydı)
31. Yerel kurulu paketler (URL yok, diskten doğrulandı): `label-studio` 1.23.2 (`annotation_templates/chat/*/config.yml`, `annotation_templates/generative-ai/*/config.yml`, `annotation_templates/computer-vision/image-captioning/config.yml`, `tasks/models.py`) ve `label_studio_sdk` 2.1.2 (`LabelInterface.validate_prediction`).
