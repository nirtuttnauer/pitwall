// A pretend cluster host for tests and screenshots: stands in for ssh, kubectl and helm so
// pi-repo.sh and pi-snapshot.sh's callers can run for real without a cluster.
// State lives in $FAKE_CLUSTER (a JSON file), so adds and removes show up in later snapshots.
//
//   ssh:     runs a repo change (OP=...) locally with these fakes first on PATH; answers a
//            snapshot (FULL=...) from the state
//   kubectl / helm: the handful of calls pi-repo.sh makes

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FILE = process.env.FAKE_CLUSTER;
const load = () => JSON.parse(readFileSync(FILE, "utf8"));
const save = (s) => writeFileSync(FILE, JSON.stringify(s, null, 2));
const out = (o) => process.stdout.write(typeof o === "string" ? o : JSON.stringify(o));
const die = (msg, code = 1) => {
  process.stderr.write(`${msg}\n`);
  process.exit(code);
};
const stdin = () => readFileSync(0, "utf8");
const repoOf = (url) => url.split("/").pop();

const [tool, ...raw] = process.argv.slice(2);
const args = raw.filter((a) => !a.startsWith("--request-timeout"));
/** Pulls "-n X" / "--namespace X" out of the arguments. */
function nsOf(list) {
  const i = list.findIndex((a) => a === "-n" || a === "--namespace");
  if (i < 0) return [null, list];
  return [list[i + 1], [...list.slice(0, i), ...list.slice(i + 2)]];
}

const arsJson = (s) => ({
  items: s.ars.map((a) => ({
    metadata: { namespace: a.ns, annotations: { "meta.helm.sh/release-name": a.release } },
    spec: {
      githubConfigUrl: a.url,
      runnerScaleSetName: a.label,
      template: { spec: { resources: { requests: { cpu: "1600m" } } } },
    },
  })),
});

if (tool === "ssh") {
  const command = args.at(-1);
  if (command.startsWith("OP=")) {
    const r = spawnSync("bash", ["-c", command], {
      stdio: "inherit",
      env: { ...process.env, PATH: `${HERE}/bin:${process.env.PATH}` },
    });
    process.exit(r.status ?? 1);
  }
  const s = load();
  if (s.unreachable) die(`ssh: connect to host ${args.at(-2)} port 22: Connection refused`, 255);
  out({
    ars: arsJson(s),
    pods: { items: [] },
    nodes: {
      items: [
        {
          metadata: {
            name: "tuttnpi",
            labels: { "kubernetes.io/arch": "arm64", "node-role.kubernetes.io/control-plane": "true" },
          },
          spec: {},
          status: {
            allocatable: { cpu: "4", memory: "8007276Ki" },
            conditions: [{ type: "Ready", status: "True" }],
          },
        },
      ],
    },
    nodeMetrics: { items: [{ metadata: { name: "tuttnpi" }, usage: { cpu: "400000000n", memory: "2003638Ki" } }] },
    podMetrics: null,
    vitals: {
      hostname: "tuttnpi",
      load: 0.4,
      cpus: 4,
      tempMilliC: 48000,
      memTotal: 8 << 30,
      memAvailable: 6 << 30,
      uptime: 86400,
      throttled: "0x0",
      k3sRestarts: 0,
    },
  });
  process.exit(0);
}

const s = load();
const [ns, rest] = nsOf(args);

if (tool === "kubectl") {
  const [verb, kind, name] = rest;
  if (verb === "get" && kind === "autoscalingrunnersets") out(arsJson(s));
  else if (verb === "get" && kind === "pods") out("x\n".repeat(s.busy?.[ns] ?? 0));
  else if (verb === "get" && kind === "namespace") process.exit(s.namespaces.includes(name) ? 0 : 1);
  else if (verb === "create" && kind === "namespace")
    out(`apiVersion: v1\nkind: Namespace\nmetadata:\n  name: ${name}\n`);
  else if (verb === "apply") {
    const file = rest[rest.indexOf("-f") + 1];
    const text = file === "-" ? stdin() : readFileSync(file, "utf8");
    if (text.includes("kind: Namespace")) {
      const n = text.match(/name: (\S+)/)[1];
      if (!s.namespaces.includes(n)) s.namespaces.push(n);
    } else {
      const doc = JSON.parse(text);
      if (!s.namespaces.includes(ns)) die(`Error from server (NotFound): namespaces "${ns}" not found`);
      if (doc.kind === "List") s.netpols[ns] = doc.items.map((p) => p.metadata.name);
      if (doc.kind === "Secret") s.secrets[ns] = [...new Set([...(s.secrets[ns] ?? []), doc.metadata.name])];
    }
    save(s);
  } else if (verb === "get" && kind === "networkpolicies")
    out({
      items: (s.netpols[ns] ?? []).map((n) => ({ metadata: { name: n, labels: {} }, spec: { podSelector: {} } })),
    });
  else if (verb === "get" && kind === "secret") {
    if (!(s.secrets[ns] ?? []).includes(name)) die(`Error from server (NotFound): secrets "${name}" not found`);
    out({ type: "Opaque", metadata: { name }, data: { github_token: "c2VjcmV0" } });
  } else if (verb === "get" && kind === "autoscalinglisteners")
    out({
      items: s.ars.map((a) => ({
        metadata: { namespace: "arc-systems", name: `${a.release}-${a.ns}-listener` },
        spec: { autoscalingRunnerSetNamespace: a.ns },
      })),
    });
  else if (verb === "get" && kind === "pod") {
    const a = s.ars.find((x) => `${x.release}-${x.ns}-listener` === name);
    const refused = a && (s.refuse ?? []).includes(repoOf(a.url));
    out({ status: { phase: "Running", containerStatuses: [{ restartCount: refused ? 2 : 0 }] } });
  } else if (verb === "logs")
    out(
      'time="2026-12-07T01:00:00Z" level=error msg="failed to create session: 404 Not Found: the token can\'t see this repo"\n',
    );
  else if (verb === "delete" && kind === "namespace") {
    s.namespaces = s.namespaces.filter((n) => n !== name);
    delete s.netpols[name];
    delete s.secrets[name];
    save(s);
  } else die(`fake kubectl: unknown call: ${raw.join(" ")}`);
  process.exit(0);
}

if (tool === "helm") {
  const [verb] = rest;
  if (verb === "get") {
    const a = s.ars.find((x) => x.ns === ns && x.release === rest[2]);
    if (!a) die(`Error: release: not found`);
    out({ githubConfigUrl: a.url, githubConfigSecret: "gh-pat", runnerScaleSetName: a.label, maxRunners: 2 });
  } else if (verb === "list")
    out(s.ars.filter((a) => a.ns === ns).map((a) => ({ name: a.release, chart: "gha-runner-scale-set-0.15.1" })));
  else if (verb === "upgrade") {
    const release = rest[2];
    const url = rest[rest.indexOf("--set") + 1].split("=")[1];
    const values = JSON.parse(readFileSync(rest[rest.indexOf("-f") + 1], "utf8"));
    if (!s.namespaces.includes(ns)) die(`Error: create: failed to create: namespaces "${ns}" not found`);
    if ((s.helmFail ?? []).includes(repoOf(url)))
      die("Error: context deadline exceeded: timed out waiting for the condition");
    s.ars = s.ars.filter((a) => a.ns !== ns);
    s.ars.push({ ns, release, url, label: values.runnerScaleSetName });
    save(s);
  } else if (verb === "uninstall") {
    s.ars = s.ars.filter((a) => !(a.ns === ns && a.release === rest[1]));
    save(s);
  } else die(`fake helm: unknown call: ${raw.join(" ")}`);
  process.exit(0);
}

die(`fake cluster: unknown tool ${tool}`);
