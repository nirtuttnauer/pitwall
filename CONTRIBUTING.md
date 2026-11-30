# Contributing

Thanks for looking. Pitwall is small on purpose: no framework, no bundler, and no runtime
packages in the page or the browser server.

## Working on it

```bash
npm run demo    # the dashboard with fictional data, at http://localhost:4377
npm test        # JavaScript tests (Node's runner) and Rust tests
npm run dev     # the desktop app (needs Rust; run npm install first)
```

`PITWALL_DEMO=1 npm run dev` runs the desktop app on the same fictional data.

## Where things go

- Data in, numbers out: `src/poller.js` fetches, `src/model.js` and `src/insights.js`
  compute. They are plain functions with tests in `test/`. Add a test with any change there.
- Rendering: `src/views.js` and `src/insights-view.js` return HTML strings; `src/app.js`
  wires events. Escape anything that came from GitHub or the cluster with `esc()`.
- The Rust side (`src-tauri/src/main.rs`) exposes a few narrow commands. Anything that
  ends up in a command line is validated there as well as in JavaScript.

## Ground rules

- One idea per screen: **Now** is about what is running; **Insights** is about trends.
- State is never shown by color alone.
- Nothing personal in the repo: host names, addresses and repo names live in
  `config.json` and `history.jsonl`, which git ignores. Use the demo data for screenshots.
- Charts follow one rule set: a single series color, one scale per chart, values available
  as text.

## Releasing

Bump the version in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`,
then push a `v*` tag. The release workflow builds the apps and drafts a GitHub Release.
