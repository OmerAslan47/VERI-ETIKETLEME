# Metin etiketleme (NER ve ilişki): araçlar, mimariler, biçimler ve önerilen tasarım

Bu rapor VERI-ETIKETLEME uygulamasındaki `text-multimodal` modülünün `nlp` slotu (varlık ismi tanıma / NER span'ları ve span'lar arası ilişkiler) için hazırlandı. Rapor tarihi 2 Aralık 2026'dır. Kaynak listesinde (bölüm 10) doğrudan açılıp okunan sayfalar `(checked)`, yalnızca arama özetinden veya belleğe dayalı kalan kısımlar `(unverified)` olarak işaretlendi. GitHub sorunları ilgili depoların canlı HTML arama sayfalarındaki gömülü kayıt verisinden (`liste kaydı`) alındı; tek tek yorum gövdeleri açılmadı.

## 1 Amaç

- **Hedef slot:** `text-multimodal` modülündeki `nlp` slotu (`src/modules/text-multimodal/index.ts`). Modülün henüz gerçek ekranı yoktur; kalan `vlm-agent`, `time-series` ve `preference` slotları bu aşamada planlı kalır.
- **1. aşamanın teslimi:** Klasördeki `.txt` (ve UTF-8 düz metin) belgelerini yerelde açan, fare veya klavyeyle karakter/kelime sınırında NER span'ları çizen, örtüşen/iç içe span'ları ve iki span arasında yönlü etiketli ilişkileri destekleyen yerel editör.
- **Depolama ve güvenlik:** Tüm dosya okuma/yazma işlemleri Electron ana süreçte yapılır. Etiketler belgenin yanında `<belge adı>.json` yan dosyasında saklanır; yazmadan önce diskten yeniden okuyup çakışma denetler (`electron/audio-labels.js` kalıbı).
- **Model bağımsız ön etiketleme:** Uygulamaya model gömülmez ve indirilmez. Kullanıcı isterse mevcut yerel kanca kalıbıyla (loopback HTTP `GET /info` + `POST /predict` veya Python `--stdio`) spaCy ya da GLiNER gibi modellerden onay bekleyen öneri alabilir.
- **Dışa aktarma:** Etiketli belgeler doğrudan eğitim ve aktarım biçimlerine (doccano JSONL, Label Studio JSON, brat `.ann`, CoNLL-2003 IOB2, HuggingFace JSONL ve GLiNER JSON) dışa aktarılır.

## 2 Güncel programlar

Açık kaynak araçların lisansları depolarındaki lisans dosyalarından, son sürüm ve tarihleri GitHub `releases` sayfalarından doğrudan kontrol edildi. Ticari araçların ayrıntıları yalnızca arama özetlerine dayanır (`unverified`).

| Program | Tür | Lisans (depo LICENSE) | Son sürüm ve tarih | NER / ilişki kapsamı | Arşiv / durum | Kaynak |
|---|---|---|---|---|---|---|
| **Label Studio** | Açık kaynak | Apache-2.0 (`LICENSE`) | `1.23.2` (2026-09-29; `nightly` 2026-12-02) | `<Text>` + `<Labels>` (karakter/kelime/cümle/paragraf seçimi, örtüşme serbest) + `<Relations>` (yönlü/çift yönlü, tek/çoklu etiket); ML backend `/predict` | Etkin (arşivli değil) | [1][2][14][15][22] |
| **doccano** | Açık kaynak | MIT (`LICENSE`) | `v1.8.5` (2026-01-11; önceki `v1.8.4` 2023-07-20) | Sıra etiketleme (NER span, `allow_overlapping` seçeneği) + yönlü ilişki (`from_id`, `to_id`, `type`); REST auto-labeling | Arşivli değil, bakım temposu düşük | [3][4][16][17][21] |
| **brat** | Açık kaynak | `LICENSE.md` açıldı; MIT ibaresi dosya içinde alt bölümde (özetten doğrulandı: `unverified`) | `v1.3p1` (2012-11-08, arama özeti `unverified`; GitHub Releases boş) | Standoff `.txt` + `.ann`: örtüşen ve kesikli (`;`) span'lar, ikili ilişkiler (`R`), olaylar (`E`), nitelikler | Arşivli değil ama pratikte donmuş (eski Python/CGI yığını) | [5][6][18] |
| **INCEpTION** | Açık kaynak | Apache-2.0 (`LICENSE.txt`) | `inception-42.5` (2026-11-24) | UIMA CAS tabanlı çok katmanlı span, örtüşen/yığılı span, yönlü ilişki, eşgönderim zinciri, bilgi tabanı bağlantısı, etkin önericiler | Çok etkin (arşivli değil) | [7][8][27] |
| **Argilla** | Açık kaynak | Apache-2.0 (`LICENSE`) | `v2.8.0` (2025-03-11) | `SpanQuestion` ile NER ve örtüşen span önerileri; yerel ilişki çizimi zayıf/yok (`unverified`); HuggingFace Hub odaklı | Arşivli değil, v2 sonrası sürüm durgun | [9][10][26] |
| **labelbuddy** | Açık kaynak | GPL-3.0 (`LICENSE.txt`) | `v0.1.0` (2025-03-30) | Yerel C++/Qt masaüstü uygulaması, çevrimdışı SQLite deposu, hızlı NER span etiketleme; ilişki etiketleme yok/sınırlı (`unverified`) | Arşivli değil, küçük ölçekli etkin | [11][12][13] |
| **Prodigy** | Ticari (yerel) | Özel ticari lisans (`unverified`) | Sürüm doğrulanmadı (`unverified`) | `ner.manual` (kelimeye yapışma), `ner.correct`, `rel.manual` (yönlü ilişki ve bağımlılık yayları), spaCy ile doğrudan etkin öğrenme | Etkin ticari ürün (`prodi.gy/docs/relations` 404 döndü) | [29] |
| **Labelbox** | Ticari (SaaS) | Özel ticari SaaS (`unverified`) | SaaS (`unverified`) | Metin/sohbet editöründe varlık (NER) + yönlü ilişki (`Relationship.Type.UNIDIRECTIONAL`), model destekli ön etiketleme | Etkin ticari ürün (`unverified`) | [30] |
| **Datasaur** | Ticari (SaaS) | Özel ticari SaaS (`unverified`) | SaaS (`unverified`) | Belirteç/karakter tabanlı span etiketleme, etiketler arası yönlü oklar ("Arrow labels"), çatışma çözümü ve ML ön etiketleme | Etkin ticari ürün (`unverified`) | [31] |

**Lisans notu:** `labelbuddy` GPL-3.0'dır; kodu kopyalanamaz. Label Studio, INCEpTION ve Argilla Apache-2.0, doccano MIT lisanslıdır. Uygulamamız için hiçbirinin kaynak kodu alınmayacak, yalnızca dosya biçimleri ve tasarım dersleri kullanılacaktır.

## 3 Mimari

Bu bölümde açık kaynak tarafta en yaygın iki araç olan **Label Studio** ve **doccano** incelenir. Ardından tüm araçların ortaklaştığı teknik darboğazlar (ofsetler, UTF-16/Unicode, örtüşme, yön, uzun belge, RTL ve ön etiketleme) özetlenir.

### 3.1 Label Studio (`<Text>`, `<Labels>`, `<Relations>`)

- **Veri modeli:** Her varlık span'ı `type: "labels"` olan ayrı bir sonuç nesnesidir ve benzersiz `id` taşır (`start`, `end`, isteğe bağlı `text`, `labels` dizisi) [14][22][23]. İlişkiler aynı `result` dizisinde `type: "relation"` nesneleri olarak durur ve doğrudan span kimliklerine (`from_id`, `to_id`) bağlanır; yön (`direction`: `"right"`, `"left"`, `"bi"`) ve etiket listesi (`labels`) taşır [15][23]. Örtüşen ve iç içe span'lar veri modelinde serbesttir.
- **Gerçek kayıtlı JSON örneği** (kurulu `label-studio 1.23.2` içindeki `annotation_templates/natural-language-processing/relation-extraction/config.xml` dosyasından [23]):

```json
{
  "data": {
    "text": "Microsoft was founded by Bill Gates and Paul Allen on April 4, 1975, to develop and sell BASIC interpreters for the Altair 8800."
  },
  "annotations": [
    {
      "result": [
        {
          "value": { "start": 0, "end": 9, "text": "Microsoft", "labels": ["Organization"] },
          "id": "a-ubmF-dP2",
          "from_name": "label",
          "to_name": "text",
          "type": "labels"
        },
        {
          "value": { "start": 25, "end": 35, "text": "Bill Gates", "labels": ["Person"] },
          "id": "dQ_pmsrWsm",
          "from_name": "label",
          "to_name": "text",
          "type": "labels"
        },
        {
          "from_id": "a-ubmF-dP2",
          "to_id": "dQ_pmsrWsm",
          "type": "relation",
          "direction": "right",
          "labels": ["org:founded_by"]
        }
      ]
    }
  ]
}
```

- **Depolama ve dosya düzeni:** Görevler ve ek açıklamalar sunucu tarafında Django + veritabanında (varsayılan SQLite/PostgreSQL) JSON olarak tutulur (`unverified`). `<Text>` etiketi metni görev JSON'u içinde (`valueType="text"`) veya URL'den (`valueType="url"`, varsayılan olarak `saveTextResult="no"`) yükleyebilir [22].
- **Arayüz akışı ve kısayollar:** Etiket paletinden bir etiket seçilir (sayı tuşları `1`–`9` veya etiket kısayolu, `unverified`), metinde sürüklenerek span çizilir. `<Text granularity="symbol|word|sentence|paragraph">` seçimin hangi sınıra yapışacağını belirler [22]. İlişki kurmak için bir bölge seçilir, ilişki moduna geçilir (varsayılan `Alt+R` veya düğme, `unverified`) ve hedef bölgeye tıklanır; yön ve etiket sağdaki İlişkiler panelinden düzenlenir [15].
- **Büyük girdiler:** `<Text>` tek bir `.htx-text` DOM konteynerine çizilir [22]. Uzun metinlerde etiket çubuğu yukarıda kaybolur (`#9857`) [24]; çok sayıda ilişki oku DOM/SVG yenilemesini kademeli yavaşlatır (`#9966`) [24]. Büyük belgeler için dokümanların satır/paragraf bazlı bölünmesi veya `<Paragraphs>` kullanımı önerilir (`unverified`).
- **ML ön-etiketleme kancası:** Ayrı bir HTTP sunucusu (`label-studio-ml-backend`) `POST /predict` ile görev listesi alır ve `{"results": [...]}` döner (ses raporunda doğrulandı; burada `result` içinde `type: "labels"` ve `type: "relation"` nesneleri `predictions` olarak kaydedilir, `unverified`).

### 3.2 doccano (Sequence Labeling + Relations)

- **Veri modeli:** Django ORM'de (`backend/labels/models.py`) soyut `Label` tabanı `uuid`, `prob` (ön etiketleme olasılığı), `manual` (elle mi), `user`, `created_at` alanlarını taşır [16]. `Span(Label)` modeli `example`, `label` (`SpanType`), `start_offset`, `end_offset` alanlarıyla karakter ofseti saklar; `startOffset >= 0`, `endOffset >= 0`, `startOffset < endOffset` veritabanı kısıtları vardır [16]. `Span.validate_unique()` proje düzeyindeki `allow_overlapping` kapalıysa çakışan span'ı `ValidationError` ile engeller [16]. `Relation(Label)` ise `from_id`, `to_id` ve ilişki türüyle iki `Span`'ı yönlü bağlar (model dosyasının alt bölümü açılmadı; dışa aktarma örneğinden ve aramadan doğrulandı [21]).
- **Gerçek kayıtlı JSONL örneği** (`backend/data_export/pipeline/examples/relation_extraction/example.jsonl` dosyasından doğrudan [21]):

```json
{
  "text": "Google was founded on September 4, 1998, by Larry Page and Sergey Brin.",
  "entities": [
    { "id": 0, "start_offset": 0, "end_offset": 6, "label": "ORG" },
    { "id": 1, "start_offset": 22, "end_offset": 39, "label": "DATE" },
    { "id": 2, "start_offset": 44, "end_offset": 54, "label": "PERSON" },
    { "id": 3, "start_offset": 59, "end_offset": 70, "label": "PERSON" }
  ],
  "relations": [
    { "id": 0, "from_id": 0, "to_id": 1, "type": "foundedAt" },
    { "id": 1, "from_id": 0, "to_id": 2, "type": "foundedBy" },
    { "id": 2, "from_id": 0, "to_id": 3, "type": "foundedBy" }
  ]
}
```

- **Depolama ve dosya düzeni:** Django + SQLite/PostgreSQL veritabanı; büyük içe/dışa aktarma işleri Celery işçilerine verilir (`backend/data_export/pipeline/catalog.py` sıra etiketleme ve ilişki için yalnızca `JSONL` dışa aktarımı kaydeder [17]).
- **Arayüz akışı ve kısayollar:** Vue.js ön yüzü (`v-annotator` bileşeni) satırları ve ilişki yaylarını DOM/SVG ile çizer (`unverified`). Span etiketlerine kısa tuş atanabilir, ancak kullanıcılar span/ilişki kipi geçişi (`#2082`) ve `Ctrl+Z` geri alma (`#2020`) eksikliğini bildirmiştir [25].
- **Büyük girdiler:** Belge başına tek blok çizim yapılır; 400–500 kelimelik yoğun etiketli belgelerde bellek sızıntısı (`#2180`) ve çoklu ilişki yaylarında yerleşim dağılması (`#2084`) görülür [25].
- **ML ön-etiketleme kancası:** Yerleşik REST auto-labeling kancası özel bir HTTP uç noktasına metin gönderip yanıtı JSON şablonuyla eşler; ancak yalnızca düz span'ları destekler, ilişki ön etiketlemesi eksiktir (`#2300`, `#2052`, `#2121`) [25].

### 3.3 Temel teknik konuların özeti

1. **Karakter ofseti vs belirteç (token) ofseti:**
   - **Karakter ofseti** (`[start, end)`, 0 tabanlı, başlangıç dahil, bitiş hariç): Label Studio, doccano, brat ve INCEpTION'da temel depolama birimidir [16][18][22]. Tokenizer'dan bağımsızdır; alt-kelime/noktalama ayrımı değişse bile etiket bozulmaz.
   - **Belirteç ofseti** (`[start_tok, end_tok]`): CoNLL-2003, HuggingFace `ner_tags` ve GLiNER eğitim biçimi belirteç tabanlıdır [19][20][23].
   - **Pratik kural:** Depolamada daima **karakter ofseti** tutulur; arayüzde isteğe bağlı "kelimeye yapış" (word snap) sunulur; belirteç tabanlı biçimler yalnız dışa aktarmada üretilir.

2. **UTF-16 (JavaScript) vs Unicode kod noktası (Python) ofset uyuşmazlığı ve `\r\n` sorunu:**
   - JavaScript dizeleri (`string.length`, `slice`, DOM `Selection` / `Range`) **UTF-16 kod birimi** sayar. BMP dışı karakterler (ör. `😀` U+1F600, birçok emoji ve nadir CJK karakterleri) JS'de **2 birim** (vekil çift / surrogate pair), Python 3 `str` içinde **1 Unicode kod noktası** tutar.
   - Sonuç: JS ofsetini doğrudan kaydeden web araçlarında ilk emojiden sonraki tüm span'lar Python'da (spaCy, GLiNER, HuggingFace) sağa kayar. Bu hata doccano (`#2484`), Argilla (`#5729`, `#4834`) ve Label Studio (`#6057` — vekil çiftin ortadan bölünmesiyle `` çıkması) depolarında ayrı ayrı bildirilmiştir [25][26][28].
   - İkinci gizli tuzak **Windows CRLF (`\r\n`)**: Label Studio `<Text>` belgesi, editörün `\r\n` dizisini iki ayrı karakter sayıp ekranda `\n\n` gibi gösterdiğini açıkça uyarır [22].
   - **Çözüm:** Diskte ve kanca protokolünde **Unicode kod noktası ofseti** (`Array.from(text)` indeksi) kullanmak, arayüzde ise tek seferlik `utf16ToCodePoint` / `codePointToUtf16` eşleme dizileriyle DOM seçimini dönüştürmektir. Ayrıca seçim sınırlarının vekil çiftin ortasına düşmesi engellenir.

3. **Örtüşen / iç içe (nested) ve kesikli (discontinuous) span'lar:**
   - Biyomedikal, hukuk ve Türkçe eklemeli yapılarda iç içe varlıklar (ör. `[Ankara [Üniversitesi]]`) yaygındır. Label Studio ve INCEpTION örtüşmeye izin verir; doccano proje ayarıyla açar (`allow_overlapping`) [16].
   - Kesikli span (ör. *"Kuzey ve Güney Amerika"* içinde *"Kuzey ... Amerika"*) brat'ta noktalı virgülle (`0 5;16 23`) temsil edilir [18]. Çoğu NER eğitim boru hattı (IOB2, spaCy `doc.ents`) kesikli ve örtüşen span'ı doğrudan alamaz; bu yüzden 1. aşamada örtüşen/iç içe span desteklenip kesikli span'ı 2. aşamaya bırakmak (veya ilişkiyle modellemek) en temiz dengedir.

4. **İlişki yönü ve etiketleri:**
   - Her ilişki `(fromId, toId, label, direction)` dörtlüsüdür. Label Studio `direction: "right" | "left" | "bi"` destekler [23]; doccano ve brat (`Arg1`, `Arg2`) her zaman kaynak → hedef yönlüdür [18][21].
   - İlişkiler span'ın **değişmez kimliğine (`id`)** bağlanmalıdır; dizi indeksine bağlamak Label Studio `#7716`'daki gibi durum kaymasına yol açar [24].

5. **Uzun belgeler:**
   - 20 KB–2 MB arası belgelerde tüm metni tek DOM ağacında tutmak ve tüm ilişki yaylarını tek seferde SVG olarak çizmek tarayıcıyı kilitler (Label Studio `#9966`, `#9857`; INCEpTION `#5540`; doccano `#2180`) [24][25][27].
   - Çözüm: Belgeyi paragraf/satır bloklarına bölüp yalnız ekrandaki pencereyi çizmek (sanallaştırma), etiket çubuğunu `position: sticky` tutmak ve ilişki oklarını yalnız seçili/üzerine gelinen span için vurgulamak.

6. **RTL (Arapça) metinlerde span çizimi:**
   - Arapça metin içine Latin kelimesi, sayı veya span etiket rozeti girince tarayıcının Unicode BiDi algoritması kelime sırasını karıştırabilir. INCEpTION'da sıfır genişlikli span'lar RTL kipini çökertmiş (`#5945`), cümle kipinde Arapça bozulmuştur (`#5506`) [27]; Label Studio'da RTL `$textlabel` ve üst simge şikâyetleri açıktır (`#6642`) [28].
   - Çözüm: Belge konteynerine `dir="auto"` (veya kullanıcının seçtiği `ltr`/`rtl`) vermek, her span rozetini `<bdi>` etiketiyle yalıtmak, metin parçalarını iç içe `<mark>` yerine düz `<span>` dilimleriyle çizmek ve sıfır genişlikli span'ı (`end <= start`) veri katmanında kesinlikle reddetmek.

7. **Ön etiketleme kancası (spaCy, GLiNER) ve inceleme:**
   - **spaCy:** Sabit sınıflı hızlı CPU NER (`doc.ents`, `ent.start_char`, `ent.end_char`, `ent.label_`) [19].
   - **GLiNER:** Zero-shot NER; kullanıcı etiket listesini (`labels: ["kişi", "kurum", ...]`) çalışma zamanında verir, ek eğitim olmadan CPU'da çalışır ve yeni sürümlerde ortak varlık + ilişki çıkarımını da destekler [20].
   - İki model türü de aynı yerel kanca sözleşmesine sığar: `predict` isteği isteğe bağlı `labels` ve `relationLabels` listesi taşır; GLiNER bunu kullanır, spaCy yok sayar. Dönen her öneri `source: "auto"`, `review: "pending"` olur; kullanıcı onaylamadan eğitim dışa aktarmalarına girmez.

## 4 Kullanıcı sorunları ve çözümleri

Aşağıdaki 14 sorunun tamamı ilgili depoların canlı GitHub sorun sayfalarından alınmıştır (liste kayıtları; tarihler oluşturulma tarihidir).

| # | Sorun | Araç, sorun bağlantısı ve tarih / durum | Uygulamamız bunu nasıl önler |
|---|---|---|---|
| 1 | Emoji / BMP dışı karakterlerde JS UTF-16 ofseti ile Python Unicode ofseti uyuşmuyor | doccano [#2484](https://github.com/doccano/doccano/issues/2484) (2026-03-31, açık, 2 yorum) | Depolama ve kancada daima Unicode kod noktası ofseti kullanılır; ön yüzde UTF-16 ↔ kod noktası tablosu ile dönüşüm yapılır |
| 2 | Emojili metinlerde `SpanQuestion` başlangıç/bitiş indeksleri kayıyor | Argilla [#5729](https://github.com/argilla-io/argilla/issues/5729) (2024-12-04, kapalı, 8 yorum) ve [#4834](https://github.com/argilla-io/argilla/issues/4834) (2024-05-15) | Vekil çiftin ortasına düşen seçim en yakın tam kod noktasına yuvarlanır; birim testinde emoji ofseti zorunlu denetlenir |
| 3 | Emoji vurgulanırken metinde bozuk karakter (``) çıkıyor | Label Studio [#6057](https://github.com/HumanSignal/label-studio/issues/6057) (2024-07-04, açık, 2 yorum) | Metin dilimleme asla UTF-16 yarım vekil sınırından kesilmez; dilimler kod noktası sınırlarında üretilir |
| 4 | Dışa aktarılan NER `start`/`end` değerleri metinle tutmuyor (CRLF ve boşluk kırpma etkisi dahil) | Label Studio [#4929](https://github.com/HumanSignal/label-studio/issues/4929) (2023-10-19, kapalı, 6 yorum) ve [#4988](https://github.com/HumanSignal/label-studio/issues/4988) (2023-10-31, açık) | Belge metni değiştirilmez, boşluklar kırpılmaz (`white-space: pre-wrap`); ofsetler ham metnin kod noktası dizisine göre hesaplanır ve dışa aktarmada dilim doğrulaması yapılır |
| 5 | İlişki sayısı arttıkça editör giderek yavaşlıyor | Label Studio [#9966](https://github.com/HumanSignal/label-studio/issues/9966) (2026-10-02, açık) | Yalnız görünür bloklardaki ilişkiler çizilir; tüm ilişki okları yerine seçili/üzerine gelinen span'ın bağlantıları SVG'de gösterilir |
| 6 | Çok sayıda ilişki çifti varken sayfa yerleşimi dağılıyor | doccano [#2084](https://github.com/doccano/doccano/issues/2084) (2022-12-06, açık) | Satır içi dev yay yığınları yerine temiz satır içi span + sağda aranabilir İlişkiler paneli + odakta ince SVG bağlantı çizgisi |
| 7 | İlişkiler sabit kimlik yerine dizi sırasıyla izlenince durumlar karışıyor | Label Studio [#7716](https://github.com/HumanSignal/label-studio/issues/7716) (2025-06-06, kapalı, 5 yorum) | Her span (`s1`, `s2`…) ve her ilişki (`r1`, `r2`…) benzersiz sabit `id` taşır; ilişkiler yalnızca span `id`'sine bağlanır |
| 8 | Uzun metinlerde aşağı kaydırınca etiket çubuğu görünmez oluyor | Label Studio [#9857](https://github.com/HumanSignal/label-studio/issues/9857) (2026-07-31, açık, 2 yorum) | Etiket paleti ve araç çubuğu sabit/yapışkan üst veya yan bölmede kalır; yalnız metin bölmesi kendi içinde kayar |
| 9 | Uzun belgelerde ve aktif aramada arayüz yavaşlıyor / bellek şişiyor | INCEpTION [#5540](https://github.com/eclipse-inception/inception/issues/5540) (2025-08-09, kapalı) ve doccano [#2180](https://github.com/doccano/doccano/issues/2180) (2023-05-03, kapalı) | Paragraf tabanlı pencere sanallaştırması (yalnız görünür bloklar DOM'da), gecikmeli (debounced) arama, dosya değişince durum temizliği |
| 10 | Sıfır genişlikli etiketler RTL kipini çökertiyor; Arapça cümle kipinde bozuluyor | INCEpTION [#5945](https://github.com/eclipse-inception/inception/issues/5945) (2026-03-30, kapalı) ve [#5506](https://github.com/eclipse-inception/inception/issues/5506) (2025-07-13, kapalı) | `end <= start` span'lar veri katmanında reddedilir; metin blokları `dir="auto"` + rozetler `<bdi>` ile çizilir |
| 11 | RTL metinde etiket rozetleri ve üst simgeler okunabilirliği bozuyor | Label Studio [#6642](https://github.com/HumanSignal/label-studio/issues/6642) (2024-11-13, açık, 3 yorum) | CSS mantıksal özellikleri (`margin-inline-start`, `padding-inline`), `<bdi>` izolasyonu ve Arapça 800×560 CDP görsel testi |
| 12 | İlişkilerle birlikte dışa/içe aktarma bozuluyor veya ilişkiler eksik çıkıyor | doccano [#2291](https://github.com/doccano/doccano/issues/2291) (2023-10-16, kapalı) ve [#2039](https://github.com/doccano/doccano/issues/2039) (2022-11-01, kapalı) | İlişkiler yan dosyada span'larla tek JSON'da saklanır; dışa aktarmada doccano JSONL, Label Studio JSON ve brat `.ann` için gidiş-dönüş birim testi yazılır |
| 13 | Span/ilişki geçişi ve `Ctrl+Z` geri alma kısayolu eksik | doccano [#2082](https://github.com/doccano/doccano/issues/2082) (2022-12-06, açık, 3 yorum) ve [#2020](https://github.com/doccano/doccano/issues/2020) (2022-10-13, açık, 2 yorum) | 100 adımlık ortak geri al/yinele yığını (`Ctrl+Z` / `Ctrl+Y`), `1`–`9` etiket, `R` ilişki bağlama, `Delete` silme kısayolları 1. aşamada gelir |
| 14 | Otomatik ön etiketleme kancası ilişkileri desteklemiyor | doccano [#2300](https://github.com/doccano/doccano/issues/2300) (2023-11-06, açık) ve [#2052](https://github.com/doccano/doccano/issues/2052) (2022-11-13, açık, 4 yorum) | Kanca yanıtı 1. aşamadan itibaren hem `spans` hem `relations` döndürebilir (`tasks: ["ner", "relation"]`) |

*(Not: Label Studio [#9920](https://github.com/HumanSignal/label-studio/issues/9920) — 2026-09-02, "hovering over a region should show all incoming and outgoing relations" — de doğrudan 5 ve 6. çözümleri destekler [24].)*

## 5 Biçimler

Aşağıda yedi hedef biçimin tam alan adları ve en küçük geçerli örnekleri yer alır.

### 5.1 doccano JSONL
- **Kaynak:** `doccano/doccano` `backend/data_export/pipeline/catalog.py` [17] ve `examples/relation_extraction/example.jsonl` [21] (`checked`).
- **Alanlar (ilişkisiz NER):** `text` (dize), `label` (`[[start_offset, end_offset, "LABEL"], ...]`, `unverified` — yalnız ilişkisiz sürüm).
- **Alanlar (ilişkili NER + RE):** `text`, `entities: [{ id, start_offset, end_offset, label }]`, `relations: [{ id, from_id, to_id, type }]`. Ofsetler karakter tabanlı `[start_offset, end_offset)` aralığıdır.

```json
{"text":"Ali Ankara'da çalışıyor.","entities":[{"id":0,"start_offset":0,"end_offset":3,"label":"PER"},{"id":1,"start_offset":4,"end_offset":10,"label":"LOC"}],"relations":[{"id":0,"from_id":0,"to_id":1,"type":"lives_in"}]}
```

### 5.2 Label Studio JSON
- **Kaynak:** Kurulu `label-studio 1.23.2` `relation-extraction/config.xml` [23], `labelstud.io/tags/text` [22] ve `labelstud.io/tags/relations` [15] (`checked`).
- **Alanlar:** Görev dizisi; her görevde `data: { text }`, onaylılar `annotations: [{ result: [...] }]`, model önerileri `predictions: [{ model_version, score?, result: [...] }]`. Span sonucu: `{ id, from_name, to_name, type: "labels", value: { start, end, text, labels: [...] } }`. İlişki sonucu: `{ from_id, to_id, type: "relation", direction: "right" | "left" | "bi", labels: [...] }`.

```json
[{"data":{"text":"Ali Ankara'da çalışıyor."},"annotations":[{"result":[{"id":"s1","from_name":"label","to_name":"text","type":"labels","value":{"start":0,"end":3,"text":"Ali","labels":["PER"]}},{"id":"s2","from_name":"label","to_name":"text","type":"labels","value":{"start":4,"end":10,"text":"Ankara","labels":["LOC"]}},{"from_id":"s1","to_id":"s2","type":"relation","direction":"right","labels":["lives_in"]}]}]}]
```

### 5.3 brat standoff `.ann`
- **Kaynak:** `brat.nlplab.org/standoff.html` [18] (`checked`).
- **Alanlar:** Ham metin `<ad>.txt` (UTF-8, asla değiştirilmez), etiketler `<ad>.ann`. Her satır `ID<TAB>GÖVDE`.
  - Metin span'ı (`T`): `T<n><TAB><TIP> <BAS> <BIT><TAB><METIN>`. Kesikli span'da ofsetler noktalı virgülle ayrılır (`<BAS1> <BIT1>;<BAS2> <BIT2>`).
  - İlişki (`R`): `R<n><TAB><TIP> Arg1:T<a> Arg2:T<b>`.

```text
T1	PER 0 3	Ali
T2	LOC 4 10	Ankara
R1	lives_in Arg1:T1 Arg2:T2
```

### 5.4 CoNLL-2003 / IOB2
- **Kaynak:** Kurulu `label_studio_sdk 2.1.2` `converter/converter.py` (`convert_to_conll2003`) ve `converter/utils.py` (`create_tokens_and_tags`) [23] (`checked`).
- **Alanlar:** Belge başında `-DOCSTART- -X- O`, ardından cümleler boş satırla ayrılır. Her satır boşlukla ayrılmış 4 sütun taşır: `<belirteç> <POS|-X-> <chunk|_> <IOB2 etiketi>`. Etiketler `B-<SINIF>` (ilk belirteç), `I-<SINIF>` (devam), `O` (dışında).
- **Sınır:** Örtüşen span ve ilişkileri temsil edemez; dışa aktarmada örtüşme varsa en uzun veya ilk span seçilir ve atlanan sayısı uyarı olarak raporlanır.

```text
-DOCSTART- -X- O

Ali -X- _ B-PER
Ankara -X- _ B-LOC
çalışıyor -X- _ O
. -X- _ O
```

### 5.5 HuggingFace token classification (`tokens` + `ner_tags`)
- **Kaynak:** `huggingface.co/docs/transformers/tasks/token_classification` [20] (`checked` — sayfa açıldı; kesin JSONL alan örneği yaygın `conll2003` / `wnut_17` şemasından derlendi, `unverified`).
- **Alanlar:** Belge/cümle başına JSON nesnesi: `id` (isteğe bağlı dize), `tokens` (belirteç dizisi), `ner_tags` (IOB2 `ClassLabel` tamsayı dizisi) ve yan dosya olarak `label_list.json` (`["O", "B-PER", "I-PER", ...]`). İlişkiler ve örtüşen span'lar temsil edilmez.

```json
{"id":"0","tokens":["Ali","Ankara","çalışıyor","."],"ner_tags":[1,3,0,0]}
```

### 5.6 spaCy v3 (`.spacy` `DocBin` ve `Doc.to_json()`)
- **Kaynak:** `spacy.io/api/data-formats` [19] (`checked` — v3'ün birincil eğitim biçimi ikili `.spacy` `DocBin` olduğu doğrulandı; v2 JSON eğitim biçimi kullanımdan kalkmıştır). `Doc.to_json()` alan şeması sayfa kesimi nedeniyle arama/bellek özetindendir (`unverified`).
- **Alanlar (`Doc.to_json()` / ara JSON):** `text`, `ents: [{ start, end, label }]` (karakter ofseti), isteğe bağlı `spans: { "<grup>": [{ start, end, label }] }` (örtüşen span'lar için `SpanCategorizer`), `tokens: [{ id, start, end }]`. Python'da `nlp.make_doc(text)` + `doc.char_span(start, end, label)` ile doğrudan `.spacy` (`DocBin`) üretilir.

```json
{"text":"Ali Ankara'da çalışıyor.","ents":[{"start":0,"end":3,"label":"PER"},{"start":4,"end":10,"label":"LOC"}]}
```

### 5.7 GLiNER eğitim biçimi
- **Kaynak:** `urchade/GLiNER` `README.md` [20] (`checked` — zero-shot NER ve ilişki çıkarımı doğrulandı; `tokenized_text` ve `ner` eğitim şeması arama özetinden alındı, `unverified`).
- **Alanlar:** Liste veya JSONL kayıtları: `tokenized_text` (kelime dizisi), `ner` (`[[start_tok, end_tok, "etiket"], ...]`, **ikisi de dahil** — `[0, 0, "PER"]` tek belirteçtir). Varlıksız olumsuz örneklerde isteğe bağlı `label: [...]` aday listesi verilebilir.

```json
{"tokenized_text":["Ali","Ankara","çalışıyor","."],"ner":[[0,0,"PER"],[1,1,"LOC"]]}
```

## 6 Önerilen mimari (VERI-ETIKETLEME)

Mevcut `image-2d` ve `audio` editörlerinin kanıtlanmış kalıbı birebir izlenir. Yeni ağır kütüphane eklenmez (**sıfır yeni bağımlılık**; metin dilimleme, sanallaştırma ve ince SVG ilişki katmanı kendi React/TypeScript kodumuzdur).

### 6.1 Dosya yerleşimi ve sorumluluk ayrımı

- **`electron/text-labels.js`** (Electron'suz, Node testli):
  - Klasör tarama (`listTextDocs`: alt klasörler dahil, doğal sıra `comparePaths`, `.txt .md .jsonl` veya 1. aşamada `.txt`, en çok 100.000 dosya, `labeled` bayrağı).
  - UTF-16 ↔ Unicode kod noktası ofset dönüştürücüleri (`codePointTable`, `cpSlice`, `toCodePoint`, `toCodeUnit`).
  - Yan dosya okuma/yazma (`readTextLabels`, `checkTextEdit`, `writeTextLabels`): `<belge adı>.json` (ör. `haber.txt.json`). Yazmadan önce `stat` + yeniden okuma ile `mtimeMs` kontrolü (`LABEL_CONFLICT`); `format !== "veri-etiketleme-text"` olan veya bozuk JSON salt okunur açılır (`LABEL_INVALID`), asla üzerine yazılmaz; bilinmeyen alanlar ve düzenlenemeyen span/ilişkiler korunur; geçici dosya + `rename` ile atomik yazım; etiketsiz dosya için yan dosya oluşturulmaz.
  - Etiket sözlüğü (`folderVocabulary`: klasördeki mevcut span ve ilişki etiketleri).
  - Model kancası doğrulaması (`validateTextInfo`, `checkTextPrediction`), mevcut `electron/prelabel.js` içindeki `httpHook` (yalnız loopback) ve `stdioHook` (Python `--stdio`) aktarımlarını doğrudan kullanır.
  - Dışa aktarma yazıcıları (`exportTextLabels`): `doccano.jsonl`, `labelstudio.json`, `labelstudio-config.xml`, `brat/<dosya>.txt` + `.ann`, `conll2003.conll`, `hf_token_cls.jsonl` + `hf_labels.json`, `spacy_spans.json`, `gliner_train.json`.
- **`electron/text-labels-ipc.js`**: klasör, dosya yolları ve canlı kanca ana süreçte tutulur; sayfa yalnız `folderId` ve `index` gönderir. Tüm argümanlar doğrulanır.
- **`electron/preload.cjs` ve `src/bridge.ts`**: `window.bridge.textlab` tipi ve köprüsü.
- **`src/modules/text-multimodal/`**:
  - `offsets.ts` (DOM'suz saf yardımcılar: UTF-16 ↔ kod noktası, kelimeye yapışma, örtüşen span'ları düz dilimlere ayırma, paragraf/blok bölme; Node testli).
  - `store.ts` (bileşen dışı durum: klasör, belge, span ve ilişkiler, 100 adımlık geri al/yinele, 0,5 sn gecikmeli otomatik kayıt, kanca ve dışa aktarma).
  - `DocumentView.tsx` (sanallaştırılmış paragraf listesi, düz dilimli span çizimi, `<bdi>` RTL izolasyonu, odaktaki span için ince SVG ilişki okları).
  - `Screen.tsx` (editör sayfası + kalan planlı slotlar `vlm-agent`, `time-series`, `preference` için `PlannedSlots`).

### 6.2 Veri modeli (yan dosya JSON örneği)

Belge metni diske ikinci kez kopyalanmaz; yalnızca dosya adı ve bütünlük denetimi için Unicode kod noktası uzunluğu (`charLength`) saklanır. Dosya dışarıda düzenlenip kısaldıysa sınır dışında kalan span ve ona bağlı ilişki silinmez, `kept` olarak korunur ve uyarı gösterilir (`audio-labels.js` kuralı).

```json
{
  "format": "veri-etiketleme-text",
  "version": 1,
  "file": "haber01.txt",
  "charLength": 36,
  "direction": "auto",
  "spans": [
    {
      "id": "s1",
      "start": 0,
      "end": 9,
      "label": "ORG",
      "text": "Microsoft",
      "source": "manual",
      "review": "accepted"
    },
    {
      "id": "s2",
      "start": 10,
      "end": 20,
      "label": "PER",
      "text": "Bill Gates",
      "source": "auto",
      "review": "pending",
      "score": 0.94
    }
  ],
  "relations": [
    {
      "id": "r1",
      "from": "s1",
      "to": "s2",
      "label": "founded_by",
      "direction": "right",
      "source": "manual",
      "review": "accepted"
    }
  ]
}
```

- **Ofset kuralı:** `start` ve `end` tamsayı **Unicode kod noktası** indeksidir (`0 <= start < end <= charLength`). `text` alanı dış araçlar ve hızlı insan kontrolü için yazılır, kaynak doğru her zaman ham dosya + `[start, end)` dilimidir.
- **Onay kuralı:** `review: "pending"` olan öneriler kesik kenarlıkla çizilir; dışa aktarmada yalnızca Label Studio `predictions` içine yazılır, eğitim biçimlerine (doccano, brat, CoNLL, HF, spaCy, GLiNER) sızmaz.

### 6.3 Model kancası sözleşmesi (`schemaVersion: 1`)

- Aktarımlar: `electron/prelabel.js` içindeki `httpHook` (`http://127.0.0.1:<port>`, `localhost`, `[::1]`; `GET /info`, `POST /predict`) ve `stdioHook` (`<python> -u <betik> --stdio`).
- `info` yanıtı: `{ schemaVersion: 1, modelId, modelVersion, runtime?, tasks: ("ner" | "relation")[], zeroShot?: boolean, classes?: string[], relationClasses?: string[] }`.
- `predict` isteği: `{ schemaVersion: 1, kind: "text", docId, text, tasks, labels?: string[], relationLabels?: string[], threshold?: number }`.
- `predict` yanıtı: `{ schemaVersion: 1, modelId, modelVersion, spans: [{ id?, start, end, label, score? }], relations?: [{ from, to, label, direction?, score? }] }`. Ofsetler Python Unicode kod noktasıdır; sınır dışı, ters (`end <= start`) veya geçersiz ilişki uçları atılır ve uyarı sayacı gösterilir.

### 6.4 IPC kanalları (`textlab:*`)

- `textlab:pick-folder` → `{ folderId, name, files: [{ rel, labeled }], truncated, vocab }`
- `textlab:open` (`{ folderId, index }`) → `{ text, charLength, labels, readOnlyReason? }`
- `textlab:save` (`{ folderId, index, edit }`) → `{ stamp }`
- `textlab:pick-script`, `textlab:pick-python`, `textlab:connect`, `textlab:disconnect`, `textlab:predict`
- `textlab:export` (`{ folderId, formats }`) → `{ outDir, counts, warnings }`
- `textlab:open-output`

### 6.5 Ekran yerleşimi ve klavye kısayolları

- **Üst satır (sabit):** Dosya adı (`<bdi dir="ltr">`), sıra (`3 / 120`), kayıt durumu, klasör aç, önceki/sonraki, geri al/yinele, kaydet, yön seçici (`Oto` / `LTR` / `RTL`), kelimeye yapış anahtarı.
- **Yapışkan etiket şeridi:** Etkin varlık etiketleri (`1`–`9` rozetli) ve ilişki kipi düğmesi (`R`); belge kaydırılırken her zaman görünür kalır.
- **Orta ana alan (belge görünümü):** Paragraf/satır blokları sanallaştırılmış kaydırma listesinde; `white-space: pre-wrap`; örtüşen span'lar alt çizgi katmanları ve tıklanabilir yığın rozetleriyle gösterilir; seçili veya üzerine gelinen span'ın gelen/giden ilişkileri ince SVG oklarla çizilir.
- **Sağ yan panel (sekmeli veya katlanabilir):** (1) **Span'lar** (filtre, onayla/sil, "Hepsini onayla"), (2) **İlişkiler** (`from → to`, yön çevir, etiket değiştir, sil), (3) **Otomatik ve Dışa Aktar** (kanca bağlantısı, bu belgeyi ön etiketle, biçim seçip dışa aktar), (4) **Dosyalar** (ad araması, etiketli işareti).
- **Klavye kısayolları (`e.code` ile; metin kutusunda engellenir):**
  - `1`–`9`: Etkin varlık etiketini seç (span seçiliyse etiketini değiştir; metin seçiliyse anında span oluştur).
  - `R`: Seçili span'dan ilişki başlat; ikinci span'a tıklayınca ilişki kurulur (`Esc` iptal).
  - `Shift+D`: Seçili ilişkinin yönünü çevir (`right` → `left` → `bi`).
  - `W`: Kelime sınırına yapışmayı aç/kapat.
  - `Enter`: Seçili `pending` öneriyi onayla.
  - `Delete` / `Backspace`: Seçili span'ı (bağlı ilişkileriyle) veya seçili ilişkiyi sil.
  - `A` / `D`: Önceki / sonraki belge.
  - `Ctrl+F`: Belge içi arama (gecikmeli, eşleşmeye atlar).
  - `Ctrl+Z` / `Ctrl+Y` (`Ctrl+Shift+Z`): Geri al / yinele.
  - `Ctrl+S` / `Ctrl+U`: Şimdi kaydet / klasör aç.

## 7 Aşamalı plan

### 1. aşama (şimdi yapılacak en küçük yararlı sürüm)
1. `electron/text-labels.js` çekirdeği: `.txt` klasör tarama, UTF-16 ↔ Unicode kod noktası ofset motoru, yan dosya okuma/yazma + çakışma koruması (`LABEL_CONFLICT`, `LABEL_INVALID`), kanca doğrulaması ve 7 dışa aktarma yazıcısı + Node birim testleri.
2. `electron/text-labels-ipc.js`, `preload.cjs` ve `src/bridge.ts` bağlantısı.
3. `src/modules/text-multimodal/` saf ofset/dilim yardımcıları (`offsets.ts` + testleri), `store.ts`, sanallaştırılmış `DocumentView.tsx` ve `Screen.tsx` (örtüşen/iç içe span, yönlü ilişki, RTL `<bdi>`, yapışkan etiket şeridi, kısayollar).
4. `src/screens.ts` kaydı ve 7 dilde (`tr`, `en`, `zh`, `ru`, `hi`, `de`, `ar`) i18n anahtarları + `CODE_MAP.md` güncellemesi.
5. Yerel `label_studio_sdk` 2.1.2 ile `labelstudio.json` + `labelstudio-config.xml` dış okuyucu doğrulaması.

### 2. aşama ve sonrası
- **2. aşama:** JSONL/CSV tek dosyadan çok belge açma (her satır bir belge), kesikli (discontinuous) span desteği (brat `;` tam gidiş-dönüş), örnek spaCy ve GLiNER Python kanca betikleri (kullanıcı indirimi/kurulumu ayrı onayla), klasör boyunca toplu ön etiketleme (devam edilebilir JSONL).
- **3. aşama:** Belge düzeyinde sınıf/duygu etiketleri ve span nitelikleri (ör. olumsuzlama/kesinlik), toplu tekrarlayan ifade etiketleme ("bu belgede tüm eşleşmeleri etiketle"), `quality` modülünde etiketleyiciler arası uyum (span F1, ilişki F1).

### Kapsam dışı (bilerek yapılmayacak)
- Uygulama içine model ağırlığı, PyTorch, spaCy veya GLiNER paketlemek ya da indirmek.
- Bulut/sunucu veritabanı, çok kullanıcılı eşzamanlı düzenleme veya yetki yönetimi.
- Zengin metin / PDF / HTML düzenleyici (bu aşama yalnızca düz UTF-8 metindir).
- Belge metninin kendisini düzenlemek (metin salt okunur kalır; brat ilkesi).
- `vlm-agent`, `time-series` ve `preference` slotlarının ekranları.

## 8 Test planı

### 8.1 Node birim testleri (`electron/text-labels.test.js` ve `src/modules/text-multimodal/offsets.test.ts`)
- **UTF-16 ↔ Unicode kod noktası ofsetleri:** `"Ali 😀 Ankara"` metninde `"Ankara"` JS UTF-16 diliminde `[7, 13)`, Unicode kod noktasında `[6, 12)` döner; gidiş-dönüş (`toCodeUnit(toCodePoint(7)) === 7`) ve yarım vekil çift (`5` → tam kod noktasına yuvarlama) denetlenir.
- **Windows CRLF (`\r\n`):** `"Satır1\r\nAnkara"` (uzunluk 14) metninde `"Ankara"` ofseti `[8, 14)` olarak saklanır ve ham metin dilimi tam `"Ankara"` verir.
- **Örtüşen / iç içe span dilimleme:** `"Ankara Üniversitesi"` içinde `[0, 6]` (`LOC`) ve `[0, 19]` (`ORG`) dilimleyiciye girince tam 2 görsel parça (`[0, 6]` 2 etiketli, `[6, 19]` 1 etiketli) üretir; sıfır genişlikli `[3, 3]` reddedilir.
- **Yan dosya güvenlik kuralları:** `LABEL_CONFLICT` (diskteki `mtimeMs` değişince yazmama), `LABEL_INVALID` (başka aracın JSON'una dokunmama), bilinmeyen alan ve kısalmış belgede sınır dışı span'ın `kept` olarak korunması, etiketsiz belgede dosya oluşturulmaması, atomik yazım.
- **Kanca denetimi:** `validateTextInfo` ve `checkTextPrediction`: geçerli `ner` + `relation` önerileri `pending` olur; `end <= start`, `end > charLength`, var olmayan `from`/`to` içeren ilişkiler atılır ve uyarı sayacı beklenen tam sayıyı verir.
- **Dışa aktarma biçimleri:** 2 belgeli test klasöründe (3 onaylı span, 1 bekleyen span, 1 onaylı ilişki, 1 örtüşen span) üretilen `doccano.jsonl`, `labelstudio.json`, `brat/*.ann`, `conll2003.conll`, `hf_token_cls.jsonl`, `spacy_spans.json` ve `gliner_train.json` dosyaları satır satır doğrulanır: bekleyen span yalnız `labelstudio.json` `predictions` içinde (1 kayıt), diğer 6 biçimde 0 bekleyen kayıt; CoNLL/HF/GLiNER'da örtüşen 1 span atlama uyarısı verir (`overlapsDropped: 1`).
- **Dış okuyucu (`scripts/verify-text-ls.py`):** Dışa aktarılan `labelstudio.json` ve `labelstudio-config.xml` yerel `label_studio_sdk` 2.1.2 ile doğrulanır; bilerek bozulan kopyayı yakaladığı kanıtlanır.

### 8.2 Uygulamada uçtan uca kontroller (CDP)
1. **Temel akış:** 3 `.txt` dosyası (Türkçe normal metin, emojili + CRLF metin, Arapça RTL metin) içeren test klasörü açılır → liste 3 dosya, 0 etiketli.
2. **Span + kısayol + ilişki:** 1. belgede iki kelime seçilip `1` ve `2` tuşlarıyla etiketlenir, `R` ile yönlü ilişki kurulur → yan dosya `<dosya>.txt.json` oluşur (`spans.length === 2`, `relations.length === 1`). Başka belgeye geçip dönünce 2 span ve 1 ilişki aynen gelir; `Delete` + `Ctrl+Z` geri getirir.
3. **Emoji ve CRLF ofset doğruluğu:** `"Ali 😀\r\nAnkara"` belgesinde fareyle `"Ankara"` seçilip etiketlenir → diske yazılan JSON'da `start === 7, end === 13, text === "Ankara"` (Python `text[7:13] == "Ankara"`), ekranda `` karakteri 0.
4. **Arapça RTL belge:** Arapça cümlede iki kelime seçilip etiketlenir → span rozetleri `<bdi>` içinde, ofsetler ham metinle birebir, yön seçici `RTL` iken taşma yok.
5. **Uzun belge performansı:** 100 KB (~1.500 paragraf) belgede açılış sonrası DOM'da çizili paragraf düğümü toplam 1.500 yerine görünür pencere kadar (< 100 düğüm); en alta kaydırınca etiket çubuğu görünüm alanında (`getBoundingClientRect().top >= 0`).
6. **Model kancası ve dışa aktarma:** Sabit yanıt dönen test Python `--stdio` betiği bağlanır → `pending` 2 span + 1 ilişki görünür; 1 span onaylanır (`Enter`), dışa aktarma çalıştırılır → `doccano.jsonl` içinde yalnız 1 onaylı span (0 bekleyen), `labelstudio.json` içinde 1 `annotations` ve 1 `predictions`.
7. **7 dil ve pencere sınırı:** 7 dilde (`tr`, `en`, `zh`, `ru`, `hi`, `de`, `ar`) 800×560 pencerede yatay taşma ve çevrilmemiş ham anahtar sayısı 0.

## 9 Açık sorular

1. **Belge birimi (1. aşama):** 1. aşamada yalnızca klasördeki ayrı `.txt` dosyaları mı açılsın, yoksa her satırı ayrı belge olan tek bir `.jsonl` dosyası da desteklensin mi?
2. **Kelimeye yapışma (word snap) varsayılanı:** Fareyle sürüklerken varsayılan kip tam karakter seçimi mi olsun, yoksa kelime sınırına yapışma (`W`) açık mı gelsin (Türkçe ekler için karakter seçimi sık gerekir)?
3. **Aynı iki span arasında çoklu ilişki:** Aynı `(from, to)` çifti arasında birden fazla farklı etiketli ilişkiye (ör. hem `founded_by` hem `ceo_of`) izin verilsin mi?
4. **Dışa aktarmada tokenleştirici:** CoNLL-2003, HuggingFace ve GLiNER dışa aktarmaları harici paket eklemeden basit Unicode kelime+noktalama bölümü mü kullansın (Türkçe/Arapça uyumlu), yoksa Python kancasına mı bırakılsın?
5. **Örtüşen span dışa aktarma kuralı:** CoNLL-2003 ve HuggingFace gibi düz IOB2 biçimlerinde iki span çakıştığında en uzun span mı, ilk başlayan span mı seçilsin?

## 10 Kaynaklar

1. Label Studio `LICENSE` (Apache-2.0): https://raw.githubusercontent.com/HumanSignal/label-studio/develop/LICENSE (checked)
2. Label Studio sürümleri (`1.23.2`, 2026-09-29): https://github.com/HumanSignal/label-studio/releases (checked)
3. doccano `LICENSE` (MIT): https://raw.githubusercontent.com/doccano/doccano/master/LICENSE (checked)
4. doccano sürümleri (`v1.8.5`, 2026-01-11): https://github.com/doccano/doccano/releases (checked)
5. brat `LICENSE.md`: https://raw.githubusercontent.com/nlplab/brat/master/LICENSE.md (checked — üst kısım okundu; MIT ayrıntısı arama özetinden, unverified)
6. brat GitHub deposu: https://github.com/nlplab/brat (checked)
7. INCEpTION `LICENSE.txt` (Apache-2.0): https://raw.githubusercontent.com/eclipse-inception/inception/main/LICENSE.txt (checked)
8. INCEpTION sürümleri (`inception-42.5`, 2026-11-24): https://github.com/eclipse-inception/inception/releases (checked)
9. Argilla `LICENSE` (Apache-2.0): https://raw.githubusercontent.com/argilla-io/argilla/develop/LICENSE (checked)
10. Argilla sürümleri (`v2.8.0`, 2025-03-11): https://github.com/argilla-io/argilla/releases (checked)
11. labelbuddy `LICENSE.txt` (GPL-3.0): https://raw.githubusercontent.com/jeromedockes/labelbuddy/main/LICENSE.txt (checked; ilk denenen `LICENSE` 404 döndü)
12. labelbuddy sürümleri (`v0.1.0`, 2025-03-30): https://github.com/jeromedockes/labelbuddy/releases (checked)
13. labelbuddy GitHub deposu: https://github.com/jeromedockes/labelbuddy (checked)
14. Label Studio `<Labels>` belgesi: https://labelstud.io/tags/labels (checked)
15. Label Studio `<Relations>` belgesi: https://labelstud.io/tags/relations (checked)
16. doccano `backend/labels/models.py`: https://raw.githubusercontent.com/doccano/doccano/master/backend/labels/models.py (checked — ilk 106 satır)
17. doccano `backend/data_export/pipeline/catalog.py`: https://raw.githubusercontent.com/doccano/doccano/master/backend/data_export/pipeline/catalog.py (checked)
18. brat standoff biçim belirtimi: https://brat.nlplab.org/standoff.html (checked)
19. spaCy veri biçimleri belgesi: https://spacy.io/api/data-formats (checked — giriş bölümü okundu; `Doc.to_json()` alan detayı unverified)
20. GLiNER README ve HuggingFace token sınıflandırma belgesi: https://raw.githubusercontent.com/urchade/GLiNER/main/README.md (checked — eğitim `tokenized_text`/`ner` örneği arama özetinden, unverified) ve https://huggingface.co/docs/transformers/tasks/token_classification (checked — `ner_tags` örneği unverified)
21. doccano ilişki çıkarımı JSONL örneği: https://raw.githubusercontent.com/doccano/doccano/master/backend/data_export/pipeline/examples/relation_extraction/example.jsonl (checked)
22. Label Studio `<Text>` belgesi (`\r\n`, `granularity`, ofsetler): https://labelstud.io/tags/text (checked)
23. Yerel kurulu `label-studio` 1.23.2 (`relation-extraction/config.xml`, `named-entity-recognition/config.xml`) ve `label_studio_sdk` 2.1.2 (`converter/converter.py`, `converter/utils.py`): yerel diskten okundu, URL yok (checked)
24. Label Studio sorun araması (NER, ilişkiler, uzun metin — `#9966`, `#9920`, `#9857`, `#8104`, `#7716`): https://github.com/HumanSignal/label-studio/issues?q=is%3Aissue+NER+OR+RTL+OR+Arabic+OR+offset+OR+Relations+OR+%22long+text%22 (checked, liste kaydı)
25. doccano sorun araması (emoji, ilişki, kısayol, bellek — `#2484`, `#2300`, `#2291`, `#2180`, `#2084`, `#2082`, `#2052`, `#2039`, `#2020`): https://github.com/doccano/doccano/issues?q=is%3Aissue+emoji+OR+UTF-16+OR+RTL+OR+relation+OR+overlapping+OR+slow (checked, liste kaydı)
26. Argilla sorun araması (`SpanQuestion`, emoji — `#5729`, `#4834`, `#5233`): https://github.com/argilla-io/argilla/issues?q=is%3Aissue+SpanQuestion+OR+span+OR+emoji+OR+overlapping+OR+RTL (checked, liste kaydı)
27. INCEpTION sorun araması (RTL, Arapça, büyük belge — `#6229`, `#5947`, `#5945`, `#5540`, `#5506`): https://github.com/eclipse-inception/inception/issues?q=is%3Aissue+RTL+OR+Arabic+OR+overlapping+OR+performance+OR+large (checked, liste kaydı)
28. Label Studio RTL / emoji / ofset sorun araması (`#6642`, `#6057`, `#4988`, `#4929`): https://github.com/HumanSignal/label-studio/issues?q=is%3Aissue+RTL+OR+Arabic+OR+Hebrew+OR+emoji+OR+UTF-16+OR+overlapping (checked, liste kaydı)
29. Prodigy belgeleri (`prodi.gy/docs/relations` açıldı, 404 döndü; özet bilgileri arama sonuçlarından): https://prodi.gy/docs/relations (checked, 404; içerik unverified)
30. Labelbox metin ve ilişki belgeleri (yalnız arama özeti): https://docs.labelbox.com/ (unverified)
31. Datasaur span ve ok belgeleri (yalnız arama özeti): https://docs.datasaur.ai/ (unverified)
