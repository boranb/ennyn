# Ennyn
<img src="plugin/.claude-plugin/icon.svg" align="right" width="128" alt="">

[English](README.md) · **Türkçe**

[![Lisans: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE) [![Node 22+](https://img.shields.io/badge/node-22%2B-brightgreen)](package.json) [![Runtime bağımlılığı: 0](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen)](package.json)

Ennyn, Claude Code için bir plugin ve Node CLI aracı. Agent'a bir çalışma düzeni getiriyor: her görev için kısa bir brief, her değişiklik için bağımsız bir review ve her commit'te çalışan kontroller.

[Kurulum](#kurulum-claude-code) · [Kurmadan deneyin](#kurmadan-deneyin)

![Uydurma bir örnek projede ennyn init-scan, ennyn core ve ennyn convergence çıktısı](docs/assets/demo.svg)

Uydurma bir mağaza projesi, bir döngüden önce ve sonra: `ennyn init-scan`, `/ennyn:init` daha hiçbir şey sormadan repoyu okuyor; `ennyn core` iş grafından sıradaki görevi seçiyor; tam döngünün çalıştırdığı `ennyn convergence` da kontrollerin ve review'ların bulduklarını sayıyor. Görüntü bir Claude oturumunun kaydı değil, CLI'ın kendi çıktısı.

> Proje henüz erken aşamada (0.1.x). Ennyn, Claude Code ile ve kendi döngüsü kullanılarak geliştiriliyor; iş grafı, bulguları ve metrikleri `.ennyn/` klasöründe; döngüler arası devir notları çalışma notu olduğu için repo dışında tutuluyor. Config formatı 1.0'a kadar değişebilir.

## Neden Ennyn

Kodu bir agent'ın yazdığı bir projede zamanla şu sorunlar ortaya çıkar:

- Review bir hata bulur, agent düzeltir, düzeltme de çevresinde bir regression'a yol açar. Sonraki review bu regression'ı yakalar ve döngü böyle sürer.
- Bu hataları önleyecek sorular kod yazılmadan önce de sorulabilir (bu değeri başka hangi kod okuyor? bu state'e başka bir yoldan da ulaşılabilir mi?), ama genelde ancak review'da sorulur.
- Bir hatadan sonra CLAUDE.md'ye düz metin bir kural eklenir; birkaç hafta sonra aynı sınıftan bir hata yine çıkar.
- CLAUDE.md sürekli büyür ve her oturumda context'te yer kaplar; hangi kuralın gerçekten bir etkisi olduğunu ölçmenin bir yolu yoktur.

## Ne yapar

- Her görev, kısa bir yazılı brief'le yeni bir agent'a gidiyor: ne teslim edilecek, çalıştığını hangi komut kanıtlıyor, ne zaman durup rapor verilecek. Yeni test önce fail etmek zorunda; değişiklik ondan sonra onu geçiriyor.
- Değişikliği yazmamış başka bir agent onu bir kez inceliyor. Yazan agent bulunanları tek seferde düzeltiyor, her düzeltme önce fail eden bir testle geliyor, sonra kanıt komutu yeniden çalışıyor. Komut fail ederse görev duruyor ve ana dala girmiyor. Ciddi bir bulgu çıkarsa ya da kod güvenliğe dokunuyorsa düzeltmelere bir kez daha bakılıyor.
- Riskli path'leri config'te siz işaretliyorsunuz. Bunlardan birini değiştirmeden önce agent, değişikliğin nereleri etkilediğini soran beş soruyu mümkün olduğunca git grep, git log ya da testleri çalıştırarak cevaplıyor; sonra koda küçük hatalar yerleştirip testlerin yakalayıp yakalamadığına bakıyor. Bu path'lere dokunan bir commit'i, mesajında etki satırı yoksa commit hook reddediyor.
- Her döngü kısa bir raporla bitiyor: hangi görev tamamlandı, hangisi durdu, kaç sorun bulundu, düzeltildi ve kaldı, kaç token harcandı.
- Görevler bir iş grafında, yani bir JSON dosyasında duruyor. Ennyn her döngüde bunlardan ikisini, isterseniz dördünü seçiyor ve sıra değeri yüksek en eski göreve mutlaka geliyor.
- İsterseniz daha uzun bir döngü de var: `cycle.depth` değerini `full` yapın. Her göreve ikinci bir review turu, tekrar eden bir hata türünü gate'e çeviren bir görev, bitmiş işlerin yeniden kontrolü ve hataların nereden geldiğini gösteren beş metrik ekliyor. İki görevlik bir karşılaştırmada yaklaşık üç kat token harcadı ve geriye daha az hata bırakmadı ([ayrıntılar ve sınırlar](docs/evidence.md#a-smaller-cycle), İngilizce).

Ennyn'in runtime bağımlılığı da install script'i de yok. Marketplace'i eklemek bu repoyu klonlar, plugin'i kurmak da yalnızca `plugin/` klasörünü kopyalar; npm'den hiçbir şey gelmez, bağımlılık indirilmez. İnternete yalnızca şu durumlarda çıkar:

- Bir commit lock dosyasına paket eklediğinde commit hook'u her yeni paketi npm registry'sinde sorgular (`registry.npmjs.org`, `api.npmjs.org`). Bunu `security.deps.online: false` ile kapatabilirsiniz.
- `ennyn deps`, açık registry'den gelen her paketin adını ve sürümünü OSV güvenlik açığı veritabanına gönderir (`api.osv.dev`). Bunu siz çalıştırdığınızda ve her döngünün sonunda yapar; `security.deps.advisories: ""` ile kapatabilirsiniz.
- Her döngünün ilk çalıştırdığı `ennyn doctor`, Ennyn'in yeni bir sürümü çıkmış mı diye günde en fazla bir kez npm registry'sine (`registry.npmjs.org`) sorar; siz ya da proje hakkında hiçbir şey göndermez. Bunu `updates.check: false` ile kapatabilirsiniz; CI'da hiç sormaz.
- `ennyn push-check` dalınızın remote'unda `git fetch` çalıştırır; döngünün sonunda agent da oraya push eder. `push.mode` değerini `after-closing` yapmadıysanız önce size sorar.
- `ennyn clone-setup`, `commits.signed` açıksa bir GitHub hesabının herkese açık SSH imzalama anahtarlarını `api.github.com` adresinden okur. `ENNYN_GITHUB_TOKEN` bir token tutmuyorsa token göndermez; tutuyorsa onu yalnız `api.github.com` adresine gönderir. Hesap, `--login` ile verdiğiniz ya da `commits.addresses` içindeki bir GitHub noreply adresinin gösterdiği hesaptır.
- `/ennyn:init` sırasında, reponun GitHub'da bir remote'u varsa ve `gh` kuruluysa, agent açık GitHub issue'larınızı `gh` ile listeler.
- İş grafında bir döngünün ihtiyacından az hazır görev kaldığında `ennyn core --candidates` da aynı koşullarda açık issue'larınızı `gh` ile listeler ve sıradaki işe dair fikir olarak sunar.
- Yeni bir projede, hangi teknolojilerle çalışılacağında anlaştıktan sonra agent projenin iskeletini kurar ve paketleri seçtiğiniz paket yöneticisiyle yükler; paketler o paket yöneticisinin registry'sinden iner. Bu ilk kurulumdan önce `/ennyn:init`, npm'in nereye ve hangi ayarlarla kuracağına bakar (`npm prefix`, `npm config get`). Bu sırada npm de kendi registry'sine daha yeni bir npm çıkıp çıkmadığını sorabilir; npm ayarlarınıza `update-notifier=false` ekleyerek bunu kapatabilirsiniz.
- Partial clone'da git, eksik nesneleri her git komutunda olduğu gibi remote'unuzdan kendisi çeker.

Ennyn; git, Node ve birkaç sistem aracı (`ps`, `sysctl`, `taskkill`, kendi süreçleri ve boş bellek için) dışında yalnızca sizin verdiğiniz komutları çalıştırır: config'teki test komutları, `ennyn mutate`'e verdiğiniz komut, `ennyn fix-proof`'un denetlediği test dosyaları ve `impact.referenceCommand`. Reponuzun dışında yalnızca şuralara yazar: plugin'in kendi veri klasörüne (her oturumun çalıştırdığı sürüm), oturumun ortam dosyasına (iki `ENNYN_` değişkeni), `ennyn lock` kullanırsanız `~/.ennyn-lock` klasörüne ve geçici klasörlere. Repo içinde durumunu `.git/ennyn` klasöründe tutar. `ennyn worktrees --remove`, bir döngünün kendine ait diye işaretlediği worktree'lerin klasörlerini siler; yalnızca hiçbir iş kaybettirmeyecek olanları: bir commit'in tuttukları dışında onlarla gidebilecek tek şey, yok sayma kurallarınızın git dışında tuttuğu ve bir aracın yeniden ürettiği önbellek diye işaretlediği klasörler (pytest'in yazdığı gibi bir `CACHEDIR.TAG`, yalnız `.pyc` dosyaları tutan bir `__pycache__` ya da bir sanal ortamın `pyvenv.cfg`'si) ve ana kopyadaki kurulu bağımlılıklara giden bağlardır; bağları kaldırırken gösterdikleri yere dokunmaz. `ennyn worktrees` bir şey gitmeden önce bunların her birini adıyla söyler. Commit hook'u yalnızca siz isterseniz kurulur. `/ennyn:init` Claude Code ayarlarına ancak siz evet derseniz dokunur: ask kurallarını ve plan onayı seçeneğini `.claude/settings.json` dosyasına, bypass modu olmadan çalışma ayarlarını da `.claude/settings.local.json` dosyasına yazar. Ayrıntılar [SECURITY.md](SECURITY.md#what-ennyn-runs-on-a-machine) dosyasında (İngilizce).

Ennyn'in tasarımının gerekçeleri [docs/evidence.md](docs/evidence.md) dosyasında (İngilizce). Şu ana kadar işe yarayıp yaramadığını, düzelmeyen yanlarıyla birlikte, [Does it work yet?](docs/evidence.md#does-it-work-yet) bölümünde bulabilirsiniz.

## Kurmadan deneyin

Aşağıdaki iki komut config olmadan da her git reposunda çalışır. Projenizin kök klasöründen çalıştırın; npx, `ennyn` paketini ilk seferde npm'den indirir:

```sh
npx ennyn@latest rework
npx ennyn@latest budget
```

`rework`, satırları 7 gün içinde bir fix commit'iyle değişen commit'lerin oranını verir. `budget` ise agent'ınızın her oturumda yüklediği talimat metninin (CLAUDE.md, kurallar, skill ve agent açıklamaları) boyutunu ölçer. README'nin geri kalanında geçen `ennyn`, projenizin içinden çalıştırılan `npx ennyn@latest` komutunun, klonla çalışıyorsanız da `node <ennyn clone>/scripts/ennyn.mjs` komutunun kısaltmasıdır.

## Kurulum (Claude Code)

```sh
claude plugin marketplace add boranb/ennyn
claude plugin install ennyn@ennyn
```

Sonra projenizde `/ennyn:init` çalıştırın. Komut repoyu tarar, birkaç soru sorar ve `.ennyn/` klasörünü hazırlar. Bitince `/ennyn:cycle` çalıştırın: döngü iş grafından iki görev seçer. Tek bir görevi çalıştırmak için id'sini verin: `/ennyn:cycle <task id>`. Diğer projelerinizde plugin'in hook'ları, plugin'in sürümünü kendi klasörüne not edip oturuma bildirmek dışında hiçbir şey yapmaz.

Ennyn'i yalnızca `github.com/boranb/ennyn` adresinden ya da npm'deki `ennyn` paketinden kurun: yukarıdaki komutlarla ya da bir klondan. Asıl Ennyn'de çalıştırılabilir dosya, çalışma zamanı bağımlılığı ya da kurulum script'i yoktur.

### Güncelleme

```sh
claude plugin marketplace update ennyn
claude plugin update ennyn@ennyn
```

Ardından Claude Code'u yeniden başlatın. Plugin'den kurulan commit-msg hook'u yeni sürümü kendiliğinden izler; projelerinizde yeniden çalıştırılacak bir şey yoktur. Klonla kullanıyorsanız `git pull` yeter.

### Kaldırma

Önce `/ennyn:init` çalıştırdığınız her projede commit-msg hook'unu ve Ennyn'in durum klasörünü kaldırın. Bir Claude Code oturumunda agent'tan `node "$ENNYN_PLUGIN_ROOT/scripts/ennyn.mjs" uninstall-hook` komutunu çalıştırmasını isteyin; klonla kullanıyorsanız `ennyn uninstall-hook` çalıştırın. Komut hook'u yalnız `install-hook` yazdıysa ve o zamandan beri kimse değiştirmediyse siler. Düzenlediğiniz bir hook yerinde kalır: komut hangi dosyadan hangi satırların çıkarılacağını söyler. Ardından `.git/ennyn` klasörünü siler ve karar size kalanları listeler: `.ennyn/config.json`, iş grafiği, handoff, metrik ve bulgu kayıtları, init'in `.claude/settings.json` dosyasına eklediği ask kuralları. Bunları silebilir ya da tutabilirsiniz; hepsi reponuzdaki sıradan dosyalardır.

Sonra plugin'i ve geldiği marketplace'i kaldırın:

```sh
claude plugin uninstall ennyn@ennyn
claude plugin marketplace remove ennyn
```

Plugin'i kaldırmak, kendi veri klasörünü de siler. Bir projede kalmış hook bundan sonra her commit'i bir notla geçirir; klondan çalıştırılan `uninstall-hook` onu yine de siler. `--keep-data` ile kaldırırsanız geride kalan hook, Claude Code eski plugin sürümünü 14 gün sonra silene kadar o sürümle denetlemeye devam eder; sonra her commit'i, kendisinin nasıl kaldırılacağını söyleyen bir notla geçirir. Yine de en temizi önce hook'ları kaldırmaktır.

`plugin/skills/cycle/` klasöründeki, döngüyü yürüten cycle skill'i [Agent Skills](https://agentskills.io) formatındadır ama CLI'yi `${CLAUDE_PLUGIN_ROOT}` üzerinden çağırır; bu değişkeni yalnızca Claude Code tanımlar. Başka bir agent'la kullanmak için `CLAUDE_PLUGIN_ROOT` değişkenini bir Ennyn klonunun `plugin` klasörünün path'ine ayarlayın. CLI, Node 22 ya da üstünü ve git 2.34 ya da üstünü ister, bağımlılığı yoktur. Ennyn klonunun içinden `node scripts/ennyn.mjs --help` komutların listesini verir; bir komuttan sonra yazılan `--help` ise yalnız o komutu gösterir.

Ennyn Linux'ta ve macOS'ta, Windows'ta da WSL üzerinden çalışır; test takımının tamamı orada en son 2026-11-09'da, `c5d7b70` commit'inde geçti (Ubuntu 22.04, git 2.34.1). macOS 27.2'de (Node 22.23.4, git 2.56.0) takımın tamamı en son 2026-12-27'de yayımlanan `v0.1.4`'te geçti; Linux'ta da öyle, alt sınırdaki kapsayıcıda (Node 22.0.0, git 2.34.1) ve Node 24.22.1'de (git 2.39.5). Doğrudan Windows'ta (Git for Windows 2.47.1, Git Bash, PowerShell 7) push hook'u, commit-msg hook'u ve plugin'in sürüm kaydı en son 2026-11-05'te, `41cfa37` commit'inde ölçüldü ve tutuyor, [SECURITY.md](SECURITY.md)'nin söylediği gibi; test takımı orada geçmez, sıkıştırma hook'u yalnız bir test projesinde denendi, diğer hook'lar ölçülmedi.

## Bir döngü nasıl işler

İlk değişiklikten önce agent `ennyn impact` çalıştırır. Ennyn'de yapılan bir değişiklik için çıktı şöyle:

![Ennyn'de yapılan bir değişiklik için ennyn impact çıktısı](docs/assets/impact.png)

Bir döngünün adımları ve bu adımlarda geçerli ayarlar:

| Adım | Ne olur | Komutlar |
|---|---|---|
| Hazırlık | `/ennyn:init` soru sormadan önce repoya bakar: fix'ler nasıl etiketleniyor, commit'lerin çoğu hangi dosyaları yeniden yazıyor (genelde otomatik üretilen dosyalar), testler nerede, hangi path'ler riskli, projede bir yol haritası ya da issue'lar var mı. Sonra en fazla altı soru sorar; config'i, başlangıç iş grafını ve sonraki oturum için bir devir teslim notunu yazar. Yalnızca bir README, bir lisans, `.gitignore` ve agent talimat dosyaları olan yeni bir projede yalnızca config'in ve ilk iş grafının gerektirdiğini sorar; repo dışında `git init` önerir. Agent'ın sırlarla nasıl çalıştığını da söyler (bypass, sandbox, `.env` ve SSH anahtarları için Read kuralları, `.mcp.json`'daki token'lar) ve bypass'sız çalışmayı önerir. Ask kurallarını ve plan onayı seçeneğini `.claude/settings.json` dosyasına, bypass'sız çalışma ayarlarını da `.claude/settings.local.json` dosyasına ancak siz evet derseniz yazar. | `/ennyn:init`, `ennyn init-scan`, `ennyn doctor` |
| İş seçimi | Her döngü iki görev alır; `cycle.tasks` değerini 4 yaparsanız dört. İlki değeri yüksek görevlerin en eskisidir, böylece büyük işler sürekli ertelenmez (görev çok büyükse onun yerine ilk adımı seçilir). Diğerleri maliyetine göre en çok değer getirenlerdir. Güvenlik denetiminin sırası geldiyse son yeri o alır. Adıyla tek bir görev ya da tek bir fix istendiğinde (fix önce bir görev olarak yazılır), döngü onu aynı adımlarla tek başına yürütür. | `ennyn core`, `ennyn audit` |
| Yazmadan önce | Yeni bir agent brief'i alır ve önce yeni testi yazar. Riskli diye işaretlediğiniz path'lerde etki tablosunu da doldurur: beş soru, her biri mümkün olduğunca bir komutla cevaplanır (git grep, git log ya da testler); hiçbir komutun cevaplayamadığı satırda bu açıkça belirtilir. | `ennyn impact` |
| Mutation testi | Riskli diye işaretlediğiniz path'lerde agent değişen satırlar için birkaç mutant (bilinçli olarak yerleştirilen küçük hata) seçer, projenin testleri her mutant için ayrı çalışır. Hayatta kalan, yani testlerin yakalamadığı bir mutant için yeni bir test ya da yazılı bir gerekçe gerekir. İşlem yarıda kesilse bile dosyalar eski hâline döner. Mutant içindeyken biri dosyayı düzenlerse Ennyn o dosyaya dokunmaz ve işlemi durdurur. | `ennyn mutate` |
| Ağır işler | Tüm test takımı, bir mutation koşusu ya da bir platform imajı makinenizdeki tek kuyrukta sırasını bekler (her oturum ve proje aynı kuyruğu kullanır) ve bir süre sınırıyla koşar. Sırası ancak makinede yer varken başlar: yeterince boş bellek ve disk, işlemcilerin taşıyabileceği bir yük; o zamana kadar yerini tutar, neyin eksik olduğunu söyler ve süre sınırı dolunca yine de başlar. Takılan bir koşu başlattığı her şeyle birlikte durdurulur, ölen bir koşu da kuyruğu geri verir. | `ennyn lock` |
| Review | Yeni bir agent'la bir tur, ardından tek bir düzeltme geçişi. İkinci tur yalnızca düzeltmeleri okur ve ancak ciddi bir bulgudan sonra ya da güvenlikle ilgili kodda açılır. Değişiklik gerektiriyorsa bir güvenlik ya da veri reviewer'ı da katılır. Her bulgu ilgili kodu alıntılar, kaynağını belirtir (yeni kod, önceki bir fix ya da eski kod) ve nasıl doğrulandığını yazar. | `plugin/agents/`, `plugin/skills/cycle/core-brief.md` |
| Commit | Bir commit-msg hook'u her commit'i kontrol eder. Yasakladığınız kalıpları (`review.forbidden`) ve bilinen token formatlarındaki secret'leri engeller; kod değişip ona bağlı dokümanlar güncellenmezse uyarır (`review.cochange`). | `ennyn commit-check`, `ennyn install-hook` |
| Push'lar | Push ask kuralınızın yakalamayabileceği bir `git push`'u bir hook reddeder ve agent'a nasıl yazması gerektiğini söyler. Bu alışkanlığı yakalar, kararlı bir programı değil. | Claude Code hook'u |
| Gate süreleri | Commit kontrollerinin ne kadar sürdüğü ve ne sıklıkla fail ettiği kendi makinenizde kaydedilir. | `ennyn gate-record`, `ennyn gate-stats` |
| Ton | Agent'ın sizinle nasıl konuşacağını (`focused` ya da `terse`) ve commit mesajlarının uzunluğunu siz seçersiniz. Sayılar, path'ler ve uyarılar hiçbir zaman atlanmaz. | `conversation.style`, `commitMsg.style` |
| Worktree'ler | Agent bir git worktree'sinde ya da projenin bir kopyasında çalışırken de path'e özel kuralları alır. | Claude Code hook'u |
| Sıkıştırma | Her özetten görevi, dosyalarını ve sırada ne olduğunu yazması istenir. Sıkıştırmadan sonra ajandan, bir sonraki düzenlemeden önce görevinin değiştirdiği dosyaları ve etki tablosunu yeniden okuması istenir. `compaction.defer: false` bunların hepsini kapatır. | Claude Code hook'u, `compaction.defer` |
| Döngü sonu | Raporu alırsınız; düzeltilmeden kalan her sorun için, küçük olanlar dışında, açık bir görev yazılır. Agent iş grafını ve devir notunu günceller. Bağımlılıkları ve CI dosyalarını da kontrol eder. Bağımlılıklarda yalnız npm lock dosyalarını okur: Python, Go, Rust ya da başka bir ekosistemdeki projede bu bağımlılıkların kontrol edilmediğini söyler. Döngünün çalışma ağacında bıraktıklarını da listeler (yeni izlenmeyen dosyalar, commit'lenmemiş değişiklikler): her birini size sorar, hiçbirini silmez. Döngünün açtığı worktree'leri de içlerinde kaybolacak bir şey yoksa kaldırır. Agent push'tan önce size sorar; `push.mode`'u `after-closing` yaparsanız sormaz. | `ennyn push-check`, `ennyn bypass`, `ennyn budget`, `ennyn deps`, `ennyn leftovers`, `ennyn worktrees` |

`ennyn rework`'ün sonucu, projenizin fix'leri nasıl etiketlediğine bağlıdır. Commit başlıklarınızın çoğu "fix" ile başlıyorsa komut rework'ten çok churn ölçer ve bunu size söyler. `metrics.fixSubject`'i gerçek fix commit'lerinizi yakalayacak şekilde ayarlayın; bu kalıbın `commitMsg.fixType` ile de eşleşmesi gerekir ([ayrıntılar](docs/evidence.md#speed-and-rework)).

## Ayarlar

Tüm ayarlar tek bir dosyada durur: `/ennyn:init`'in sizin için yazdığı `.ennyn/config.json`. Dosyaya yalnızca varsayılandan farklı ayarları yazmanız yeterli. Bilinmeyen anahtarlar ve yanlış tipler tek seferde raporlanır; böylece bir yazım hatası bir kontrolü sessizce kapatamaz. Config'deki path'ler proje içinde kalmak zorundadır.

```json
{
  "language": "tr",
  "paths": { "graph": ".ennyn/graph.json" },
  "commitMsg": { "types": ["feat", "fix", "docs", "test", "refactor", "chore"], "fixType": "fix" },
  "review": { "impactRequiredGlobs": ["src/auth/**", "migrations/**"] },
  "conversation": { "style": "terse" }
}
```

`language` (`en` ya da `tr`) raporların ve agent'ın cevaplarının dilini belirler. Commit mesajları `commitMsg.language` ayarına uyar; böylece Türkçe konuşup İngilizce commit atabilirsiniz. Hook, `commitMsg.types` içindeki commit tiplerini kabul eder. `commitMsg.fixType` ise önceki commit'leri onaran fix'lere ayrılmış tiptir; `ennyn rework` de bu fix'leri sayar. `/ennyn:init` commit tiplerini ve fix tipini ayarlar; ikisi de kendi talimatlarınızdaki commit kurallarından öncelikli olur. Anahtarların tam listesi [DESIGN.md](DESIGN.md) dosyasında (İngilizce).

İş grafı bir JSON dosyasıdır (ya da ES modülü; onu okuyan komutlar modülü içe aktarıp çalıştırır, bu yüzden klonlanan bir projenin graf modülü incelenecek koddur): açık görevler ve bitmiş görevler için iki ayrı dizi içerir. Field adları ayarlanabildiği için Ennyn'i elinizdeki bir grafa yönlendirebilirsiniz.

## Ennyn ne zaman uymaz

- Ennyn, commit'lerin çoğunu bir agent'ın yazdığı, uzun ömürlü bir kod tabanı için. Küçük ya da kısa ömürlü bir projede kurulumun karşılığı pek alınmaz.
- Bir döngü, agent'ın kendi başına yazıp commit'lemesinden daha uzun sürer ve daha çok token harcar: görevler yeni agent'larda çalışır ve review'dan geçer. Commit hook ise yerel bir script, hiçbir modeli çağırmaz. Ölçümler [docs/evidence.md](docs/evidence.md#a-smaller-cycle) dosyasında (İngilizce).
- Şimdiye kadar yalnızca yazarının projelerinde çalıştı.
- Commit hook ve testler kurallarını bozanı reddeder. Review, etki tablosu ve mutation testi ise döngünün agent'tan istediği adımlardır; işaretlediğiniz path'lerdeki etki satırı dışında, bunların yapıldığını hiçbir hook denetlemez.
- Şimdilik yalnızca Claude Code'da çalışıyor.
- Rework, fix etiketi kadar güvenilir: `ennyn rework`, konusunda fix tipi geçen commit'leri sayar; onarımlarını işaretlemeyen bir projede çıkan sayı pek bir şey söylemez.
- Şimdilik Node 22 ve git 2.34 ya da daha yenisi gerekiyor.
- Config 1.0'dan önce değişebilir.

## Sözlük

- **İş grafı**: döngünün görev seçtiği, açık ve bitmiş görevlerin dosyası.
- **Döngü**: graftan iki (ya da dört) görevlik bir tur; bir rapor ve bir devir notuyla biter. `cycle.depth` kısa olanı (`core`, varsayılan) ya da uzun olanı (`full`) seçer.
- **Kapı (gate)**: reddeden bir kontrol (commit hook'u, bir izin kuralı, commit'in geçmesi gereken bir test); agent'a söylenen tavsiyeden farklıdır.
- **Mekanizasyon**: tam döngüde, sürekli geri gelen bir hata türünü kapıya, teste, tipe ya da lint kuralına çeviren görev.
- **Eski kod denetimi (legacy audit)**: tam döngüde, bitmiş bir özelliği yeniden kontrol eden görev. Projenin güvenlik denetimi iki döngüde de yapılır.
- **Yakınsama (convergence)**: tam döngünün sonunda bulguları geldikleri yere göre sayan rapor.
- **Etki tablosu (impact table)**: riskli diye işaretlediğiniz bir path değişmeden önce yazılan, değişen şeyi başka neyin okuduğunu ya da ona neyin dayandığını sıralayan kısa tablo.

## Değiştirebileceğiniz ayarlar

| Ayar | Neyi değiştirir |
|---|---|
| `language` | Raporların, CLI çıktısının ve agent cevaplarının dili (`en` ya da `tr`). |
| `conversation.style` | Agent'ın sizinle nasıl konuştuğu: `focused` ya da `terse` (varsayılan `normal`). Sayılar, path'ler ve uyarılar hiçbir zaman kısaltılmaz. |
| `commitMsg.language`, `commitMsg.style` | Commit metninin dili; `terse` gövdeyi yapılandırılmış satırlarla sınırlar. |
| `push.mode` | Kapanıştaki push'a kimin evet dediği: `ask` (siz, varsayılan) ya da `after-closing`. |
| `compaction.defer` | Görev yarımken compaction'ın bekleyip beklemeyeceği (varsayılan açık): boşta compaction, `autoCompactWindow` ayarladıysan eşik compaction'ı da, bir sonraki commit'e kadar. |
| `cycle.depth` | Hangi döngünün çalışacağı: `core` (varsayılan, bir review ve tek düzeltme geçişi) ya da `full` (daha uzun olan). |
| `cycle.tasks` | Bir döngünün kaç görev alacağı: 2 (varsayılan) ya da 4. |
| `review.agents` | Döngünün kullandığı reviewer agent'lar; boşsa Ennyn'inkiler: kod reviewer'ı, değişiklik gerektiriyorsa güvenlik ve veri reviewer'ları. |

Hiçbir ayar bir kapıyı kapatmaz. Anahtarların tam listesi [DESIGN.md](DESIGN.md) dosyasında (İngilizce).

## Durum ve yol haritası

- **0.1** (2026-11-18): ilk public sürüm; plugin, `/ennyn:init` ve CLI.
- **Şimdi**: Ennyn bakım aşamasında. Bundan sonraki değişiklikler düzeltmeler olacak: bildirilen hatalar, güvenlik sorunları ve Claude Code ya da modeller değişince bozulanlar.
- **1.0**: kararlı bir config formatı.

## Lisans

MIT. Lisans metni [LICENSE](LICENSE) dosyasında.

## Ad

*Ennyn* (okunuşu *EN-nin*) Sindarin dilinde "kapılar" demek. *Yüzüklerin Efendisi*'nde Durin Kapıları'nın üstündeki yazıtın ilk kelimesi; o kapılar yalnızca doğru kelime söylenince açılır. Ennyn'de de kodunuzun geçmesi gereken kontrollere gate, yani kapı denir.

Adın kullanımı için kısa bir politika var: [TRADEMARK.md](TRADEMARK.md) (İngilizce). Ennyn'in Tolkien Estate, Middle-earth Enterprises ya da bunların lisans verdiği şirketlerle hiçbir bağlantısı yoktur; bu kurumlar Ennyn'i ne destekler ne de onaylar.
