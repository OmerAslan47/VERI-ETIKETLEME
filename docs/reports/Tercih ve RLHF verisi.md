# Tercih ve RLHF verisi: araçlar, biçimler, sorunlar ve önerilen mimari

Bu rapor, VERI-ETIKETLEME uygulamasındaki `text-multimodal` modülünün `preference` (tercih ve RLHF/DPO verisi) slotu için yazıldı. Önde gelen açık kaynaklı iki platform Argilla (Apache-2.0) ve Label Studio (Apache-2.0) incelendi; Potato (GPL-3.0), OpenAssistant, FastChat/Chatbot Arena, LabelLLM, Langfuse ve ticari araçlar (Prodigy, Labelbox, Label Studio Enterprise) karşılaştırıldı [1]–[14], [20]–[24]. Kullanıcı şikâyetleri gerçek GitHub kayıtlarından toplandı; en sık sorunlar Markdown/HTML güvenliği (XSS ve çift çizim), sıralama (`RankingQuestion` / `<Ranker>`) kayıt hataları, uzun metinlerde yan yana yerleşim bozulması, klavye kısayolu çakışmaları ve konum/uzunluk yanlılığıdır [25]–[30]. Biçim tarafında TRL DPO, TRL KTO, TRL Reward, Anthropic HH-RLHF, UltraFeedback, HelpSteer2 ve OpenAI DPO JSONL belirtimleri doğrulandı [15]–[19]. Bu uygulama için önerilen yol, yeni ağır bağımlılık eklemeden Electron ana süreçte yan dosya (`.pref.json`) tabanlı, tarafsız (rastgele yanlı) ikili/sıralama/Likert karşılaştırma ekranı ve mevcut ön-etiketleme kancasıyla isteğe bağlı model yardımıdır.

Durum işareti: `(checked)` bu araştırmada açılıp okunan URL veya yerel paket dosyasıdır; `(unverified)` yalnızca arama özeti, ikinci el bilgi veya bellekten aktarılan ayrıntıdır (ayrıntı: bölüm 10).

## 1 Amaç

- **Hedef slot:** `text-multimodal` modülü içindeki `preference` slotu (`src/modules/text-multimodal/index.ts`; modülün henüz gerçek ekranı yok, `nlp`, `vlm-agent`, `time-series` ve `preference` şu an boş).
- **Kapsam:** Büyük dil modellerinin (LLM) ürettiği iki veya daha fazla yanıtı karşılaştırma, sıralama, ölçüt bazında puanlama, gerekçe yazma ve gerekirse daha iyi bir yanıt düzenleyip RLHF / DPO / KTO / ödül modeli (RM) eğitim biçimlerine dışa aktarma.
- **1. aşama teslimi:** Yerel JSONL/JSON istem-yanıt dosyasını seçme; kör ve rastgele sırayla yan yana güvenli Markdown/kod görünümü; ikili tercih (`A`, `B`, `Berabere`, `İkisi de kötü`, `Atla`) + isteğe bağlı tercih gücü (`-3..+3`) ve çoklu aday sıralaması; ölçüt başına Likert puanı (0–4); gerekçe metni ve daha iyi yanıt düzenleme; yönerge (rubrik) çekmecesi; `<dosya>.pref.json` yan dosyasına çakışma denetimli kayıt; TRL DPO (standart + konuşmalı), TRL KTO, OpenAI DPO JSONL ve HelpSteer2 dışa aktarımı; mevcut HTTP/stdio kancasıyla isteğe bağlı yargıç model önerisi.
- **Kısıtlar:** Uygulama içinde model gömülmez ve indirilmez; tüm dosya I/O işleri Electron ana süreçte yapılır; yeni ağır bağımlılık eklenmez; 7 dil ve Arapça RTL (kod blokları `dir="ltr"`) 800×560 pencerede taşmadan çalışır.

## 2 Güncel programlar

Açık kaynaklı araçların lisansları doğrudan depolarındaki `LICENSE` dosyalarından, son sürümler ise GitHub `releases` sayfalarından okundu [1]–[14].

| Program | Tür | Lisans | Son sürüm ve tarih | Tercih / RLHF desteği | Arşiv / durum | Kaynak |
|---|---|---|---|---|---|---|
| **Argilla** (`argilla-io/argilla`) | Açık kaynak | Apache-2.0 (`LICENSE`) | `v2.8.0` (2025-03-11) | `RankingQuestion` (beraberlik destekli), `RatingQuestion`, `TextQuestion`, `ChatField`, `use_markdown`, `Suggestion` (model ön-öneri), yönerge ve `TaskDistribution` | GitHub arşivi değil; 2025 Mart sonrası yeni sürüm çıkmadı | [1][2][20][21] |
| **Label Studio** (`HumanSignal/label-studio`) | Açık kaynak | Apache-2.0 (`LICENSE`) | `1.23.2` (2026-09-29; `nightly` 2026-12-02) | `<Pairwise>`, `<List>` + `<Ranker>` (ve `<Bucket>`), `<Rating>`, `<Choices>`, `<TextArea>`; hazır RLHF / LLM Ranker / Response Grading şablonları; ML backend `/predict` | Aktif | [3][4][22][24][31] |
| **Potato** (`davidjurgens/potato`) | Açık kaynak | GPL-3.0 (`LICENSE`) | `v2.15.0` (2026-12-02) | İkili karşılaştırma (pairwise), en iyi-en kötü ölçekleme (best-worst scaling), Likert ölçekleri, rastgele sıralama ve beraberlik yapılandırması (özellik ayrıntıları unverified) | Aktif | [5][6][29] |
| **OpenAssistant** (`LAION-AI/Open-Assistant`) | Açık kaynak | Apache-2.0 (`LICENSE`) | GitHub sürüm etiketi yok | Konuşma ağacı toplama, asistan yanıtı sıralama ve kalite etiketleme (`oasst1` / `oasst2` veri setleri) | GitHub arşiv bayrağı yok ama barındırılan platform (`open-assistant.io`) ve ana geliştirme durdu (unverified) | [7][8] |
| **FastChat / Chatbot Arena** (`lm-sys/FastChat`) | Açık kaynak | Apache-2.0 (`LICENSE`) | `v0.2.36` (2024-02-11) | Kör yan yana savaş (Battle Mode: A, B, Berabere, İkisi de kötü), anonim model eşleme, Elo / Bradley-Terry puanlama | Arşiv bayrağı yok; 2024 sonrası sürüm kesildi, canlı Arena ayrı servise geçti | [9][10][30] |
| **LabelLLM** (`opendatalab/LabelLLM`) | Açık kaynak | Apache-2.0 (`LICENSE`) | GitHub sürüm etiketi yok | LLM diyalog ve hizalama (RLHF) görev yönetimi ve web arayüzü (unverified) | Arşiv bayrağı yok; sürüm yayını yok | [11][12] |
| **Langfuse** (`langfuse/langfuse`) | Açık kaynak (çekirdek) | MIT Expat (`ee/` dizinleri `ee/LICENSE` altında) | `v4.92.0` (2026-12-02) | Üretim izleri üstünde insan etiketleme kuyrukları (Annotation Queues), sayısal/kategorik/ikili puan şemaları (unverified) | Aktif | [13][14] |
| **Prodigy** (Explosion AI) | Ticari | Ticari (yerel Python uygulaması) | Sürüm alınmadı | `prodigy compare` tarifi: iki JSONL dosyasını yan yana karşılaştırma, varsayılan rastgeleleştirme (`--no-random` ile kapatılır), `--diff` görsel fark görünümü | Aktif | [23] |
| **Labelbox** | Ticari | Ticari (SaaS) | Bulut | Çok turlu sohbet ve RLHF tercih sıralaması, çok boyutlu değerlendirme ontolojisi, işgücü yönetimi (unverified) | Aktif | [33] |
| **Label Studio Enterprise** (HumanSignal) | Ticari | Ticari | Bulut / Kurumsal | Topluluk sürümüne ek olarak `chat_rlhf` kurumsal şablonu, değerlendiriciler arası uyum (IAA) ve inceleme iş akışları | Aktif | [31] |

Lisans notu: Potato GPL-3.0 olduğu için kodu kopyalanamaz; yalnızca fikirleri ve dosya biçimleri incelenebilir [5]. Argilla ve Label Studio Apache-2.0'dır [1][3]. Langfuse çekirdeği MIT Expat, `ee/` dizinleri ayrı ticari lisans altındadır [13].

## 3 Mimari

Bu bölümde öne çıkan iki açık kaynaklı araç olan **Argilla** ve **Label Studio** ayrıntılı olarak incelendi; ardından tasarım kararları için diğer araçlardaki önemli desenler özetlendi.

### 3.1 Argilla

- **Bileşenler ve depolama:** Python SDK (`argilla`), FastAPI sunucusu ve web arayüzünden (Vue/Nuxt, örneğin `TextField.vue`) oluşur [20][21][25]. Sunucu kayıtları ilişkisel veritabanında (SQLite/PostgreSQL) ve arama indeksinde (Elasticsearch/OpenSearch) tutar; dışa aktarma Python SDK ile Hugging Face Hub'a veya diske yapılır (veritabanı motoru ve disk şeması ayrıntıları unverified) [21][26].
- **Veri modeli ve örnek kayıt:** Bir veri seti `rg.Settings` içinde `fields` (`TextField`, `ChatField`, `ImageField`, `CustomField`), `questions` (`RankingQuestion`, `RatingQuestion`, `TextQuestion`, `LabelQuestion`, `MultiLabelQuestion`, `SpanQuestion`), `metadata`, `vectors`, `guidelines` ve `distribution` (`TaskDistribution(min_submitted=2)`) tanımlar [21]. `RankingQuestion` tüm seçeneklerin sıralanmasını ister ve beraberliğe (tie) izin verir (`description="1 = best, 3 = worst. Ties are allowed."`) [21]. `RatingQuestion` tam sayı listesi (örneğin `0..10`) alır; `TextQuestion` serbest gerekçe veya düzeltilmiş yanıt toplar ve `use_markdown=True` destekler [21].

Aşağıda Argilla'nın `RankingQuestion`, `RatingQuestion` ve `TextQuestion` bileşenleriyle uyumlu saklanan bir kayıt yapısı (Python SDK şemasından derlenen temsili JSON; tam sunucu API serileştirme anahtarları doğrudan sunucu kaynağından açılmadığı için `unverified` olarak işaretlendi) verilmiştir [21]:

```json
{
  "id": "rec_001",
  "fields": {
    "prompt": "Python'da liste ile demet (tuple) farkını kısaca açıkla.",
    "response-1": "Liste değiştirilebilir, demet değiştirilemezdir.",
    "response-2": "Listeler köşeli parantezle yazılır ve öğe eklenebilir; demetler sabittir ve sözlük anahtarı olabilir."
  },
  "suggestions": [
    {
      "question_name": "response_ranking",
      "value": [{ "value": "response-2", "rank": 1 }, { "value": "response-1", "rank": 2 }],
      "score": 0.84,
      "agent": "judge-model-v1"
    }
  ],
  "responses": [
    {
      "user_id": "annotator_1",
      "status": "submitted",
      "values": {
        "response_ranking": [{ "value": "response-2", "rank": 1 }, { "value": "response-1", "rank": 2 }],
        "helpfulness": 4,
        "rationale": "İkinci yanıt sözlük anahtarı özelliğini de doğru eklemiş."
      }
    }
  ]
}
```

- **Arayüz akışı ve klavye kısayolları:** Büyük ekranda iki sütunlu (solda arama/filtre ve kayıt kartı, sağda soru formu; altta açılır yönerge ve ilerleme panelleri), küçük ekranda tek sütunlu duyarlı düzen vardır [20]. İki görünüm sunar: **Focus view** (varsayılan, tek tek kayıt; uzun metin ve çoklu soru için önerilir, gönderince sonraki kayda geçer) ve **Bulk view** (sayfa başına 10/25/50/100 kayıt, daralt/genişlet) [20]. Belgelenmiş klavye kısayolları (`docs.argilla.io/latest/how_to_guides/annotate/`) [20]:
  - `Tab`: formu etkinleştir / sıralama seçenekleri arasında gez (`Shift+Tab` geri)
  - `↑` / `↓`: sorular arasında gez
  - `1`, `2`, `3`: etiket, puan veya sıra seç
  - `Shift+Enter`: metin alanını etkinleştir; `Esc`: metin alanından çık
  - `Enter`: gönder (`Submit`); `Ctrl+S` / `Cmd+S`: taslak kaydet (`Save draft`); `Backspace`: ele (`Discard`)
  - `←` / `→`: sayfalar arası geçiş
- **Büyük girdiler:** Focus view kayıtları tek tek yükler; Bulk view sayfalama (10–100) ve sabit yükseklikte daraltma ("Collapse records") ile uzun yanıtları yönetir [20].
- **ML destek kancası:** Harici model (örneğin Python SDK veya yargıç model betiği) kayıtlara `Suggestion` nesneleri yazar; arayüzde öneriler parıltı simgesiyle (`✨`) ve güven skoruyla önceden doldurulmuş görünür; etiketleyici onaylayıp gönderebilir veya değiştirir [20].

### 3.2 Label Studio

- **Bileşenler ve depolama:** Django arka ucu (SQLite/PostgreSQL) ve React/MobX ön yüz etiketleyicisinden (Label Studio Frontend) oluşur; görev arayüzü XML yapılandırma şablonuyla tanımlanır [3][31]. Dışa aktarma görev başına JSON veya basitleştirilmiş JSON-MIN biçimindedir (unverified; yerel SDK 2.1.2 `LabelInterface` doğrulaması checked) [32].
- **Veri modeli ve gerçek örnek sonuç JSON'ları:** Yerel `label_studio` 1.23.2 kurulumunda üç temel RLHF/tercih şablonu bulunur: `generative-ai/human-feedback-collection/config.yml` (`<Pairwise>`), `generative-ai/llm-ranker/config.yml` (`<List>` + `<Ranker>` + `<Bucket>`) ve `generative-ai/response-grading/config.yml` (iki sütunlu kaydırılabilir belge/özet + puanlama) [31].
  - **`<Pairwise>`:** `toName="answer1,answer2"` ile iki metni karşılaştırır; `label_studio_sdk` 2.1.2 `PairwiseTag` tanımına göre `from_name` ve `to_name` aynıdır ve değer `{"selected": "left" | "right"}` ikili seçimidir (yerleşik beraberlik veya "ikisi de kötü" yoktur; bunun için ayrıca `<Choices>` önerilir) [22][32].
  - **`<List>` + `<Ranker>`:** Liste öğelerini sürükle-bırakla sıralar veya `<Bucket>` sepetlerine ayırır (`_` anahtarı sınıflandırılmamış öğeleri tutar; `default="true"` ile varsayılan sepet belirlenir) [24]. `labelstud.io/tags/ranker` belgesindeki gerçek saklanan sonuç JSON'u [24]:

```json
[
  {
    "value": {
      "ranker": {
        "rank": ["mdn", "wiki", "blog"]
      }
    },
    "id": "PpwBv_NMxd",
    "from_name": "rank",
    "to_name": "results",
    "type": "ranker",
    "origin": "manual"
  }
]
```

Sepetli (`<Bucket>`) sürümde gerçek sonuç [24]:

```json
[
  {
    "value": {
      "ranker": {
        "_": ["wiki"],
        "best": ["mdn"],
        "ads": ["blog"]
      }
    },
    "id": "sjYK7Bcl7g",
    "from_name": "rank",
    "to_name": "results",
    "type": "ranker",
    "origin": "manual"
  }
]
```

- **Arayüz akışı ve klavye kısayolları:** `<Pairwise>` şablonunda iki yanıt kutusu CSS `flex` (`flex-basis: 49%`) ile yan yana konur ve tıklanarak seçilir [31]. `<Ranker>` sürükle-bırak kartlarıyla çalışır [24][31]. Genel gönderme kısayolu `Ctrl+Enter`'dır; ancak `<Pairwise>` ve `<Ranker>` belgelerinde bunlara özel klavye kısayolu tanımlı değildir [22][24].
- **Büyük girdiler:** Uzun belge + özet karşılaştırmasında (`response-grading/config.yml`) şablon içine elle CSS `overflow-y: auto; height: calc(100vh - 80px)` yazılarak ayrı dikey kaydırma bölmeleri oluşturulur [31].
- **ML destek kancası:** `label-studio-ml-backend` HTTP sunucusu (`POST /predict`) görevleri alıp `predictions` dizisi döndürür; `label_studio_sdk` `RankerTag.validate_value` ve `PairwiseTag` şemaları tahminleri doğrular [32].

### 3.3 Diğer araçlardan alınan temel desenler

- **Prodigy `compare` (`prodi.gy/docs/recipes`):** İki JSONL dosyasını `id` üzerinden eşleştirir (`{id, input: {text}, output: {text}}`). Konum yanlılığını azaltmak için varsayılan olarak hangi çıktının ilk/önerilen gösterileceğini rastgeleleştirir (`--no-random` ile kapatılır) ve `--diff` bayrağıyla görsel fark vurgusu açar [23].
- **FastChat / Chatbot Arena:** İki anonim modelin yanıtını yan yana gösterir; oy seçenekleri `A daha iyi`, `B daha iyi`, `Berabere` ve `İkisi de kötü`dür (unverified). Model adları oy verilene kadar gizlenir; toplu sonuçlardan Bradley-Terry / Elo sıralaması çıkarılır [10][30].
- **Potato:** İkili karşılaştırma ve en iyi-en kötü ölçekleme (BWS) için YAML tabanlı şema kullanır; yerel Flask sunucusuyla çalışır [5][6][29].
- **OpenAssistant:** Çok turlu konuşma ağaçlarında kardeş yanıtları sıralama ve çok eksenli kalite etiketleme yaklaşımını yaygınlaştırdı; barındırılan proje kapandı [7][8].

### 3.4 Karşılaştırma ve tasarım soruları özeti

| Konu | Seçenekler ve piyasa pratiği | Bu uygulama için karar |
|---|---|---|
| **İkili vs sıralama vs eksen başına Likert** | İkili en hızlı ve en tutarlıdır; 3+ adayda sıralama gerekir; HelpSteer2/UltraFeedback 0–4 Likert ile çok boyutlu ödül modeli eğitir [17][18]. | İkili mod varsayılan; 3+ aday varsa otomatik sıralama; isteğe bağlı eksen başına 0–4 Likert paneli (rubrikten gelir). |
| **Beraberlik ve "ikisi de kötü"** | Label Studio `<Pairwise>` ikisini de doğrudan desteklemez [22][32]; Chatbot Arena ve HelpSteer2-Preference (`0` = eşit) destekler [18]. | Beş açık karar: `A`, `B`, `Berabere`, `İkisi de kötü`, `Atla`; ayrıca isteğe bağlı `-3..+3` tercih gücü. Sıralamada eşit sıra ve aday başına "kötü" işareti. |
| **Konum yanlılığı (rastgele yan)** | Prodigy `compare` varsayılan olarak rastgeleleştirir [23]; FastChat'te uzunluk ve konum yanlılığı belgelenmiştir [30]. | Her kayıt için deterministik tohumlu (seeded) sağ/sol karıştırma; model adları karar öncesi gizli; gerçek gösterim sırası `displayOrder` olarak kaydedilir. |
| **Güvenli Markdown ve kod çizimi** | Argilla'da `v-html` kaynaklı depolanmış XSS (#5877) ve çift çizim (#5629) yaşandı [25]. | Sıfır `dangerouslySetInnerHTML`. Saf TypeScript AST ayrıştırıcısı yalnızca React düğümleri üretir; ham HTML her zaman düz metin olarak kaçışlanır. `M` tuşuyla ham metin/Markdown geçişi. |
| **Uzun yanıtları yan yana gösterme** | Label Studio flexbox içinde `<List>` bozulması (#7536) ve Argilla iframe yükseklik hatası (#5520) yaşandı [25][27]. | `iframe` yok. Geniş ekranda `grid-template-columns: 1fr 1fr`, her panel bağımsız `overflow-y: auto` ve yapışkan başlık; isteğe bağlı eşzamanlı kaydırma; 900 px altında üst üste dizilim. |
| **Gerekçe metni (rationale)** | HelpSteer2-Preference ve UltraFeedback her kararla metinsel gerekçe saklar [17][18]. | Tek satırda açılan gerekçe kutusu + hızlı hata etiketi çipleri (halüsinasyon, eksik, talimat ihlali, biçim, güvenlik). |
| **Daha iyi yanıt düzenleme** | Label Studio'da Markdown düzenleme eksiklikleri (#8676, #9207) istendi [28]. | Aday A veya B'den tek tıkla kopyalanan "Daha iyi yanıt" düzenleyicisi (ham düzenle + güvenli önizleme); dışa aktarmada istenirse `chosen` olarak kullanılır. |
| **Rubrik / yönerge gösterimi** | Argilla'da yönergelerde Markdown eksikliği (#5817), Label Studio'da yönerge isteği (#5739) açıldı [26][28]. | `<dosya>.rubric.md` (veya klasörde `rubric.md`) dosyası `G` kısayoluyla açılan yan çekmecede güvenli Markdown olarak çizilir. |
| **Değerlendiriciler arası uyum (IAA)** | Argilla'da rastgele `pos_label` seçen uyum/metrik hatası (#5873) yaşandı [25]. | Deterministik Saf Node hesabı: yüzde uyum, Cohen's kappa (2 kişi), Krippendorff's alpha (≥2 kişi veya sıralı Likert) ve anlaşmazlık listesi. |

## 4 Kullanıcı sorunları ve çözümleri

Aşağıdaki 14 sorunun tamamı gerçek GitHub kayıtlarıdır (tüm bağlantılar bu oturumda açılan GitHub arama sayfalarından doğrulandı) [25]–[30].

| # | Araç | Kayıt ve tarih | Gerçek kullanıcı sorunu | Uygulamamız bunu nasıl önler |
|---|---|---|---|---|
| 1 | Argilla | [#5877](https://github.com/argilla-io/argilla/issues/5877) (2026-10-10, açık) | Depolanmış XSS: `TextField.vue` Markdown olmayan metni ham `v-html` ile çiziyor [25]. | `dangerouslySetInnerHTML` kesinlikle yok; Markdown ayrıştırıcısı yalnız React öğeleri döndürür, ham HTML düz metin olarak gösterilir. |
| 2 | Argilla | [#5712](https://github.com/argilla-io/argilla/issues/5712) (2024-11-25, kapalı) | `RankingQuestion` sonuçları arayüzden gönderilince doğru kaydedilmiyor [25]. | Sıralama ekrandaki sıra numarasıyla değil kalıcı aday kimliğiyle (`[{id, rank}]`) saklanır; okuma/yazma gidiş-dönüşü Node testli. |
| 3 | Argilla | [#5629](https://github.com/argilla-io/argilla/issues/5629) (2024-10-25, kapalı) | `use_markdown=True` açıkken içerik ekranda iki kez çiziliyor [25]. | Kart başına tek Markdown bileşeni, ham/işlenmiş kip birbirini dışlayan tek durum bayrağı; CDP testiyle doğrulanır. |
| 4 | Argilla | [#5834](https://github.com/argilla-io/argilla/issues/5834) (2025-07-21, kapalı) | Katı `RankingQuestion` tüm seçenekleri sıralamaya zorluyor; kullanıcılar kısmi/seçmeli sıralama istiyor [25]. | Beraberlik (aynı sıra), "ikisi de kötü" ve 3+ adayda kısmi sıralama (sıralanmamış bırakma) desteklenir. |
| 5 | Argilla | [#5743](https://github.com/argilla-io/argilla/issues/5743) (2024-12-10, kapalı) | 0'dan başlayan `RatingQuestion` klavye kısayol dizilimini bozuyor (`0` tuşu klavyede `1..4`'ten uzak) [25]. | Karar tuşları (`1/2/3/4` veya `Q/W/E/R`) ile Likert puan tuşları ayrılır; 0–4 ölçeğinde tuş ipucu her düğmede açıkça yazar. |
| 6 | Argilla | [#5817](https://github.com/argilla-io/argilla/issues/5817) (2025-02-24, kapalı) | Etiketleme yönergeleri (guidelines) Markdown olarak işlenmiyor [26]. | Rubrik çekmecesi yanıt kartlarıyla aynı güvenli Markdown işleyicisini kullanır. |
| 7 | Argilla | [#5873](https://github.com/argilla-io/argilla/issues/5873) (2026-09-23, açık) | İkili metriklerde tohumsuz `random.choice()` nedeniyle aynı girdide 0,0 ile 0,889 arası tutarsız skor çıkıyor [25]. | Tüm uyum metrikleri (Cohen's kappa, Krippendorff's alpha, yüzde uyum) deterministik saf fonksiyonlarla yazılır; rastgelelik yok. |
| 8 | Argilla | [#5520](https://github.com/argilla-io/argilla/issues/5520) (2024-09-20, kapalı) | Sandbox bileşeninde yanlış `iframe` yükseklik hesabı uzun içeriği kesiyor [25]. | `iframe` kullanılmaz; yerel CSS Grid + bağımsız `overflow-y: auto` bölmeleri kullanılır. |
| 9 | Label Studio | [#995](https://github.com/HumanSignal/label-studio/issues/995) (2021-06-01, kapalı) / [#3927](https://github.com/HumanSignal/label-studio/issues/3927) (2023-03-30, açık) | `<Ranker>` etiketi hata veriyor veya arayüzde hiç görünmüyor [27]. | Kırılgan XML şablon motoru yerine bu modüle özel doğrudan React bileşeni yazılır. |
| 10 | Label Studio | [#7536](https://github.com/HumanSignal/label-studio/issues/7536) (2025-05-14, açık) | `<List>` bileşeni flexbox düzeniyle birleşince hiç çizilmiyor [27]. | Sabit ızgara düzeni 800×560 boyutunda 7 dilde (Arapça RTL dahil) CDP ile taşma/görünürlük testinden geçer. |
| 11 | Label Studio | [#1864](https://github.com/HumanSignal/label-studio/issues/1864) (2021-12-22, kapalı) | `<Pairwise>` karşılaştırmasında yalnızca sağ taraf seçilebiliyor [27]. | İki kart aynı simetrik bileşeni paylaşır; hem sol hem sağ seçim ve yer değiştirme (swap) CDP ile test edilir. |
| 12 | Label Studio | [#7230](https://github.com/HumanSignal/label-studio/issues/7230) (2025-03-15, kapalı) / [#9207](https://github.com/HumanSignal/label-studio/issues/9207) (2026-01-19, açık) | Metin bloklarında Markdown çizimi ve `<TextArea>` içinde Markdown düzenleme/önizleme eksikliği [28]. | Yanıt görüntüleyici güvenli Markdown destekler; "Daha iyi yanıt" alanında tek tıkla önizleme/düzenleme geçişi bulunur. |
| 13 | Label Studio | [#4688](https://github.com/HumanSignal/label-studio/issues/4688) (2023-08-24, kapalı) / [#4699](https://github.com/HumanSignal/label-studio/issues/4699) (2023-08-28, açık) | `<Rating>` etiketleri uyarı vermeden atılıyor veya dışa aktarılamıyor [28]. | Şema doğrulayıcı (`checkPreferenceEdit`) her kaydı denetler; dışa aktarmada atlanan kayıtlar uyarı sayacıyla bildirilir, sessiz veri kaybı olmaz. |
| 14 | FastChat | [#3911](https://github.com/lm-sys/FastChat/issues/3911) (2026-07-21, kapalı) | İkili yargılarda yinelenebilir uzunluk yanlılığı ve kendi-kendini tercih (self-preference) yanlılığı [30]. | Kör rastgele yan gösterimi, karar öncesi gizli model adı, görünür karakter/kelime sayacı, kaydedilen `displayOrder` ve yargıç model önerilerinin asla otomatik onaylanmaması. |

Ek gözlem: Potato'da [#44](https://github.com/davidjurgens/potato/issues/44) (2023-04-05, kapalı) kullanıcı puanının sözlük anahtarlarına karışması raporlanmıştır [29]; şemamızda puanlar her zaman sabit `ratings: { "<eksen>": 0..4 }` nesnesinde tutulur. Label Studio'da [#5739](https://github.com/HumanSignal/label-studio/issues/5739) (2024-04-17, açık) yerleşik yönerge paneli talebidir [28]; bizde 1. aşamadan itibaren rubrik çekmecesi vardır.

## 5 Biçimler

Tüm biçim alanları ve en küçük örnekler doğrudan resmî belge veya veri seti kartlarından doğrulandı [15]–[19].

### 5.1 TRL DPO — Standart (açık ve örtük istem)

Kaynak: `huggingface/trl` `docs/source/dataset_formats.md` (`DPOTrainer`: açık istem önerilir) [15].

- **Alanlar:** `prompt` (dize, açık istemde zorunlu), `chosen` (dize), `rejected` (dize). Örtük istemde `prompt` yoktur, istem iki dizenin başındadır.

```json
{"prompt": "The sky is", "chosen": " blue.", "rejected": " green."}
```

### 5.2 TRL DPO — Konuşmalı (Conversational)

Kaynak: `huggingface/trl` `docs/source/dataset_formats.md` [15].

- **Alanlar:** `prompt` (`[{role, content}]` mesaj dizisi, açık istem önerilir), `chosen` (`[{role: "assistant", content}]`), `rejected` (`[{role: "assistant", content}]`). Örtük istemde tüm kullanıcı/asistan turları `chosen` ve `rejected` dizilerinin içindedir.

```json
{
  "prompt": [{"role": "user", "content": "What color is the sky?"}],
  "chosen": [{"role": "assistant", "content": "It is blue."}],
  "rejected": [{"role": "assistant", "content": "It is green."}]
}
```

### 5.3 TRL KTO — Eşleştirilmemiş tercih (Unpaired preference)

Kaynak: `huggingface/trl` `docs/source/dataset_formats.md` (`KTOTrainer`: eşleştirilmemiş veya tercih biçimini kabul eder) [15].

- **Alanlar:** `prompt` (dize veya mesaj listesi), `completion` (dize veya mesaj listesi), `label` (`true` = istenen, `false` = istenmeyen).

```json
{"prompt": "The sky is", "completion": " blue.", "label": true}
```

Konuşmalı KTO örneği [15]:

```json
{
  "prompt": [{"role": "user", "content": "What color is the sky?"}],
  "completion": [{"role": "assistant", "content": "It is green."}],
  "label": false
}
```

### 5.4 TRL Ödül Modellemesi (`RewardTrainer`)

Kaynak: `huggingface/trl` `docs/source/dataset_formats.md` (`RewardTrainer`: örtük istem önerilir; açık istem de desteklenir) [15].

- **Alanlar:** `chosen` ve `rejected` (standart metin veya konuşmalı mesaj listesi).

```json
{
  "chosen": [
    {"role": "user", "content": "What color is the sky?"},
    {"role": "assistant", "content": "It is blue."}
  ],
  "rejected": [
    {"role": "user", "content": "What color is the sky?"},
    {"role": "assistant", "content": "It is green."}
  ]
}
```

### 5.5 Anthropic HH-RLHF

Kaynak: `Anthropic/hh-rlhf` Hugging Face veri seti kartı (`README.md`) [16].

- **Alanlar:** JSONL satırı başına iki dize: `chosen` ve `rejected`. Çok turlu konuşmalar tek dize içinde `\n\nHuman:` ve `\n\nAssistant:` ayraçlarıyla tutulur (ayraç biçimi veri setinin yaygın kullanımıdır, `README.md` yalnızca `chosen`/`rejected` metin çiftini belirtir; tam ayraç dizesi `unverified`) [16].

```json
{
  "chosen": "\n\nHuman: How do I boil an egg?\n\nAssistant: Place the egg in water, bring to a boil, and cook for 9 minutes.",
  "rejected": "\n\nHuman: How do I boil an egg?\n\nAssistant: Put it in a dry pan on high heat."
}
```

### 5.6 UltraFeedback

Kaynak: `openbmb/UltraFeedback` Hugging Face `README.md` [17].

- **Alanlar:** `source` (kaynak veri seti), `id`, `instruction`, `models` (4 model adı dizisi), `completions` (4 nesne: `model`, `principle`, `custom_system_prompt`, `response`, `annotations`). `annotations` altında 4 eksen bulunur: `instruction_following` (`Rating`, `Rationale`), `honesty` (`Rating`, `Rationale`), `truthfulness` (`Type`, `Rationale`, `Rating`, `Rationale For Rating`), `helpfulness` (`Type`, `Rationale`, `Rating`, `Rationale For Rating`) [17]. Not: İkileştirilmiş (binarized) türevlerde ayrıca `overall_score` ve `chosen`/`rejected` alanları kullanılır (`unverified`).

```json
{
  "source": "sharegpt",
  "id": "D2TC9GP_0",
  "instruction": "Give a 2-day Cairo plan for a family.",
  "models": ["model-a", "model-b"],
  "completions": [
    {
      "model": "model-a",
      "principle": "helpfulness",
      "custom_system_prompt": "Be accurate and helpful.",
      "response": "Day 1: Pyramids. Day 2: Museum.",
      "annotations": {
        "instruction_following": [{"Rating": "4", "Rationale": "Covers 2 days clearly."}],
        "honesty": [{"Rating": "5", "Rationale": "No unsupported claims."}],
        "truthfulness": [{"Type": ["0"], "Rationale": "Accurate.", "Rating": "5", "Rationale For Rating": "Factually sound."}],
        "helpfulness": [{"Type": ["1"], "Rationale": "Concise.", "Rating": "4", "Rationale For Rating": "Good overview."}]
      }
    }
  ]
}
```

### 5.7 HelpSteer2 (Çok öznitelikli ve Tercih alt kümesi)

Kaynak: `nvidia/HelpSteer2` Hugging Face `README.md` [18].

- **Çok öznitelikli biçim alanları:** `prompt` (çok turlu ise `<extra_id_1>Assistant` ve `<extra_id_1>User` ayraçlı), `response`, `helpfulness`, `correctness`, `coherence`, `complexity`, `verbosity` (her biri `0..4` tam sayı; ardışık satırlar aynı istemi paylaşır) [18].

```json
{
  "prompt": "What is C#?",
  "response": "C# is an object-oriented language developed by Microsoft for .NET.",
  "helpfulness": 3,
  "correctness": 4,
  "coherence": 4,
  "complexity": 2,
  "verbosity": 1
}
```

- **HelpSteer2-Preference alanları (1 Ekim 2024 eklentisi):** `split`, `prompt`, `response_1`, `response_2`, `preference_strength` (`-3`: Yanıt 1 çok daha iyi … `0`: eşit … `+3`: Yanıt 2 çok daha iyi), `preference_statement`, `preference_elaboration` [18].

```json
{
  "split": "train",
  "prompt": "Define signal.",
  "response_1": "A signal carries information.",
  "response_2": "A signal is a function conveying information, described by amplitude, frequency, and phase.",
  "preference_strength": 2,
  "preference_statement": "@Response 2 is better than @Response 1.",
  "preference_elaboration": "Response 2 defines key properties accurately."
}
```

### 5.8 OpenAI Tercih İnce Ayar (DPO) JSONL

Kaynak: `openai/openai-cookbook` `examples/Fine_tuning_direct_preference_optimization_guide.ipynb` [19].

- **Alanlar:** `input` (`{ messages: [{role, content}], tools?, parallel_tool_calls? }`), `preferred_output` (tek elemanlı asistan mesaj dizisi `[{role: "assistant", content}]`), `non_preferred_output` (tek elemanlı asistan mesaj dizisi) [19].

```json
{
  "input": {
    "messages": [
      {"role": "system", "content": "You are a customer-support assistant."},
      {"role": "user", "content": "When will my order arrive?"}
    ]
  },
  "preferred_output": [
    {"role": "assistant", "content": "I would be happy to check that for you. Could you share your order number?"}
  ],
  "non_preferred_output": [
    {"role": "assistant", "content": "Send order number."}
  ]
}
```

### 5.9 İçe ve dışa aktarma eşlemesi

| Biçim | İçe aktarma (1. aşama) | Dışa aktarma (1. aşama) | Not |
|---|---|---|---|
| Genel JSONL (`id`, `prompt`, `responses`/`candidates` veya `response_a`/`response_b`) | Evet | Yan dosya `.pref.json` | Ana girdi biçimi |
| TRL DPO (standart ve konuşmalı) | Evet (`chosen`+`rejected` aday çifti olarak yüklenir) | Evet | `berabere`/`ikisi de kötü` atlanır ve uyarı sayacı artar; `editedResponse` varsa isteğe bağlı `chosen` olur |
| TRL KTO (standart ve konuşmalı) | Evet (tek adaylı puanlama olarak) | Evet | Kazanan `true`, kaybeden `false`; `ikisi de kötü` her iki aday için `false` üretir (veri kaybı yok) |
| TRL Reward (`chosen`/`rejected`) | Evet | Evet (TRL DPO örtük istem seçeneğiyle) | Aynı şema |
| OpenAI DPO JSONL | Evet | Evet | Çok turlu `messages` korunur |
| HelpSteer2 (5 öznitelik + tercih) | Evet (ardışık aynı istemli satırları eşler) | Evet (JSONL) | 0–4 ölçek ve `-3..+3` tercih gücü birebir eşlenir |
| Anthropic HH-RLHF | Evet (`\n\nHuman:`/`\n\nAssistant:` ayrıştırma) | 2. aşama | Okuma yeterli; yeni eğitimlerde TRL/OpenAI tercih edilir |
| UltraFeedback | Evet (4 adayı sıralama/puanlama için açar) | 2. aşama | Çok adaylı içe aktarma |

## 6 Önerilen mimari

Mevcut VERI-ETIKETLEME mimarisi (`electron/audio-labels.js`, `electron/audio-labels-ipc.js`, `electron/prelabel.js`, `src/modules/audio/`) birebir izlenir. Yeni ağır bağımlılık eklenmez (`package.json` yalnız `react` ve `react-dom` içerir).

### 6.1 Dosyalar ve süreç ayrımı

| Parça | Konum | Sorumluluk |
|---|---|---|
| Çekirdek veri katmanı | `electron/preference.js` (Electron'suz, Node testli) | JSONL/JSON girdi okuyucu (TRL, OpenAI, HelpSteer2, UltraFeedback, HH-RLHF, genel şema), deterministik yan karıştırma, `<dosya>.pref.json` yan dosya okuma/yazma + çakışma denetimi (`LABEL_CONFLICT`) + geçici dosya yeniden adlandırma, `checkPreferenceEdit`, dışa aktarıcılar (TRL DPO/KTO/RM, OpenAI DPO, HelpSteer2), kanca yanıt doğrulama, IAA (yüzde uyum, Cohen's kappa, Krippendorff's alpha). |
| IPC katmanı | `electron/preference-ipc.js` | Yerel dosya/klasör seçme pencereleri, dosya yolları ve oturum durumunu ana süreçte tutma, sayfa isteklerini doğrulama, kanca yaşam döngüsü (`will-quit` kapanışı). Sayfa asla dosya yolu göndermez. |
| Köprü | `electron/preload.cjs` + `src/bridge.ts` | `window.bridge.pref*` çağrıları ve TypeScript tipleri. |
| Güvenli Markdown | `src/modules/text-multimodal/markdown.ts` (DOM'suz, Node testli) | Sıfır bağımlılıklı AST ayrıştırıcı: başlık, paragraf, kalın/italik, liste, alıntı, basit tablo, satır içi kod, üç tırnaklı kod bloğu, yalnız `http://`/`https://` bağlantıları. Ham HTML daima kaçışlanır (`dangerouslySetInnerHTML` yok). |
| Ekran ve durum | `src/modules/text-multimodal/` (`Screen.tsx`, `store.ts`, `CompareView.tsx`, `RubricDrawer.tsx`) | `src/screens.ts` içine `text-multimodal` kaydı; `PlannedSlots` ile `preference` hazır, `nlp`/`vlm-agent`/`time-series` planlı kalır. |

### 6.2 Yan dosya veri modeli (`<veri-dosyası>.pref.json`)

Girdi dosyasına (`prompts.jsonl`) asla dokunulmaz. Etiketler aynı klasörde `<veri-dosyası>.pref.json` yan dosyasına UTF-8 (2 boşluk girinti) yazılır. `electron/audio-labels.js` kalıbı uygulanır:

- `format !== "veri-etiketleme-preference"` veya bozuk JSON ise dosya başka programındır: salt okunur açılır, üzerine yazılmaz (`LABEL_INVALID`).
- Kayıttan önce dosya yeniden okunur; açılıştaki `stamp` (değişme zamanı + boyut) değiştiyse yazılmaz (`LABEL_CONFLICT`, ekranda "Diskten yeniden yükle").
- Bilinmeyen üst düzey alanlar ve kayıt alanları korunur. Geçici dosya + atomik yeniden adlandırma kullanılır.
- Etiketlenmemiş veri seti için boş yan dosya oluşturulmaz.

Örnek `<dosya>.pref.json`:

```json
{
  "format": "veri-etiketleme-preference",
  "version": 1,
  "sourceFile": "prompts.jsonl",
  "annotatorId": "local-default",
  "shuffleSeed": "a4f9c2e1",
  "rubricFile": "prompts.rubric.md",
  "aspects": ["helpfulness", "correctness", "coherence", "complexity", "verbosity"],
  "scale": { "min": 0, "max": 4 },
  "items": {
    "item_001": {
      "displayOrder": ["c2", "c1"],
      "blindRevealed": false,
      "decision": "left",
      "winnerId": "c2",
      "strength": 2,
      "ranking": [
        { "id": "c2", "rank": 1, "bad": false },
        { "id": "c1", "rank": 2, "bad": false }
      ],
      "ratings": {
        "c2": { "helpfulness": 4, "correctness": 4, "coherence": 4, "complexity": 2, "verbosity": 2 },
        "c1": { "helpfulness": 2, "correctness": 3, "coherence": 3, "complexity": 1, "verbosity": 1 }
      },
      "tags": ["missing_detail"],
      "rationale": "Sol yanıt (c2) tüm uç durumları kapsıyor ve kod örneği çalışıyor.",
      "editedResponse": null,
      "source": "manual",
      "review": "accepted",
      "updatedAt": "2026-12-02T19:30:00.000Z",
      "suggestion": {
        "modelId": "local-judge",
        "modelVersion": "judge@12ab34cd",
        "winnerId": "c2",
        "strength": 2,
        "score": 0.87,
        "rationale": "c2 daha eksiksiz."
      }
    }
  }
}
```

Not: `decision` ekrandaki yan yerine her zaman kalıcı `winnerId` (`"c2"`) veya `"tie"` / `"both_bad"` / `"skip"` olarak normalleştirilir; `displayOrder` konumu ayrı kaydeder. Böylece konum yanlılığı sonradan ölçülebilir ve rastgeleleştirme değişse bile etiket bozulmaz.

### 6.3 Büyük dosyalar ve performans

- JSONL dosyası ana süreçte satır satır akışla (`readline`) taranıp yalnız bayt ofset dizini (`offsets: number[]`, en çok 200.000 kayıt; fazlası kesilir ve uyarı verilir) bellekte tutulur.
- Ekrana yalnızca açık olan tek kaydın (Focus view) metni gönderilir (`pref:open-item`); 100 MB'lık JSONL dosyası bile ön yüzde bellek şişirmez.
- Uzun yanıtlarda (örneğin 50 KB kod/metin) her yanıt kutusu kendi `overflow-y: auto` konteynerinde kayar; Markdown AST `useMemo` ile önbelleklenir.

### 6.4 Model yardımı kancası (ön-etiketleme sözleşmesi)

Mevcut `electron/prelabel.js` aktarımları (`httpHook` yalnız loopback `127.0.0.1`/`localhost`/`[::1]`, `stdioHook` `<python> -u <betik> --stdio`) yeniden kullanılır. Uygulamada model yoktur, indirilmez.

- **`info` yanıtı:** `{ schemaVersion: 1, modelId, modelVersion, runtime?, tasks: ["pairwise" | "ranking" | "rating" | "critique"] }`
- **`predict` isteği:** `{ schemaVersion: 1, kind: "preference", itemId, prompt, candidates: [{ id, text }], aspects?, rubricText?, tasks }` (adaylar rastgeleleştirilmiş `displayOrder` sırasıyla gider; model adı kancaya gönderilmez ki kendi-kendini tercih yanlılığı azaltılsın).
- **`predict` yanıtı:** `{ schemaVersion: 1, modelId, modelVersion, suggestion: { winnerId?, strength?, ranking?, ratings?, rationale?, score? } }`; hata: `{ schemaVersion: 1, error }`.
- **Onay kuralı:** Kancadan gelen öneri `source: "auto"`, `review: "pending"` rozetiyle gösterilir; insan onaylamadan (`Enter` / "Öneriyi kabul et") dışa aktarmaya girmez.

### 6.5 IPC kanalları

| Kanal | Yön | Görev |
|---|---|---|
| `pref:pick-dataset` | sayfa → ana | JSONL/JSON dosyası seçer; ofset dizini + yan dosya + varsa `<dosya>.rubric.md` yükler; `{ sessionId, count, formatDetected, labeledCount, hasRubric, readOnly, error?, warnings }` döner. |
| `pref:pick-rubric` | sayfa → ana | Ayrı `.md`/`.txt` rubrik dosyası seçer ve metnini döner (en çok 512 KB). |
| `pref:open-item` | sayfa → ana | `{ sessionId, index }` → o kaydın istemi, karıştırılmış adayları (model adları maskeli), mevcut etiketi ve varsa önerisi. |
| `pref:save` | sayfa → ana | `{ sessionId, itemId, stamp, patch }` → doğrulama + yeniden okuma çakışma denetimi + atomik yazım → `{ stamp }`. |
| `pref:reload` | sayfa → ana | `{ sessionId }` → `LABEL_CONFLICT` sonrası yan dosyayı diskten yeniden yükler. |
| `pref:export` | sayfa → ana | `{ sessionId, target: "trl-dpo" | "trl-dpo-chat" | "trl-kto" | "trl-reward" | "openai-dpo" | "helpsteer2", options }` → yerel kayıt yeri diyalogu + yeni `<kaynak>_<hedef>` klasörüne yazım + uyarı raporu. |
| `pref:compare-annotators` | sayfa → ana | Aynı veri seti için 2+ `.pref.json` yan dosyası seçer → `{ annotators, overlap, percentAgreement, cohenKappa, krippendorffAlpha, conflicts }`. |
| `pref:hook-pick-script` / `pref:hook-pick-python` / `pref:hook-connect` / `pref:hook-disconnect` / `pref:hook-predict` | sayfa → ana | Mevcut `prelabel` / `audiolab` kanca kalıbıyla yerel yargıç kancasına bağlanır ve açık kayıt için öneri ister. |

### 6.6 Ekran düzeni ve klavye kısayolları

```text
+------------------------------------------------------------------------+
| [Dosya aç] prompts.jsonl  12 / 250  (● Kaydedildi)  [Rubrik G] [Dışa]  |
+------------------------------------------------------------------------+
| İstem (Prompt / Sohbet Geçmişi — daraltılabilir, güvenli Markdown)     |
+-----------------------------------+------------------------------------+
| Yanıt A (1.240 krk) [Ham M][Büyüt]| Yanıt B (980 krk)  [Ham M][Büyüt]  |
|  (bağımsız dikey kaydırma,        |  (bağımsız dikey kaydırma,         |
|   güvenli Markdown + kod bloğu,   |   güvenli Markdown + kod bloğu,    |
|   kod blokları daima dir="ltr")   |   kod blokları daima dir="ltr")    |
+-----------------------------------+------------------------------------+
| Karar: [1: A] [2: B] [3: Berabere] [4: İkisi de kötü] [5: Atla]       |
| Güç (-3..+3) | [Eksen puanları v] | [Daha iyi yanıt düzenle E]         |
| Hata çipleri | Gerekçe metni...                        [Önceki] [Sonr.]|
+------------------------------------------------------------------------+
```

- 900 px altında (800×560 hedef pencere) iki yanıt sütunu dikey yığına döner veya sekme/bölünmüş görünümle taşmadan sığar; tüm kenar/boşluk kuralları CSS mantıksal özellikleriyle (`padding-inline`, `margin-inline-start`, `text-align: start`) yazılır.
- **Klavye kısayolları (`e.code`; metin kutusunda yalnız `Ctrl+S`, `Ctrl+Enter`, `Esc` çalışır):**
  - `1` / `2`: Sol (A) veya Sağ (B) yanıtı seç
  - `3`: Berabere (`tie`)
  - `4`: İkisi de kötü (`both_bad`)
  - `5`: Atla (`skip`)
  - `Enter` / `Ctrl+Enter`: Kaydet ve sonraki etiketsiz/sıradaki kayda geç
  - `A` / `D` veya `Alt+←` / `Alt+→`: Önceki / sonraki kayıt
  - `M`: Ham metin ↔ Güvenli Markdown görünümü
  - `G`: Rubrik / yönerge çekmecesini aç/kapat
  - `R`: Gerekçe kutusuna odaklan
  - `E`: "Daha iyi yanıt düzenle" çekmecesini aç/kapat
  - `Ctrl+Z` / `Ctrl+Y` (`Ctrl+Shift+Z`): Geri al / yinele (100 adım)
  - `Ctrl+S`: Hemen kaydet (ayrıca son değişiklikten 0,5 sn sonra otomatik kayıt)
  - `Ctrl+U`: Veri seti aç

### 6.7 Bağımlılık değerlendirmesi

1. aşamada **hiç yeni npm veya Python paketi eklenmez**. `markdown.ts` saf TypeScript (~200 satır) olarak yazılır ve Node testleriyle doğrulanır. 2. aşamada tam GFM sözdizimi renklendirmesi gerekirse yalnız lisansı doğrulanmış küçük bir kütüphane ayrıca onaylanarak değerlendirilir.

## 7 Aşamalı plan

### 1. aşama (şimdi yapılacak en küçük yararlı sürüm)

1. `electron/preference.js` + `electron/preference.test.js`:
   - Akışlı JSONL/JSON dizinleme (genel şema + TRL DPO/KTO + OpenAI DPO + HelpSteer2 + HH-RLHF + UltraFeedback okuma).
   - Deterministik tohumlu yan karıştırma ve `displayOrder` kaydı.
   - `<dosya>.pref.json` yan dosya okuma/yazma, `LABEL_CONFLICT` çakışma denetimi, bilinmeyen alan koruması, atomik yazım.
   - Dışa aktarma: TRL DPO (standart + konuşmalı), TRL KTO, TRL Reward, OpenAI DPO JSONL, HelpSteer2 JSONL (uyarı sayaçlarıyla).
   - Kanca `info`/`predict` doğrulama ve temel 2-kişilik yüzde uyum + Cohen's kappa hesabı.
2. `electron/preference-ipc.js`, `electron/preload.cjs`, `src/bridge.ts`, `electron/main.js` kaydı.
3. `src/modules/text-multimodal/markdown.ts` + `markdown.test.ts`: XSS'e kapalı güvenli Markdown/kod işleyicisi.
4. `src/modules/text-multimodal/` ekranı (`Screen.tsx`, `store.ts`, `CompareView.tsx`, `RubricDrawer.tsx`) ve `src/screens.ts` bağlantısı:
   - İkili karşılaştırma (`A`, `B`, `Berabere`, `İkisi de kötü`, `Atla`), isteğe bağlı `-3..+3` tercih gücü.
   - 3+ adaylı kayıtlarda sıra numarası/yukarı-aşağı taşıma (beraberlik ve "kötü" işaretiyle).
   - İsteğe bağlı eksen başına 0–4 Likert puanı (HelpSteer2 varsayılan 5 ekseni veya rubrik eksenleri).
   - Gerekçe metni, hata etiketi çipleri, "Daha iyi yanıt düzenle" paneli, rubrik çekmecesi, kör/açık model adı, ham/Markdown geçişi, isteğe bağlı yargıç model kancası.
   - 7 dil sözlüğü (`tr`, `en`, `zh`, `ru`, `hi`, `de`, `ar` RTL) ve `CODE_MAP.md` güncellemesi.

### 2. aşama ve sonrası

- **2. aşama:** Kelime/satır düzeyinde görsel fark görünümü (`--diff` benzeri), eşzamanlı kaydırma, çoklu değerlendirici (`≥3` kişi) Krippendorff's alpha ve anlaşmazlık çözüm (adjudication) görünümü, klasör boyu toplu yargıç ön-etiketleme (`prelabels.jsonl` devamlılık kalıbıyla), örnek yerel yargıç kanca betiği (model indirmez), UltraFeedback tam dışa aktarımı ve çok turlu mesaj bazlı etiketleme.
- **3. aşama:** `quality/label-consistency` modülünde konum yanlılığı (sol/sağ kazanma oranı) ve uzunluk yanlılığı (uzun yanıt kazanma oranı) denetim raporu; çok kipli (görüntü + metin) VLM tercih karşılaştırması (`vlm-agent` ile ortak).

### Bilinçli kapsam dışı

- Uygulama içine LLM veya ödül modeli gömmek, indirmek veya eğitim (`DPOTrainer` / `KTOTrainer`) çalıştırmak.
- Sunucu, kullanıcı hesapları, bulut senkronizasyonu veya kitle kaynaklı işgücü yönetimi (yerel tek kullanıcı / yerel dosya paylaşımı).
- Ham HTML veya betik çalıştıran canlı önizleme / `iframe` (güvenlik ve CSP nedeniyle yasak).
- Canlı iki API'ye eşzamanlı istek atıp Chatbot Arena gibi sohbet üretmek (uygulama mevcut üretilmiş yanıtları etiketler; üretim dışarıda yapılır).

## 8 Test planı

Sahte veri veya geçiştirme yok; gerçek JSONL dosyaları, gerçek Markdown girdileri ve derlenmiş Electron uygulaması üstünde CDP denemeleri kullanılır.

### 8.1 Node birim testleri (`npm test`)

1. **`electron/preference.test.js`:**
   - **Girdi okuma (6 biçim):** Genel ikili/3-adaylı JSONL, TRL DPO (standart ve konuşmalı), OpenAI DPO JSONL, HelpSteer2 (4 ardışık satır → 2 ikili görev), HH-RLHF (`\n\nHuman:`/`\n\nAssistant:` 2 turlu), UltraFeedback (4 adaylı); bozuk JSON satırı atlanmadan hata veya uyarı sayacıyla yakalanır.
   - **Konum yanlılığı karıştırması:** Aynı tohumla 1000 ikili kayıtta sol/sağ dağılımı `%45–%55` bandında ve tekrar okunduğunda %100 deterministik; `displayOrder` değişse de `winnerId` aynı kalır.
   - **Yan dosya ve çakışma (`audio-labels.test.js` gibi):** Yabancı JSON (`format` yok) salt okunur açılır ve bayt bayt korunur; dışarıdan değiştirilen/silinen yan dosyada `LABEL_CONFLICT` döner; bilinmeyen üst ve kayıt alanları gidiş-dönüşte korunur; etiketsiz oturum boş dosya oluşturmaz.
   - **Dışa aktarma sayıları:** 5 kayıtlı örnek kümede (`2× A/B`, `1× tie`, `1× both_bad`, `1× editedResponse`):
     - TRL DPO çıktısı tam **3 satır** (edited dahil) ve `skippedTie: 1`, `skippedBothBad: 1` uyarısı verir.
     - TRL KTO çıktısı tam **8 satır** (`2× (T+F)` + `1× edited (T+F)` + `1× both_bad (F+F)`, `tie` atlanır: `skippedTie: 1`).
     - OpenAI DPO çıktısı her satırda `input.messages`, `preferred_output` (uzunluk 1) ve `non_preferred_output` (uzunluk 1) doğrular.
     - HelpSteer2 çıktısı puanlanmış her aday için 5 tamsayı alanı (`0..4`) ve tercih dosyası için `preference_strength` (`-3..+3`) doğrular.
   - **IAA metrikleri:** İki değerlendiricinin 10 kayıtta 8'inde anlaştığı sabit vektörde yüzde uyum = `0.80` ve Cohen's kappa beklenen elle hesaplanmış değerle `1e-6` içinde eşleşir; aynı girdi iki kez çağrılınca birebir aynı sonucu verir (determinizm).
   - **Kanca sözleşmesi:** Loopback dışı URL reddedilir (`HOOK_URL_INVALID`), gerçek yerel Node HTTP sunucusu ve Python stdio betiğiyle öneri alınır, gelen öneri `review: "pending"` kalır ve onaylanmadan dışa aktarmaya girmez.
2. **`src/modules/text-multimodal/markdown.test.ts`:**
   - `<script>alert(1)</script>`, `<img src=x onerror=alert(1)>`, `[x](javascript:alert(1))` girdilerinin hiçbirinde yürütülebilir düğüm veya `javascript:` bağlantısı üretilmez; ham etiketler düz metin düğümü olarak çıkar.
   - Fenced kod blokları, iç içe listeler, başlıklar ve basit tablolar doğru AST düğümlerine çevrilir; 100 KB uzunluktaki bozuk/kapanmamış kod bloğu doğrusal sürede (< 50 ms) işlenir.

### 8.2 Uygulamada uçtan uca deneme (CDP — derlenmiş `dist/`, üretim CSP'si açık)

Claude'un CDP ile koşturacağı somut senaryolar:
1. **Klasik ikili akış ve kalıcılık:** 6 kayıtlı gerçek JSONL (uzun 15 KB yanıt, kod bloğu, XSS yükü ve 3 adaylı bir kayıt içerir) açılır → kayıt sayacı `1 / 6` okunur; `1` ile seçim, gerekçe yazımı, `Ctrl+Enter` ile `2 / 6`'ya geçiş; uygulama kapatılıp yeniden açıldığında 1. kaydın kararı ve gerekçesi birebir geri gelir; kaynak `.jsonl` dosyasının SHA-256 özeti değişmez.
2. **XSS güvenlik denetimi:** İçinde `<img src=x onerror="window.__xss=1">` ve `<script>window.__xss=2</script>` geçen yanıt ekranda açılır → `window.__xss === undefined`, DOM'da `<script>` veya `onerror` özniteliği sayısı `0`, ham metin kullanıcıya kaçışlı görünür; `M` tuşu ham/Markdown arasında 0 çift çizimle geçiş yapar.
3. **Beraberlik, ikisi de kötü, düzenleme ve dışa aktarma:** 4 kayıt işaretlenir (`A`, `tie`, `both_bad`, `editedResponse`), ardından TRL DPO ve TRL KTO dışa aktarımı çalıştırılır → diskte oluşan `.jsonl` satır sayıları beklenen sayılarla (`DPO: 2`, `KTO: 6`) birebir uyuşur ve uyarı sayıları ekranda görünür.
4. **Çakışma koruması:** Açık oturum varken `.pref.json` dosyası dışarıdan değiştirilir → yeni değişiklikte `LABEL_CONFLICT` uyarısı görünür, dosya ezilmez; "Diskten yeniden yükle" tıklandığında diskteki değer gelir.
5. **Yerel yargıç kancası:** Sabit yanıt veren test Python `--stdio` betiğine bağlanılır → öneri rozeti görünür, dışa aktarmada onaylanmamış öneri `0` satır üretir; kabul edilince `1` satır üretir; çıkışta Python süreci `0` kalır.
6. **7 dil ve 800×560 düzen:** `tr, en, zh, ru, hi, de, ar` dillerinde 800×560 pencerede yatay taşma `0`, ham i18n anahtarı `0`, konsol hatası `0`; `ar` dilinde `<html dir="rtl">` iken `<pre><code>` bloklarının hesaplanan yönü `ltr` kalır.

## 9 Açık sorular

1. **Tek dosya mı, klasör mü?** 1. aşamada kullanıcı tek bir `.jsonl`/`.json` dosyası mı seçsin (`prompts.jsonl` → yanında `prompts.pref.json`), yoksa 2B/ses editörlerindeki gibi bir klasör içindeki tüm `.jsonl` dosyaları mı listelensin?
2. **Varsayılan Likert eksenleri:** Rubrik dosyası yoksa eksen puanlama paneli kapalı mı başlasın, yoksa HelpSteer2'nin 5 ekseni (`helpfulness`, `correctness`, `coherence`, `complexity`, `verbosity`, 0–4) varsayılan şablon olarak tek tıkla mı açılsın?
3. **Düzenlenen yanıt (`editedResponse`) dışa aktarma kuralı:** Kullanıcı daha iyi bir yanıt yazdığında TRL DPO / OpenAI dışa aktarımında `chosen = editedResponse` ve `rejected = seçilen/diğer aday` çifti mi üretilsin, yoksa ayrı bir SFT dosyasına mı yazılsın?
4. **Kör modda model adı gösterimi:** Karar verildikten sonra model adının otomatik açılması mı (Chatbot Arena gibi), yoksa oturum bitene kadar gizli kalması mı tercih edilir?
5. **Çoklu değerlendirici (IAA) yeri:** İki `.pref.json` yan dosyasını karşılaştırma ekranı 1. aşamada `preference` içinde küçük bir pencere olarak mı yer alsın, yoksa doğrudan `quality/label-consistency` slotuna mı bırakılsın?

## 10 Kaynaklar

Durum: `(checked)` bu araştırmada açılıp doğrudan okunan kaynak; `(unverified)` yalnız arama özeti, ikinci el bilgi veya bellekten çıkarım.

1. Argilla `LICENSE` (Apache-2.0): https://raw.githubusercontent.com/argilla-io/argilla/HEAD/LICENSE (checked)
2. Argilla sürümleri (`v2.8.0`, 2025-03-11): https://github.com/argilla-io/argilla/releases (checked)
3. Label Studio `LICENSE` (Apache-2.0): https://raw.githubusercontent.com/HumanSignal/label-studio/HEAD/LICENSE (checked)
4. Label Studio sürümleri (`1.23.2`, 2026-09-29): https://github.com/HumanSignal/label-studio/releases (checked)
5. Potato `LICENSE` (GPL-3.0): https://raw.githubusercontent.com/davidjurgens/potato/HEAD/LICENSE (checked)
6. Potato sürümleri (`v2.15.0`, 2026-12-02): https://github.com/davidjurgens/potato/releases (checked)
7. OpenAssistant `LICENSE` (Apache-2.0): https://raw.githubusercontent.com/LAION-AI/Open-Assistant/HEAD/LICENSE (checked)
8. OpenAssistant deposu (arşiv bayrağı denetimi): https://github.com/LAION-AI/Open-Assistant (checked)
9. FastChat `LICENSE` (Apache-2.0): https://raw.githubusercontent.com/lm-sys/FastChat/HEAD/LICENSE (checked)
10. FastChat sürümleri (`v0.2.36`, 2024-02-11): https://github.com/lm-sys/FastChat/releases (checked)
11. LabelLLM `LICENSE` (Apache-2.0): https://raw.githubusercontent.com/opendatalab/LabelLLM/HEAD/LICENSE (checked)
12. LabelLLM sürümleri: https://github.com/opendatalab/LabelLLM/releases (checked)
13. Langfuse `LICENSE` (MIT Expat + `ee/LICENSE`): https://raw.githubusercontent.com/langfuse/langfuse/HEAD/LICENSE (checked)
14. Langfuse sürümleri (`v4.92.0`, 2026-12-02): https://github.com/langfuse/langfuse/releases (checked)
15. Hugging Face TRL veri seti biçimleri (`dataset_formats.md` — DPO, KTO, Reward): https://raw.githubusercontent.com/huggingface/trl/HEAD/docs/source/dataset_formats.md (checked)
16. Anthropic HH-RLHF veri seti kartı (`README.md`): https://huggingface.co/datasets/Anthropic/hh-rlhf/raw/main/README.md (checked)
17. OpenBMB UltraFeedback veri seti kartı (`README.md`): https://huggingface.co/datasets/openbmb/UltraFeedback/raw/main/README.md (checked)
18. NVIDIA HelpSteer2 veri seti kartı (`README.md` — 5 öznitelik ve Preference alt kümesi): https://huggingface.co/datasets/nvidia/HelpSteer2/raw/main/README.md (checked)
19. OpenAI Cookbook DPO ince ayar kılavuzu (`preferred_output` / `non_preferred_output`): https://raw.githubusercontent.com/openai/openai-cookbook/HEAD/examples/Fine_tuning_direct_preference_optimization_guide.ipynb (checked)
20. Argilla etiketleme arayüzü, kısayollar, öneriler, Focus/Bulk görünümü: https://docs.argilla.io/latest/how_to_guides/annotate/ (checked)
21. Argilla veri seti ayarları (`RankingQuestion`, `RatingQuestion`, `TextQuestion`, `ChatField`, `Guidelines`, `TaskDistribution`): https://docs.argilla.io/latest/how_to_guides/dataset/ (checked)
22. Label Studio `<Pairwise>` etiketi belgesi: https://labelstud.io/tags/pairwise (checked)
23. Prodigy tarifleri (`compare`, `--no-random`, `--diff`): https://prodi.gy/docs/recipes (checked)
24. Label Studio `<Ranker>` etiketi belgesi ve örnek sonuç JSON'ları: https://labelstud.io/tags/ranker (checked)
25. Argilla GitHub sorun araması (`#5877`, `#5873`, `#5834`, `#5743`, `#5712`, `#5629`, `#5520`, `#5198`): https://github.com/argilla-io/argilla/issues?q=RankingQuestion+OR+RatingQuestion+OR+use_markdown+OR+shortcut (checked)
26. Argilla GitHub sorun araması (`#5817`, `#5861`, `#5718`): https://github.com/argilla-io/argilla/issues?q=is%3Aissue+guidelines+OR+agreement+OR+undo+OR+tie+OR+random (checked)
27. Label Studio GitHub sorun araması (`#7536`, `#3927`, `#1864`, `#995`): https://github.com/HumanSignal/label-studio/issues?q=is%3Aissue+Ranker+OR+Pairwise+OR+RLHF (checked)
28. Label Studio GitHub sorun araması (`#9207`, `#8676`, `#7230`, `#5739`, `#4699`, `#4688`): https://github.com/HumanSignal/label-studio/issues?q=is%3Aissue+markdown+OR+%22side+by+side%22+OR+rating (checked)
29. Potato GitHub sorun araması (`#44`, `#58`, `#139`): https://github.com/davidjurgens/potato/issues?q=is%3Aissue+pairwise+OR+ranking+OR+best-worst+OR+markdown+OR+shortcut (checked)
30. FastChat GitHub sorun araması (`#3911`, `#3956`, `#3930`): https://github.com/lm-sys/FastChat/issues?q=is%3Aissue+arena+OR+bias+OR+vote+OR+tie+OR+markdown (checked)
31. Yerel `label_studio` 1.23.2 şablonları (`annotation_templates/generative-ai/llm-ranker/config.yml`, `human-feedback-collection/config.yml`, `response-grading/config.yml`, `chat/chat_rlhf/config.yml`): yerel kurulum dosyaları (checked)
32. Yerel `label_studio_sdk` 2.1.2 denetim etiketleri (`label_interface/control_tags.py`: `PairwiseTag`, `RankerTag`): yerel kurulum dosyası (checked)
33. Labelbox RLHF ve tercih sıralaması (arama özeti): https://labelbox.com/ (unverified)
