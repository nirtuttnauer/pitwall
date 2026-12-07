// A pretend GitHub for tests and screenshots, preloaded with `node --import`: answers the
// poller's calls with no runs, and /user/repos with a few repos ($FAKE_REPOS overrides).

const iso = (hoursAgo) => new Date(Date.now() - hoursAgo * 3600e3).toISOString();
const repo = (name, hoursAgo, extra = {}) => ({
  name,
  full_name: `nirtuttnauer/${name}`,
  owner: { login: "nirtuttnauer" },
  private: false,
  archived: false,
  description: "",
  pushed_at: iso(hoursAgo),
  permissions: { admin: true, push: true, pull: true },
  ...extra,
});
const REPOS = process.env.FAKE_REPOS
  ? JSON.parse(process.env.FAKE_REPOS)
  : [
      repo("aftur", 1, { private: true, description: "The Aftur app" }),
      repo("pitwall", 2, { description: "Live status of GitHub Actions jobs on your own Kubernetes runners" }),
      repo("secret-repo", 30, { private: true, description: "A repo the Pi's token can't see" }),
      repo("dotfiles", 200, { description: "Shell and editor settings" }),
      repo("old-site", 9000, { archived: true }),
      repo("someone-elses", 5, { permissions: { admin: false, push: true, pull: true } }),
    ];

const real = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input.url);
  if (url.host !== "api.github.com") return real(input, init);
  const reply = (body, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", "x-ratelimit-remaining": "4999" },
    });
  if (url.pathname === "/user/repos") return reply(url.searchParams.get("page") === "1" ? REPOS : []);
  if (/\/actions\/runs$/.test(url.pathname)) return reply({ total_count: 0, workflow_runs: [] });
  if (/\/pulls$/.test(url.pathname)) return reply([]);
  return reply({ message: "Not Found" }, 404);
};
