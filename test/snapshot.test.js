// pi-snapshot.sh is the contract between a target host and both pollers (src/poller.js and
// crates/core). It reads the host's real /proc files, so it runs on Linux only; elsewhere it is
// skipped. The fake kubectl answers every call with an empty list, so the test is about the
// script's own output shape and JSON, not the cluster.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";

describe("pi-snapshot.sh", { skip: process.platform !== "linux" && "reads the host's /proc: Linux only" }, () => {
  const run = (full) => {
    const dir = mkdtempSync(join(tmpdir(), "pitwall-snap-"));
    try {
      writeFileSync(join(dir, "kubectl"), "#!/bin/sh\necho '{\"items\": []}'\n", { mode: 0o755 });
      const kubeconfig = join(dir, "kubeconfig");
      writeFileSync(kubeconfig, "");
      const r = spawnSync("bash", ["pi-snapshot.sh"], {
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, KUBECONFIG: kubeconfig, FULL: full },
        encoding: "utf8",
      });
      assert.equal(r.status, 0, r.stderr);
      // One JSON object with every key the pollers read.
      const snap = JSON.parse(r.stdout);
      for (const k of ["ars", "pods", "nodes", "nodeMetrics", "podMetrics", "vitals"]) assert.ok(k in snap, k);
      assert.equal(snap.pods.items.length, 0);
      assert.ok(snap.vitals.hostname, "the host's vitals are there");
      return snap;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test("a full snapshot is one JSON object", () => {
    const snap = run("1");
    assert.deepEqual(snap.ars, { items: [] });
    assert.deepEqual(snap.nodes, { items: [] });
  });

  test("FULL=0 leaves the scale sets and nodes to the caller's last full snapshot", () => {
    const snap = run("0");
    assert.equal(snap.ars, null);
    assert.equal(snap.nodes, null);
    assert.deepEqual(snap.pods, { items: [] });
  });
});
