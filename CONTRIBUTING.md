# Contributing

Thanks for looking. Pitwall is small on purpose: the logic is plain JavaScript with no
runtime packages (the browser server included), and the interface is one React page.

## Working on it

```bash
npm run demo    # the dashboard with fictional data, at http://localhost:4377
npm test        # lint, type-check, JavaScript tests (Node's runner) and Rust tests
npm run format  # fix formatting and import order (Biome); npm run lint only checks
npm run dev     # the desktop app (needs Rust; run npm install first)
```

`PITWALL_DEMO=1 npm run dev` runs the desktop app on the same fictional data.

## Where things go

- Data in, numbers out: `src/poller.js` fetches; `src/model.js`, `src/insights.js`, `src/reasons.js`, `src/whatif.js` and `src/health.js`
  compute. They are plain functions with tests in `test/`. Add a test with any change there.
- The interface is React and TypeScript in `src/ui/`, built with Vite: `app.tsx` is the
  shell and each screen part has its own file. State and side effects live outside React
  in `store/`, one file per concern (`state`, `source`, `view`, `actions`, `chrome`,
  `notify`, `updates`); screens import them through `store.ts`. Logic that needs no
  screen (like `changes.ts`) is tested in `test/` too. The plain-JavaScript logic is
  reached through `logic.ts`, where its shapes are declared, and the desktop bridge
  through `tauri.ts`. Components come from shadcn/ui (`src/components/ui/`, added with `npx shadcn add`);
  colours and radii are tokens in `src/ui/index.css`. `npm run dev:web` serves it with
  hot reload against a running `npm start`.
- The Rust side (`src-tauri/src/`) exposes a few narrow commands, grouped by file
  (`ssh.rs`, `github.rs`, `config.rs`, `records.rs`, `tray.rs`, `updates.rs`); `main.rs`
  only wires them up. Anything that ends up in a command line is validated there as well
  as in JavaScript.
- Lint findings are fixed in code. Where a rule is wrong for one line, suppress that line
  with the reason beside it, not the rule.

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
