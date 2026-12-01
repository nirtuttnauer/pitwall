# Pitwall

Pitwall is a live dashboard for GitHub Actions jobs on your own Kubernetes runners
(Actions Runner Controller), built for a Raspberry Pi but works with any cluster.

![Pitwall showing two nodes, three running jobs and their progress](docs/now.jpg)

## Try it in a minute

No cluster needed: this opens the dashboard with fictional data.

```bash
git clone https://github.com/nirtuttnauer/pitwall && cd pitwall
npm run demo
```

Then open http://localhost:4377. With a cluster, the three steps are:

1. Check the [prerequisites](#before-you-start) (runner controller, SSH, kubeconfig, `gh`).
2. Run `npm start` (browser) or install the desktop app from
   [Releases](https://github.com/nirtuttnauer/pitwall/releases).
3. Add your cluster in **Settings**: its SSH host and your `runs-on` label.

No runners yet? [`runner-setup/`](runner-setup/) has the scripts for a k3s cluster.

## What you get

- **Runners** — each target's nodes with their CPU, memory, load and temperature, and
  each node's bays: the job in it, its current step, and time left from that job's
  typical run. Bays per node are sized from the node's CPU and the runner pod's request.
- **Queue** — a side rail (press `Q`) with each waiting job and an estimated start,
  grouped by target.
- **Activity** — a 6h/24h timeline of what ran in each bay, with pass rate, wait and
  run times, and how busy the bays were. Hover a bar for details.
- **Repos** — recent jobs per repo; failed jobs name the step that failed.
- **Insights** — a second screen from stored history (90 days): pass rate, wait and run
  time day by day, flaky jobs (failed and passed on the same commit), slowest steps,
  when jobs wait, and the CPU and memory each job uses.
- **Actions** — re-run a failed or cancelled job, cancel a run (two clicks), and read a
  failed job's log from where it went wrong, without opening GitHub.

![The Insights screen: trends, flaky jobs and slowest steps](docs/insights.jpg)

The desktop app also notifies you when a job it watched finishes, shows the queue on its
Dock badge, and lives in the menu bar (running · queued) after you close its window.

## Before you start

On each cluster you want to watch:

1. **Actions Runner Controller** with at least one runner scale set
   ([GitHub's guide](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners-with-actions-runner-controller/quickstart-for-actions-runner-controller)).
   Pitwall reads which repos the scale sets serve, so there's nothing to list by hand.
2. **SSH without a password prompt** from your Mac to the cluster's control-plane host,
   using a key (Pitwall connects with `BatchMode`, so it can't answer prompts). Check with
   `ssh -o BatchMode=yes my-pi kubectl get nodes`.
3. **A kubeconfig that SSH user can read.** Pitwall uses `$KUBECONFIG`, else `~/.kube/config`,
   else k3s's `/etc/rancher/k3s/k3s.yaml`. k3s makes that file root-only, so copy it:

   ```bash
   mkdir -p ~/.kube && sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config && sudo chown $USER ~/.kube/config && chmod 600 ~/.kube/config
   ```

   Pitwall only reads (`kubectl get`), so a read-only kubeconfig is enough.
4. *(Optional)* **metrics-server** for live CPU and memory per node. k3s includes it.

On your Mac: Node 18+ and the [GitHub CLI](https://cli.github.com) logged in
(`gh auth login`) with access to the repos' Actions.

## Targets

A target is one cluster, reached over SSH. Add, edit and switch targets off in
**Settings** (the gear, or `⌘,`):

| Field         | Meaning                                                                 |
| ------------- | ----------------------------------------------------------------------- |
| Name          | What the dashboard calls it                                             |
| SSH hosts     | Aliases from `~/.ssh/config` or host names, tried in order (say, LAN first, then Tailscale). Use the control-plane host |
| Runner label  | The `runs-on` label your workflows use for these runners                |
| Bays per node | Leave on auto, or set a fixed number                                    |

More machines in the same cluster show up on their own as more nodes. A separate
cluster is another target.

The desktop app keeps targets in `~/Library/Application Support/dev.pitwall.desktop/config.json`;
the browser version in `config.json` next to `server.js` (git-ignored). History is kept
beside it as `history.jsonl`.

## Run

**Desktop app, downloaded.** Get it from
[Releases](https://github.com/nirtuttnauer/pitwall/releases). It updates itself from there
(you click to install). The macOS build isn't notarized by Apple, so the first time,
right-click the app and choose **Open**, or run `xattr -dr com.apple.quarantine /Applications/Pitwall.app`.

**Desktop app, from source (macOS or Linux).** Also needs [Rust](https://rustup.rs).

```bash
npm install
npm run dev      # run it
npm run build    # make Pitwall.app in src-tauri/target/release/bundle/macos
```

**In a browser.** `npm install` once, then:

```bash
npm start
```

Then open http://localhost:4377 and add a target in Settings.

**One history for both.** The browser version and the desktop app each keep their own
history unless told otherwise. To share the app's files, start the server with
`PITWALL_DATA="$HOME/Library/Application Support/dev.pitwall.desktop" npm start`.
Run only one of the two at a time against the same folder.

## Tests

```bash
npm test
```

Lints, type-checks and builds the page, then runs the JavaScript tests (`test/`, Node's
built-in runner) and the Rust tests. CI runs the same on every push.

```bash
npm run lint      # formatting, import order and lint rules (Biome), without changing anything
npm run format    # the same, fixing what it can
```

One commit reformatted every file. To keep `git blame` pointing at the change that wrote
each line, tell git to skip it:

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

## Layout

- `src/` — the logic, in plain JavaScript with tests: `poller.js` (shared by both versions),
  `model.js` (bays, ETAs, timeline, metrics), `insights.js`, `history.js` (stored history),
  `health.js` (the hosts' vitals over time), `reasons.js` (why a job failed), `whatif.js`,
  `actions.js`, `log.js`, `livelog.js`, `config.js` (target format and validation), `format.js`
- `src/ui/` — the interface (Now, Pull requests, Insights and Settings screens), in React
  and TypeScript with shadcn/ui components (`src/components/ui/`) and Tailwind. `app.tsx`
  is the shell, each screen part has its own file, and `panel.tsx` is the menu bar panel.
  `store.ts` is the state and everything that changes it, with its parts in `store/`
  (`state`, `source`, `view`, `actions`, `chrome`, `notify`, `updates`); `logic.ts` is the
  typed doorway to `src/*.js`, and `tauri.ts` the typed bridge to the Rust side. Vite
  builds it into `dist/`
- `pi-snapshot.sh` — what runs on a target over SSH; used by both versions
- `pi-livelog.sh` — reads a running job's log from its runner pod, for live logs
- `src/demo.js` — the fictional data behind `npm run demo` (and `PITWALL_DEMO=1` for the app)
- `runner-setup/` — scripts for the runner side: Actions Runner Controller on k3s
- `.github/workflows/` — `ci.yml` (tests and a build on every push) and `release.yml`
  (push a `v*` tag to build the apps and draft a release)
- `assets/logo.svg` — the logo source; the app icons and `src/icon.png` are exported from it
- `src-tauri/` — the desktop app. Rust exposes only narrow commands and re-checks every
  host and name before running `ssh`; the page calls GitHub directly. `src/main.rs` is the
  wiring, and the commands are grouped by file: `ssh.rs` (`pi_snapshot`, `live_log`),
  `github.rs` (`gh_token`, `job_log`), `config.rs` (`load_config`, `save_config`),
  `records.rs` (`log_load`, `log_append`, `log_save`), `tray.rs` (`update_tray`,
  `open_main`, the menu bar panel) and `updates.rs` (`check_update`, `install_update`)
- `server.js` — the browser version: runs the same poller, serves `dist/`, and saves
  targets and runs actions through `/api/config` and `/api/action` (accepted only from
  this page)

## Troubleshooting

The dashboard shows each target's error under its name. Common ones:

| Error | Fix |
| ----- | --- |
| `Permission denied (publickey)` or `Host key verification failed` | Run `ssh my-pi` once by hand to accept the host key and check your key is loaded (`ssh-add -l`). |
| `… can't read /etc/rancher/k3s/k3s.yaml` | Copy the kubeconfig to `~/.kube/config` (step 3 above). |
| `No runner scale sets … is Actions Runner Controller installed?` | Install ARC and a scale set, or point the target at the right cluster. |
| A target works but shows no jobs | The runner label must match your workflows' `runs-on`, and `gh` needs access to those repos. |
| No CPU or memory on nodes | metrics-server isn't running; everything else still works. |

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
