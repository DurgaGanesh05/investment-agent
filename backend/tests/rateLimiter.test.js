import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Duplex } from "node:stream";

import { createGlobalUsageLimiter, globalUsage } from "../src/middleware/globalUsageLimiter.js";
import { parseGlobalUsageLimits } from "../src/config/env.js";
import app from "../src/app.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import {
  RESEARCH_RATE_LIMIT_MAX,
  FINANCIAL_DATA_RATE_LIMIT_MAX,
  DEFAULT_RATE_LIMIT_WINDOW_MS,
  createRateLimiter,
  researchRateLimiter,
  financialRateLimiter
} from "../src/middleware/rateLimiter.js";

const dispatchExpress = (method, url, body = null, headers = {}, ip = "127.0.0.1") =>
  new Promise((resolve, reject) => {
    const payload = body !== null ? (typeof body === "string" ? body : JSON.stringify(body)) : null;
    const reqHeaders = { ...headers };
    if (payload !== null && !reqHeaders["content-type"]) {
      reqHeaders["content-type"] = "application/json";
      reqHeaders["content-length"] = Buffer.byteLength(payload);
    }

    const socket = new Duplex({ read() {}, write(_chunk, _enc, cb) { cb(); } });
    socket.remoteAddress = ip;
    const req = new http.IncomingMessage(socket);
    req.method = method;
    req.url = url;
    req.headers = reqHeaders;
    if (payload !== null) {
      req.push(payload);
    }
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
      let parsed = raw;
      try {
        parsed = raw ? JSON.parse(raw) : null;
      } catch {
        // leave raw
      }
      resolve({
        status: res.statusCode,
        headers: res.getHeaders(),
        body: parsed
      });
    };

    app.handle(req, res, (err) => {
      if (err) reject(err);
    });
  });

const invokeLimiter = (limiter, ip) => {
  let nextErr = undefined;
  let called = false;
  limiter({ ip, socket: { remoteAddress: ip } }, {}, (err) => {
    called = true;
    nextErr = err;
  });
  assert.equal(called, true);
  return nextErr;
};

const mapWithErrorHandler = (err) => {
  const headers = {};
  let statusCode = null;
  let body = null;
  const res = {
    set(name, value) {
      headers[String(name).toLowerCase()] = value;
      return this;
    },
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    }
  };
  errorHandler(err, {}, res, () => {});
  return { statusCode, headers, body };
};

test("1 & 2 & 3. Requests below limit are allowed; exceeding limit returns 429 with valid Retry-After", () => {
  let nowMs = 10_000;
  const limiter = createRateLimiter({ maxRequests: 3, windowMs: 60_000, now: () => nowMs });

  assert.equal(invokeLimiter(limiter, "10.0.0.1"), undefined);
  nowMs = 20_000;
  assert.equal(invokeLimiter(limiter, "10.0.0.1"), undefined);
  nowMs = 30_000;
  assert.equal(invokeLimiter(limiter, "10.0.0.1"), undefined);

  // At t=35_000, oldest request was at 10_000 (expires at 70_000 -> 35s remaining)
  nowMs = 35_000;
  const err = invokeLimiter(limiter, "10.0.0.1");
  assert.ok(err);
  assert.equal(err.statusCode, 429);
  assert.equal(err.code, "API_RATE_LIMIT_EXCEEDED");
  assert.equal(err.retryAfterSeconds, 35);

  const mapped = mapWithErrorHandler(err);
  assert.equal(mapped.statusCode, 429);
  assert.equal(mapped.headers["retry-after"], "35");
  assert.deepEqual(mapped.body, {
    status: "ERROR",
    message: "Too many requests. Please try again shortly.",
    code: "API_RATE_LIMIT_EXCEEDED",
    retryAfterSeconds: 35
  });
});

test("4. Separate IP addresses have independent rate-limit buckets", () => {
  let nowMs = 10_000;
  const limiter = createRateLimiter({ maxRequests: 2, windowMs: 60_000, now: () => nowMs });

  assert.equal(invokeLimiter(limiter, "192.0.2.1"), undefined);
  assert.equal(invokeLimiter(limiter, "192.0.2.1"), undefined);
  const blockedIp1 = invokeLimiter(limiter, "192.0.2.1");
  assert.equal(blockedIp1?.statusCode, 429);

  // Different IP is unaffected
  assert.equal(invokeLimiter(limiter, "192.0.2.2"), undefined);
  assert.equal(invokeLimiter(limiter, "192.0.2.2"), undefined);
});

test("5 & 6. Expired requests allow new requests and inactive IP buckets are pruned", () => {
  let nowMs = 10_000;
  const limiter = createRateLimiter({ maxRequests: 2, windowMs: 60_000, now: () => nowMs });

  assert.equal(invokeLimiter(limiter, "198.51.100.1"), undefined);
  assert.equal(invokeLimiter(limiter, "198.51.100.1"), undefined);
  assert.equal(invokeLimiter(limiter, "198.51.100.2"), undefined);
  assert.equal(limiter.getBucketCount(), 2);

  // Advance to 69_999ms: still within 60s window
  nowMs = 69_999;
  assert.equal(invokeLimiter(limiter, "198.51.100.1")?.statusCode, 429);
  assert.equal(limiter.getBucketCount(), 2);

  // Advance to 70_000ms: both buckets expired and pruned; .1 can make requests again
  nowMs = 70_000;
  assert.equal(limiter.getBucketCount(), 0);
  assert.equal(invokeLimiter(limiter, "198.51.100.1"), undefined);
  assert.equal(limiter.getBucketCount(), 1);
});

test("7. Express routes enforce independent /research (10) and /financial-data (60) limits, exempt /health, and ignore untrusted X-Forwarded-For", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify([]), {
      status: 200,
      headers: { "content-type": "application/json" }
    });

  researchRateLimiter.reset();
  financialRateLimiter.reset();

  try {
    assert.equal(RESEARCH_RATE_LIMIT_MAX, 10);
    assert.equal(FINANCIAL_DATA_RATE_LIMIT_MAX, 60);
    assert.equal(DEFAULT_RATE_LIMIT_WINDOW_MS, 60_000);

    // 10 POST /research requests pass limiter (body {} -> 400 validation, zero live calls)
    for (let i = 0; i < 10; i++) {
      const res = await dispatchExpress("POST", "/research", {});
      assert.equal(res.status, 400);
    }

    // 11th POST /research is rate-limited with 429 + Retry-After
    const blockedResearch = await dispatchExpress("POST", "/research", {});
    assert.equal(blockedResearch.status, 429);
    assert.equal(blockedResearch.body.code, "API_RATE_LIMIT_EXCEEDED");
    assert.ok(Number(blockedResearch.headers["retry-after"]) >= 1);

    // Arbitrary X-Forwarded-For header does NOT bypass the limiter when trust proxy is not configured
    const spoofedRes = await dispatchExpress("POST", "/research", {}, {
      "x-forwarded-for": "203.0.113.99"
    });
    assert.equal(spoofedRes.status, 429);
    assert.equal(spoofedRes.body.code, "API_RATE_LIMIT_EXCEEDED");

    // GET /financial-data/:ticker has an independent 60-request limit
    for (let i = 0; i < 60; i++) {
      const res = await dispatchExpress("GET", "/financial-data/UNKNOWN_TEST_SYMBOL");
      assert.notEqual(res.status, 429);
    }

    // 61st GET /financial-data/:ticker is rate-limited
    const blockedFinancial = await dispatchExpress("GET", "/financial-data/UNKNOWN_TEST_SYMBOL");
    assert.equal(blockedFinancial.status, 429);
    assert.equal(blockedFinancial.body.code, "API_RATE_LIMIT_EXCEEDED");
    assert.ok(Number(blockedFinancial.headers["retry-after"]) >= 1);

    const blockedPeer = await dispatchExpress("POST", "/peer-comparison", {
      company: "RELIANCE.NS", peers: ["INFY.NS"]
    });
    assert.equal(blockedPeer.status, 429);
    assert.equal(blockedPeer.body.code, "API_RATE_LIMIT_EXCEEDED");

    // GET /health remains exempt even when both /research and /financial-data are exhausted
    for (let i = 0; i < 5; i++) {
      const healthRes = await dispatchExpress("GET", "/health");
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.body.status, "OK");
    }
  } finally {
    researchRateLimiter.reset();
    financialRateLimiter.reset();
    globalThis.fetch = originalFetch;
  }
});

test("8. IPv6, missing req.ip socket fallback, and unknown IP fallback are handled safely", () => {
  let nowMs = 10_000;
  const limiter = createRateLimiter({ maxRequests: 1, windowMs: 60_000, now: () => nowMs });

  // IPv6 (::1)
  assert.equal(invokeLimiter(limiter, "::1"), undefined);
  assert.equal(invokeLimiter(limiter, "::1")?.statusCode, 429);

  // Missing req.ip falls back to req.socket.remoteAddress
  let errSocket1;
  limiter({ socket: { remoteAddress: "203.0.113.10" } }, {}, (err) => { errSocket1 = err; });
  assert.equal(errSocket1, undefined);
  let errSocket2;
  limiter({ socket: { remoteAddress: "203.0.113.10" } }, {}, (err) => { errSocket2 = err; });
  assert.equal(errSocket2?.statusCode, 429);

  // Missing both req.ip and req.socket.remoteAddress falls back to "unknown"
  let errUnknown1;
  limiter({}, {}, (err) => { errUnknown1 = err; });
  assert.equal(errUnknown1, undefined);
  let errUnknown2;
  limiter({}, {}, (err) => { errUnknown2 = err; });
  assert.equal(errUnknown2?.statusCode, 429);

  assert.equal(limiter.getBucketCount(), 3);
});

test("9. Rejected 429 request does not break Map ordering for inactive bucket pruning", () => {
  let nowMs = 10_000;
  const limiter = createRateLimiter({ maxRequests: 1, windowMs: 60_000, now: () => nowMs });

  // 1. IP A creates a bucket at 10_000 ms
  assert.equal(invokeLimiter(limiter, "198.51.100.10"), undefined);

  // 2. IP B creates a bucket at 20_000 ms
  nowMs = 20_000;
  assert.equal(invokeLimiter(limiter, "198.51.100.20"), undefined);
  assert.equal(limiter.getBucketCount(), 2);

  // 3. IP A makes a rejected request at 30_000 ms
  nowMs = 30_000;
  assert.equal(invokeLimiter(limiter, "198.51.100.10")?.statusCode, 429);
  assert.equal(limiter.getBucketCount(), 2);

  // 4. At 70_000 ms, A's expired bucket is pruned while B's still-active bucket is retained
  nowMs = 70_000;
  assert.equal(limiter.getBucketCount(), 1);
  // B is still active and blocked until 80_000 ms
  assert.equal(invokeLimiter(limiter, "198.51.100.20")?.statusCode, 429);
  // A is allowed again with a fresh bucket
  assert.equal(invokeLimiter(limiter, "198.51.100.10"), undefined);
  assert.equal(limiter.getBucketCount(), 2);
});

test("global defaults and strict deployment configuration", () => {
  assert.deepEqual(parseGlobalUsageLimits({}), { researchMinute: 1, researchDay: 20, financialDay: 100 });
  for (const key of ["GLOBAL_RESEARCH_PER_MINUTE", "GLOBAL_RESEARCH_PER_DAY", "GLOBAL_FINANCIAL_UNITS_PER_DAY"]) {
    for (const value of ["", "0", "-2", "1.5", "10x", "01", "1e2", " 20", "100000"]) {
      assert.throws(() => parseGlobalUsageLimits({ [key]: value }), /Invalid GLOBAL_/);
    }
  }
  assert.throws(() => parseGlobalUsageLimits({ GLOBAL_FINANCIAL_UNITS_PER_DAY: "3" }));
});

test("research shares both rolling windows across IPs, with synchronous concurrent admission", async () => {
  let now = 0;
  const { research } = createGlobalUsageLimiter(undefined, () => now);
  const results = await Promise.all(Array.from({ length: 40 }, async (_, index) =>
    invokeLimiter(research, `192.0.2.${index}`)));
  assert.equal(results.filter(error => !error).length, 1);
  assert.equal(results[1].retryAfterSeconds, 60);
  now = 59999;
  assert.equal(invokeLimiter(research, "other").retryAfterSeconds, 1);
  for (let index = 1; index < 20; index++) {
    now = index * 60000;
    assert.equal(invokeLimiter(research, "other"), undefined);
  }
  assert.equal(invokeLimiter(research, "new").retryAfterSeconds, 86400 - 19 * 60);
  now = 86400000;
  assert.equal(invokeLimiter(research, "new"), undefined);
});

test("weighted financial admission waits for enough expiries and rejects without partial charges", () => {
  let now = 0;
  const limits = parseGlobalUsageLimits({ GLOBAL_FINANCIAL_UNITS_PER_DAY: "6" });
  const { research, retrieval, comparison } = createGlobalUsageLimiter(limits, () => now);
  assert.equal(invokeLimiter(research, "A"), undefined);
  assert.equal(invokeLimiter(research, "B").retryAfterSeconds, 60);
  now = 5000;
  assert.equal(invokeLimiter(retrieval, "C"), undefined);
  now = 10000;
  assert.equal(invokeLimiter(comparison, "D"), undefined);
  assert.equal(invokeLimiter(comparison, "E").retryAfterSeconds, 86400);
  now = 86399999;
  assert.equal(invokeLimiter(research, "F").retryAfterSeconds, 1);
  now++;
  assert.equal(invokeLimiter(research, "F"), undefined);
  assert.equal(invokeLimiter(comparison, "E").retryAfterSeconds, 10);
  now += 10000;
  assert.equal(invokeLimiter(comparison, "E"), undefined);
  assert.equal(invokeLimiter(retrieval, "G"), undefined);
  assert.equal(invokeLimiter(retrieval, "H").retryAfterSeconds, 86390);
});

test("global route exhaustion blocks providers across IPs and exempts health and preflight", async () => {
  const previous = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error("unexpected provider call"); };
  try {
    // Fill the remaining shared units regardless of prior financial route tests.
    for (let index = 0; index < 100; index++) {
      if (invokeLimiter(globalUsage.retrieval, "first")) break;
    }
    const routes = [
      ["POST", "/research", { company: "RELIANCE.NS" }],
      ["GET", "/financial-data/RELIANCE.NS", null],
      ["POST", "/peer-comparison", { company: "RELIANCE.NS", peers: ["INFY.NS"] }]
    ];
    for (const [index, [method, url, body]] of routes.entries()) {
      const res = await dispatchExpress(method, url, body, {}, `192.0.2.${index + 1}`);
      assert.equal(res.status, 429);
      assert.equal(res.body.code, "API_RATE_LIMIT_EXCEEDED");
      assert.ok(res.body.retryAfterSeconds > 86000);
      assert.equal(res.headers["retry-after"], String(res.body.retryAfterSeconds));
    }
    assert.equal((await dispatchExpress("GET", "/health")).status, 200);
    assert.equal((await dispatchExpress("OPTIONS", "/research", null, {
      origin: "https://example.com", "access-control-request-method": "POST"
    })).status, 204);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = previous; }
});
