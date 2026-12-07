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
  <b>Italiano</b> ·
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
  <img src="assets/logo.svg" width="112" alt="Logo di Pitwall">
</p>

<h1 align="center">Pitwall</h1>

<p align="center">
  <b>Il muretto box per i tuoi runner self-hosted di GitHub Actions.</b>
</p>

<p align="center">
  Guarda ogni job sui tuoi runner Kubernetes mentre gira: in quale box si trova, a quale step<br>
  è arrivato, quando finirà e cosa aspetta dietro.<br>
  Pensato per un Raspberry Pi, funziona con qualsiasi cluster che usa Actions Runner Controller.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux-desktop%20app-e38d17" alt="App desktop per macOS e Linux">
  <img src="https://img.shields.io/badge/or-in%20your%20browser-e38d17" alt="O nel tuo browser">
  <img src="https://img.shields.io/badge/license-Apache%202.0-555" alt="Licenza: Apache 2.0">
</p>

<p align="center">
  <a href="#try-it-in-a-minute">Prova la demo</a> ·
  <a href="#what-you-get">Cosa offre</a> ·
  <a href="#set-up">Configurazione</a> ·
  <a href="#run">Avvio</a> ·
  <a href="#troubleshooting">Risoluzione dei problemi</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.gif">
  <img src="docs/demo-light.gif" alt="La schermata Now: tre job in esecuzione nei loro box con l'avanzamento degli step e il tempo rimanente, e la coda accanto">
</picture>

<a name="try-it-in-a-minute"></a>

## Provalo in un minuto

Non serve un cluster. Questo apre la dashboard con dati fittizi:

```bash
git clone https://github.com/nirtuttnauer/pitwall && cd pitwall
npm install
npm run demo
```

Poi apri http://localhost:4377.

<a name="what-you-get"></a>

## Cosa offre

### Now: cosa sta girando e quando finisce

Ogni nodo mostra i suoi **box**, uno per ogni job che può eseguire contemporaneamente, calcolati
dalla CPU del nodo e dalla richiesta del pod del runner. Un box occupato mostra il job, una barra
dei suoi step disegnati secondo la loro durata abituale, il tempo rimanente in base alla durata
tipica di quel job, e la CPU e la memoria che sta usando in questo momento. Sotto, una timeline di
6 o 24 ore mostra cosa è girato in ogni box.

La **coda** (tasto `Q`) elenca ciò che è in attesa, dal più vecchio, con un avvio stimato per ogni
push. Quando un push più recente ne ha sostituito uno più vecchio, un solo pulsante annulla le
esecuzioni superate.

### Pull requests: una riga per modifica

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/prs-dark.jpg">
  <img src="docs/prs-light.jpg" alt="La schermata Pull requests: un elenco ricercabile di modifiche con il loro stato, una delle quali aperta sulle sue esecuzioni">
</picture>

Ogni push e pull request con le sue esecuzioni e i suoi job, ricercabili e filtrabili per stato.
Da una riga puoi:

- **Rieseguire** un job fallito o annullato, o **annullare** un'esecuzione, senza aprire GitHub.
- **Leggere il log** dal punto in cui qualcosa è andato storto. I job in esecuzione trasmettono il
  loro in diretta dal pod del runner. Cercaci dentro e salta tra gli errori con `N` e `P`.
- **Seguire** una pull request: passa nella barra dei menu e ricevi una sola notifica quando la
  sua esecuzione finisce.

### Insights: dove va il tempo

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/insights-dark.jpg">
  <img src="docs/insights-light.jpg" alt="La schermata Insights: job registrati, tasso di successo, attesa e durata tipiche, e i fallimenti che sono costati più tempo di box">
</picture>

Novanta giorni di storico, conservati sulla tua macchina:

- **Da sistemare prima**: i fallimenti che hanno bruciato più tempo di box, ognuno etichettato con
  il motivo del fallimento quando Pitwall riesce a capirlo: *flaky* (è passato sullo stesso commit),
  *broken* (è fallito allo stesso step sul commit precedente) o *runner starved* (l'host era
  sovraccarico o k3s si è riavviato durante l'esecuzione).
- Tasso di successo, tempo di attesa e di esecuzione **giorno per giorno**.
- Gli step più lenti, le ore in cui i job aspettano, e la CPU e la memoria usate da ogni job.

### E tutto intorno

- **Barra dei menu**: `running · queued` a colpo d'occhio, con un pannello al clic. Chiudendo la
  finestra Pitwall resta lì.
- **Notifiche** quando finisce un job che stavi seguendo, e la lunghezza della coda sul badge del Dock.
- **Chiaro e scuro**, secondo il sistema o impostato a mano.
- **Prima la tastiera**. Premi `?` nell'app per l'elenco completo.

| Tasto | Azione |
| --- | --- |
| `1` `2` `3` | Now, Pull requests, Insights |
| `Q` | Mostra o nasconde la coda |
| `/` | Cerca nelle pull request, o nel log aperto |
| `J` `K` | Riga successiva e precedente |
| `Enter` | Apre o chiude la riga selezionata |
| `L` | Apre il log del primo job della riga selezionata |
| `⌘ ,` | Impostazioni |

<a name="set-up"></a>

## Configurazione

Con un cluster, sono tre passaggi:

1. Controlla i [prerequisiti](#before-you-start) qui sotto (runner controller, SSH, kubeconfig, `gh`).
2. [Avvia](#run) l'app desktop o la versione browser.
3. Aggiungi il tuo cluster in **Settings**: il suo host SSH e la tua etichetta `runs-on`.

Non hai ancora dei runner? [`runner-setup/`](runner-setup/) contiene gli script per un cluster k3s.

<a name="before-you-start"></a>

### Prima di iniziare

Su ogni cluster che vuoi monitorare:

1. **Actions Runner Controller** con almeno un runner scale set
   ([guida di GitHub](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners-with-actions-runner-controller/quickstart-for-actions-runner-controller)).
   Pitwall legge quali repo servono gli scale set, quindi non c'è niente da elencare a mano.
2. **SSH senza richiesta di password** dal tuo Mac all'host del control plane del cluster, con una
   chiave (Pitwall si connette con `BatchMode`, quindi non può rispondere alle richieste).
   Verifica con `ssh -o BatchMode=yes my-pi kubectl get nodes`.
3. **Un kubeconfig leggibile da quell'utente SSH.** Pitwall usa `$KUBECONFIG`, altrimenti `~/.kube/config`,
   altrimenti il `/etc/rancher/k3s/k3s.yaml` di k3s. k3s rende quel file leggibile solo da root, quindi copialo:

   ```bash
   mkdir -p ~/.kube && sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config && sudo chown $USER ~/.kube/config && chmod 600 ~/.kube/config
   ```

   Pitwall legge soltanto (`kubectl get`), quindi basta un kubeconfig in sola lettura.
4. *(Facoltativo)* **metrics-server** per CPU e memoria in tempo reale per nodo. k3s lo include.

Sul tuo Mac: Node 22+ e la [GitHub CLI](https://cli.github.com) con accesso effettuato
(`gh auth login`) e accesso alle Actions dei repo.

### Target

Un target è un cluster, raggiunto via SSH. Aggiungi, modifica e disattiva i target in
**Settings** (l'ingranaggio, o `⌘,`):

| Campo         | Significato                                                             |
| ------------- | ----------------------------------------------------------------------- |
| Name          | Come lo chiama la dashboard                                             |
| SSH hosts     | Alias da `~/.ssh/config` o nomi host, provati in ordine (ad esempio prima la LAN, poi Tailscale). Usa l'host del control plane |
| Runner label  | L'etichetta `runs-on` che i tuoi workflow usano per questi runner       |
| Bays per node | Lascia su automatico, o imposta un numero fisso                         |

Le altre macchine dello stesso cluster compaiono da sole come nodi aggiuntivi. Un cluster separato
è un altro target.

L'app desktop salva i target in `~/Library/Application Support/dev.pitwall.desktop/config.json`;
la versione browser in `config.json` accanto a `server.js` (ignorato da git). Lo storico è
salvato accanto come `history.jsonl`.

<a name="run"></a>

## Avvio

**App desktop, dal sorgente (macOS o Linux).** Richiede Node 22+ e [Rust](https://rustup.rs).

```bash
npm install
npm run dev      # avviarla
npm run build    # creare Pitwall.app in src-tauri/target/release/bundle/macos
```

**App desktop, scaricata.** Le build sono pubblicate su
[Releases](https://github.com/nirtuttnauer/pitwall/releases), e l'app si aggiorna da sola da lì
(clicchi tu per installare). La build per macOS non è notarizzata da Apple, quindi la prima volta
fai clic destro sull'app e scegli **Apri**, oppure esegui
`xattr -dr com.apple.quarantine /Applications/Pitwall.app`.

**In un browser.** `npm install` una volta, poi:

```bash
npm start
```

Poi apri http://localhost:4377 e aggiungi un target in Settings.

**Un solo storico per entrambe.** La versione browser e l'app desktop tengono ciascuna il proprio
storico, salvo indicazione contraria. Per condividere i file dell'app, avvia il server con
`PITWALL_DATA="$HOME/Library/Application Support/dev.pitwall.desktop" npm start`.
Esegui solo una delle due alla volta sulla stessa cartella.

<a name="troubleshooting"></a>

## Risoluzione dei problemi

La dashboard mostra l'errore di ogni target sotto il suo nome. I più comuni:

| Errore | Soluzione |
| ----- | --- |
| `Permission denied (publickey)` o `Host key verification failed` | Esegui `ssh my-pi` una volta a mano per accettare la chiave dell'host e controlla che la tua chiave sia caricata (`ssh-add -l`). |
| `… can't read /etc/rancher/k3s/k3s.yaml` | Copia il kubeconfig in `~/.kube/config` (passo 3 sopra). |
| `No route to host` nell'app, mentre `ssh` funziona nel Terminale | macOS sta bloccando l'accesso dell'app alla rete locale. Attiva Pitwall in Impostazioni di Sistema › Privacy e sicurezza › Rete locale. |
| `No runner scale sets … is Actions Runner Controller installed?` | Installa ARC e uno scale set, o punta il target al cluster giusto. |
| Un target funziona ma non mostra job | L'etichetta del runner deve corrispondere al `runs-on` dei tuoi workflow, e `gh` deve avere accesso a quei repo. |
| Nessuna CPU o memoria sui nodi | metrics-server non è in esecuzione; tutto il resto funziona comunque. |

## Lavorare su Pitwall

```bash
npm test          # lint, controllo dei tipi, build della pagina, poi i test JavaScript e Rust
npm run lint      # formattazione, ordine degli import e regole di lint (Biome), senza modificare nulla
npm run format    # lo stesso, correggendo ciò che può
```

La CI esegue `npm test` a ogni push. Un commit ha riformattato tutti i file; per far sì che
`git blame` continui a indicare la modifica che ha scritto ogni riga, di' a git di saltarlo:

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

[CONTRIBUTING.md](CONTRIBUTING.md) contiene le regole di base e come pubblicare una release.

<details>
<summary><b>Dove si trova cosa</b></summary>

<br>

- `src/` — la logica, in JavaScript semplice con test: `poller.js` (condiviso da entrambe le versioni),
  `model.js` (box, ETA, timeline, metriche), `insights.js`, `history.js` (storico salvato),
  `health.js` (i parametri vitali degli host nel tempo), `reasons.js` (perché un job è fallito), `whatif.js`,
  `actions.js`, `log.js`, `livelog.js`, `config.js` (formato e validazione dei target), `format.js`
- `src/ui/` — l'interfaccia (schermate Now, Pull requests, Insights e Settings), in React
  e TypeScript con componenti shadcn/ui (`src/components/ui/`) e Tailwind. `app.tsx`
  è il guscio, ogni parte di schermata ha il proprio file, e `panel.tsx` è il pannello della barra dei menu.
  `store.ts` è lo stato e tutto ciò che lo modifica, con le sue parti in `store/`
  (`state`, `source`, `view`, `actions`, `chrome`, `notify`, `updates`); `logic.ts` è la
  porta tipizzata verso `src/*.js`, e `tauri.ts` il ponte tipizzato verso il lato Rust. Vite
  lo compila in `dist/`
- `pi-snapshot.sh` — ciò che gira su un target via SSH; usato da entrambe le versioni
- `pi-livelog.sh` — legge il log di un job in esecuzione dal suo pod runner, per i log in diretta
- `src/demo.js` — i dati fittizi dietro `npm run demo` (e `PITWALL_DEMO=1` per l'app)
- `runner-setup/` — script per il lato runner: Actions Runner Controller su k3s
- `.github/workflows/` — `ci.yml` (test e una build a ogni push) e `release.yml`
  (fai push di un tag `v*` per compilare le app e preparare una bozza di release)
- `assets/logo.svg` — il sorgente del logo; le icone dell'app e `src/icon.png` sono esportate da lì
- `src-tauri/` — l'app desktop. Rust espone solo comandi ristretti e ricontrolla ogni host e nome
  prima di eseguire `ssh`; la pagina chiama GitHub direttamente. `src/main.rs` è il cablaggio, e
  i comandi sono raggruppati per file: `ssh.rs` (`pi_snapshot`, `live_log`),
  `github.rs` (`gh_token`, `job_log`), `config.rs` (`load_config`, `save_config`),
  `records.rs` (`log_load`, `log_append`, `log_save`), `tray.rs` (`update_tray`,
  `open_main`, il pannello della barra dei menu) e `updates.rs` (`check_update`, `install_update`)
- `server.js` — la versione browser: esegue lo stesso poller, serve `dist/`, e salva i target ed
  esegue le azioni tramite `/api/config` e `/api/action` (accettate solo da questa pagina)

</details>

## Licenza

Apache License 2.0. Vedi [LICENSE](LICENSE) e [NOTICE](NOTICE).
