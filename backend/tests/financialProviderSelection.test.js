import test from "node:test";
import assert from "node:assert/strict";

import { env } from "../src/config/env.js";
import {
  clearFinancialCache,
  getFinancialCacheSize,
  getFinancialData,
  hasFinancialCacheEntry
} from "../src/services/financialDataService.js";
import { createFinancialProviderAdapter } from "../src/services/providers/financialProviderAdapter.js";

const buildMockFmpBundle = (symbol = "AAPL", price = 200, providerOverride = "Financial Modeling Prep") => ({
  provider: providerOverride,
  providerSymbol: symbol,
  retrievedAt: "2026-12-05T12:00:00.000Z",
  identity: {
    name: symbol === "RELIANCE.NS" ? "Reliance Industries" : "Apple Inc.",
    ticker: symbol,
    providerSymbol: symbol,
    exchange: symbol === "RELIANCE.NS" ? "NSE" : "NASDAQ",
    exchangeMic: null,
    country: symbol === "RELIANCE.NS" ? "IN" : "US",
    currency: symbol === "RELIANCE.NS" ? "INR" : "USD",
    securityType: "Common Stock",
    shareClass: null,
    isin: null
  },
  quote: {
    price,
    previousClose: price - 1,
    marketCap: 1000000,
    sharesOutstanding: 1000,
    currency: symbol === "RELIANCE.NS" ? "INR" : "USD",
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
        currency: symbol === "RELIANCE.NS" ? "INR" : "USD",
        currencySource: "STATEMENT_REPORTED",
        revenue: 1000,
        grossProfit: 400,
        operatingIncome: 200,
        netIncome: 100,
        eps: 10,
        dilutedShares: 100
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
        currency: symbol === "RELIANCE.NS" ? "INR" : "USD",
        currencySource: "STATEMENT_REPORTED",
        totalAssets: 2000,
        totalLiabilities: 800,
        totalShareholderEquity: 1200,
        cashAndEquivalents: 300,
        totalDebt: 200
      }
    ],
    cashFlowStatements: []
  }
});

const buildRelianceIndianApiStockPayload = () => ({
  companyName: "Reliance Industries",
  companyProfile: {
    isInId: "INE002A01018",
    exchangeCodeBse: "500325",
    exchangeCodeNse: "RELIANCE"
  },
  currentPrice: { BSE: "1341.00", NSE: "1341.60" },
  stockDetailsReusableData: { close: "1334.85", marketCap: "1814713.45" },
  financials: [
    {
      FiscalYear: "2026",
      EndDate: "2026-03-31",
      Type: "Annual",
      StatementDate: "2021-03-31",
      fiscalPeriodNumber: 0,
      stockFinancialMap: {
        INC: [
          { key: "TotalRevenue", value: "1075675.00" },
          { key: "NetIncome", value: "80775.00" },
          { key: "DilutedEPSExcludingExtraOrdItems", value: "59.69" }
        ],
        BAL: [
          { key: "TotalAssets", value: "2178140.00" },
          { key: "TotalLiabilities", value: "1200000.00" },
          { key: "CashandShortTermInvestments", value: "180000.00" }
        ],
        CAS: []
      }
    }
  ]
});

const withMockedFetchAndEnv = async (mockFetch, fn) => {
  const originalFetch = globalThis.fetch;
  const originalIndianKey = env.indianApiApiKey;
  const originalIndianBase = env.indianApiBaseUrl;

  env.indianApiApiKey = "mock-indianapi-key";
  env.indianApiBaseUrl = "https://stock.indianapi.in";
  globalThis.fetch = mockFetch;

  try {
    await fn();
  } finally {
    globalThis.fetch = originalFetch;
    env.indianApiApiKey = originalIndianKey;
    env.indianApiBaseUrl = originalIndianBase;
  }
};

test("1 & 2 & 3. Registry selects IndianAPI by default or when providerSource is IndianAPI, and rejects Financial Modeling Prep", async () => {
  const calledHosts = [];

  await withMockedFetchAndEnv(
    async (url) => {
      const urlStr = String(url);
      calledHosts.push(new URL(urlStr).hostname);
      if (urlStr.includes("stock.indianapi.in")) {
        return new Response(JSON.stringify(buildRelianceIndianApiStockPayload()), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    },
    async () => {
      clearFinancialCache();
      // 1. No providerSource -> IndianAPI default
      const defaultData = await getFinancialData("RELIANCE.NS", {
        companyName: "Reliance Industries"
      });
      assert.equal(defaultData.metadata.source, "IndianAPI");
      assert.equal(defaultData.market.price, 1341.6);
      assert.deepEqual(calledHosts, ["stock.indianapi.in"]);

      // 2. providerSource: "IndianAPI" -> IndianAPI adapter
      clearFinancialCache();
      calledHosts.length = 0;
      const indianData = await getFinancialData("RELIANCE.NS", {
        expectedIdentity: {
          providerVerified: true,
          providerSource: "IndianAPI",
          ticker: "RELIANCE.NS",
          canonicalName: "Reliance Industries"
        }
      });
      assert.equal(indianData.metadata.source, "IndianAPI");
      assert.equal(indianData.market.price, 1341.6);
      assert.deepEqual(calledHosts, ["stock.indianapi.in"]);

      // 3. Explicit providerSource: "Financial Modeling Prep" -> rejected (FMP retired)
      clearFinancialCache();
      calledHosts.length = 0;
      await assert.rejects(
        () =>
          getFinancialData("AAPL", {
            expectedIdentity: {
              providerVerified: true,
              providerSource: "Financial Modeling Prep",
              ticker: "AAPL",
              canonicalName: "Apple Inc."
            }
          }),
        (err) => err.statusCode === 500 && err.code === "INVALID_PROVIDER_ADAPTER"
      );
      assert.deepEqual(calledHosts, []);
    }
  );
});

test("4 & 5 & 6. Explicit compatible adapter accepted; mismatched adapter and unknown provider rejected with 500 INVALID_PROVIDER_ADAPTER", async () => {
  clearFinancialCache();
  let networkCalls = 0;

  const indianMockAdapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async (symbol) => {
      networkCalls += 1;
      return buildMockFmpBundle(symbol, 1341.6, "IndianAPI");
    }
  });

  // 4. Explicit compatible adapter accepted
  const ok = await getFinancialData("RELIANCE.NS", {
    adapter: indianMockAdapter,
    expectedIdentity: {
      providerVerified: true,
      providerSource: "IndianAPI",
      ticker: "RELIANCE.NS",
      canonicalName: "Reliance Industries"
    }
  });
  assert.equal(ok.metadata.source, "IndianAPI");
  assert.equal(networkCalls, 1);

  // 5. Explicit mismatched adapter rejected
  const fmpMockAdapter = createFinancialProviderAdapter({
    providerName: "Financial Modeling Prep",
    fetchFinancialBundle: async () => {
      networkCalls += 1;
      return buildMockFmpBundle("RELIANCE.NS", 1350, "Financial Modeling Prep");
    }
  });
  await assert.rejects(
    () =>
      getFinancialData("RELIANCE.NS", {
        adapter: fmpMockAdapter,
        expectedIdentity: {
          providerVerified: true,
          providerSource: "IndianAPI",
          ticker: "RELIANCE.NS",
          canonicalName: "Reliance Industries"
        }
      }),
    (err) => err.statusCode === 500 && err.code === "INVALID_PROVIDER_ADAPTER"
  );

  // 6. Unknown provider rejected
  await assert.rejects(
    () =>
      getFinancialData("RELIANCE.NS", {
        expectedIdentity: {
          providerVerified: true,
          providerSource: "UnknownProviderXYZ",
          ticker: "RELIANCE.NS",
          canonicalName: "Reliance Industries"
        }
      }),
    (err) => err.statusCode === 500 && err.code === "INVALID_PROVIDER_ADAPTER"
  );
});

test("7 & 8. Adapter mismatch is rejected BEFORE cache lookup and BEFORE any network request", async () => {
  clearFinancialCache();
  let fetchCount = 0;

  const fmpMockAdapter = createFinancialProviderAdapter({
    providerName: "Financial Modeling Prep",
    fetchFinancialBundle: async (symbol) => {
      fetchCount += 1;
      return buildMockFmpBundle(symbol, 1350, "Financial Modeling Prep");
    }
  });

  // Populate FMP cache entry for RELIANCE.NS
  await getFinancialData("RELIANCE.NS", { adapter: fmpMockAdapter });
  assert.equal(fetchCount, 1);
  assert.equal(hasFinancialCacheEntry("RELIANCE.NS", "Financial Modeling Prep"), true);

  // Now pass the FMP adapter with expectedIdentity.providerSource = "IndianAPI"
  await assert.rejects(
    () =>
      getFinancialData("RELIANCE.NS", {
        adapter: fmpMockAdapter,
        expectedIdentity: {
          providerSource: "IndianAPI",
          ticker: "RELIANCE.NS",
          canonicalName: "Reliance Industries"
        }
      }),
    (err) => err.statusCode === 500 && err.code === "INVALID_PROVIDER_ADAPTER"
  );
  // No additional network request occurred
  assert.equal(fetchCount, 1);
});

test("9. Returned financial data with mismatched provider metadata throws 502 PROVIDER_IDENTITY_MISMATCH", async () => {
  clearFinancialCache();

  // Adapter declares providerName: "IndianAPI" (so adapter selection passes),
  // but returns rawBundle.provider: "Financial Modeling Prep".
  const spoofingAdapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async (symbol) =>
      buildMockFmpBundle(symbol, 1350, "Financial Modeling Prep")
  });

  await assert.rejects(
    () =>
      getFinancialData("RELIANCE.NS", {
        adapter: spoofingAdapter,
        expectedIdentity: {
          providerVerified: true,
          providerSource: "IndianAPI",
          ticker: "RELIANCE.NS",
          canonicalName: "Reliance Industries"
        }
      }),
    (err) => err.statusCode === 502 && err.code === "PROVIDER_IDENTITY_MISMATCH"
  );
});

test("10 & 11. Same-ticker FMP and IndianAPI cache and concurrent in-flight requests remain isolated", async () => {
  clearFinancialCache();
  let fmpCalls = 0;
  let indianCalls = 0;

  const fmpMockAdapter = createFinancialProviderAdapter({
    providerName: "Financial Modeling Prep",
    fetchFinancialBundle: async (symbol) => {
      fmpCalls += 1;
      await new Promise((r) => setTimeout(r, 10));
      return buildMockFmpBundle(symbol, 1350, "Financial Modeling Prep");
    }
  });

  const indianMockAdapter = createFinancialProviderAdapter({
    providerName: "IndianAPI",
    fetchFinancialBundle: async (symbol) => {
      indianCalls += 1;
      await new Promise((r) => setTimeout(r, 10));
      return buildMockFmpBundle(symbol, 1341.6, "IndianAPI");
    }
  });

  const [fmpRes, indianRes] = await Promise.all([
    getFinancialData("RELIANCE.NS", {
      adapter: fmpMockAdapter,
      expectedIdentity: {
        providerVerified: true,
        providerSource: "Financial Modeling Prep",
        ticker: "RELIANCE.NS",
        canonicalName: "Reliance Industries"
      }
    }),
    getFinancialData("RELIANCE.NS", {
      adapter: indianMockAdapter,
      expectedIdentity: {
        providerVerified: true,
        providerSource: "IndianAPI",
        ticker: "RELIANCE.NS",
        canonicalName: "Reliance Industries"
      }
    })
  ]);

  assert.equal(fmpCalls, 1);
  assert.equal(indianCalls, 1);
  assert.equal(fmpRes.market.price, 1350);
  assert.equal(indianRes.market.price, 1341.6);
  assert.equal(getFinancialCacheSize(), 2);
  assert.equal(hasFinancialCacheEntry("RELIANCE.NS", "Financial Modeling Prep"), true);
  assert.equal(hasFinancialCacheEntry("RELIANCE.NS", "IndianAPI"), true);
});

test("12. Unnamed custom adapters receive per-instance namespaces, reuse their own cache, and stay isolated from each other and FMP", async () => {
  clearFinancialCache();
  let custom1Calls = 0;
  let custom2Calls = 0;
  let fmpCalls = 0;

  const unnamedAdapter1 = {
    fetchFinancialBundle: async (symbol) => {
      custom1Calls += 1;
      await new Promise((r) => setTimeout(r, 10));
      return buildMockFmpBundle(symbol, 999, "CustomMock1");
    }
  };

  const unnamedAdapter2 = {
    fetchFinancialBundle: async (symbol) => {
      custom2Calls += 1;
      await new Promise((r) => setTimeout(r, 10));
      return buildMockFmpBundle(symbol, 888, "CustomMock2");
    }
  };

  const fmpMockAdapter = createFinancialProviderAdapter({
    providerName: "Financial Modeling Prep",
    fetchFinancialBundle: async (symbol) => {
      fmpCalls += 1;
      await new Promise((r) => setTimeout(r, 10));
      return buildMockFmpBundle(symbol, 200, "Financial Modeling Prep");
    }
  });

  // Concurrent in-flight isolation across two distinct unnamed adapters and FMP
  const [res1, res2, fmpRes] = await Promise.all([
    getFinancialData("AAPL", { adapter: unnamedAdapter1 }),
    getFinancialData("AAPL", { adapter: unnamedAdapter2 }),
    getFinancialData("AAPL", { adapter: fmpMockAdapter })
  ]);

  assert.equal(custom1Calls, 1);
  assert.equal(custom2Calls, 1);
  assert.equal(fmpCalls, 1);
  assert.equal(res1.market.price, 999);
  assert.equal(res2.market.price, 888);
  assert.equal(fmpRes.market.price, 200);
  assert.equal(getFinancialCacheSize(), 3);
  assert.equal(hasFinancialCacheEntry("AAPL", "Financial Modeling Prep"), true);

  // Repeated calls reuse each adapter's own cache without cross-sharing
  const cached1 = await getFinancialData("AAPL", { adapter: unnamedAdapter1 });
  const cached2 = await getFinancialData("AAPL", { adapter: unnamedAdapter2 });
  const fmpCached = await getFinancialData("AAPL", { adapter: fmpMockAdapter });
  assert.equal(cached1.market.price, 999);
  assert.equal(cached2.market.price, 888);
  assert.equal(fmpCached.market.price, 200);
  assert.equal(custom1Calls, 1);
  assert.equal(custom2Calls, 1);
  assert.equal(fmpCalls, 1);
});
