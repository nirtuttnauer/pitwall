# Pi CI

A local dashboard for the GitHub Actions jobs that run on the Raspberry Pi's
runners (Actions Runner Controller on k3s, label `pi-k3s`).

- **Bays** — the Pi's two runner slots side by side: the job in each, its current
  step, and time left based on that job's typical run.
- **Queue** — a side rail (press `Q`) with each waiting job and an estimated start.
- **Activity** — a 6h/24h timeline of what ran in each bay, with pass rate, wait and
  run times, and how busy the bays were. Hover a bar for details.
- **Repos** — recent Pi jobs per repo; failed jobs name the step that failed.
- **Pi vitals** — load, temperature and memory in the header.

The desktop app also notifies you when a job it watched finishes, and shows the
queue on its Dock badge.

## Run

Both versions need a logged-in `gh` CLI and SSH access to the Pi
(`my-pi-local`, falling back to `my-pi` over Tailscale).

**Desktop app (Tauri).** Needs Rust and Node. The window title shows what's
running and queued, and the Dock badge counts queued jobs.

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
  `views.js` (rendering), `format.js`, `styles.css`, and the shared `poller.js`
- `pi-snapshot.sh` — what runs on the Pi over SSH; used by both versions
- `src-tauri/` — the desktop app; Rust exposes only two fixed commands
  (`pi_snapshot` over SSH, `gh_token`) plus notifications; the page calls GitHub directly
- `server.js` — the browser version: runs the same poller and serves `src/`

## Settings (environment variables)

`PI_HOSTS` works for both versions; the rest are for the browser version.

| Variable       | Default                 | Meaning                                  |
| -------------- | ----------------------- | ---------------------------------------- |
| `PORT`         | `4377`                  | Port to serve on                         |
| `PI_HOSTS`     | `my-pi-local,my-pi` | SSH hosts to try, in order               |
| `RUNNER_LABEL` | `pi-k3s`                | Only jobs with this label are shown      |
| `PI_SLOTS`     | `3`                     | How many jobs the Pi can run at once     |
