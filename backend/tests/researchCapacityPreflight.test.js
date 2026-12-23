import "./fixtures/researchBurst.js";
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Duplex } from "node:stream";
import { EventEmitter } from "node:events";
import app from "../src/app.js";
import { env } from "../src/config/env.js";
import { MINIMUM_RESEARCH_RESERVATION, postResearch } from "../src/controllers/researchController.js";
import { createGroqTpmLimiter, createGroqTpmCapacityError } from "../src/services/groqTpmLimiter.js";
import { estimateMessagesTokens, generateJsonWithGroq, setGroqClient, resetGroqClient, setGroqTpmLimiter } from "../src/services/groqService.js";
import { errorHandler } from "../src/middleware/errorHandler.js";

const dispatch = (method, url, body = null) => new Promise((resolve, reject) => {
  const payload = body === null ? null : JSON.stringify(body);
  const input = new Duplex({ read() {}, write(_chunk, _encoding, cb) { cb(); } });
  input.remoteAddress = "127.0.0.1";
  const req = new http.IncomingMessage(input);
  req.method = method; req.url = url;
  req.headers = { host: "localhost", ...(payload === null ? {} : { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)) }) };
  const output = new Duplex({ read() {}, write(_chunk, _encoding, cb) { cb(); } });
  const res = new http.ServerResponse(req); res.assignSocket(output);
  const chunks = []; const write = res.write.bind(res); const end = res.end.bind(res);
  res.write = (chunk, encoding, cb) => { if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding)); return write(chunk, encoding, cb); };
  res.end = (chunk, encoding, cb) => {
    if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
    const result = end(chunk, encoding, cb);
    const raw = Buffer.concat(chunks).toString("utf8");
    resolve({ status: res.statusCode, headers: res.getHeaders(), body: raw ? JSON.parse(raw) : null });
    return result;
  };
  res.on("error", reject); app(req, res);
  queueMicrotask(() => { if (payload !== null) req.push(payload); req.push(null); });
});

test("minimum is derived from completion and the actual estimator's user-message floor", () => {
  assert.equal(MINIMUM_RESEARCH_RESERVATION, 1600 + estimateMessagesTokens([{ role: "user", content: "" }]).estimatedInputTokens);
  assert.equal(MINIMUM_RESEARCH_RESERVATION, 1610);
});

test("inspection is read-only, observes reconciled usage, exact boundaries and expiry", () => {
  let now = 0; const limiter = createGroqTpmLimiter({ now: () => now });
  const entry = limiter.reserveTokens({ tokens: 7000 });
  const before = limiter.getState();
  for (let i = 0; i < 5; i++) assert.equal(limiter.inspectCapacity({ tokens: 1610 }).canReserve, false);
  assert.deepEqual(limiter.getState(), before);
  limiter.reconcileTokens(entry.id, 6390);
  assert.equal(limiter.inspectCapacity({ tokens: 1610 }).canReserve, true);
  limiter.reconcileTokens(entry.id, 6391);
  assert.equal(limiter.inspectCapacity({ tokens: 1610 }).canReserve, false);
  assert.equal(limiter.getState().activeReservations, 1);
  now = 60000;
  assert.equal(limiter.inspectCapacity({ tokens: 1610 }).canReserve, true);
  assert.equal(limiter.getState().activeReservations, 0);
});

test("inspection computes retry time when multiple entries must expire and handles impossible requirements", () => {
  let now = 0; const limiter = createGroqTpmLimiter({ now: () => now });
  limiter.reserveTokens({ tokens: 100 });
  now = 10000; limiter.reserveTokens({ tokens: 6400 });
  const inspection = limiter.inspectCapacity({ tokens: 1610 });
  assert.equal(inspection.availableTokens, 1500);
  assert.equal(inspection.retryAfterMs, 60000);
  assert.equal(inspection.retryAfterSeconds, 60);
  assert.equal(limiter.inspectCapacity({ tokens: 8001 }).retryAfterSeconds, null);
  const error = createGroqTpmCapacityError(limiter.inspectCapacity({ tokens: 8001 }), { preflight: true });
  assert.equal(error.retryAfterSeconds, null);
  const res = { headers: {}, status(code) { this.statusCode = code; return this; }, set(key, value) { this.headers[key] = value; }, json(body) { this.body = body; return this; } };
  errorHandler(error, {}, res, () => {});
  assert.equal(res.statusCode, 429);
  assert.equal(res.body.code, "GROQ_TPM_CAPACITY_EXCEEDED");
  assert.equal(Object.hasOwn(res.body, "retryAfterSeconds"), false);
  assert.equal(Object.hasOwn(res.headers, "Retry-After"), false);
});

test("actual research route rejects early with zero provider calls; malformed and financial routes remain independent", async () => {
  let now = 0; const limiter = createGroqTpmLimiter({ now: () => now });
  const entry = limiter.reserveTokens({ tokens: 6391 });
  const previous = { fetch: globalThis.fetch, indian: env.indianApiApiKey, groq: env.groqApiKey };
  let fetchCalls = 0; let groqCalls = 0;
  env.indianApiApiKey = "synthetic-indian-key"; env.groqApiKey = "synthetic-groq-key";
  globalThis.fetch = async () => { fetchCalls++; return new Response(JSON.stringify({ message: "synthetic unavailable" }), { status: 402, headers: { "content-type": "application/json" } }); };
  setGroqTpmLimiter(limiter);
  setGroqClient({ chat: { completions: { create: async () => { groqCalls++; throw new Error("unexpected SDK call"); } } } });
  try {
    const before = limiter.getState();
    const blocked = await dispatch("POST", "/research", { company: "SYNTHETIC.NS" });
    assert.equal(blocked.status, 429); assert.equal(blocked.body.code, "GROQ_TPM_CAPACITY_EXCEEDED");
    assert.equal(blocked.body.retryAfterSeconds, 60); assert.equal(blocked.headers["retry-after"], "60");
    assert.match(blocked.body.message, /minimum research request/);
    assert.equal(fetchCalls, 0); assert.equal(groqCalls, 0); assert.deepEqual(limiter.getState(), before);
    const malformed = await dispatch("POST", "/research", { company: "" });
    assert.equal(malformed.status, 400); assert.notEqual(malformed.body.code, "GROQ_TPM_CAPACITY_EXCEEDED");
    assert.equal(fetchCalls, 0);
    const financial = await dispatch("GET", "/financial-data/SYNTHETIC.NS");
    assert.notEqual(financial.body.code, "GROQ_TPM_CAPACITY_EXCEEDED"); assert.ok(fetchCalls > 0);
    assert.deepEqual(limiter.getState(), before);
    limiter.reconcileTokens(entry.id, 6390);
    const atThresholdCalls = fetchCalls;
    const atThreshold = await dispatch("POST", "/research", { company: "SYNTHETIC.NS" });
    assert.notEqual(atThreshold.body.code, "GROQ_TPM_CAPACITY_EXCEEDED"); assert.ok(fetchCalls > atThresholdCalls);
    assert.equal(limiter.getState().activeReservations, 1);
    limiter.reconcileTokens(entry.id, 6391);
    now = 60000;
    const count = fetchCalls;
    const admitted = await dispatch("POST", "/research", { company: "SYNTHETIC.NS" });
    assert.notEqual(admitted.body.code, "GROQ_TPM_CAPACITY_EXCEEDED"); assert.ok(fetchCalls > count);
    assert.equal(groqCalls, 0); assert.equal(limiter.getState().activeReservations, 0);
  } finally { globalThis.fetch = previous.fetch; env.indianApiApiKey = previous.indian; env.groqApiKey = previous.groq; resetGroqClient(); }
});

test("a disconnect during acquisition cannot leak a preflight reservation", async () => {
  const limiter = createGroqTpmLimiter();
  const previous = { fetch: globalThis.fetch, indian: env.indianApiApiKey };
  let notify; let release;
  const started = new Promise(resolve => { notify = resolve; });
  env.indianApiApiKey = "synthetic-indian-key";
  globalThis.fetch = async () => { notify(); return await new Promise(resolve => { release = resolve; }); };
  setGroqTpmLimiter(limiter);
  try {
    const req = new EventEmitter(); req.body = { company: "DISCONNECTTEST.NS" };
    const pending = postResearch(req, {}, error => error);
    await started;
    req.emit("close");
    assert.equal(limiter.getState().activeReservations, 0);
    release(new Response(JSON.stringify({ message: "synthetic unavailable" }), { status: 402, headers: { "content-type": "application/json" } }));
    const result = await pending;
    assert.ok(result instanceof Error);
    assert.equal(limiter.getState().activeReservations, 0);
  } finally { globalThis.fetch = previous.fetch; env.indianApiApiKey = previous.indian; resetGroqClient(); }
});

test("passing concurrent inspections do not reserve and dispatch remains authoritative", async () => {
  const limiter = createGroqTpmLimiter({ now: () => 0 });
  const inspections = await Promise.all(Array.from({ length: 10 }, async () => limiter.inspectCapacity({ tokens: MINIMUM_RESEARCH_RESERVATION })));
  assert.ok(inspections.every(item => item.canReserve)); assert.equal(limiter.getState().activeReservations, 0);
  const old = env.groqApiKey; env.groqApiKey = "synthetic-groq-key";
  let calls = 0; let release; let started;
  const dispatched = new Promise(resolve => { started = resolve; });
  setGroqClient({ chat: { completions: { create: async () => { calls++; started(); return await new Promise(resolve => { release = resolve; }); } } } });
  try {
    const prompt = "x".repeat(15000);
    const first = generateJsonWithGroq(prompt, { tpmLimiter: limiter, maxRetries: 0 });
    await dispatched;
    await assert.rejects(generateJsonWithGroq(prompt, { tpmLimiter: limiter, maxRetries: 0 }), { code: "GROQ_TPM_CAPACITY_EXCEEDED" });
    assert.equal(calls, 1); assert.equal(limiter.getState().activeReservations, 1);
    release({ choices: [{ message: { content: "{}" } }], usage: { total_tokens: 100 } });
    await first; assert.equal(limiter.getState().usedTokens, 100);
  } finally { env.groqApiKey = old; resetGroqClient(); }
});
