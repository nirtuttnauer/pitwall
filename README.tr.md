<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.pt-BR.md">Português</a> ·
  <a href="README.it.md">Italiano</a> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="README.uk.md">Українська</a> ·
  <a href="README.pl.md">Polski</a> ·
  <b>Türkçe</b> ·
  <a href="README.he.md">עברית</a> ·
  <a href="README.ar.md">العربية</a> ·
  <a href="README.hi.md">हिन्दी</a> ·
  <a href="README.vi.md">Tiếng Việt</a>
</p>

<p align="center">
  <img src="assets/logo.svg" width="112" alt="Pitwall logosu">
</p>

<h1 align="center">Pitwall</h1>

<p align="center">
  <b>Kendi barındırdığın GitHub Actions runner'ları için pit duvarı.</b>
</p>

<p align="center">
  Kendi Kubernetes runner'larındaki her işi çalışırken gör: hangi bölmede, hangi adımda,<br>
  ne zaman bitecek ve arkasında ne bekliyor.<br>
  Raspberry Pi için yapıldı, Actions Runner Controller çalıştıran her kümede çalışır.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux-desktop%20app-e38d17" alt="macOS ve Linux için masaüstü uygulaması">
  <img src="https://img.shields.io/badge/or-in%20your%20browser-e38d17" alt="Ya da tarayıcında">
  <img src="https://img.shields.io/badge/license-Apache%202.0-555" alt="Lisans: Apache 2.0">
</p>

<p align="center">
  <a href="#try-it-in-a-minute">Demoyu dene</a> ·
  <a href="#what-you-get">Neler sunar</a> ·
  <a href="#set-up">Kurulum</a> ·
  <a href="#run">Çalıştırma</a> ·
  <a href="#troubleshooting">Sorun giderme</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.gif">
  <img src="docs/demo-light.gif" alt="Now ekranı: kendi bölmelerinde adım ilerlemesi ve kalan süreyle çalışan üç iş, yanında kuyruk">
</picture>

<a name="try-it-in-a-minute"></a>

## Bir dakikada dene

Küme gerekmez. Bu komut paneli kurgusal verilerle açar:

```bash
git clone https://github.com/nirtuttnauer/pitwall && cd pitwall
npm install
npm run demo
```

Ardından http://localhost:4377 adresini aç.

<a name="what-you-get"></a>

## Neler sunar

### Now: ne çalışıyor ve ne zaman bitiyor

Her düğüm kendi **bölmelerini** gösterir: aynı anda çalıştırabileceği her iş için bir bölme;
sayısı düğümün CPU'su ve runner pod'unun isteğinden hesaplanır. Dolu bir bölme işi, adımlarını
olağan sürelerine göre çizen bir çubuğu, o işin tipik süresine göre kalan zamanı ve şu anda
kullandığı CPU ile belleği gösterir. Altında, 6 ya da 24 saatlik bir zaman çizelgesi her bölmede
neyin çalıştığını gösterir.

**Kuyruk** (`Q` tuşu) bekleyenleri en eskiden başlayarak listeler ve her push için tahmini bir
başlangıç zamanı verir. Daha yeni bir push eskisinin yerini aldığında, tek bir düğme eskimiş
çalıştırmaları iptal eder.

### Pull requests: her değişiklik için bir satır

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/prs-dark.jpg">
  <img src="docs/prs-light.jpg" alt="Pull requests ekranı: durumlarıyla birlikte aranabilir bir değişiklik listesi, biri çalıştırmalarını gösterecek şekilde açık">
</picture>

Her push ve pull request, çalıştırmaları ve işleriyle birlikte; aranabilir ve duruma göre
filtrelenebilir. Bir satırdan şunları yapabilirsin:

- Başarısız ya da iptal edilmiş bir işi **yeniden çalıştır** veya bir çalıştırmayı **iptal et**, GitHub'ı açmadan.
- **Logu oku**, işlerin ters gittiği yerden itibaren. Çalışan işler loglarını runner pod'undan
  canlı olarak akıtır. İçinde ara ve `N` ile `P` tuşlarıyla hatalar arasında geçiş yap.
- Bir pull request'i **takip et**: menü çubuğuna taşınır ve çalıştırması bittiğinde tek bir
  bildirim alırsın.

### Insights: zaman nereye gidiyor

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/insights-dark.jpg">
  <img src="docs/insights-light.jpg" alt="Insights ekranı: kaydedilen işler, başarı oranı, tipik bekleme ve çalışma süresi ve en çok bölme zamanına mal olan hatalar">
</picture>

Doksan günlük geçmiş, kendi makinende saklanır:

- **Önce düzelt**: en çok bölme zamanı yakan hatalar; Pitwall anlayabildiğinde her biri hata
  nedeniyle etiketlenir: *flaky* (aynı commit'te geçti), *broken* (bir önceki commit'te aynı adımda
  başarısız oldu) ya da *runner starved* (çalışırken host aşırı yüklüydü veya k3s yeniden başladı).
- Başarı oranı, bekleme ve çalışma süresi **gün gün**.
- En yavaş adımlar, işlerin beklediği saatler ve her işin kullandığı CPU ile bellek.

### Ve kenarlarda

- **Menü çubuğu**: bir bakışta `running · queued`, tıklayınca bir panel. Pencereyi kapatmak
  Pitwall'ı orada tutar.
- İzlediğin bir iş bittiğinde **bildirimler** ve Dock simgesinde kuyruk uzunluğu.
- **Açık ve koyu** tema, sistemine göre ya da elle seçilir.
- **Önce klavye**. Tam liste için uygulamada `?` tuşuna bas.

| Tuş | İşlev |
| --- | --- |
| `1` `2` `3` | Now, Pull requests, Insights |
| `Q` | Kuyruğu göster veya gizle |
| `/` | Pull request'lerde ya da açık logda ara |
| `J` `K` | Sonraki ve önceki satır |
| `Enter` | Seçili satırı aç veya kapat |
| `L` | Seçili satırdaki ilk işin logunu aç |
| `⌘ ,` | Ayarlar |

<a name="set-up"></a>

## Kurulum

Bir kümeyle üç adım:

1. Aşağıdaki [ön koşulları](#before-you-start) kontrol et (runner controller, SSH, kubeconfig, `gh`).
2. Masaüstü uygulamasını ya da tarayıcı sürümünü [çalıştır](#run).
3. Kümeni **Settings** içinde ekle: SSH host'u ve `runs-on` etiketin.

Henüz runner'ın yok mu? [`runner-setup/`](runner-setup/) bir k3s kümesi için gereken betikleri içerir.

<a name="before-you-start"></a>

### Başlamadan önce

İzlemek istediğin her kümede:

1. En az bir runner scale set'i olan **Actions Runner Controller**
   ([GitHub'ın rehberi](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners-with-actions-runner-controller/quickstart-for-actions-runner-controller)).
   Pitwall scale set'lerin hangi depolara hizmet ettiğini kendisi okur, yani elle listelemen gereken bir şey yok.
2. Mac'inden kümenin control plane host'una, anahtarla, **parola sormayan SSH** (Pitwall
   `BatchMode` ile bağlanır, bu yüzden istemlere yanıt veremez). Şununla kontrol et:
   `ssh -o BatchMode=yes my-pi kubectl get nodes`.
3. **O SSH kullanıcısının okuyabildiği bir kubeconfig.** Pitwall `$KUBECONFIG`'i, yoksa `~/.kube/config`'i,
   o da yoksa k3s'in `/etc/rancher/k3s/k3s.yaml` dosyasını kullanır. k3s bu dosyayı yalnızca root'un okuyabileceği şekilde ayarlar, bu yüzden kopyala:

   ```bash
   mkdir -p ~/.kube && sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config && sudo chown $USER ~/.kube/config && chmod 600 ~/.kube/config
   ```

   Pitwall yalnızca okur (`kubectl get`), bu yüzden salt okunur bir kubeconfig yeterlidir.
4. *(İsteğe bağlı)* Düğüm başına canlı CPU ve bellek için **metrics-server**. k3s'te dahildir.

Mac'inde: Node 22+ ve oturum açılmış (`gh auth login`), depoların Actions'ına erişimi olan
[GitHub CLI](https://cli.github.com).

### Hedefler

Bir hedef, SSH ile ulaşılan tek bir kümedir. Hedefleri **Settings** içinde (dişli simgesi ya da
`⌘,`) ekle, düzenle ve kapat:

| Alan          | Anlamı                                                                  |
| ------------- | ----------------------------------------------------------------------- |
| Name          | Panelin ona verdiği ad                                                  |
| SSH hosts     | `~/.ssh/config` içindeki takma adlar veya host adları, sırayla denenir (örneğin önce LAN, sonra Tailscale). Control plane host'unu kullan |
| Runner label  | İş akışlarının bu runner'lar için kullandığı `runs-on` etiketi          |
| Bays per node | Otomatikte bırak ya da sabit bir sayı ayarla                            |

Aynı kümedeki diğer makineler kendiliğinden ek düğümler olarak görünür. Ayrı bir küme başka bir hedeftir.

Masaüstü uygulaması hedefleri `~/Library/Application Support/dev.pitwall.desktop/config.json` içinde,
tarayıcı sürümü ise `server.js` yanındaki `config.json` içinde (git tarafından yok sayılır) tutar.
Geçmiş de yanında `history.jsonl` olarak saklanır.

<a name="run"></a>

## Çalıştırma

**Masaüstü uygulaması, kaynaktan (macOS veya Linux).** Node 22+ ve [Rust](https://rustup.rs) gerekir.

```bash
npm install
npm run dev      # çalıştır
npm run build    # src-tauri/target/release/bundle/macos içinde Pitwall.app oluştur
```

**Masaüstü uygulaması, indirilmiş.** Derlemeler
[Releases](https://github.com/nirtuttnauer/pitwall/releases) sayfasında yayımlanır ve uygulama
kendini oradan günceller (kurmak için sen tıklarsın). macOS derlemesi Apple tarafından
noter onaylı değildir, bu yüzden ilk seferde uygulamaya sağ tıklayıp **Aç**'ı seç ya da
`xattr -dr com.apple.quarantine /Applications/Pitwall.app` komutunu çalıştır.

**Tarayıcıda.** Bir kez `npm install`, sonra:

```bash
npm start
```

Ardından http://localhost:4377 adresini aç ve Settings içinde bir hedef ekle.

**İkisi için tek geçmiş.** Aksi belirtilmedikçe tarayıcı sürümü ve masaüstü uygulaması kendi
geçmişlerini ayrı tutar. Uygulamanın dosyalarını paylaşmak için sunucuyu şöyle başlat:
`PITWALL_DATA="$HOME/Library/Application Support/dev.pitwall.desktop" npm start`.
Aynı klasör üzerinde aynı anda yalnızca birini çalıştır.

<a name="troubleshooting"></a>

## Sorun giderme

Panel her hedefin hatasını adının altında gösterir. Sık karşılaşılanlar:

| Hata | Çözüm |
| ----- | --- |
| `Permission denied (publickey)` veya `Host key verification failed` | Host anahtarını kabul etmek için `ssh my-pi` komutunu bir kez elle çalıştır ve anahtarının yüklü olduğunu kontrol et (`ssh-add -l`). |
| `… can't read /etc/rancher/k3s/k3s.yaml` | kubeconfig'i `~/.kube/config` konumuna kopyala (yukarıdaki 3. adım). |
| Uygulamada `No route to host`, ama Terminal'de `ssh` çalışıyor | macOS uygulamanın yerel ağa erişimini engelliyor. Sistem Ayarları › Gizlilik ve Güvenlik › Yerel Ağ altında Pitwall'ı aç. |
| `No runner scale sets … is Actions Runner Controller installed?` | ARC ve bir scale set kur ya da hedefi doğru kümeye yönlendir. |
| Hedef çalışıyor ama hiç iş göstermiyor | Runner etiketi iş akışlarındaki `runs-on` ile eşleşmeli ve `gh`'nin o depolara erişimi olmalı. |
| Düğümlerde CPU veya bellek yok | metrics-server çalışmıyor; geri kalan her şey yine çalışır. |

## Pitwall üzerinde çalışmak

```bash
npm test          # lint, tip denetimi, sayfanın derlenmesi, ardından JavaScript ve Rust testleri
npm run lint      # biçimlendirme, import sırası ve lint kuralları (Biome), hiçbir şeyi değiştirmeden
npm run format    # aynısı, düzeltebildiklerini düzelterek
```

CI her push'ta `npm test` çalıştırır. Bir commit tüm dosyaları yeniden biçimlendirdi; `git blame`'in
her satırı yazan değişikliği göstermeye devam etmesi için git'e onu atlamasını söyle:

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

[CONTRIBUTING.md](CONTRIBUTING.md) temel kuralları ve sürüm yayımlamayı anlatır.

<details>
<summary><b>Her şey nerede</b></summary>

<br>

- `src/` — mantık, testleriyle birlikte sade JavaScript: `poller.js` (iki sürüm tarafından paylaşılır),
  `model.js` (bölmeler, tahmini bitiş süreleri, zaman çizelgesi, metrikler), `insights.js`, `history.js` (saklanan geçmiş),
  `health.js` (host'ların zaman içindeki sağlık değerleri), `reasons.js` (bir işin neden başarısız olduğu), `whatif.js`,
  `actions.js`, `log.js`, `livelog.js`, `config.js` (hedef biçimi ve doğrulaması), `format.js`
- `src/ui/` — arayüz (Now, Pull requests, Insights ve Settings ekranları), React
  ve TypeScript ile, shadcn/ui bileşenleri (`src/components/ui/`) ve Tailwind kullanılarak. `app.tsx`
  kabuktur, her ekran parçasının kendi dosyası vardır ve `panel.tsx` menü çubuğu panelidir.
  `store.ts` durum ve onu değiştiren her şeydir, parçaları `store/` içindedir
  (`state`, `source`, `view`, `actions`, `chrome`, `notify`, `updates`); `logic.ts`
  `src/*.js`'e açılan tipli kapı, `tauri.ts` ise Rust tarafına uzanan tipli köprüdür. Vite
  bunu `dist/` içine derler
- `pi-snapshot.sh` — bir hedefte SSH üzerinden çalışan betik; iki sürüm de kullanır
- `pi-livelog.sh` — çalışan bir işin logunu runner pod'undan okur, canlı loglar için
- `src/demo.js` — `npm run demo`'nun arkasındaki kurgusal veriler (uygulama için `PITWALL_DEMO=1`)
- `runner-setup/` — runner tarafı için betikler: k3s üzerinde Actions Runner Controller
- `.github/workflows/` — `ci.yml` (her push'ta testler ve bir derleme) ve `release.yml`
  (uygulamaları derleyip taslak bir sürüm oluşturmak için bir `v*` etiketi push'la)
- `assets/logo.svg` — logonun kaynağı; uygulama simgeleri ve `src/icon.png` buradan dışa aktarılır
- `src-tauri/` — masaüstü uygulaması. Rust yalnızca dar kapsamlı komutlar sunar ve `ssh`
  çalıştırmadan önce her host'u ve adı yeniden denetler; sayfa GitHub'ı doğrudan çağırır.
  `src/main.rs` bağlantıları kurar ve komutlar dosyalara göre gruplanır: `ssh.rs` (`pi_snapshot`, `live_log`),
  `github.rs` (`gh_token`, `job_log`), `config.rs` (`load_config`, `save_config`),
  `records.rs` (`log_load`, `log_append`, `log_save`), `tray.rs` (`update_tray`,
  `open_main`, menü çubuğu paneli) ve `updates.rs` (`check_update`, `install_update`)
- `server.js` — tarayıcı sürümü: aynı poller'ı çalıştırır, `dist/`'i sunar ve hedefleri kaydedip
  eylemleri `/api/config` ve `/api/action` üzerinden çalıştırır (yalnızca bu sayfadan kabul edilir)

</details>

## Lisans

Apache License 2.0. Bkz. [LICENSE](LICENSE) ve [NOTICE](NOTICE).
