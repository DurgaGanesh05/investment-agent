import "./fixtures/researchBurst.js";
/**
 * Task 2 (Production Financial Foundation Integration) — Deterministic Tests
 *
 * Covers all 10 required scenarios for the integrated financialDataService,
 * indianApiFinancialAdapter, financialNormalizationService, financialMetricsService,
 * GET /financial-data/:ticker, and POST /research.
 */

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Duplex } from "node:stream";
import { EventEmitter } from "node:events";

import app from "../src/app.js";
import { env } from "../src/config/env.js";
import { AppError } from "../src/utils/appError.js";
import {
  getFinancialData,
  assessFinancialDataCompleteness,
  clearFinancialCache
} from "../src/services/financialDataService.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";
import { setGroqClient, resetGroqClient, resetGroqTpmLimiter } from "../src/services/groqService.js";
import { createFinancialProviderAdapter } from "../src/services/providers/financialProviderAdapter.js";
import { resolveCompanyWithProviderData } from "../src/services/companyResolution/companyResolutionService.js";
import { getResearchContext } from "../src/services/researchContextService.js";
import { verifyIndianApiListingWithProviderData, readVerifiedIndianApiStock } from "../src/services/providers/indianApiDiscoveryProvider.js";
import { createIndianApiFinancialAdapter, indianApiFinancialAdapter } from "../src/services/providers/indianApiFinancialAdapter.js";
import { logger } from "../src/utils/logger.js";
import { buildVerifiedFacts } from "../src/utils/researchIntegrity.js";
import { createFinancialHandler } from "../src/routes/financialRoutes.js";
import { createYahooFinanceOfflinePrototype } from "../src/prototypes/yahooFinanceOfflinePrototype.js";
import { researchRateLimiter } from "../src/middleware/rateLimiter.js";
import { errorHandler } from "../src/middleware/errorHandler.js";

const dispatchExpress = (method, url, body = null) =>
  new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const reqSocket = new Duplex({ read() {}, write(_c, _e, cb) { cb(); } });
    reqSocket.remoteAddress = "127.0.0.1";
    const req = new http.IncomingMessage(reqSocket);
    req.method = method;
    req.url = url;
    req.headers = {
      host: "localhost:3000",
      ...(payload !== null
        ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)) }
        : {})
    };
    const resSocket = new Duplex({ read() {}, write(_c, _e, cb) { cb(); } });
    const chunks = [];
    const res = new http.ServerResponse(req);
    res.assignSocket(resSocket);
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    res.write = (c, enc, cb) => { if (c) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c, enc)); return origWrite(c, enc, cb); };
    res.end = (c, enc, cb) => {
      if (c) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c, enc));
      const r = origEnd(c, enc, cb);
      const raw = Buffer.concat(chunks).toString("utf8");
      let parsed = raw;
      try { parsed = JSON.parse(raw); } catch {}
      resolve({ status: res.statusCode, body: parsed });
      return r;
    };
    res.on("error", reject);
    app(req, res);
    queueMicrotask(() => { if (payload !== null) req.push(payload); req.push(null); });
  });

const jsonResponse = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" }
  });

const VALID_GROQ_ANALYSIS = {
  overview: "Microsoft develops cloud infrastructure, productivity software, and enterprise AI platforms.",
  industry: "Enterprise Software & Cloud Computing",
  strengths: [
    "Strong cloud and enterprise software ecosystem",
    "High operating profitability and cash generation",
    "Deep enterprise customer relationships"
  ],
  risks: [
    "Intense cloud infrastructure competition",
    "Regulatory scrutiny on AI and acquisitions",
    "Enterprise IT spending cyclicality"
  ],
  fundamentalAssessment: {
    businessQuality: "Durable recurring revenue model anchored by enterprise cloud and productivity suites.",
    competitiveAdvantage: "High switching costs and broad platform distribution.",
    financialHealth: "Strong profitability, healthy cash generation, and balanced leverage."
  },
  keyCatalysts: [
    "Continued Azure cloud and AI workload adoption",
    "Enterprise productivity seat expansion"
  ],
  keyConcerns: [
    "Elevated capital expenditure requirements",
    "Competitive pricing pressure in cloud"
  ],
  investmentThesis: "Microsoft's diversified enterprise software and cloud platform supports durable cash generation despite elevated capital intensity.",
  bullCase: "Accelerated enterprise cloud and AI adoption drives sustained margin resilience.",
  bearCase: "Slower enterprise IT budgets or margin pressure from heavy infrastructure investment weigh on returns.",
  recommendation: "Invest",
  confidence: 82,
  reasoning: "Strong profitability, recurring enterprise demand, and healthy liquidity support a constructive outlook."
};

const withMockedEnv = async (fetchHandler, fn) => {
  const originalFetch = globalThis.fetch;
  const originalIndianApiKey = env.indianApiApiKey;
  const originalGroqKey = env.groqApiKey;
  const originalTavilyKey = env.tavilyApiKey;

  env.indianApiApiKey = "indianapi_test_prod_integration_key";
  env.groqApiKey = "gsk_test_prod_integration_key";
  env.tavilyApiKey = "";
  clearFinancialCache();
  let groqCalls = 0;
  const groqRequests = [];

  setGroqClient({
    chat: {
      completions: {
        create: async (request) => (groqCalls++, groqRequests.push(request), {
          choices: [{ message: { content: JSON.stringify(VALID_GROQ_ANALYSIS) } }]
        })
      }
    }
  });

  globalThis.fetch = async (url) => {
    const parsed = new URL(String(url));
    const endpoint = parsed.pathname.replace(/^\/+/, "");
    const query = (parsed.searchParams.get("query") ?? parsed.searchParams.get("name") ?? "").trim();
    return fetchHandler({ endpoint, query, url: parsed });
  };

  try {
    return await fn(() => groqCalls, groqRequests);
  } finally {
    globalThis.fetch = originalFetch;
    env.indianApiApiKey = originalIndianApiKey;
    env.groqApiKey = originalGroqKey;
    env.tavilyApiKey = originalTavilyKey;
    resetGroqClient();
    clearFinancialCache();
  }
};

const reliancePayload = ({ missingRevenue = false, missingCompanyName = false } = {}) => async ({ endpoint, query }) => {
  if (endpoint === "industry_search") {
    if (query.toUpperCase().includes("RELIANCE")) {
      return jsonResponse([{ id: "rel-1", commonName: "Reliance Industries", exchangeCodeNsi: "RELIANCE", exchangeCodeBse: "500325" }]);
    }
    return jsonResponse([]);
  }
  if (endpoint === "stock") {
    return jsonResponse({
      companyName: missingCompanyName ? null : "Reliance Industries",
      industry: "Oil & Gas Operations",
      companyProfile: {
        isInId: "INE002A01018",
        exchangeCodeNse: "RELIANCE",
        exchangeCodeBse: "500325"
      },
      currentPrice: { NSE: "1341.60", BSE: "1341.00" },
      stockDetailsReusableData: { close: "1334.85", marketCap: "1814713.45" },
      financials: [
        {
          FiscalYear: "2026",
          EndDate: "2026-03-31",
          Type: "Annual",
          stockFinancialMap: {
            INC: [
              ...(missingRevenue ? [] : [{ key: "TotalRevenue", value: "1075675.00" }]),
              { key: "NetIncome", value: "80775.00" },
              { key: "DilutedEPSExcludingExtraOrdItems", value: "59.69" }
            ],
            BAL: [
              { key: "TotalAssets", value: "2178140.00" },
              { key: "TotalLiabilities", value: "1075140.00" },
              { key: "TotalEquity", value: "1103000.00" }
            ]
          }
        }
      ]
    });
  }
  return jsonResponse([]);
};

test("1 & 8 & 10: Complete financial retrieval, GET /financial-data/:ticker, and POST /research compatibility", async () => {
  await withMockedEnv(reliancePayload(), async () => {
    const getRes = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
    assert.equal(getRes.status, 200);
    assert.equal(getRes.body.status, "OK");
    assert.equal(getRes.body.resolution.financialDataVerified, true);
    assert.equal(getRes.body.resolution.financialDataStatus, "PARTIAL");
    assert.equal(getRes.body.data.company.ticker, "RELIANCE.NS");
    assert.equal(getRes.body.data.metadata.completeness.complete, true);
    assert.equal(getRes.body.data.metadata.completeness.alignmentVerificationStatus, "UNVERIFIED");
    assert.equal(getRes.body.data.financials.operatingCashFlow, null);
    assert.equal(getRes.body.data.financials.freeCashFlow, null);
    assert.ok(getRes.body.data.financials.annualPeriods[0].incomeStatement);
    assert.ok(getRes.body.data.financials.annualPeriods[0].balanceSheet);
    assert.equal(getRes.body.data.financials.annualPeriods[0].cashFlowStatement, null);

    clearFinancialCache();
    const postRes = await dispatchExpress("POST", "/research", { company: "RELIANCE.NS" });
    assert.equal(postRes.status, 200);
    assert.equal(postRes.body.ticker, "RELIANCE.NS");
    assert.equal(postRes.body.resolution.financialDataStatus, "PARTIAL");
    assert.equal(postRes.body.resolution.financialDataVerified, true);
    assert.equal(postRes.body.ratingAssessment.status, "INSUFFICIENT_EVIDENCE");
    assert.equal(postRes.body.recommendation, null);

    const msftRes = await dispatchExpress("POST", "/research", { company: "MSFT" });
    assert.equal(msftRes.status, 422);
    assert.equal(msftRes.body.code, "UNSUPPORTED_MARKET");
    assert.equal(msftRes.body.recognizedTicker, "MSFT");
  });
});

test("cold endpoint requests reuse discovery stock; warm cache retains its snapshot", async () => {
  let searches = 0;
  let stocks = 0;
  const base = reliancePayload();
  await withMockedEnv(async (request) => {
    if (request.endpoint === "industry_search") searches++;
    if (request.endpoint === "stock") stocks++;
    return base(request);
  }, async () => {
    const first = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
    assert.equal(first.status, 200);
    assert.equal(first.body.data.market.price, 1341.6);
    assert.equal(searches, 0);
    assert.equal(stocks, 1);
    const warm = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
    assert.equal(warm.status, 200);
    assert.equal(searches, 0);
    assert.equal(stocks, 1);
    clearFinancialCache();
    const research = await dispatchExpress("POST", "/research", { company: "Reliance Industries" });
    assert.equal(research.status, 200);
    assert.equal(research.body.financialData.market.price, 1341.6);
    assert.equal(searches, 1);
    assert.equal(stocks, 2);
    assert.equal(JSON.stringify(research.body).includes("verifiedStock"), false);
  });
});

test("forged and wrong-ticker capabilities fail without fallback, including on warm cache", async () => {
  let stocks = 0;
  const base = reliancePayload();
  await withMockedEnv(async (request) => {
    if (request.endpoint === "stock") stocks++;
    return base(request);
  }, async () => {
    const { resolution, verifiedStock } = await resolveCompanyWithProviderData("RELIANCE.NS");
    const expectedIdentity = resolution;
    const data = await getFinancialData("RELIANCE.NS", { expectedIdentity, verifiedStock });
    assert.equal(data.metadata.retrievedAt, verifiedStock().retrievedAt);
    await assert.rejects(() => getFinancialData("RELIANCE.NS", { expectedIdentity, verifiedStock: {} }), { code: "PROVIDER_IDENTITY_UNVERIFIED" });
    await assert.rejects(() => getFinancialData("500325.BO", { verifiedStock }), { code: "PROVIDER_IDENTITY_MISMATCH" });
    assert.equal(stocks, 1);
  });
});

test("issuer identity mutation cannot change verified capability bindings", async () => {
  let stocks = 0;
  const base = reliancePayload();
  await withMockedEnv(async (request) => { if (request.endpoint === "stock") stocks++; return base(request); }, async () => {
    const { identity, verifiedStock } = await verifyIndianApiListingWithProviderData({ commonName: "Reliance Industries" }, "RELIANCE.NS");
    const original = verifiedStock();
    identity.canonicalName = "Wrong Company";
    identity.ticker = "WRONG.NS";
    identity.providerSource = "Wrong Provider";
    const after = verifiedStock();
    assert.equal(after.canonicalName, original.canonicalName);
    assert.equal(after.ticker, original.ticker);
    assert.equal(after.retrievedAt, original.retrievedAt);
    assert.equal(after.payload, original.payload);
    assert.throws(() => readVerifiedIndianApiStock(verifiedStock, "RELIANCE.NS", { canonicalName: "Wrong Company" }), { code: "PROVIDER_IDENTITY_MISMATCH" });
    assert.equal(stocks, 1);
  });
});

test("direct custom adapters reject production capabilities without fallback", async () => {
  let stocks = 0;
  let customFetches = 0;
  const base = reliancePayload();
  await withMockedEnv(async (request) => { if (request.endpoint === "stock") stocks++; return base(request); }, async () => {
    const { resolution, verifiedStock } = await resolveCompanyWithProviderData("RELIANCE.NS");
    const adapter = createIndianApiFinancialAdapter({ fetchEndpoint: async () => { customFetches++; return verifiedStock().payload; } });
    await assert.rejects(() => adapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries", verifiedStock }), { code: "INVALID_PROVIDER_ADAPTER" });
    assert.equal(customFetches, 0);
    const direct = await adapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" });
    assert.equal(direct.quote.price, 1341.6);
    assert.equal(customFetches, 1);
    const production = await indianApiFinancialAdapter.fetchFinancialBundle("RELIANCE.NS", { expectedIdentity: resolution, verifiedStock });
    assert.equal(production.quote.price, 1341.6);
    assert.equal(stocks, 1);
  });
});

test("verified stock is immutable, identity bound, and never exposed to downstream consumers", async () => {
  const sentinel = "SYNTHETIC_UNMAPPED_PAYLOAD_SENTINEL";
  const base = reliancePayload();
  let stocks = 0;
  let mismatch = false;
  await withMockedEnv(async (request) => {
    const response = await base(request);
    if (request.endpoint !== "stock") return response;
    stocks++;
    const payload = await response.json();
    payload.unmappedSentinel = sentinel;
    if (mismatch) payload.companyProfile.exchangeCodeNse = "WRONG";
    return jsonResponse(payload);
  }, async (_calls, requests) => {
    const logs = [];
    const originalLoggers = Object.fromEntries(["debug", "info", "warn", "error"].map((level) => [level, logger[level]]));
    for (const level of Object.keys(originalLoggers)) {
      logger[level] = (event, meta) => { logs.push(JSON.stringify({ event, meta })); return originalLoggers[level](event, meta); };
    }
    try {
      const { resolution, verifiedStock } = await resolveCompanyWithProviderData("RELIANCE.NS");
      const payload = verifiedStock().payload;
      assert.equal(Object.isFrozen(payload), true);
      assert.equal(Object.isFrozen(payload.companyProfile), true);
      assert.throws(() => { payload.companyProfile.exchangeCodeNse = "WRONG"; }, TypeError);
      const exposedMetadata = verifiedStock();
      exposedMetadata.ticker = "WRONG.NS";
      assert.equal(verifiedStock().ticker, "RELIANCE.NS");
      assert.equal(JSON.stringify(resolution).includes(sentinel), false);
      await assert.rejects(() => getFinancialData("RELIANCE.NS", { verifiedStock, expectedIdentity: { ...resolution, canonicalName: "Wrong Company" } }), { code: "PROVIDER_IDENTITY_MISMATCH" });
      await assert.rejects(() => getFinancialData("RELIANCE.NS", { verifiedStock, expectedIdentity: { ...resolution, providerSource: "Wrong Provider" } }), { code: "INVALID_PROVIDER_ADAPTER" });
      await assert.rejects(() => getFinancialData("RELIANCE.NS", { verifiedStock, adapter: createFinancialProviderAdapter({ providerName: "IndianAPI", fetchFinancialBundle: async () => { throw new Error("must not fetch"); } }) }), { code: "INVALID_PROVIDER_ADAPTER" });
      const context = await getResearchContext("RELIANCE.NS");
      assert.equal(JSON.stringify(context).includes(sentinel), false);
      const getResponse = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
      assert.equal(getResponse.status, 200);
      assert.equal(JSON.stringify(getResponse.body).includes(sentinel), false);
      const postResponse = await dispatchExpress("POST", "/research", { company: "RELIANCE.NS" });
      assert.equal(postResponse.status, 200);
      assert.equal(JSON.stringify(postResponse.body).includes(sentinel), false);
      mismatch = true;
      // A different exact input must still obtain and validate a fresh capability.
      const failed = await dispatchExpress("GET", "/financial-data/reliance.ns");
      assert.equal(failed.status, 502);
      assert.equal(JSON.stringify(failed.body).includes(sentinel), false);
      assert.equal(JSON.stringify(requests).includes(sentinel), false);
      assert.equal(logs.join("").includes(sentinel), false);
      assert.equal(stocks, 3);
    } finally {
      for (const level of Object.keys(originalLoggers)) logger[level] = originalLoggers[level];
    }
  });
});

test("warm financial cache wins and expired cache uses the new discovery payload", async () => {
  const originalNow = Date.now;
  let now = originalNow();
  let stocks = 0;
  let price = "1341.60";
  const stockRetrievalStarts = [];
  const base = reliancePayload();
  try {
    Date.now = () => now;
    await withMockedEnv(async (request) => {
      const response = await base(request);
      if (request.endpoint !== "stock") return response;
      stocks++;
      stockRetrievalStarts.push(new Date().toISOString());
      const payload = await response.json();
      payload.currentPrice.NSE = price;
      return jsonResponse(payload);
    }, async () => {
      const first = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
      assert.equal(first.body.data.market.price, 1341.6);
      price = "1550";
      const warm = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
      assert.equal(warm.body.data.market.price, 1341.6);
      assert.equal(warm.body.data.metadata.retrievedAt, first.body.data.metadata.retrievedAt);
      now += env.financialCacheTtlMs + 1;
      const expired = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
      assert.equal(expired.status, 200);
      assert.equal(expired.body.data.market.price, 1550);
      assert.ok(Date.parse(expired.body.data.metadata.retrievedAt) >= Date.parse(stockRetrievalStarts[1]));
      assert.equal(stocks, 2);
    });
  } finally {
    Date.now = originalNow;
  }
});

test("malformed discovery financial structure is rejected even with a warm cache", async () => {
  const base = reliancePayload();
  let stocks = 0;
  await withMockedEnv(async (request) => {
    const response = await base(request);
    if (request.endpoint !== "stock") return response;
    const payload = await response.json();
    if (++stocks === 2) payload.financials = { invalid: true };
    return jsonResponse(payload);
  }, async () => {
    assert.equal((await dispatchExpress("GET", "/financial-data/RELIANCE.NS")).status, 200);
    const invalid = await dispatchExpress("GET", "/financial-data/reliance.ns");
    assert.equal(invalid.status, 502);
    const recovered = await dispatchExpress("GET", "/financial-data/reliance.ns");
    assert.equal(recovered.status, 200);
    assert.equal(recovered.body.data.market.price, 1341.6);
    assert.equal(stocks, 3);
  });
});

test("missing financial statements remain incomplete with no duplicate stock fetch", async () => {
  let stocks = 0;
  const base = reliancePayload();
  await withMockedEnv(async (request) => {
    const response = await base(request);
    if (request.endpoint !== "stock") return response;
    stocks++;
    const payload = await response.json();
    payload.financials = [];
    return jsonResponse(payload);
  }, async (groqCalls) => {
    const result = await dispatchExpress("POST", "/research", { company: "RELIANCE.NS" });
    assert.equal(result.status, 502);
    assert.equal(result.body.code, "FINANCIAL_DATA_INCOMPLETE");
    assert.equal(groqCalls(), 0);
    assert.equal(stocks, 1);
  });
});

test("discovery retry counts HTTP attempts without a second financial operation", async () => {
  let stocks = 0;
  let searches = 0;
  const base = reliancePayload();
  await withMockedEnv(async (request) => {
    if (request.endpoint === "industry_search") searches++;
    if (request.endpoint === "stock" && ++stocks === 1) return jsonResponse({ message: "temporary failure" }, 500);
    return base(request);
  }, async () => {
    const response = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
    assert.equal(response.status, 200);
    assert.equal(searches, 0);
    assert.equal(stocks, 2);
  });
});

test("concurrent verified callers share financial work and reject a forged waiter", async () => {
  let stocks = 0;
  const base = reliancePayload();
  await withMockedEnv(async (request) => {
    if (request.endpoint === "stock") stocks++;
    return base(request);
  }, async () => {
    const a = await resolveCompanyWithProviderData("RELIANCE.NS");
    const b = await resolveCompanyWithProviderData("RELIANCE.NS");
    const originalFetch = indianApiFinancialAdapter.fetchFinancialBundle;
    const originalDebug = logger.debug;
    let release;
    let adapterCalls = 0;
    let joined = 0;
    const gate = new Promise((resolve) => { release = resolve; });
    indianApiFinancialAdapter.fetchFinancialBundle = async (...args) => { adapterCalls++; await gate; return originalFetch(...args); };
    logger.debug = (event, meta) => { if (event === "financial_cache_inflight_deduplicated") joined++; return originalDebug(event, meta); };
    try {
      const one = getFinancialData(a.resolution.ticker, { expectedIdentity: a.resolution, verifiedStock: a.verifiedStock });
      const two = getFinancialData(b.resolution.ticker, { expectedIdentity: b.resolution, verifiedStock: b.verifiedStock });
      await assert.rejects(() => getFinancialData(b.resolution.ticker, { expectedIdentity: b.resolution, verifiedStock: () => ({}) }), { code: "PROVIDER_IDENTITY_UNVERIFIED" });
      await assert.rejects(() => getFinancialData(b.resolution.ticker, { expectedIdentity: { ...b.resolution, canonicalName: "Wrong Company" }, verifiedStock: b.verifiedStock }), { code: "PROVIDER_IDENTITY_MISMATCH" });
      assert.equal(adapterCalls, 1);
      assert.equal(joined, 1);
      release();
      const [first, second] = await Promise.all([one, two]);
      assert.notEqual(first, second);
      assert.equal(first.market.price, 1341.6);
      assert.equal(stocks, 2);
    } finally {
      release();
      indianApiFinancialAdapter.fetchFinancialBundle = originalFetch;
      logger.debug = originalDebug;
    }
  });
});

test("failed shared capability work is cleaned up and can recover", async () => {
  let stocks = 0;
  const base = reliancePayload();
  await withMockedEnv(async (request) => { if (request.endpoint === "stock") stocks++; return base(request); }, async () => {
    const { resolution, verifiedStock } = await resolveCompanyWithProviderData("RELIANCE.NS");
    const originalFetch = indianApiFinancialAdapter.fetchFinancialBundle;
    let release;
    let calls = 0;
    const gate = new Promise((resolve) => { release = resolve; });
    indianApiFinancialAdapter.fetchFinancialBundle = async (...args) => {
      if (++calls === 1) { await gate; throw new Error("synthetic shared failure"); }
      return originalFetch(...args);
    };
    try {
      const first = getFinancialData(resolution.ticker, { expectedIdentity: resolution, verifiedStock });
      const second = getFinancialData(resolution.ticker, { expectedIdentity: resolution, verifiedStock });
      const outcomes = Promise.allSettled([first, second]);
      release();
      const [one, two] = await outcomes;
      assert.equal(one.status, "rejected");
      assert.equal(two.status, "rejected");
      assert.equal(calls, 1);
      assert.equal((await getFinancialData(resolution.ticker, { expectedIdentity: resolution, verifiedStock })).market.price, 1341.6);
      assert.equal(calls, 2);
      assert.equal(stocks, 1);
    } finally {
      release();
      indianApiFinancialAdapter.fetchFinancialBundle = originalFetch;
    }
  });
});

test("concurrent NSE and numeric BSE endpoints preserve exchange-specific quotes", async () => {
  let stocks = 0;
  const base = reliancePayload();
  await withMockedEnv(async (request) => {
    if (request.endpoint === "industry_search" && request.query === "500325") {
      return jsonResponse([{ id: "rel-1", commonName: "Reliance Industries", exchangeCodeNsi: "RELIANCE", exchangeCodeBse: "500325" }]);
    }
    if (request.endpoint === "stock") stocks++;
    return base(request);
  }, async () => {
    const [nse, bse] = await Promise.all([
      dispatchExpress("GET", "/financial-data/RELIANCE.NS"),
      dispatchExpress("GET", "/financial-data/500325.BO")
    ]);
    assert.equal(nse.status, 200);
    assert.equal(bse.status, 200);
    assert.equal(nse.body.data.market.price, 1341.6);
    assert.equal(bse.body.data.market.price, 1341);
    assert.equal(bse.body.resolution.ticker, "500325.BO");
    assert.equal(stocks, 2);
  });
});

test("2: Unavailable optional cash flow keeps cash-flow fields null (never 0) and succeeds", async () => {
  let stockCalls = 0;
  const handler = reliancePayload();
  await withMockedEnv(async (request) => {
    if (request.endpoint === "stock") stockCalls++;
    return handler(request);
  }, async () => {
    const data = await getFinancialData("RELIANCE.NS", { companyName: "Reliance Industries" });
    assert.equal(data.metadata.completeness.status, "PARTIAL");
    assert.equal(data.metadata.completeness.complete, true);
    assert.equal(data.metadata.completeness.normalizedStatus, "PARTIAL");
    assert.equal(data.financials.operatingCashFlow, null);
    assert.equal(data.financials.capitalExpenditures, null);
    assert.equal(data.financials.freeCashFlow, null);
    const cached = await getFinancialData("RELIANCE.NS", { companyName: "Reliance Industries" });
    assert.deepEqual(cached.metadata.completeness, data.metadata.completeness);
    assert.equal(cached.market.price, data.market.price);
    assert.equal(stockCalls, 1);
  });
});

test("3: Missing mandatory statement field returns 502 FINANCIAL_DATA_INCOMPLETE on GET and POST", async () => {
  await withMockedEnv(reliancePayload({ missingRevenue: true }), async (getGroqCalls) => {
    const getRes = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
    assert.equal(getRes.status, 502);
    assert.equal(getRes.body.code, "FINANCIAL_DATA_INCOMPLETE");
    assert.ok(Array.isArray(getRes.body.missingFields));

    clearFinancialCache();
    const postRes = await dispatchExpress("POST", "/research", { company: "RELIANCE.NS" });
    assert.equal(postRes.status, 502);
    assert.equal(postRes.body.code, "FINANCIAL_DATA_INCOMPLETE");
    assert.equal(getGroqCalls(), 0);
  });
});

test("4: Currency mismatch (USD quote vs INR statement) blocks peRatio and fails completeness", async () => {
  clearFinancialCache();
  const mismatchAdapter = createFinancialProviderAdapter({
    providerName: "Custom Test Provider",
    fetchFinancialBundle: async () => ({
      provider: "Custom Test Provider",
      providerSymbol: "MISMATCH.NS",
      retrievedAt: "2026-12-05T12:00:00.000Z",
      identity: {
        name: "Mismatch Corp",
        ticker: "MISMATCH.NS",
        providerSymbol: "MISMATCH.NS",
        currency: "USD",
        industry: "Software"
      },
      quote: { price: 100, currency: "USD" },
      statements: {
        incomeStatements: [{ fiscalDate: "2026-03-31", periodType: "FY", currency: "INR", revenue: 1000, netIncome: 100, eps: 10 }],
        balanceSheets: [{ fiscalDate: "2026-03-31", periodType: "FY", currency: "INR", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 200 }],
        cashFlowStatements: []
      }
    })
  });

  const data = await getFinancialData("MISMATCH.NS", { adapter: mismatchAdapter });
  const completeness = assessFinancialDataCompleteness(data);
  assert.equal(completeness.complete, false);
  assert.ok(completeness.missingFields.includes("currency.compatibility"));

  const metrics = calculateFinancialMetrics(data);
  assert.equal(metrics.current.peRatio, null, "peRatio must be null when currencies conflict");
});

test("5: Unverified provider identity (missing companyName) is rejected by GET /financial-data/:ticker and POST /research", async () => {
  await withMockedEnv(reliancePayload({ missingCompanyName: true }), async (getGroqCalls) => {
    const getRes = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
    assert.equal(getRes.status, 502);
    assert.ok(["PROVIDER_IDENTITY_MISMATCH", "PROVIDER_IDENTITY_UNVERIFIED"].includes(getRes.body.code));

    clearFinancialCache();
    const postRes = await dispatchExpress("POST", "/research", { company: "RELIANCE.NS" });
    assert.equal(postRes.status, 502);
    assert.ok(["PROVIDER_IDENTITY_MISMATCH", "PROVIDER_IDENTITY_UNVERIFIED"].includes(postRes.body.code));
    assert.equal(getGroqCalls(), 0);
  });
});

test("6 & 7: IndianAPI subscription (402), rate-limit (429), and server error (500) propagate safely without FMP fallback", async () => {
  await withMockedEnv(
    async () => new Response("not available under your current subscription", { status: 402 }),
    async () => {
      await assert.rejects(
        () => getFinancialData("RELIANCE.NS", { companyName: "Reliance Industries" }),
        (err) => err instanceof AppError && err.code === "SUBSCRIPTION_REQUIRED" && err.statusCode === 402
      );
    }
  );

  await withMockedEnv(
    async () => new Response("Too many requests", { status: 429 }),
    async () => {
      await assert.rejects(
        () => getFinancialData("RELIANCE.NS", { companyName: "Reliance Industries" }),
        (err) => err instanceof AppError && err.code === "RATE_LIMIT_EXCEEDED" && err.statusCode === 429
      );
    }
  );

  await withMockedEnv(
    async () => new Response("Internal Server Error", { status: 500 }),
    async () => {
      await assert.rejects(
        () => getFinancialData("RELIANCE.NS", { companyName: "Reliance Industries" }),
        (err) => err instanceof AppError && err.statusCode === 502
      );
    }
  );
});

test("9: Cache and in-flight deduplication prevent duplicate provider calls", async () => {
  let stockCalls = 0;
  const baseHandler = reliancePayload();
  await withMockedEnv(
    async (req) => {
      if (req.endpoint === "stock") stockCalls += 1;
      return baseHandler(req);
    },
    async () => {
      const [first, second] = await Promise.all([
        getFinancialData("RELIANCE.NS", { companyName: "Reliance Industries" }),
        getFinancialData("RELIANCE.NS", { companyName: "Reliance Industries" })
      ]);
      assert.equal(stockCalls, 1, "In-flight deduplication must issue only 1 provider bundle fetch");
      assert.equal(first.company.ticker, "RELIANCE.NS");
      assert.equal(second.company.ticker, "RELIANCE.NS");

      const third = await getFinancialData("RELIANCE.NS", { companyName: "Reliance Industries" });
      assert.equal(stockCalls, 1, "Cache hit must not issue a new provider fetch");
      assert.equal(third.company.ticker, "RELIANCE.NS");
    }
  );
});

test("injected IndianAPI-named adapter cannot share production cache or in-flight work", async () => {
  let stockCalls = 0;
  let customCalls = 0;
  const handler = reliancePayload();
  await withMockedEnv(async (request) => {
    if (request.endpoint === "stock") stockCalls++;
    return handler(request);
  }, async () => {
    const custom = createFinancialProviderAdapter({ providerName: "IndianAPI", fetchFinancialBundle: async () => {
      customCalls++;
      return {
        provider: "IndianAPI", providerSymbol: "RELIANCE.NS", retrievedAt: "2026-12-05T12:00:00.000Z",
        identity: { name: "Reliance Industries", ticker: "RELIANCE.NS", providerSymbol: "RELIANCE.NS" },
        quote: { price: 42 }, statements: {}
      };
    } });
    const [injected, production] = await Promise.all([
      getFinancialData("RELIANCE.NS", { adapter: custom }),
      getFinancialData("RELIANCE.NS", { companyName: "Reliance Industries" })
    ]);
    assert.equal(injected.market.price, 42);
    assert.equal(production.market.price, 1341.6);
    assert.equal((await getFinancialData("RELIANCE.NS", { adapter: custom })).market.price, 42);
    assert.equal((await getFinancialData("RELIANCE.NS", { companyName: "Reliance Industries" })).market.price, 1341.6);
    assert.equal(customCalls, 1);
    assert.equal(stockCalls, 1);
  });
});

test("F-11 financial API exposes annual shares with their provider fiscal date without extra stock calls", async () => {
  const base = reliancePayload();
  let stocks = 0; let discoveries = 0;
  await withMockedEnv(async (request) => {
    if (request.endpoint === "industry_search") discoveries++;
    const response = await base(request);
    if (request.endpoint !== "stock") return response;
    stocks++;
    const payload = await response.json();
    payload.financials[0].stockFinancialMap.BAL.push({ key: "TotalCommonSharesOutstanding", value: "1353.25" });
    return jsonResponse(payload);
  }, async () => {
    const response = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
    assert.equal(response.status, 200);
    assert.equal(response.body.data.market.sharesOutstanding, 1353.25 * 10000000);
    assert.equal(response.body.data.market.sharesOutstandingAsOf, "2026-03-31");
    assert.equal(stocks, 1);
    assert.equal(discoveries, 0);
  });
});

test("IR-01 conflicting statement records are rejected in either provider order without caching or research", async () => {
  for (const statement of ["INC", "BAL", "CAS"]) for (const reversed of [false, true]) {
    let stocks = 0;
    const base = reliancePayload();
    await withMockedEnv(async request => {
      const response = await base(request);
      if (request.endpoint !== "stock") return response;
      stocks++;
      const payload = await response.json();
      if (statement === "CAS") payload.financials[0].stockFinancialMap.CAS = [{ key: "CashfromOperatingActivities", value: "50" }];
      const duplicate = structuredClone(payload.financials[0]);
      duplicate.stockFinancialMap[statement][0].value = "2000";
      payload.financials.push(duplicate);
      if (reversed) payload.financials.reverse();
      return jsonResponse(payload);
    }, async getGroqCalls => {
      const response = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
      assert.equal(response.status, 502, `${statement} ${reversed}`);
      assert.deepEqual(response.body.missingFields, ["statements.conflictingObservations"]);
      const repeat = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
      assert.equal(repeat.status, 502);
      assert.equal(stocks, 2);
      const research = await dispatchExpress("POST", "/research", { company: "Reliance Industries" });
      assert.notEqual(research.status, 200);
      assert.equal(getGroqCalls(), 0);
    });
  }
});

test("IR-02 invalid NSE quotes fail the financial endpoint and research before generation", async () => {
  for (const price of [0, -100, null, "not-a-price"]) {
    const base = reliancePayload();
    await withMockedEnv(async request => {
      const response = await base(request);
      if (request.endpoint !== "stock") return response;
      const payload = await response.json(); payload.currentPrice.NSE = price;
      return jsonResponse(payload);
    }, async getGroqCalls => {
      const response = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
      assert.equal(response.status, 502, String(price));
      assert.ok(response.body.missingFields.includes("market.price"));
      const research = await dispatchExpress("POST", "/research", { company: "Reliance Industries" });
      assert.notEqual(research.status, 200);
      assert.equal(getGroqCalls(), 0);
    });
  }
});

test("IR-02 quote eligibility also guards P/E and verified facts", async () => {
  await withMockedEnv(reliancePayload(), async () => {
    const response = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
    assert.equal(response.status, 200);
    const data = response.body.data;
    data.financials.eps = 10;
    data.market.price = 100;
    assert.equal(calculateFinancialMetrics(data).current.peRatio, 10);
    assert.ok(buildVerifiedFacts(data, calculateFinancialMetrics(data)).some(fact => fact.field === "price" && fact.factType === "perShare" && fact.canonicalValue === 100));
    const wrongUnit = structuredClone(data);
    wrongUnit.market.fieldMetadata.price.unit = "CURRENCY";
    assert.equal(buildVerifiedFacts(wrongUnit, calculateFinancialMetrics(wrongUnit)).some(fact => fact.field === "price"), false);
    for (const price of [0, -100, null, Infinity]) {
      data.market.price = price;
      const metrics = calculateFinancialMetrics(data);
      assert.equal(metrics.current.peRatio, null);
      assert.equal(buildVerifiedFacts(data, metrics).some(fact => fact.field === "price" || fact.field === "peRatio"), false);
    }
    data.market.price = 100;
    for (const eps of [0, -10]) {
      data.financials.eps = eps;
      assert.equal(calculateFinancialMetrics(data).current.peRatio, null);
    }
  });
});

test("IR-04 provider configuration isolates endpoint snapshots, identity and research context", async () => {
  const originalBase = env.indianApiBaseUrl;
  const base = reliancePayload(); let stocks = 0;
  try {
    await withMockedEnv(async request => {
      const response = await base(request);
      if (request.endpoint !== "stock") return response;
      stocks++;
      const payload = await response.json();
      payload.currentPrice.NSE = request.url.hostname === "provider-a.invalid" ? "100" : "200";
      return jsonResponse(payload);
    }, async () => {
      env.indianApiBaseUrl = "https://provider-a.invalid";
      const first = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
      assert.equal(first.body.data.market.price, 100);
      const warm = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
      assert.equal(warm.body.data.market.price, 100); assert.equal(stocks, 1);
      const aResearch = await getResearchContext("RELIANCE.NS");
      assert.equal(aResearch.financialData.market.price, 100);
      env.indianApiBaseUrl = "https://provider-b.invalid";
      const second = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
      assert.equal(second.body.data.market.price, 200); assert.equal(stocks, 2);
      const bResearch = await getResearchContext("RELIANCE.NS");
      assert.equal(bResearch.financialData.market.price, 200);
      env.indianApiBaseUrl = "https://provider-a.invalid";
      assert.equal((await dispatchExpress("GET", "/financial-data/RELIANCE.NS")).body.data.market.price, 100);
      assert.equal(stocks, 2);
    });
  } finally { env.indianApiBaseUrl = originalBase; }
});

test("IR-04 a verified stock capability cannot cross provider configurations", async () => {
  const originalBase = env.indianApiBaseUrl;
  try {
    await withMockedEnv(reliancePayload(), async () => {
      env.indianApiBaseUrl = "https://provider-a.invalid";
      const { resolution, verifiedStock } = await resolveCompanyWithProviderData("RELIANCE.NS");
      env.indianApiBaseUrl = "https://provider-b.invalid";
      await assert.rejects(getFinancialData("RELIANCE.NS", { expectedIdentity: resolution, verifiedStock }), { code: "FINANCIAL_PROVIDER_UNAVAILABLE" });
    });
  } finally { env.indianApiBaseUrl = originalBase; }
});

test("IR-04 incompatible in-flight provider work is not shared or cached under changed configuration", async () => {
  const originalBase = env.indianApiBaseUrl;
  const base = reliancePayload(); let release, start; let stocks = 0;
  const entered = new Promise(resolve => { start = resolve; });
  try {
    await withMockedEnv(async request => {
      const response = await base(request);
      if (request.endpoint !== "stock") return response;
      stocks++;
      if (request.url.hostname === "provider-a.invalid") { start(); await new Promise(resolve => { release = resolve; }); }
      const payload = await response.json(); payload.currentPrice.NSE = request.url.hostname === "provider-a.invalid" ? "100" : "200";
      return jsonResponse(payload);
    }, async () => {
      env.indianApiBaseUrl = "https://provider-a.invalid";
      const first = dispatchExpress("GET", "/financial-data/RELIANCE.NS"); await entered;
      env.indianApiBaseUrl = "https://provider-b.invalid";
      const second = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
      assert.equal(second.body.data.market.price, 200);
      release(); const expired = await first;
      assert.equal(expired.status, 502); assert.equal(expired.body.code, "FINANCIAL_PROVIDER_UNAVAILABLE");
      assert.equal(stocks, 2);
      assert.equal((await dispatchExpress("GET", "/financial-data/RELIANCE.NS")).body.data.market.price, 200);
      assert.equal(stocks, 2);
    });
  } finally { env.indianApiBaseUrl = originalBase; }
});

test("IR-06 one expired financial consumer does not cancel a surviving shared acquisition", async () => {
  await withMockedEnv(reliancePayload(), async () => {
    const source = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
    assert.equal(source.status, 200);
    let release; const shared = new Promise(resolve => { release = resolve; });
    let acquisitions = 0;
    const deps = { resolve: async () => ({ resolution: source.body.resolution, identityKey: null }), getData: () => { acquisitions++; return shared; } };
    const req = { params: { ticker: "RELIANCE.NS" } };
    const response = () => { const res = new EventEmitter(); res.status = function(code) { this.statusCode = code; return this; }; res.json = function(body) { this.body = body; this.count = (this.count ?? 0) + 1; this.writableFinished = true; return this; }; return res; };
    const expired = response(), active = response();
    const first = createFinancialHandler(20, deps)(req, expired, error => errorHandler(error, req, expired, () => {}));
    const second = createFinancialHandler(1000, deps)(req, active, error => errorHandler(error, req, active, () => {}));
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(expired.statusCode, 504);
    release(source.body.data); await Promise.all([first, second]);
    assert.equal(active.statusCode, 200); assert.equal(active.body.data.market.price, 1341.6);
    assert.equal(expired.count, 1); assert.equal(active.count, 1); assert.equal(acquisitions, 2);
    assert.equal(expired.listenerCount("close"), 0); assert.equal(active.listenerCount("close"), 0);
  });
});

test("IR-04 financial in-flight acquisition cannot join or admit another configuration", async () => {
  const originalBase = env.indianApiBaseUrl; const base = reliancePayload();
  let release, start, stocks = 0; const entered = new Promise(resolve => { start = resolve; });
  try {
    await withMockedEnv(async request => {
      const response = await base(request);
      if (request.endpoint !== "stock") return response;
      stocks++;
      if (request.url.hostname === "provider-a.invalid") { start(); await new Promise(resolve => { release = resolve; }); }
      const data = await response.json(); data.currentPrice.NSE = request.url.hostname === "provider-a.invalid" ? "100" : "200";
      return jsonResponse(data);
    }, async () => {
      env.indianApiBaseUrl = "https://provider-a.invalid";
      const first = getFinancialData("RELIANCE.NS", { companyName: "Reliance Industries" });
      const firstResult = first.then(() => null, error => error);
      await entered;
      env.indianApiBaseUrl = "https://provider-b.invalid";
      const second = await getFinancialData("RELIANCE.NS", { companyName: "Reliance Industries" });
      assert.equal(second.market.price, 200);
      release(); assert.equal((await firstResult).code, "FINANCIAL_PROVIDER_UNAVAILABLE");
      assert.equal(stocks, 2);
      assert.equal((await getFinancialData("RELIANCE.NS", { companyName: "Reliance Industries" })).market.price, 200);
      assert.equal(stocks, 2);
    });
  } finally { env.indianApiBaseUrl = originalBase; }
});

test("IR-04 multi-step discovery refuses a provider change between search and verification", async () => {
  const originalBase = env.indianApiBaseUrl; const base = reliancePayload();
  let release, start, stocks = 0; const entered = new Promise(resolve => { start = resolve; });
  try {
    await withMockedEnv(async request => {
      if (request.endpoint === "industry_search") { start(); await new Promise(resolve => { release = resolve; }); }
      if (request.endpoint === "stock") stocks++;
      return base(request);
    }, async () => {
      env.indianApiBaseUrl = "https://provider-a.invalid";
      const pending = dispatchExpress("GET", "/financial-data/Reliance%20Industries"); await entered;
      env.indianApiBaseUrl = "https://provider-b.invalid"; release();
      const result = await pending;
      assert.equal(result.status, 502); assert.equal(result.body.code, "FINANCIAL_PROVIDER_UNAVAILABLE");
      assert.equal(stocks, 0);
    });
  } finally { env.indianApiBaseUrl = originalBase; }
});

test("offline supplementary failure does not alter successful IndianAPI financial responses", async () => {
  await withMockedEnv(reliancePayload(), async () => {
    const before = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
    assert.equal(before.status, 200);
    resetGroqTpmLimiter();
    researchRateLimiter.reset();
    const researchBefore = await dispatchExpress("POST", "/research", { company: "RELIANCE.NS" });
    assert.equal(researchBefore.status, 200);
    const prototype = createYahooFinanceOfflinePrototype({ client: {
      quoteSummary: async () => { throw new Error("synthetic supplementary failure"); },
      fundamentalsTimeSeries: async () => []
    } });
    const result = await prototype.inspect({ expectedListing: { yahooSymbol: "RELIANCE.NS", companyName: "Reliance Industries", exchangeCode: "NSI" } });
    assert.equal(result.reason, "PROVIDER_UNAVAILABLE");
    const after = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
    assert.equal(after.status, 200);
    assert.deepEqual(after.body.data, before.body.data);
    assert.equal(JSON.stringify(after.body).includes("YAHOO_FINANCE_OFFLINE_PROTOTYPE"), false);
    // Isolate the two synthetic generations in the process-local test limiter.
    resetGroqTpmLimiter();
    const researchAfter = await dispatchExpress("POST", "/research", { company: "RELIANCE.NS" });
    assert.equal(researchAfter.status, 200);
    assert.deepEqual(researchAfter.body.financialData, researchBefore.body.financialData);
    assert.deepEqual(researchAfter.body.financialMetrics, researchBefore.body.financialMetrics);
    assert.deepEqual(researchAfter.body.ratingAssessment, researchBefore.body.ratingAssessment);
    assert.equal(JSON.stringify(researchAfter.body).includes("YAHOO_FINANCE_OFFLINE_PROTOTYPE"), false);
  });
});
