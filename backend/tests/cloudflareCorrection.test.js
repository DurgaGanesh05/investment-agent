import { attachProcessLifecycle } from "../src/utils/processLifecycle.js";
import test, { before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, getEventListeners } from "node:events";
import { env } from "../src/config/env.js";
import { runInvestmentResearchWorkflow } from "../src/langgraph/investmentResearchGraph.js";
import { generateJsonWithGroq, resetGroqClient, setGroqClient, setGroqTpmLimiter, workflowStorage } from "../src/services/groqService.js";
import { createGroqTpmLimiter } from "../src/services/groqTpmLimiter.js";
import { attemptBudget, correctionNeurons } from "../src/services/cloudflareCorrection.js";
import { reserveAmount, reconcileUsage } from "../src/services/cloudflareNeuronLimiter.js";
import { createNeuronStore } from "../src/services/cloudflareNeuronStore.js";
import { offlineNeuronDb, today } from "./fixtures/offlineNeuronDb.js";
import { createRequestDeadline } from "../src/utils/requestDeadline.js";
import { logger } from "../src/utils/logger.js";
import { buildMeasurementFixtures } from "./fixtures/promptMeasurementFixtures.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { describeResearchError } from "../../frontend/src/utils/researchErrorMessage.js";

const DAY = 86400000;
const MODEL = "@cf/openai/gpt-oss-120b";
const usage = { prompt_tokens: 3021, completion_tokens: 551, total_tokens: 3572 };
const report = {
  overview: "Balanced outlook", industry: "Services", strengths: ["Scale"], risks: ["Competition"],
  fundamentalAssessment: { businessQuality: "Durable", competitiveAdvantage: "Scale", financialHealth: "Evidence is limited." },
  keyCatalysts: ["Demand"], keyConcerns: ["Costs"], investmentThesis: "Balanced",
  bullCase: "Demand may improve if prices fall.", bearCase: "Demand could weaken if prices rise.",
  recommendation: "Hold", confidence: 0, reasoning: "Balanced risks"
};
const invalid = { ...report, overview: "It outperforms its peers." };
const groq = (data, total_tokens) => ({
  choices: [{ message: { content: JSON.stringify(data) }, finish_reason: "stop" }], usage: { total_tokens }
});
function response({ content = JSON.stringify(report), model = MODEL, finish = "stop", accounting = usage, header = "133.69", choices } = {}) {
  return Response.json({ model, usage: accounting, choices: choices ?? [
    { message: { role: "assistant", content }, finish_reason: finish }
  ] }, { headers: { "cf-ai-neurons": header } });
}

let bank, corporate, days = 0;
before(async () => {
  const fixtures = await buildMeasurementFixtures();
  function inputs(id) {
    const f = fixtures.find(item => item.id === id);
    const { ticker, exchange } = f.data.company;
    return { company: f.company, ticker, financialData: f.data, financialMetrics: f.metrics, externalResearch: f.evidence,
      resolution: { status: "ACTIVE", verified: true, directoryVerified: true, providerVerified: true,
        canonicalName: f.company, ticker, exchange } };
  }
  bank = inputs("bank_partial_three_evidence");
  corporate = inputs("corporate_partial_three_evidence");
});

let ledger;
beforeEach(t => {
  const old = Date.now;
  const offset = ++days * DAY;
  t.mock.method(Date, "now", () => old() + offset);
  ledger = offlineNeuronDb(t);
  process.env.CLOUDFLARE_D1_DATABASE_ID = "01234567-1234-1234-1234-123456789abc";
  process.env.CLOUDFLARE_D1_API_TOKEN = "c".repeat(40);
  env.groqApiKey = "offline-only";
  process.env.CLOUDFLARE_CORRECTION_MODE = "exclusive-single-instance";
  process.env.CLOUDFLARE_ACCOUNT_ID = "a".repeat(32);
  process.env.CLOUDFLARE_API_TOKEN = "b".repeat(40);
  t.after(() => {
    resetGroqClient();
    delete process.env.CLOUDFLARE_CORRECTION_MODE;
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    delete process.env.CLOUDFLARE_API_TOKEN;
    delete process.env.CLOUDFLARE_D1_API_TOKEN;
    delete process.env.CLOUDFLARE_D1_DATABASE_ID;
    env.groqApiKey = "";
  });
  t.mock.method(logger, "info", () => {});
  t.mock.method(logger, "warn", () => {});
  t.mock.method(logger, "error", () => {});
});

function setup(t, { initial = () => groq(invalid, 3669), send = () => response(), ms = 50000 } = {}) {
  const limiter = createGroqTpmLimiter();
  setGroqTpmLimiter(limiter);
  const create = t.mock.fn(initial);
  setGroqClient({ chat: { completions: { create } } });
  const post = t.mock.fn(send);
  t.mock.method(globalThis, "fetch", (url, options) => url.includes("/d1/") ? ledger.query(url, options) : post(url, options));
  const request = createRequestDeadline(ms);
  t.after(() => request.dispose());
  const run = (input = bank, requestDeadline = request) => runInvestmentResearchWorkflow({ ...input, requestDeadline });
  return { run, request, limiter, create, post };
}

test("ordinary Groq initial and correction remain primary, fallback uses identical full correction messages", async t => {
  let mode = "initial";
  const { run, create, post, limiter } = setup(t, {
    initial: () => mode === "initial" ? groq(report, 500) : mode === "correction" && create.mock.callCount() === 2
      ? groq(report, 500) : groq(invalid, mode === "fallback" ? 3669 : 2000)
  });
  await run();
  mode = "correction";
  await run();
  assert.equal(create.mock.callCount(), 3);
  assert.equal(post.mock.callCount(), 0);
  const expected = create.mock.calls[2].arguments[0];
  assert.ok(expected.messages[0].content.startsWith(create.mock.calls[1].arguments[0].messages[0].content + "\n\n"));
  assert.ok(!expected.messages[0].content.includes(invalid.overview));
  const fresh = createGroqTpmLimiter();
  setGroqTpmLimiter(fresh);
  mode = "fallback";
  const result = await run();
  assert.equal(result.ticker, bank.ticker);
  assert.equal(result.overview, report.overview);
  assert.equal(post.mock.callCount(), 1);
  assert.equal(create.mock.callCount(), 4);
  assert.equal(fresh.getState().usedTokens, 3669);
  assert.equal(limiter.getState().usedTokens, 3000);
  const [url, opts] = post.mock.calls[0].arguments;
  assert.ok(url.endsWith("/ai/v1/chat/completions"));
  assert.equal(opts.redirect, "error");
  assert.equal(opts.method, "POST");
  const body = JSON.parse(opts.body);
  assert.ok(JSON.stringify(body.messages) === JSON.stringify(expected.messages));
  delete body.messages;
  assert.deepEqual(body, { model: MODEL, temperature: 0.2, reasoning_effort: "low",
    max_tokens: 1600, response_format: { type: "json_object" }, stream: false });
  assert.equal(ledger.available(), 5866);
});

for (const reason of ["disabled", "missing", "bad account", "initial refusal", "short budget", "pre-cancel", "daily limit"]) {
  test("no fallback dispatch on " + reason, async t => {
    const { run, request, post, limiter, create } = setup(t, { ms: reason === "short budget" ? 10000 : 50000 });
    if (reason === "disabled") delete process.env.CLOUDFLARE_CORRECTION_MODE;
    if (reason === "missing") delete process.env.CLOUDFLARE_API_TOKEN;
    if (reason === "bad account") process.env.CLOUDFLARE_ACCOUNT_ID = "../bad";
    if (reason === "initial refusal") limiter.reserveTokens({ tokens: 6000 });
    if (reason === "daily limit") ledger.db.prepare("INSERT INTO cf_neurons_v1 VALUES (?, ?,1,'settled',6000,?)").run("a".repeat(36),today(),today());
    if (reason === "pre-cancel") request.disconnect();
    const before = ledger.available();
    const code = reason === "short budget" ? "REQUEST_TIMEOUT" : reason === "pre-cancel" ? "CLIENT_DISCONNECTED"
      : reason === "daily limit" ? "RATE_LIMIT_EXCEEDED" : "GROQ_TPM_CAPACITY_EXCEEDED";
    await assert.rejects(run(), { code });
    assert.equal(create.mock.callCount(), ["initial refusal", "pre-cancel"].includes(reason) ? 0 : 1);
    assert.equal(post.mock.callCount(), 0);
    assert.equal(ledger.available(), before);
    if (reason !== "daily limit") assert.equal(ledger.calls.length, 0);
  });
}

for (const failure of [{ status: 429 }, { status: 503 }, { code: "ECONNRESET" }, { code: "ETIMEDOUT" }]) {
  test("no fallback after correction dispatch " + (failure.status ?? failure.code), async t => {
    const { run, create, post } = setup(t, { initial: () => {
      if (create.mock.callCount() === 0) return groq(invalid, 1000);
      throw Object.assign(new Error("offline"), failure);
    } });
    await assert.rejects(run(), failure.status === 429 ? { code: "RATE_LIMIT_EXCEEDED" } :
      { code: "GROQ_TPM_CAPACITY_EXCEEDED", capacityPhase: "validation_correction" });
    assert.equal(create.mock.callCount(), 2);
    assert.equal(post.mock.callCount(), 0);
  });
}

for (const [name, send, code = "JSON_EXTRACTION_FAILED"] of [
  ["peer", () => response({ content: JSON.stringify({ ...report, risks: [invalid.overview] }) }), "UNSUPPORTED_FINANCIAL_CLAIM"],
  ["schema", () => response({ content: "{}" }), "SCHEMA_VALIDATION_FAILED"],
  ["malformed", () => response({ content: "{" })],
  ["duplicate", () => response({ content: '{"a":1,"a":2}' })],
  ["truncation", () => response({ finish: "length" })],
  ["model", () => response({ model: "other" })],
  ["envelope", () => response({ choices: [] })],
  ["oversized", () => response({ content: "x".repeat(131073) })],
  ["rate limit", () => new Response(null, { status: 429 }), "RATE_LIMIT_EXCEEDED"],
  ["redirect", () => new Response(null, { status: 307 }), "UPSTREAM_ERROR"],
  ["transport", () => Promise.reject(new Error("private body")), "UPSTREAM_ERROR"]
]) {
  test("fallback stops after " + name, async t => {
    const { run, create, post } = setup(t, { send });
    await assert.rejects(run(), e => {
      assert.equal(e.code, code);
      assert.ok(!JSON.stringify(e).includes(invalid.overview) && !e.message.includes("private body"));
      if (name === "rate limit") {
        const res = { status(n) { this.statusCode = n; return this; }, json(data) { this.data = data; } };
        errorHandler(e, {}, res, () => {});
        assert.equal(res.statusCode, 503);
        assert.equal(describeResearchError({ response: res }).title, "Provider rate limit reached");
      }
      return true;
    });
    assert.equal(create.mock.callCount(), 1);
    assert.equal(post.mock.callCount(), 1);
    if (name === "peer") {
      const failures = logger.info.mock.calls.map(c => c.arguments[1]).filter(v => v?.validationCategory);
      assert.deepEqual(failures.map(v => [v.stage, v.validationCategory, v.fieldPath]), [
        ["output", "UNSUPPORTED_PEER_CLAIM", "overview"], ["correction", "UNSUPPORTED_PEER_CLAIM", "risks[0]"]
      ]);
      assert.equal(ledger.available(), 5866);
    }
  });
}

test("uninitialized restart is closed, exact-fit admission is atomic and outstanding work survives midnight", async t => {
  const store = createNeuronStore();
  const config = {};
  const empty = offlineNeuronDb(t, null);
  const db = offlineNeuronDb(t, 5788);
  let current = empty;
  t.mock.method(globalThis, "fetch", (...args) => current.query(...args));
  assert.equal(await store.reserve(config, 3213, 1600), null);
  current = db;
  assert.equal(db.available(), 212);
  const holds = await Promise.all([1, 2].map(() => store.reserve(config, 3213, 1600)));
  assert.ok(holds[0]);
  assert.equal(holds[1], null);
  assert.equal(db.available(), 0);
  const restart = createNeuronStore();
  assert.equal(await restart.reserve(config, 3213, 1600), null);
  const now = Date.now();
  Date.now.mock.mockImplementation(() => now + DAY);
  assert.equal(db.available(), 5788);
  assert.equal(await restart.reserve(config, 3213, 1600), null);
  await holds[0].settle("133.69", usage);
  await holds[0].settle("133.69", usage);
  const second = await restart.reserve(config, 3213, 1600);
  assert.equal(db.available(), 6000 - 212 - 134);
  await second.release();
  assert.equal(db.available(), 5866);
  Date.now.mock.mockImplementation(() => now);
  assert.equal(await store.reserve(config, 3213, 1600), null);
});

for (const [name, header, tokens, expected] of [
  ["missing", null, null, 212], ["missing header", null, usage, 212],
  ["bad header", "1.1x", usage, 212], ["zero", "0", usage, 212],
  ["invalid count", "133.69", { ...usage, total_tokens: "3572" }, 212],
  ["invalid reasoning", "133.69", { ...usage, completion_tokens_details: { reasoning_tokens: 552 } }, 212],
  ["contradiction", "1", usage, 212], ["overrun", "301.23", usage, 302],
  ["token overrun", "1", { prompt_tokens: 5900, completion_tokens: 1600, total_tokens: 7500 }, 297]
]) {
  test("conservative accounting for " + name, () => {
    const result = reconcileUsage(reserveAmount(3213, 1600), header, tokens);
    assert.equal(result.amount, expected);
    assert.equal(result.state, "uncertain");
  });
}

for (const phase of ["before admission", "after reservation", "reentrant", "late success", "late rejection", "late unknown"]) {
  test("fallback cancellation " + phase, async t => {
    const entered = Promise.withResolvers();
    const work = Promise.withResolvers();
    const { request, run, post, limiter } = setup(t, { send: (_, opts) => {
      entered.resolve(opts.signal);
      if (phase === "reentrant") {
        request.disconnect();
        return Promise.reject(new Error("late"));
      }
      return work.promise;
    } });
    if (phase === "before admission") {
      const reserve = limiter.reserveTokens;
      t.mock.method(limiter, "reserveTokens", arg => {
        try { return reserve(arg); }
        catch (error) { request.disconnect(); throw error; }
      });
    }
    if (phase === "after reservation") {
      const reserve = correctionNeurons.reserve.bind(correctionNeurons);
      t.mock.method(correctionNeurons, "reserve", async (...args) => {
        const hold = await reserve(...args);
        request.disconnect();
        return hold;
      });
    }
    const pending = run();
    if (phase.startsWith("late")) {
      const signal = await Promise.race([entered.promise, pending]);
      request.disconnect();
      assert.equal(signal.aborted, true);
    }
    await assert.rejects(pending, { code: "CLIENT_DISCONNECTED" });
    const sent = phase.startsWith("late") || phase === "reentrant";
    assert.equal(post.mock.callCount(), sent ? 1 : 0);
    assert.equal(ledger.available(), sent ? 5788 : 6000);
    if (phase === "late success") work.resolve(response());
    if (phase === "late rejection") work.reject(new Error("late"));
    if (phase === "late unknown") work.resolve(response({ header: "bad", accounting: null }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ledger.available(), phase === "late success" ? 5866 : sent ? 5788 : 6000);
    assert.equal(getEventListeners(request.signal, "abort").length, 0);
  });
}

test("overlapping bank and corporate corrections retain independent request and accounting ownership", async t => {
  let now = 0;
  const bankStarted = Promise.withResolvers();
  const bankWork = Promise.withResolvers();
  const { run, post } = setup(t, { send: () => {
    if (!post.mock.callCount()) {
      bankStarted.resolve();
      return bankWork.promise;
    }
    return response({ content: JSON.stringify({ ...report, overview: "Corporate outlook" }) });
  } });
  setGroqTpmLimiter(createGroqTpmLimiter({ now: () => now }));
  const other = createRequestDeadline();
  t.after(() => other.dispose());
  const first = run();
  await Promise.race([bankStarted.promise, first]);
  now += 61000; // Simulate a separate Groq capacity window while the first mock is pending.
  const second = await run(corporate, other);
  assert.equal(second.ticker, corporate.ticker);
  assert.equal(second.overview, "Corporate outlook");
  assert.equal(ledger.available(), 6000 - 134 - 212);
  bankWork.resolve(response());
  assert.equal((await first).ticker, bank.ticker);
  assert.equal(ledger.available(), 6000 - 268);
  assert.equal(post.mock.callCount(), 2);
});

test("retry with 300 ms left cannot reserve or dispatch after backoff", async t => {
  const { request, limiter, create } = setup(t, { initial: () => { throw Object.assign(new Error(), { status: 503 }); } });
  const reserve = t.mock.method(limiter, "reserveTokens");
  const start = Date.now();
  let now = start;
  t.mock.method(Date, "now", () => now);
  t.mock.method(Math, "random", () => 0.5);
  const timer = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (fn, ms, ...args) => {
    if (ms === 500) {
      now += ms;
      return timer(fn, 0, ...args);
    }
    return timer(fn, ms, ...args);
  });
  await assert.rejects(workflowStorage.run({ deadline: start + 800, requestDeadline: request },
    () => generateJsonWithGroq("offline")), { code: "REQUEST_TIMEOUT" });
  assert.equal(create.mock.callCount(), 1);
  assert.equal(reserve.mock.callCount(), 1);
  assert.equal(limiter.getState().activeReservations, 1);
});

for (const phase of ["after reservation", "during SDK", "before final validation"]) {
  test("workflow expiry " + phase + " prevents acceptance", async t => {
    const start = Date.now();
    let now = start;
    t.mock.method(Date, "now", () => now);
    const { run, limiter, create } = setup(t, { initial: () => {
      if (phase === "during SDK") now += 45001;
      return groq(report, 500);
    } });
    if (phase === "after reservation") {
      const reserve = limiter.reserveTokens;
      t.mock.method(limiter, "reserveTokens", arg => {
        const hold = reserve(arg);
        now += 44700;
        return hold;
      });
    }
    if (phase === "before final validation") {
      logger.info.mock.mockImplementation(event => { if (event === "workflow_node_completed") now += 45001; });
    }
    await assert.rejects(run(), { code: "REQUEST_TIMEOUT" });
    assert.equal(create.mock.callCount(), phase === "after reservation" ? 0 : 1);
    assert.equal(limiter.getState().usedTokens, phase === "after reservation" ? 0 : 500);
  });
}

test("budget error cannot invoke the correction callback", async t => {
  const { create } = setup(t);
  const callback = t.mock.fn();
  await assert.rejects(generateJsonWithGroq("offline", { maxRequestTokens: 1, onCorrectionRefusal: callback }),
    { code: "REQUEST_TOKEN_BUDGET_EXCEEDED" });
  assert.equal(callback.mock.callCount(), 0);
  assert.equal(create.mock.callCount(), 0);
});

test("Cloudflare hard timeout stops waiting and late success reconciles once", async t => {
  const work = Promise.withResolvers();
  const { run, post } = setup(t, { send: () => {
    expire();
    return work.promise;
  } });
  let expire;
  const timer = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (fn, ms, ...args) => {
    if (ms === 15000) expire = fn;
    return timer(fn, ms, ...args);
  });
  await assert.rejects(run(), { code: "REQUEST_TIMEOUT" });
  assert.equal(post.mock.callCount(), 1);
  assert.equal(ledger.available(), 5788);
  work.resolve(response());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ledger.available(), 5866);
});

test("a public capacity code on an SDK error is insufficient to switch", async t => {
  const { run, create, post } = setup(t, { initial: () => {
    if (!create.mock.callCount()) return groq(invalid, 1000);
    throw Object.assign(new Error("offline"), { code: "GROQ_TPM_CAPACITY_EXCEEDED", capacityPhase: "validation_correction" });
  } });
  await assert.rejects(run(), { code: "UPSTREAM_ERROR" });
  assert.equal(post.mock.callCount(), 0);
  assert.equal(create.mock.callCount(), 2);
});

test("malformed billing metadata cannot credit an otherwise valid correction", async t => {
  const { run } = setup(t, { send: () => response({ header: "bad", accounting: {} }) });
  const result = await run();
  assert.equal(result.ticker, bank.ticker);
  assert.equal(ledger.available(), 5788);
});

test("Cloudflare maximum and minimum respect the accounting and finalization budgets", () => {
  for (const ms of [12000, 15000, 18000, 20000]) {
    assert.equal(attemptBudget(ms + 2000, 1500), Math.min(15000, ms));
  }
  assert.throws(() => attemptBudget(13999, 1500), { code: "REQUEST_TIMEOUT" });
  assert.equal(attemptBudget(14800, 1500), 12800);
});

for (const stage of ["headers", "body", "envelope", "generated JSON"]) {
  test("delayed abort timer cannot accept expired " + stage, async t => {
    let offset = 0;
    const clock = performance.now.bind(performance);
    t.mock.method(performance, "now", () => clock() + offset);
    const parse = JSON.parse;
    const { run, post } = setup(t, { send: () => {
      const res = response();
      if (stage === "headers") offset = 15100;
      if (stage === "body") {
        const get = res.headers.get.bind(res.headers);
        t.mock.method(res.headers, "get", key => {
          if (key === "content-length") offset = 15100;
          return get(key);
        });
      }
      t.mock.method(JSON, "parse", (text, ...args) => {
        const data = parse(text, ...args);
        if ((stage === "envelope" && data?.model === MODEL) ||
            (stage === "generated JSON" && data?.overview === report.overview)) offset = 15100;
        return data;
      });
      return res;
    } });
    await assert.rejects(run(), { code: "REQUEST_TIMEOUT" });
    assert.equal(post.mock.callCount(), 1);
    assert.equal(ledger.available(), 5866);
  });
}

for (const code of [3036, 3040, "3036", 1234]) {
  test("strict rate classification " + typeof code + " " + code, async t => {
    const { run } = setup(t, { send: () => Response.json({ success: false, errors: [{ code }] }, { status: 429 }) });
    await assert.rejects(run(), { code: "RATE_LIMIT_EXCEEDED", statusCode: 503 });
    assert.equal(ledger.available(), code === 3036 ? 0 : 5788);
  });
}

test("malformed optional details cannot earn credit", () => {
  for (const details of [null, [], "invalid", 1, { reasoning_tokens: -1 }, { reasoning_tokens: Infinity }]) {
    assert.deepEqual(reconcileUsage(212, "133.69", { ...usage, completion_tokens_details: details }),
      { amount: 212, state: "uncertain" });
  }
});

for (const key of ["CLOUDFLARE_D1_DATABASE_ID", "CLOUDFLARE_D1_API_TOKEN"]) {
  test("missing " + key + " leaves both transports inactive", async t => {
    delete process.env[key];
    const { run, post } = setup(t);
    await assert.rejects(run(), { code: "GROQ_TPM_CAPACITY_EXCEEDED" });
    assert.equal(ledger.calls.length, 0);
    assert.equal(post.mock.callCount(), 0);
  });
}

for (const fault of [401, 403, 429, 503, "offline", "malformed", "too large", "duplicate key",
  "wrong row", "two rows", "statement error", "commit lost", "cancel", "timeout"]) {
  test("no inference on D1 admission failure " + fault, async t => {
    const { run, post, create, request } = setup(t);
    const query = ledger.query;
    let attempts = 0;
    ledger.query = async (...args) => {
      attempts++;
      if (typeof fault === "number") return new Response("private details", { status: fault });
      if (fault === "offline") throw new Error("private details");
      if (fault === "malformed") return new Response("{");
      if (fault === "too large") return new Response(" ".repeat(16385));
      if (fault === "duplicate key") return new Response('{"success":false,"success":true}');
      const data = await query(...args).json();
      if (fault === "commit lost") throw new Error("private details");
      if (fault === "cancel") request.disconnect();
      if (fault === "timeout") {
        const clock = performance.now.bind(performance);
        t.mock.method(performance, "now", () => clock() + 1600);
      }
      if (fault === "wrong row") data.result[0].results[0].op = "other";
      if (fault === "two rows") data.result[0].results.push(data.result[0].results[0]);
      if (fault === "statement error") data.result[0].success = false;
      return Response.json(data);
    };
    await assert.rejects(run(), e => {
      assert.equal(e.code, fault === "cancel" ? "CLIENT_DISCONNECTED" : "UPSTREAM_ERROR");
      assert.ok(!JSON.stringify(e).includes("private details"));
      return true;
    });
    assert.equal(attempts, 1);
    assert.equal(post.mock.callCount(), 0);
    assert.equal(create.mock.callCount(), 1);
    for (const row of ledger.rows()) assert.equal(row.state, "pending");
  });
}

test("deadline lost after the durable write releases only the undispatched hold", async t => {
  const { run, post, request } = setup(t);
  const remaining = request.remainingMs;
  request.remainingMs = () => ledger.calls.length ? 13999 : remaining();
  await assert.rejects(run(), { code: "REQUEST_TIMEOUT" });
  assert.equal(post.mock.callCount(), 0);
  assert.equal(ledger.rows()[0].state, "released");
  assert.equal(ledger.available(), 6000);
});

test("storage expiry during settlement cannot authorize a second inference", async t => {
  const { run, post, create } = setup(t);
  const query = ledger.query;
  ledger.query = (...args) => {
    if (ledger.calls.length) {
      const clock = performance.now.bind(performance);
      t.mock.method(performance, "now", () => clock() + 1501);
      return Response.json({ success: false });
    }
    return query(...args);
  };
  await assert.rejects(run(), { code: "UPSTREAM_ERROR" });
  assert.equal(ledger.rows()[0].state, "pending");
  assert.equal(post.mock.callCount(), 1);
  assert.equal(create.mock.callCount(), 1);
});

test("a cancelled consumer does not abort independently bounded settlement", async t => {
  const { run, post, request } = setup(t);
  const query = ledger.query;
  ledger.query = (...args) => {
    if (ledger.calls.length) {
      request.disconnect();
      assert.equal(args[1].signal.aborted, false);
    }
    return query(...args);
  };
  await assert.rejects(run(), { code: "CLIENT_DISCONNECTED" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ledger.rows()[0].state, "settled");
  assert.equal(ledger.available(), 5866);
  assert.equal(post.mock.callCount(), 1);
});

test("accounting payloads contain only operation, day, bounded charges, active IDs and state", async t => {
  const { run } = setup(t);
  await run();
  const [reserve, close] = ledger.calls;
  assert.equal(ledger.calls.length, 2);
  assert.match(reserve.params[0], /^[a-f0-9-]{36}$/);
  assert.deepEqual(reserve.params.slice(1), [String(today()),"212","[]"]);
  assert.deepEqual(close.params, [...reserve.params.slice(0,3),"settled","134"]);
  assert.ok(ledger.calls.every(c => !c.sql.includes(bank.company) && !c.sql.includes(invalid.overview)));
});

for (const body of ["{", '{"errors":[{"code":3036}],"success":true}',
  '{"success":false,"errors":[{"code":3036},{"code":3040}]}',
  '{"success":false,"errors":[{"code":3036}]}' + " ".repeat(8192)]) {
  test("untrusted quota envelope cannot establish daily exhaustion " + body.length, async t => {
    const { run, post } = setup(t, { send: () => new Response(body, { status: 429 }) });
    await assert.rejects(run(), { code: "RATE_LIMIT_EXCEEDED" });
    assert.equal(ledger.rows()[0].state, "uncertain");
    assert.equal(post.mock.callCount(), 1);
  });
}

for (const phase of ["reservation", "late success", "late rejection", "settlement", "timeout", "second signal"]) {
  test("shutdown during Cloudflare " + phase, async t => {
    const proc = new EventEmitter();
    const exits = [];
    let expire;
    const lifecycle = attachProcessLifecycle({
      proc, server: { close: callback => callback() }, exit: code => exits.push(code),
      setTimer(fn, ms) { assert.equal(ms, 10000); expire = fn; return {}; }, clearTimer() {}
    });
    t.after(() => lifecycle.detach());
    const gate = Promise.withResolvers();
    const entered = Promise.withResolvers();
    const query = ledger.query;
    const pause = async () => { entered.resolve(); await gate.promise; };
    const duringWrite = phase === "reservation" || phase === "settlement";
    ledger.query = async (...args) => {
      if (duringWrite && ledger.calls.length === Number(phase === "settlement")) await pause();
      return query(...args);
    };
    const { run, request, post } = setup(t, { send: async () => {
      if (!duringWrite) await pause();
      if (phase === "late rejection") throw new Error("offline");
      return response();
    } });
    const result = run();
    await Promise.race([entered.promise, result]);
    if (phase !== "reservation") {
      request.disconnect();
      await assert.rejects(result, { code: "CLIENT_DISCONNECTED" });
    }
    proc.emit("SIGTERM");
    const early = exits.slice();
    const forced = phase === "timeout" || phase === "second signal";
    if (forced) {
      assert.equal(ledger.rows()[0].state, "pending");
      if (phase === "timeout") expire();
      else proc.emit("SIGINT");
      assert.deepEqual(exits, [1]);
    }
    gate.resolve();
    if (phase === "reservation") await result;
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(early, []);
    assert.deepEqual(exits, [forced ? 1 : 0]);
    assert.equal(post.mock.callCount(), 1);
    assert.equal(ledger.calls.length, 2);
    assert.equal(ledger.rows()[0].state, phase === "late rejection" ? "uncertain" : "settled");
  });
}
