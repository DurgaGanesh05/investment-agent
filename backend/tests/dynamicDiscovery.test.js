/**
 * Task 11 — Directory-Independent Dynamic Stock Discovery Regression Tests (IndianAPI-Only V1)
 *
 * Tests Indian equities across NSE and BSE, plus directory-bypass proof,
 * and verifies unsupported global/US companies fail with 404 COMPANY_NOT_FOUND.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { env } from "../src/config/env.js";
import { AppError } from "../src/utils/appError.js";
import { COMPANY_DIRECTORY_FIXTURE } from "../src/data/companyDirectoryFixture.js";
import { resolveCompany } from "../src/services/companyResolution/companyResolutionService.js";
import { clearFinancialCache } from "../src/services/financialDataService.js";
import { getResearchContext } from "../src/services/researchContextService.js";
import { validateWorkflowInputs } from "../src/langgraph/investmentResearchGraph.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";

const INDIAN_COMPANIES = [
  {
    nameInput: "Infosys Limited",
    tickerInput: "INFY.NS",
    canonicalName: "Infosys Limited",
    ticker: "INFY.NS",
    exchangeCodeNsi: "INFY",
    exchangeCodeBse: "500209",
    price: 1850,
    marketCap: 768000,
    revenue: 153670,
    netIncome: 26233,
    eps: 63.39,
    totalAssets: 137814,
    totalLiabilities: 49698,
    fiscalDate: "2026-03-31",
    industry: "IT Services & Consulting"
  },
  {
    nameInput: "Reliance Industries Limited",
    tickerInput: "500325.BO",
    canonicalName: "Reliance Industries Limited",
    ticker: "500325.BO",
    exchangeCodeNsi: "RELIANCE",
    exchangeCodeBse: "500325",
    price: 1341,
    marketCap: 1814713,
    revenue: 1075675,
    netIncome: 80775,
    eps: 59.69,
    totalAssets: 2178140,
    totalLiabilities: 1075140,
    fiscalDate: "2026-03-31",
    industry: "Oil & Gas Operations"
  }
];

const jsonResponse = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" }
  });

const withMockedIndianApi = async (handler, fn) => {
  const originalFetch = globalThis.fetch;
  const originalKey = env.indianApiApiKey;
  const originalTavilyKey = env.tavilyApiKey;
  env.indianApiApiKey = "indianapi_test_task11_key";
  env.tavilyApiKey = "";
  clearFinancialCache();

  globalThis.fetch = async (url) => {
    const parsed = new URL(String(url));
    const endpoint = parsed.pathname.replace(/^\/+/, "");
    const query = (parsed.searchParams.get("query") ?? parsed.searchParams.get("name") ?? "").trim();
    return handler({ endpoint, query, url: parsed });
  };

  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
    env.indianApiApiKey = originalKey;
    env.tavilyApiKey = originalTavilyKey;
    clearFinancialCache();
  }
};

const buildCatalogHandler = (companies) => async ({ endpoint, query }) => {
  const qLower = query.toLowerCase();
  const qUpper = query.toUpperCase();

  if (endpoint === "industry_search") {
    return jsonResponse(
      companies
        .filter(
          (c) =>
            c.canonicalName.toLowerCase().includes(qLower) ||
            c.exchangeCodeNsi?.toUpperCase() === qUpper ||
            c.exchangeCodeBse?.toUpperCase() === qUpper
        )
        .map((c) => ({
          id: c.ticker,
          commonName: c.canonicalName,
          exchangeCodeNsi: c.exchangeCodeNsi,
          exchangeCodeBse: c.exchangeCodeBse
        }))
    );
  }

  if (endpoint === "stock") {
    const item = companies.find(
      (c) =>
        c.canonicalName.toUpperCase() === qUpper ||
        c.exchangeCodeNsi?.toUpperCase() === qUpper ||
        c.exchangeCodeBse?.toUpperCase() === qUpper
    );
    if (!item) return jsonResponse({});
    return jsonResponse({
      companyName: item.canonicalName,
      industry: item.industry,
      companyProfile: {
        exchangeCodeNse: item.exchangeCodeNsi,
        exchangeCodeBse: item.exchangeCodeBse
      },
      currentPrice: {
        NSE: String(item.price),
        BSE: String(item.price)
      },
      stockDetailsReusableData: {
        close: String(item.price),
        marketCap: String(item.marketCap)
      },
      financials: [
        {
          FiscalYear: "2026",
          EndDate: item.fiscalDate,
          Type: "Annual",
          stockFinancialMap: {
            INC: [
              { key: "TotalRevenue", value: String(item.revenue) },
              { key: "NetIncome", value: String(item.netIncome) },
              { key: "DilutedEPSExcludingExtraOrdItems", value: String(item.eps) }
            ],
            BAL: [
              { key: "TotalAssets", value: String(item.totalAssets) },
              { key: "TotalLiabilities", value: String(item.totalLiabilities) }
            ]
          }
        }
      ]
    });
  }

  return jsonResponse([]);
};

test("Task11 Part3.1: Directory fixture contains no unsupported US/global companies", () => {
  const directoryTickers = new Set(
    COMPANY_DIRECTORY_FIXTURE.records.flatMap((r) => r.listings.map((l) => l.ticker.toUpperCase()))
  );
  for (const unsupported of ["AAPL", "MSFT", "NVDA", "7203.T", "VOD.L"]) {
    assert.equal(directoryTickers.has(unsupported), false);
  }
});

test("Task11 Part3.2: Company-name and explicit .NS/.BO ticker discovery + full research context via IndianAPI, while recognized US issuers return 422 and other global fail with 404", async () => {
  await withMockedIndianApi(buildCatalogHandler(INDIAN_COMPANIES), async () => {
    for (const item of INDIAN_COMPANIES) {
      const byName = await resolveCompany(item.nameInput);
      assert.equal(byName.resolutionMethod, "provider-search");
      assert.equal(byName.verified, false);
      assert.equal(byName.providerVerified, true);
      assert.equal(byName.ticker, `${item.exchangeCodeNsi}.NS`);

      clearFinancialCache();
      const ctx = await getResearchContext(item.tickerInput);
      assert.equal(ctx.ticker, item.ticker);
      assert.equal(ctx.resolution.directoryVerified, false);
      assert.equal(ctx.resolution.providerVerified, true);
      assert.equal(ctx.resolution.financialDataVerified, true);
      assert.equal(ctx.resolution.verificationStatus, "PROVIDER_VERIFIED");
      assert.equal(ctx.resolution.financialDataStatus, "PARTIAL");
      assert.equal(ctx.financialData.company.ticker, item.ticker);
      assert.equal(ctx.financialData.company.currency, "INR");

      const validated = validateWorkflowInputs({
        company: ctx.company,
        ticker: ctx.ticker,
        resolution: ctx.resolution,
        financialData: ctx.financialData,
        financialMetrics: ctx.financialMetrics
      });
      assert.equal(validated.ticker, item.ticker);
    }

    for (const unsupported of ["Microsoft Corporation", "MSFT"]) {
      await assert.rejects(
        () => resolveCompany(unsupported),
        (err) =>
          err instanceof AppError &&
          err.statusCode === 422 &&
          err.code === "UNSUPPORTED_MARKET" &&
          err.recognizedTicker === "MSFT"
      );
    }

    for (const unsupported of ["7203.T", "VOD.L"]) {
      await assert.rejects(
        () => resolveCompany(unsupported),
        (err) => err instanceof AppError && err.statusCode === 404 && err.code === "COMPANY_NOT_FOUND"
      );
    }
  });
});

test("Task11 Part3.3: Ambiguous listings, unknown companies, 402 subscription errors, and unverified LangGraph guard", async () => {
  const ambiguousCatalog = [
    ...INDIAN_COMPANIES,
    { ...INDIAN_COMPANIES[0], ticker: "INFY2.NS", exchangeCodeNsi: "INFY2" }
  ];

  await withMockedIndianApi(buildCatalogHandler(ambiguousCatalog), async () => {
    await assert.rejects(
      () => resolveCompany("Infosys Limited"),
      (err) => err instanceof AppError && err.code === "AMBIGUOUS_COMPANY" && err.statusCode === 409 && err.candidates.length === 2
    );

    await assert.rejects(
      () => resolveCompany("Nonexistent Global Holdings"),
      (err) => err instanceof AppError && err.code === "COMPANY_NOT_FOUND" && err.statusCode === 404
    );
  });

  await withMockedIndianApi(
    async () => new Response("not available under your current subscription", { status: 402 }),
    async () => {
      await assert.rejects(
        () => resolveCompany("Infosys Limited"),
        (err) => err instanceof AppError && err.code === "SUBSCRIPTION_REQUIRED" && err.statusCode === 402
      );
    }
  );

  // Unverified listing (/stock returns empty {}) cannot enter research or LangGraph
  await withMockedIndianApi(
    async ({ endpoint }) => {
      if (endpoint === "industry_search") {
        return jsonResponse([{ commonName: "Fake Corp", exchangeCodeNsi: "FAKE", exchangeCodeBse: null }]);
      }
      return jsonResponse({});
    },
    async () => {
      await assert.rejects(
        () => getResearchContext("FAKE.NS"),
        (err) => err instanceof AppError && err.code === "PROVIDER_IDENTITY_MISMATCH" && err.statusCode === 502
      );
    }
  );

  const metrics = calculateFinancialMetrics({
    company: { name: "Fake Corp", ticker: "FAKE.NS", exchange: "NSE", currency: "INR" },
    market: { price: 100, marketCap: 1000 },
    financials: {
      revenue: 100,
      netIncome: 10,
      eps: 1,
      totalAssets: 200,
      totalLiabilities: 50,
      cashAndEquivalents: 20,
      annualPeriods: [
        {
          fiscalDate: "2024-03-31",
          periodType: "Annual",
          revenue: 100,
          netIncome: 10,
          eps: 1,
          totalAssets: 200,
          totalLiabilities: 50,
          cashAndEquivalents: 20
        }
      ]
    },
    periods: { fiscalDate: "2024-03-31", periodType: "Annual" },
    metadata: {
      providerIdentity: { verified: false, ticker: "FAKE.NS", companyName: "Fake Corp" },
      completeness: { status: "COMPLETE", complete: true, missingFields: [] }
    }
  });

  assert.throws(
    () =>
      validateWorkflowInputs({
        company: "FAKE.NS",
        ticker: "FAKE.NS",
        resolution: {
          status: "UNVERIFIED_DIRECT_TICKER",
          verified: false,
          providerVerified: false,
          ticker: "FAKE.NS"
        },
        financialData: {
          company: { name: "Fake Corp", ticker: "FAKE.NS", exchange: "NSE", currency: "INR" },
          market: { price: 100, marketCap: 1000 },
          financials: {
            revenue: 100,
            netIncome: 10,
            eps: 1,
            totalAssets: 200,
            totalLiabilities: 50,
            cashAndEquivalents: 20,
            annualPeriods: [
              {
                fiscalDate: "2024-03-31",
                periodType: "Annual",
                revenue: 100,
                netIncome: 10,
                eps: 1,
                totalAssets: 200,
                totalLiabilities: 50,
                cashAndEquivalents: 20
              }
            ]
          },
          periods: { fiscalDate: "2024-03-31", periodType: "Annual" },
          metadata: {
            providerIdentity: { verified: false, ticker: "FAKE.NS", companyName: "Fake Corp" },
            completeness: { status: "COMPLETE", complete: true, missingFields: [] }
          }
        },
        financialMetrics: metrics
      }),
    (err) => err instanceof AppError && err.code === "PROVIDER_IDENTITY_UNVERIFIED"
  );
});

test("Task11 Part4: Bypassing local directory proves Indian companies complete discovery and research-context preparation via IndianAPI", async () => {
  await withMockedIndianApi(buildCatalogHandler(INDIAN_COMPANIES), async () => {
    const infyCtx = await getResearchContext("Infosys Limited", { useDirectory: false });
    assert.equal(infyCtx.ticker, "INFY.NS");
    assert.equal(infyCtx.resolution.resolutionMethod, "provider-search");
    assert.equal(infyCtx.resolution.directoryVerified, false);
    assert.equal(infyCtx.resolution.providerVerified, true);
    assert.equal(infyCtx.resolution.financialDataVerified, true);
    assert.equal(infyCtx.resolution.financialDataStatus, "PARTIAL");
  });
});
