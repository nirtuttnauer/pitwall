# Pi CI

A local dashboard for the GitHub Actions jobs that run on the Raspberry Pi's
runners (Actions Runner Controller on k3s, label `pi-k3s`).

It shows what the Pi is running right now, the queue with wait times, metrics
for the last 24 hours (pass rate, typical and slowest-10% wait, typical run,
how busy the Pi was), and per-repo history.

## Run

```bash
node server.js
```

Then open http://localhost:4377.

Needs Node 18+, a logged-in `gh` CLI, and SSH access to the Pi
(`my-pi-local`, falling back to `my-pi` over Tailscale). No npm packages.

## Settings (environment variables)

| Variable       | Default                 | Meaning                                  |
| -------------- | ----------------------- | ---------------------------------------- |
| `PORT`         | `4377`                  | Port to serve on                         |
| `PI_HOSTS`     | `my-pi-local,my-pi` | SSH hosts to try, in order               |
| `RUNNER_LABEL` | `pi-k3s`                | Only jobs with this label are shown      |
| `PI_SLOTS`     | `2`                     | How many jobs the Pi can run at once     |
