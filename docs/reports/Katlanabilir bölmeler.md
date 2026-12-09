# Katlanabilir bölmeler

Tarih: 9 Aralık 2026. Kullanıcı isteği: "uygulamadaki bütün bölmeler saklanabilir, çekmeceli ya da katlanabilir olsun".

## 1. Amaç
Kullanıcı ekranı kendi işine göre düzenleyebilsin:
- kenar çubuğunu daraltabilsin
- editörlerin yan sütununu gizleyip tuvale yer açabilsin
- tek tek panelleri ve kartları katlayabilsin

## 2. Benzer araçlar ve kalıplar
- **VS Code:** kenar çubuğu tek tuşla gizlenir. Görünümler başlıktaki okla katlanır ve durum hatırlanır.
- **CVAT ve Label Studio:** etiketleme ekranında yan paneller daraltılabilir; tuval büyür.
- **WAI-ARIA "Disclosure" kalıbı:**
  - Katlanan bölümün denetimi gerçek bir `<button>` olur ve `aria-expanded` taşır.
  - `aria-controls` katlanan bölgeyi gösterir.
  - Enter ve Space ile çalışır.
  - Başlık, başlık olarak kalır (düğme başlığın içindedir).

## 3. Mevcut yapı (kod taraması)
- **Kenar çubuğu:** `src/App.tsx` içinde `<aside className="sidebar">`.
- **Editörlerin yan sütunları:**
  - `.editor-docks` (2B)
  - `.audio-panels` (ses)
  - `.text-side` (video, NER, zaman serisi)
  - `.vlm-side` (VLM)
  - `.pref-side-panel` (tercih)
  - 3B editörde `.pc3d-panel` sütunu
- **Başlıklı bölümler:** hepsinde ilk alt öğe bir `<h2>`.
  - `section.dock` (2B, ses, video, metin; 40'tan fazla)
  - `section.pc3d-panel` (3B)
  - `section.tool` (veri hazırlama, kalite, sürüm, ajan sayfası)

## 4. Seçilen yöntem
- **Tek ortak katman (`src/collapse.ts`):** her modülü ayrı ayrı yeniden yazmak yerine, `main.content` üstünde tek bir `MutationObserver` çalışır.
  - Görevi: yukarıdaki bölümleri bulmak ve başlığın başına bir ok düğmesi eklemek (`aria-expanded`, `aria-controls`, 7 dilde etiket).
  - Başlığın boş yerine tıklamak da katlar. Başlığın içindeki düğme ve alanlar etkilenmez.
  - Katlanınca bölüm `data-collapsed` alır ve CSS başlık dışındaki her şeyi gizler.
  - React'in yönettiği öğeler yeniden kurulursa katman düğmeyi yeniden ekler.
- **Kenar çubuğu çekmecesi:** marka satırında bir düğme bulunur.
  - Kenar çubuğu yalnız modül simgelerinin kaldığı dar bir şeride iner; modül adı ipucu ve erişilebilir ad olarak kalır.
  - Dil seçici ve düğmeler şeride sığacak biçimde dizilir.
- **Editör yan sütunları:** sütunun iç kenarında dikey bir tutamaç düğmesi bulunur. Sütun gizlenince tuval genişler (her editörün ızgarasına küçük bir CSS kuralı).
- **Kalıcılık:** `localStorage` `ui.collapse` içinde tutulur.
  - Anahtar, modül kimliği + bölümün sınıfı (ör. `image-2d:dock-semantic`), sınıf ayırt etmiyorsa ekrandaki sırasıdır.
  - Başlık metni sayı ve dil içerdiği için anahtar olarak kullanılmaz.
- **Erişilebilirlik ve yön:**
  - düğmeler klavyeyle çalışır ve odak halkası görünür
  - Arapçada yön aynalanır (mantıksal CSS)
  - azaltılmış harekette geçiş animasyonu olmaz
- **Ajanlar:** katlanan bölümlerin yazıları kaybolunca ajanlar yerçekimiyle düşer. Bu, fizik kurallarıyla uyumludur.

## 5. Test planı
- Birim: anahtar üretimi, depolama okuma/yazma, bozuk depolama.
- Uçtan uca (CDP), her modülde:
  - her bölümün ok düğmesiyle katlanıp açılması
  - `aria-expanded`'ın değişmesi
  - yeniden yüklemede durumun kalması
  - kenar çubuğu şeridi ve simge ipuçları
  - editör yan sütunu gizlenince tuvalin genişlemesi
  - başlıktaki düğmelerin katlama yapmaması
  - 7 dilde 800×560
  - konsol hatası olmaması
  - eski uçtan uca testlerin (kalite, sürüm, avatar) yine geçmesi
