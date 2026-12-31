import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Duplex } from "node:stream";

import app from "../src/app.js";
import { env } from "../src/config/env.js";
import { AppError } from "../src/utils/appError.js";
import { createLogger, redactSecrets } from "../src/utils/logger.js";
import { getRequestId, runWithRequestContext } from "../src/utils/requestContext.js";
import { isValidRequestId, requestIdMiddleware } from "../src/middleware/requestId.js";
import { errorHandler } from "../src/middleware/errorHandler.js";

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

const captureStderrDuring = (fn) => {
  const originalWrite = process.stderr.write.bind(process.stderr);
  const lines = [];
  process.stderr.write = (chunk, encoding, cb) => {
    lines.push(Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk));
    if (typeof encoding === "function") encoding();
    else if (typeof cb === "function") cb();
    return true;
  };
  try {
    fn();
  } finally {
    process.stderr.write = originalWrite;
  }
  return lines.join("").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
};

test("1. Request ID validation: missing generates UUID, valid reused, invalid/CRLF/>64 replaced", () => {
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  // Missing header -> generates UUID and sets X-Request-Id
  const headers1 = {};
  const res1 = { setHeader: (k, v) => { headers1[k.toLowerCase()] = v; } };
  const req1 = { headers: {} };
  let captured1 = null;
  requestIdMiddleware(req1, res1, () => {
    captured1 = getRequestId();
  });
  assert.match(captured1, UUID_RE);
  assert.equal(headers1["x-request-id"], captured1);
  assert.equal(req1.requestId, captured1);

  // Valid incoming header -> reused
  const validId = "req-abc_123.XYZ-9";
  const headers2 = {};
  const res2 = { setHeader: (k, v) => { headers2[k.toLowerCase()] = v; } };
  let captured2 = null;
  requestIdMiddleware({ headers: { "x-request-id": validId } }, res2, () => {
    captured2 = getRequestId();
  });
  assert.equal(captured2, validId);
  assert.equal(headers2["x-request-id"], validId);

  // Invalid inputs (short, CR/LF, >64 chars, spaces/slashes) -> never reflected
  for (const badId of [
    "short",
    "bad_id\ninjected",
    "bad_id\rinjected",
    "a".repeat(65),
    "bad/slash_1234",
    "has space 1234"
  ]) {
    assert.equal(isValidRequestId(badId), false);
    const hdrs = {};
    let cap = null;
    requestIdMiddleware(
      { headers: { "x-request-id": badId } },
      { setHeader: (k, v) => { hdrs[k.toLowerCase()] = v; } },
      () => { cap = getRequestId(); }
    );
    assert.match(cap, UUID_RE);
    assert.notEqual(cap, badId);
    assert.equal(hdrs["x-request-id"], cap);
  }
});

test("2. Request ID survives async boundaries and stays isolated across concurrent requests", async () => {
  const runRequest = (incomingId, delayMs) =>
    new Promise((resolve) => {
      const headers = {};
      requestIdMiddleware(
        { headers: { "x-request-id": incomingId } },
        { setHeader: (k, v) => { headers[k.toLowerCase()] = v; } },
        async () => {
          const beforeAwait = getRequestId();
          await new Promise((r) => setTimeout(r, delayMs));
          const afterAwait = getRequestId();
          resolve({ beforeAwait, afterAwait, header: headers["x-request-id"] });
        }
      );
    });

  const [resA, resB] = await Promise.all([
    runRequest("req-alpha-1111", 15),
    runRequest("req-beta-22222", 5)
  ]);

  assert.equal(resA.beforeAwait, "req-alpha-1111");
  assert.equal(resA.afterAwait, "req-alpha-1111");
  assert.equal(resA.header, "req-alpha-1111");

  assert.equal(resB.beforeAwait, "req-beta-22222");
  assert.equal(resB.afterAwait, "req-beta-22222");
  assert.equal(resB.header, "req-beta-22222");
});

test("3. Early middleware errors (malformed JSON 400 and validation 400) retain X-Request-Id in header and body", async () => {
  const badJsonRes = await dispatchExpress("POST", "/research", "{invalid-json", {
    "content-type": "application/json",
    "x-request-id": "early-err-req-1234"
  });
  assert.equal(badJsonRes.status, 400);
  assert.equal(badJsonRes.headers["x-request-id"], "early-err-req-1234");
  assert.equal(badJsonRes.body.requestId, "early-err-req-1234");

  const invalidBodyRes = await dispatchExpress("POST", "/research", {});
  assert.equal(invalidBodyRes.status, 400);
  assert.ok(isValidRequestId(invalidBodyRes.headers["x-request-id"]));
  assert.equal(invalidBodyRes.body.requestId, invalidBodyRes.headers["x-request-id"]);
});

test("4. Structured logger outputs valid JSON for all levels, propagates requestId, and neutralizes CR/LF", () => {
  const outLines = [];
  const errLines = [];
  const testLogger = createLogger({
    level: "debug",
    stdout: { write: (s) => outLines.push(s) },
    stderr: { write: (s) => errLines.push(s) }
  });

  runWithRequestContext({ requestId: "trace-req-998877" }, () => {
    testLogger.debug("debug_evt", { step: 1 });
    testLogger.info("info_evt\nFAKE_LOG_LINE", { detail: "line1\r\nline2" });
    testLogger.warn("warn_evt", { code: "W1" });
    testLogger.error("error_evt", { code: "E1" });
  });

  assert.equal(outLines.length, 2);
  assert.equal(errLines.length, 2);

  const parsedOut = outLines.map((l) => JSON.parse(l.trim()));
  const parsedErr = errLines.map((l) => JSON.parse(l.trim()));

  assert.equal(parsedOut[0].level, "debug");
  assert.equal(parsedOut[0].requestId, "trace-req-998877");
  assert.ok(!Number.isNaN(Date.parse(parsedOut[0].timestamp)));

  assert.equal(parsedOut[1].level, "info");
  assert.equal(parsedOut[1].event, "info_evt FAKE_LOG_LINE");
  assert.equal(parsedOut[1].detail, "line1 line2");

  assert.equal(parsedErr[0].level, "warn");
  assert.equal(parsedErr[1].level, "error");
});

test("5. Logger redacts secrets, drops forbidden objects/prompts/financialData, and survives circular metadata", () => {
  const originalGroq = env.groqApiKey;
  const originalTavily = env.tavilyApiKey;
  const originalIndian = env.indianApiApiKey;

  env.groqApiKey = "gsk_env_secret_abc";
  env.tavilyApiKey = "tvly-env_secret_xyz";
  env.indianApiApiKey = "ind_env_secret_123";

  try {
    const outLines = [];
    const testLogger = createLogger({
      level: "info",
      stdout: { write: (s) => outLines.push(s) },
      stderr: { write: (s) => outLines.push(s) }
    });

    const circular = { name: "loop" };
    circular.self = circular;

    testLogger.info("security_check", {
      message: "gsk_env_secret_abc tvly-env_secret_xyz ind_env_secret_123 apikey=query_secret_456 Bearer secret_jwt_token",
      authorization: "Bearer should_not_appear",
      headers: { authorization: "Bearer hidden" },
      prompt: "Secret system prompt",
      messages: [{ role: "user", content: "Secret" }],
      financialData: { revenue: 999999 },
      externalResearch: { results: [] },
      groqApiKey: "gsk_env_secret_abc",
      tavilyApiKey: "tvly-env_secret_xyz",
      indianApiApiKey: "ind_env_secret_123",
      circularObj: circular,
      totalTokens: 500
    });

    assert.equal(outLines.length, 1);
    const raw = outLines[0];
    assert.equal(raw.includes("gsk_env_secret_abc"), false);
    assert.equal(raw.includes("tvly-env_secret_xyz"), false);
    assert.equal(raw.includes("ind_env_secret_123"), false);
    assert.equal(raw.includes("query_secret_456"), false);
    assert.equal(raw.includes("secret_jwt_token"), false);
    assert.equal(raw.includes("should_not_appear"), false);
    assert.equal(raw.includes("Secret system prompt"), false);

    const parsed = JSON.parse(raw);
    assert.equal(parsed.headers, undefined);
    assert.equal(parsed.prompt, undefined);
    assert.equal(parsed.messages, undefined);
    assert.equal(parsed.financialData, undefined);
    assert.equal(parsed.externalResearch, undefined);
    assert.equal(parsed.authorization, undefined);
    assert.equal(parsed.groqApiKey, undefined);
    assert.equal(parsed.tavilyApiKey, undefined);
    assert.equal(parsed.indianApiApiKey, undefined);
    assert.equal(parsed.circularObj, "[OMITTED]");
    assert.equal(parsed.totalTokens, 500);
  } finally {
    env.groqApiKey = originalGroq;
    env.tavilyApiKey = originalTavily;
    env.indianApiApiKey = originalIndian;
  }
});

test("6. errorHandler includes requestId, logs unexpected 500s without leaking stacks, and redacts Tavily/IndianAPI secrets", () => {
  const originalTavily = env.tavilyApiKey;
  const originalIndian = env.indianApiApiKey;
  env.tavilyApiKey = "tvly-test-key-777";
  env.indianApiApiKey = "ind-test-key-888";

  try {
    const logs = captureStderrDuring(() => {
      // Operational 429 with Retry-After
      const opErr = new AppError("Rate limit hit", 429, "API_RATE_LIMIT_EXCEEDED");
      opErr.retryAfterSeconds = 22;
      const opHeaders = {};
      let opBody = null;
      let opStatus = null;
      runWithRequestContext({ requestId: "op-err-req-12345" }, () => {
        errorHandler(
          opErr,
          { method: "POST", path: "/research" },
          {
            set: (k, v) => { opHeaders[k.toLowerCase()] = v; },
            status: (s) => { opStatus = s; return { json: (b) => { opBody = b; } }; }
          },
          () => {}
        );
      });
      assert.equal(opStatus, 429);
      assert.equal(opHeaders["retry-after"], "22");
      assert.equal(opBody.code, "API_RATE_LIMIT_EXCEEDED");
      assert.equal(opBody.requestId, "op-err-req-12345");

      // Unexpected 500 with Tavily/IndianAPI secrets in message
      const unexpectedErr = new Error("Crash calling tvly-test-key-777 and ind-test-key-888");
      let unexpBody = null;
      let unexpStatus = null;
      runWithRequestContext({ requestId: "unexp-err-req-999" }, () => {
        errorHandler(
          unexpectedErr,
          { method: "GET", path: "/financial-data/RELIANCE.NS" },
          {
            set: () => {},
            status: (s) => { unexpStatus = s; return { json: (b) => { unexpBody = b; } }; }
          },
          () => {}
        );
      });
      assert.equal(unexpStatus, 500);
      assert.equal(unexpBody.requestId, "unexp-err-req-999");
      assert.equal(unexpBody.stack, undefined);
      assert.equal(unexpBody.message.includes("tvly-test-key-777"), false);
      assert.equal(unexpBody.message.includes("ind-test-key-888"), false);
    });

    assert.equal(logs.length, 2);
    assert.equal(logs[0].event, "api_error");
    assert.equal(logs[0].isOperational, true);
    assert.equal(logs[0].requestId, "op-err-req-12345");

    assert.equal(logs[1].event, "unhandled_api_error");
    assert.equal(logs[1].level, "error");
    assert.equal(logs[1].isOperational, false);
    assert.equal(logs[1].requestId, "unexp-err-req-999");
    assert.ok(typeof logs[1].stackSummary === "string" && logs[1].stackSummary.length > 0);
    assert.equal(JSON.stringify(logs[1]).includes("tvly-test-key-777"), false);
    assert.equal(JSON.stringify(logs[1]).includes("ind-test-key-888"), false);

    // Direct redactSecrets check
    const redacted = redactSecrets("tvly-abc123 ind-test-key-888 apikey=query_999 Bearer my_jwt");
    assert.equal(redacted.includes("tvly-abc123"), false);
    assert.equal(redacted.includes("ind-test-key-888"), false);
    assert.equal(redacted.includes("query_999"), false);
    assert.equal(redacted.includes("my_jwt"), false);
  } finally {
    env.tavilyApiKey = originalTavily;
    env.indianApiApiKey = originalIndian;
  }
});

test("7. Logger and redactSecrets redact Basic, Token, ApiKey/Api-Key, Bearer, mixed-case, and quoted authorization credentials", () => {
  const outLines = [];
  const testLogger = createLogger({
    level: "info",
    stdout: { write: (s) => outLines.push(s) },
    stderr: { write: (s) => outLines.push(s) }
  });

  const sensitiveCases = [
    "Authorization: Basic dXNlcjpwYXNzd29yZA==",
    "authorization=basic c2VjcmV0X2Jhc2lj",
    "Authorization: Token tok_secret_12345",
    "AUTHORIZATION: token tok_upper_67890",
    "Authorization: ApiKey ak_secret_11111",
    "authorization: Api-Key ak_hyphen_22222",
    "Authorization: Bearer bearer_jwt_33333",
    "Authorization: \"Basic cXVvdGVkX2NyZWQ=\"",
    "authorization='Token quoted with spaces 44444'",
    "authorization=\"Api-Key quoted_ak_55555\""
  ];

  for (const rawCase of sensitiveCases) {
    testLogger.info("auth_redaction_check", { detail: rawCase });
  }

  assert.equal(outLines.length, sensitiveCases.length);
  const combinedLogs = outLines.join("\n");

  for (const secretFragment of [
    "dXNlcjpwYXNzd29yZA==",
    "c2VjcmV0X2Jhc2lj",
    "tok_secret_12345",
    "tok_upper_67890",
    "ak_secret_11111",
    "ak_hyphen_22222",
    "bearer_jwt_33333",
    "cXVvdGVkX2NyZWQ=",
    "quoted with spaces 44444",
    "quoted_ak_55555"
  ]) {
    assert.equal(combinedLogs.includes(secretFragment), false, `Credential leaked: ${secretFragment}`);
  }
});

for (const kind of ["different", "identical", "empty", "unset"]) {
  test("Cloudflare exact redaction with " + kind + " credentials", t => {
    const ai = "synthetic-credential-alpha";
    const db = kind === "identical" ? ai : ai + "-longer";
    const enabled = kind === "different" || kind === "identical";
    for (const [key, token] of [["CLOUDFLARE_API_TOKEN", ai], ["CLOUDFLARE_D1_API_TOKEN", db]]) {
      const old = process.env[key];
      t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
      if (kind === "unset") delete process.env[key];
      else process.env[key] = enabled ? token : "";
    }
    const raw = ai + " " + db;
    const expected = enabled ? "[REDACTED] [REDACTED]" : raw;
    const stream = { write(line) { assert.ok(!enabled || !line.includes(ai)); } };
    const log = createLogger({ level: "debug", stdout: stream, stderr: stream });
    assert.equal(redactSecrets(raw), expected);
    const entry = runWithRequestContext({ requestId: ai }, () => log.error(raw, {
      message: new Error(raw).message, nested: { raw }, values: [raw, { raw }],
      authorization: raw, error: new Error(raw), [db]: raw
    }));
    assert.equal(entry.requestId, enabled ? "[REDACTED]" : ai);
    assert.equal(entry.event, expected);
    assert.equal(entry.message, expected);
    assert.equal(entry.nested, "[OMITTED]");
    assert.equal(entry.error, "[OMITTED]");
    assert.deepEqual(entry.values, [expected, "[OMITTED]"]);
    assert.equal(entry.authorization, undefined);
    assert.equal(log.info("ordinary", { detail: raw }).detail, expected);
  });
}
