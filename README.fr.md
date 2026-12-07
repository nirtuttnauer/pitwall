<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.es.md">Español</a> ·
  <b>Français</b> ·
  <a href="README.de.md">Deutsch</a> ·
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
  <img src="assets/logo.svg" width="112" alt="Logo de Pitwall">
</p>

<h1 align="center">Pitwall</h1>

<p align="center">
  <b>Le muret des stands pour vos runners GitHub Actions auto-hébergés.</b>
</p>

<p align="center">
  Voyez chaque job sur vos propres runners Kubernetes pendant qu'il tourne : dans quel stand il se trouve, à quelle étape<br>
  il en est, quand il finira et ce qui attend derrière.<br>
  Conçu pour un Raspberry Pi, fonctionne avec tout cluster qui utilise Actions Runner Controller.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux-desktop%20app-e38d17" alt="Application de bureau pour macOS et Linux">
  <img src="https://img.shields.io/badge/or-in%20your%20browser-e38d17" alt="Ou dans votre navigateur">
  <img src="https://img.shields.io/badge/license-Apache%202.0-555" alt="Licence : Apache 2.0">
</p>

<p align="center">
  <a href="#try-it-in-a-minute">Essayer la démo</a> ·
  <a href="#what-you-get">Ce que vous obtenez</a> ·
  <a href="#set-up">Installation</a> ·
  <a href="#run">Lancer</a> ·
  <a href="#troubleshooting">Dépannage</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.gif">
  <img src="docs/demo-light.gif" alt="L'écran Now : trois jobs en cours dans leurs stands avec la progression des étapes et le temps restant, et la file d'attente à côté">
</picture>

<a name="try-it-in-a-minute"></a>

## Essayez-le en une minute

Aucun cluster nécessaire. Ceci ouvre le tableau de bord sur des données fictives :

```bash
git clone https://github.com/nirtuttnauer/pitwall && cd pitwall
npm install
npm run demo
```

Ouvrez ensuite http://localhost:4377.

<a name="what-you-get"></a>

## Ce que vous obtenez

### Now : ce qui tourne, et quand ça se termine

Chaque nœud affiche ses **stands**, un par job qu'il peut exécuter en même temps, calculés à partir
du CPU du nœud et de la demande du pod runner. Un stand occupé affiche le job, une barre de ses
étapes dessinées à leur durée habituelle, le temps restant d'après la durée typique de ce job, et
le CPU et la mémoire qu'il utilise en ce moment. En dessous, une frise de 6 ou 24 heures montre ce
qui a tourné dans chaque stand.

La **file d'attente** (touche `Q`) liste ce qui attend, du plus ancien au plus récent, avec un
démarrage estimé pour chaque push. Quand un push plus récent en remplace un plus ancien, un seul
bouton annule les exécutions obsolètes.

### Pull requests : une ligne par changement

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/prs-dark.jpg">
  <img src="docs/prs-light.jpg" alt="L'écran Pull requests : une liste de changements avec recherche et leur état, l'un d'eux ouvert sur ses exécutions">
</picture>

Chaque push et pull request avec ses exécutions et ses jobs, avec recherche et filtre par état.
Depuis une ligne, vous pouvez :

- **Relancer** un job échoué ou annulé, ou **annuler** une exécution, sans ouvrir GitHub.
- **Lire le log** à partir de l'endroit où ça a mal tourné. Les jobs en cours diffusent le leur en
  direct depuis le pod runner. Cherchez dedans, et passez d'une erreur à l'autre avec `N` et `P`.
- **Suivre** une pull request : elle passe dans la barre des menus et vous recevez une seule
  notification quand son exécution se termine.

### Insights : où passe le temps

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/insights-dark.jpg">
  <img src="docs/insights-light.jpg" alt="L'écran Insights : jobs enregistrés, taux de réussite, attente et durée typiques, et les échecs qui ont coûté le plus de temps de stand">
</picture>

Quatre-vingt-dix jours d'historique, conservés sur votre machine :

- **À corriger d'abord** : les échecs qui ont consommé le plus de temps de stand, chacun étiqueté
  avec la cause de l'échec quand Pitwall peut la déterminer : *flaky* (a réussi sur le même commit),
  *broken* (a échoué à la même étape sur le commit précédent) ou *runner starved* (l'hôte était
  surchargé ou k3s a redémarré pendant l'exécution).
- Taux de réussite, temps d'attente et d'exécution **jour par jour**.
- Les étapes les plus lentes, les heures où les jobs attendent, et le CPU et la mémoire de chaque job.

### Et tout autour

- **Barre des menus** : `running · queued` en un coup d'œil, avec un panneau au clic. Fermer la
  fenêtre laisse Pitwall à cet endroit.
- **Notifications** quand un job que vous suiviez se termine, et la longueur de la file sur le
  badge du Dock.
- **Clair et sombre**, selon votre système ou réglé à la main.
- **Le clavier d'abord**. Appuyez sur `?` dans l'application pour la liste complète.

| Touche | Action |
| --- | --- |
| `1` `2` `3` | Now, Pull requests, Insights |
| `Q` | Afficher ou masquer la file d'attente |
| `/` | Rechercher des pull requests, ou dans le log ouvert |
| `J` `K` | Ligne suivante et précédente |
| `Enter` | Ouvrir ou fermer la ligne sélectionnée |
| `L` | Ouvrir le log du premier job de la ligne sélectionnée |
| `⌘ ,` | Réglages |

<a name="set-up"></a>

## Installation

Avec un cluster, il y a trois étapes :

1. Vérifiez les [prérequis](#before-you-start) ci-dessous (runner controller, SSH, kubeconfig, `gh`).
2. [Lancez](#run) l'application de bureau ou la version navigateur.
3. Ajoutez votre cluster dans **Settings** : son hôte SSH et votre label `runs-on`.

Pas encore de runners ? [`runner-setup/`](runner-setup/) contient les scripts pour un cluster k3s.

<a name="before-you-start"></a>

### Avant de commencer

Sur chaque cluster que vous voulez surveiller :

1. **Actions Runner Controller** avec au moins un runner scale set
   ([le guide de GitHub](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners-with-actions-runner-controller/quickstart-for-actions-runner-controller)).
   Pitwall lit quels dépôts les scale sets desservent, donc rien à lister à la main.
2. **SSH sans demande de mot de passe** depuis votre Mac vers l'hôte du plan de contrôle du
   cluster, avec une clé (Pitwall se connecte avec `BatchMode`, il ne peut donc pas répondre aux
   invites). Vérifiez avec `ssh -o BatchMode=yes my-pi kubectl get nodes`.
3. **Un kubeconfig lisible par cet utilisateur SSH.** Pitwall utilise `$KUBECONFIG`, sinon `~/.kube/config`,
   sinon le `/etc/rancher/k3s/k3s.yaml` de k3s. k3s rend ce fichier lisible par root seulement, alors copiez-le :

   ```bash
   mkdir -p ~/.kube && sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config && sudo chown $USER ~/.kube/config && chmod 600 ~/.kube/config
   ```

   Pitwall ne fait que lire (`kubectl get`), un kubeconfig en lecture seule suffit donc.
4. *(Facultatif)* **metrics-server** pour le CPU et la mémoire en direct par nœud. k3s l'inclut.

Sur votre Mac : Node 22+ et la [GitHub CLI](https://cli.github.com) connectée
(`gh auth login`) avec accès aux Actions des dépôts.

### Cibles

Une cible est un cluster, joint par SSH. Ajoutez, modifiez et désactivez des cibles dans
**Settings** (la roue dentée, ou `⌘,`) :

| Champ         | Signification                                                           |
| ------------- | ----------------------------------------------------------------------- |
| Name          | Le nom que lui donne le tableau de bord                                 |
| SSH hosts     | Alias de `~/.ssh/config` ou noms d'hôte, essayés dans l'ordre (par exemple le LAN d'abord, puis Tailscale). Utilisez l'hôte du plan de contrôle |
| Runner label  | Le label `runs-on` que vos workflows utilisent pour ces runners         |
| Bays per node | Laissez en automatique, ou fixez un nombre                              |

Les autres machines du même cluster apparaissent d'elles-mêmes comme des nœuds supplémentaires.
Un cluster distinct est une autre cible.

L'application de bureau conserve les cibles dans `~/Library/Application Support/dev.pitwall.desktop/config.json` ;
la version navigateur dans `config.json` à côté de `server.js` (ignoré par git). L'historique est
conservé à côté sous le nom `history.jsonl`.

<a name="run"></a>

## Lancer

**Application de bureau, depuis les sources (macOS ou Linux).** Nécessite Node 22+ et [Rust](https://rustup.rs).

```bash
npm install
npm run dev      # la lancer
npm run build    # créer Pitwall.app dans src-tauri/target/release/bundle/macos
```

**Application de bureau, téléchargée.** Les builds sont publiés sur
[Releases](https://github.com/nirtuttnauer/pitwall/releases), et l'application se met à jour
d'elle-même depuis là (vous cliquez pour installer). Le build macOS n'est pas notarié par Apple,
donc la première fois, faites un clic droit sur l'application et choisissez **Ouvrir**, ou lancez
`xattr -dr com.apple.quarantine /Applications/Pitwall.app`.

**Dans un navigateur.** `npm install` une fois, puis :

```bash
npm start
```

Ouvrez ensuite http://localhost:4377 et ajoutez une cible dans Settings.

**Un seul historique pour les deux.** La version navigateur et l'application de bureau gardent
chacune leur propre historique, sauf indication contraire. Pour partager les fichiers de
l'application, démarrez le serveur avec
`PITWALL_DATA="$HOME/Library/Application Support/dev.pitwall.desktop" npm start`.
N'exécutez qu'une des deux à la fois sur le même dossier.

<a name="troubleshooting"></a>

## Dépannage

Le tableau de bord affiche l'erreur de chaque cible sous son nom. Les plus courantes :

| Erreur | Solution |
| ----- | --- |
| `Permission denied (publickey)` ou `Host key verification failed` | Lancez `ssh my-pi` une fois à la main pour accepter la clé de l'hôte et vérifiez que votre clé est chargée (`ssh-add -l`). |
| `… can't read /etc/rancher/k3s/k3s.yaml` | Copiez le kubeconfig vers `~/.kube/config` (étape 3 ci-dessus). |
| `No route to host` dans l'application, alors que `ssh` fonctionne dans le Terminal | macOS empêche l'application d'accéder au réseau local. Activez Pitwall dans Réglages Système › Confidentialité et sécurité › Réseau local. |
| `No runner scale sets … is Actions Runner Controller installed?` | Installez ARC et un scale set, ou pointez la cible vers le bon cluster. |
| Une cible fonctionne mais n'affiche aucun job | Le label du runner doit correspondre au `runs-on` de vos workflows, et `gh` doit avoir accès à ces dépôts. |
| Pas de CPU ni de mémoire sur les nœuds | metrics-server ne tourne pas ; tout le reste fonctionne quand même. |

## Travailler sur Pitwall

```bash
npm test          # lint, vérification des types, build de la page, puis les tests JavaScript et Rust
npm run lint      # formatage, ordre des imports et règles de lint (Biome), sans rien modifier
npm run format    # la même chose, en corrigeant ce qui peut l'être
```

La CI lance `npm test` à chaque push. Un commit a reformaté tous les fichiers ; pour que
`git blame` continue de pointer vers le changement qui a écrit chaque ligne, dites à git de
l'ignorer :

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

[CONTRIBUTING.md](CONTRIBUTING.md) contient les règles de base et la procédure de publication.

<details>
<summary><b>Où se trouve chaque chose</b></summary>

<br>

- `src/` — la logique, en JavaScript simple avec des tests : `poller.js` (partagé par les deux versions),
  `model.js` (stands, ETA, frise, métriques), `insights.js`, `history.js` (historique stocké),
  `health.js` (les signes vitaux des hôtes dans le temps), `reasons.js` (pourquoi un job a échoué), `whatif.js`,
  `actions.js`, `log.js`, `livelog.js`, `config.js` (format et validation des cibles), `format.js`
- `src/ui/` — l'interface (écrans Now, Pull requests, Insights et Settings), en React
  et TypeScript avec des composants shadcn/ui (`src/components/ui/`) et Tailwind. `app.tsx`
  est la coquille, chaque partie d'écran a son propre fichier, et `panel.tsx` est le panneau de la barre des menus.
  `store.ts` est l'état et tout ce qui le modifie, avec ses parties dans `store/`
  (`state`, `source`, `view`, `actions`, `chrome`, `notify`, `updates`) ; `logic.ts` est la
  porte typée vers `src/*.js`, et `tauri.ts` le pont typé vers le côté Rust. Vite
  le compile dans `dist/`
- `pi-snapshot.sh` — ce qui s'exécute sur une cible via SSH ; utilisé par les deux versions
- `pi-livelog.sh` — lit le log d'un job en cours depuis son pod runner, pour les logs en direct
- `src/demo.js` — les données fictives derrière `npm run demo` (et `PITWALL_DEMO=1` pour l'application)
- `runner-setup/` — scripts côté runners : Actions Runner Controller sur k3s
- `.github/workflows/` — `ci.yml` (tests et un build à chaque push) et `release.yml`
  (poussez un tag `v*` pour compiler les applications et préparer un brouillon de release)
- `assets/logo.svg` — la source du logo ; les icônes de l'application et `src/icon.png` en sont exportés
- `src-tauri/` — l'application de bureau. Rust n'expose que des commandes restreintes et revérifie
  chaque hôte et chaque nom avant de lancer `ssh` ; la page appelle GitHub directement. `src/main.rs`
  est le câblage, et les commandes sont regroupées par fichier : `ssh.rs` (`pi_snapshot`, `live_log`),
  `github.rs` (`gh_token`, `job_log`), `config.rs` (`load_config`, `save_config`),
  `records.rs` (`log_load`, `log_append`, `log_save`), `tray.rs` (`update_tray`,
  `open_main`, le panneau de la barre des menus) et `updates.rs` (`check_update`, `install_update`)
- `server.js` — la version navigateur : exécute le même poller, sert `dist/`, et enregistre
  les cibles et exécute les actions via `/api/config` et `/api/action` (acceptées uniquement
  depuis cette page)

</details>

## Licence

Apache License 2.0. Voir [LICENSE](LICENSE) et [NOTICE](NOTICE).
