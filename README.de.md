<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.fr.md">Français</a> ·
  <b>Deutsch</b> ·
  <a href="README.pt-BR.md">Português</a> ·
  <a href="README.it.md">Italiano</a> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="README.uk.md">Українська</a> ·
  <a href="README.pl.md">Polski</a> ·
  <a href="README.tr.md">Türkçe</a> ·
  <a href="README.he.md">עברית</a> ·
  <a href="README.ar.md">العربية</a> ·
  <a href="README.hi.md">हिन्दी</a> ·
  <a href="README.vi.md">Tiếng Việt</a>
</p>

<p align="center">
  <img src="assets/logo.svg" width="112" alt="Pitwall-Logo">
</p>

<h1 align="center">Pitwall</h1>

<p align="center">
  <b>Der Kommandostand für deine selbst gehosteten GitHub-Actions-Runner.</b>
</p>

<p align="center">
  Sieh jeden Job auf deinen eigenen Kubernetes-Runnern, während er läuft: in welcher Box er steht, bei welchem Schritt<br>
  er ist, wann er fertig wird und was dahinter wartet.<br>
  Gebaut für einen Raspberry Pi, funktioniert mit jedem Cluster, auf dem Actions Runner Controller läuft.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux-desktop%20app-e38d17" alt="Desktop-App für macOS und Linux">
  <img src="https://img.shields.io/badge/or-in%20your%20browser-e38d17" alt="Oder im Browser">
  <img src="https://img.shields.io/badge/license-Apache%202.0-555" alt="Lizenz: Apache 2.0">
</p>

<p align="center">
  <a href="#try-it-in-a-minute">Demo ausprobieren</a> ·
  <a href="#what-you-get">Was du bekommst</a> ·
  <a href="#set-up">Einrichten</a> ·
  <a href="#run">Starten</a> ·
  <a href="#troubleshooting">Fehlerbehebung</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.gif">
  <img src="docs/demo-light.gif" alt="Der Now-Bildschirm: drei Jobs laufen in ihren Boxen, mit Schrittfortschritt und Restzeit, daneben die Warteschlange">
</picture>

<a name="try-it-in-a-minute"></a>

## In einer Minute ausprobieren

Kein Cluster nötig. Das öffnet das Dashboard mit erfundenen Daten:

```bash
git clone https://github.com/nirtuttnauer/pitwall && cd pitwall
npm install
npm run demo
```

Dann http://localhost:4377 öffnen.

<a name="what-you-get"></a>

## Was du bekommst

### Now: was läuft und wann es endet

Jeder Node zeigt seine **Boxen**, eine pro Job, den er gleichzeitig ausführen kann, berechnet aus
der CPU des Nodes und der Anforderung des Runner-Pods. Eine belegte Box zeigt den Job, einen Balken
seiner Schritte in ihrer üblichen Länge, die Restzeit nach der typischen Laufzeit dieses Jobs und
die CPU und den Speicher, die er gerade nutzt. Darunter zeigt eine Zeitleiste über 6 oder 24
Stunden, was in jeder Box lief.

Die **Warteschlange** (Taste `Q`) listet, was wartet, das Älteste zuerst, mit einem geschätzten
Start für jeden Push. Wenn ein neuerer Push einen älteren ersetzt hat, bricht ein einziger Button
die veralteten Läufe ab.

### Pull requests: eine Zeile pro Änderung

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/prs-dark.jpg">
  <img src="docs/prs-light.jpg" alt="Der Pull-requests-Bildschirm: eine durchsuchbare Liste von Änderungen mit ihrem Status, eine davon aufgeklappt mit ihren Läufen">
</picture>

Jeder Push und jeder Pull Request mit seinen Läufen und Jobs, durchsuchbar und nach Status filterbar.
Von einer Zeile aus kannst du:

- Einen fehlgeschlagenen oder abgebrochenen Job **neu starten** oder einen Lauf **abbrechen**, ohne GitHub zu öffnen.
- **Das Log lesen**, ab der Stelle, an der es schiefging. Laufende Jobs streamen ihres live aus dem
  Runner-Pod. Durchsuche es und springe mit `N` und `P` zwischen Fehlern.
- Einem Pull Request **folgen**: Er wandert in die Menüleiste und du bekommst eine einzige
  Benachrichtigung, wenn sein Lauf endet.

### Insights: wo die Zeit hingeht

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/insights-dark.jpg">
  <img src="docs/insights-light.jpg" alt="Der Insights-Bildschirm: erfasste Jobs, Erfolgsquote, typische Warte- und Laufzeit und die Fehlschläge, die am meisten Boxzeit gekostet haben">
</picture>

Neunzig Tage Verlauf, auf deinem Rechner gespeichert:

- **Zuerst beheben**: die Fehlschläge, die am meisten Boxzeit verbraucht haben, jeweils markiert mit
  dem Grund, wenn Pitwall ihn erkennen kann: *flaky* (lief auf demselben Commit durch), *broken*
  (scheiterte beim vorherigen Commit am selben Schritt) oder *runner starved* (der Host war
  überlastet oder k3s wurde während des Laufs neu gestartet).
- Erfolgsquote, Warte- und Laufzeit **Tag für Tag**.
- Die langsamsten Schritte, die Stunden, in denen Jobs warten, und CPU und Speicher jedes Jobs.

### Und drumherum

- **Menüleiste**: `running · queued` auf einen Blick, mit einem Panel per Klick. Wenn du das
  Fenster schließt, bleibt Pitwall dort.
- **Benachrichtigungen**, wenn ein beobachteter Job fertig ist, und die Länge der Warteschlange als
  Dock-Badge.
- **Hell und dunkel**, nach Systemeinstellung oder von Hand gewählt.
- **Tastatur zuerst**. Drücke `?` in der App für die vollständige Liste.

| Taste | Funktion |
| --- | --- |
| `1` `2` `3` | Now, Pull requests, Insights |
| `Q` | Warteschlange ein- oder ausblenden |
| `/` | Pull Requests durchsuchen, oder das geöffnete Log |
| `J` `K` | Nächste und vorherige Zeile |
| `Enter` | Ausgewählte Zeile öffnen oder schließen |
| `L` | Log des ersten Jobs der ausgewählten Zeile öffnen |
| `⌘ ,` | Einstellungen |

<a name="set-up"></a>

## Einrichten

Mit einem Cluster sind es drei Schritte:

1. Prüfe die [Voraussetzungen](#before-you-start) unten (Runner Controller, SSH, kubeconfig, `gh`).
2. [Starte](#run) die Desktop-App oder die Browserversion.
3. Füge deinen Cluster unter **Settings** hinzu: seinen SSH-Host und dein `runs-on`-Label.

Noch keine Runner? [`runner-setup/`](runner-setup/) enthält die Skripte für einen k3s-Cluster.

<a name="before-you-start"></a>

### Bevor du anfängst

Auf jedem Cluster, den du beobachten willst:

1. **Actions Runner Controller** mit mindestens einem Runner Scale Set
   ([Anleitung von GitHub](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners-with-actions-runner-controller/quickstart-for-actions-runner-controller)).
   Pitwall liest aus, welche Repos die Scale Sets bedienen, du musst also nichts von Hand auflisten.
2. **SSH ohne Passwortabfrage** von deinem Mac zum Control-Plane-Host des Clusters, mit einem
   Schlüssel (Pitwall verbindet sich mit `BatchMode` und kann daher keine Abfragen beantworten).
   Prüfe es mit `ssh -o BatchMode=yes my-pi kubectl get nodes`.
3. **Eine kubeconfig, die dieser SSH-Benutzer lesen kann.** Pitwall nutzt `$KUBECONFIG`, sonst `~/.kube/config`,
   sonst die `/etc/rancher/k3s/k3s.yaml` von k3s. k3s macht diese Datei nur für root lesbar, also kopiere sie:

   ```bash
   mkdir -p ~/.kube && sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config && sudo chown $USER ~/.kube/config && chmod 600 ~/.kube/config
   ```

   Pitwall liest nur (`kubectl get`), eine schreibgeschützte kubeconfig reicht also.
4. *(Optional)* **metrics-server** für Live-CPU und -Speicher pro Node. k3s bringt ihn mit.

Auf deinem Mac: Node 22+ und die angemeldete [GitHub CLI](https://cli.github.com)
(`gh auth login`) mit Zugriff auf die Actions der Repos.

### Ziele

Ein Ziel ist ein Cluster, erreicht über SSH. Ziele fügst du unter **Settings** (das Zahnrad,
oder `⌘,`) hinzu, bearbeitest sie dort und schaltest sie ab:

| Feld          | Bedeutung                                                               |
| ------------- | ----------------------------------------------------------------------- |
| Name          | Wie das Dashboard es nennt                                              |
| SSH hosts     | Aliasse aus `~/.ssh/config` oder Hostnamen, der Reihe nach versucht (etwa zuerst LAN, dann Tailscale). Nimm den Control-Plane-Host |
| Runner label  | Das `runs-on`-Label, das deine Workflows für diese Runner verwenden     |
| Bays per node | Auf automatisch lassen oder eine feste Zahl setzen                      |

Weitere Rechner im selben Cluster erscheinen von selbst als weitere Nodes. Ein separater Cluster
ist ein weiteres Ziel.

Die Desktop-App speichert Ziele in `~/Library/Application Support/dev.pitwall.desktop/config.json`,
die Browserversion in `config.json` neben `server.js` (von git ignoriert). Der Verlauf liegt
daneben als `history.jsonl`.

<a name="run"></a>

## Starten

**Desktop-App, aus dem Quellcode (macOS oder Linux).** Benötigt Node 22+ und [Rust](https://rustup.rs).

```bash
npm install
npm run dev      # starten
npm run build    # Pitwall.app in src-tauri/target/release/bundle/macos erstellen
```

**Desktop-App, heruntergeladen.** Builds werden unter
[Releases](https://github.com/nirtuttnauer/pitwall/releases) veröffentlicht, und die App
aktualisiert sich von dort selbst (du klickst zum Installieren). Der macOS-Build ist nicht von
Apple notarisiert, also beim ersten Mal mit Rechtsklick auf die App **Öffnen** wählen oder
`xattr -dr com.apple.quarantine /Applications/Pitwall.app` ausführen.

**Im Browser.** Einmal `npm install`, dann:

```bash
npm start
```

Dann http://localhost:4377 öffnen und unter Settings ein Ziel hinzufügen.

**Ein Verlauf für beide.** Browserversion und Desktop-App führen jeweils ihren eigenen Verlauf,
sofern nicht anders angegeben. Um die Dateien der App zu teilen, starte den Server mit
`PITWALL_DATA="$HOME/Library/Application Support/dev.pitwall.desktop" npm start`.
Lass immer nur eine der beiden gleichzeitig auf demselben Ordner laufen.

<a name="troubleshooting"></a>

## Fehlerbehebung

Das Dashboard zeigt den Fehler jedes Ziels unter seinem Namen. Häufige Fehler:

| Fehler | Lösung |
| ----- | --- |
| `Permission denied (publickey)` oder `Host key verification failed` | Führe `ssh my-pi` einmal von Hand aus, um den Host-Schlüssel zu akzeptieren, und prüfe, ob dein Schlüssel geladen ist (`ssh-add -l`). |
| `… can't read /etc/rancher/k3s/k3s.yaml` | Kopiere die kubeconfig nach `~/.kube/config` (Schritt 3 oben). |
| `No route to host` in der App, während `ssh` im Terminal funktioniert | macOS blockiert den Zugriff der App auf das lokale Netzwerk. Aktiviere Pitwall unter Systemeinstellungen › Datenschutz & Sicherheit › Lokales Netzwerk. |
| `No runner scale sets … is Actions Runner Controller installed?` | Installiere ARC und ein Scale Set, oder richte das Ziel auf den richtigen Cluster. |
| Ein Ziel funktioniert, zeigt aber keine Jobs | Das Runner-Label muss zum `runs-on` deiner Workflows passen, und `gh` braucht Zugriff auf diese Repos. |
| Keine CPU- oder Speicherwerte bei den Nodes | metrics-server läuft nicht; alles andere funktioniert trotzdem. |

## An Pitwall arbeiten

```bash
npm test          # Lint, Typprüfung, Seite bauen, dann die JavaScript- und Rust-Tests
npm run lint      # Formatierung, Import-Reihenfolge und Lint-Regeln (Biome), ohne etwas zu ändern
npm run format    # dasselbe, und behebt, was es kann
```

Die CI führt `npm test` bei jedem Push aus. Ein Commit hat alle Dateien neu formatiert; damit
`git blame` weiter auf die Änderung zeigt, die jede Zeile geschrieben hat, sag git, dass es ihn
überspringen soll:

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

[CONTRIBUTING.md](CONTRIBUTING.md) enthält die Grundregeln und wie man ein Release macht.

<details>
<summary><b>Wo alles liegt</b></summary>

<br>

- `src/` — die Logik, in einfachem JavaScript mit Tests: `poller.js` (von beiden Versionen genutzt),
  `model.js` (Boxen, ETAs, Zeitleiste, Metriken), `insights.js`, `history.js` (gespeicherter Verlauf),
  `health.js` (die Vitalwerte der Hosts im Zeitverlauf), `reasons.js` (warum ein Job fehlschlug), `whatif.js`,
  `actions.js`, `log.js`, `livelog.js`, `config.js` (Zielformat und -validierung), `format.js`
- `src/ui/` — die Oberfläche (die Bildschirme Now, Pull requests, Insights und Settings), in React
  und TypeScript mit shadcn/ui-Komponenten (`src/components/ui/`) und Tailwind. `app.tsx`
  ist die Hülle, jeder Bildschirmteil hat eine eigene Datei, und `panel.tsx` ist das Menüleisten-Panel.
  `store.ts` ist der Zustand und alles, was ihn ändert, mit seinen Teilen in `store/`
  (`state`, `source`, `view`, `actions`, `chrome`, `notify`, `updates`); `logic.ts` ist die
  typisierte Tür zu `src/*.js`, und `tauri.ts` die typisierte Brücke zur Rust-Seite. Vite
  baut alles nach `dist/`
- `pi-snapshot.sh` — was über SSH auf einem Ziel läuft; von beiden Versionen genutzt
- `pi-livelog.sh` — liest das Log eines laufenden Jobs aus seinem Runner-Pod, für Live-Logs
- `src/demo.js` — die erfundenen Daten hinter `npm run demo` (und `PITWALL_DEMO=1` für die App)
- `runner-setup/` — Skripte für die Runner-Seite: Actions Runner Controller auf k3s
- `.github/workflows/` — `ci.yml` (Tests und ein Build bei jedem Push) und `release.yml`
  (pushe einen `v*`-Tag, um die Apps zu bauen und einen Release-Entwurf anzulegen)
- `assets/logo.svg` — die Quelle des Logos; die App-Icons und `src/icon.png` werden daraus exportiert
- `src-tauri/` — die Desktop-App. Rust stellt nur eng gefasste Befehle bereit und prüft jeden
  Host und Namen erneut, bevor es `ssh` ausführt; die Seite ruft GitHub direkt auf. `src/main.rs`
  ist die Verdrahtung, und die Befehle sind nach Datei gruppiert: `ssh.rs` (`pi_snapshot`, `live_log`),
  `github.rs` (`gh_token`, `job_log`), `config.rs` (`load_config`, `save_config`),
  `records.rs` (`log_load`, `log_append`, `log_save`), `tray.rs` (`update_tray`,
  `open_main`, das Menüleisten-Panel) und `updates.rs` (`check_update`, `install_update`)
- `server.js` — die Browserversion: führt denselben Poller aus, liefert `dist/` aus und speichert
  Ziele und führt Aktionen über `/api/config` und `/api/action` aus (nur von dieser Seite
  akzeptiert)

</details>

## Lizenz

Apache License 2.0. Siehe [LICENSE](LICENSE) und [NOTICE](NOTICE).
