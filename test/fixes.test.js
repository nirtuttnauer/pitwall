import assert from "node:assert/strict";
import { test } from "node:test";
import { fixFor, repoAccess } from "../src/fixes.js";

const runner = (...labels) => ({ labels: labels.map((name) => ({ name })) });

test("what listing a repo's runners found, from the error or the runners", () => {
  const status = (o) => repoAccess({ label: "mini", ...o }).status;
  assert.equal(status({ error: new Error("GitHub 403 on /repos/a/b/actions/runners") }), "no-admin");
  assert.equal(status({ error: new Error("GitHub 404 on /repos/a/b/actions/runners") }), "not-found");
  assert.equal(status({ error: new Error("GitHub 401 on /repos/a/b/actions/runners") }), "bad-token");
  assert.equal(status({ error: new Error("GitHub didn't answer within 10s") }), "unreachable");
  assert.equal(status({ error: "GitHub 4031 on /x" }), "unreachable");
  assert.equal(status({ runners: [] }), "no-matching-runners");
  assert.equal(status({ runners: [runner("self-hosted", "linux")] }), "no-matching-runners");
  assert.deepEqual(repoAccess({ label: "mini", runners: [runner("self-hosted", "mini"), runner("linux")] }), {
    status: "ok",
    runners: 1,
    labels: ["linux", "mini", "self-hosted"],
  });
});

test("each status that needs fixing has a plain fix; ok and unknown have none", () => {
  const no = fixFor({ repo: "acme/app", status: "no-admin" }, "mini");
  assert.equal(no.title, "Can't list its runners");
  assert.match(no.fix, /admins/);
  assert.match(no.fix, /set Bays/);
  assert.equal(no.command, "gh auth refresh -s repo");

  const gone = fixFor({ repo: "acme/app", status: "not-found" }, "mini");
  assert.equal(gone.title, "Repo not found");
  assert.equal(gone.command, "gh repo view acme/app");

  assert.equal(fixFor({ repo: "acme/app", status: "bad-token" }).command, "gh auth login");
  assert.equal(fixFor({ repo: "acme/app", status: "unreachable" }).command, undefined);

  const other = fixFor({ repo: "acme/app", status: "no-matching-runners", labels: ["linux", "self-hosted"] }, "mini");
  assert.equal(other.title, "No runner with the label mini");
  assert.match(other.fix, /Its runners have linux, self-hosted\./);
  const none = fixFor({ repo: "acme/app", status: "no-matching-runners", labels: [] }, "mini");
  assert.match(none.fix, /Org-level runners aren't listed per repo/);

  assert.equal(fixFor({ repo: "acme/app", status: "ok" }, "mini"), null);
  assert.equal(fixFor({ repo: "acme/app", status: "who-knows" }, "mini"), null);
  assert.equal(fixFor(null), null);
});
