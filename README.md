# Pi CI

A local dashboard for the GitHub Actions jobs that run on the Raspberry Pi's
runners (Actions Runner Controller on k3s, label `pi-k3s`).

It shows what the Pi is running right now, the queue with wait times, metrics
for the last 24 hours (pass rate, typical and slowest-10% wait, typical run,
how busy the Pi was), and per-repo history.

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

- `src/` — the page (`index.html`, `app.js`) and the shared poller (`poller.js`)
- `src-tauri/` — the desktop app; Rust exposes only two fixed commands
  (`pi_snapshot` over SSH, `gh_token`), and the page calls GitHub directly
- `server.js` — the browser version: runs the same poller and serves `src/`

## Settings (environment variables)

`PI_HOSTS` works for both versions; the rest are for the browser version.

| Variable       | Default                 | Meaning                                  |
| -------------- | ----------------------- | ---------------------------------------- |
| `PORT`         | `4377`                  | Port to serve on                         |
| `PI_HOSTS`     | `my-pi-local,my-pi` | SSH hosts to try, in order               |
| `RUNNER_LABEL` | `pi-k3s`                | Only jobs with this label are shown      |
| `PI_SLOTS`     | `2`                     | How many jobs the Pi can run at once     |
