# Pi CI

A dashboard for GitHub Actions jobs running on your own Kubernetes runners
(Actions Runner Controller), built for a Raspberry Pi but works with any cluster.

- **Runners** — each target's nodes with their CPU, memory, load and temperature, and
  each node's bays: the job in it, its current step, and time left from that job's
  typical run. Bays per node are sized from the node's CPU and the runner pod's request.
- **Queue** — a side rail (press `Q`) with each waiting job and an estimated start,
  grouped by target.
- **Activity** — a 6h/24h timeline of what ran in each bay, with pass rate, wait and
  run times, and how busy the bays were. Hover a bar for details.
- **Repos** — recent jobs per repo; failed jobs name the step that failed.

The desktop app also notifies you when a job it watched finishes, and shows the queue
on its Dock badge.

## Targets

A target is one cluster, reached over SSH. Add, edit and switch targets off in
**Settings** (the gear, or `⌘,`):

| Field         | Meaning                                                                 |
| ------------- | ----------------------------------------------------------------------- |
| Name          | What the dashboard calls it                                             |
| SSH hosts     | Aliases from `~/.ssh/config` or host names, tried in order. Use the control-plane host; it must have `kubectl` (k3s's kubeconfig is used by default) |
| Runner label  | The `runs-on` label your workflows use for these runners                |
| Bays per node | Leave on auto, or set a fixed number                                    |

More machines in the same cluster show up on their own as more nodes. A separate
cluster is another target.

The desktop app keeps targets in `~/Library/Application Support/com.tuttnauer.pi-ci/config.json`;
the browser version in `config.json` next to `server.js` (git-ignored).

## Run

Both versions need a logged-in `gh` CLI and SSH access to each target.

**Desktop app (Tauri).** Needs Rust and Node.

```bash
npm install
npm run dev      # run it
npm run build    # make Pi CI.app in src-tauri/target/release/bundle/macos
```

**In a browser.** Needs only Node 18+, no packages.

```bash
npm start
```

Then open http://localhost:4377.

## Layout

- `src/` — the page: `app.js` (wiring), `model.js` (bays, ETAs, timeline, metrics),
  `views.js` (rendering), `settings.js` (targets panel), `config.js` (target format and
  validation), `format.js`, `styles.css`, and the shared `poller.js`
- `pi-snapshot.sh` — what runs on a target over SSH; used by both versions
- `src-tauri/` — the desktop app. Rust exposes only narrow commands (`pi_snapshot`,
  `gh_token`, `load_config`, `save_config`) and re-checks every host before running
  `ssh`; the page calls GitHub directly
- `server.js` — the browser version: runs the same poller, serves `src/`, and saves
  targets through `/api/config` (accepted only from this page)
