# Pitwall

Pitwall is a live dashboard for GitHub Actions jobs on your own Kubernetes runners
(Actions Runner Controller), built for a Raspberry Pi but works with any cluster.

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

**Desktop app (Tauri, macOS or Linux).** Also needs [Rust](https://rustup.rs).

```bash
npm install
npm run dev      # run it
npm run build    # make Pitwall.app in src-tauri/target/release/bundle/macos
```

**In a browser.** No packages to install.

```bash
npm start
```

Then open http://localhost:4377 and add a target in Settings.

## Tests

```bash
npm test
```

Runs the JavaScript tests (`test/`, Node's built-in runner, no packages) and the Rust tests.
CI runs the same on every push.

## Layout

- `src/` — the page: `app.js` (wiring), `model.js` (bays, ETAs, timeline, metrics),
  `views.js` (rendering), `insights.js` and `insights-view.js` (the Insights screen),
  `history.js` (stored history), `actions.js`, `log.js`, `settings.js` (targets panel), `config.js` (target format and
  validation), `format.js`, `styles.css`, and the shared `poller.js`
- `pi-snapshot.sh` — what runs on a target over SSH; used by both versions
- `assets/logo.svg` — the logo source; the app icons and `src/icon.png` are exported from it
- `src-tauri/` — the desktop app. Rust exposes only narrow commands (`pi_snapshot`,
  `gh_token`, `load_config`, `save_config`, `job_log`, `update_tray`) and re-checks every host before running
  `ssh`; the page calls GitHub directly
- `server.js` — the browser version: runs the same poller, serves `src/`, and saves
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
