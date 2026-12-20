// @ts-check
// "This machine as a runner" for the browser version: registering, running and removing the
// official GitHub Actions runner on the machine server.js runs on. Node only (the page never
// imports it); the desktop app and the CLI do the same in Rust (crates/core/src/hostrunner.rs).
//
// Everything it touches lives in one folder per runner under ~/.pitwall/runners (or
// $PITWALL_RUNNERS), with runners.json listing them, so the desktop app, the CLI and this server
// see the same runners. The steps for one runner:
//   1. ask GitHub for a registration token (the same login Pitwall uses: `gh auth token`)
//   2. download the runner for this OS and CPU from actions/runner's releases, and check its SHA-256
//   3. unpack it and run config.sh with the name and labels
//   4. run it as a service: launchd on macOS (svc.sh), a systemd user unit on Linux, or a process
//      Pitwall starts again when it starts, where neither is there (Windows, containers)
// Removing stops the service, unregisters it with a removal token, and deletes the folder.

import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  checkRequest,
  configArgs,
  cpuBusy,
  cpuTimes,
  defaultName,
  exposure,
  instances,
  isRunnerName,
  parseRecords,
  pickAsset,
  pickGroup,
  RUNNER_REPO,
  runnerPlatform,
  systemdUnit,
  unitName,
} from "./hostrunner.js";

/**
 * One runner registered here (runners.json).
 * @typedef {Object} Rec
 * @property {string} name
 * @property {string} url
 * @property {string} dir
 * @property {string} label
 * @property {string} service
 * @property {string[]} [labels]
 * @property {string[]} [watch]
 * @property {string} [repo]
 * @property {string} [org]
 * @property {string | null} [group]
 * @property {string | null} [platform]
 * @property {string} [version]
 * @property {number} [at]
 * @property {number} [pid]
 */

/**
 * The machine this runs on (server.js passes Node's os).
 * @typedef {Object} Os
 * @property {string} platform
 * @property {string} arch
 * @property {() => string} hostname
 * @property {() => string} homedir
 * @property {() => { times?: { user?: number, nice?: number, sys?: number, irq?: number, idle?: number } }[]} cpus
 * @property {() => number} totalmem
 * @property {() => number} freemem
 * @property {number} [uid]
 */

/**
 * What createHostRunners is given.
 * @typedef {Object} Deps
 * @property {Os} os
 * @property {Record<string, string | undefined>} [env]
 * @property {() => Promise<string>} ghToken
 * @property {typeof fetch} [fetch]
 * @property {(file: string, args: string[], opts: { cwd?: string, env?: Record<string, string | undefined> }) => Promise<{ stdout?: string }>} exec
 * @property {(file: string, args: string[], opts: { cwd: string }) => number} spawnDetached
 * @property {(pid?: number) => boolean} alive
 * @property {(pid: number) => void} kill
 * @property {boolean} [demo]
 * @property {boolean} [inPod]
 */

/** How long one step (a download, config.sh, the service) may take before it is given up on. */
export const STEP_MS = 10 * 60_000;

/**
 * deps: { os: { platform, arch, hostname, homedir, cpus, totalmem, freemem, uid },
 *         env, ghToken, fetch, exec(file, args, { cwd, env }) -> { stdout }, spawnDetached(file, args, { cwd }) -> pid,
 *         alive(pid), kill(pid), demo, inPod }
 */
/** @param {Deps} deps */
export function createHostRunners(deps) {
  const { os, env = {}, fetch = globalThis.fetch, exec, spawnDetached, alive, kill } = deps;
  const base = env.PITWALL_RUNNERS || join(os.homedir(), ".pitwall", "runners");
  const file = join(base, "runners.json");
  const platform = runnerPlatform(os.platform, os.arch);
  const win = os.platform === "win32";
  /** @type {string | null} */
  let busy = null; // what's being done now: one change at a time
  /** @type {{ busy: number, total: number } | null} */
  let lastCpu = null;

  /** Why this machine can't take a runner from here, or null when it can. */
  function unavailable() {
    if (deps.demo) return "This is the demo: nothing is registered.";
    if (env.PITWALL_HOST_RUNNER === "0") return "Turned off here (PITWALL_HOST_RUNNER=0).";
    if (deps.inPod) return "Pitwall runs as a pod in a cluster here: give repos runners with Add repo instead.";
    if (!platform) return `GitHub publishes no runner for ${os.platform} on ${os.arch}.`;
    if (!win && os.uid === 0) return "Pitwall runs as root here, and the runner refuses to run as root.";
    return null;
  }

  async function records() {
    let text;
    try {
      text = await readFile(file, "utf8");
    } catch (e) {
      const err = /** @type {any} */ (e);
      if (err.code !== "ENOENT") console.error(`Couldn't read ${file}: ${err.message}`);
      return [];
    }
    let raw = null;
    try {
      raw = JSON.parse(text);
    } catch {}
    if (!Array.isArray(raw?.runners)) {
      // Set the damaged file aside, so the next save can't overwrite the only copy.
      const aside = `${file}.damaged-${Date.now()}`;
      await rename(file, aside).catch(() => {});
      console.error(`Couldn't read ${file}. A copy is at ${aside}; starting with no runners.`);
      return [];
    }
    return parseRecords(text);
  }
  /** @param {Rec[]} list */
  async function saveRecords(list) {
    await mkdir(base, { recursive: true });
    await writeFile(`${file}.tmp`, JSON.stringify({ runners: list }, null, 2));
    await rename(`${file}.tmp`, file);
  }

  /** @type {string | null} */
  let token = null;
  /**
   * @param {string} method
   * @param {string} path
   * @returns {Promise<any>}
   */
  async function api(method, path) {
    if (!token) token = String(await deps.ghToken()).trim();
    const res = await fetch(`https://api.github.com/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "pitwall",
      },
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 401) token = null;
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const why = body?.message ?? `HTTP ${res.status}`;
      const err = new Error(
        res.status === 403 || res.status === 404
          ? `GitHub said "${why}" for ${path}: this needs admin rights there.`
          : `GitHub said "${why}" for ${path}.`,
      );
      /** @type {any} */ (err).status = res.status;
      throw err;
    }
    return body;
  }

  /** What the settings page shows: whether it can be used here, and the runners registered. */
  async function status() {
    const reason = unavailable();
    const hostname = os.hostname();
    return {
      available: !reason,
      reason,
      platform,
      hostname,
      defaultName: defaultName(hostname),
      busy,
      // The demo has no runners: never list this machine's real ones there.
      runners: deps.demo
        ? []
        : (await records()).map((r) => ({ ...r, running: r.service === "process" ? alive(r.pid) : null })),
    };
  }

  /** Checks a request and what it would expose, without registering anything. @param {any} input */
  async function check(input) {
    const why = unavailable();
    if (why) throw new Error(why);
    const { request, errors } = checkRequest(input, os.hostname());
    if (Object.keys(errors).length) return { request, errors, reasons: [] };
    const taken = new Set((await records()).map((r) => r.name.toLowerCase()));
    const clash = instances(request).find((i) => taken.has(i.name.toLowerCase()));
    if (clash)
      return { request, errors: { name: `This machine already has a runner called ${clash.name}.` }, reasons: [] };
    /** @type {any[]} */
    let repos = [];
    /** @type {any} */
    let group = null;
    if (request.scope === "repos")
      repos = await Promise.all(
        request.repos.map(async (full) => {
          try {
            return { full, private: !!(await api("GET", `repos/${full}`)).private };
          } catch (e) {
            return { full, error: /** @type {any} */ (e).message };
          }
        }),
      );
    else {
      try {
        group = pickGroup(await api("GET", `orgs/${request.org}/actions/runner-groups?per_page=100`), request.group);
      } catch (e) {
        group = { error: /** @type {any} */ (e).message };
      }
      if (request.group && group.error && !/admin rights/.test(group.error))
        return { request, errors: { group: group.error }, reasons: [] };
    }
    return { request, errors: {}, reasons: exposure({ repos, group }) };
  }

  /**
   * @param {{ version: string, name: string, url: string, sha256: string }} asset
   * @param {string} into
   * @param {(line: string) => void} say
   * @returns {Promise<string>}
   */
  async function download(asset, into, say) {
    say(`Downloading the runner ${asset.version} for ${platform}…`);
    const res = await fetch(asset.url, {
      redirect: "follow",
      headers: { "User-Agent": "pitwall" },
      signal: AbortSignal.timeout(STEP_MS),
    });
    if (!res.ok || !res.body) throw new Error(`The runner's download failed (HTTP ${res.status}).`);
    const path = join(into, asset.name);
    const hash = createHash("sha256");
    const source = Readable.fromWeb(/** @type {any} */ (res.body));
    source.on("data", (chunk) => hash.update(chunk));
    await pipeline(source, createWriteStream(path));
    const got = hash.digest("hex");
    if (got !== asset.sha256) {
      await rm(path, { force: true });
      throw new Error(
        `The runner's download doesn't match its published checksum (got ${got.slice(0, 12)}…). Nothing was installed.`,
      );
    }
    say("Checksum matches the one GitHub publishes.");
    return path;
  }

  /**
   * @param {string} dir
   * @param {string} script
   * @param {string[]} args
   * @returns {Promise<{ stdout?: string }>}
   */
  const sh = (dir, script, args) =>
    win
      ? exec("cmd.exe", ["/d", "/s", "/c", `${script}.cmd`, ...args], { cwd: dir, env: runnerEnv() })
      : exec(join(dir, `${script}.sh`), args, { cwd: dir, env: runnerEnv() });
  // The runner refuses to run as root unless told; never tell it.
  /** @returns {Record<string, string | undefined>} */
  const runnerEnv = () => Object.fromEntries(Object.entries(env).filter(([k]) => k !== "RUNNER_ALLOW_RUNASROOT"));

  /** Runs the runner in the background, and returns { service, pid? }. */
  /**
   * @param {string} name
   * @param {string} dir
   * @param {(line: string) => void} say
   * @returns {Promise<{ service: string, pid?: number }>}
   */
  async function startService(name, dir, say) {
    if (os.platform === "darwin") {
      await exec(join(dir, "svc.sh"), ["install"], { cwd: dir, env: runnerEnv() });
      await exec(join(dir, "svc.sh"), ["start"], { cwd: dir, env: runnerEnv() });
      say("Running as a launchd service: it starts again when you log in.");
      return { service: "launchd" };
    }
    if (os.platform === "linux") {
      const units = join(env.XDG_CONFIG_HOME || join(os.homedir(), ".config"), "systemd", "user");
      try {
        await mkdir(units, { recursive: true });
        await writeFile(join(units, unitName(name)), systemdUnit(dir, name));
        await exec("systemctl", ["--user", "daemon-reload"], {});
        await exec("systemctl", ["--user", "enable", "--now", unitName(name)], {});
        say(`Running as the systemd user service ${unitName(name)}.`);
        return { service: "systemd" };
      } catch {
        await rm(join(units, unitName(name)), { force: true });
        say("No systemd user session here, so Pitwall runs it and starts it again whenever Pitwall starts.");
      }
    }
    const pid = win
      ? spawnDetached("cmd.exe", ["/d", "/s", "/c", "run.cmd"], { cwd: dir })
      : spawnDetached(join(dir, "run.sh"), [], { cwd: dir });
    if (win) say("Running in the background: Pitwall starts it again whenever Pitwall starts.");
    return { service: "process", pid };
  }

  /** @param {Rec} r @param {(line: string) => void} say */
  async function stopService(r, say) {
    try {
      if (r.service === "launchd") {
        await exec(join(r.dir, "svc.sh"), ["stop"], { cwd: r.dir, env: runnerEnv() }).catch(() => {});
        await exec(join(r.dir, "svc.sh"), ["uninstall"], { cwd: r.dir, env: runnerEnv() });
      } else if (r.service === "systemd") {
        const units = join(env.XDG_CONFIG_HOME || join(os.homedir(), ".config"), "systemd", "user");
        await exec("systemctl", ["--user", "disable", "--now", unitName(r.name)], {}).catch(() => {});
        await rm(join(units, unitName(r.name)), { force: true });
        await exec("systemctl", ["--user", "daemon-reload"], {}).catch(() => {});
      } else if (r.pid && alive(r.pid)) kill(r.pid);
      say(`Stopped ${r.name}.`);
    } catch (e) {
      say(`Couldn't stop ${r.name}'s service cleanly (${/** @type {any} */ (e).message}).`);
    }
  }

  /**
   * Registers the runner(s) a request asks for. onLine gets each step; resolves with the last.
   * A request that check() found risky only goes ahead with acceptPublic.
   */
  /**
   * @param {any} input
   * @param {(line: string) => void} onLine
   * @returns {Promise<string>}
   */
  async function add(input, onLine) {
    if (busy) throw new Error(`Still working on ${busy}.`);
    busy = "this request"; // taken before the first await: two requests can't interleave
    try {
      const { request, errors, reasons } = await check(input);
      if (Object.keys(errors).length) throw new Error(Object.values(errors)[0]);
      if (reasons.length && !request.acceptPublic)
        throw new Error(`${reasons[0]} Confirm that you accept this to go on.`);
      const made = instances(request);
      busy = made.map((i) => i.name).join(", ");
      let last = "";
      /** @param {string} l */
      const say = (l) => {
        last = l;
        onLine(l);
      };
      say("Finding the current runner release…");
      const asset = pickAsset(
        await api("GET", `repos/${RUNNER_REPO}/releases/latest`),
        /** @type {string} */ (platform),
      );
      const downloads = join(base, ".downloads");
      await rm(downloads, { recursive: true, force: true });
      await mkdir(downloads, { recursive: true });
      const archive = await download(asset, downloads, say);
      /** @type {Rec[]} */
      const done = [];
      try {
        for (const inst of made) {
          const dir = join(base, inst.name);
          await rm(dir, { recursive: true, force: true });
          await mkdir(dir, { recursive: true });
          say(`Unpacking into ${dir}…`);
          await exec("tar", [win ? "-xf" : "-xzf", archive, "-C", dir], {});
          say(`Registering ${inst.name} with ${inst.repo ?? inst.org}…`);
          const reg = await api("POST", `${inst.api}/actions/runners/registration-token`);
          try {
            await sh(dir, "config", configArgs(inst, request, reg.token));
          } catch (e) {
            await rm(dir, { recursive: true, force: true });
            throw new Error(
              `config ${inst.name}: ${String(/** @type {any} */ (e).stderr || /** @type {any} */ (e).message)
                .trim()
                .split("\n")
                .pop()}`,
            );
          }
          const svc = await startService(inst.name, dir, say);
          const record = {
            name: inst.name,
            url: inst.url,
            ...(inst.repo ? { repo: inst.repo } : { org: inst.org, group: request.group || null }),
            labels: request.labels,
            label: request.labels[0],
            watch: request.watch,
            dir,
            platform,
            version: asset.version,
            at: Date.now(),
            ...svc,
          };
          done.push(record);
          await saveRecords([...(await records()), record]);
        }
      } finally {
        await rm(downloads, { recursive: true, force: true });
      }
      say(
        `${done.map((r) => r.name).join(", ")} ${done.length > 1 ? "are" : "is"} registered. Workflows reach it with runs-on: [self-hosted, ${request.labels[0]}].`,
      );
      return last;
    } finally {
      busy = null;
    }
  }

  /** Stops, unregisters and deletes one runner Pitwall registered here. */
  /**
   * @param {string} name
   * @param {(line: string) => void} onLine
   * @returns {Promise<string>}
   */
  async function remove(name, onLine) {
    if (busy) throw new Error(`Still working on ${busy}.`);
    if (!isRunnerName(name)) throw new Error("That isn't a runner name.");
    busy = name;
    try {
      const all = await records();
      const r = all.find((x) => x.name === name);
      if (!r) throw new Error(`Pitwall didn't register a runner called ${name} here.`);
      let last = "";
      /** @param {string} l */
      const say = (l) => {
        last = l;
        onLine(l);
      };
      await stopService(r, say);
      try {
        const api_ = r.repo ? `repos/${r.repo}` : `orgs/${r.org}`;
        const { token: t } = await api("POST", `${api_}/actions/runners/remove-token`);
        await sh(r.dir, "config", ["remove", "--token", t]);
        say(`Unregistered ${name} from ${r.repo ?? r.org}.`);
      } catch (e) {
        say(
          `Couldn't unregister it on GitHub (${String(/** @type {any} */ (e).stderr || /** @type {any} */ (e).message)
            .trim()
            .split("\n")
            .pop()}). It shows there as offline until you remove it in the repo's Settings › Actions › Runners.`,
        );
      }
      // Only ever a folder under base, named by a checked runner name.
      await rm(join(base, name), { recursive: true, force: true });
      await saveRecords(all.filter((x) => x.name !== name));
      say(`Removed ${name} and its files from this machine.`);
      return last;
    } finally {
      busy = null;
    }
  }

  /** The runners registered here and this machine's CPU and memory now, for the poller. */
  async function live() {
    const list = await records();
    if (!list.length) return null;
    const cpus = os.cpus();
    const now = cpuTimes(cpus);
    const busyFrac = cpuBusy(lastCpu, now);
    lastCpu = now;
    const mem = os.totalmem();
    return {
      runners: list.map((r) => ({ name: r.name, label: r.label })),
      usage: { cores: cpus.length, busy: busyFrac, mem, memUsed: mem - os.freemem() },
    };
  }

  /** Starts again the runners Pitwall itself runs (no launchd or systemd here), after a restart. */
  async function resume() {
    if (unavailable() || busy) return;
    busy = "resume"; // the same lock as add/remove: they all read and rewrite runners.json
    try {
      const all = await records();
      let changed = false;
      for (const r of all) {
        if (r.service !== "process" || (r.pid && alive(r.pid))) continue;
        try {
          r.pid = win
            ? spawnDetached("cmd.exe", ["/d", "/s", "/c", "run.cmd"], { cwd: r.dir })
            : spawnDetached(join(r.dir, "run.sh"), [], { cwd: r.dir });
          changed = true;
        } catch {}
      }
      if (changed) await saveRecords(all);
    } finally {
      busy = null;
    }
  }

  return { status, check, add, remove, live, resume };
}
