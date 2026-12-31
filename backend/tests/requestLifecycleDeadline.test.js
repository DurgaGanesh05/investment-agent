import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequestDeadline, waitForSignal, delayWithSignal } from "../src/utils/requestDeadline.js";
import { TavilyResearchProvider } from "../src/services/providers/tavilyResearchProvider.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { env } from "../src/config/env.js";
import { createGroqTpmLimiter } from "../src/services/groqTpmLimiter.js";
import { generateJsonWithGroq, workflowStorage, setGroqClient, resetGroqClient } from "../src/services/groqService.js";
import { createResearchHandler } from "../src/controllers/researchController.js";
import { fetchIndianApiEndpoint } from "../src/services/providers/indianApiProvider.js";

const keepAlive = ms => new Promise(resolve => setTimeout(resolve, ms));

test("Tavily times out a stalled response body and aborts its signal", async () => {
  const oldFetch = globalThis.fetch;
  let signal;
  globalThis.fetch = async (_url, options) => { signal = options.signal; return { status: 200, ok: true, json: () => new Promise(() => {}) }; };
  try {
    const provider = new TavilyResearchProvider({ attemptTimeoutMs: 15 });
    await assert.rejects(provider._executeSingleSearch("synthetic", "query", { topic: "news" }), { code: "TIMEOUT_ERROR", statusCode: 504 });
    assert.equal(signal.aborted, true);
  } finally { globalThis.fetch = oldFetch; }
});

test("request cancellation stops retry delays and leaves normal early completion valid", async () => {
  const deadline = createRequestDeadline(20);
  try {
    assert.equal(await waitForSignal(Promise.resolve("ok"), deadline.signal), "ok");
    await assert.rejects(delayWithSignal(1000, deadline.signal), { code: "REQUEST_TIMEOUT" });
  } finally { deadline.dispose(); }
});

test("provider retries are suppressed when the independent operation budget cannot fit backoff", async () => {
  const oldFetch = globalThis.fetch, oldKey = env.indianApiApiKey;
  env.indianApiApiKey = "synthetic";
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response('{}', { status: 503 }); };
  const indiaDeadline = createRequestDeadline(30);
  const tavilyDeadline = createRequestDeadline(30);
  try {
    await assert.rejects(fetchIndianApiEndpoint("stock", { name: "X" }, { operationDeadline: indiaDeadline }), { code: "REQUEST_TIMEOUT" });
    assert.equal(calls, 1);
    calls = 0;
    const provider = new TavilyResearchProvider({ attemptTimeoutMs: 100 });
    await assert.rejects(provider._executeSingleSearch("synthetic", "query", { topic: "news", operationDeadline: tavilyDeadline }), { code: "REQUEST_TIMEOUT" });
    assert.equal(calls, 1);
  } finally { indiaDeadline.dispose(); tavilyDeadline.dispose(); globalThis.fetch = oldFetch; env.indianApiApiKey = oldKey; }
});

test("timeout error handler exposes the structured 504 contract", () => {
  const res = { status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  errorHandler(Object.assign(new Error("Research request timed out."), { statusCode: 504, code: "REQUEST_TIMEOUT", isOperational: true }), {}, res, () => {});
  assert.equal(res.statusCode, 504);
  assert.equal(res.body.code, "REQUEST_TIMEOUT");
});

test("overall deadline during acquisition returns one structured 504 without a Groq dispatch", async () => {
  const previousFetch = globalThis.fetch, oldKey = env.indianApiApiKey;
  env.indianApiApiKey = "synthetic";
  let release, started;
  const entered = new Promise(resolve => { started = resolve; });
  globalThis.fetch = async () => { started(); return await new Promise(resolve => { release = resolve; }); };
  const req = new EventEmitter(); req.body = { company: "TIMEOUT.NS" };
  const res = new EventEmitter(); let responses = 0;
  res.status = function(code) { this.statusCode = code; return this; };
  res.json = function(body) { responses++; this.body = body; this.writableFinished = true; return this; };
  try {
    const work = createResearchHandler(20)(req, res, error => errorHandler(error, req, res, () => {}));
    await entered;
    await Promise.all([work, keepAlive(30)]);
    assert.equal(res.statusCode, 504); assert.equal(res.body.code, "REQUEST_TIMEOUT");
    assert.equal(responses, 1); assert.equal(res.listenerCount("close"), 0);
    release(new Response('{}', { status: 200 }));
    await keepAlive(5);
    assert.equal(responses, 1);
  } finally { env.indianApiApiKey = oldKey; globalThis.fetch = previousFetch; }
});

test("dispatched Groq reservation survives consumer timeout and reconciles late usage", async () => {
  const oldKey = env.groqApiKey; env.groqApiKey = "synthetic";
  const limiter = createGroqTpmLimiter();
  // Leave the required >500 ms at admission, then expire during the pending SDK call.
  const deadline = createRequestDeadline(750);
  let release, started;
  const entered = new Promise(resolve => { started = resolve; });
  setGroqClient({ chat: { completions: { create: async () => { started(); return await new Promise(resolve => { release = resolve; }); } } } });
  try {
    const pending = workflowStorage.run({ deadline: Date.now() + 1000, requestDeadline: deadline }, () =>
      generateJsonWithGroq("hello", { tpmLimiter: limiter, maxRetries: 0 }));
    await entered;
    assert.equal(limiter.getState().activeReservations, 1);
    await assert.rejects(pending, { code: "REQUEST_TIMEOUT" });
    assert.equal(limiter.getState().activeReservations, 1);
    const reserved = limiter.getState().usedTokens;
    assert.ok(reserved > 5);
    release({ choices: [{ message: { content: "{}" } }], usage: { total_tokens: 5 } });
    await keepAlive(5);
    assert.equal(limiter.getState().usedTokens, 5);
  } finally { deadline.dispose(); env.groqApiKey = oldKey; resetGroqClient(); }
});

test("premature response close does not call next or send a second response", async () => {
  const previousFetch = globalThis.fetch, oldKey = env.indianApiApiKey;
  env.indianApiApiKey = "synthetic";
  let release, started;
  const entered = new Promise(resolve => { started = resolve; });
  globalThis.fetch = async () => { started(); return await new Promise(resolve => { release = resolve; }); };
  const req = new EventEmitter(); req.body = { company: "DISCONNECT.NS" };
  const res = new EventEmitter(); let nextCalls = 0, responses = 0;
  res.status = () => res; res.json = () => { responses++; };
  try {
    const work = createResearchHandler(1000)(req, res, () => { nextCalls++; });
    await entered;
    res.emit("close");
    await work;
    assert.equal(nextCalls, 0); assert.equal(responses, 0);
    assert.equal(res.listenerCount("close"), 0);
    release(new Response('{}', { status: 200 }));
    await keepAlive(5);
  } finally { env.indianApiApiKey = oldKey; globalThis.fetch = previousFetch; }
});

test("financial endpoint timeout and disconnect stop only the consumer and clean up listeners", async () => {
  const { createFinancialHandler } = await import("../src/routes/financialRoutes.js");
  const req = { params: { ticker: "TEST.NS" } };
  const response = () => { const r = new EventEmitter(); r.status = function(code) { this.statusCode = code; return this; }; r.json = function(body) { this.body = body; this.writableFinished = true; return this; }; return r; };
  let release; const shared = new Promise(resolve => { release = resolve; });
  const dependencies = { resolve: () => shared };
  const a = response(), b = response(); let bNext = 0;
  const slow = createFinancialHandler(20, dependencies)(req, a, error => errorHandler(error, req, a, () => {}));
  const disconnected = createFinancialHandler(1000, dependencies)(req, b, () => { bNext++; });
  b.emit("close");
  await Promise.all([slow, disconnected, keepAlive(30)]);
  assert.equal(a.statusCode, 504); assert.equal(a.body.code, "REQUEST_TIMEOUT");
  assert.equal(bNext, 0); assert.equal(b.body, undefined);
  assert.equal(a.listenerCount("close"), 0); assert.equal(b.listenerCount("close"), 0);
  release({ resolution: { ticker: "TEST.NS" }, identityKey: null });
  await keepAlive(5);
  assert.equal(a.statusCode, 504); assert.equal(b.body, undefined);
});
