import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { EventEmitter } from "node:events";
import { Duplex } from "node:stream";

import app from "../src/app.js";
import { createLogger } from "../src/utils/logger.js";
import { runWithRequestContext } from "../src/utils/requestContext.js";
import { createHttpLogger } from "../src/middleware/httpLogger.js";

const dispatchExpress = (method, url, body = null, headers = {}) =>
  new Promise((resolve, reject) => {
    const payload = body !== null ? (typeof body === "string" ? body : JSON.stringify(body)) : null;
    const reqHeaders = { ...headers };
    if (payload !== null && !reqHeaders["content-type"]) {
      reqHeaders["content-type"] = "application/json";
      reqHeaders["content-length"] = Buffer.byteLength(payload);
    }

    const socket = new Duplex({ read() {}, write(_chunk, _enc, cb) { cb(); } });
    socket.remoteAddress = "127.0.0.1";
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
      res.emit("finish");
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

const captureStdStreamsDuring = async (fn) => {
  const originalOut = process.stdout.write.bind(process.stdout);
  const originalErr = process.stderr.write.bind(process.stderr);
  const outChunks = [];
  const errChunks = [];

  process.stdout.write = (chunk, encoding, cb) => {
    outChunks.push(Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk));
    if (typeof encoding === "function") encoding();
    else if (typeof cb === "function") cb();
    return true;
  };
  process.stderr.write = (chunk, encoding, cb) => {
    errChunks.push(Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk));
    if (typeof encoding === "function") encoding();
    else if (typeof cb === "function") cb();
    return true;
  };

  try {
    const result = await fn();
    const parseLines = (chunks) =>
      chunks
        .join("")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line));

    return {
      result,
      stdoutLogs: parseLines(outChunks),
      stderrLogs: parseLines(errChunks)
    };
  } finally {
    process.stdout.write = originalOut;
    process.stderr.write = originalErr;
  }
};

test("1. Unit: httpLogger emits INFO/WARN/ERROR, correlates requestId, prevents duplicates, and strips query params", () => {
  const outLines = [];
  const errLines = [];
  const testLogger = createLogger({
    level: "info",
    stdout: { write: (s) => outLines.push(JSON.parse(s)) },
    stderr: { write: (s) => errLines.push(JSON.parse(s)) }
  });
  const middleware = createHttpLogger({ log: testLogger });

  // 200 API request with query params & sensitive headers
  const res200 = new EventEmitter();
  res200.statusCode = 200;
  runWithRequestContext({ requestId: "http-log-req-111" }, () => {
    middleware(
      {
        method: "get",
        path: "/financial-data/AAPL",
        url: "/financial-data/AAPL?apikey=secret_123&company=Secret",
        headers: { authorization: "Bearer secret_jwt" },
        body: { secret: "payload" }
      },
      res200,
      () => {}
    );
  });
  // Emit finish twice -> must only log once
  res200.emit("finish");
  res200.emit("finish");

  assert.equal(outLines.length, 1);
  assert.equal(errLines.length, 0);
  assert.equal(outLines[0].level, "info");
  assert.equal(outLines[0].event, "http_request");
  assert.equal(outLines[0].method, "GET");
  assert.equal(outLines[0].path, "/financial-data/:ticker");
  assert.equal(outLines[0].statusCode, 200);
  assert.equal(outLines[0].requestId, "http-log-req-111");
  assert.equal(typeof outLines[0].durationMs, "number");
  assert.ok(outLines[0].durationMs >= 0);
  const raw200 = JSON.stringify(outLines[0]);
  assert.equal(raw200.includes("secret_123"), false);
  assert.equal(raw200.includes("secret_jwt"), false);
  assert.equal(raw200.includes("payload"), false);

  // 4xx -> WARN
  const res400 = new EventEmitter();
  res400.statusCode = 400;
  runWithRequestContext({ requestId: "http-log-req-400" }, () => {
    middleware({ method: "POST", path: "/research" }, res400, () => {});
  });
  res400.emit("finish");
  assert.equal(errLines.length, 1);
  assert.equal(errLines[0].level, "warn");
  assert.equal(errLines[0].statusCode, 400);
  assert.equal(errLines[0].requestId, "http-log-req-400");

  // 5xx -> ERROR
  const res500 = new EventEmitter();
  res500.statusCode = 503;
  runWithRequestContext({ requestId: "http-log-req-503" }, () => {
    middleware({ method: "POST", path: "/research" }, res500, () => {});
  });
  res500.emit("finish");
  assert.equal(errLines.length, 2);
  assert.equal(errLines[1].level, "error");
  assert.equal(errLines[1].statusCode, 503);
  assert.equal(errLines[1].requestId, "http-log-req-503");
});

test("2. Unit: GET /health 200 is suppressed while failed health checks are logged", () => {
  const outLines = [];
  const errLines = [];
  const testLogger = createLogger({
    level: "info",
    stdout: { write: (s) => outLines.push(JSON.parse(s)) },
    stderr: { write: (s) => errLines.push(JSON.parse(s)) }
  });
  const middleware = createHttpLogger({ log: testLogger });

  // GET /health 200 -> suppressed
  const resOk = new EventEmitter();
  resOk.statusCode = 200;
  middleware({ method: "GET", path: "/health" }, resOk, () => {});
  resOk.emit("finish");
  assert.equal(outLines.length, 0);
  assert.equal(errLines.length, 0);

  // GET /health 503 -> logged as ERROR
  const resFail = new EventEmitter();
  resFail.statusCode = 503;
  runWithRequestContext({ requestId: "health-fail-1234" }, () => {
    middleware({ method: "GET", path: "/health" }, resFail, () => {});
  });
  resFail.emit("finish");
  assert.equal(errLines.length, 1);
  assert.equal(errLines[0].level, "error");
  assert.equal(errLines[0].event, "http_request");
  assert.equal(errLines[0].path, "/health");
  assert.equal(errLines[0].statusCode, 503);
  assert.equal(errLines[0].requestId, "health-fail-1234");
});

test("3. Integration: Express app suppresses GET /health 200, logs 404/400 once with X-Request-Id, and strips query params", async () => {
  // Health check 200 -> zero http_request logs
  const healthRun = await captureStdStreamsDuring(() =>
    dispatchExpress("GET", "/health", null, { "x-request-id": "health-ok-req-123" })
  );
  assert.equal(healthRun.result.status, 200);
  assert.equal(
    healthRun.stdoutLogs.filter((l) => l.event === "http_request").length,
    0
  );
  assert.equal(
    healthRun.stderrLogs.filter((l) => l.event === "http_request").length,
    0
  );

  // 404 with query string -> one http_request log (warn) + one api_error log, same requestId, no query params in http_request.path
  const notFoundRun = await captureStdStreamsDuring(() =>
    dispatchExpress("GET", "/nonexistent?apikey=super_secret_999", null, {
      "x-request-id": "not-found-req-456"
    })
  );
  assert.equal(notFoundRun.result.status, 404);
  assert.equal(notFoundRun.result.headers["x-request-id"], "not-found-req-456");
  assert.equal(notFoundRun.result.body.requestId, "not-found-req-456");

  const httpEvents = notFoundRun.stderrLogs.filter((l) => l.event === "http_request");
  assert.equal(httpEvents.length, 1);
  assert.equal(httpEvents[0].level, "warn");
  assert.equal(httpEvents[0].method, "GET");
  assert.equal(httpEvents[0].path, "unmatched");
  assert.equal(httpEvents[0].statusCode, 404);
  assert.equal(httpEvents[0].requestId, "not-found-req-456");
  assert.ok(httpEvents[0].durationMs >= 0);
  assert.equal(JSON.stringify(httpEvents[0]).includes("super_secret_999"), false);
});

test("request logger never records user-controlled route segments or unknown paths", () => {
  const records = [];
  const log = { info: (event, meta) => records.push({ event, ...meta }), warn: (event, meta) => records.push({ event, ...meta }), error: (event, meta) => records.push({ event, ...meta }) };
  const middleware = createHttpLogger({ log });
  for (const path of ["/financial-data/SECRET_SENTINEL", "/SECRET_SENTINEL"]) {
    const res = new EventEmitter(); res.statusCode = 404;
    middleware({ method: "GET", path }, res, () => {}); res.emit("finish");
  }
  assert.deepEqual(records.map(record => record.path), ["/financial-data/:ticker", "unmatched"]);
  assert.equal(JSON.stringify(records).includes("SECRET_SENTINEL"), false);
});
