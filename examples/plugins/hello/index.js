// A small Pitwall plugin, to copy from. Run it with:
//
//   PITWALL_PLUGINS=examples/plugins/hello/index.js npm run demo
//
// It adds a route that counts what is running, and a card under the Now screen that shows it.

export default {
  id: "hello",
  name: "Hello plugin",
  version: "1.0.0",
  setup(api) {
    api.route("GET", "summary", (_req, _res, { json }) => {
      const jobs = Object.values(api.state().jobs ?? {}).flat();
      json(200, {
        running: jobs.filter((j) => j.status === "in_progress").length,
        queued: jobs.filter((j) => j.status === "queued").length,
        demo: api.demo,
      });
    });
    let pings = 0;
    api.route("POST", "ping", (_req, _res, { json }) => json(200, { pings: ++pings }));
    api.ui(new URL("./ui.js", import.meta.url));
  },
};
