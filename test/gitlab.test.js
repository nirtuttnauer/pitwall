// GitLab targets: project runners become nodes, one bay each. Read-only, runners only for now
// (GitLab's jobs are not fetched), and GitLab repos never reach GitHub's API.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createPoller } from "../src/poller.js";
import { fakeGitHub, runsPath, T0 } from "./helpers.js";

const runnersPath = (host, full) => `${host}/api/v4/projects/${encodeURIComponent(full)}/runners?per_page=100`;

const target = (over = {}) => ({
  id: "gl1",
  name: "GitLab",
  source: "gitlab",
  hosts: [],
  repos: ["group/proj"],
  label: "gl-runner",
  slotsPerNode: null,
  enabled: true,
  ...over,
});

/** Fake fetch for GitLab: routes keyed by full URL, and every call recorded. */
function fakeGitLab(routes) {
  const calls = [];
  const res = (status, body, headers = {}) => ({
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    json: async () => body,
  });
  const fetch = async (url, init = {}) => {
    calls.push({ url, headers: init.headers ?? {} });
    const route = routes[url];
    if (route === undefined) return res(404, { message: "404 Project Not Found" });
    return typeof route === "function" ? route(res, init) : res(200, route);
  };
  return { fetch, calls, res };
}

function setup({ routes = {}, config = { targets: [target()] }, gitlabToken = async () => "gl-token\n" } = {}) {
  const gl = fakeGitLab(routes);
  const poller = createPoller({
    piSnapshot: async () => {
      throw new Error("no SSH for a GitLab target");
    },
    ghToken: async () => "gh-token",
    gitlabToken,
    getConfig: () => config,
    fetch: gl.fetch,
    now: () => T0,
  });
  return { poller, gl };
}

const runner = (id, over = {}) => ({ id, description: `runner-${id}`, online: true, status: "online", ...over });

test("GitLab project runners become nodes: one bay each, online or not", async () => {
  const { poller, gl } = setup({
    routes: {
      [runnersPath("https://gitlab.com", "group/proj")]: [
        runner(2, { description: "linux-2", online: false, status: "offline" }),
        runner(1, { description: "linux-1" }),
        runner(3, { description: "", online: false, status: "online" }),
        runner(1, { description: "linux-1 again" }), // listed twice: once
      ],
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.equal(t.source, "gitlab");
  assert.deepEqual(
    t.nodes.map((n) => [n.name, n.ready, n.slotsFixed, n.runner, n.usage]),
    [
      ["linux-1", true, 1, true, null],
      ["linux-2", false, 1, true, null],
      ["runner-3", true, 1, true, null],
    ],
  );
  assert.deepEqual(t.pods, []);
  assert.deepEqual(
    poller.state.repos.map((r) => `${r.owner}/${r.name}`),
    ["group/proj"],
    "kept in the union for display",
  );
  assert.equal(gl.calls.length, 1);
  assert.equal(gl.calls[0].headers["PRIVATE-TOKEN"], "gl-token", "the token is trimmed and sent");
  assert.ok(!gl.calls.some((c) => c.url.includes("api.github.com")), "never GitHub's API");
});

test("one failing GitLab project keeps the others, named in a warning", async () => {
  const { poller } = setup({
    config: { targets: [target({ repos: ["group/app", "group/web"] })] },
    routes: {
      [runnersPath("https://gitlab.com", "group/app")]: [runner(1, { description: "app-1" })],
      [runnersPath("https://gitlab.com", "group/web")]: (res) => res(500, { message: "boom" }),
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.match(t.error, /group\/web/);
  assert.deepEqual(
    t.nodes.map((n) => n.name),
    ["app-1"],
  );
});

test("every GitLab project failing is an error, not a warning", async () => {
  const { poller } = setup({
    routes: { [runnersPath("https://gitlab.com", "group/proj")]: (res) => res(500, {}) },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, false);
  assert.match(t.error, /GitLab 500/);
});

test("a GitLab 401/403 says to check GITLAB_TOKEN", async () => {
  for (const status of [401, 403]) {
    const { poller } = setup({
      routes: { [runnersPath("https://gitlab.com", "group/proj")]: (res) => res(status, {}) },
    });
    await poller.pollOnce();
    const [t] = poller.state.targets;
    assert.equal(t.ok, false);
    assert.match(t.error, new RegExp(`GitLab ${status}.*check GITLAB_TOKEN`));
  }
});

test("no GITLAB_TOKEN is a readable error, and asks nothing", async () => {
  const { poller, gl } = setup({
    gitlabToken: async () => "",
    routes: { [runnersPath("https://gitlab.com", "group/proj")]: [] },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, false);
  assert.match(t.error, /GITLAB_TOKEN/);
  assert.equal(gl.calls.length, 0);
});

test("a custom GitLab host is used as given, without a trailing slash", async () => {
  const { poller, gl } = setup({
    config: { targets: [target({ host: "https://gitlab.example.com/" })] },
    routes: { [runnersPath("https://gitlab.example.com", "group/proj")]: [runner(1)] },
  });
  await poller.pollOnce();
  assert.equal(poller.state.targets[0].ok, true);
  assert.equal(gl.calls[0].url, "https://gitlab.example.com/api/v4/projects/group%2Fproj/runners?per_page=100");
});

test("a GitLab repo is left out of GitHub polling; a GitHub target's repo is not", async () => {
  const gh = fakeGitHub({ [runsPath("acme/app")]: { workflow_runs: [] } });
  const gl = fakeGitLab({ [runnersPath("https://gitlab.com", "group/proj")]: [] });
  const poller = createPoller({
    piSnapshot: async () => {
      throw new Error("no SSH");
    },
    ghToken: async () => "gh-token",
    gitlabToken: async () => "gl-token",
    getConfig: () => ({
      targets: [
        target(),
        {
          id: "gh1",
          name: "GitHub",
          source: "github",
          hosts: [],
          repos: ["acme/app"],
          label: "mini",
          slotsPerNode: null,
          enabled: true,
        },
      ],
    }),
    fetch: (url, init) => (url.startsWith("https://api.github.com") ? gh.fetch(url, init) : gl.fetch(url, init)),
    now: () => T0,
  });
  await poller.pollOnce();
  const paths = gh.calls.map((c) => c.path);
  assert.ok(paths.includes(runsPath("acme/app")), "the GitHub target is still polled");
  assert.ok(!paths.some((p) => p.includes("group/proj")), "the GitLab repo never reaches GitHub");
});
