import "./fixtures/researchBurst.js";
/**
 * Task 10 — Research API & Verification Contract Integration Audit Tests
 *
 * Exercises the actual Express `app` (cors, express.json, routers,
 * validateResearchRequest, postResearch, financialRouter, notFoundHandler,
 * errorHandler) via an in-process IncomingMessage / ServerResponse dispatcher
 * without binding a TCP port.
 */

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Duplex } from "node:stream";

import app from "../src/app.js";
import { env } from "../src/config/env.js";
import { clearFinancialCache } from "../src/services/financialDataService.js";
import { setGroqClient, resetGroqClient } from "../src/services/groqService.js";
import { toPublicCompanyResolution } from "../src/services/companyResolution/companyResolutionService.js";

// ---------------------------------------------------------------------------
// In-process Express dispatcher (no TCP port binding required)
// ---------------------------------------------------------------------------

const dispatchExpress = (method, url, body = null, headers = {}) =>
  new Promise((resolve, reject) => {
    const payload = body !== null ? (typeof body === "string" ? body : JSON.stringify(body)) : null;

    const reqSocket = new Duplex({
      read() {},
      write(_chunk, _encoding, cb) { cb(); }
    });
    reqSocket.remoteAddress = "127.0.0.1";

    const req = new http.IncomingMessage(reqSocket);
    req.method = method;
    req.url = url;
    req.headers = {
      host: "localhost:3000",
      ...(payload !== null
        ? {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(payload))
          }
        : {}),
      ...headers
    };

    const resSocket = new Duplex({
      read() {},
      write(_chunk, _encoding, cb) { cb(); }
    });

    const chunks = [];
    const res = new http.ServerResponse(req);
    res.assignSocket(resSocket);

    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    res.write = (chunk, encoding, cb) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      return origWrite(chunk, encoding, cb);
    };

    res.end = (chunk, encoding, cb) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      const result = origEnd(chunk, encoding, cb);
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let parsedBody = rawBody;
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        // leave as string if non-JSON
      }
      resolve({
        status: res.statusCode,
        headers: res.getHeaders(),
        body: parsedBody,
        rawBody
      });
      return result;
    };

    res.on("error", reject);

    app(req, res);

    // Feed request body after Express attaches stream listeners
    queueMicrotask(() => {
      if (payload !== null) {
        req.push(payload);
      }
      req.push(null);
    });
  });

// ---------------------------------------------------------------------------
// Deterministic provider & Groq mocks
// ---------------------------------------------------------------------------

const NVDA_FMP_DATA = {
  profile: [
    {
      symbol: "NVDA",
      companyName: "NVIDIA Corporation",
      exchangeShortName: "NASDAQ",
      currency: "USD",
      industry: "Semiconductors",
      sector: "Technology",
      mktCap: 3598130000000,
      price: 149.3,
      isEtf: false,
      isFund: false,
      isAdr: false
    }
  ],
  quote: [{ symbol: "NVDA", price: 149.3, marketCap: 3598130000000 }],
  income: [
    { date: "2026-01-25", period: "FY", revenue: 215938000000, netIncome: 120067000000, eps: 4.93 },
    { date: "2025-01-26", period: "FY", revenue: 130497000000, netIncome: 72880000000, eps: 2.97 }
  ],
  balance: [
    { date: "2026-01-25", period: "FY", totalAssets: 206803000000, totalLiabilities: 49510000000, cashAndCashEquivalents: 10605000000 },
    { date: "2025-01-26", period: "FY", totalAssets: 111601000000, totalLiabilities: 32274000000, cashAndCashEquivalents: 8589000000 }
  ]
};

const INFY_FMP_DATA = {
  search: [
    { symbol: "INFY.NS", name: "Infosys Limited", exchange: "NSE", currency: "INR" }
  ],
  profile: [
    {
      symbol: "INFY.NS",
      companyName: "Infosys Limited",
      exchangeShortName: "NSE",
      currency: "INR",
      industry: "Information Technology Services",
      sector: "Technology",
      mktCap: 7500000000000,
      price: 1850,
      isEtf: false,
      isFund: false,
      isAdr: false
    }
  ],
  quote: [{ symbol: "INFY.NS", price: 1850, marketCap: 7500000000000 }],
  income: [
    { date: "2025-03-31", period: "FY", revenue: 1600000000000, netIncome: 260000000000, eps: 63.0 },
    { date: "2024-03-31", period: "FY", revenue: 1500000000000, netIncome: 240000000000, eps: 58.0 }
  ],
  balance: [
    { date: "2025-03-31", period: "FY", totalAssets: 1400000000000, totalLiabilities: 400000000000, cashAndCashEquivalents: 300000000000 },
    { date: "2024-03-31", period: "FY", totalAssets: 1300000000000, totalLiabilities: 380000000000, cashAndCashEquivalents: 250000000000 }
  ]
};

const VALID_GROQ_ANALYSIS = {
  overview: "NVIDIA designs leading graphics processing units and AI computing platforms for data centers and gaming.",
  industry: "Semiconductor & AI Computing",
  strengths: [
    "Market-leading AI GPU architecture and software ecosystem",
    "High profitability and strong cash generation",
    "Low financial leverage relative to assets"
  ],
  risks: [
    "Cyclicality in enterprise and gaming demand",
    "Export control and regulatory scrutiny",
    "Increasing competition in custom AI accelerators"
  ],
  fundamentalAssessment: {
    businessQuality: "Durable business model anchored by data-center demand and high switching costs.",
    competitiveAdvantage: "Strong software and hardware moat around accelerated computing.",
    financialHealth: "Strong profitability, healthy returns on assets, and conservative balance sheet leverage."
  },
  keyCatalysts: [
    "Continued enterprise AI infrastructure expansion",
    "Next-generation GPU architecture adoption"
  ],
  keyConcerns: [
    "Potential moderation in cloud capital expenditure",
    "Supply chain and geopolitical constraints"
  ],
  investmentThesis: "NVIDIA's ecosystem leadership and strong balance sheet position it to capture sustained AI computing demand despite competitive and regulatory risks.",
  bullCase: "Accelerated enterprise AI adoption drives sustained revenue expansion and margin resilience.",
  bearCase: "Slower cloud spending or tighter export restrictions compress growth and profitability.",
  recommendation: "Invest",
  confidence: 80,
  reasoning: "Strong profitability, healthy cash generation, and low leverage support a positive long-term outlook."
};

const jsonResponse = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" }
  });

const withMockedApis = async (fn) => {
  const originalFetch = globalThis.fetch;
  const originalIndianApiKey = env.indianApiApiKey;
  const originalGroqKey = env.groqApiKey;
  const originalTavilyKey = env.tavilyApiKey;

  env.indianApiApiKey = "indianapi_test_integration_secret_789";
  env.groqApiKey = "gsk_test_integration_secret_456";
  env.tavilyApiKey = "";
  clearFinancialCache();

  setGroqClient({
    chat: {
      completions: {
        create: async () => ({
          choices: [{ message: { content: JSON.stringify(VALID_GROQ_ANALYSIS) } }]
        })
      }
    }
  });

  globalThis.fetch = async (url) => {
    const parsed = new URL(String(url));
    if (parsed.pathname === "/industry_search") {
      const q = (parsed.searchParams.get("query") ?? "").toUpperCase();
      if (q.includes("INFY") || q.includes("INFOSYS")) {
        return jsonResponse([{
          id: "infy-1",
          commonName: "Infosys Limited",
          exchangeCodeNsi: "INFY",
          exchangeCodeBse: "500209"
        }]);
      }
      if (q === "TATA") {
        return jsonResponse([
          { id: "tata-1", commonName: "Tata Consultancy Services Limited", exchangeCodeNsi: "TCS", exchangeCodeBse: "532540" },
          { id: "tata-2", commonName: "Tata Motors Limited", exchangeCodeNsi: "TATAMOTORS", exchangeCodeBse: "500570" }
        ]);
      }
      return jsonResponse([]);
    }
    if (parsed.pathname === "/stock") {
      const name = (parsed.searchParams.get("name") ?? "").toLowerCase();
      if (name.includes("infosys") || name === "infy") {
        return jsonResponse({
          companyName: "Infosys Limited",
          industry: "Information Technology Services",
          companyProfile: {
            isInId: "INE009A01021",
            exchangeCodeNse: "INFY",
            exchangeCodeBse: "500209"
          },
          currentPrice: { NSE: "1850.00", BSE: "1849.50" },
          stockDetailsReusableData: { close: "1840.00", marketCap: "750000.00" },
          financials: [{
            FiscalYear: "2026",
            EndDate: "2026-03-31",
            Type: "Annual",
            stockFinancialMap: {
              INC: [
                { key: "TotalRevenue", value: "160000.00" },
                { key: "NetIncome", value: "28000.00" },
                { key: "DilutedEPSExcludingExtraOrdItems", value: "67.50" }
              ],
              BAL: [
                { key: "TotalAssets", value: "145000.00" },
                { key: "TotalLiabilities", value: "52000.00" },
                { key: "TotalEquity", value: "93000.00" }
              ],
              CAS: []
            }
          }]
        });
      }
      return jsonResponse({});
    }
    return jsonResponse({});
  };

  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
    env.indianApiApiKey = originalIndianApiKey;
    env.groqApiKey = originalGroqKey;
    env.tavilyApiKey = originalTavilyKey;
    resetGroqClient();
    clearFinancialCache();
  }
};

// ---------------------------------------------------------------------------
// Part 1 — Verification status contract consistency
// ---------------------------------------------------------------------------

test("Task10 Part1: toPublicCompanyResolution distinguishes directoryVerified, providerVerified, and financialDataVerified", () => {
  const providerOnlyResolution = {
    status: "UNVERIFIED_DIRECT_TICKER",
    verified: false,
    providerVerified: true,
    resolutionMethod: "provider-search",
    matchSource: "indianapi-search",
    providerSource: "IndianAPI",
    canonicalName: "Infosys Limited",
    ticker: "INFY.NS",
    listingId: null,
    exchange: "NSE",
    exchangeMic: null,
    currency: "INR",
    shareClass: null,
    securityType: "common_stock",
    directoryVersion: "v1-indianapi-only"
  };

  // Discovery verified, but financial data NOT retrieved yet -> financialDataVerified must be false!
  const beforeFinancials = toPublicCompanyResolution(providerOnlyResolution, null);
  assert.equal(beforeFinancials.directoryVerified, false);
  assert.equal(beforeFinancials.providerVerified, true);
  assert.equal(beforeFinancials.financialDataVerified, false);
  assert.equal(beforeFinancials.verificationStatus, "PROVIDER_VERIFIED");
  assert.equal(beforeFinancials.financialDataStatus, "UNAVAILABLE");
  assert.equal(beforeFinancials.providerSource, "IndianAPI");

  // Financial data retrieved, verified, and complete -> financialDataVerified becomes true
  const afterFinancials = toPublicCompanyResolution(providerOnlyResolution, {
    metadata: {
      providerIdentity: { verified: true, ticker: "INFY.NS", companyName: "Infosys Limited" },
      completeness: { status: "COMPLETE", complete: true, missingFields: [] }
    }
  });
  assert.equal(afterFinancials.directoryVerified, false);
  assert.equal(afterFinancials.providerVerified, true);
  assert.equal(afterFinancials.financialDataVerified, true);
  assert.equal(afterFinancials.verificationStatus, "PROVIDER_VERIFIED");
  assert.equal(afterFinancials.financialDataStatus, "COMPLETE");
});

// ---------------------------------------------------------------------------
// Part 2 & 3 — Actual Express endpoint integration tests
// ---------------------------------------------------------------------------

test("Task10 Part2.1: POST /research with 'Infosys Limited' succeeds via Express routing", async () => {
  await withMockedApis(async () => {
    const res = await dispatchExpress("POST", "/research", { company: "Infosys Limited" });
    assert.equal(res.status, 200);
    assert.equal(res.body.ticker, "INFY.NS");
    assert.equal(res.body.resolution.providerVerified, true);
    assert.equal(res.body.resolution.financialDataVerified, true);
    assert.equal(res.body.resolution.verificationStatus, "PROVIDER_VERIFIED");
    assert.equal(res.body.financialMetrics.netProfitMargin, 0.175);
    assert.equal(res.body.recommendation, null);
    assert.equal(res.body.confidence, null);
    assert.equal(res.body.ratingAssessment.status, "INSUFFICIENT_EVIDENCE");
    assert.equal(res.body.ratingAssessment.rating, null);
  });
});

test("Task10 Part2.2: POST /research with recognized unsupported 'NVDA' returns 422 UNSUPPORTED_MARKET", async () => {
  await withMockedApis(async () => {
    const res = await dispatchExpress("POST", "/research", { company: "NVDA" });
    assert.equal(res.status, 422);
    assert.equal(res.body.status, "ERROR");
    assert.equal(res.body.code, "UNSUPPORTED_MARKET");
    assert.equal(res.body.recognizedTicker, "NVDA");
  });
});

test("Task10 Part2.2b: POST /research with provider-verified non-directory ticker ('INFY.NS') exposes PROVIDER_VERIFIED accurately", async () => {
  await withMockedApis(async () => {
    const res = await dispatchExpress("POST", "/research", { company: "INFY.NS" });
    assert.equal(res.status, 200);
    assert.equal(res.body.ticker, "INFY.NS");
    assert.equal(res.body.resolution.directoryVerified, false);
    assert.equal(res.body.resolution.providerVerified, true);
    assert.equal(res.body.resolution.financialDataVerified, true);
    assert.equal(res.body.resolution.verificationStatus, "PROVIDER_VERIFIED");
    assert.equal(res.body.resolution.matchSource, "indianapi-stock");
    assert.equal(res.body.resolution.providerSource, "IndianAPI");
    assert.equal(res.body.resolution.financialDataStatus, "PARTIAL");
  });
});

test("Task10 Part2.3: POST /research with unknown company returns 404 COMPANY_NOT_FOUND safely", async () => {
  await withMockedApis(async () => {
    const res = await dispatchExpress("POST", "/research", { company: "Unknown Quantum Corp" });
    assert.equal(res.status, 404);
    assert.equal(res.body.status, "ERROR");
    assert.equal(res.body.code, "COMPANY_NOT_FOUND");
    assert.equal(res.rawBody.includes("indianapi_test_integration_secret_789"), false);
    assert.equal(res.rawBody.includes("gsk_test_integration_secret_456"), false);
    assert.equal("stack" in res.body, false);
  });
});

test("Task10 Part2.4: POST /research with ambiguous company ('Tata') returns 409 AMBIGUOUS_COMPANY", async () => {
  await withMockedApis(async () => {
    const ambiguous = await dispatchExpress("POST", "/research", { company: "Tata" });
    assert.equal(ambiguous.status, 409);
    assert.equal(ambiguous.body.status, "ERROR");
    assert.equal(ambiguous.body.code, "AMBIGUOUS_COMPANY");
    assert.ok(Array.isArray(ambiguous.body.candidates));
    assert.equal(ambiguous.body.candidates.length, 2);
  });
});

test("Task10 Part2.5: GET /financial-data/INFY.NS returns 200 with verified resolution and complete data", async () => {
  await withMockedApis(async () => {
    const res = await dispatchExpress("GET", "/financial-data/INFY.NS");
    assert.equal(res.status, 200);
    assert.equal(res.body.status, "OK");
    assert.equal(res.body.resolution.ticker, "INFY.NS");
    assert.equal(res.body.resolution.providerVerified, true);
    assert.equal(res.body.resolution.financialDataVerified, true);
    assert.equal(res.body.resolution.financialDataStatus, "PARTIAL");
    assert.equal(res.body.data.company.ticker, "INFY.NS");
    assert.equal(res.body.data.company.currency, "INR");
  });
});

test("Task10 Part2.6: GET /financial-data/UNKNOWN and GET /financial-data/ZZZZ return 404 COMPANY_NOT_FOUND safely", async () => {
  await withMockedApis(async () => {
    const unknownName = await dispatchExpress("GET", "/financial-data/UNKNOWN");
    assert.equal(unknownName.status, 404);
    assert.equal(unknownName.body.status, "ERROR");
    assert.equal(unknownName.body.code, "COMPANY_NOT_FOUND");
    assert.equal(unknownName.rawBody.includes("indianapi_test_integration_secret_789"), false);
    assert.equal("stack" in unknownName.body, false);

    const unknownTicker = await dispatchExpress("GET", "/financial-data/ZZZZ");
    assert.equal(unknownTicker.status, 404);
    assert.equal(unknownTicker.body.status, "ERROR");
    assert.equal(unknownTicker.body.code, "COMPANY_NOT_FOUND");
    assert.equal(unknownTicker.rawBody.includes("indianapi_test_integration_secret_789"), false);
    assert.equal("stack" in unknownTicker.body, false);
  });
});
