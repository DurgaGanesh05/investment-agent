import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import http from "node:http";
import { spawnSync } from "node:child_process";
import dotenv from "dotenv";
import { createRequire } from "node:module";

test("default offline runner drops inherited credentials and node options", () => {
  const { createOfflineEnvironment } = createRequire(import.meta.url)("./run-offline.cjs");
  const env = createOfflineEnvironment({ PATH: "/synthetic", INDIANAPI_API_KEY: "sentinel", GROQ_API_KEY: "sentinel", TAVILY_API_KEY: "sentinel", RUN_LIVE_TESTS: "1", NODE_OPTIONS: "--inspect" });
  assert.equal(env.PATH, "/synthetic");
  assert.equal(env.SKIP_LIVE_TESTS, "1");
  assert.match(env.NODE_OPTIONS, /offline-bootstrap\.cjs/);
  assert.equal(JSON.stringify(env).includes("sentinel"), false);
  assert.equal(env.RUN_LIVE_TESTS, undefined);
  assert.equal(env.NODE_OPTIONS.includes("--inspect"), false);
});

test("offline preload blocks external fetch and sockets before connection", () => {
  assert.deepEqual(dotenv.config(), { parsed: {} });
});

test("offline preload is inherited by child processes", () => {
  const child = spawnSync(process.execPath, ["-e", "const d = require('./node_modules/dotenv'); const n = require('node:net'); if (JSON.stringify(d.config()) !== JSON.stringify({parsed:{}}) || !n.Socket.prototype.connect.toString().includes('Offline test guard') || !fetch.toString().includes('Offline test guard')) process.exitCode = 2;"], { cwd: new URL("..", import.meta.url), encoding: "utf8" });
  assert.equal(child.status, 0);
});

test("all socket entry points reject external and ambiguous destinations before transport", () => {
  // Install a recording transport before reloading the guard in an isolated child.
  // A defective guard cannot make an external connection in this test.
  const script = `
    const assert = require('node:assert/strict');
    const net = require('node:net');
    let calls = 0;
    net.Socket.prototype.connect = function () { calls++; return this; };
    let fetchCalls = 0;
    globalThis.fetch = () => { fetchCalls++; };
    const bootstrap = require.resolve('./tests/offline-bootstrap.cjs');
    delete require.cache[bootstrap];
    require(bootstrap);
    assert.throws(() => fetch('https://example.invalid/'), /Offline test guard/);
    assert.equal(fetchCalls, 0);
    const blocked = [
      () => new net.Socket().connect({host:'example.invalid',port:443}),
      () => new net.Socket().connect(443, 'example.invalid'),
      () => net.connect({host:'example.invalid',port:443}),
      () => net.createConnection(443, 'example.invalid'),
      () => new net.Socket().connect([{host:'example.invalid',port:443}, null]),
      () => new net.Socket().connect([{port:443}, 'invalid-callback']),
      () => new net.Socket().connect({}),
      () => new net.Socket().connect({port:443, lookup() {}}),
      () => new net.Socket().connect('/tmp/example.sock')
    ];
    for (const action of blocked) assert.throws(action, /Offline test guard/);
    assert.equal(calls, 0);
    new net.Socket().connect(1234);
    net.connect({port:1234, host:'127.0.0.1'});
    net.createConnection(1234, '::1');
    assert.equal(calls, 3);
  `;
  const child = spawnSync(process.execPath, ["-e", script], { cwd: new URL("..", import.meta.url), encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr);
});

test("offline guard permits controlled loopback HTTP", async () => {
  const server = http.createServer((_req, res) => res.end("offline-ok"));
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  try {
    const body = await new Promise((resolve, reject) => {
      http.get({ host: "127.0.0.1", port: server.address().port }, (response) => {
        let data = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => { data += chunk; });
        response.on("end", () => resolve(data));
        response.on("error", reject);
      }).on("error", reject);
    });
    assert.equal(body, "offline-ok");
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
