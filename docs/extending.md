# Extending Pitwall

Pitwall has two ways to grow without forking it: **plugins** for the browser version, and
**sources** in the Rust core. Both are how Pitwall's own larger features plug in, and both are
open to anyone.

## Plugins (browser version)

A plugin is a JavaScript module that the server loads at start. It can add API routes and
scripts that draw into the page. Nothing loads unless you name it:

```bash
PITWALL_PLUGINS=examples/plugins/hello/index.js npm run demo
```

`PITWALL_PLUGINS` is a comma-separated list of module paths, absolute or relative to the folder
you start the server in. A plugin runs inside the server with its full rights, like anything
else you install, so load only code you trust.

### The server side

```js
export default {
  id: "hello", // lowercase letters, digits and dashes
  name: "Hello plugin",
  version: "1.0.0",
  setup(api) {
    api.route("GET", "summary", (req, res, { json, query }) => json(200, { repos: api.state().repos.length }));
    api.route("POST", "ping", async (req, res, { json, body }) => json(200, await body()));
    api.ui(new URL("./ui.js", import.meta.url));
  },
};
```

| `api.` | What it is |
| --- | --- |
| `route(method, path, handler)` | Answer `GET`, `POST`, `PUT` or `DELETE` at `/api/x/<id>/<path>`. The handler gets `(req, res, { json, body, query })`. |
| `ui(file)` | Serve a `.js`, `.mjs` or `.css` file at `/x/<id>/<name>`; the page loads it. |
| `state()`, `config()`, `history()`, `health()` | What `/api/state`, `/api/config`, `/api/history` and `/api/health` answer. |
| `demo`, `version`, `dataDir`, `id` | Whether this is the demo, Pitwall's version, the data folder, and the plugin's id. |
| `on(event, fn)` | Hear about something the page changed, after it happened (below). |

Plugin routes sit behind the same checks as Pitwall's own API: only this machine's page may
read them, and anything other than `GET` needs the page's `X-Pitwall: 1` header and its own
origin. A plugin that fails to load is listed in Settings and skipped; the dashboard still runs.

### Events

`api.on(event, fn)` runs `fn(payload)` after the page changes something, for audit logs,
alerts or syncing elsewhere. Listeners can't stop or alter the change, and one that throws is
logged and skipped.

| Event | When | Payload |
| --- | --- | --- |
| `action` | A job or run was re-run or cancelled | `{ action, repo, id }` |
| `config` | The targets were saved | `{ targets }`: their ids, no hosts |
| `repos` | A repo got runners or lost them (or that failed) | `{ op, owner, repo, label, ok, message }` or `{ …, ok: false, error }` |
| `host-runner` | This machine was registered as a runner, or one was removed (or that failed) | `{ op, ok, message }` or `{ op, ok: false, error }` |

The demo changes nothing, so it sends no events.

### The page side

A plugin script draws with plain DOM into a **slot**, so it needs neither React nor a build:

```js
window.pitwall.slot("now", (el, ctx) => {
  const draw = () => (el.textContent = `${ctx.state()?.repos.length ?? 0} repos`);
  draw();
  return ctx.subscribe(draw); // the returned function runs when the slot goes away
});
```

Slots: `header` (beside the Queue button), `now` (under the Now screen) and `settings` (under
Settings). `ctx.state()` is the page's latest data, `ctx.subscribe(fn)` runs `fn` after each
change, `ctx.api(path, init)` calls the plugin's own routes with the right header, and
`ctx.go(to)` moves to another screen (see below).

A plugin can also add **pages**: whole screens with their own place in the sidebar, under a
heading for the plugin. Keys 5 to 9 open the first five.

```js
const page = window.pitwall.page(
  { id: "report", title: "Report", group: "My plugin", icon: ["M3 3v18h18", "M7 16l4-4 4 4 5-6"] },
  (el, ctx) => {
    el.textContent = "A page of its own";
    return () => {}; // runs when you leave the page
  },
);
page.badge("3 new"); // a short note beside it in the sidebar; null hides it
```

`icon` is SVG path data on a 24-unit grid, drawn like the built-in icons. Scripts load in any
order, so `order` (a number, 100 when unset, lower first) says where a page sits among them. A page's screen is
`x:<plugin>/<id>`; it is remembered like the others, and the queue starts closed beside it.
`ctx.go(to)` takes `"now"`, `"prs"`, `"insights"`, `"replay"`, `"machine"`, `"settings"`, one of the
plugin's own page ids, or another plugin's page as `"<plugin>/<id>"`.

The desktop app has no server, so it loads no plugins.

## Sources (Rust core)

`pitwall_core::source` describes any system that runs jobs on machines as plain data: a
`Machine` with its slots, and `WorkItem`s that are queued, running or done. Anything that
implements the `Source` trait can be put on one wall with `gather`:

```rust
use pitwall_core::source::{gather, Machine, Source, WorkItem};

struct Gitlab { /* … */ }
impl Source for Gitlab {
    fn kind(&self) -> &str { "gitlab" }
    fn machines(&self) -> Vec<Machine> { /* … */ }
    fn work(&self) -> Vec<WorkItem> { /* … */ }
}

let wall = gather(&[&github_state, &gitlab]);
```

GitHub Actions on Kubernetes is the first source: with the `poll` feature, the poller's `State`
implements `Source`, with the same bays the dashboard draws. The trait has no I/O and no
dependencies beyond `serde`, so a source can live in its own crate, inside this repo or outside it.
