import test from "node:test";
import assert from "node:assert/strict";

import { env } from "../src/config/env.js";
import { AppError } from "../src/utils/appError.js";
import { logger } from "../src/utils/logger.js";
import { runWithRequestContext } from "../src/utils/requestContext.js";
import {
  MAX_FINANCIAL_CACHE_ENTRIES,
  clearFinancialCache,
  getFinancialCacheSize,
  getFinancialData,
  hasFinancialCacheEntry
} from "../src/services/financialDataService.js";
import { createFinancialProviderAdapter } from "../src/services/providers/financialProviderAdapter.js";
import { fetchIndianApiEndpoint } from "../src/services/providers/indianApiProvider.js";

const buildMockBundle = (symbol = "RELIANCE.NS", price = 1350, provider = "IndianAPI") => ({
  provider,
  providerSymbol: symbol,
  retrievedAt: "2026-12-05T12:00:00.000Z",
  identity: {
    name: symbol === "RELIANCE.NS" ? "Reliance Industries" : `${symbol} Corp`,
    ticker: symbol,
    providerSymbol: symbol,
    exchange: symbol.endsWith(".NS") ? "NSE" : "NASDAQ",
    exchangeMic: null,
    country: symbol.endsWith(".NS") ? "IN" : "US",
    currency: symbol.endsWith(".NS") ? "INR" : "USD",
    securityType: "Common Stock",
    shareClass: null,
    isin: null
  },
  quote: {
    price,
    previousClose: price - 1,
    marketCap: 1_000_000,
    sharesOutstanding: 1_000,
    currency: symbol.endsWith(".NS") ? "INR" : "USD",
    currencySource: "QUOTE_REPORTED",
    priceTimestamp: null,
    isDelayed: null
  },
  statements: {
    incomeStatements: [
      {
        fiscalDate: "2026-03-31",
        filingDate: null,
        acceptedDate: null,
        periodType: "Annual",
        reportingPeriodStart: null,
        reportingPeriodEnd: null,
        financialYear: 2026,
        consolidated: true,
        sourceUrl: null,
        revenue: 1000,
        grossProfit: 400,
        operatingIncome: 250,
        netIncome: 200,
        eps: 2.0,
        interestIncomeBank: null,
        netInterestIncome: null,
        nonInterestIncomeBank: null,
        currency: symbol.endsWith(".NS") ? "INR" : "USD",
        unitScale: 1,
        unitScaleSource: "EXPLICIT",
        currencySource: "EXPLICIT"
      }
    ],
    balanceSheets: [
      {
        fiscalDate: "2026-03-31",
        filingDate: null,
        acceptedDate: null,
        periodType: "Annual",
        reportingPeriodStart: null,
        reportingPeriodEnd: null,
        financialYear: 2026,
        consolidated: true,
        sourceUrl: null,
        totalAssets: 2000,
        totalLiabilities: 800,
        totalDebt: 300,
        cashAndEquivalents: 500,
        totalShareholderEquity: 1200,
        currentAssets: 900,
        currentLiabilities: 400,
        currency: symbol.endsWith(".NS") ? "INR" : "USD",
        unitScale: 1,
        unitScaleSource: "EXPLICIT",
        currencySource: "EXPLICIT"
      }
    ],
    cashFlows: []
  }
});

test("computed COMPLETE snapshot retains metadata and values on cache hit", async () => {
  clearFinancialCache();
  let calls = 0;
  const adapter = createFinancialProviderAdapter({ providerName: "Complete Fixture", fetchFinancialBundle: async (symbol) => {
    calls++;
    const bundle = buildMockBundle(symbol, 1350, "Complete Fixture");
    Object.assign(bundle.identity, { exchange: "NSE", exchangeMic: "XNSE", country: "IN", currency: "INR", securityType: "Common Stock", shareClass: "Ordinary", isin: "INE000000001", industry: "Software" });
    Object.assign(bundle.quote, { priceTimestamp: "2026-12-05T12:00:00.000Z" });
    const common = { fiscalDate: "2026-03-31", filingDate: "2026-05-01", periodType: "Annual", reportingPeriodStart: "2025-04-01", reportingPeriodEnd: "2026-03-31", financialYear: 2026, consolidated: true, currency: "INR", currencySource: "STATEMENT_REPORTED" };
    Object.assign(bundle.statements.incomeStatements[0], common, { dilutedShares: 100 });
    Object.assign(bundle.statements.balanceSheets[0], common);
    bundle.statements.cashFlowStatements = [{ ...common, operatingCashFlow: 250, capitalExpenditures: -50, freeCashFlow: 200 }];
    return bundle;
  } });
  const first = await getFinancialData("RELIANCE.NS", { adapter });
  const second = await getFinancialData("RELIANCE.NS", { adapter });
  assert.equal(first.metadata.completeness.status, "COMPLETE");
  assert.equal(first.metadata.completeness.complete, true);
  assert.deepEqual(second.metadata.completeness, first.metadata.completeness);
  assert.equal(second.financials.revenue, first.financials.revenue);
  assert.equal(second.market.price, 1350);
  assert.equal(calls, 1);
  clearFinancialCache();
});

test("cache admission rejects provider mismatch and recovers on a subsequent retrieval", async () => {
  clearFinancialCache();
  let calls = 0;
  const adapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async (symbol) => buildMockBundle(symbol, 100, ++calls === 1 ? "Other Provider" : "IndianAPI")
  });
  const expectedIdentity = { ticker: "RELIANCE.NS", canonicalName: "Reliance Industries", providerSource: "IndianAPI", providerVerified: true };
  await assert.rejects(() => getFinancialData("RELIANCE.NS", { adapter, expectedIdentity }), { code: "PROVIDER_IDENTITY_MISMATCH" });
  assert.equal(hasFinancialCacheEntry("RELIANCE.NS", "IndianAPI"), false);
  await getFinancialData("RELIANCE.NS", { adapter, expectedIdentity });
  await getFinancialData("RELIANCE.NS", { adapter, expectedIdentity });
  assert.equal(calls, 2);
  clearFinancialCache();
});

test("final caller identity failure cannot leave a cached result", async () => {
  clearFinancialCache();
  let calls = 0;
  const adapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async (symbol) => { calls++; return buildMockBundle(symbol); }
  });
  // Normalization accepts the absent expected name; the caller assertion requires it.
  await assert.rejects(() => getFinancialData("RELIANCE.NS", {
    adapter, expectedIdentity: { ticker: "RELIANCE.NS", providerVerified: true }
  }), { code: "PROVIDER_IDENTITY_MISMATCH" });
  assert.equal(hasFinancialCacheEntry("RELIANCE.NS", "IndianAPI"), false);
  await getFinancialData("RELIANCE.NS", { adapter });
  assert.equal(calls, 2);
  clearFinancialCache();
});

test("identity-verified incomplete snapshots remain inspectable and cacheable", async () => {
  clearFinancialCache();
  let calls = 0;
  const adapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async (symbol) => {
      calls++;
      const bundle = buildMockBundle(symbol);
      bundle.quote.price = null;
      return bundle;
    }
  });
  const first = await getFinancialData("RELIANCE.NS", { adapter });
  const second = await getFinancialData("RELIANCE.NS", { adapter });
  assert.equal(first.metadata.providerIdentity.verified, true);
  assert.equal(first.metadata.completeness.complete, false);
  assert.equal(second.metadata.completeness.status, "INCOMPLETE");
  assert.equal(calls, 1);
  clearFinancialCache();
});

test("unverified identity is rejected without cache admission even without expected identity", async () => {
  clearFinancialCache();
  const adapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async (symbol) => {
      const bundle = buildMockBundle(symbol);
      bundle.identity.name = null;
      return bundle;
    }
  });
  await assert.rejects(() => getFinancialData("RELIANCE.NS", { adapter }), { code: "PROVIDER_IDENTITY_UNVERIFIED" });
  assert.equal(hasFinancialCacheEntry("RELIANCE.NS", "IndianAPI"), false);
  clearFinancialCache();
});

test("conflicting cache and in-flight callers cannot overwrite a valid snapshot", async () => {
  clearFinancialCache();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  const adapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async (symbol) => { calls++; await gate; return buildMockBundle(symbol); }
  });
  const valid = { ticker: "RELIANCE.NS", canonicalName: "Reliance Industries", providerVerified: true };
  const invalid = { ...valid, canonicalName: "Different Company" };
  const first = getFinancialData("RELIANCE.NS", { adapter, expectedIdentity: valid });
  const waiter = getFinancialData("RELIANCE.NS", { adapter, expectedIdentity: invalid });
  const rejected = assert.rejects(waiter, { code: "PROVIDER_IDENTITY_MISMATCH" });
  release();
  await first;
  await rejected;
  assert.equal(calls, 2, "conflicting in-flight identities must acquire independently");
  await assert.rejects(() => getFinancialData("RELIANCE.NS", { adapter, expectedIdentity: invalid }), { code: "PROVIDER_IDENTITY_MISMATCH" });
  await getFinancialData("RELIANCE.NS", { adapter, expectedIdentity: valid });
  assert.equal(calls, 2, "cache hits still validate each caller without fetching");
  clearFinancialCache();
});

test("F15 isolates a rejecting initiator from valid waiters for the same listing", async () => {
  clearFinancialCache();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const adapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async symbol => {
      calls++;
      await gate;
      return buildMockBundle(symbol);
    }
  });
  const ticker = "RELIANCE.NS";
  const expectedIdentity = { ticker, canonicalName: "Reliance Industries", providerVerified: true };
  try {
    const rejected = assert.rejects(
      getFinancialData(ticker, { adapter, expectedIdentity: { ...expectedIdentity, canonicalName: "Different Company" } }),
      { code: "PROVIDER_IDENTITY_MISMATCH" }
    );
    const first = getFinancialData(ticker, { adapter, expectedIdentity });
    const second = getFinancialData(ticker, { adapter, expectedIdentity: { ...expectedIdentity } });
    release();
    const [, a, b] = await Promise.all([rejected, first, second]);
    assert.equal(a.company.name, "Reliance Industries");
    assert.deepEqual(a, b);
    assert.notEqual(a, b);
    assert.deepEqual(await getFinancialData(ticker, { adapter, expectedIdentity }), a);
    assert.equal(calls, 2);
    assert.equal(getFinancialCacheSize(), 1);
  } finally {
    release();
    clearFinancialCache();
  }
});

test("cache snapshots and concurrent consumer results have independent nested ownership", async () => {
  clearFinancialCache();
  let calls = 0;
  let retained;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const adapter = createFinancialProviderAdapter({ providerName: "IndianAPI", fetchFinancialBundle: async (symbol) => {
    calls++;
    retained = buildMockBundle(symbol);
    await gate;
    return retained;
  } });
  const initial = getFinancialData("RELIANCE.NS", { adapter });
  const concurrent = getFinancialData("RELIANCE.NS", { adapter });
  release();
  const [first, waiter] = await Promise.all([initial, concurrent]);
  const originalRevenue = waiter.financials.annualPeriods[0].revenue;
  first.market.price = 42;
  first.financials.annualPeriods[0].revenue = -1;
  first.metadata.providerIdentity.companyName = "Changed";
  first.metadata.completeness.missingFields.push("changed");
  retained.quote.price = -5;
  retained.statements.incomeStatements[0].revenue = -5;
  assert.equal(waiter.market.price, 1350);
  assert.equal(waiter.financials.annualPeriods[0].revenue, originalRevenue);
  assert.equal(waiter.metadata.providerIdentity.companyName, "Reliance Industries");
  assert.equal(waiter.metadata.completeness.missingFields.includes("changed"), false);
  const second = await getFinancialData("RELIANCE.NS", { adapter });
  assert.equal(second.market.price, 1350);
  assert.equal(second.financials.annualPeriods[0].revenue, originalRevenue);
  second.market.price = 77;
  assert.equal((await getFinancialData("RELIANCE.NS", { adapter })).market.price, 1350);
  assert.notEqual(first, waiter);
  assert.equal(calls, 1);
  clearFinancialCache();
});

test("distinct named adapters isolate cache and concurrent in-flight operations", async () => {
  clearFinancialCache();
  let firstCalls = 0;
  let secondCalls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const first = createFinancialProviderAdapter({ providerName: "IndianAPI", fetchFinancialBundle: async (symbol) => { firstCalls++; await gate; return buildMockBundle(symbol, 100); } });
  const second = createFinancialProviderAdapter({ providerName: "IndianAPI", fetchFinancialBundle: async (symbol) => { secondCalls++; await gate; return buildMockBundle(symbol, 200); } });
  const a = getFinancialData("RELIANCE.NS", { adapter: first });
  const aWaiter = getFinancialData("RELIANCE.NS", { adapter: first });
  const b = getFinancialData("RELIANCE.NS", { adapter: second });
  release();
  const [aResult, aShared, bResult] = await Promise.all([a, aWaiter, b]);
  assert.equal(aResult.market.price, 100);
  assert.equal(aShared.market.price, 100);
  assert.equal(bResult.market.price, 200);
  assert.equal((await getFinancialData("RELIANCE.NS", { adapter: first })).market.price, 100);
  assert.equal((await getFinancialData("RELIANCE.NS", { adapter: second })).market.price, 200);
  assert.equal(firstCalls, 1);
  assert.equal(secondCalls, 1);
  assert.equal(getFinancialCacheSize(), 2);
  clearFinancialCache();
});

test("normalization rejection is shared, does not cache and allows recovery", async () => {
  clearFinancialCache();
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const adapter = createFinancialProviderAdapter({ providerName: "IndianAPI", fetchFinancialBundle: async (symbol) => {
    calls++;
    if (calls === 1) { await gate; return null; }
    return buildMockBundle(symbol);
  } });
  const first = getFinancialData("RELIANCE.NS", { adapter });
  const second = getFinancialData("RELIANCE.NS", { adapter });
  const failures = Promise.allSettled([first, second]);
  release();
  const settled = await failures;
  assert.equal(settled[0].status, "rejected");
  assert.equal(settled[1].status, "rejected");
  assert.equal(settled[0].reason.code, "MALFORMED_PROVIDER_RESPONSE");
  assert.equal(getFinancialCacheSize(), 0);
  assert.equal((await getFinancialData("RELIANCE.NS", { adapter })).market.price, 1350);
  assert.equal(calls, 2);
  clearFinancialCache();
});

test("out-of-schema provider timestamp rejects during normalization without caching and recovers", async () => {
  clearFinancialCache();
  let calls = 0;
  const adapter = createFinancialProviderAdapter({ providerName: "IndianAPI", fetchFinancialBundle: async (symbol) => {
    const bundle = buildMockBundle(symbol);
    if (++calls === 1) bundle.retrievedAt = "+010000-01-01T00:00:00.000Z";
    return bundle;
  } });
  await assert.rejects(() => getFinancialData("RELIANCE.NS", { adapter }), { code: "MALFORMED_PROVIDER_RESPONSE" });
  assert.equal(getFinancialCacheSize(), 0);
  assert.equal((await getFinancialData("RELIANCE.NS", { adapter })).market.price, 1350);
  assert.equal(calls, 2);
  clearFinancialCache();
});

test("failed same-name adapter does not affect another adapter's cache", async () => {
  clearFinancialCache();
  const bad = createFinancialProviderAdapter({ providerName: "IndianAPI", fetchFinancialBundle: async () => { throw new Error("failure"); } });
  let calls = 0;
  const good = createFinancialProviderAdapter({ providerName: "IndianAPI", fetchFinancialBundle: async (symbol) => { calls++; return buildMockBundle(symbol); } });
  await getFinancialData("RELIANCE.NS", { adapter: good });
  await assert.rejects(() => getFinancialData("RELIANCE.NS", { adapter: bad }), /failure/);
  await getFinancialData("RELIANCE.NS", { adapter: good });
  assert.equal(calls, 1);
  clearFinancialCache();
});

test("cache inspection aggregates provider labels and reports stored expired entries", async () => {
  clearFinancialCache();
  const originalNow = Date.now;
  let now = 1000000;
  Date.now = () => now;
  try {
    const adapter = createFinancialProviderAdapter({ providerName: "IndianAPI", fetchFinancialBundle: async (symbol) => buildMockBundle(symbol) });
    await getFinancialData("RELIANCE.NS", { adapter, ttl: 5 });
    assert.equal(hasFinancialCacheEntry("reliance.ns", "IndianAPI"), true);
    now += 5;
    assert.equal(hasFinancialCacheEntry("RELIANCE.NS", "IndianAPI"), true);
    await getFinancialData("RELIANCE.NS", { adapter, ttl: 5 });
    assert.equal(hasFinancialCacheEntry("RELIANCE.NS", "IndianAPI"), true);
  } finally {
    Date.now = originalNow;
    clearFinancialCache();
  }
});

const captureDebugLogsDuring = async (fn) => {
  const originalLevel = logger.getLevel();
  const originalOut = process.stdout.write.bind(process.stdout);
  const outChunks = [];

  logger.setLevel("debug");
  process.stdout.write = (chunk, encoding, cb) => {
    outChunks.push(Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk));
    if (typeof encoding === "function") encoding();
    else if (typeof cb === "function") cb();
    return true;
  };

  try {
    const result = await fn();
    const logs = outChunks
      .join("")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.startsWith("{"))
      .map((l) => JSON.parse(l));
    return { result, logs };
  } finally {
    process.stdout.write = originalOut;
    logger.setLevel(originalLevel);
  }
};

test("1 & 2. Cache miss, hit, and requestId propagation emit structured debug logs without changing behavior", async () => {
  clearFinancialCache();
  let adapterCalls = 0;
  const adapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async (symbol) => {
      adapterCalls += 1;
      return buildMockBundle(symbol, 210, "IndianAPI");
    }
  });

  const { logs } = await captureDebugLogsDuring(async () => {
    await runWithRequestContext({ requestId: "cache-req-miss-1" }, () =>
      getFinancialData("RELIANCE.NS", { adapter })
    );
    await runWithRequestContext({ requestId: "cache-req-hit-2" }, () =>
      getFinancialData("RELIANCE.NS", { adapter })
    );
  });

  assert.equal(adapterCalls, 1);
  assert.equal(getFinancialCacheSize(), 1);

  const missEvents = logs.filter((l) => l.event === "financial_cache_miss");
  const hitEvents = logs.filter((l) => l.event === "financial_cache_hit");

  assert.equal(missEvents.length, 1);
  assert.equal(missEvents[0].level, "debug");
  assert.equal(missEvents[0].requestId, "cache-req-miss-1");
  assert.equal(missEvents[0].provider, "IndianAPI");
  assert.equal(missEvents[0].ticker, "RELIANCE.NS");
  assert.equal(missEvents[0].cacheSize, 0);

  assert.equal(hitEvents.length, 1);
  assert.equal(hitEvents[0].level, "debug");
  assert.equal(hitEvents[0].requestId, "cache-req-hit-2");
  assert.equal(hitEvents[0].provider, "IndianAPI");
  assert.equal(hitEvents[0].ticker, "RELIANCE.NS");
  assert.equal(hitEvents[0].cacheSize, 1);

  // Raw cacheKey (`Provider::Ticker`) must not be logged
  assert.equal(JSON.stringify(logs).includes("IndianAPI::RELIANCE.NS"), false);
});

test("3. Expired cache entry emits financial_cache_expired and re-fetches", async () => {
  clearFinancialCache();
  const originalNow = Date.now;
  let nowMs = 1_000_000;
  Date.now = () => nowMs;

  let adapterCalls = 0;
  const adapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async (symbol) => {
      adapterCalls += 1;
      return buildMockBundle(symbol, 200 + adapterCalls, "IndianAPI");
    }
  });

  try {
    const { logs } = await captureDebugLogsDuring(async () => {
      await runWithRequestContext({ requestId: "cache-exp-req-1" }, () =>
        getFinancialData("TCS.NS", { adapter, ttl: 5_000 })
      );

      nowMs += 5_000; // exact expiry
      await runWithRequestContext({ requestId: "cache-exp-req-2" }, () =>
        getFinancialData("TCS.NS", { adapter, ttl: 5_000 })
      );
    });

    assert.equal(adapterCalls, 2);
    const expiredEvents = logs.filter((l) => l.event === "financial_cache_expired");
    assert.equal(expiredEvents.length, 1);
    assert.equal(expiredEvents[0].level, "debug");
    assert.equal(expiredEvents[0].requestId, "cache-exp-req-2");
    assert.equal(expiredEvents[0].provider, "IndianAPI");
    assert.equal(expiredEvents[0].ticker, "TCS.NS");
    assert.equal(expiredEvents[0].cacheSize, 0);
  } finally {
    Date.now = originalNow;
    clearFinancialCache();
  }
});

test("4. LRU eviction emits financial_cache_evicted without exposing ticker or raw cache key", async () => {
  clearFinancialCache();
  const adapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async (symbol) => buildMockBundle(symbol, 100, "IndianAPI")
  });

  const { logs } = await captureDebugLogsDuring(async () => {
    for (let i = 0; i < MAX_FINANCIAL_CACHE_ENTRIES + 1; i++) {
      const sym = `T${i}`;
      await runWithRequestContext({ requestId: `cache-evict-${i}` }, () =>
        getFinancialData(sym, { adapter })
      );
    }
  });

  assert.equal(getFinancialCacheSize(), MAX_FINANCIAL_CACHE_ENTRIES);
  assert.equal(hasFinancialCacheEntry("T0", "IndianAPI"), false);
  assert.equal(hasFinancialCacheEntry(`T${MAX_FINANCIAL_CACHE_ENTRIES}`, "IndianAPI"), true);

  const evictedEvents = logs.filter((l) => l.event === "financial_cache_evicted");
  assert.equal(evictedEvents.length, 1);
  assert.equal(evictedEvents[0].level, "debug");
  assert.equal(evictedEvents[0].provider, "IndianAPI");
  assert.equal(evictedEvents[0].cacheSize, MAX_FINANCIAL_CACHE_ENTRIES);
  assert.equal(evictedEvents[0].maxEntries, MAX_FINANCIAL_CACHE_ENTRIES);
  assert.equal(evictedEvents[0].ticker, undefined);
  const { timestamp: _evictedTimestamp, ...evictedPayload } = evictedEvents[0];
  assert.equal(Object.hasOwn(evictedPayload, "ticker"), false);
  assert.equal(Object.hasOwn(evictedPayload, "cacheKey"), false);
  assert.equal(JSON.stringify(evictedPayload).includes("T0"), false);
  assert.equal(JSON.stringify(evictedPayload).includes("::"), false);
});

test("5. Concurrent identical requests emit financial_cache_inflight_deduplicated and execute one fetch", async () => {
  clearFinancialCache();
  let adapterCalls = 0;
  let releaseFetch;
  const pendingGate = new Promise((resolve) => {
    releaseFetch = resolve;
  });

  const adapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async (symbol) => {
      adapterCalls += 1;
      await pendingGate;
      return buildMockBundle(symbol, 1300, "IndianAPI");
    }
  });

  const { result, logs } = await captureDebugLogsDuring(async () => {
    const p1 = runWithRequestContext({ requestId: "inflight-req-1" }, () =>
      getFinancialData("RELIANCE.NS", { adapter })
    );
    const p2 = runWithRequestContext({ requestId: "inflight-req-2" }, () =>
      getFinancialData("RELIANCE.NS", { adapter })
    );
    releaseFetch();
    return Promise.all([p1, p2]);
  });

  assert.equal(adapterCalls, 1);
  assert.equal(result[0].market.price, 1300);
  assert.equal(result[1].market.price, 1300);

  const dedupEvents = logs.filter((l) => l.event === "financial_cache_inflight_deduplicated");
  assert.equal(dedupEvents.length, 1);
  assert.equal(dedupEvents[0].level, "debug");
  assert.equal(dedupEvents[0].requestId, "inflight-req-2");
  assert.equal(dedupEvents[0].provider, "IndianAPI");
  assert.equal(dedupEvents[0].ticker, "RELIANCE.NS");
});

test("6. Provider-namespaced cache isolation keeps IndianAPI and custom adapter entries separate", async () => {
  clearFinancialCache();
  const customAdapter = createFinancialProviderAdapter({
    providerName: "Custom Test Provider",
    fetchFinancialBundle: async (symbol) => buildMockBundle(symbol, 100, "Custom Test Provider")
  });
  const indianAdapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async (symbol) => buildMockBundle(symbol, 150, "IndianAPI")
  });

  const { logs } = await captureDebugLogsDuring(async () => {
    await getFinancialData("RELIANCE.NS", { adapter: customAdapter });
    await getFinancialData("RELIANCE.NS", { adapter: indianAdapter });
    await getFinancialData("RELIANCE.NS", { adapter: indianAdapter });
  });

  assert.equal(getFinancialCacheSize(), 2);
  const misses = logs.filter((l) => l.event === "financial_cache_miss");
  const hits = logs.filter((l) => l.event === "financial_cache_hit");
  assert.equal(misses.length, 2);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].provider, "IndianAPI");
});

test("7. Logging failures never break financial-data requests or cache cleanup", async () => {
  clearFinancialCache();
  const originalLevel = logger.getLevel();
  const originalOut = process.stdout.write.bind(process.stdout);

  logger.setLevel("debug");
  process.stdout.write = () => {
    throw new Error("Simulated stdout failure");
  };

  const adapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async (symbol) => buildMockBundle(symbol, 250, "IndianAPI")
  });

  try {
    const first = await getFinancialData("RELIANCE.NS", { adapter });
    const second = await getFinancialData("RELIANCE.NS", { adapter });
    assert.equal(first.market.price, 250);
    assert.equal(second.market.price, 250);
    assert.equal(getFinancialCacheSize(), 1);
  } finally {
    process.stdout.write = originalOut;
    logger.setLevel(originalLevel);
    clearFinancialCache();
  }
});

const captureInfoLogsDuring = async (fn) => {
  const originalOut = process.stdout.write.bind(process.stdout);
  const originalErr = process.stderr.write.bind(process.stderr);
  const outChunks = [];
  const errChunks = [];

  process.stdout.write = (chunk, encoding, cb) => {
    const str = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    if (str.trimStart().startsWith("{")) {
      outChunks.push(str);
      if (typeof encoding === "function") encoding();
      else if (typeof cb === "function") cb();
      return true;
    }
    return originalOut(chunk, encoding, cb);
  };
  process.stderr.write = (chunk, encoding, cb) => {
    const str = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    if (str.trimStart().startsWith("{")) {
      errChunks.push(str);
      if (typeof encoding === "function") encoding();
      else if (typeof cb === "function") cb();
      return true;
    }
    return originalErr(chunk, encoding, cb);
  };

  try {
    const result = await fn();
    const parse = (chunks) =>
      chunks
        .join("")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.startsWith("{"))
        .map((l) => JSON.parse(l));
    return { result, logs: [...parse(outChunks), ...parse(errChunks)] };
  } finally {
    process.stdout.write = originalOut;
    process.stderr.write = originalErr;
  }
};

test("9. Successful provider bundle emits financial_provider_completed once; cache hits and in-flight dedup do not", async () => {
  clearFinancialCache();
  let releaseFetch;
  const gate = new Promise((resolve) => {
    releaseFetch = resolve;
  });

  const adapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async (symbol) => {
      await gate;
      return buildMockBundle(symbol, 1600, "IndianAPI");
    }
  });

  const { logs } = await captureInfoLogsDuring(async () => {
    // Concurrent in-flight deduplicated calls -> only 1 bundle fetch -> 1 completed event
    const p1 = runWithRequestContext({ requestId: "prov-ok-req-1" }, () =>
      getFinancialData("RELIANCE.NS", { adapter })
    );
    const p2 = runWithRequestContext({ requestId: "prov-ok-req-2" }, () =>
      getFinancialData("RELIANCE.NS", { adapter })
    );
    releaseFetch();
    await Promise.all([p1, p2]);

    // Subsequent cache hit -> 0 new completed events
    await runWithRequestContext({ requestId: "prov-hit-req-3" }, () =>
      getFinancialData("RELIANCE.NS", { adapter })
    );
  });

  const completed = logs.filter((l) => l.event === "financial_provider_completed");
  const failed = logs.filter((l) => l.event === "financial_provider_failed");

  assert.equal(completed.length, 1);
  assert.equal(failed.length, 0);
  assert.equal(completed[0].level, "info");
  assert.equal(completed[0].provider, "IndianAPI");
  assert.equal(completed[0].ticker, "RELIANCE.NS");
  assert.equal(completed[0].requestId, "prov-ok-req-1");
  assert.equal(typeof completed[0].durationMs, "number");
  assert.ok(Number.isFinite(completed[0].durationMs) && completed[0].durationMs >= 0);

  // No financial payload values or URLs in telemetry
  const serialized = JSON.stringify(completed[0]);
  assert.equal(serialized.includes("1600"), false);
  assert.equal(serialized.includes("http"), false);
  clearFinancialCache();
});

test("10. Failed provider bundle emits financial_provider_failed (warn for expected upstream, error for unexpected) and propagates original error", async () => {
  clearFinancialCache();

  // Expected upstream AppError (429 RATE_LIMIT_EXCEEDED) -> warn
  const expectedUpstreamErr = new AppError(
    "Provider failed with https://stock.indianapi.in/stock?name=TCS&apikey=secret_ind_999",
    429,
    "RATE_LIMIT_EXCEEDED"
  );
  const indFailAdapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async () => {
      throw expectedUpstreamErr;
    }
  });

  const { logs: warnLogs } = await captureInfoLogsDuring(async () => {
    await assert.rejects(
      () =>
        runWithRequestContext({ requestId: "prov-warn-req-1" }, () =>
          getFinancialData("TCS.NS", { adapter: indFailAdapter })
        ),
      (err) => err === expectedUpstreamErr
    );
  });

  const warnEvents = warnLogs.filter((l) => l.event === "financial_provider_failed");
  assert.equal(warnEvents.length, 1);
  assert.equal(warnEvents[0].level, "warn");
  assert.equal(warnEvents[0].provider, "IndianAPI");
  assert.equal(warnEvents[0].ticker, "TCS.NS");
  assert.equal(warnEvents[0].requestId, "prov-warn-req-1");
  assert.equal(warnEvents[0].errorCode, "RATE_LIMIT_EXCEEDED");
  assert.equal(warnEvents[0].statusCode, 429);
  assert.ok(typeof warnEvents[0].durationMs === "number" && warnEvents[0].durationMs >= 0);
  const rawWarn = JSON.stringify(warnEvents[0]);
  assert.equal(rawWarn.includes("secret_ind_999"), false);
  assert.equal(rawWarn.includes("stock.indianapi.in"), false);
  assert.equal(warnEvents[0].message, undefined);
  assert.equal(warnEvents[0].stack, undefined);

  // Unexpected internal TypeError -> error (no statusCode)
  const unexpectedErr = new TypeError("Unexpected internal crash with secret_stack_data");
  const unexpectedAdapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async () => {
      throw unexpectedErr;
    }
  });

  const { logs: errLogs } = await captureInfoLogsDuring(async () => {
    await assert.rejects(
      () =>
        runWithRequestContext({ requestId: "prov-err-req-2" }, () =>
          getFinancialData("HDFCBANK.NS", { adapter: unexpectedAdapter })
        ),
      (err) => err === unexpectedErr
    );
  });

  const errEvents = errLogs.filter((l) => l.event === "financial_provider_failed");
  assert.equal(errEvents.length, 1);
  assert.equal(errEvents[0].level, "error");
  assert.equal(errEvents[0].provider, "IndianAPI");
  assert.equal(errEvents[0].ticker, "HDFCBANK.NS");
  assert.equal(errEvents[0].requestId, "prov-err-req-2");
  assert.equal(errEvents[0].errorCode, "TypeError");
  assert.equal(errEvents[0].statusCode, undefined);
  assert.equal(JSON.stringify(errEvents[0]).includes("secret_stack_data"), false);
  clearFinancialCache();
});

test("11. Logging stream failures do not alter provider success or error propagation", async () => {
  clearFinancialCache();
  const originalOut = process.stdout.write.bind(process.stdout);
  const originalErr = process.stderr.write.bind(process.stderr);

  process.stdout.write = () => {
    throw new Error("Simulated stdout failure");
  };
  process.stderr.write = () => {
    throw new Error("Simulated stderr failure");
  };

  const okAdapter = createFinancialProviderAdapter({
    providerName: "Custom Test Provider",
    fetchFinancialBundle: async (symbol) => buildMockBundle(symbol, 300, "Custom Test Provider")
  });
  const errToThrow = new AppError("Upstream timeout", 504, "FINANCIAL_PROVIDER_TIMEOUT");
  const failAdapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async () => {
      throw errToThrow;
    }
  });

  try {
    const ok = await getFinancialData("NVDA", { adapter: okAdapter });
    assert.equal(ok.market.price, 300);

    await assert.rejects(
      () => getFinancialData("TCS.NS", { adapter: failAdapter }),
      (err) => err === errToThrow
    );
  } finally {
    process.stdout.write = originalOut;
    process.stderr.write = originalErr;
    clearFinancialCache();
  }
});

test("8. Rejected in-flight requests share the rejection, clean up inFlightRequests, and allow subsequent recovery", async () => {
  clearFinancialCache();
  let adapterCalls = 0;
  let releaseFirst;
  const firstGate = new Promise((resolve) => {
    releaseFirst = resolve;
  });

  const adapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async (symbol) => {
      adapterCalls += 1;
      if (adapterCalls === 1) {
        await firstGate;
        throw new Error("Simulated upstream failure");
      }
      return buildMockBundle(symbol, 1450, "IndianAPI");
    }
  });

  const { logs } = await captureDebugLogsDuring(async () => {
    const p1 = runWithRequestContext({ requestId: "inflight-fail-1" }, () =>
      getFinancialData("TCS.NS", { adapter })
    );
    const p2 = runWithRequestContext({ requestId: "inflight-fail-2" }, () =>
      getFinancialData("TCS.NS", { adapter })
    );
    releaseFirst();

    const settled = await Promise.allSettled([p1, p2]);
    assert.equal(settled[0].status, "rejected");
    assert.equal(settled[1].status, "rejected");
    assert.equal(adapterCalls, 1);
    assert.equal(getFinancialCacheSize(), 0);

    // Subsequent call starts a fresh provider call and succeeds
    const recovered = await runWithRequestContext({ requestId: "inflight-recover-3" }, () =>
      getFinancialData("TCS.NS", { adapter })
    );
    assert.equal(recovered.market.price, 1450);
    assert.equal(adapterCalls, 2);
  });

  const dedupEvents = logs.filter((l) => l.event === "financial_cache_inflight_deduplicated");
  assert.equal(dedupEvents.length, 1);
  assert.equal(dedupEvents[0].requestId, "inflight-fail-2");
  assert.equal(dedupEvents[0].provider, "IndianAPI");
  assert.equal(dedupEvents[0].ticker, "TCS.NS");

  // Also verify cleanup when logging throws during a rejected in-flight request
  clearFinancialCache();
  adapterCalls = 0;
  let releaseWithLogErr;
  const gateWithLogErr = new Promise((resolve) => {
    releaseWithLogErr = resolve;
  });
  const failingAdapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async (symbol) => {
      adapterCalls += 1;
      if (adapterCalls === 1) {
        await gateWithLogErr;
        throw new Error("Simulated failure during log error");
      }
      return buildMockBundle(symbol, 1500, "IndianAPI");
    }
  });

  const originalLevel = logger.getLevel();
  const originalOut = process.stdout.write.bind(process.stdout);
  logger.setLevel("debug");
  process.stdout.write = () => {
    throw new Error("Simulated stdout failure");
  };

  try {
    const f1 = getFinancialData("INFY.NS", { adapter: failingAdapter });
    const f2 = getFinancialData("INFY.NS", { adapter: failingAdapter });
    releaseWithLogErr();
    const res = await Promise.allSettled([f1, f2]);
    assert.equal(res[0].status, "rejected");
    assert.equal(res[1].status, "rejected");
    assert.equal(adapterCalls, 1);

    const nextSuccess = await getFinancialData("INFY.NS", { adapter: failingAdapter });
    assert.equal(nextSuccess.market.price, 1500);
    assert.equal(adapterCalls, 2);
  } finally {
    process.stdout.write = originalOut;
    logger.setLevel(originalLevel);
    clearFinancialCache();
  }
});

test("12. IndianAPI HTTP 5xx emits financial_provider_retry twice on 3 attempts (no event on final failure) and correlates requestId", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = env.indianApiApiKey;
  env.indianApiApiKey = "ind_retry_secret_111";

  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response("Upstream error", { status: 503 });
  };

  try {
    const { logs } = await captureInfoLogsDuring(async () => {
      await assert.rejects(
        () =>
          runWithRequestContext({ requestId: "ind-retry-5xx-1" }, () =>
            fetchIndianApiEndpoint("stock", { name: "TCS" })
          ),
        (err) => err instanceof AppError && err.statusCode === 502 && err.code === "FINANCIAL_PROVIDER_UNAVAILABLE"
      );
    });

    assert.equal(calls, 3);
    const retries = logs.filter((l) => l.event === "financial_provider_retry");
    assert.equal(retries.length, 2);

    assert.equal(retries[0].level, "warn");
    assert.equal(retries[0].provider, "IndianAPI");
    assert.equal(retries[0].attempt, 1);
    assert.equal(retries[0].maxAttempts, 3);
    assert.equal(retries[0].errorCode, "HTTP_5XX");
    assert.equal(retries[0].statusCode, 503);
    assert.equal(retries[0].delayMs, 500);
    assert.equal(retries[0].requestId, "ind-retry-5xx-1");

    assert.equal(retries[1].attempt, 2);
    assert.equal(retries[1].maxAttempts, 3);
    assert.equal(retries[1].errorCode, "HTTP_5XX");
    assert.equal(retries[1].statusCode, 503);
    assert.equal(retries[1].delayMs, 1000);
    assert.equal(retries[1].requestId, "ind-retry-5xx-1");

    const serialized = JSON.stringify(retries);
    assert.equal(serialized.includes("ind_retry_secret_111"), false);
    assert.equal(serialized.includes("stock.indianapi.in"), false);
  } finally {
    globalThis.fetch = originalFetch;
    env.indianApiApiKey = originalKey;
  }
});

test("13. IndianAPI network and timeout retries emit NETWORK_ERROR / FINANCIAL_PROVIDER_TIMEOUT without statusCode", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = env.indianApiApiKey;
  env.indianApiApiKey = "ind_net_secret_222";

  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) {
      const netErr = new Error("reset https://stock.indianapi.in/stock?name=TCS");
      netErr.code = "ECONNRESET";
      throw netErr;
    }
    if (calls === 2) {
      const abortErr = new Error("aborted");
      abortErr.name = "AbortError";
      throw abortErr;
    }
    return new Response(JSON.stringify({ companyName: "TCS" }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };

  try {
    const { result, logs } = await captureInfoLogsDuring(() =>
      runWithRequestContext({ requestId: "ind-retry-net-2" }, () =>
        fetchIndianApiEndpoint("stock", { name: "TCS" })
      )
    );

    assert.deepEqual(result, { companyName: "TCS" });
    assert.equal(calls, 3);
    const retries = logs.filter((l) => l.event === "financial_provider_retry");
    assert.equal(retries.length, 2);

    assert.equal(retries[0].provider, "IndianAPI");
    assert.equal(retries[0].attempt, 1);
    assert.equal(retries[0].errorCode, "NETWORK_ERROR");
    assert.equal(retries[0].statusCode, undefined);
    assert.equal(retries[0].delayMs, 500);
    assert.equal(retries[0].requestId, "ind-retry-net-2");

    assert.equal(retries[1].attempt, 2);
    assert.equal(retries[1].errorCode, "FINANCIAL_PROVIDER_TIMEOUT");
    assert.equal(retries[1].statusCode, undefined);
    assert.equal(retries[1].delayMs, 1000);
    assert.equal(retries[1].requestId, "ind-retry-net-2");

    assert.equal(JSON.stringify(retries).includes("stock.indianapi.in"), false);
  } finally {
    globalThis.fetch = originalFetch;
    env.indianApiApiKey = originalKey;
  }
});

test("14. Non-retryable 401, 402, 404, 429, and malformed responses emit no retry telemetry", async () => {
  const originalFetch = globalThis.fetch;
  const originalIndKey = env.indianApiApiKey;
  env.indianApiApiKey = "ind_nonretry_555";

  try {
    for (const status of [401, 402, 404, 429]) {
      globalThis.fetch = async () => new Response("Rejected", { status });
      const { logs } = await captureInfoLogsDuring(async () => {
        await assert.rejects(() => fetchIndianApiEndpoint("stock", { name: "TCS" }));
      });
      assert.equal(logs.filter((l) => l.event === "financial_provider_retry").length, 0);
    }

    // Malformed JSON
    globalThis.fetch = async () => new Response("not-json", { status: 200 });
    const { logs: badJsonLogs } = await captureInfoLogsDuring(async () => {
      await assert.rejects(() => fetchIndianApiEndpoint("stock", { name: "TCS" }));
    });
    assert.equal(badJsonLogs.filter((l) => l.event === "financial_provider_retry").length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    env.indianApiApiKey = originalIndKey;
  }
});

test("15. Logging stream failures during retries do not interrupt retry behavior", async () => {
  const originalFetch = globalThis.fetch;
  const originalIndKey = env.indianApiApiKey;
  const originalErr = process.stderr.write.bind(process.stderr);
  env.indianApiApiKey = "ind_stream_err_666";

  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) {
      return new Response("Service unavailable", { status: 503 });
    }
    return new Response(JSON.stringify({ companyName: "TCS" }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };

  process.stderr.write = () => {
    throw new Error("Simulated stderr failure");
  };

  try {
    const data = await fetchIndianApiEndpoint("stock", { name: "TCS" });
    assert.equal(calls, 2);
    assert.deepEqual(data, { companyName: "TCS" });
  } finally {
    process.stderr.write = originalErr;
    globalThis.fetch = originalFetch;
    env.indianApiApiKey = originalIndKey;
  }
});
