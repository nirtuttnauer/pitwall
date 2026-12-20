// GitLab targets: instance, group and project runners become nodes, one bay each, and the
// projects' jobs feed the queue and bays. GitLab repos never reach GitHub's API.

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildModel } from "../src/model.js";
import { createPoller } from "../src/poller.js";
import { fakeGitHub, runsPath, T0 } from "./helpers.js";

const runnersPath = (host, full) => `${host}/api/v4/projects/${encodeURIComponent(full)}/runners?per_page=100`;
const groupRunnersPath = (host, group) => `${host}/api/v4/groups/${encodeURIComponent(group)}/runners?per_page=100`;
const instanceRunnersPath = (host) => `${host}/api/v4/runners?per_page=100`;
const jobsPath = (host, full) => `${host}/api/v4/projects/${encodeURIComponent(full)}/jobs?per_page=100`;
const runnerJobsPath = (host, id) => `${host}/api/v4/runners/${id}/jobs?status=running&per_page=100`;
const groupProjectsPath = (host, group) =>
  `${host}/api/v4/groups/${encodeURIComponent(group)}/projects?per_page=100&include_subgroups=true&archived=false&order_by=last_activity_at&sort=desc&simple=true`;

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

const job = (id, over = {}) => ({
  id,
  name: `job-${id}`,
  stage: "test",
  ref: "main",
  status: "running",
  created_at: "2026-01-10T11:00:00Z",
  started_at: "2026-01-10T11:01:00Z",
  finished_at: null,
  tag_list: ["gl-runner"],
  runner: { id: 4, description: "linux-4" },
  pipeline: { id: 99 },
  web_url: `https://gitlab.com/group/proj/-/jobs/${id}`,
  ...over,
});

test("GitLab project runners become nodes: one bay each, online or not", async () => {
  const { poller, gl } = setup({
    routes: {
      [runnersPath("https://gitlab.com", "group/proj")]: [
        runner(2, { description: "linux-2", online: false, status: "offline" }),
        runner(1, { description: "linux-1" }),
        runner(3, { description: "", online: false, status: "online" }),
        runner(1, { description: "linux-1 again" }), // listed twice: once
      ],
      [jobsPath("https://gitlab.com", "group/proj")]: [],
      [runnerJobsPath("https://gitlab.com", 1)]: [],
      [runnerJobsPath("https://gitlab.com", 3)]: [],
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
  assert.equal(gl.calls.length, 4, "runners and jobs, then what the two online runners run");
  assert.equal(gl.calls[0].headers["PRIVATE-TOKEN"], "gl-token", "the token is trimmed and sent");
  assert.ok(!gl.calls.some((c) => c.url.includes("api.github.com")), "never GitHub's API");
});

test("GitLab group runners become nodes too: subgroup path encoded, one per id with the projects'", async () => {
  const { poller, gl } = setup({
    config: { targets: [target({ group: "platform/team" })] },
    routes: {
      [groupRunnersPath("https://gitlab.com", "platform/team")]: [
        runner(1, { description: "shared", online: true }),
        runner(3, { description: "group-3", online: false, status: "offline" }),
      ],
      [groupProjectsPath("https://gitlab.com", "platform/team")]: [],
      [runnersPath("https://gitlab.com", "group/proj")]: [
        runner(1, { description: "shared again", online: false }),
        runner(2, { description: "proj-2", online: true }),
      ],
      [jobsPath("https://gitlab.com", "group/proj")]: [],
      [runnerJobsPath("https://gitlab.com", 1)]: [],
      [runnerJobsPath("https://gitlab.com", 2)]: [],
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.equal(t.error, null);
  assert.deepEqual(
    t.nodes.map((n) => [n.name, n.ready, n.slotsFixed, n.runner, n.usage]),
    [
      ["group-3", false, 1, true, null],
      ["proj-2", true, 1, true, null],
      ["shared", true, 1, true, null],
    ],
    "each runner id once, and the group's answer for it comes first",
  );
  const groupCall = gl.calls.find((c) => c.url.includes("/groups/"));
  assert.equal(
    groupCall.url,
    "https://gitlab.com/api/v4/groups/platform%2Fteam/runners?per_page=100",
    "a subgroup is one encoded path",
  );
  assert.equal(groupCall.headers["PRIVATE-TOKEN"], "gl-token");
});

test("GitLab instance runners become nodes too: one per id with the group's and projects'", async () => {
  const { poller, gl } = setup({
    config: { targets: [target({ group: "platform", instance: true })] },
    routes: {
      [instanceRunnersPath("https://gitlab.com")]: [
        runner(1, { description: "shared", online: true }),
        runner(4, { description: "instance-4", online: false, status: "offline" }),
      ],
      [groupRunnersPath("https://gitlab.com", "platform")]: [
        runner(1, { description: "shared again", online: false }),
        runner(2, { description: "group-2", online: true }),
      ],
      [groupProjectsPath("https://gitlab.com", "platform")]: [],
      [runnersPath("https://gitlab.com", "group/proj")]: [
        runner(2, { description: "proj-2 again", online: true }),
        runner(3, { description: "proj-3", online: true }),
      ],
      [jobsPath("https://gitlab.com", "group/proj")]: [],
      [runnerJobsPath("https://gitlab.com", 1)]: [],
      [runnerJobsPath("https://gitlab.com", 2)]: [],
      [runnerJobsPath("https://gitlab.com", 3)]: [],
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.equal(t.error, null);
  assert.deepEqual(
    t.nodes.map((n) => [n.name, n.ready]),
    [
      ["group-2", true],
      ["instance-4", false],
      ["proj-3", true],
      ["shared", true],
    ],
    "each runner id once, and the instance's answer for it comes first",
  );
  assert.equal(gl.calls[0].url, instanceRunnersPath("https://gitlab.com"));
  assert.equal(gl.calls[0].headers["PRIVATE-TOKEN"], "gl-token");
});

test("an instance-only GitLab target gets its online runners' jobs, and never GitHub's", async () => {
  const { poller, gl } = setup({
    config: { targets: [target({ repos: [], instance: true })] },
    routes: {
      [instanceRunnersPath("https://gitlab.com")]: [runner(1, { description: "instance-1" })],
      [runnerJobsPath("https://gitlab.com", 1)]: [job(5, { project: { path_with_namespace: "group/proj" } })],
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.deepEqual(
    t.nodes.map((n) => n.name),
    ["instance-1"],
  );
  assert.deepEqual(
    Object.values(poller.state.jobs)
      .flat()
      .map((j) => j.id),
    [5],
    "what the instance's runner is running",
  );
  assert.deepEqual(
    gl.calls.map((c) => c.url),
    [instanceRunnersPath("https://gitlab.com"), runnerJobsPath("https://gitlab.com", 1)],
    "the instance's runners, then what they run; never GitHub's API",
  );
});

test("a failing GitLab instance keeps the projects' runners", async () => {
  const { poller } = setup({
    config: { targets: [target({ instance: true })] },
    routes: {
      [instanceRunnersPath("https://gitlab.com")]: (res) => res(401, {}),
      [runnersPath("https://gitlab.com", "group/proj")]: [runner(1, { description: "proj-1" })],
      [jobsPath("https://gitlab.com", "group/proj")]: [],
      [runnerJobsPath("https://gitlab.com", 1)]: [],
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.match(t.error, /instance/);
  assert.match(t.error, /check GITLAB_TOKEN/);
  assert.deepEqual(
    t.nodes.map((n) => n.name),
    ["proj-1"],
  );
});

test("a failing GitLab project keeps the instance's runners", async () => {
  const { poller } = setup({
    config: { targets: [target({ instance: true })] },
    routes: {
      [instanceRunnersPath("https://gitlab.com")]: [runner(9, { description: "instance-9" })],
      [runnersPath("https://gitlab.com", "group/proj")]: (res) => res(500, {}),
      [jobsPath("https://gitlab.com", "group/proj")]: (res) => res(500, {}),
      [runnerJobsPath("https://gitlab.com", 9)]: [],
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.match(t.error, /group\/proj/);
  assert.deepEqual(
    t.nodes.map((n) => n.name),
    ["instance-9"],
  );
});

test("every GitLab runner source failing is an error", async () => {
  const { poller } = setup({
    config: { targets: [target({ instance: true })] },
    routes: {
      [instanceRunnersPath("https://gitlab.com")]: (res) => res(500, {}),
      [runnersPath("https://gitlab.com", "group/proj")]: (res) => res(500, {}),
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, false);
  assert.match(t.error, /instance/);
});

test("a group-only GitLab target gets its group's projects' jobs, a subgroup encoded", async () => {
  const { poller, gl } = setup({
    config: { targets: [target({ repos: [], group: "platform/team" })] },
    routes: {
      [groupRunnersPath("https://gitlab.com", "platform/team")]: [runner(1, { description: "group-1" })],
      [groupProjectsPath("https://gitlab.com", "platform/team")]: [
        { id: 1, path_with_namespace: "platform/team/app" },
        { id: 2, namespace: { full_path: "platform/team" }, path: "web" },
      ],
      [jobsPath("https://gitlab.com", "platform/team/app")]: [job(1)],
      [jobsPath("https://gitlab.com", "platform/team/web")]: [job(2, { created_at: "2026-01-10T12:00:00Z" })],
      [runnerJobsPath("https://gitlab.com", 1)]: [],
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.equal(t.error, null);
  assert.deepEqual(
    t.nodes.map((n) => n.name),
    ["group-1"],
  );
  assert.deepEqual(Object.keys(poller.state.jobs).sort(), ["platform/team/app", "platform/team/web"]);
  const app = poller.state.jobs["platform/team/app"][0];
  assert.equal(app.id, 1);
  assert.equal(app.label, "gl-runner", "the target's label");
  assert.equal(app.targetId, "gl1", "the target's id");
  assert.equal(
    poller.state.jobs["platform/team/web"][0].id,
    2,
    "the namespace and path when path_with_namespace is absent",
  );
  const projectsCall = gl.calls.find((c) => c.url.includes("/projects?"));
  assert.equal(
    projectsCall.url,
    "https://gitlab.com/api/v4/groups/platform%2Fteam/projects?per_page=100&include_subgroups=true&archived=false&order_by=last_activity_at&sort=desc&simple=true",
    "a subgroup is one encoded path; the query bounds archived and huge answers",
  );
  assert.equal(projectsCall.headers["PRIVATE-TOKEN"], "gl-token");
  assert.ok(!gl.calls.some((c) => c.url.includes("api.github.com")), "never GitHub's API");
});

test("a GitLab group is read for at most 50 projects, newest activity first", async () => {
  const projects = Array.from({ length: 60 }, (_, i) => ({
    path_with_namespace: `platform/p${i + 1}`,
  }));
  /** @type {Record<string, any>} */
  const routes = {
    [groupRunnersPath("https://gitlab.com", "platform")]: [],
    [groupProjectsPath("https://gitlab.com", "platform")]: projects,
  };
  for (let i = 1; i <= 50; i++) routes[jobsPath("https://gitlab.com", `platform/p${i}`)] = [job(i)];
  const { poller, gl } = setup({
    config: { targets: [target({ repos: [], group: "platform" })] },
    routes,
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.equal(t.error, null, "the 51st project was not asked");
  assert.equal(Object.keys(poller.state.jobs).length, 50);
  assert.equal(poller.state.jobs["platform/p1"][0].id, 1);
  assert.equal(poller.state.jobs["platform/p51"], undefined);
  assert.equal(gl.calls.filter((c) => c.url.includes("/jobs?")).length, 50, "only the first 50 of the page are read");
});

test("a project listed by repos and group yields one copy of each job", async () => {
  const { poller, gl } = setup({
    config: { targets: [target({ group: "platform" })] },
    routes: {
      [groupRunnersPath("https://gitlab.com", "platform")]: [],
      [groupProjectsPath("https://gitlab.com", "platform")]: [
        { path_with_namespace: "group/proj" },
        { path_with_namespace: "platform/other" },
      ],
      [runnersPath("https://gitlab.com", "group/proj")]: [],
      [jobsPath("https://gitlab.com", "group/proj")]: [job(1), job(2, { created_at: "2026-01-10T12:00:00Z" })],
      [jobsPath("https://gitlab.com", "platform/other")]: [],
    },
  });
  await poller.pollOnce();
  assert.deepEqual(
    poller.state.jobs["group/proj"].map((j) => j.id),
    [2, 1],
    "newest first, one copy each",
  );
  assert.equal(
    gl.calls.filter((c) => c.url === jobsPath("https://gitlab.com", "group/proj")).length,
    1,
    "the project's jobs were asked for once",
  );
});

test("a failing GitLab group projects call keeps the projects' runners and jobs", async () => {
  const { poller } = setup({
    config: { targets: [target({ group: "platform" })] },
    routes: {
      [groupRunnersPath("https://gitlab.com", "platform")]: [runner(9, { description: "group-9" })],
      [runnersPath("https://gitlab.com", "group/proj")]: [runner(1, { description: "proj-1" })],
      [groupProjectsPath("https://gitlab.com", "platform")]: (res) => res(500, {}),
      [jobsPath("https://gitlab.com", "group/proj")]: [job(1)],
      [runnerJobsPath("https://gitlab.com", 1)]: [],
      [runnerJobsPath("https://gitlab.com", 9)]: [],
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.match(t.error, /group platform/);
  assert.deepEqual(
    t.nodes.map((n) => n.name),
    ["group-9", "proj-1"],
  );
  assert.deepEqual(
    poller.state.jobs["group/proj"].map((j) => j.id),
    [1],
    "the repo's jobs are kept",
  );
});

test("a failing GitLab group projects call keeps the group's last good jobs", async () => {
  const routes = {
    [groupRunnersPath("https://gitlab.com", "platform")]: [],
    [groupProjectsPath("https://gitlab.com", "platform")]: [{ path_with_namespace: "platform/app" }],
    [jobsPath("https://gitlab.com", "platform/app")]: [job(1)],
  };
  const { poller } = setup({
    config: { targets: [target({ repos: [], group: "platform" })] },
    routes,
  });
  await poller.pollOnce();
  assert.deepEqual(
    poller.state.jobs["platform/app"].map((j) => j.id),
    [1],
  );
  routes[groupProjectsPath("https://gitlab.com", "platform")] = (res) => res(500, {});
  routes[jobsPath("https://gitlab.com", "platform/app")] = (res) => res(500, {});
  await poller.pollOnce();
  assert.deepEqual(
    poller.state.jobs["platform/app"].map((j) => j.id),
    [1],
    "the last good list is kept when the group and the project both fail",
  );
});

test("one failing GitLab group project keeps the others", async () => {
  const { poller } = setup({
    config: { targets: [target({ repos: [], group: "platform" })] },
    routes: {
      [groupRunnersPath("https://gitlab.com", "platform")]: [],
      [groupProjectsPath("https://gitlab.com", "platform")]: [
        { path_with_namespace: "platform/app" },
        { path_with_namespace: "platform/web" },
      ],
      [jobsPath("https://gitlab.com", "platform/app")]: [job(1)],
      [jobsPath("https://gitlab.com", "platform/web")]: (res) => res(500, {}),
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.match(t.error, /platform\/web/);
  assert.deepEqual(
    poller.state.jobs["platform/app"].map((j) => j.id),
    [1],
  );
  assert.equal(poller.state.jobs["platform/web"], undefined);
});

test("a failing GitLab group keeps the projects' runners", async () => {
  const { poller } = setup({
    config: { targets: [target({ group: "platform" })] },
    routes: {
      [groupRunnersPath("https://gitlab.com", "platform")]: (res) => res(500, {}),
      [runnersPath("https://gitlab.com", "group/proj")]: [runner(1, { description: "proj-1" })],
      [jobsPath("https://gitlab.com", "group/proj")]: [],
      [runnerJobsPath("https://gitlab.com", 1)]: [],
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.match(t.error, /group platform/);
  assert.deepEqual(
    t.nodes.map((n) => n.name),
    ["proj-1"],
  );
});

test("a failing GitLab project keeps the group's runners", async () => {
  const { poller } = setup({
    config: { targets: [target({ group: "platform" })] },
    routes: {
      [groupRunnersPath("https://gitlab.com", "platform")]: [runner(9, { description: "group-9" })],
      [runnersPath("https://gitlab.com", "group/proj")]: (res) => res(500, {}),
      [jobsPath("https://gitlab.com", "group/proj")]: (res) => res(500, {}),
      [runnerJobsPath("https://gitlab.com", 9)]: [],
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.match(t.error, /group\/proj/);
  assert.deepEqual(
    t.nodes.map((n) => n.name),
    ["group-9"],
  );
});

test("a group-only target whose group fails is an error, and a 401 says to check the token", async () => {
  for (const status of [401, 500]) {
    const { poller } = setup({
      config: { targets: [target({ repos: [], group: "platform" })] },
      routes: { [groupRunnersPath("https://gitlab.com", "platform")]: (res) => res(status, {}) },
    });
    await poller.pollOnce();
    const [t] = poller.state.targets;
    assert.equal(t.ok, false);
    assert.match(t.error, new RegExp(`GitLab ${status}.*platform`));
    if (status === 401) assert.match(t.error, /check GITLAB_TOKEN/);
  }
});

test("GitLab jobs become the poller's jobs: running and pending, target-id'd and labelled", async () => {
  const { poller } = setup({
    routes: {
      [runnersPath("https://gitlab.com", "group/proj")]: [runner(1)],
      [runnerJobsPath("https://gitlab.com", 1)]: [],
      [jobsPath("https://gitlab.com", "group/proj")]: [
        job(1, { status: "running", name: "rspec", stage: "test", ref: "feature/x" }),
        job(2, {
          status: "pending",
          ref: "refs/merge-requests/12/head",
          created_at: "2026-01-10T11:05:00Z",
          started_at: null,
        }),
      ],
    },
  });
  await poller.pollOnce();
  const jobs = poller.state.jobs["group/proj"];
  assert.deepEqual(
    jobs.map((j) => j.id),
    [2, 1],
    "newest first",
  );
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const run = byId.get(1);
  assert.equal(run.status, "in_progress");
  assert.equal(run.conclusion, null);
  assert.equal(run.runId, 99);
  assert.equal(run.name, "rspec");
  assert.equal(run.workflow, "test");
  assert.equal(run.title, "feature/x");
  assert.equal(run.branch, "feature/x");
  assert.equal(run.sha, null);
  assert.equal(run.attempt, 1);
  assert.equal(run.event, "push");
  assert.equal(run.actor, undefined);
  assert.deepEqual(run.author, { kind: "human", name: "someone", login: "" }, "from the branch alone");
  assert.deepEqual(run.labels, ["gl-runner"]);
  assert.equal(run.label, "gl-runner");
  assert.equal(run.targetId, "gl1");
  assert.equal(run.runner, "linux-4");
  assert.equal(run.url, "https://gitlab.com/group/proj/-/jobs/1");
  assert.deepEqual(run.steps, []);
  assert.equal(run.createdAt, "2026-01-10T11:00:00Z");
  assert.equal(run.startedAt, "2026-01-10T11:01:00Z");
  assert.equal(run.completedAt, null);
  const waiting = byId.get(2);
  assert.equal(waiting.status, "queued");
  assert.equal(waiting.pr, 12, "a merge-request ref names its PR");
  assert.equal(waiting.startedAt, null);
  assert.equal(waiting.completedAt, null);
});

test("GitLab job details fill sha, title, actor and author: human, bot and agent", async () => {
  const { poller } = setup({
    routes: {
      [runnersPath("https://gitlab.com", "group/proj")]: [runner(1)],
      [runnerJobsPath("https://gitlab.com", 1)]: [],
      [jobsPath("https://gitlab.com", "group/proj")]: [
        job(1, {
          ref: "main",
          commit: { id: "abc123", title: "Fix the widget", message: "Fix the widget" },
          user: { username: "dev", bot: false },
        }),
        job(2, {
          ref: "main",
          created_at: "2026-01-10T11:02:00Z",
          commit: { id: "def456", title: "Bump deps", message: "Bump deps" },
          user: { username: "renovate", bot: true },
        }),
        job(3, {
          ref: "claude/fix-x",
          created_at: "2026-01-10T11:03:00Z",
          commit: { id: "fed789", title: "Agent fix", message: "Agent fix" },
          user: { username: "nir", bot: false },
        }),
        job(4, {
          ref: "main",
          created_at: "2026-01-10T11:04:00Z",
          pipeline: { id: 99, sha: "pipeline-sha" },
        }),
      ],
    },
  });
  await poller.pollOnce();
  const byId = new Map(poller.state.jobs["group/proj"].map((j) => [j.id, j]));
  const human = byId.get(1);
  assert.equal(human.sha, "abc123", "the commit's id");
  assert.equal(human.title, "Fix the widget", "the commit's title, not the ref");
  assert.equal(human.actor, "dev", "the user who started it");
  assert.deepEqual(human.author, { kind: "human", name: "dev", login: "dev" });
  const bot = byId.get(2);
  assert.equal(bot.actor, "renovate");
  assert.deepEqual(
    bot.author,
    { kind: "bot", name: "Renovate", login: "renovate" },
    "user.bot is a bot, named by the shared table",
  );
  const agent = byId.get(3);
  assert.deepEqual(
    agent.author,
    { kind: "agent", name: "Claude", login: "nir" },
    "a claude/ branch is Claude, even under a person's login",
  );
  const fromPipeline = byId.get(4);
  assert.equal(fromPipeline.sha, "pipeline-sha", "the pipeline's sha when there is no commit");
  assert.equal(fromPipeline.title, "main", "the ref when there is no commit");
  assert.equal(fromPipeline.actor, undefined);
});

test("a GitLab job without commit or user keeps the ref and the branch author", async () => {
  const { poller } = setup({
    routes: {
      [runnersPath("https://gitlab.com", "group/proj")]: [],
      [jobsPath("https://gitlab.com", "group/proj")]: [job(1, { ref: "feature/x" })],
    },
  });
  await poller.pollOnce();
  const [run] = poller.state.jobs["group/proj"];
  assert.equal(run.title, "feature/x");
  assert.equal(run.sha, null);
  assert.equal(run.actor, undefined);
  assert.deepEqual(run.author, { kind: "human", name: "someone", login: "" }, "from the branch alone");
});

test("a GitLab job's created time: its own, else started minus queued, else the pipeline's", async () => {
  const { poller } = setup({
    routes: {
      [runnersPath("https://gitlab.com", "group/proj")]: [],
      [jobsPath("https://gitlab.com", "group/proj")]: [
        job(1, {
          created_at: null,
          started_at: "2026-01-10T11:01:00Z",
          queued_duration: 42.5,
          pipeline: { id: 99, created_at: "2026-01-10T10:00:00Z" },
        }),
        job(2, {
          created_at: null,
          started_at: null,
          queued_duration: 30,
          pipeline: { id: 99, created_at: "2026-01-10T10:00:00Z" },
        }),
        job(3, {
          created_at: "2026-01-10T09:00:00Z",
          started_at: "2026-01-10T11:01:00Z",
          queued_duration: 60,
          pipeline: { id: 99, created_at: "2026-01-10T10:00:00Z" },
        }),
      ],
    },
  });
  await poller.pollOnce();
  const byId = new Map(poller.state.jobs["group/proj"].map((j) => [j.id, j]));
  assert.equal(
    byId.get(1).createdAt,
    "2026-01-10T11:00:17.500Z",
    "started_at minus queued_duration seconds when created_at is absent",
  );
  assert.equal(byId.get(2).createdAt, "2026-01-10T10:00:00Z", "the pipeline's when it never started");
  assert.equal(byId.get(3).createdAt, "2026-01-10T09:00:00Z", "GitLab's own created_at wins over both");
});

test("a GitLab job's branch: its ref, else the pipeline's, else empty", async () => {
  const { poller } = setup({
    routes: {
      [runnersPath("https://gitlab.com", "group/proj")]: [],
      [jobsPath("https://gitlab.com", "group/proj")]: [
        job(1, { ref: "feature/x", pipeline: { id: 99, ref: "pipeline-ref" } }),
        job(2, { ref: null, pipeline: { id: 99, ref: "pipeline-ref" } }),
        job(3, { ref: null, pipeline: { id: 99 } }),
      ],
    },
  });
  await poller.pollOnce();
  const branches = Object.fromEntries(poller.state.jobs["group/proj"].map((j) => [j.id, j.branch]));
  assert.deepEqual(branches, { 1: "feature/x", 2: "pipeline-ref", 3: "" });
});

test("a runner-queue GitLab job gets the same created time and branch fallbacks", async () => {
  const { poller } = setup({
    config: { targets: [target({ repos: [], instance: true })] },
    routes: {
      [instanceRunnersPath("https://gitlab.com")]: [runner(3, { description: "linux-3" })],
      [runnerJobsPath("https://gitlab.com", 3)]: [
        job(5, {
          project: { path_with_namespace: "group/proj" },
          created_at: null,
          started_at: "2026-01-10T11:01:00Z",
          queued_duration: 10,
          ref: null,
          pipeline: { id: 99, ref: "pipeline-ref", created_at: "2026-01-10T10:00:00Z" },
        }),
      ],
    },
  });
  await poller.pollOnce();
  const [run] = Object.values(poller.state.jobs).flat();
  assert.equal(run.createdAt, "2026-01-10T11:00:50.000Z", "started_at minus the queue wait");
  assert.equal(run.branch, "pipeline-ref", "the pipeline's ref when the job has none");
});

test("a finished GitLab job is completed with its conclusion; canceled and skipped too", async () => {
  const { poller } = setup({
    routes: {
      [runnersPath("https://gitlab.com", "group/proj")]: [runner(1)],
      [runnerJobsPath("https://gitlab.com", 1)]: [],
      [jobsPath("https://gitlab.com", "group/proj")]: [
        job(1, { status: "success", finished_at: "2026-01-10T11:10:00Z" }),
        job(2, { status: "failed", finished_at: "2026-01-10T11:11:00Z" }),
        job(3, { status: "canceled" }),
        job(4, { status: "skipped" }),
        job(5, { status: "manual", started_at: null }),
      ],
    },
  });
  await poller.pollOnce();
  const byId = new Map(poller.state.jobs["group/proj"].map((j) => [j.id, j]));
  const brief = (id) => [byId.get(id).status, byId.get(id).conclusion];
  assert.deepEqual(brief(1), ["completed", "success"]);
  assert.deepEqual(brief(2), ["completed", "failure"]);
  assert.deepEqual(brief(3), ["completed", "cancelled"]);
  assert.deepEqual(brief(4), ["completed", "skipped"]);
  assert.deepEqual(brief(5), ["manual", null], "another status stays as GitLab wrote it");
  assert.equal(byId.get(1).completedAt, "2026-01-10T11:10:00Z");
});

test("a GitLab merge request's merge ref gives the PR number too", async () => {
  const { poller } = setup({
    routes: {
      [runnersPath("https://gitlab.com", "group/proj")]: [],
      [jobsPath("https://gitlab.com", "group/proj")]: [
        job(1, { ref: "refs/merge-requests/7/merge" }),
        job(2, { ref: "refs/heads/main" }),
      ],
    },
  });
  await poller.pollOnce();
  const pr = Object.fromEntries(poller.state.jobs["group/proj"].map((j) => [j.id, j.pr]));
  assert.deepEqual(pr, { 1: 7, 2: null });
});

test("GitLab jobs are de-duplicated by id, newest first", async () => {
  const { poller } = setup({
    routes: {
      [runnersPath("https://gitlab.com", "group/proj")]: [],
      [jobsPath("https://gitlab.com", "group/proj")]: [
        job(1, { name: "first", created_at: "2026-01-10T09:00:00Z" }),
        job(2, { created_at: "2026-01-10T10:00:00Z" }),
        job(1, { name: "again", created_at: "2026-01-10T11:00:00Z" }),
      ],
    },
  });
  await poller.pollOnce();
  const jobs = poller.state.jobs["group/proj"];
  assert.deepEqual(
    jobs.map((j) => j.id),
    [2, 1],
  );
  assert.equal(jobs.find((j) => j.id === 1).name, "first", "the first answer for an id is kept");
});

test("one failing GitLab project keeps another's jobs", async () => {
  const { poller } = setup({
    config: { targets: [target({ repos: ["group/app", "group/web"] })] },
    routes: {
      [runnersPath("https://gitlab.com", "group/app")]: [runner(1)],
      [runnerJobsPath("https://gitlab.com", 1)]: [],
      [runnersPath("https://gitlab.com", "group/web")]: (res) => res(500, { message: "boom" }),
      [jobsPath("https://gitlab.com", "group/app")]: [job(1)],
      [jobsPath("https://gitlab.com", "group/web")]: (res) => res(500, { message: "boom" }),
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.match(t.error, /group\/web/);
  assert.deepEqual(
    poller.state.jobs["group/app"].map((j) => j.id),
    [1],
  );
  assert.equal(poller.state.jobs["group/web"], undefined);
});

test("one failing GitLab project keeps the others, named in a warning", async () => {
  const { poller } = setup({
    config: { targets: [target({ repos: ["group/app", "group/web"] })] },
    routes: {
      [runnersPath("https://gitlab.com", "group/app")]: [runner(1, { description: "app-1" })],
      [runnerJobsPath("https://gitlab.com", 1)]: [],
      [runnersPath("https://gitlab.com", "group/web")]: (res) => res(500, { message: "boom" }),
      [jobsPath("https://gitlab.com", "group/app")]: [],
      [jobsPath("https://gitlab.com", "group/web")]: [],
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
    routes: {
      [runnersPath("https://gitlab.example.com", "group/proj")]: [runner(1)],
      [jobsPath("https://gitlab.example.com", "group/proj")]: [],
      [runnerJobsPath("https://gitlab.example.com", 1)]: [],
    },
  });
  await poller.pollOnce();
  assert.equal(poller.state.targets[0].ok, true);
  assert.equal(gl.calls[0].url, "https://gitlab.example.com/api/v4/projects/group%2Fproj/runners?per_page=100");
  assert.equal(gl.calls[1].url, "https://gitlab.example.com/api/v4/projects/group%2Fproj/jobs?per_page=100");
});

test("a GitLab repo is left out of GitHub polling; a GitHub target's repo is not", async () => {
  const gh = fakeGitHub({ [runsPath("acme/app")]: { workflow_runs: [] } });
  const gl = fakeGitLab({
    [runnersPath("https://gitlab.com", "group/proj")]: [],
    [jobsPath("https://gitlab.com", "group/proj")]: [job(7)],
  });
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
  assert.deepEqual(
    poller.state.jobs["group/proj"].map((j) => j.id),
    [7],
    "GitLab's own jobs are still kept",
  );
});

test("an online runner's running job shows up: its description, in_progress, target id and label", async () => {
  const { poller, gl } = setup({
    config: { targets: [target({ repos: [], instance: true })] },
    routes: {
      [instanceRunnersPath("https://gitlab.com")]: [runner(3, { description: "linux-3" })],
      [runnerJobsPath("https://gitlab.com", 3)]: [
        job(5, {
          project: { path_with_namespace: "group/proj" },
          ref: "refs/merge-requests/12/head",
          commit: { id: "abc123", title: "Fix it", message: "Fix it" },
          user: { username: "dev", bot: false },
        }),
      ],
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.equal(t.error, null);
  const all = Object.values(poller.state.jobs).flat();
  assert.deepEqual(
    all.map((j) => j.id),
    [5],
  );
  const run = all[0];
  assert.equal(run.runner, "linux-3", "the runner's description");
  assert.equal(run.status, "in_progress");
  assert.equal(run.conclusion, null);
  assert.equal(run.targetId, "gl1");
  assert.equal(run.label, "gl-runner");
  assert.equal(run.runId, 99, "the pipeline id");
  assert.equal(run.workflow, "test", "the stage");
  assert.equal(run.pr, 12, "a merge-request ref names its PR");
  assert.equal(run.sha, "abc123", "the commit");
  assert.equal(run.actor, "dev");
  assert.equal(run.title, "Fix it");
  assert.equal(run.startedAt, "2026-01-10T11:01:00Z");
  assert.equal(run.completedAt, null);
  assert.equal(run.url, "https://gitlab.com/group/proj/-/jobs/5");
  const call = gl.calls.find((c) => c.url === runnerJobsPath("https://gitlab.com", 3));
  assert.equal(call.headers["PRIVATE-TOKEN"], "gl-token", "the same token");
  assert.ok(!gl.calls.some((c) => c.url.includes("api.github.com")), "never GitHub's API");
});

test("offline runners are not asked, and at most 20 online ones are", async () => {
  const list = Array.from({ length: 25 }, (_, i) => runner(i + 1, { description: `r-${i + 1}` }));
  list.push(runner(99, { description: "sleeping", online: false, status: "offline" }));
  /** @type {Record<string, any>} */
  const routes = { [instanceRunnersPath("https://gitlab.com")]: list };
  for (let i = 1; i <= 25; i++) routes[runnerJobsPath("https://gitlab.com", i)] = [];
  const { poller, gl } = setup({ config: { targets: [target({ repos: [], instance: true })] }, routes });
  await poller.pollOnce();
  const asked = gl.calls.filter((c) => c.url.includes("?status=running"));
  assert.equal(asked.length, 20, "at most 20 online runners are asked");
  assert.ok(!asked.some((c) => c.url.includes("/runners/99/")), "an offline runner is not asked");
});

test("a job listed by a project and by its runner appears once, the project's copy first", async () => {
  const { poller } = setup({
    routes: {
      [runnersPath("https://gitlab.com", "group/proj")]: [runner(4, { description: "linux-4" })],
      [jobsPath("https://gitlab.com", "group/proj")]: [
        job(7, { name: "from-project", project: { path_with_namespace: "group/proj" } }),
      ],
      [runnerJobsPath("https://gitlab.com", 4)]: [
        job(7, { name: "from-runner", project: { path_with_namespace: "group/proj" } }),
      ],
    },
  });
  await poller.pollOnce();
  const copies = Object.values(poller.state.jobs)
    .flat()
    .filter((j) => j.id === 7);
  assert.equal(copies.length, 1, "once");
  assert.equal(copies[0].name, "from-project", "the project's answer wins");
});

test("a failing runner call keeps the others, named in the warning", async () => {
  const { poller } = setup({
    config: { targets: [target({ repos: [], instance: true })] },
    routes: {
      [instanceRunnersPath("https://gitlab.com")]: [runner(1, { description: "a" }), runner(2, { description: "b" })],
      [runnerJobsPath("https://gitlab.com", 1)]: (res) => res(500, {}),
      [runnerJobsPath("https://gitlab.com", 2)]: [job(9, { project: { path_with_namespace: "group/proj" } })],
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.match(t.error, /runner 1/);
  assert.deepEqual(
    Object.values(poller.state.jobs)
      .flat()
      .map((j) => j.id),
    [9],
    "the other runner's job is kept",
  );
});

test("a runner 401 says to check GITLAB_TOKEN", async () => {
  const { poller } = setup({
    config: { targets: [target({ repos: [], instance: true })] },
    routes: {
      [instanceRunnersPath("https://gitlab.com")]: [runner(2, { description: "b" })],
      [runnerJobsPath("https://gitlab.com", 2)]: (res) => res(401, {}),
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true, "a runner's failure is a warning, not the target's");
  assert.match(t.error, /runner 2/);
  assert.match(t.error, /check GITLAB_TOKEN/);
});

test("GitLab project jobs follow x-next-page: both pages, the second with page=2", async () => {
  const first = jobsPath("https://gitlab.com", "group/proj");
  const second = `${first}&page=2`;
  const { poller, gl } = setup({
    routes: {
      [runnersPath("https://gitlab.com", "group/proj")]: [],
      [first]: (res) => res(200, [job(1)], { "x-next-page": "2" }),
      [second]: (res) => res(200, [job(2, { created_at: "2026-01-10T12:00:00Z" })], { "x-next-page": "" }),
    },
  });
  await poller.pollOnce();
  assert.deepEqual(
    poller.state.jobs["group/proj"].map((j) => j.id),
    [2, 1],
    "jobs from both pages, newest first",
  );
  assert.equal(gl.calls[1].url, first, "the first page is the base path");
  assert.equal(gl.calls[2].url, second, "x-next-page is appended as page=2, keeping the query");
});

test("GitLab list pages are capped at five, even when the server always says there is more", async () => {
  const base = jobsPath("https://gitlab.com", "group/proj");
  /** @type {Record<string, any>} */
  const routes = { [runnersPath("https://gitlab.com", "group/proj")]: [] };
  for (let page = 1; page <= 5; page++) {
    const url = page === 1 ? base : `${base}&page=${page}`;
    routes[url] = (res) => res(200, [job(page)], { "x-next-page": String(page + 1) });
  }
  const { poller, gl } = setup({ routes });
  await poller.pollOnce();
  const asked = gl.calls.filter((c) => c.url.startsWith(base)).map((c) => c.url);
  assert.deepEqual(
    asked,
    [base, `${base}&page=2`, `${base}&page=3`, `${base}&page=4`, `${base}&page=5`],
    "five pages at most (500 items)",
  );
  assert.deepEqual(
    poller.state.jobs["group/proj"].map((j) => j.id).sort((a, b) => a - b),
    [1, 2, 3, 4, 5],
  );
});

test("a failing GitLab second page is the source's readable error, with no partial list", async () => {
  const first = jobsPath("https://gitlab.com", "group/proj");
  const { poller } = setup({
    routes: {
      [runnersPath("https://gitlab.com", "group/proj")]: [],
      [first]: (res) => res(200, [job(1)], { "x-next-page": "2" }),
      [`${first}&page=2`]: (res) => res(500, {}),
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true, "the runners answered, so the target is a warning");
  assert.match(t.error, /GitLab 500 on group\/proj/);
  assert.equal(poller.state.jobs["group/proj"], undefined, "the first page is not kept on its own");
});

test("GitLab instance runners follow x-next-page too", async () => {
  const base = instanceRunnersPath("https://gitlab.com");
  const { poller, gl } = setup({
    config: { targets: [target({ repos: [], instance: true })] },
    routes: {
      [base]: (res) => res(200, [runner(1, { description: "a" })], { "x-next-page": "2" }),
      [`${base}&page=2`]: (res) => res(200, [runner(2, { description: "b" })], { "x-next-page": "" }),
      [runnerJobsPath("https://gitlab.com", 1)]: [],
      [runnerJobsPath("https://gitlab.com", 2)]: [],
    },
  });
  await poller.pollOnce();
  assert.deepEqual(
    poller.state.targets[0].nodes.map((n) => n.name),
    ["a", "b"],
    "runners from both pages",
  );
  assert.equal(gl.calls[1].url, `${base}&page=2`, "the second page keeps the query string");
});

test("a nested GitLab project path polls whole: owner is the namespace, name the last segment", async () => {
  const full = "group/sub/project";
  const { poller, gl } = setup({
    config: { targets: [target({ repos: [full] })] },
    routes: {
      [runnersPath("https://gitlab.com", full)]: [runner(1, { description: "nested-1" })],
      [jobsPath("https://gitlab.com", full)]: [job(1)],
      [runnerJobsPath("https://gitlab.com", 1)]: [],
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.equal(t.error, null);
  assert.deepEqual(
    t.nodes.map((n) => n.name),
    ["nested-1"],
    "the nested project's runners are the target's nodes",
  );
  assert.deepEqual(Object.keys(poller.state.jobs), [full], "its jobs stay under the whole path");
  const [repo] = poller.state.repos;
  assert.deepEqual(
    [repo.owner, repo.name, `${repo.owner}/${repo.name}`, repo.url],
    ["group/sub", "project", full, `https://gitlab.com/${full}`],
    "owner is every segment but the last, so the full path is unchanged",
  );
  assert.deepEqual(
    gl.calls.map((c) => c.url),
    [
      runnersPath("https://gitlab.com", full),
      jobsPath("https://gitlab.com", full),
      runnerJobsPath("https://gitlab.com", 1),
    ],
  );
  assert.ok(
    gl.calls[0].url.includes("/projects/group%2Fsub%2Fproject/"),
    "the whole path is one encoded segment, slashes included",
  );
  const model = buildModel(poller.state, T0, 6 * 3600_000);
  assert.equal(model.activeRepos[0].name, "project", "the short name is the last segment");
  assert.equal(model.activeRepos[0].jobs[0].repo, "project");
});

test("a two-part GitLab project path is still group/project", async () => {
  const full = "group/proj";
  const { poller } = setup({
    routes: {
      [runnersPath("https://gitlab.com", full)]: [runner(1)],
      [jobsPath("https://gitlab.com", full)]: [],
      [runnerJobsPath("https://gitlab.com", 1)]: [],
    },
  });
  await poller.pollOnce();
  const [repo] = poller.state.repos;
  assert.deepEqual([repo.owner, repo.name], ["group", "proj"]);
  assert.equal(poller.state.targets[0].ok, true);
});
