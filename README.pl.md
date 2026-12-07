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
  <b>Polski</b> ·
  <a href="README.tr.md">Türkçe</a> ·
  <a href="README.he.md">עברית</a> ·
  <a href="README.ar.md">العربية</a> ·
  <a href="README.hi.md">हिन्दी</a> ·
  <a href="README.vi.md">Tiếng Việt</a>
</p>

<p align="center">
  <img src="assets/logo.svg" width="112" alt="Logo Pitwall">
</p>

<h1 align="center">Pitwall</h1>

<p align="center">
  <b>Stanowisko dowodzenia w alei serwisowej dla Twoich self-hosted runnerów GitHub Actions.</b>
</p>

<p align="center">
  Zobacz każdy job na własnych runnerach Kubernetes w trakcie działania: w którym boksie jest, na którym kroku,<br>
  kiedy się skończy i co czeka za nim.<br>
  Stworzony dla Raspberry Pi, działa z każdym klastrem, na którym działa Actions Runner Controller.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux-desktop%20app-e38d17" alt="Aplikacja desktopowa dla macOS i Linuksa">
  <img src="https://img.shields.io/badge/or-in%20your%20browser-e38d17" alt="Albo w przeglądarce">
  <img src="https://img.shields.io/badge/license-Apache%202.0-555" alt="Licencja: Apache 2.0">
</p>

<p align="center">
  <a href="#try-it-in-a-minute">Wypróbuj demo</a> ·
  <a href="#what-you-get">Co dostajesz</a> ·
  <a href="#set-up">Konfiguracja</a> ·
  <a href="#run">Uruchamianie</a> ·
  <a href="#troubleshooting">Rozwiązywanie problemów</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.gif">
  <img src="docs/demo-light.gif" alt="Ekran Now: trzy joby działające w swoich boksach z postępem kroków i pozostałym czasem, obok kolejka">
</picture>

<a name="try-it-in-a-minute"></a>

## Wypróbuj w minutę

Klaster nie jest potrzebny. To otwiera panel z fikcyjnymi danymi:

```bash
git clone https://github.com/nirtuttnauer/pitwall && cd pitwall
npm install
npm run demo
```

Następnie otwórz http://localhost:4377.

<a name="what-you-get"></a>

## Co dostajesz

### Now: co działa i kiedy się skończy

Każdy węzeł pokazuje swoje **boksy**, po jednym na każdy job, który może uruchomić jednocześnie,
wyliczone z CPU węzła i żądania poda runnera. Zajęty boks pokazuje job, pasek jego kroków
narysowanych według ich zwykłej długości, pozostały czas na podstawie typowego czasu tego joba oraz
CPU i pamięć, których używa w tej chwili. Poniżej oś czasu z 6 lub 24 godzin pokazuje, co działało
w każdym boksie.

**Kolejka** (klawisz `Q`) pokazuje, co czeka, od najstarszych, z szacowanym startem dla każdego
pusha. Gdy nowszy push zastąpił starszy, jeden przycisk anuluje nieaktualne uruchomienia.

### Pull requests: jeden wiersz na zmianę

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/prs-dark.jpg">
  <img src="docs/prs-light.jpg" alt="Ekran Pull requests: przeszukiwalna lista zmian z ich stanem, jedna rozwinięta z jej uruchomieniami">
</picture>

Każdy push i pull request z uruchomieniami i jobami, z wyszukiwaniem i filtrem według stanu.
Z poziomu wiersza możesz:

- **Uruchomić ponownie** job, który się nie powiódł lub został anulowany, albo **anulować** uruchomienie, bez otwierania GitHuba.
- **Czytać log** od miejsca, w którym coś poszło nie tak. Działające joby strumieniują swój log na
  żywo z poda runnera. Przeszukuj go i przeskakuj między błędami klawiszami `N` i `P`.
- **Obserwować** pull request: trafia do paska menu, a gdy jego uruchomienie się zakończy,
  dostajesz jedno powiadomienie.

### Insights: na co idzie czas

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/insights-dark.jpg">
  <img src="docs/insights-light.jpg" alt="Ekran Insights: zarejestrowane joby, odsetek sukcesów, typowe oczekiwanie i czas działania oraz porażki, które kosztowały najwięcej czasu boksów">
</picture>

Dziewięćdziesiąt dni historii, przechowywanej na Twoim komputerze:

- **Napraw najpierw**: porażki, które pochłonęły najwięcej czasu boksów, każda oznaczona przyczyną,
  gdy Pitwall potrafi ją ustalić: *flaky* (przeszedł na tym samym commicie), *broken* (padł na tym
  samym kroku na poprzednim commicie) lub *runner starved* (host był przeciążony albo k3s
  zrestartował się w trakcie).
- Odsetek sukcesów, czas oczekiwania i działania **dzień po dniu**.
- Najwolniejsze kroki, godziny, w których joby czekają, oraz CPU i pamięć używane przez każdy job.

### I wokół

- **Pasek menu**: `running · queued` na pierwszy rzut oka, z panelem po kliknięciu. Zamknięcie okna
  zostawia tam Pitwall.
- **Powiadomienia**, gdy skończy się obserwowany job, i długość kolejki na plakietce w Docku.
- **Jasny i ciemny** motyw, zgodnie z systemem lub ustawiony ręcznie.
- **Najpierw klawiatura**. Naciśnij `?` w aplikacji, aby zobaczyć pełną listę.

| Klawisz | Działanie |
| --- | --- |
| `1` `2` `3` | Now, Pull requests, Insights |
| `Q` | Pokaż lub ukryj kolejkę |
| `/` | Szukaj w pull requestach lub w otwartym logu |
| `J` `K` | Następny i poprzedni wiersz |
| `Enter` | Rozwiń lub zwiń zaznaczony wiersz |
| `L` | Otwórz log pierwszego joba w zaznaczonym wierszu |
| `⌘ ,` | Ustawienia |

<a name="set-up"></a>

## Konfiguracja

Z klastrem to trzy kroki:

1. Sprawdź [wymagania](#before-you-start) poniżej (runner controller, SSH, kubeconfig, `gh`).
2. [Uruchom](#run) aplikację desktopową lub wersję przeglądarkową.
3. Dodaj klaster w **Settings**: jego host SSH i Twoją etykietę `runs-on`.

Nie masz jeszcze runnerów? [`runner-setup/`](runner-setup/) zawiera skrypty dla klastra k3s.

<a name="before-you-start"></a>

### Zanim zaczniesz

Na każdym klastrze, który chcesz obserwować:

1. **Actions Runner Controller** z co najmniej jednym runner scale set
   ([przewodnik GitHuba](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners-with-actions-runner-controller/quickstart-for-actions-runner-controller)).
   Pitwall sam odczytuje, które repozytoria obsługują scale sety, więc nie trzeba niczego wypisywać ręcznie.
2. **SSH bez pytania o hasło** z Twojego Maca do hosta control plane klastra, z użyciem klucza
   (Pitwall łączy się w trybie `BatchMode`, więc nie może odpowiadać na monity). Sprawdź poleceniem
   `ssh -o BatchMode=yes my-pi kubectl get nodes`.
3. **kubeconfig, który ten użytkownik SSH może odczytać.** Pitwall używa `$KUBECONFIG`, w przeciwnym razie `~/.kube/config`,
   a w ostateczności `/etc/rancher/k3s/k3s.yaml` z k3s. k3s ustawia ten plik jako dostępny tylko dla roota, więc go skopiuj:

   ```bash
   mkdir -p ~/.kube && sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config && sudo chown $USER ~/.kube/config && chmod 600 ~/.kube/config
   ```

   Pitwall tylko czyta (`kubectl get`), więc wystarczy kubeconfig tylko do odczytu.
4. *(Opcjonalnie)* **metrics-server** dla bieżącego CPU i pamięci każdego węzła. k3s go zawiera.

Na Twoim Macu: Node 22+ i zalogowane [GitHub CLI](https://cli.github.com)
(`gh auth login`) z dostępem do Actions w repozytoriach.

### Cele

Cel to jeden klaster, osiągany przez SSH. Dodawaj, edytuj i wyłączaj cele w
**Settings** (koło zębate lub `⌘,`):

| Pole          | Znaczenie                                                               |
| ------------- | ----------------------------------------------------------------------- |
| Name          | Jak nazywa go panel                                                     |
| SSH hosts     | Aliasy z `~/.ssh/config` lub nazwy hostów, próbowane po kolei (np. najpierw LAN, potem Tailscale). Użyj hosta control plane |
| Runner label  | Etykieta `runs-on`, której Twoje workflow używają dla tych runnerów     |
| Bays per node | Zostaw automatycznie albo ustaw stałą liczbę                            |

Kolejne maszyny w tym samym klastrze pojawią się same jako kolejne węzły. Osobny klaster to kolejny cel.

Aplikacja desktopowa przechowuje cele w `~/Library/Application Support/dev.pitwall.desktop/config.json`,
a wersja przeglądarkowa w `config.json` obok `server.js` (ignorowany przez git). Historia jest
przechowywana obok jako `history.jsonl`.

<a name="run"></a>

## Uruchamianie

**Aplikacja desktopowa ze źródeł (macOS lub Linux).** Wymaga Node 22+ i [Rusta](https://rustup.rs).

```bash
npm install
npm run dev      # uruchom
npm run build    # zbuduj Pitwall.app w src-tauri/target/release/bundle/macos
```

**Aplikacja desktopowa, pobrana.** Buildy są publikowane w
[Releases](https://github.com/nirtuttnauer/pitwall/releases), a aplikacja sama się stamtąd
aktualizuje (instalację zatwierdzasz kliknięciem). Build dla macOS nie jest notaryzowany przez
Apple, więc za pierwszym razem kliknij aplikację prawym przyciskiem i wybierz **Otwórz** albo
uruchom `xattr -dr com.apple.quarantine /Applications/Pitwall.app`.

**W przeglądarce.** Raz `npm install`, a potem:

```bash
npm start
```

Następnie otwórz http://localhost:4377 i dodaj cel w Settings.

**Jedna historia dla obu.** Wersja przeglądarkowa i aplikacja desktopowa domyślnie prowadzą każda
własną historię. Aby współdzielić pliki aplikacji, uruchom serwer poleceniem
`PITWALL_DATA="$HOME/Library/Application Support/dev.pitwall.desktop" npm start`.
Na tym samym folderze uruchamiaj naraz tylko jedną z nich.

<a name="troubleshooting"></a>

## Rozwiązywanie problemów

Panel pokazuje błąd każdego celu pod jego nazwą. Najczęstsze:

| Błąd | Rozwiązanie |
| ----- | --- |
| `Permission denied (publickey)` lub `Host key verification failed` | Uruchom raz ręcznie `ssh my-pi`, aby zaakceptować klucz hosta, i sprawdź, czy Twój klucz jest załadowany (`ssh-add -l`). |
| `… can't read /etc/rancher/k3s/k3s.yaml` | Skopiuj kubeconfig do `~/.kube/config` (krok 3 powyżej). |
| `No route to host` w aplikacji, choć `ssh` działa w Terminalu | macOS blokuje aplikacji dostęp do sieci lokalnej. Włącz Pitwall w Ustawieniach systemowych › Prywatność i ochrona › Sieć lokalna. |
| `No runner scale sets … is Actions Runner Controller installed?` | Zainstaluj ARC i scale set albo skieruj cel na właściwy klaster. |
| Cel działa, ale nie pokazuje jobów | Etykieta runnera musi pasować do `runs-on` w Twoich workflow, a `gh` potrzebuje dostępu do tych repozytoriów. |
| Brak CPU i pamięci przy węzłach | metrics-server nie działa; wszystko inne nadal działa. |

## Praca nad Pitwall

```bash
npm test          # lint, sprawdzanie typów, build strony, potem testy JavaScript i Rust
npm run lint      # formatowanie, kolejność importów i reguły lintera (Biome), bez zmieniania czegokolwiek
npm run format    # to samo, poprawiając, co się da
```

CI uruchamia `npm test` przy każdym pushu. Jeden commit przeformatował wszystkie pliki; aby
`git blame` nadal wskazywał zmianę, która napisała każdą linię, każ gitowi go pomijać:

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

[CONTRIBUTING.md](CONTRIBUTING.md) zawiera podstawowe zasady i opis wydawania wersji.

<details>
<summary><b>Gdzie co jest</b></summary>

<br>

- `src/` — logika, w czystym JavaScripcie z testami: `poller.js` (wspólny dla obu wersji),
  `model.js` (boksy, ETA, oś czasu, metryki), `insights.js`, `history.js` (zapisana historia),
  `health.js` (parametry życiowe hostów w czasie), `reasons.js` (dlaczego job się nie powiódł), `whatif.js`,
  `actions.js`, `log.js`, `livelog.js`, `config.js` (format i walidacja celów), `format.js`
- `src/ui/` — interfejs (ekrany Now, Pull requests, Insights i Settings), w React
  i TypeScripcie z komponentami shadcn/ui (`src/components/ui/`) i Tailwindem. `app.tsx`
  to powłoka, każda część ekranu ma własny plik, a `panel.tsx` to panel paska menu.
  `store.ts` to stan i wszystko, co go zmienia, z częściami w `store/`
  (`state`, `source`, `view`, `actions`, `chrome`, `notify`, `updates`); `logic.ts` to
  typowane wejście do `src/*.js`, a `tauri.ts` typowany most do strony Rusta. Vite
  buduje to do `dist/`
- `pi-snapshot.sh` — to, co działa na celu przez SSH; używane przez obie wersje
- `pi-livelog.sh` — czyta log działającego joba z jego poda runnera, dla logów na żywo
- `src/demo.js` — fikcyjne dane stojące za `npm run demo` (oraz `PITWALL_DEMO=1` dla aplikacji)
- `runner-setup/` — skrypty po stronie runnerów: Actions Runner Controller na k3s
- `.github/workflows/` — `ci.yml` (testy i build przy każdym pushu) i `release.yml`
  (wypchnij tag `v*`, aby zbudować aplikacje i utworzyć szkic wydania)
- `assets/logo.svg` — źródło logo; ikony aplikacji i `src/icon.png` są z niego eksportowane
- `src-tauri/` — aplikacja desktopowa. Rust udostępnia tylko wąskie polecenia i ponownie sprawdza
  każdy host i nazwę przed uruchomieniem `ssh`; strona wywołuje GitHuba bezpośrednio. `src/main.rs`
  to okablowanie, a polecenia są pogrupowane według plików: `ssh.rs` (`pi_snapshot`, `live_log`),
  `github.rs` (`gh_token`, `job_log`), `config.rs` (`load_config`, `save_config`),
  `records.rs` (`log_load`, `log_append`, `log_save`), `tray.rs` (`update_tray`,
  `open_main`, panel paska menu) i `updates.rs` (`check_update`, `install_update`)
- `server.js` — wersja przeglądarkowa: uruchamia ten sam poller, serwuje `dist/`, zapisuje cele i
  wykonuje akcje przez `/api/config` i `/api/action` (akceptowane tylko z tej strony)

</details>

## Licencja

Apache License 2.0. Zobacz [LICENSE](LICENSE) i [NOTICE](NOTICE).
