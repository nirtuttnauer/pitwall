# Replay exports: one HTML file

A day of Replay can leave the dashboard as one HTML file: no server, no assets, no network.
Open it from disk, mail it, or keep it with an incident's notes. The browser version of Pitwall
(`node server.js`, the Docker image or the Helm chart) serves it at
`GET /api/replay/export?day=<epoch ms>`.

```bash
# the day's local midnight, in epoch milliseconds
DAY=$(node -e 'console.log(new Date(2026, 11, 10).getTime())')
curl -OJ "http://localhost:4377/api/replay/export?day=$DAY"
```

`-OJ` keeps the name the server gives it: `pitwall-replay-YYYY-MM-DD.html`, sent as an
attachment (`Content-Disposition: attachment`, `text/html; charset=utf-8`).

The page is built from the server's history and the targets it knows now. It carries every
frame of the day (one a minute), the summary (jobs, failures, the peak queue), each target's
bays and waiting queue as HTML, and a small vanilla-JS viewer with play/pause, a scrubber and a
speed control. There are no external URLs, so it works offline. The data is embedded as JSON
with every `<` escaped, and the viewer builds its DOM with `textContent`, so a job name can't
become markup.

`day` must be a finite number of milliseconds; anything else is a `400` with an error saying
so. Like the rest of the API, the route answers only this machine's own page by default (and
the names in `PITWALL_HOSTS`).
