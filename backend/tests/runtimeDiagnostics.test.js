import test from "node:test";
import assert from "node:assert/strict";
import { logger } from "../src/utils/logger.js";
import { diagnostic } from "../src/utils/diagnostics.js";
import { runWithRequestContext, getRequestId } from "../src/utils/requestContext.js";
import { env } from "../src/config/env.js";
import { fetchIndianApiEndpoint } from "../src/services/providers/indianApiProvider.js";
import { selectIndianApiListing } from "../src/services/providers/indianApiDiscoveryProvider.js";
import { resolveCompanyWithProviderData } from "../src/services/companyResolution/companyResolutionService.js";
import { TavilyResearchProvider } from "../src/services/providers/tavilyResearchProvider.js";
import { generateJsonWithGroq, setGroqClient, resetGroqClient } from "../src/services/groqService.js";

const capture = async (fn) => {
  const entries = [];
  const original = logger.info;
  logger.info = (event, data) => entries.push({ event, ...data, requestId: getRequestId() });
  try { await fn(entries); } finally { logger.info = original; }
};
const mockFetch = async (fn, run) => {
  const old = globalThis.fetch, oldKey = env.indianApiApiKey;
  globalThis.fetch = fn; env.indianApiApiKey = "synthetic-secret";
  try { await run(); } finally { globalThis.fetch = old; env.indianApiApiKey = oldKey; }
};

test("diagnostics allowlist rejects payloads and isolates logger failures", async () => {
  await capture(async (entries) => {
    diagnostic("provider_operation", { provider: "indianapi", operation: "stock", outcome: "failure", reason: "secret-payload-sentinel", payload: "secret-payload-sentinel", attemptCount: 1 });
    assert.equal(JSON.stringify(entries).includes("secret-payload-sentinel"), false);
    assert.equal(entries[0].attemptCount, 1);
    diagnostic("unrecognized", { payload: "secret" });
    assert.equal(entries.length, 1);
  });
  const original = logger.info;
  logger.info = () => { throw new Error("broken logger"); };
  try { assert.doesNotThrow(() => diagnostic("resolution", { outcome: "failure" })); }
  finally { logger.info = original; }
});

test("IndianAPI diagnostic distinguishes dispatched attempt and phase timings", async () => {
  await capture(async (entries) => mockFetch(async () => new Response('{"ok":true}'), async () => {
    await runWithRequestContext({ requestId: "request-test-123" }, () => fetchIndianApiEndpoint("stock", {}, { maxRetries: 0 }));
    const attempt = entries.find((e) => e.event === "provider_attempt");
    const operation = entries.find((e) => e.event === "provider_operation");
    assert.equal(attempt.attempt, 1); assert.equal(attempt.statusCode, 200);
    assert.equal(typeof attempt.headerMs, "number"); assert.equal(typeof attempt.bodyMs, "number"); assert.equal(typeof attempt.parseMs, "number");
    assert.equal(operation.attemptCount, 1); assert.equal(operation.requestId, "request-test-123");
  }));
});

test("IndianAPI header and body timeout diagnostics report the correct phase", async () => {
  for (const phase of ["headers", "body"]) await capture(async (entries) => mockFetch(async (_url, options) => {
    if (phase === "headers") return new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(Object.assign(new Error("timeout"), { name: "AbortError" }))));
    return { ok: true, status: 200, text: () => new Promise(() => {}) };
  }, async () => {
    await assert.rejects(() => fetchIndianApiEndpoint("stock", {}, { maxRetries: 0, timeoutMs: 5 }), { code: "FINANCIAL_PROVIDER_TIMEOUT" });
    assert.equal(entries.find((e) => e.event === "provider_attempt").timeoutPhase, phase);
    assert.equal(entries.find((e) => e.event === "provider_operation").attemptCount, 1);
  }));
});

test("resolution diagnostics distinguish no exact ticker and ambiguity without inputs", async () => {
  await capture(async (entries) => {
    assert.equal(selectIndianApiListing([{ exchangeCodeNsi: "OTHER" }], "HDFCBANK.NS", "symbol"), null);
    assert.throws(() => selectIndianApiListing([{ commonName: "HDFC Bank" }, { commonName: "HDFC Life" }], "hdfc", "name"), { code: "AMBIGUOUS_COMPANY" });
    assert.equal(entries[0].reason, "no_exact_match"); assert.equal(entries[0].matchCount, 0);
    assert.equal(entries[1].reason, "multiple_matches"); assert.equal(entries[1].candidateCount, 2); assert.equal(entries[1].matchCount, 0);
    assert.equal(JSON.stringify(entries).includes("HDFCBANK"), false);
  });
  await capture(async (entries) => mockFetch(async () => new Response("[]"), async () => {
    await assert.rejects(() => resolveCompanyWithProviderData("HDFCBANK.NS", { useDirectory: false }), { code: "MALFORMED_PROVIDER_RESPONSE" });
    const result = entries.find((e) => e.event === "resolution");
    assert.equal(result.inputKind, "suffixed_ticker"); assert.equal(result.exchange, "NSE");
    assert.equal(result.reason, "malformed_response");
  }));
});

test("Tavily diagnostics separate search classification and attempt count", async () => {
  await capture(async (entries) => mockFetch(async () => new Response('{"results":[]}'), async () => {
    await new TavilyResearchProvider()._executeSingleSearch("synthetic", "private-query-sentinel", { topic: "news", diagnosticKind: "baseline_news" });
    assert.equal(entries.find((e) => e.event === "provider_operation").attemptCount, 1);
    assert.equal(entries.find((e) => e.event === "provider_attempt").operation, "baseline_news");
    assert.equal(JSON.stringify(entries).includes("private-query-sentinel"), false);
  }));
});

test("Groq diagnostics distinguish missing usage and local budget rejection", async () => {
  const oldKey = env.groqApiKey; env.groqApiKey = "synthetic";
  setGroqClient({ chat: { completions: { create: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }) } } });
  try {
    await capture(async (entries) => {
      await generateJsonWithGroq("private-prompt-sentinel", { maxRetries: 0 });
      const success = entries.find((e) => e.event === "groq_generation");
      assert.equal(success.attemptCount, 1); assert.equal(success.usageAvailable, false); assert.equal(success.totalTokens, undefined);
      assert.equal(JSON.stringify(entries).includes("private-prompt-sentinel"), false);
      await assert.rejects(() => generateJsonWithGroq("x".repeat(40000), { maxRetries: 0 }), { code: "REQUEST_TOKEN_BUDGET_EXCEEDED" });
      assert.equal(entries.filter((e) => e.event === "groq_generation").at(-1).reason, "local_budget");
      assert.equal(entries.filter((e) => e.event === "groq_generation").at(-1).attemptCount, 0);
    });
  } finally { resetGroqClient(); env.groqApiKey = oldKey; }
});

test("diagnostics classify non-retryable provider rate limits without extra calls", async () => {
  let calls = 0;
  await capture(async (entries) => mockFetch(async () => { calls++; return new Response("rate limited", { status: 429 }); }, async () => {
    await assert.rejects(() => fetchIndianApiEndpoint("stock", {}, { maxRetries: 2 }), { code: "RATE_LIMIT_EXCEEDED" });
    assert.equal(calls, 1);
    assert.equal(entries.find((e) => e.event === "provider_operation").reason, "rate_limit");
    assert.equal(entries.filter((e) => e.event === "provider_attempt").length, 1);
  }));
});

test("Groq diagnostics distinguish upstream rate limit from local rejection", async () => {
  const oldKey = env.groqApiKey; env.groqApiKey = "synthetic";
  let calls = 0;
  setGroqClient({ chat: { completions: { create: async () => { calls++; throw { status: 429, headers: { "retry-after": "3" } }; } } } });
  try {
    await capture(async (entries) => {
      await assert.rejects(() => generateJsonWithGroq("prompt", { maxRetries: 2 }), { code: "RATE_LIMIT_EXCEEDED" });
      const result = entries.find((e) => e.event === "groq_generation");
      assert.equal(result.reason, "rate_limit"); assert.equal(result.retryAfterSeconds, 3);
      assert.equal(result.attemptCount, 1); assert.equal(calls, 1);
    });
  } finally { resetGroqClient(); env.groqApiKey = oldKey; }
});

test("IndianAPI retry diagnostics count two attempts and one logical operation", async () => {
  let calls = 0;
  await capture(async (entries) => mockFetch(async () => ++calls === 1 ? new Response("server error", { status: 503 }) : new Response('{"ok":true}'), async () => {
    await fetchIndianApiEndpoint("stock", {}, { maxRetries: 1 });
    const attempts = entries.filter((e) => e.event === "provider_attempt");
    const operations = entries.filter((e) => e.event === "provider_operation");
    assert.equal(calls, 2); assert.equal(attempts.length, 2); assert.equal(operations.length, 1);
    assert.equal(operations[0].attemptCount, 2);
    assert.deepEqual(attempts.map((e) => e.outcome), ["failure", "success"]);
  }));
});

test("shared financial failures correlate a single operation with the waiting caller", async () => {
  const { getFinancialData, clearFinancialCache } = await import("../src/services/financialDataService.js");
  const { createFinancialProviderAdapter } = await import("../src/services/providers/financialProviderAdapter.js");
  let release, calls = 0;
  const gate = new Promise((resolve) => { release = resolve; });
  const adapter = createFinancialProviderAdapter({ providerName: "Fixture", fetchFinancialBundle: async () => { calls++; await gate; throw new Error("synthetic failure"); } });
  clearFinancialCache();
  await capture(async (entries) => {
    const a = runWithRequestContext({ requestId: "request-owner-1" }, () => getFinancialData("RELIANCE.NS", { adapter }));
    const b = runWithRequestContext({ requestId: "request-waiter-2" }, () => getFinancialData("RELIANCE.NS", { adapter }));
    const results = Promise.allSettled([a, b]);
    release(); await results;
    const work = entries.filter((e) => e.event === "acquisition" && e.stage === "adapter");
    const wait = entries.find((e) => e.event === "acquisition" && e.stage === "wait");
    assert.equal(calls, 1); assert.equal(work.length, 1); assert.equal(work[0].operationId, wait.operationId);
    assert.equal(work[0].requestId, "request-owner-1"); assert.equal(wait.requestId, "request-waiter-2");
  });
  clearFinancialCache();
});
