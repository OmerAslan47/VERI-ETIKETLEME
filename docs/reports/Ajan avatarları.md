# Ajan avatarları (`routing`)

Tarih: 9 Aralık 2026. Kaynaklı ayrıntı: `docs/research_notes/Ajan avatarları/agy-pets.md`.

## 1. Amaç
Beş yönlendirme ajanının her birine ayrı bir piksel karakter vermek: görüntü, ses, 3B, video, metin. Karakterler uygulamanın her ekranında gezer, koşar, zıplar, birbirini kovalar ve toplantı yapar. Duyguları vardır:
- hata olunca üzülür, üst üste hata olunca sinirlenir
- başarı görünce heyecanlanır
- uzun süre işlem olmayınca uyur
- dürtülünce sevinir, art arda dürtülünce kızar

Kullanıcı ad, renk ve aksesuarı değiştirebilir. Ajanların asıl işi (model önerme) bu aşamada yoktur ve dürüstçe "henüz yok" olarak kalır.

## 2. Benzer uygulamalar
- **Masaüstü evcil hayvanları:** vscode-pets 18 durumlu bir makinedir: oturma 5 sn, yürüme 6 sn, koşma 13 sn; koşu yürümenin 1,6 katı hızdadır, hız hayvan başına 0,7–1,3 kat rastgeledir. Üst üste gelen iki hayvan arkadaş olur ve kalp gösterir; arkadaşı koşan hayvan onu kovalar; imleçle üstüne gelince el sallar. Kareler 8 FPS GIF'tir, konum 100 ms'lik bir zamanlayıcıyla değişir. Bunun dışında:
  - vscode-pets: editör panelinin altında yürüyen evcil hayvanlar, durum makinesi, top atma, arkadaş etkileşimi.
  - Shimeji ve oneko: pencere kenarlarında yürüme, imleç kovalama.
  - Ortak kalıp: zeminde yürüme, rastgele ağırlıklı durum seçimi, kullanıcıyı engellememe.
- **Duygu dili:**
  - RPG tarzı baş üstü balon simgeleri: ünlem, soru, nota, kalp, öfke, ter, ampul, Zzz.
  - Zıplamada "squash and stretch": 12 animasyon ilkesinden biri.
- **Erişilebilirlik:**
  - WCAG 2.2.2: 5 saniyeden uzun süren ve kendiliğinden başlayan hareketi durdurma ya da gizleme yolu olmalıdır.
  - `prefers-reduced-motion` açıkken hareket azaltılmalıdır.
- **Performans:** yalnız `transform` ve `opacity` değişen CSS animasyonları ana iş parçacığına yük bindirmez. Sürekli çalışan bir `requestAnimationFrame` döngüsü bindirir; ayrıca bu projede CDP testlerini 5 saniyelik beklemelerle yavaşlattığı ölçülmüştü.

## 3. Seçilen yöntem
- **Çizim:**
  - 16×16 piksel ızgaralar. Bunlar Claude tasarımıdır ve özgündür: Claude Code maskotunun ruhunda ama kopyası değildir.
  - İki gövde (yuvarlak, kutu), üç bacak karesi, ayna göz kalıpları, ağız kalıpları.
  - Her ajana bir aksesuar:
    - görüntü: kamera şapka
    - ses: kulaklık
    - 3B: anten
    - video: klaket
    - metin: mezuniyet kepi
  - 10 duygu simgesi.
  - SVG `crispEdges`, aynı renkli yatay pikseller tek dikdörtgende birleşir. Görsel dosyası, font ve ağ yoktur.
- **Hareket, yerçekimi ve yol bulma (2B metin satır yüzeyleri ve zemin):**
  - Katman kenar çubuğu dahil tüm pencereyi kaplar (`position: fixed; inset: 0`); ajanlar boşluk boyunca düz çapraz uçmaz, gerçek yerçekimi ($g = 60 \times$ ajan boyutu px/sn²; 24 px için 1440 px/sn²) ile metinden metne tırmanır.
  - Her atlama (`hop`) sabit yatay hız ve dikey yerçekimi altında bir paraboldür: tepe noktası kalkış ve inişin daha yüksek olanının 0,75 ajan boyu üstündedir ($t_{\text{up}} = \sqrt{2(y_0 - y_{\text{tepe}})/g}$, $t_{\text{down}} = \sqrt{2(y_1 - y_{\text{tepe}})/g}$). Düşüşler (`fall`) serbest düşüştür ($\sqrt{2h/g}$, yan kayma en çok yürüyüş hızı × süre).
  - Erişilebilirlik sınırları: A yüzeyinden B yüzeyine atlama yalnız iniş noktası kalkış ucundan yatayda ≤5 ajan genişliği ve yukarıda ≤3,5 ajan yüksekliği içindeyse (aşağı her mesafe serbest) yapılır; ajan önce A'nın en yakın ucuna yürür. Bir yüzeyin ucundan yürümek altındaki en yüksek yüzeye (yoksa zemine) düşürür.
  - Yol bulma: mevcut yüzeyler üzerinde atlama ve düşüş kenarlarından oluşan çizgede Dijkstra en ucuz yolu seçer (maliyet = yürüyüş mesafesi + sabit atlama/düşüş maliyeti; en çok 12 adım, yüzey başına 150–400 ms duraklama; erişilemeyen hedefte erişilebilir başka hedef seçilir). Böylece kenar çubuğunda metinden metne tırmanır, geniş boşlukları aşmak için zemine inip yürürler.
  - Metin içeren öğelerde (`h1`–`h3`, kenar çubuğu `nav a`, `p`, `label`, `button.primary`) yüzey, `Range.getClientRects()` ile ilk boş olmayan satırın birleştirilmiş (±2 px) yatay aralığı ve `rect.top + round(0,28 × font-size)` büyük harf üst çizgisidir; metinsiz kutular (`.tool`, `.slot-tabs`, `.facts`, `.controls`) kenarlık kutusunun üst kenarını kullanır (`dialog` ve katman hariç, en az 1 ajan genişliği, en çok 80 yüzey).
  - Her ajanın kendi modül bağlantısı (`nav a[href="#/<id>"]`) ve o modül açıkken ekran `h1` başlığı kendi alanıdır; planlamada ağırlıklar ~%30 kendi yüzeyi, ~%40 diğer metin yüzeyleri, ~%20 zemin, ~%10 çıkış (toplantı ve duygu tepkisinde çıkış yok).
  - Yüzeyler yalnız karar öncesi, pencere boyutu, `hashchange` ve 200 ms kısıtlı `scroll` olayında toplanır (< 2 ms). Kaydırmada yüzeyi görünür kalan ajan göreceli x konumunu korur ve yeni y'ye geçişsiz oturur; kaybolan yüzeyde altındaki yüzeye ya da zemine düşer.
  - Çizim tamamen birleştirici iş parçacığındadır (`requestAnimationFrame` döngüsü yok): yürüyüş doğrusal CSS `transform` geçişi, atlama ve düşüş Web Animations API ile doğrusal X + `composite: 'add'` karesel Y (`cubic-bezier(0.33, 0.667, 0.667, 1)` yükseliş, `cubic-bezier(0.333, 0, 0.667, 0.333)` iniş, tepe ofseti $t_{\text{up}}/T$) anahtar kareleridir; iç sprite'ta yalnız kalkış/iniş ezilmesi, havada bacak karesi 2 oynar. `brain.ts` içindeki `positionAt` aynı parabolü verir.
- **Davranış beyni (`brain.ts`, `surfaces.ts`):** saf ve DOM'suzdur; zaman, yüzey listesi ve rastgelelik parametre olarak verilir.
  - Eylemler: bekleme, yürüme, koşma, yerinde zıplama, parabolik atlama (`hop`), serbest düşüş (`fall`), zemin kenarından çıkış/giriş (`exit`), oturma/uyuma, aynı yüzeyde ya da çok adımlı yolda kovalamaca, aynı yüzeyde arkadaşlık kalbi, zemine inip toplantı yapma.
  - Hata, başarı ve modül gezintisinde ilgili ajan erişilebilirse kendi başlığına/bağlantısına tırmanır; duygu kuralları ve süre sonunda nötre dönüş bu katmandadır.
- **Uygulamaya tepki, başka modüllere dokunmadan:**
  - Tek bir `MutationObserver` yeni `.error` / `[role=alert]` (hata) ve `.result` (başarı) öğelerini izler.
  - `window` hataları da hata sayılır.
  - Adres değişince ekrandaki modülün ajanı koşup gelir.
  - 90 saniye işlem olmayınca uyurlar.
- **Kullanıcıyı engellememe:**
  - Katman ve ajanlar `pointer-events: none` taşır. Dürtme, belge düzeyinde dinlenen `pointerdown` ile ajanın kutusuna bakılarak yakalanır; tıklama yine alttaki uygulamaya gider.
  - İmleç ajanın üstüne gelince ajan %35 saydamlığa iner.
  - Kenar çubuğunda her zaman bir aç/kapat düğmesi vardır (WCAG 2.2.2).
  - Azaltılmış harekette ajanlar köşede durur, yalnız yüzleri değişir.
  - Gizli pencerede zamanlayıcılar durur.
- **Özelleştirme (`localStorage` `agents.v1`):**
  - açık/kapalı; her ekranda ya da yalnız ajan sayfasında; boyut (küçük 24 px / ölçek 1,5 varsayılan, orta 32 px / 2, büyük 48 px / 3; eski kayıtlı `4` değeri `3`'e eşlenir); hız; toplantılar; uygulamaya tepki
  - ajan başına: ad, renk (8 hazır renk), aksesuar, gezinme
- **Ajan sayfası (`#/routing`):** büyük sahne, ajan başına özelleştirme kartı ve duygu deneme düğmeleri, genel ayarlar. Model önerisi `PlannedSlots` içinde "henüz yok" olarak kalır.

## 4. Plan
1. Tasarım (Claude): ızgaralar ve önizleme (`sprites.ts`).
2. Kod (agy): `pixel.ts`, `settings.ts`, `brain.ts` ve testleri, `AgentSprite`, `AgentLayer`, ajan sayfası, `App.tsx`'te katman ve düğme, 7 dil, CSS, CODE_MAP.
3. Claude 2. aşama (CDP):
   - her ekranda katmanın görünmesi
   - hareket (`data-x` değişimi)
   - dürtmenin tıklamayı engellememesi
   - yapay hata, başarı ve boşta bekleme tepkileri
   - toplantı
   - açma/kapama ve kalıcılık
   - özelleştirme
   - azaltılmış harekette hareketsizlik
   - 7 dil 800×560
   - kare kare görüntü
   - başka modüllerin uçtan uca testlerinin hâlâ geçmesi

## 5. Sınırlar
- Ajanlar görünür metin/UI yüzeylerinin üst kenarlarında ve alt zeminde gezer; pencere kenarlarına tırmanma ya da `dialog` içine girme yoktur.
- Toplantıdaki konuşma balonları metin değil, simgedir. Böylece 7 dilde de aynı kalır.
