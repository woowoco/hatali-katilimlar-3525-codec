# 3525 eşleştirme motoru | Bağımsız mimari inceleme

**Karar.** Aşama 1 yerel verilerle başlayabilir. Aşama 2 için işlem bazında karar sözleşmesi, eski oturum geçişi ve manuel ücretlendirme regresyonları ön koşul. İlk düzeltme model değiştirmek değil, doğru gelen önerinin Review ve düğme boyunca korunmasıdır. Operatörün ve modelin süre bütçesi ayrı kabul koşulları olmalı. Mevcut sistemin saniyeler içinde bitirdiğine ilişkin ölçüm yok.

## 1. Önceliğe göre bulgular ve kullanıcı etkisi

| Öncelik | Bulgu | Operatörün gördüğü sonuç |
|---|---|---|
| P0 | Keyword çoğunluğu işlem önerisinin yerine geçiyor. | B’ye ait işlem A satırında seçilebilir ve mevcut manuel düğmeyle A’ya gönderilebilir. |
| P0 | Geçerli firma kimliği ile anlamca doğru firma birbirinden ayrılmıyor. | Gerçek bir firmanın UUID’si denetimlerden geçerken ekranda başka bir ad veya ilgisiz bir kanıt gösterilebilir. |
| P0 | Geçersiz çıktı, teknik eksik ve gerçek eşleşmesizlik aynı yola düşebiliyor. | Operatör kesintiyi Codec önerisi sanabilir veya gönderdiği kaydı Review’da hiç göremeyebilir. |
| P0 | Ücretlendirme sonucu ile yerel kaydın sonucu birbirine bağlı. Oturumun veri kaynağı da sabitlenmemiş. | Başarılı işlem yeniden seçilebilir. Ayrı firma tıklamalarında güncelleme kaybolabilir. Demo kaydı, geçerli canlı oturumla canlı uç noktaya gönderilebilir. Bunlar kod yolları üzerinden saptanan risklerdir. |
| P0 | Küme anahtarında alan sınırları ve bazı Türkçe ayrımlar kayboluyor. | Tek hatalı temsilci kararı birden çok işleme yayılabilir. |
| P1 | Küçük bir eksik sonuç, beklenenden çok onarım çağrısı doğurabilir. Uzun işte iptal, istemciden sağlayıcıya güvenilir biçimde yayılmıyor. | Tek kayıt bile süre bütçesini tüketebilir. Ekrandan çıkmak model işini bitirmeyebilir. |
| P1 | Yükleme, Review, yerel kayıt ve sağlayıcı gecikmesi farklı maliyetler. | Birine yapılan yatırım diğerindeki beklemeyi gidermeyebilir. Önce ilk kullanılabilir sonuç, aktif inceleme ve işin tümünün süresi ayrı ölçülmeli. |

## 2. Her bulgunun kod kanıtı

1. **A/B/A yeniden üretildi.** Aynı `keywordGroup`, farklı üç işlem, boş override ve seçili küme ile gerçek `buildKeywordRows → groupByFirm` çıktısı **A → [1, 2, 3]** oldu. Ham ikinci eşleşmenin UUID’si B olarak kalıyor. `makeRow` en sık UUID’yi satıra yazıyor. `resolveFirmForTx` işlem düzeltmesi yoksa satırı `resolveFirm` ile çözüyor. `chargeFirm` tıklamada aynı çözümleyiciyi tekrar çağırdığı için yanlış A’yı kendi içinde tutarlı buluyor. Yalnız 2 seçilse bile hedef A olabilir. Beklenen varsayılan A → [1, 3], B → [2]. [Gruplama ve çözümleme](../extension/src/lib/ai.ts#L501) · [Tıklama anındaki denetim](../extension/src/popup/components/StepReview.tsx#L624)
2. **Model hatası ayrı bir sınıf.** Bugün dar aday motoru yok. Her batch tam numaralı firma listesini görüyor, fakat keyword alanları 40, gövde 80 karaktere kesiliyor. Doğru firma listede olsa da ayırt edici kanıt modele ulaşmayabilir. `validateMatches` yabancı ve yinelenen işlem kimliklerini ayıklıyor. Geçerli firma indeksini UUID’ye çeviriyor, adı ise modelden alıyor. Geçersiz alanı `keyword1` yapabiliyor. Alıntının alanda geçtiğini veya hedef firmayı desteklediğini sınamıyor. `validateAccountEuId` son adımda tür/boşluk/uzunluk denetliyor. Bunların hiçbiri B’ye ait bir işlemi gerçek A UUID’sinden tanıyamaz. [İstem](../ai-proxy/src/prompts.ts#L97) · [Doğrulama](../ai-proxy/src/prompts.ts#L367) · [Gönderim](../extension/src/lib/charger.ts)
3. **Codec’e giden üç farklı neden var.** Açık model `null` yanıtı, çözülemeyen indeks ve sentetik onarım sonucu aynı firma değerini alabiliyor. MiniMax timeout veya eksik yanıtta, Codex eksik kimlikte yer tutucu üretebiliyor. Başarısız batch önceden ayrılmış dizide boşluk bırakabiliyor. `buildKeywordRows` boş elemanı atlıyor, firma alanı null olan kaydı Codec’e alıyor. Kümeleme açıkken eksik çıktı genişletmeyi de bozabilir ve yalnız akışta kurtarılmış sonuçlar kalabilir. Başarı sayısı için dizi uzunluğu yetersiz. [MiniMax](../ai-proxy/src/categorize.ts#L312) · [Codex](../ai-proxy/src/categorize-codex.ts#L158) · [Sonuçların kaydı](../extension/src/popup/components/StepAnalyze.tsx#L311)
4. **Sunucu yanıtı ile yerel hata farklı olaylar.** `chargeOnce` başarılı HTTP/iş sonucundan sonra `appendAudit` bekliyor. Bu yazma veya ardından `chargeFirm` içindeki `saveSession` hata verirse UI önceki oturumu ve seçimi geri getiriyor. Yanıt kaybında da sunucunun işi tamamlayıp tamamlamadığı bilinmeyebilir. `busyFirm` yalnız ilgili bölümü kilitliyor. Audit oku–ekle–yaz, oturum ise tüm nesneyi yazıyor. Ayar düğmesi modu değiştiriyor, çağrı anında güncel ayar kullanılıyor. Mevcut Review’da “Tümünü seç” yalnız seçimi değiştiriyor, POST’a giden yol “Seçili (…) Ücretlendir”. Testi bu gerçek arayüze bağlayın. [Manuel düğme](../extension/src/popup/components/StepReview.tsx#L1413) · [Başarı ve geri dönüş](../extension/src/popup/components/StepReview.tsx#L701) · [Audit](../extension/src/lib/store.ts#L123) · [Mod seçimi](../extension/src/popup/components/StepSettings.tsx#L607)
5. **Küme çakışması yeniden üretildi.** `["a|b","c",""]` ve `["a","b|c",""]` için gerçek `fingerprint` çıktısı aynı, `a|b|c|`. `expandClusterMatches` temsilcinin firma ve kanıtını yalnız işlem kimliğini değiştirerek kopyalıyor. Anahtarı normalize edilmiş üçlüden JSON üretmek ayraç çakışmasını çözer, harf katlama çakışmasını sürdürür. [Kümeleme ve genişletme](../extension/src/lib/clustering.ts#L43)
6. **Onarım bütçesinde planda eksik bir nokta var.** MiniMax’ta 1–5 eksik kimlik için `runOneBatch` kendini tek deneme hakkıyla çağırıyor. Onarım yanıtında da aynı kimlikler eksikse aynı dal tekrar açılıyor. Bölme dalındaki derinlik kontrolü burada yok. Tek deneme, tüm çalışma için tek onarım anlamına gelmiyor. SSE kapanışı `clientGone` işaretliyor, sağlayıcıya ise istekte bulunması varsayılan opsiyonel bir sinyal aktarılıyor. Her iki sorun için de tekrar eden boş yanıt ve kopan istemci fixture’ı gerekir. [Onarım](../ai-proxy/src/categorize.ts#L571) · [SSE kapanışı](../ai-proxy/src/server.ts#L166) · [Sinyal](../ai-proxy/src/server.ts#L226)
7. **Hız iddialarının sınırı.** Yükleme firmaları aldıktan sonra bellekte eski oturuma ekliyor, işlemleri ikinci istekle alıyor. Kalıcı yazma iki cevap sonrasında. Review’da işlem/firma indeksleri ve görünür satır sınırı zaten var. Buna karşılık seçim firma gruplamasına giriyor, görünür seçiciler firma listesini oluşturuyor. Ara kayıt tüm oturumu yazıyor, küme kapsamı her kimlik için sonuç dizisini tarıyor. Bunlar ölçüm noktalarıdır. [Yükleme](../extension/src/popup/components/StepFetch.tsx#L39) · [Review](../extension/src/popup/components/StepReview.tsx#L135) · [Ara kayıt](../extension/src/popup/components/StepAnalyze.tsx#L236)

## 3. Doğrulananlar, hipotezler ve operatör kararları

**Doğrulama kapsamı.** Çalışma ağacındaki plan ve kaynaklar incelendi (depo HEAD `fbce3dc`). Yukarıdaki iki sentetik örnek yerelde çalıştırıldı. Tip kontrolü, 45 proxy + 242 eklenti + 2 yerel uçtan uca test ve eklenti derlemesi geçti. Testlerde sağlayıcı çağrısı veya canlı ücretlendirme yapılmadı. Gerçek yanlış firma sıklığı, katalogdaki benzer adların yaygınlığı, sağlayıcı kuyruğu, Chrome gecikmesi ve operatörün inceleme süresi ölçülmedi. Bu sonuçlarla üretim hızına veya doğruluğuna sayı verilemez.

### Üç alan ve doğruluk kararı

Önerilen karar birimi işlemdir. Her aday için hangi alan, özgün metindeki hangi kesit, hangi kural/takma ad ve hangi katalog sürümüyle eşleştiği tutulur. Modelin seçimi hem bu aday kümesinde olmalı hem de kanıt o firmayı ayırt edebilmelidir. Örneğin “EVET” metinde gerçekten geçse bile tek başına A’yı desteklemez. Ad her zaman doğrulanmış UUID’den katalogda çözülür. İki firmanın aynı kanıtı paylaşması veya güçlü karşı kanıt bulunması halinde kayıt incelemeye ayrılır. Tüm yapısal kontrolleri geçen anlam hatası ancak bağımsız etiket, operatör düzeltmesi ve örneklem denetimiyle saptanabilir.

| Örnek girdi veya durum | Beklenen sonuç |
|---|---|
| `IPTAL / AKTIFBANK / onay` | Onaylı tekil takma ad varsa Aktif Bank önerisi. Kanıt keyword2’deki özgün kesit. |
| `A-MARKA / B-MARKA / C-MARKA başvurusu` | Üç ayrı firma sinyali görünür. Sütun sırası, metnin uzunluğu, model güveni veya iki zayıf tekrar tie-break olamaz. Açıkça doğrulanmış bir ayırıcı yoksa çakışmalı. |
| `EVET / IPTAL / EVET` | Genel sözcükler atama üretmez. Katalog tam ve inceleme bitmişse firma bulunamadı. İndeks kapsamı bilinmiyor veya gövdenin önemli kısmı eksikse analiz tamamlanamadı. |
| A’nın `contains: AK` ve B’nin `exact: AKBANK` kuralı | İki kural isabeti gösterilir. Kural sırasına göre atama yapılmaz. Operatör genel kuralı daraltabilir. Aynı UUID’ye giden iki isabet tek adayda birleşir. |
| “Ada” ve “Ada Finans” veya aynı adlı iki farklı UUID | Parça eşleşmesi aday çıkarır. Tekil tam takma ad ve çelişkisiz kanıt ayırabilir. Aynı ad tek başına yeterli değildir. |
| Kuraldaki A adı mevcut, UUID eski | Kural onarım bekler. Yeniden bağlama operatörün onayıyla yapılır. Katalog eksikse çözümleme tamamlanamadı. Teknik null, Codec’e seçim oluşturmaz. |
| `IŞIK / Işık / ISIK` veya `İPTAL / IPTAL` | Türkçe büyük-küçük harf dönüşümü ile aksan/ASCII katlama ayrı izlenir. Geniş katlama aday aramasını genişletebilir. Farklı adların aynı anahtara dönüşmesi karar veya küme birleştirme gerekçesi olamaz. |
| Aynı iki keyword, gövde sonunda farklı marka | Ayrı karar. İlk sürümde yalnız özgün üç alanı ve kararı etkileyen tüm bağlamı aynı olan kayıtlar sonucu paylaşır. Kopyalanan kanıt her özgün kayıtta yeniden doğrulanır. |

`overrideMatcher.matchItem` tüm eşleşen kuralları verir, `firstMatch` sıra kullanır. Bugünkü `exact` trim sonrası tüm alan, `contains` alt dize, ikisi de JS `toLowerCase()` kullanır. Yeni Türkçe arama mevcut kural anlamını sessizce değiştirmemeli. `buildOverrideFragment` aynı normalize ad için son katalog indeksini tutuyor. UUID’siz bir kural böylece son firmaya bağlanabilir. Ayrıca notlar isteme dahil ve kural isabetinde modelden hedefi çıkarması isteniyor. Belgedeki “notes ignored”, dry-run ile modelin birebir eş olduğu ve “chargeOnce throw eder” ifadeleri yürütme garantisi değildir. Dosya zarfı, depolama zarfı ve modele giden numaralı kural nesneleri ayrı sözleşmelerdir. [Matcher](../extension/src/lib/overrideMatcher.ts#L38) · [İsteme dönüşüm](../ai-proxy/src/prompts.ts#L198) · [Format belgesi](OVERRIDES-JSON-FORMAT.md)

**Operatör kararları.** Hangi takma adların tekil kanıt sayılacağı, hangi iş sonucunun Codec’e uygun olduğu, belirsiz kayda bilinçli manuel atama usulü, yanlış öneri üst sınırı ve asgari kapsam iş kararlarıdır. Teknik hata otomatik Codec adayı olamaz. Manuel işlem düzeltmesi güncel ve doğrulanmışsa korunur. Grup değişikliği açık seçim, etkilenen kimlikler ve önceki hedeflerin önizlemesiyle işlem düzeyinde kaydedilir.

## 4. Plan düzeltmeleri ve kabul koşulları

### Önce saniyeyi ve doğru kararı birlikte ölçün

“İlk SSE geldi” kullanıcının işini yaptığı an değildir. Tıklamadan ilk **kanıtlı ve kullanılabilir** satıra, ilk satırdan gerekli düzeltme/incelemenin bitimine ve son seçilmiş kimliğin son durumuna kadar üç ayrı saat tutun. Operatör aktif süresini ve toplam beklemesini, model duvar süresini ve toplam çağrı işini ayrı raporlayın. Tekil karar ile toplu işin tamamı için saniye cinsinden ayrı üst sınırları deney öncesi yazın. Kullanıcının dakika beklememe koşulu gereği normal akışta p95’in bir dakikaya ulaşması kabul engelidir. Bu yalnızca dış sınırdır. İlk kullanılabilir satır ve seçim tepkisi için çok daha kısa hedef gerekir. Toplu işte ilk satırı erken göstermek, tamamlama süresi hedefinin karşılandığı anlamına gelmez.

| Deney | Çözdüğü sorun ve bedeli | Kararı belirleyen ölçüm |
|---|---|---|
| Firma listesi ve kanıt kesitleri | Her batch’te tam liste, kurallar, telefon ve uzun çıktı taşınıyor. Daraltma token tasarrufu getirebilir fakat doğru firmayı eleyebilir. Telefonu çıkarın, uzun metinden ayırt edici kesiti koruyun. | Aynı örnekte tam/dar aday, girdi-çıktı ve varsa önbellekten okunan tokenlar, kesilme yüzünden kaçan firma, adayda doğru firma oranı. |
| Batch ve paralellik | Küçük batch ilk kararı öne alabilir, listeyi daha çok tekrarlar. Büyük batch ilk satırı geciktirir ve bozuk yanıtın etki alanını büyütür. MiniMax çoklu batch’te ilk grubu tek işler, sonra 16’ya kadar işçi kullanır. Codex sınırı 2. | 1, 50, 500, 3.600 işlemde soğuk/sıcak, tekrarlı/benzersiz veri. İlk satır ve toplam p50/p95, kayıt/s, 429, eksik/split. Batch boyutu değişirse her iki yoldaki sonuç konumlandırmasını txId ile sınayın. |
| CLI ve reasoning | Codex model listesini süreçte önbellekler, her batch için geçici dizin, şema ve yeni CLI açar. Reasoning ayrı değişkendir. MiniMax’ta effort aktarımı kodda belirli Flash modeline koşullu. | Sahte yerel çocuk süreçle hazırlık/açılış/dosya süreleri. Aynı model ve girdide desteklenen effort başına kalite, çıktı tokenı ve süre. Kalıcı süreç ancak açılış baskınsa ve iş izolasyonu korunuyorsa değerlidir. |
| Sağlayıcı beklemesi | Yerel kuyruk, sağlayıcı çağrısı, doğrulama ve UI teslimi birbirine karışabilir. | Başlama, gönderme, ilk yanıt, son yanıt, doğrulama ve kullanılabilir satır zaman damgaları. Sağlayıcı iç kuyruk süresi telemetri yoksa bilinmiyor olarak kalır. Mock ile gerçek model hızı ölçülemez. |
| Retry ve iptal | Yeniden deneme, backoff, eksik kayıt onarımı ve bölme ayrı maliyetler. Sınırsız onarım veya kopmuş istemci arka planda işi sürdürebilir. | Kök iş başına çağrı/token/zaman bütçesi, aynı eksik kümede ilerleme, iptalden son sağlayıcı isteği/CLI çıkışına süre. Bütçe bitince kalan kimlikler tamamlanamadı. Yeniden deneme yalnız eksiklere. |
| Tek geçiş ve bir ek salt okunur kanıt turu | Tek geçiş daha az gidiş dönüş ister. Ek tur yalnız zor vakada kaçan adayı bulursa değerlidir. Aynı dar listedeki ayrıntıyı tekrar okumak dışlanmış firmayı geri getirmez. | Aynı kör etiketli vakalar, katalog, model ve effort. Ek sorgu sürümlü katalogda arayabilsin. Kurtarılan doğru, yeni yanlış, çekimserlik, çağrı/token, ilk ve son p95, operatör düzeltme süresi. Süre ve hata bütçesinde net doğru kapsam artışı yoksa tek geçiş. |

Hızlı yol için basit ve çelişkisiz kayıtları önce yerelde **öneri** olarak hazırlayın. İstisnaları kanıtı ve karşı adayıyla tek ekranda gösterin. Süre bittiğinde görünür eksik durumuyla dönün. İş bitmiş sayılması için kapsam eşiği de geçilmeli. Ek araç yüzeyi yalnız etkin işteki maskelenmiş işlem kanıtı ve sürümlü firma sorgularından oluşmalı. Proxy her çağrıda iş kapsamı, alanlar, sonuç limiti ve bütçeyi uygulamalı. Operatör oturumu, ücretlendirme API’si, shell ve yazma yetkisi modele kapalı kalır. Mevcut açık `READ-ONLY` kuralı korunur. [Codex çağrısı](../ai-proxy/src/categorize-codex.ts#L264) · [MiniMax isteği](../ai-proxy/src/categorize.ts#L467)

### Yükleme, Review ve kurtarma

| Seçenek | Uygulama eşiği | Bedel ve kabul deneyi |
|---|---|---|
| Bellek içi indeks + Chrome depolama | Seçim/arama/gruplama ana iş parçacığını tutuyorsa mevcut Map’leri yeniden kullanın. Kapsamı Set ile denetleyin, seçimi gruplamadan ayırın, firma seçiciyi düzenleme sırasında açın. | İndeks hazırlama, RAM ve geçersizleştirme maliyeti. Soğuk yükleme, yeniden açılma, heap, uzun görev, seçim ve arama p95. İki API yanıtını aynı yükleme sürümünde doğrulayıp birlikte yayımlayın. Paralellik için bağımsızlık ve yük testi gerekir. |
| Eklentide IndexedDB | Oturumun tamamını yazma, kota veya sekme kapanınca kaldığı yerden devam ihtiyacı baskınsa. | Şema/taşıma ve işlem yönetimi. Batch başına bayt ve yazma süresi, kota hatası, yarıda kapatma ve yeniden açmada eksik/yinelenen kayıt. Sonuç ve durum aynı yerel transaction içinde. |
| Proxy’de SQLite | Proxy yeniden başladıktan sonra işin ve sonuçlarının geri okunması şartsa. | Yeni kalıcı veri sahibi, şema, erişim, saklama/silme ve yedekleme yükü. Yeniden başlatmada kayıp/tekrar iş, kurtarma süresi ve disk hacmi. Sağlayıcı beklemesini gidermek için gerekçe yok. |

**Geçiş ve geri alma.** Kaynak, yükleme kimliği, seçilen txId kümesi, katalog/kural sürümü ve analiz kimliği sabitlensin. Eski `session.v1` kopyası korunarak sürümlü bir alana taşınsın. Kaynağı bilinmeyen eski kayıtlar okunabilir, canlı ücretlendirme için kaynağı doğrulayan yeni yükleme gerekir. FetchedAt veya bugünkü demo anahtarı kaynak ispatı olamaz. Mod değişince eski seçim ve devam eden iş ayrılır, gecikmiş SSE yeni oturuma uygulanmaz. `chargedIds`, `ignoredIds`, alt küme, audit, işlem ve grup düzeltmeleri, doğrulanabilir üyelikleriyle korunur. Eski grup üyeliği belirsizse taşınan düzeltme inceleme bekler. Tekrar analiz operatörün işlem düzeltmesini ezemez. Aynı txId başka kaynakta otomatik devralınmaz.

Kural içe/dışa aktarımında v1 çıplak dizi, v2 dosya zarfı, depoda v2 önceliği ve eski TSV/CSV/pipe yapıştırma korunur. Dosyayı dışa verip yeniden alarak ID çakışması, eksik ID, boş keyword, exact/contains ve satır bazında hatayı sınayın. Ara SSE sonuçlarını çalışma + txId ile bir kez uygula, beklenen kimlik kümesinden eksikleri türet. Tamamlananları yeniden açınca göster. Geri almada eski okuyucuya dönmeden önce yeni manuel düzeltmeleri ve son ücretlendirme/uzlaştırma kayıtlarını koru. Yedeği körlemesine yüklemek başarılı işlemi yeniden açabilir. Geçişin maliyeti ek disk ve çift sürüm denetimidir. Kabul deneyi her yazma sınırında kesinti ve iki yönde kayıt bazında karşılaştırmadır. [Oturum ve kural deposu](../extension/src/lib/store.ts#L45) · [Dosya içe aktarımı](../extension/src/lib/overrideExport.ts)

**Manuel ücretlendirme.** Gönderimden önce kalıcı niyet kaydı ve ortak tek-yazıcı kilidi önerilir. Niyet kaydı yazılamazsa gönderim başlamaz. Sunucunun teyit ettiği başarıdan sonra audit/oturum yazması bozulursa yerel onarım bekler. Yanıt kaybında sonuç belirsiz kalır. İki durumda da yeniden açılış ikinci POST doğurmamalı. Uzlaştırma için yetkili sunucu teyidi veya operatör kontrolü gerekir. Belgelenmiş idempotency/sonuç sorgusu yoksa istemci tek başına sunucuda tam bir kez çalışmayı garanti edemez. Maliyet bir ön yazma ve olası uzlaştırma işidir. Karar ölçütü çökme ve çift tıklama deneylerinde aynı işlemin tekrar gönderilmemesidir.

### İlk iki aşamanın kapıları

1. **Aşama 1 başlangıcı.** İzole yerel mock, sabit katalog ve sentetik regresyonlar hazır olmalı. Canlı ağ ve LIVE=1 kullanılmaz. Bugünkü hatalı A/B/A ve küme örneklerini yeniden üreten taban kaydı alınır. Maskeli ve operatörce etiketli veri yoksa teknik taban ölçülebilir, gerçek eşleştirme kalitesi kararı bekler. Çıktı tek sayfalık karar özeti olmalı: yanlış, doğru, önerisiz, tamamlanamayan, ilk sonuç ve bitiş süreleri.
2. **Aşama 1 kabulü.** Kilitli değerlendirme setini kural/eşik ayarından ayırın. Aynı şablon/küme iki tarafa sızmasın. Etiket firma UUID’si, gerçekten eşleşmesiz veya insan kararı gerekli olabilir. Genel sözcük, çakışma, seyrek firma, uzun gövde ve Türkçe ayrımlarını ayrı raporlayın. Yanlış oranı = yanlış firma önerileri / tüm somut firma önerileri. Öneri kapsamı = somut öneri alanlar / tüm seçilmiş benzersiz işlemler. Doğru kapsam = doğru firma önerileri / tüm seçilmiş işlemler. Codec iş kararlarını ayrıca sayın. Pay, payda ve belirsizlik aralığını verin. Yanlış ve kapsam eşiklerini sonuçlara bakmadan belirleyin. Sıfır öneride hata oranı tanımsızdır. Aday recall@K = gerçek firması katalogda bulunan etiketli işlemler içinde o firma ilk K adayda olanların oranı. Katalogda bulunmayan gerçek firmaları ayrıca sayın. Aynı örnekte ham model, doğrulanmış sonuç, genişletilmiş sonuç, Review ve düğme hedefini yan yana tutarak ilk sapma katmanını bulun.
3. **Aşama 2 başlangıcı.** İşlem bazında durum, kanıt, güncel katalog ve manuel öncelik sözleşmesi onaylı olmalı. Dar aday motoru aşama 3’teyse aşama 2 tam katalogla başlar. Katalog üyeliği semantik doğrulama yerine geçmez. Güvenli küme eşdeğerliği hazır olana kadar riskli birleştirme kapalı olmalı. Demo/kaynak ve geri alma senaryoları bu aşamanın parçasıdır.
4. **Aşama 2 kabulü.** A/B/A’da ham öneri, ekran ve mock POST hedefi aynı. Açık işlem düzeltmesi yalnız seçilen kimliği değiştiriyor. Her seçilmiş kimlik tam bir görünür durumda, eksik/çakışmalı kayıt hazır seçimde yok. Gerçek Codec seçiminin tek hedefi `00000000-0000-0000-0000-000000000000`. Bilinen yanlış dönüşüm fixture’larında sıfır hata, kör sette önceden belirlenmiş yanlış oranı, kapsam ve süre eşiklerinin tümü gerekli. Operatörün aktif inceleme süresi de geçmeli. Modelin her çağrısını hızlandırıp insanın daha çok satır düzeltmesine yol açan sürüm kabul edilmez.

**Mevcut test kanıtı.** Proxy testleri sahte yanıtla doğrulama, kısmi sonuç ve timeout davranışını kapsıyor. Eklenti testleri seçim kesişimini, düzeltme önceliğini, Codec çözümünü, küme genişletmeyi ve normal şartlarda audit yazmayı kapsıyor. Yerel uçtan uca test, ücretlendirme fonksiyonunu test kodundan açıkça çağırıyor. Bunlar gerçek düğmenin olay zincirini veya başarılı POST’tan sonraki disk hatasını sınamıyor. [Proxy testleri](../ai-proxy/src/__tests__/categorize.test.ts) · [Firma ve seçim testleri](../extension/src/__tests__/ai.test.ts#L915) · [Ücretlendirme testleri](../extension/src/__tests__/charger.test.ts) · [Yerel akış testi](../tests/e2e.test.ts#L119)

**Eklenmesi gereken testler.** Gerçek Review bileşenini yerel mock’a bağlayın. Açılış, SSE, yeniden açma, seçim, tümünü seçme, kural düzenleme ve firma değiştirmede POST sayısı sıfır kalmalı. Manuel düğmeye basıldığında yalnız seçili kimlikler amaçlanan UUID’ye bir kez gitmeli. A/B/A, Codec, çift tık, iki firma/iki görünüm, eski seçim ve demo→canlı geçişini deneyin. Başarılı mock POST’tan sonra önce yalnız audit yazmasını, ayrı deneyde yalnız oturum yazmasını bozun. Yeniden açılışta durum görünür olmalı ve ikinci POST engellenmeli. Sunucu reddi ile sunucu işleyip yanıtın kaybolmasını ayrı simüle edin. Yinelenen SSE, sürekli boş onarım cevabı, iptal, küme kapalı/açık ve yarıda veri geçişi için tam kimlik kapsamını ve sınırlı çağrı sayısını doğrulayın.

**Yayın kararı.** Ölçüm ve regresyon aşamasına geçilebilir. Doğruluk, manuel gönderim ve saniye bütçeleri birlikte doğrulanana kadar yeni motor yalnız gölge karşılaştırmada değerlendirilmeli. SQLite, genel reasoning artışı ve her kayıtta ek model turu için mevcut kanıt yatırım gerekçesi oluşturmuyor.

## Uygulama sonrası yerel doğrulama

Analiz ekranında **Hızlı yerel inceleme** üç özgün alanı aynı olan kayıtları tek temsilcide inceler. Proxy katalog adlarını ve operatör kurallarını kullanır. Bu yolda sağlayıcı veya CLI çağrısı yoktur. Tekil kanıt bulunmazsa işlem incelemede kalır. **Eksikleri modelle incele** seçili aralıkta tamamlanamayanları işler. Model incelemesinde 45 saniyelik istemci bütçesi uygulanır. Bu bütçe kalite veya bütün grubun bitiş garantisi vermez.

Proje kökündeki güncel HAR yerelde okundu. 633 firma, 5.929 benzersiz işlem ve 1.498 farklı özgün metin üçlüsü var. 35 gövde önceki 80 karakter sınırından uzun. Operatör kuralları olmadan, Node üzerinde gerçek kümeleme, yerel karar ve genişletme fonksiyonları üç çalıştırmada 453–533 ms sürdü. Ardından Review gruplarının veri hesabı 7–35 ms sürdü. Sonuç 2.157 öneri, 17 çakışma ve 3.755 yetersiz kanıt. HAR firma doğruluk etiketi sağlamıyor. Bu ölçüm Chrome çizimi, disk, operatör süresi veya sağlayıcı çağrısı içermiyor.

Eski, kaynağı belirsiz oturum görünür kalır. Yeni yükleme yayınlanırken eski oturum yerel depoda `session.legacy.v1` olarak saklanır. Canlı işlem için güncel canlı yükleme gerekir. Yeni oturumlarda aynı kaynağın değişmemiş işlemlerine ait elle yapılan düzeltmeler korunur. Ücretlendirme sonucundan emin olunamadığında Review gönderimi kilitler. Operatörün sunucudaki sonucu doğrulayıp yerel kaydı uzlaştırması yeni bir POST üretmez.

## Teslim durumu

292 yerel test, tip kontrolü ve iki derleme başarılı. Proxy derlemesiyle localhost üzerinde sağlık, model listesi ve yerel inceleme SSE yanıtı doğrulandı. Codex paketi yalnız Codex yolu çağrıldığında çözülür. Bu çalışma alanında paket bulunmadığı için Codex sağlayıcısı çalıştırılmadı. Gerçek sağlayıcı süresi, Chrome uçtan uca süresi ve etiketli veriyle eşleştirme doğruluğu henüz ölçülmedi. Canlı ücretlendirme yapılmadı. Değişiklikler çalışma ağacında ve henüz dağıtılmadı.

## İkinci entegrasyon

Tekil katalog ve alan kanıtı olan kayıtlar ayrı gruplara alınır. Model firma numaraları tam katalogdaki numaraları korur. Proxy, işlem için verilen aday listesinin dışındaki yanıtı kabul etmez. Kanıtı zayıf veya çakışmalı kayıtlar tam kataloğu kullanır. Gruplama, ek model isteği üretmeden sığan güçlü aday gruplarını öne alır.

MiniMax Flash, gerekirse bir salt okunur kanıt sorgusu yapabilir. Sorgu o batch içinden en fazla beş işlem kimliği alır ve işlem başına en fazla on iki katalog veya kural isabeti döndürür. Ek turdan sonra model yalnız sonuç döndürür. Codex aynı aday kapsamını kullanır ve mevcut tek geçişli yapılandırılmış yanıtla çalışır. Eklenti sağlayıcıya çevrimiçi süre veya kalite ölçümü yapmak için HAR göndermedi.

Firma ve işlem listesi aynı anda istenir ve iki yanıt da alındığında yayımlanır. Review firma başına 50 satırlık sayfalar açar. Firma düzeyindeki seçim ve manuel gönderim, sayfa değişse de aynı işlem kimlikleriyle çalışır. Akış durduğunda SSE okuyucusu ve zamanlayıcı temizlenir.

HAR üzerinde 1.498 temsilci 30 batch olarak kaldı. Beş batch dar katalog kullanabildi. Kullanıcı istemlerinin toplam UTF-8 boyutu 1.873.409 bayttan 1.620.623 bayta indi. Bu ölçüm token, önbellek veya model bekleme süresi ölçümü içermez. İndeksli yerel karar ve genişletme üç çalıştırmada 61–97 ms sürdü. Örnek oturum JSON'u 2.886.799 bayt ve Node serileştirmesi 31–37 ms idi. Chrome depolama yazma/bekleme süresi henüz ölçülmedi. Bu aşamada depolama motoru korunuyor. IndexedDB veya SQLite yatırımı için Chrome yazma maliyeti ya da proxy yeniden başlatma sonrası kurtarma ihtiyacı ölçülmeli.

## Üçüncü entegrasyon

Analiz sırasında tamamlanan öneriler ayrı bir ara kayıt anahtarına yazılıyor. Yeniden açılışta yalnız aynı yükleme ve analiz kimliğinin ara kaydı birleştiriliyor. Son sonuç yayımlanırken ara kayıt aynı yazmada temizleniyor. Eski oturum biçimi okunabiliyor. Bu değişiklik için IndexedDB veya SQLite taşıması gerekmiyor.

Güncel HAR örneğinde tam oturum verisinin JSON boyutu 2.886.799 bayt. İlk 500 sonuçtan üretilen örnek ara kayıt 127.264 bayt. Bunlar serileştirilmiş veri boyutları. İzole tarayıcı denemesinde eklenti yüklenmediği için Chrome depolama gecikmesi ölçülemedi.

`node --import tsx tests/measure-motor.ts <yakalama.har> [etiketler.json] [önceki-sonuçlar.json]` komutu HAR'ı çevrimdışı işler. Etiket dosyası işlem kimliklerini firma UUID'sine veya gerçek eşleşmesizlik için null değerine eşler. Önceki sonuç dosyası, JSON biçiminde bir işlem önerisi dizisidir. Komut yalnız toplu sayımları yazdırır. Etiket sağlanınca yanlış önerileri ve gerçek firmanın dar kapsam dışında kaldığı işlemleri sayar. Önceki sonuç sağlanınca ortak işlemler arasındaki firma farklarını sayar. Güncel HAR etiket içermediği için doğruluk kapısı açık kalır.

Windows'ta proxy, proje içi Codex paketi eksikse mevcut kullanıcı kurulumundaki CLI'ı arar. Sağlayıcıya model sorgusu gönderilmedi. Chrome yeniden açma süresi, gerçek sağlayıcı hızı, etiketli kabul ve canlı dağıtım ayrı doğrulama adımları olarak açık.

## Chromium depolama kabulü

Gerçek eklenti depolama fonksiyonları, izole Chromium profili ve 5.929 sentetik işlemle çalıştırıldı. Tam oturum yaklaşık 2,9 MB, 500 sonuçluk ara kayıt yaklaşık 132 KB. Her işlem 20 kez ölçüldü. Tam oturum yazımı 591 ms medyan ve 776 ms p95, ara kayıt 30 ms medyan ve 64 ms p95, oturum okuma 254 ms medyan ve 325 ms p95 sürdü. Süreler bu makinede ve bu veri boyutunda ölçüldü. Ekran çizimi ve sağlayıcı beklemesi dahil değil.

İlk denemede ara kayıt, oturum kimliğini denetlemek için yaklaşık 2,9 MB okuyordu. Bu denetim küçük bir etkin analiz anahtarına taşındı. Sonuç yayımlandığında anahtar ve ara kayıt birlikte temizlenir. Geç gelen ara yazım reddedilir.

Tarayıcı süreci kapatılıp aynı profille tekrar açıldığında 500 sonuç korundu ve diğer 5.429 işlem tamamlanmamış kaldı. Nihai sonuç yayımlandığında önceki ara kaydın uygulanmadığı doğrulandı. Sık yazılan ara kayıt için Chrome depolaması korunuyor. Tam Review açılış süresi ve gerçek sağlayıcı kabulü ayrı ölçümler olarak açık.

## Review tarayıcı kabulü

Aynı makinede izole Chromium profili, gerçek eklenti derlemesi ve 180 sentetik firmaya dağıtılmış 5.929 işlemle önceki ve sonraki sürüm karşılaştırıldı. Beş açılışın medyanları aşağıdadır. Açılış, ilk satır ortaya çıktıktan sonra iki çizim karesini içerir. Seçim ve arama tarayıcı arayüzü üzerinden çalıştırıldı.

| Ölçüm | Önce | Sonra |
| --- | ---: | ---: |
| Review açılışı | 5.699 ms | 978 ms |
| Satır seçimi | 1.073 ms | 123 ms |
| Arama sonucu | 1.018 ms | 110 ms |
| İlk açılışta oluşturulan işlem satırı | 5.929 | 396 |

Review ilk sayfada en fazla 12 firma açar. Her firma için en fazla 50 işlem satırı oluşturulur. Seçimler sayfa değişirken korunur. Arama işlem kimliğini ve metnini tarar. Firma kuralları operatör istediğinde yüklenir. Tek bir işlem aramayla bulundu ve firma değişikliği depoya kaydedildi. Bu aksiyon ücretlendirme çağrısı üretmedi.

297 yerel test, tip kontrolü ve güncel eklenti derlemesi geçti. Ayrıca gerçek proxy'nin MiniMax HTTP çağrısı tamamen localhost'taki sahte sağlayıcıya yönlendirildi. Bir salt okunur kanıt sorgusu, bir sonuç çağrısı ve SSE kapanışı doğrulandı. Sağlayıcının kendi gecikmesi ve etiketli verideki eşleştirme doğruluğu bu deneylerin dışında.

## Gerçek Codex Luna sağlayıcı denemesi

Yerel Express proxy ve kurulu Codex CLI üzerinden `gpt-6-luna` modeline iki ayrı 12 kayıtlık istek gönderildi. Model kataloğundaki varsayılan reasoning seviyesi medium kullanıldı. İki istek de SSE üzerinden tamamlandı. Süre proxy isteğinin başlangıcından ilk tamamlanan batch olayına kadar ölçüldü. Her istek bir batch içerdiği için toplam süre aynı hassasiyette eşitti.

| Örneklem | İşlem durumu | Doğru firma önerisi | İlk ve son sonuç |
| --- | ---: | ---: | ---: |
| Önceden etiketlenmiş sentetik vakalar | 12/12 | 7/7 | 22,97 sn |
| HAR'dan türetilmiş, tek katalog kanıtı bulunan maskeli örnekler | 12/12 | 12/12 | 24,95 sn |

Sentetik sette iki çakışma, iki eşleşmesiz işlem ve bir eski kural sonucu da beklenen duruma ayrıldı. HAR yerelde okundu. Sağlayıcı yalnız sentetik işlem kimlikleri ve takma firma adları ile bunların hangi alanda bulunduğunu gösteren maskeli metni aldı. Bu örneklemde referans, HAR işleminin gerçekten ücretlendirileceği firma yerine metindeki tekil katalog kanıtıdır. Bu nedenle sonuç üretim doğruluğu veya büyük batch gecikmesi tahmini olarak kullanılamaz. Sağlayıcı fatura bedeli gözlemlenmedi. Ücretlendirme yapılmadı.

## Codex Luna ile 600 HAR kaydı

Güncel HAR'ın ilk 600 benzersiz işlemi ve 633 firmalık katalog kullanıldı. İşlemler tekrarlı metin olsa bile birleştirilmedi. Yerel maskeleme firma işaretlerinin bulunduğu alanları, genel işlem kelimelerini ve boşluk durumunu korudu. Gerçek kimlikler, firma adları ve kalan serbest metin takma değerlerle değiştirildi. Operatör kuralı eklenmedi. Ölçüm gerçek `gpt-6-luna` sağlayıcısıyla, medium reasoning ve iki paralel Codex işçisiyle yapıldı. Laboratuvar istemcisi, eklentideki 45 saniyelik iptal noktasından sonra da bağlantıyı açık tuttu.

Maskeli referansta 107 işlemde tekil katalog kanıtı, 15 işlemde çakışan kanıt ve 478 işlemde katalog kanıtı yoktu. Aynı örneklemde yerel sınıflandırma hesabı 33 ms sürdü ve bu üç grubun tamamını beklenen duruma ayırdı. Bu süre depolama, tarayıcı çizimi veya insan incelemesi içermiyor. HAR, işlemlerin gerçek hedef firmaları için insan doğrulaması sağlamıyor.

| Ölçüm | Gerçek Luna sonucu |
| --- | ---: |
| İlk 50 kayıt | 79,31 sn |
| 45 saniyede dönen kayıt | 0/600 |
| 300 kayıt | 228,66 sn |
| Tüm kayıtlar | 600/600, 444,05 sn |
| Tamamlanan batch | 12/12 |
| Firma önerisi | 105/600 (%17,5) |
| Çakışma | 17 |
| Eşleşme yok | 478 |

105 firma önerisinin tamamı maskeli örneklemdeki tekil katalog kanıtına uydu. Tekil kanıtı olan 107 işlemin ikisi çakışmalı kaldı. Çakışan katalog kanıtına rağmen firma önerisi üretilmedi. 478 eşleşmesiz sonuç, maskeleme sonrasında kalan girdiler üzerinden verildi ve canlı iş verisinde firmanın bulunmadığını kanıtlamaz. Mevcut 45 saniye sınırı bu çalışma için ilk grubun dönmesinden önce doluyor. Canlı ücretlendirme yapılmadı.

## Karma inceleme ve Luna hız denemesi

Analiz ekranında yerel, model ve karma inceleme ayrı düğmelerden seçilir. Karma inceleme önce yerel önerileri ve açık çakışmaları kaydeder. Yalnız ek karar gerektiren işlem temsilcileri modele gider. Elle atanmış, kaldırılmış ve ücretlendirilmiş kayıtlar model kuyruğundan çıkarılır. Model süresi 45 saniye, 3 dakika veya 10 dakika olarak seçilebilir. Kesinti olursa yerel sonuçlar ile dönmüş model grupları korunur.

Yerel eşleştirme artık Türkçe harfleri eksik yazılmış tekil katalog adlarını tanır. Birden fazla firma aynı yazıma düşerse ayrı bir çakışma oluşturur. Boşluk farkıyla yazılmış ve tek katalog adayına bağlanan zayıf bir kanıt yerelde bekler. Model o alanı gerçek alıntıyla doğrularsa firma önerisi olabilir. Güncel HAR'ın ilk 600 kaydı, sadece bilgisayarda ve operatör kuralları olmadan işlendiğinde 127 öneri, bir çakışma ve 472 bekleyen kayıt çıktı. Tam metin eşitliğine göre birleştirme sonrasında modele gidecek temsilci sayısı 293 oldu. Yerel hesap 96 ms sürdü.

Depodaki önceki Codex kodunda grup boyutu 50 ve eşzamanlı süreç sayısı ikiydi. Aynı sürümde MiniMax için eşzamanlılık sınırı 16 idi. Önceki Luna denemesinde 12 grup altı dalgada tamamlandı. Tarihsel birkaç dakikalık çalışmanın aynı model, reasoning ayarı ve girdilerle gerçekleştiğine ilişkin ölçüm yok.

Luna artık ilk 12 kaydı ayrı grupta başlatır ve en fazla dört grup paralel işler. Model her işlem için yalnız kimlik, alan, alıntı ve firma sırası üretir. Proxy firma adını ve durumunu kendi kataloğundan çözer. Varsayılan reasoning low olur. Operatörün daha önce seçtiği değer korunur.

| Aynı 600 maskeli kayıt | Önce | Yeni ayar |
| --- | ---: | ---: |
| İlk sonuç | 79,31 sn | 15,64 sn |
| 45 saniyede dönen kayıt | 0 | 150 |
| Toplam süre | 444,05 sn | 109,22 sn |
| Katalog kanıtıyla uyumlu firma önerisi | 105 | 107 |

Yeni çalışmada 15 kayıt çakışmalı, 475 kayıt eşleşmesiz ve üç kayıt tamamlanmamış olarak işaretlendi. Tamamlanmamışlar için Codec önerisi oluşmadı. Karşılaştırma yeni paralellik, kısa çıktı ve reasoning değişikliğini birlikte ölçer. Yerel karma plan hesabı dışında 600 kaydın tamamı modele gönderilen sürelerdir. HAR kayıtlarının gerçek hedef firma etiketleri bulunmadığından bu deney üretim doğruluğunu ölçmez. Ücretlendirme yapılmadı.

## Ayrı alanlara bölünmüş iptal kodu

Güncel HAR'daki #13369055 ve #13371620 işlemlerinde ilk anahtar kelime rakamla başlayan 0N. İkinci anahtar kelime iptal veya İPTAL. Katalogdaki iki ONIPTAL satırı aynı UUID'ye bağlı. Yerel motor iki anahtar kelimeyi birlikte değerlendirerek her iki işlemde ONIPTAL önerdi. 0 ile O eşitlemesi yalnız katalogda karşılığı olan iptal hesabının ilk anahtar kelimesine uygulanır. İPTA yazımı aynı koşulla desteklenir. Tek başına 0N veya iptal atama üretmez. Farklı UUID'ler aynı iptal koduna karşılık gelirse kayıt çakışmalı kalır.
