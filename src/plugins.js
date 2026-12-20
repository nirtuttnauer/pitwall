// @ts-check
// Plugins for the browser version: code that adds routes and screens without forking Pitwall.
//
// Nothing loads unless you name it: PITWALL_PLUGINS is a comma-separated list of module paths
// (absolute, or relative to the folder you start the server in). A plugin is trusted code that
// runs inside the server, like anything else you install.
//
// A plugin module's default export:
//
//   export default {
//     id: "savings",                 // lowercase letters, digits and dashes
//     name: "Savings report",        // shown in Settings
//     async setup(api) {
//       api.route("GET", "summary", (req, res, { json }) => json(200, { minutes: 41_000 }));
//       api.ui(new URL("./savings-ui.js", import.meta.url));   // a script the page loads
//     },
//   };
//
// Its routes answer at /api/x/<id>/<path>, behind the same checks as Pitwall's own API: only this
// machine's page may read them, and only the page itself may call one that changes something.
// Its scripts are served at /x/<id>/<file name> and the page loads them as modules; they reach
// the page through window.pitwall (src/ui/plugins.ts).

import { readFile } from "node:fs/promises";
import { basename, extname, isAbsolute, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * A plugin's route.
 * @typedef {{ method: string, subpath: string, handler: (req: any, res: any, ctx: any) => unknown }} Route
 */

/**
 * A loaded plugin.
 * @typedef {Object} Plugin
 * @property {string} id
 * @property {string} name
 * @property {string | null} version
 * @property {Route[]} routes
 * @property {Map<string, string>} files
 * @property {{ event: string, fn: (payload: any) => unknown }[]} listeners
 */

/**
 * A plugin module's default export.
 * @typedef {Object} PluginDef
 * @property {string} [id]
 * @property {string} [name]
 * @property {string | null} [version]
 * @property {(api: any) => unknown | Promise<unknown>} setup
 */

/**
 * What plugins may read from the host.
 * @typedef {Object} Host
 * @property {string} version
 * @property {boolean} demo
 * @property {string} dataDir
 * @property {() => unknown} state
 * @property {() => unknown} config
 * @property {() => unknown} history
 * @property {() => unknown} health
 */

/**
 * What a plugin's setup gets.
 * @typedef {Object} PluginApi
 * @property {string} id
 * @property {string | null} version
 * @property {boolean} demo
 * @property {string} dataDir
 * @property {() => unknown} state
 * @property {() => unknown} config
 * @property {() => unknown} history
 * @property {() => unknown} health
 * @property {(method: string, subpath: string, handler: Route["handler"]) => void} route
 * @property {(event: string, fn: (payload: any) => unknown) => void} on
 * @property {(file: string | URL) => void} ui
 */

/**
 * What the server asks of the loaded plugins.
 * @typedef {Object} Registry
 * @property {() => { plugins: { id: string, name: string, version: string | null, scripts: string[], styles: string[] }[], errors: string[] }} list
 * @property {(method: string, path: string) => Route | null} route
 * @property {(path: string) => Promise<{ body: Buffer, type: string } | null>} file
 * @property {(event: string, payload: unknown, opts?: { log?: (m: string) => void }) => void} emit
 * @property {number} size
 */

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SUBPATH = /^[\w-]+(\/[\w-]+)*$/;
const FILE = /^[\w-][\w.-]*\.(js|mjs|css)$/;
const METHODS = new Set(["GET", "POST", "PUT", "DELETE"]);
/**
 * What a plugin can hear about with api.on(event, fn), after it has happened:
 *   action   a job or run was re-run or cancelled: { action, repo, id }
 *   config   the targets were saved: { targets } (their ids; no hosts)
 *   repos        a repo got runners or lost them: { op, owner, repo, label, ok, message | error }
 *   host-runner  this machine registered or removed a runner: { op, ok, message | error }
 */
const EVENTS = ["action", "config", "repos", "host-runner"];

/** The module paths named in PITWALL_PLUGINS, resolved against `cwd`. @param {string | undefined} [env] @param {string} [cwd] @returns {string[]} */
export function pluginSpecs(env = process.env.PITWALL_PLUGINS, cwd = process.cwd()) {
  return String(env ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (isAbsolute(s) ? s : resolve(cwd, s)));
}

/**
 * Load and set up each plugin. One that fails to load is reported and skipped, so a broken
 * plugin never stops the dashboard. `host` is what plugins may read:
 * { version, demo, dataDir, state(), config(), history(), health() }.
 * @param {string[]} specs
 * @param {Host} host
 * @param {{ log?: (message: string) => void }} [opts]
 * @returns {Promise<Registry>}
 */
export async function loadPlugins(specs, host, { log = console.error } = {}) {
  /** @type {Plugin[]} */
  const plugins = [];
  /** @type {string[]} */
  const errors = [];
  for (const spec of specs) {
    try {
      const mod = await import(pathToFileURL(spec).href);
      /** @type {PluginDef} */
      const def = mod.default ?? mod;
      if (!def || typeof def.setup !== "function") throw new Error("its default export has no setup(api)");
      if (!ID.test(def.id ?? "")) throw new Error(`"${def.id}" is not a valid id (lowercase letters, digits, dashes)`);
      if (plugins.some((p) => p.id === def.id)) throw new Error(`a plugin with id "${def.id}" is already loaded`);
      /** @type {Plugin} */
      const plugin = {
        id: def.id ?? "",
        name: String(def.name ?? def.id),
        version: def.version ?? null,
        routes: [],
        files: new Map(),
        listeners: [],
      };
      await def.setup(pluginApi(plugin, host));
      plugins.push(plugin);
    } catch (e) {
      const message = `Plugin ${spec}: ${/** @type {any} */ (e)?.message ?? e}`;
      errors.push(message);
      log(message);
    }
  }
  return createRegistry(plugins, errors);
}

/**
 * The api a plugin's setup gets: read the host, add routes, listen, serve a script.
 * @param {Plugin} plugin
 * @param {Host} host
 * @returns {PluginApi}
 */
function pluginApi(plugin, host) {
  return Object.freeze({
    id: plugin.id,
    version: host.version,
    demo: host.demo,
    dataDir: host.dataDir,
    state: () => host.state(),
    config: () => host.config(),
    history: () => host.history(),
    health: () => host.health(),
    /** Answer `method` requests at /api/x/<id>/<subpath>. */
    route(method, subpath, handler) {
      const m = String(method).toUpperCase();
      if (!METHODS.has(m)) throw new Error(`route: unsupported method ${method}`);
      if (!SUBPATH.test(subpath)) throw new Error(`route: "${subpath}" is not a plain path`);
      if (typeof handler !== "function") throw new Error("route: handler must be a function");
      plugin.routes.push({ method: m, subpath, handler });
    },
    /** Hear about something the page changed, after it happened. See EVENTS. */
    on(event, fn) {
      if (!EVENTS.includes(event)) throw new Error(`on: unknown event "${event}" (${EVENTS.join(", ")})`);
      if (typeof fn !== "function") throw new Error("on: the listener must be a function");
      plugin.listeners.push({ event, fn });
    },
    /** Serve a script (or stylesheet) the page loads. Takes a path or a file: URL. */
    ui(file) {
      const path = file instanceof URL || String(file).startsWith("file:") ? fileURLToPath(file) : String(file);
      const name = basename(path);
      if (!FILE.test(name)) throw new Error(`ui: "${name}" must be a .js, .mjs or .css file with a plain name`);
      plugin.files.set(name, path);
    },
  });
}

/**
 * What the server asks of the loaded plugins.
 * @param {Plugin[]} plugins
 * @param {string[]} [errors]
 * @returns {Registry}
 */
function createRegistry(plugins, errors = []) {
  const byId = new Map(plugins.map((p) => /** @type {[string, Plugin]} */ ([p.id, p])));
  return {
    /** For /api/plugins: what is loaded, and what the page should load. */
    list: () => ({
      plugins: plugins.map((p) => ({
        id: p.id,
        name: p.name,
        version: p.version,
        scripts: [...p.files.keys()].filter((n) => extname(n) !== ".css").map((n) => `/x/${p.id}/${n}`),
        styles: [...p.files.keys()].filter((n) => extname(n) === ".css").map((n) => `/x/${p.id}/${n}`),
      })),
      errors,
    }),
    /** The route a request under /api/x/ goes to, or null. */
    route(method, path) {
      const m = path.match(/^\/api\/x\/([a-z0-9-]+)\/(.+)$/);
      const p = m && byId.get(m[1]);
      const sub = m?.[2] ?? "";
      return p?.routes.find((r) => r.method === method && r.subpath === sub) ?? null;
    },
    /** A plugin's file for /x/<id>/<name>, or null. */
    async file(path) {
      const m = path.match(/^\/x\/([a-z0-9-]+)\/([^/]+)$/);
      const file = m && byId.get(m[1])?.files.get(m[2]);
      if (!file) return null;
      return {
        body: await readFile(file),
        type: extname(file) === ".css" ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8",
      };
    },
    /**
     * Tell every listener about an event. A listener that throws or rejects is logged and
     * skipped; it never holds up or breaks the request that caused the event.
     */
    emit(event, payload, { log = console.error } = {}) {
      for (const p of plugins)
        for (const l of p.listeners ?? [])
          if (l.event === event)
            try {
              Promise.resolve(l.fn(payload)).catch((e) =>
                log(`Plugin ${p.id}: ${event} listener: ${/** @type {any} */ (e)?.message ?? e}`),
              );
            } catch (e) {
              log(`Plugin ${p.id}: ${event} listener: ${/** @type {any} */ (e)?.message ?? e}`);
            }
    },
    size: plugins.length,
  };
}
