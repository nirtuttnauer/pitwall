// "This machine as a runner": the checks on a request, the runner download and its checksum,
// the warning about public repos, and the whole register/remove flow against a fake GitHub
// and fake commands (nothing is downloaded, run or registered for real).

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import {
  checkRequest,
  configArgs,
  cpuBusy,
  cpuTimes,
  defaultName,
  exposure,
  instances,
  parseRecords,
  pickAsset,
  pickGroup,
  runnerPlatform,
  systemdUnit,
  withLocal,
} from "../src/hostrunner.js";
import { createHostRunners } from "../src/hostrunner-local.js";

test("a runner build for each machine GitHub publishes one for", () => {
  assert.equal(runnerPlatform("darwin", "arm64"), "osx-arm64");
  assert.equal(runnerPlatform("darwin", "x64"), "osx-x64");
  assert.equal(runnerPlatform("linux", "arm"), "linux-arm");
  assert.equal(runnerPlatform("linux", "x64"), "linux-x64");
  assert.equal(runnerPlatform("win32", "arm64"), "win-arm64");
  assert.equal(runnerPlatform("win32", "arm"), null);
  assert.equal(runnerPlatform("freebsd", "x64"), null);
  assert.equal(runnerPlatform("linux", "ia32"), null);
});

test("the runner's name defaults to the host name, cleaned", () => {
  assert.equal(defaultName("Nirs-MacBook-Pro.local"), "Nirs-MacBook-Pro");
  assert.equal(defaultName("my box"), "my-box");
  assert.equal(defaultName("--x"), "x");
  assert.equal(defaultName(""), "pitwall-host");
});

describe("requests", () => {
  test("repos: one runner per repo, named after the machine", () => {
    const { request, errors } = checkRequest({ repos: "acme/app, https://github.com/acme/api" }, "mini.local");
    assert.deepEqual(errors, {});
    assert.deepEqual(request.repos, ["acme/app", "acme/api"]);
    assert.deepEqual(request.labels, ["pitwall-local"]);
    assert.deepEqual(request.watch, request.repos);
    assert.equal(request.acceptPublic, false);
    assert.deepEqual(
      instances(request).map((i) => [i.name, i.url, i.api]),
      [
        ["mini-app", "https://github.com/acme/app", "repos/acme/app"],
        ["mini-api", "https://github.com/acme/api", "repos/acme/api"],
      ],
    );
    const one = checkRequest({ repos: ["acme/app"], name: "box" }).request;
    assert.deepEqual(
      instances(one).map((i) => i.name),
      ["box"],
    );
  });

  test("two repos that would make runners with one name are refused", () => {
    assert.match(checkRequest({ repos: "acme/app, other/app", name: "box" }).errors.name, /same name/);
    // A 64-character name truncates both instance names to the same 64 characters.
    assert.match(checkRequest({ repos: "acme/app, acme/api", name: "x".repeat(64) }).errors.name, /same name/);
  });

  test("an organization: one runner, in a group, and the repos to show", () => {
    const { request, errors } = checkRequest({
      scope: "org",
      org: "acme",
      group: "Build boxes",
      watch: "acme/app",
      labels: "mac, fast",
      name: "mini",
    });
    assert.deepEqual(errors, {});
    assert.deepEqual(instances(request), [
      { name: "mini", url: "https://github.com/acme", api: "orgs/acme", org: "acme" },
    ]);
    assert.deepEqual(configArgs(instances(request)[0], request, "TOKEN"), [
      "--unattended",
      "--url",
      "https://github.com/acme",
      "--token",
      "TOKEN",
      "--name",
      "mini",
      "--labels",
      "mac,fast",
      "--work",
      "_work",
      "--replace",
      "--runnergroup",
      "Build boxes",
    ]);
  });

  test("anything that could reach a command line is refused", () => {
    const bad = [
      [{ repos: "" }, "repos"],
      [{ repos: "acme/app;rm -rf ~" }, "repos"],
      [{ repos: "a/1,a/2,a/3,a/4,a/5,a/6" }, "repos"],
      [{ repos: "acme/app", labels: "a b" }, "labels"],
      [{ repos: "acme/app", labels: "self-hosted" }, "labels"],
      [{ repos: "acme/app", labels: "-x" }, "labels"],
      [{ repos: "acme/app", name: "$(id)" }, "name"],
      [{ repos: "acme/app", name: "x".repeat(65) }, "name"],
      [{ scope: "org", org: "-acme", watch: "acme/app" }, "org"],
      [{ scope: "org", org: "acme", watch: "" }, "watch"],
      [{ scope: "org", org: "acme", watch: "acme/app", group: "x;y" }, "group"],
    ];
    for (const [input, field] of bad)
      assert.ok(checkRequest(input, "h").errors[field], `${JSON.stringify(input)} -> ${field}`);
  });
});

test("public repos, and org groups that allow them, are named as a risk", () => {
  assert.deepEqual(exposure({ repos: [{ full: "acme/app", private: true }] }), []);
  const open = exposure({
    repos: [
      { full: "acme/app", private: false },
      { full: "acme/web", private: true },
    ],
  });
  assert.equal(open.length, 1);
  assert.match(open[0], /acme\/app is public: anyone can open a pull request/);
  assert.match(exposure({ repos: [{ full: "acme/x", error: "404" }] })[0], /Couldn't tell whether acme\/x/);
  assert.match(
    exposure({ group: { name: "Default", allowsPublic: true } })[0],
    /Default runner group lets public repos/,
  );
  assert.deepEqual(exposure({ group: { name: "Default", allowsPublic: false } }), []);
  assert.match(exposure({ group: { error: "403" } })[0], /Couldn't read the organization's runner groups/);

  const groups = {
    runner_groups: [
      { name: "Default", default: true, allows_public_repositories: true },
      { name: "Private boxes", default: false, allows_public_repositories: false },
    ],
  };
  assert.deepEqual(pickGroup(groups, ""), { name: "Default", allowsPublic: true });
  assert.deepEqual(pickGroup(groups, "private boxes"), { name: "Private boxes", allowsPublic: false });
  assert.match(pickGroup(groups, "Nope").error, /No runner group called Nope/);
});

const SHA = "a".repeat(64);
const release = (over = {}) => ({
  tag_name: "v2.330.0",
  body: `notes\n<!-- BEGIN SHA linux-x64 -->${SHA}<!-- END SHA linux-x64 -->\n`,
  assets: [
    {
      name: "actions-runner-linux-x64-2.330.0.tar.gz",
      browser_download_url:
        "https://github.com/actions/runner/releases/download/v2.330.0/actions-runner-linux-x64-2.330.0.tar.gz",
      digest: `sha256:${SHA}`,
    },
    {
      name: "actions-runner-win-x64-2.330.0.zip",
      browser_download_url:
        "https://github.com/actions/runner/releases/download/v2.330.0/actions-runner-win-x64-2.330.0.zip",
      digest: `sha256:${"b".repeat(64)}`,
    },
  ],
  ...over,
});

test("the download: this machine's build, from GitHub, with a checksum that agrees", () => {
  assert.deepEqual(pickAsset(release(), "linux-x64"), {
    version: "2.330.0",
    name: "actions-runner-linux-x64-2.330.0.tar.gz",
    url: "https://github.com/actions/runner/releases/download/v2.330.0/actions-runner-linux-x64-2.330.0.tar.gz",
    sha256: SHA,
  });
  assert.equal(pickAsset(release(), "win-x64").name, "actions-runner-win-x64-2.330.0.zip");
  assert.throws(() => pickAsset(release(), "osx-arm64"), /no download for osx-arm64/);
  const r = release();
  r.assets[0].digest = `sha256:${"c".repeat(64)}`;
  assert.throws(() => pickAsset(r, "linux-x64"), /disagree/);
  const none = release({ body: "" });
  none.assets[0].digest = null;
  assert.throws(() => pickAsset(none, "linux-x64"), /no published checksum/);
  const elsewhere = release();
  elsewhere.assets[0].browser_download_url = "https://evil.example/actions-runner-linux-x64-2.330.0.tar.gz";
  assert.throws(() => pickAsset(elsewhere, "linux-x64"), /GitHub's own release page/);
  assert.throws(() => pickAsset({ tag_name: "latest" }, "linux-x64"), /which runner version/);
});

test("the systemd unit runs run.sh from the runner's folder and restarts it", () => {
  const u = systemdUnit("/home/me/.pitwall/runners/box", "box");
  assert.match(u, /ExecStart=\/home\/me\/\.pitwall\/runners\/box\/run\.sh/);
  assert.match(u, /Restart=always/);
  assert.match(u, /WantedBy=default\.target/);
});

test("runners.json: anything malformed is left out", () => {
  const good = { name: "box", url: "https://github.com/a/b", dir: "/x", label: "l", service: "systemd" };
  assert.deepEqual(
    parseRecords(JSON.stringify({ runners: [good, { ...good, name: "$(id)" }, { ...good, service: "x" }] })),
    [good],
  );
  assert.deepEqual(parseRecords("{nope"), []);
});

test("CPU busy comes from the change in the cores' times", () => {
  const a = cpuTimes([{ times: { user: 100, nice: 0, sys: 100, irq: 0, idle: 800 } }]);
  const b = cpuTimes([{ times: { user: 400, nice: 0, sys: 100, irq: 0, idle: 1500 } }]);
  assert.equal(cpuBusy(a, b), 0.3);
  assert.equal(cpuBusy(null, b), null);
  assert.equal(cpuBusy(b, a), null);
});

describe("this machine's runners on the dashboard", () => {
  const node = (name, extra) => ({ name, cpuM: NaN, mem: NaN, ready: true, usage: null, ...extra });
  const local = {
    runners: [{ name: "box", label: "pitwall-local" }],
    usage: { cores: 8, busy: 0.25, mem: 16e9, memUsed: 4e9 },
  };
  const target = { label: "pitwall-local", name: "This machine" };

  test("the runner GitHub lists gets this machine's CPU and memory", () => {
    const nodes = withLocal([node("box", { runner: true }), node("other", { runner: true })], target, local, node);
    assert.equal(nodes[0].local, true);
    assert.equal(nodes[0].cpuM, 8000);
    assert.deepEqual(nodes[0].usage, { cpuM: 2000, mem: 4e9 });
    assert.equal(nodes[1].local, undefined);
  });

  test("when GitHub lists none (an org's runner), this machine's stand in", () => {
    const nodes = withLocal([node("This machine")], target, local, node);
    assert.deepEqual(
      nodes.map((n) => [n.name, n.runner, n.local, n.slotsFixed]),
      [["box", true, true, 1]],
    );
  });

  test("other targets and no readings are left alone", () => {
    const nodes = [node("x", { runner: true })];
    assert.equal(withLocal(nodes, { label: "mac" }, local, node), nodes);
    assert.equal(withLocal(nodes, target, null, node), nodes);
    assert.equal(
      withLocal([node("box", { runner: true })], target, { ...local, usage: { ...local.usage, busy: null } }, node)[0]
        .usage,
      null,
    );
  });
});

describe("registering and removing, against a fake GitHub", () => {
  let home, calls, apiCalls, payload, repoPrivate, spawned;
  const archive = Buffer.from("pretend runner tarball");
  const sum = createHash("sha256").update(archive).digest("hex");

  const fakeFetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const path = String(url).replace("https://api.github.com/", "");
    const ok = (body) => new Response(JSON.stringify(body), { status: 200 });
    if (String(url).startsWith("https://github.com/actions/runner/releases/download/"))
      return new Response(payload, { status: 200 });
    apiCalls.push(`${method} ${path}`);
    if (init.headers?.Authorization !== "Bearer gho_test") return new Response("{}", { status: 401 });
    if (path === "repos/actions/runner/releases/latest")
      return ok({
        tag_name: "v2.330.0",
        body: "",
        assets: [
          {
            name: "actions-runner-linux-x64-2.330.0.tar.gz",
            browser_download_url:
              "https://github.com/actions/runner/releases/download/v2.330.0/actions-runner-linux-x64-2.330.0.tar.gz",
            digest: `sha256:${sum}`,
          },
        ],
      });
    if (/^repos\/acme\/[\w-]+$/.test(path)) return ok({ private: repoPrivate });
    if (/registration-token|remove-token/.test(path)) return ok({ token: "AREGTOKEN" });
    return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
  };

  const make = (over = {}) =>
    createHostRunners({
      os: {
        platform: "linux",
        arch: "x64",
        hostname: () => "mini.local",
        homedir: () => home,
        cpus: () => [{ times: { user: 1, nice: 0, sys: 1, irq: 0, idle: 8 } }],
        totalmem: () => 8e9,
        freemem: () => 6e9,
        uid: 1000,
      },
      env: { XDG_CONFIG_HOME: join(home, "config"), RUNNER_ALLOW_RUNASROOT: "1" },
      ghToken: async () => "gho_test\n",
      fetch: fakeFetch,
      exec: async (file, args, opts) => {
        calls.push({ file, args, env: opts?.env });
        return { stdout: "" };
      },
      spawnDetached: (file) => {
        spawned.push(file);
        return 4242;
      },
      alive: () => false,
      kill: () => {},
      ...over,
    });

  before(async () => {
    home = await mkdtemp(join(tmpdir(), "pitwall-hostrunner-"));
  });
  after(() => rm(home, { recursive: true, force: true }));
  const reset = () => {
    calls = [];
    apiCalls = [];
    spawned = [];
    payload = archive;
    repoPrivate = true;
  };

  test("off where it can't work: the demo, root, a pod, an unknown machine, or turned off", async () => {
    reset();
    assert.match((await make({ demo: true }).status()).reason, /demo/);
    assert.match((await make({ inPod: true }).status()).reason, /pod/);
    assert.match((await make({ env: { PITWALL_HOST_RUNNER: "0" } }).status()).reason, /Turned off/);
    const root = make();
    assert.equal((await root.status()).available, true);
    const asRoot = createHostRunners({
      ...{ os: { platform: "linux", arch: "x64", uid: 0, hostname: () => "h", homedir: () => home } },
    });
    assert.match((await asRoot.status()).reason, /root/);
    await assert.rejects(
      make({ demo: true }).add({ repos: "acme/app" }, () => {}),
      /demo/,
    );
  });

  test("a public repo stops it until you accept the risk", async () => {
    reset();
    repoPrivate = false;
    const h = make();
    const check = await h.check({ repos: "acme/app" });
    assert.equal(check.reasons.length, 1);
    await assert.rejects(
      h.add({ repos: "acme/app" }, () => {}),
      /public.*Confirm that you accept/,
    );
    assert.ok(!apiCalls.some((c) => c.includes("registration-token")), "nothing registered");
  });

  test("a download that doesn't match its checksum installs nothing", async () => {
    reset();
    payload = Buffer.from("something else");
    await assert.rejects(
      make().add({ repos: "acme/app" }, () => {}),
      /doesn't match its published checksum/,
    );
    assert.ok(!calls.some((c) => c.file === "tar"));
    assert.ok(!apiCalls.some((c) => c.includes("registration-token")));
  });

  test("registers, runs as a systemd user service, and removes cleanly", async () => {
    reset();
    const h = make();
    const lines = [];
    const last = await h.add({ repos: "acme/app", labels: "pitwall-local", name: "box" }, (l) => lines.push(l));
    assert.match(last, /box is registered\. Workflows reach it with runs-on: \[self-hosted, pitwall-local\]/);
    assert.ok(lines.some((l) => /Checksum matches/.test(l)));
    const dir = join(home, ".pitwall", "runners", "box");
    const config = calls.find((c) => c.file.endsWith("config.sh"));
    assert.equal(config.file, join(dir, "config.sh"));
    assert.deepEqual(config.args.slice(0, 5), [
      "--unattended",
      "--url",
      "https://github.com/acme/app",
      "--token",
      "AREGTOKEN",
    ]);
    assert.equal(config.env.RUNNER_ALLOW_RUNASROOT, undefined, "never told it may run as root");
    assert.ok(
      calls.some(
        (c) => c.file === "systemctl" && c.args.join(" ") === "--user enable --now pitwall-runner-box.service",
      ),
    );
    const unit = await readFile(join(home, "config", "systemd", "user", "pitwall-runner-box.service"), "utf8");
    assert.match(unit, /ExecStart=.*box\/run\.sh/);
    const status = await h.status();
    assert.deepEqual(
      status.runners.map((r) => [r.name, r.repo, r.label, r.service, r.version]),
      [["box", "acme/app", "pitwall-local", "systemd", "2.330.0"]],
    );
    await assert.rejects(
      h.add({ repos: "acme/app", name: "box" }, () => {}),
      /already has a runner called box/,
    );

    const live = await h.live();
    assert.deepEqual(live.runners, [{ name: "box", label: "pitwall-local" }]);
    assert.equal(live.usage.cores, 1);
    assert.equal(live.usage.memUsed, 2e9);

    calls = [];
    const gone = await h.remove("box", () => {});
    assert.match(gone, /Removed box/);
    assert.ok(
      calls.some(
        (c) => c.file === "systemctl" && c.args.join(" ") === "--user disable --now pitwall-runner-box.service",
      ),
    );
    const rm_ = calls.find((c) => c.file.endsWith("config.sh"));
    assert.deepEqual(rm_.args, ["remove", "--token", "AREGTOKEN"]);
    await assert.rejects(stat(dir), /ENOENT/);
    await assert.rejects(stat(join(home, "config", "systemd", "user", "pitwall-runner-box.service")), /ENOENT/);
    assert.deepEqual((await h.status()).runners, []);
    await assert.rejects(
      h.remove("box", () => {}),
      /didn't register a runner called box/,
    );
    await assert.rejects(
      h.remove("../x", () => {}),
      /isn't a runner name/,
    );
  });

  test("one change at a time: a second request is refused while the first runs", async () => {
    reset();
    const h = make();
    const first = h.add({ repos: "acme/app", name: "one" }, () => {});
    // The lock is taken before the first await, so a request arriving at once is refused.
    await assert.rejects(
      h.add({ repos: "acme/app", name: "two" }, () => {}),
      /Still working on/,
    );
    assert.match(await first, /one is registered/);
    assert.ok(!(await h.status()).runners.some((r) => r.name === "two"), "nothing was made for two");
    await h.remove("one", () => {}); // leave the shared home as it was
  });

  test("without a systemd user session it runs as a process Pitwall starts again", async () => {
    reset();
    const h = make({
      exec: async (file, args, opts) => {
        calls.push({ file, args, env: opts?.env });
        if (file === "systemctl") throw new Error("Failed to connect to bus");
        return { stdout: "" };
      },
    });
    await h.add({ repos: "acme/app", name: "proc" }, () => {});
    assert.deepEqual(spawned, [join(home, ".pitwall", "runners", "proc", "run.sh")]);
    const [r] = (await h.status()).runners;
    assert.equal(r.service, "process");
    assert.equal(r.pid, 4242);
    spawned = [];
    await h.resume();
    assert.equal(spawned.length, 1, "a stopped process runner is started again");
    await h.remove("proc", () => {});
  });

  test("macOS uses the runner's own launchd service", async () => {
    reset();
    const h = make({
      os: {
        platform: "darwin",
        arch: "arm64",
        hostname: () => "mini.local",
        homedir: () => home,
        cpus: () => [],
        totalmem: () => 1,
        freemem: () => 1,
        uid: 501,
      },
      fetch: async (url, init) => {
        if (String(url).endsWith("releases/latest"))
          return new Response(
            JSON.stringify({
              tag_name: "v2.330.0",
              assets: [
                {
                  name: "actions-runner-osx-arm64-2.330.0.tar.gz",
                  browser_download_url:
                    "https://github.com/actions/runner/releases/download/v2.330.0/actions-runner-osx-arm64-2.330.0.tar.gz",
                  digest: `sha256:${sum}`,
                },
              ],
            }),
          );
        return fakeFetch(url, init);
      },
    });
    await h.add({ repos: "acme/app", name: "mac" }, () => {});
    const svc = calls.filter((c) => c.file.endsWith("svc.sh")).map((c) => c.args[0]);
    assert.deepEqual(svc, ["install", "start"]);
    calls = [];
    await h.remove("mac", () => {});
    assert.deepEqual(
      calls.filter((c) => c.file.endsWith("svc.sh")).map((c) => c.args[0]),
      ["stop", "uninstall"],
    );
  });

  test("a damaged runners.json is set aside, not silently overwritten", async () => {
    reset();
    const base = join(home, ".pitwall", "runners");
    await mkdir(base, { recursive: true });
    await writeFile(join(base, "runners.json"), "{not json");
    assert.deepEqual((await make().status()).runners, []);
    const left = await readdir(base);
    assert.ok(!left.includes("runners.json"), "the damaged file is moved before the next save");
    assert.ok(
      left.some((f) => f.startsWith("runners.json.damaged-")),
      left.join(", "),
    );
  });
});

test("after registering, a 'This machine' target shows the runners; it goes with the last of them", async () => {
  const { addHostTarget, dropHostTarget } = await import("../src/hostrunner.js");
  const mine = { id: "t1", name: "Lab", source: "ssh", hosts: ["pi"], repos: [], label: "pi", slotsPerNode: null };
  const added = addHostTarget([mine], { label: "pitwall-local", watch: ["acme/app"] }, "t2");
  assert.deepEqual(added[1], {
    id: "t2",
    name: "This machine",
    source: "github",
    hosts: [],
    repos: ["acme/app"],
    label: "pitwall-local",
    slotsPerNode: null,
    enabled: true,
  });
  const again = addHostTarget(added, { label: "pitwall-local", watch: ["acme/app", "acme/api"] }, "t3");
  assert.deepEqual(again[1].repos, ["acme/app", "acme/api"]);
  assert.equal(addHostTarget(again, { label: "pitwall-local", watch: ["acme/api"] }, "t4"), again);
  assert.equal(
    dropHostTarget(again, "pitwall-local", [{ label: "pitwall-local" }]),
    again,
    "another runner still uses it",
  );
  assert.deepEqual(dropHostTarget(again, "pitwall-local", []), [mine]);
  const renamed = [mine, { ...again[1], name: "My Mac" }];
  assert.equal(dropHostTarget(renamed, "pitwall-local", []), renamed, "a target you renamed stays");
});
