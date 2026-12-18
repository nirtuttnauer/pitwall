// Giving repos runners from the dashboard: the checks, the GitHub list, pi-repo.sh against a
// pretend cluster (test/fake-cluster), and the browser server's endpoints end to end.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { addableRepos, checkRepoChange, lineSplitter, repoCommand } from "../src/registry.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FAKE = join(ROOT, "test/fake-cluster");
const hasPython = spawnSync("python3", ["--version"]).status === 0;

const config = {
  targets: [{ id: "pi", name: "Pi", hosts: ["tuttnpi"], label: "pi-k3s", slotsPerNode: null, enabled: true }],
};
const state = {
  targets: [{ id: "pi", repos: [{ owner: "acme", name: "app", url: "https://github.com/acme/app" }] }],
};

test("plain runners from GitHub get no runners from here", () => {
  const conf = {
    targets: [{ id: "gh", name: "Mini", source: "github", repos: ["acme/app"], label: "mini", hosts: [] }],
  };
  const live = { targets: [{ id: "gh", source: "github", repos: [] }] };
  assert.throws(
    () => checkRepoChange(live, conf, { op: "add", targetId: "gh", owner: "acme", repo: "web" }),
    /register runners on GitHub/,
  );
});

test("GitLab targets get no runners from the GitHub repo flow either", () => {
  const conf = {
    targets: [{ id: "gl", name: "GitLab", source: "gitlab", repos: ["group/app"], label: "gl", hosts: [] }],
  };
  const live = { targets: [{ id: "gl", source: "gitlab", repos: [] }] };
  assert.throws(
    () => checkRepoChange(live, conf, { op: "add", targetId: "gl", owner: "group", repo: "app" }),
    /GitLab/,
  );
});

test("a change must name a configured target, plain names, and fit what's there", () => {
  const ok = checkRepoChange(state, config, { op: "add", targetId: "pi", owner: "acme", repo: "web" });
  assert.deepEqual(ok, { op: "add", owner: "acme", repo: "web", hosts: ["tuttnpi"], label: "pi-k3s" });
  assert.equal(
    checkRepoChange(state, config, { op: "remove", targetId: "pi", owner: "acme", repo: "App" }).op,
    "remove",
  );
  const bad = [
    [{ op: "drop", targetId: "pi", owner: "acme", repo: "web" }, /Unknown change/],
    [{ op: "add", targetId: "nope", owner: "acme", repo: "web" }, /isn't configured/],
    [{ op: "add", targetId: "pi", owner: "acme", repo: "web;rm -rf ~" }, /isn't a GitHub repo name/],
    [{ op: "add", targetId: "pi", owner: "acme", repo: "app" }, /already has runners/],
    [{ op: "remove", targetId: "pi", owner: "acme", repo: "web" }, /has no runners/],
  ];
  for (const [req, err] of bad) assert.throws(() => checkRepoChange(state, config, req), err, JSON.stringify(req));
  const off = { targets: [{ ...config.targets[0], enabled: false }] };
  assert.throws(() => checkRepoChange(state, off, { op: "add", targetId: "pi", owner: "a", repo: "b" }), /configured/);
});

test("the command puts the checked names in front of the script", () => {
  assert.equal(
    repoCommand("echo hi", { op: "add", owner: "acme", repo: "web", label: "pi-k3s" }),
    "OP=add OWNER=acme REPO=web LABEL=pi-k3s\necho hi",
  );
  assert.throws(() => repoCommand("x", { op: "add", owner: "acme", repo: "a b", label: "pi-k3s" }));
  assert.throws(() => repoCommand("x", { op: "rm", owner: "acme", repo: "web", label: "pi-k3s" }));
});

test("addable repos: ones you administer and not archived, across pages", async () => {
  const mk = (name, extra = {}) => ({
    name,
    full_name: `acme/${name}`,
    owner: { login: "acme" },
    permissions: { admin: true },
    pushed_at: "2026-01-01T00:00:00Z",
    ...extra,
  });
  const page1 = [
    mk("App"),
    mk("web", { private: true, description: "site" }),
    mk("old", { archived: true }),
    mk("theirs", { permissions: { admin: false } }),
    ...Array.from({ length: 96 }, (_, i) => mk(`r${i}`)),
  ];
  const asked = [];
  const get = async (path) => {
    asked.push(path);
    return path.includes("page=1&") ? page1 : [mk("last")];
  };
  const list = await addableRepos(get, state, "pi");
  assert.equal(asked.length, 2, "a full page asks for the next");
  assert.deepEqual(list[1], {
    owner: "acme",
    name: "web",
    private: true,
    description: "site",
    pushedAt: "2026-01-01T00:00:00Z",
  });
  const names = list.map((r) => r.name);
  assert.ok(!names.includes("old") && !names.includes("theirs"));
  assert.equal(names.at(-1), "last");
  await assert.rejects(addableRepos(get, state, "nope"), /isn't configured/);
});

test("streamed text comes out as whole lines", () => {
  const got = [];
  const s = lineSplitter((l) => got.push(l));
  s.push("one\ntw");
  s.push("o\n\nthr");
  s.end();
  assert.deepEqual(got, ["one", "two", "thr"]);
});

// ---------- pi-repo.sh against the pretend cluster ----------

const START = {
  ars: [{ ns: "arc-aftur", release: "pi-k3s", url: "https://github.com/acme/aftur", label: "pi-k3s" }],
  namespaces: ["arc-systems", "arc-runners", "arc-aftur"],
  netpols: { "arc-aftur": ["block-lan"] },
  secrets: { "arc-runners": ["gh-pat"], "arc-aftur": ["gh-pat"] },
  refuse: ["secret-repo"],
  helmFail: ["slow"],
  busy: {},
};

describe("pi-repo.sh", { skip: !hasPython && "needs python3, like the cluster host" }, () => {
  let dir, env;
  const script = () => readFile(join(ROOT, "pi-repo.sh"), "utf8");
  const run = async (op, repo, owner = "acme") => {
    const cmd = repoCommand(await script(), { op, owner, repo, label: "pi-k3s" });
    const r = spawnSync(join(FAKE, "ssh"), ["tuttnpi", cmd], { env, encoding: "utf8" });
    return { code: r.status, out: r.stdout.trim().split("\n"), err: r.stderr.trim() };
  };
  const cluster = async () => JSON.parse(await readFile(env.FAKE_CLUSTER, "utf8"));
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "pitwall-repo-"));
    await writeFile(join(dir, "kubeconfig"), "");
    env = { ...process.env, FAKE_CLUSTER: join(dir, "cluster.json"), KUBECONFIG: join(dir, "kubeconfig") };
  });
  // Each test starts from the same cluster: one test's leftovers must not decide another's.
  beforeEach(() => writeFile(env.FAKE_CLUSTER, JSON.stringify(START)));
  after(() => rm(dir, { recursive: true, force: true }));

  test("add copies an existing scale set: values, chart, token and network policy", async () => {
    const r = await run("add", "My_Repo.js");
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out.at(-1), "Done: acme/My_Repo.js can use runs-on: pi-k3s");
    assert.ok(r.out.includes("Copying 1 network policy"));
    const c = await cluster();
    const added = c.ars.find((a) => a.url === "https://github.com/acme/My_Repo.js");
    assert.deepEqual(added, { ns: "arc-my-repo-js", release: "pi-k3s", url: added.url, label: "pi-k3s" });
    assert.deepEqual(c.netpols["arc-my-repo-js"], ["block-lan"]);
    assert.deepEqual(c.secrets["arc-my-repo-js"], ["gh-pat"]);
  });

  test("add refuses a repo that already has runners", async () => {
    const r = await run("add", "aftur");
    assert.equal(r.code, 3);
    assert.match(r.err, /already has runners on tuttnpi/);
  });

  test("add refuses a namespace that already serves another repo", async () => {
    const r = await run("add", "aftur", "other");
    assert.equal(r.code, 3);
    assert.match(r.err, /namespace arc-aftur already serves https:\/\/github\.com\/acme\/aftur, not other\/aftur/);
    assert.ok(
      (await cluster()).ars.every((a) => a.url !== "https://github.com/other/aftur"),
      "nothing installed",
    );
  });

  test("add refuses the controller's and the token's namespaces", async () => {
    const r = await run("add", "systems", "other");
    assert.equal(r.code, 3);
    assert.match(r.err, /belongs to the controller or its token/);
  });

  test("an existing empty namespace is reused", async () => {
    const c = await cluster();
    c.namespaces.push("arc-empty");
    await writeFile(env.FAKE_CLUSTER, JSON.stringify(c));
    const r = await run("add", "empty");
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes("Namespace arc-empty is already there; reusing it"));
  });

  test("a token that can't see the repo is reported, with what to do", async () => {
    const r = await run("add", "secret-repo");
    assert.equal(r.code, 3);
    assert.match(
      r.err,
      /GitHub refused its listener.*404 Not Found.*Does the token on tuttnpi cover acme\/secret-repo/,
    );
  });

  test("helm's own failure comes through as one line", async () => {
    const r = await run("add", "slow");
    assert.equal(r.code, 3);
    assert.equal(r.err, "helm install: Error: context deadline exceeded: timed out waiting for the condition");
  });

  test("remove uninstalls and deletes the repo's namespace, and only that", async () => {
    assert.equal((await run("add", "My_Repo.js")).code, 0, "the repo has to exist first");
    const r = await run("remove", "My_Repo.js");
    assert.equal(r.code, 0, r.err);
    const c = await cluster();
    assert.ok(!c.namespaces.includes("arc-my-repo-js"));
    assert.ok(c.namespaces.includes("arc-runners") && c.namespaces.includes("arc-aftur"));
    assert.equal((await run("remove", "My_Repo.js")).code, 3, "nothing left to remove");
  });

  test("with no scale set to copy, it says to run add-repo.sh first", async () => {
    await writeFile(env.FAKE_CLUSTER, JSON.stringify({ ...START, ars: [] }));
    const r = await run("add", "web");
    assert.match(r.err, /Register the first repo with runner-setup\/add-repo.sh/);
  });
});

// ---------- The browser server, end to end ----------

describe("server: /api/repos", { skip: !hasPython && "needs python3, like the cluster host" }, () => {
  let proc, base, dir;
  const H = { "Content-Type": "application/json", "X-Pitwall": "1" };
  const stateNow = async () => (await fetch(`${base}/api/state`)).json();
  const waitFor = async (pred, what) => {
    for (let i = 0; i < 100; i++) {
      const s = await stateNow();
      if (pred(s)) return s;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  /** POST a change and read the streamed lines. */
  const change = async (body) => {
    const res = await fetch(`${base}/api/repos/change`, { method: "POST", headers: H, body: JSON.stringify(body) });
    const text = await res.text();
    return {
      status: res.status,
      lines: res.ok
        ? text
            .trim()
            .split("\n")
            .map((l) => JSON.parse(l))
        : JSON.parse(text),
    };
  };

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "pitwall-srv-"));
    await writeFile(join(dir, "kubeconfig"), "");
    const ars = [{ ...START.ars[0], url: "https://github.com/nirtuttnauer/aftur" }];
    await writeFile(join(dir, "cluster.json"), JSON.stringify({ ...START, ars }));
    await writeFile(join(dir, "config.json"), JSON.stringify(config));
    proc = spawn(process.execPath, ["--import", join(FAKE, "github.mjs"), "server.js"], {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: "0",
        PITWALL_DATA: dir,
        PATH: `${FAKE}:${process.env.PATH}`,
        FAKE_CLUSTER: join(dir, "cluster.json"),
        KUBECONFIG: join(dir, "kubeconfig"),
      },
    });
    base = await new Promise((resolve, reject) => {
      proc.stdout.on("data", (d) => {
        const m = String(d).match(/http:\/\/localhost:(\d+)/);
        if (m) resolve(`http://127.0.0.1:${m[1]}`);
      });
      proc.on("exit", (code) => reject(new Error(`server exited ${code}`)));
    });
    await waitFor((s) => s.targets[0]?.ok, "the first snapshot");
  });
  after(async () => {
    proc.kill();
    await rm(dir, { recursive: true, force: true });
  });

  test("lists the GitHub repos that could be added", async () => {
    const res = await fetch(`${base}/api/repos/addable?target=pi`);
    assert.equal(res.status, 200);
    const names = (await res.json()).map((r) => r.name);
    assert.deepEqual(names, ["aftur", "pitwall", "secret-repo", "dotfiles"], "not archived, or not admin");
  });

  test("changes need this page's header and plain names", async () => {
    const body = JSON.stringify({ op: "add", targetId: "pi", owner: "nirtuttnauer", repo: "pitwall" });
    const res = await fetch(`${base}/api/repos/change`, { method: "POST", body });
    assert.equal(res.status, 403);
    const bad = await change({ op: "add", targetId: "pi", owner: "nirtuttnauer", repo: "x;id" });
    assert.equal(bad.status, 400);
  });

  test("adding streams each step, then the repo shows up in the next snapshot", async () => {
    const r = await change({ op: "add", targetId: "pi", owner: "nirtuttnauer", repo: "pitwall" });
    assert.equal(r.status, 200);
    assert.ok(r.lines.length > 4);
    assert.equal(r.lines[0].line, "Copying the settings of pi-k3s in arc-aftur");
    assert.deepEqual(r.lines.at(-1), {
      done: true,
      ok: true,
      message: "Done: nirtuttnauer/pitwall can use runs-on: pi-k3s",
    });
    await waitFor((s) => s.repos.some((x) => x.name === "pitwall"), "pitwall in the snapshot");
  });

  test("a failure ends the stream with the host's reason", async () => {
    const r = await change({ op: "add", targetId: "pi", owner: "nirtuttnauer", repo: "secret-repo" });
    const end = r.lines.at(-1);
    assert.equal(end.ok, false);
    assert.match(end.error, /^tuttnpi: The scale set is installed, but GitHub refused its listener/);
  });

  test("removing takes the repo away again", async () => {
    const r = await change({ op: "remove", targetId: "pi", owner: "nirtuttnauer", repo: "pitwall" });
    assert.equal(r.lines.at(-1).ok, true, JSON.stringify(r.lines));
    await waitFor((s) => !s.repos.some((x) => x.name === "pitwall"), "pitwall gone");
  });
});
