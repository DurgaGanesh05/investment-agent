import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Duplex } from "node:stream";
import express from "express";

import app from "../src/app.js";
import { env, parseTrustProxy } from "../src/config/env.js";
import { createRateLimiter } from "../src/middleware/rateLimiter.js";
import { errorHandler } from "../src/middleware/errorHandler.js";

const dispatchToExpressApp = (expressApp, { method = "GET", url = "/test", remoteAddress = "10.0.0.1", headers = {} } = {}) =>
  new Promise((resolve, reject) => {
    const socket = new Duplex({ read() {}, write(_chunk, _enc, cb) { cb(); } });
    socket.remoteAddress = remoteAddress;
    const req = new http.IncomingMessage(socket);
    req.method = method;
    req.url = url;
    req.headers = { ...headers };
    req.push(null);

    const res = new http.ServerResponse(req);
    const chunks = [];
    res.write = (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    };
    res.end = (chunk) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const raw = Buffer.concat(chunks).toString("utf8");
      resolve({
        status: res.statusCode,
        headers: res.getHeaders(),
        body: raw ? JSON.parse(raw) : null
      });
    };

    expressApp.handle(req, res, (err) => {
      if (err) reject(err);
    });
  });

const createTestExpressApp = (trustProxy, maxRequests = 2) => {
  const testApp = express();
  testApp.set("trust proxy", trustProxy);
  const limiter = createRateLimiter({ maxRequests, windowMs: 60_000 });
  testApp.get("/test", limiter, (req, res) => {
    res.status(200).json({ ip: req.ip });
  });
  testApp.use(errorHandler);
  return testApp;
};

test("1. parseTrustProxy defaults to false and accepts 'false', '0', and integers 1..5", () => {
  assert.equal(parseTrustProxy(undefined), false);
  assert.equal(parseTrustProxy(null), false);
  assert.equal(parseTrustProxy("false"), false);
  assert.equal(parseTrustProxy("FALSE"), false);
  assert.equal(parseTrustProxy(" 0 "), false);

  for (let hop = 1; hop <= 5; hop++) {
    assert.equal(parseTrustProxy(String(hop)), hop);
  }

  // Default runtime configuration remains false
  assert.equal(env.trustProxy, false);
  assert.equal(app.get("trust proxy"), false);
});

test("2. parseTrustProxy rejects 'true', negative, decimal, non-numeric, >5, and malformed values", () => {
  for (const invalid of ["true", "TRUE", "-1", "1.5", "abc", "6", "10", "", "   ", "1a", true, 1]) {
    assert.throws(
      () => parseTrustProxy(invalid),
      /Invalid TRUST_PROXY environment variable/
    );
  }
});

test("3. With trust proxy false, Express uses socket address and ignores X-Forwarded-For", async () => {
  const testApp = createTestExpressApp(false, 2);

  const r1 = await dispatchToExpressApp(testApp, {
    remoteAddress: "127.0.0.1",
    headers: { "x-forwarded-for": "198.51.100.1" }
  });
  const r2 = await dispatchToExpressApp(testApp, {
    remoteAddress: "127.0.0.1",
    headers: { "x-forwarded-for": "198.51.100.2" }
  });
  const r3 = await dispatchToExpressApp(testApp, {
    remoteAddress: "127.0.0.1",
    headers: { "x-forwarded-for": "198.51.100.3" }
  });

  assert.equal(r1.status, 200);
  assert.equal(r1.body.ip, "127.0.0.1");
  assert.equal(r2.status, 200);
  assert.equal(r2.body.ip, "127.0.0.1");
  assert.equal(r3.status, 429);
  assert.equal(r3.body.code, "API_RATE_LIMIT_EXCEEDED");
});

test("4. With trust proxy 1, single forwarded IP is resolved and separate clients have independent buckets", async () => {
  const testApp = createTestExpressApp(1, 1);

  const clientA1 = await dispatchToExpressApp(testApp, {
    remoteAddress: "10.1.2.3",
    headers: { "x-forwarded-for": "198.51.100.10" }
  });
  const clientA2 = await dispatchToExpressApp(testApp, {
    remoteAddress: "10.1.2.3",
    headers: { "x-forwarded-for": "198.51.100.10" }
  });
  const clientB1 = await dispatchToExpressApp(testApp, {
    remoteAddress: "10.1.2.3",
    headers: { "x-forwarded-for": "198.51.100.20" }
  });

  assert.equal(clientA1.status, 200);
  assert.equal(clientA1.body.ip, "198.51.100.10");
  assert.equal(clientA2.status, 429);
  assert.equal(clientB1.status, 200);
  assert.equal(clientB1.body.ip, "198.51.100.20");
});

test("5. With trust proxy 1 and multiple forwarded IPs, right-to-left evaluation prevents leftmost spoofing", async () => {
  const testApp = createTestExpressApp(1, 1);

  // Proxy saw real client 198.51.100.50, client spoofed 203.0.113.1 on the left
  const first = await dispatchToExpressApp(testApp, {
    remoteAddress: "10.1.2.3",
    headers: { "x-forwarded-for": "203.0.113.1, 198.51.100.50" }
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.ip, "198.51.100.50");

  // Same client prepends a different spoofed leftmost IP -> still resolves to 198.51.100.50 and hits 429
  const second = await dispatchToExpressApp(testApp, {
    remoteAddress: "10.1.2.3",
    headers: { "x-forwarded-for": "192.0.2.99, 198.51.100.50" }
  });
  assert.equal(second.status, 429);
  assert.equal(second.body.code, "API_RATE_LIMIT_EXCEEDED");
});

test("6. With trust proxy 1, direct requests and empty X-Forwarded-For fall back safely to socket address", async () => {
  const testApp = createTestExpressApp(1, 5);

  const direct = await dispatchToExpressApp(testApp, {
    remoteAddress: "10.9.8.7"
  });
  const emptyHeader = await dispatchToExpressApp(testApp, {
    remoteAddress: "10.9.8.7",
    headers: { "x-forwarded-for": "   " }
  });

  assert.equal(direct.status, 200);
  assert.equal(direct.body.ip, "10.9.8.7");
  assert.equal(emptyHeader.status, 200);
  assert.equal(emptyHeader.body.ip, "10.9.8.7");
});
