// The browser version's "a newer release is out": comparing versions, asking GitHub, and the
// server's /api/info and /api/check-update against a pretend GitHub.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { checksDisabled, isNewer, newerRelease, REPO } from "../src/updates.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { version: VERSION } = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8"));

test("versions compare as numbers, and a pre-release comes before its release", () => {
  assert.equal(isNewer("0.10.0", "0.9.9"), true);
  assert.equal(isNewer("v1.0.0", "0.2.0"), true);
  assert.equal(isNewer("0.3.0", "0.3.0-beta.1"), true);
  assert.equal(isNewer("0.3.0-beta.1", "0.3.0"), false);
  assert.equal(isNewer("0.2.0", "0.2.0"), false);
  assert.equal(isNewer("0.1.9", "0.2.0"), false);
  assert.equal(isNewer("nightly", "0.2.0"), false);
  assert.equal(isNewer(undefined, "0.2.0"), false);
});

const answer = (status, body) => async () => ({ status, ok: status < 300, json: async () => body });

test("asks GitHub for the latest release", async () => {
  let asked;
  const get = async (url, init) => {
    asked = { url, init };
    return answer(200, { tag_name: "v9.0.0", html_url: "https://example.com/r" })();
  };
  assert.deepEqual(await newerRelease("0.2.0", { fetch: get, api: "http://gh/" }), {
    version: "9.0.0",
    url: "https://example.com/r",
  });
  assert.equal(asked.url, `http://gh/repos/${REPO}/releases/latest`);
  assert.equal(await newerRelease("9.0.0", { fetch: answer(200, { tag_name: "v9.0.0" }) }), null);
  assert.equal(await newerRelease("0.2.0", { fetch: answer(404, {}) }), null, "nothing published yet");
  await assert.rejects(newerRelease("0.2.0", { fetch: answer(403, {}) }), /403/);
});

test("PITWALL_NO_UPDATE_CHECK turns checks off", () => {
  assert.equal(checksDisabled({}), false);
  assert.equal(checksDisabled({ PITWALL_NO_UPDATE_CHECK: "0" }), false);
  assert.equal(checksDisabled({ PITWALL_NO_UPDATE_CHECK: "1" }), true);
});

describe("the browser version's server", () => {
  let github, data, server, base;
  let latest = "v99.0.0";
  before(async () => {
    github = createServer((req, res) => {
      if (req.url !== `/repos/${REPO}/releases/latest`) return res.writeHead(404).end("{}");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ tag_name: latest, html_url: `https://example.com/${latest}` }));
    }).listen(0, "127.0.0.1");
    await new Promise((r) => github.once("listening", r));
    data = await mkdtemp(join(tmpdir(), "pitwall-updates-"));
    server = spawn(process.execPath, ["server.js"], {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: "0",
        PITWALL_DATA: data,
        PITWALL_DEMO: "0",
        PITWALL_NO_UPDATE_CHECK: "",
        PITWALL_GITHUB_API: `http://127.0.0.1:${github.address().port}`,
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    base = await new Promise((resolve) => {
      server.stdout.on("data", (b) => {
        const m = /http:\/\/localhost:(\d+)/.exec(String(b));
        if (m) resolve(`http://localhost:${m[1]}`);
      });
    });
  });
  after(async () => {
    server.kill();
    github.close();
    await rm(data, { recursive: true, force: true });
  });

  test("/api/info carries a newer release once GitHub has answered", async () => {
    let info;
    for (let i = 0; i < 50; i++) {
      info = await (await fetch(`${base}/api/info`)).json();
      if (info.updateChecked) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(info.version, VERSION);
    assert.equal(info.updateChecked, true);
    assert.deepEqual(info.update, { version: "99.0.0", url: "https://example.com/v99.0.0" });
  });

  test("Check for updates asks again", async () => {
    latest = `v${VERSION}`;
    const res = await fetch(`${base}/api/check-update`, { method: "POST" });
    assert.equal(res.status, 200);
    const info = await res.json();
    assert.equal(info.update, null);
    assert.equal(info.updateChecked, true);
  });
});
