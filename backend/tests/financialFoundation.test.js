import test from "node:test";
import assert from "node:assert/strict";

import { AppError } from "../src/utils/appError.js";
import { validateNormalizedFinancialData } from "../src/schemas/normalizedFinancialSchemas.js";
import {
  createFinancialProviderAdapter,
  validateProviderAdapter
} from "../src/services/providers/financialProviderAdapter.js";
import { createIndianApiFinancialAdapter } from "../src/services/providers/indianApiFinancialAdapter.js";
import { normalizeFinancialBundle, normalizePeriodType, normalizeFinancialYear } from "../src/services/financial/financialNormalizationService.js";
import { getFinancialData, clearFinancialCache } from "../src/services/financialDataService.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";
import { env } from "../src/config/env.js";
import {
  validateFinancialCompleteness,
  assertRequiredFinancialData
} from "../src/services/financial/financialCompletenessValidator.js";

test("1. Custom provider adapter: maps responses into provider-neutral normalized contract", async () => {
  const adapter = createFinancialProviderAdapter({
    providerName: "Custom Test Provider",
    fetchFinancialBundle: async () => ({
      provider: "Custom Test Provider",
      providerSymbol: "AAPL",
      retrievedAt: "2026-12-05T12:00:00.000Z",
      identity: {
        name: "Apple Inc.",
        ticker: "AAPL",
        providerSymbol: "AAPL",
        exchange: "NASDAQ",
        country: "US",
        currency: "USD",
        isin: "US0378331005",
        industry: "Consumer Electronics",
        sector: "Technology",
        securityType: "Common Stock"
      },
      quote: {
        price: 227.48,
        previousClose: 225.0,
        marketCap: 3450000000000,
        sharesOutstanding: 15166000000,
        currency: "USD",
        currencySource: "QUOTE_REPORTED"
      },
      statements: {
        incomeStatements: [
          {
            fiscalDate: "2025-09-27",
            filingDate: "2025-10-31",
            periodType: "FY",
            currency: "USD",
            currencySource: "STATEMENT_REPORTED",
            revenue: 416161000000,
            grossProfit: 195000000000,
            operatingIncome: 132000000000,
            netIncome: 112000000000,
            eps: 7.49,
            dilutedShares: 15000000000
          }
        ],
        balanceSheets: [
          {
            fiscalDate: "2025-09-27",
            filingDate: "2025-10-31",
            periodType: "FY",
            currency: "USD",
            currencySource: "STATEMENT_REPORTED",
            totalAssets: 365000000000,
            totalLiabilities: 290000000000,
            totalShareholderEquity: 75000000000,
            cashAndEquivalents: 65000000000,
            totalDebt: 95000000000
          }
        ],
        cashFlowStatements: [
          {
            fiscalDate: "2025-09-27",
            filingDate: "2025-10-31",
            periodType: "FY",
            currency: "USD",
            currencySource: "STATEMENT_REPORTED",
            operatingCashFlow: 118000000000,
            capitalExpenditures: -9500000000,
            freeCashFlow: 108500000000
          }
        ]
      }
    })
  });

  validateProviderAdapter(adapter);
  const rawBundle = await adapter.fetchFinancialBundle("AAPL");

  // Confirm no Alpha Vantage-shaped keys exist in the raw bundle
  assert.equal("Global Quote" in rawBundle, false);
  assert.equal("overview" in rawBundle, false);

  const normalized = normalizeFinancialBundle(rawBundle, {
    ticker: "AAPL",
    providerSymbol: "AAPL",
    canonicalName: "Apple Inc."
  });

  const validated = validateNormalizedFinancialData(normalized);
  assert.equal(validated.company.name, "Apple Inc.");
  assert.equal(validated.company.ticker, "AAPL");
  assert.equal(validated.company.providerSymbol, "AAPL");
  assert.equal(validated.company.country, "US");
  assert.equal(validated.company.currency, "USD");
  assert.equal(validated.company.securityType, "Common Stock");
  assert.equal(validated.company.exchangeMic, null);
  assert.equal(validated.company.shareClass, null);
  assert.equal(validated.market.price, 227.48);
  assert.equal(validated.statements.incomeStatements[0].revenue, 416161000000);
  assert.equal(validated.statements.cashFlowStatements[0].freeCashFlow, 108500000000);
  assert.equal(validated.metadata.providerIdentity.verified, true);
  assert.equal(validated.metadata.completeness.requiredForAnalysis, true);
  assert.equal(validated.metadata.completeness.status, "PARTIAL"); // exchangeMic & shareClass are null, never invented
  assert.equal(validated.statements.cashFlowStatements[0].currency, "USD");
  assert.equal(validated.statements.cashFlowStatements[0].fieldMetadata.operatingCashFlow.currencySource, "STATEMENT_REPORTED");
  assert.equal(validated.statements.cashFlowStatements[0].fieldMetadata.operatingCashFlow.scale, "UNKNOWN");
  assert.equal(validated.statements.cashFlowStatements[0].fieldMetadata.operatingCashFlow.scaleVerification, "UNVERIFIED");
  assert.equal(validated.metadata.completeness.calculationGaps.includes("cashFlowAlignment (missing cashFlow currency)"), false);
  assert.equal(validated.metadata.completeness.calculationGaps.some((g) => g.includes("freeCashFlowConversion")), false);
  assert.ok(validated.metadata.completeness.missingOptionalFields.includes("statements.cashFlowStatements[0].consolidated"));
  assert.doesNotThrow(() => assertRequiredFinancialData(validated));
});

test("2. INFY.NS / Indian NSE listing: separates ticker from providerSymbol and preserves INR", async () => {
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => ({
      companyName: "Infosys Limited",
      industry: "Information Technology Services",
      companyProfile: {
        isInId: "INE009A01021",
        exchangeCodeNse: "INFY"
      },
      currentPrice: { NSE: "1850.50" },
      stockDetailsReusableData: { close: "1842.00", marketCap: "768000.00" },
      financials: [
        {
          FiscalYear: "2026",
          EndDate: "2026-03-31",
          Type: "Annual",
          stockFinancialMap: {
            INC: [
              { key: "TotalRevenue", value: "165000.00" },
              { key: "NetIncome", value: "27000.00" },
              { key: "DilutedEPSExcludingExtraOrdItems", value: "65.06" }
            ],
            BAL: [
              { key: "TotalAssets", value: "140000.00" },
              { key: "TotalLiabilities", value: "50000.00" }
            ]
          }
        }
      ]
    })
  });

  const rawBundle = await adapter.fetchFinancialBundle("INFY.NS", { companyName: "Infosys Limited" });
  const normalized = normalizeFinancialBundle(rawBundle, {
    ticker: "INFY",
    providerSymbol: "INFY.NS",
    exchange: "NSE",
    country: "IN",
    canonicalName: "Infosys Limited"
  });

  const validated = validateNormalizedFinancialData(normalized);
  assert.equal(validated.company.ticker, "INFY");
  assert.equal(validated.company.providerSymbol, "INFY.NS");
  assert.equal(validated.company.exchange, "NSE");
  assert.equal(validated.company.country, "IN");
  assert.equal(validated.company.currency, "INR");
  assert.equal(validated.statements.incomeStatements[0].currency, "INR");
  assert.equal(validated.metadata.completeness.requiredForAnalysis, true);
});

test("3. Missing optional cash-flow data does not block company analysis", async () => {
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => ({
      companyName: "Tata Consultancy Services Limited",
      industry: "Information Technology Services",
      companyProfile: { exchangeCodeNse: "TCS" },
      currentPrice: { NSE: "4100.00" },
      financials: [
        {
          FiscalYear: "2026",
          EndDate: "2026-03-31",
          Type: "Annual",
          stockFinancialMap: {
            INC: [
              { key: "TotalRevenue", value: "240000.00" },
              { key: "NetIncome", value: "46000.00" },
              { key: "DilutedEPSExcludingExtraOrdItems", value: "127.00" }
            ],
            BAL: [
              { key: "TotalAssets", value: "150000.00" },
              { key: "TotalLiabilities", value: "50000.00" }
            ]
          }
        }
      ]
    })
  });

  const rawBundle = await adapter.fetchFinancialBundle("TCS.NS", { companyName: "Tata Consultancy Services Limited" });
  const normalized = normalizeFinancialBundle(rawBundle);

  assert.equal(normalized.statements.cashFlowStatements.length, 0);
  assert.equal(normalized.metadata.completeness.status, "PARTIAL");
  assert.equal(normalized.metadata.completeness.requiredForAnalysis, true);
  assert.ok(normalized.metadata.completeness.missingOptionalFields.includes("statements.cashFlowStatements[0]"));
  assert.equal(normalized.metadata.completeness.calculationGaps.some((g) => g.includes("freeCashFlowConversion")), false);
  assert.doesNotThrow(() => assertRequiredFinancialData(normalized));
});

test("4. Missing required financial data fails completeness validation with exact paths", () => {
  const normalized = normalizeFinancialBundle({
    provider: "Financial Modeling Prep",
    providerSymbol: "FAIL",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Fail Corp", ticker: "FAIL", providerSymbol: "FAIL", currency: "USD", industry: "Technology Services", sector: "Technology" },
    quote: { price: null, currency: "USD" },
    statements: {
      incomeStatements: [{ fiscalDate: "2025-12-31", periodType: "FY", revenue: 1000, netIncome: null, eps: 1.5 }],
      balanceSheets: [],
      cashFlowStatements: []
    }
  });

  assert.equal(normalized.metadata.completeness.status, "INCOMPLETE");
  assert.equal(normalized.metadata.completeness.requiredForAnalysis, false);
  assert.deepEqual(normalized.metadata.completeness.missingRequiredFields, [
    "market.price",
    "statements.incomeStatements[0].netIncome",
    "statements.balanceSheets[0]"
  ]);

  assert.throws(
    () => assertRequiredFinancialData(normalized),
    (err) =>
      err instanceof AppError &&
      err.code === "FINANCIAL_DATA_INCOMPLETE" &&
      err.statusCode === 502 &&
      err.ticker === "FAIL" &&
      err.missingFields.includes("market.price")
  );
});

test("5. Invalid numeric values map to null while legitimate zero is preserved", () => {
  const normalized = normalizeFinancialBundle({
    provider: "Financial Modeling Prep",
    providerSymbol: "ZERO",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Zero Corp", ticker: "ZERO", providerSymbol: "ZERO", currency: "USD" },
    quote: { price: 10, previousClose: "NA", marketCap: "None", sharesOutstanding: "" },
    statements: {
      incomeStatements: [
        {
          fiscalDate: "2025-12-31",
          periodType: "FY",
          currency: "USD",
          revenue: 0,
          grossProfit: NaN,
          operatingIncome: Infinity,
          netIncome: "not-a-number",
          eps: false
        }
      ],
      balanceSheets: [
        {
          fiscalDate: "2025-12-31",
          periodType: "FY",
          currency: "USD",
          totalAssets: 100,
          totalLiabilities: 0,
          cashAndEquivalents: 50
        }
      ],
      cashFlowStatements: []
    }
  });

  const inc = normalized.statements.incomeStatements[0];
  const bal = normalized.statements.balanceSheets[0];
  assert.equal(inc.revenue, 0);
  assert.equal(inc.grossProfit, null);
  assert.equal(inc.operatingIncome, null);
  assert.equal(inc.netIncome, null);
  assert.equal(inc.eps, null);
  assert.equal(bal.totalLiabilities, 0);
  assert.equal(normalized.market.previousClose, null);
  assert.equal(normalized.market.marketCap, null);
  assert.equal(normalized.market.sharesOutstanding, null);
});

test("6. Missing or invalid dates are dropped/nulled and never invented", () => {
  const normalized = normalizeFinancialBundle({
    provider: "Financial Modeling Prep",
    providerSymbol: "DATE",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Date Corp", ticker: "DATE", providerSymbol: "DATE", currency: "USD" },
    quote: { price: 25, priceTimestamp: "not-a-date" },
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-02-30", filingDate: "2025-03-15", periodType: "FY", revenue: 100, netIncome: 10, eps: 1 },
        { fiscalDate: null, periodType: "FY", revenue: 200, netIncome: 20, eps: 2 },
        { fiscalDate: "2025-12-31", filingDate: null, periodType: "FY", revenue: 300, netIncome: 30, eps: 3 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", totalAssets: 500, totalLiabilities: 200, cashAndEquivalents: 100 }
      ],
      cashFlowStatements: []
    }
  });

  assert.equal(normalized.market.priceTimestamp, null);
  assert.equal(normalized.statements.incomeStatements.length, 1);
  assert.equal(normalized.statements.incomeStatements[0].fiscalDate, "2025-12-31");
  assert.equal(normalized.statements.incomeStatements[0].filingDate, null);
  assert.equal(normalized.periods.latestFilingDate, null);
});

test("7. Currency mismatch between market quote and statement is preserved and flagged", () => {
  const normalized = normalizeFinancialBundle({
    provider: "Financial Modeling Prep",
    providerSymbol: "ADR",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Global ADR", ticker: "ADR", providerSymbol: "ADR", currency: "USD" },
    quote: { price: 20.5, currency: "USD" },
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "INR", revenue: 1000000, netIncome: 100000, eps: 50 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "INR", totalAssets: 2000000, totalLiabilities: 800000, cashAndEquivalents: 300000 }
      ],
      cashFlowStatements: []
    }
  });

  assert.equal(normalized.market.currency, "USD");
  assert.equal(normalized.statements.incomeStatements[0].currency, "INR");
  assert.ok(
    normalized.metadata.completeness.calculationGaps.some((gap) =>
      gap.includes("currency mismatch: USD vs INR")
    )
  );
});

test("8. Provider identity mismatch throws PROVIDER_IDENTITY_MISMATCH", () => {
  assert.throws(
    () =>
      normalizeFinancialBundle(
        {
          provider: "Financial Modeling Prep",
          providerSymbol: "AAPL",
          retrievedAt: "2026-11-26T12:00:00.000Z",
          identity: { name: "Wrong Company Ltd", ticker: "WRNG", providerSymbol: "WRNG", currency: "USD" },
          quote: { price: 10 },
          statements: { incomeStatements: [], balanceSheets: [], cashFlowStatements: [] }
        },
        { ticker: "AAPL", providerSymbol: "AAPL", canonicalName: "Apple Inc." }
      ),
    (err) => err instanceof AppError && err.code === "PROVIDER_IDENTITY_MISMATCH" && err.statusCode === 502
  );
});

test("9. Empty provider responses throw 502 on null stock payload and INCOMPLETE on empty statements", async () => {
  const emptyProfileAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => null
  });

  await assert.rejects(
    () => emptyProfileAdapter.fetchFinancialBundle("MISSING.NS", { companyName: "Missing Corp" }),
    (err) => err instanceof AppError && err.statusCode === 502 && err.code === "MALFORMED_PROVIDER_RESPONSE"
  );

  const emptyStatementsAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => ({
      companyName: "Empty Statements Ltd",
      industry: "IT Services",
      companyProfile: { exchangeCodeNse: "EMPTY" },
      currentPrice: { NSE: "12.34" },
      financials: []
    })
  });

  const bundle = await emptyStatementsAdapter.fetchFinancialBundle("EMPTY.NS", { companyName: "Empty Statements Ltd" });
  const normalized = normalizeFinancialBundle(bundle);
  assert.equal(normalized.metadata.completeness.status, "INCOMPLETE");
  assert.equal(normalized.metadata.completeness.requiredForAnalysis, false);
});

test("10. Newest-first statement ordering, deduplication, and non-zero null handling", () => {
  const normalized = normalizeFinancialBundle({
    provider: "Financial Modeling Prep",
    providerSymbol: "SORT",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Sort Corp", ticker: "SORT", providerSymbol: "SORT", currency: "USD", industry: "Technology Services", sector: "Technology" },
    quote: { price: 50 },
    statements: {
      incomeStatements: [
        { fiscalDate: "2023-12-31", periodType: "FY", currency: "USD", revenue: 100, netIncome: 10, eps: 1 },
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", revenue: 300, netIncome: 30, eps: 3 },
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", revenue: 300, netIncome: 30, eps: 3 }, // identical duplicate
        { fiscalDate: "2024-12-31", periodType: "FY", currency: "USD", revenue: 200, netIncome: 20, eps: 2 }
      ],
      balanceSheets: [
        { fiscalDate: "2024-12-31", periodType: "FY", currency: "USD", totalAssets: 400, totalLiabilities: 200, cashAndEquivalents: 50 },
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", totalAssets: 500, totalLiabilities: 250, cashAndEquivalents: 75 }
      ],
      cashFlowStatements: []
    }
  });

  assert.deepEqual(
    normalized.statements.incomeStatements.map((s) => s.fiscalDate),
    ["2025-12-31", "2024-12-31", "2023-12-31"]
  );
  // Identical observations deduplicate without relying on provider order.
  assert.equal(normalized.statements.incomeStatements[0].revenue, 300);
  assert.deepEqual(
    normalized.statements.balanceSheets.map((s) => s.fiscalDate),
    ["2025-12-31", "2024-12-31"]
  );
  assert.equal(normalized.periods.latestFiscalDate, "2025-12-31");
  assert.equal(normalized.periods.availableAnnualPeriods, 3);
  const completeness = validateFinancialCompleteness(normalized);
  assert.equal(completeness.requiredForAnalysis, true);
});

test("11. Missing currency flags peRatio calculation gap instead of silently permitting valuation", () => {
  const normalized = normalizeFinancialBundle({
    provider: "Financial Modeling Prep",
    providerSymbol: "NOCUR",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "No Currency Corp", ticker: "NOCUR", providerSymbol: "NOCUR", currency: null },
    quote: { price: 100, currency: null },
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", currency: null, revenue: 1000, netIncome: 100, eps: 5 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", currency: null, totalAssets: 2000, totalLiabilities: 500, cashAndEquivalents: 200 }
      ],
      cashFlowStatements: []
    }
  });

  assert.ok(
    normalized.metadata.completeness.calculationGaps.includes("peRatio (missing market or statement currency)")
  );
});

test("12. Whitespace strings, hex strings, and malformed trailing-garbage dates are rejected", () => {
  const normalized = normalizeFinancialBundle({
    provider: "Financial Modeling Prep",
    providerSymbol: "EDGE",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Edge Corp", ticker: "EDGE", providerSymbol: "EDGE", currency: "USD" },
    quote: { price: 10, previousClose: "   ", marketCap: "0x10" },
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-12-31garbage", periodType: "FY", currency: "USD", revenue: 100, netIncome: 10, eps: 1 },
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", revenue: "   ", netIncome: 10, eps: 1 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", totalAssets: 200, totalLiabilities: 50, cashAndEquivalents: 25 }
      ],
      cashFlowStatements: []
    }
  });

  assert.equal(normalized.market.previousClose, null);
  assert.equal(normalized.market.marketCap, null);
  assert.equal(normalized.statements.incomeStatements.length, 1);
  assert.equal(normalized.statements.incomeStatements[0].revenue, null);
});

test("13. Quarterly, YTD, and Unknown statements are preserved distinctly and never mislabeled as Annual", () => {
  const normalized = normalizeFinancialBundle({
    provider: "Financial Modeling Prep",
    providerSymbol: "QTR",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Quarterly Corp", ticker: "QTR", providerSymbol: "QTR", currency: "USD", industry: "Technology Services", sector: "Technology" },
    quote: { price: 50, currency: "USD" },
    statements: {
      incomeStatements: [
        { fiscalDate: "2026-03-31", periodType: "Q1", currency: "USD", revenue: 250, netIncome: 25, eps: 0.5 },
        { fiscalDate: "2026-06-30", periodType: null, currency: "USD", revenue: 300, netIncome: 30, eps: 0.6 },
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", revenue: 1000, netIncome: 100, eps: 2.0 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ],
      cashFlowStatements: []
    }
  });

  validateNormalizedFinancialData(normalized);
  assert.equal(normalized.statements.incomeStatements.length, 3);
  assert.deepEqual(
    normalized.statements.incomeStatements.map((s) => [s.fiscalDate, s.periodType]),
    [
      ["2026-06-30", "Unknown"],
      ["2026-03-31", "Quarterly"],
      ["2025-12-31", "Annual"]
    ]
  );
  assert.equal(normalized.periods.availableAnnualPeriods, 1);
  assert.equal(normalized.periods.latestFiscalDate, "2025-12-31");
  assert.equal(normalized.periods.periodType, "Annual");
  assert.equal(normalized.metadata.completeness.requiredForAnalysis, true);
});

test("14. Missing provider identity fails verification with resolvedListing and fails completeness without it", () => {
  assert.throws(
    () =>
      normalizeFinancialBundle(
        {
          provider: "Financial Modeling Prep",
          providerSymbol: "UNV",
          retrievedAt: "2026-11-26T12:00:00.000Z",
          identity: { name: null, ticker: "UNV", providerSymbol: null, currency: "USD" },
          quote: { price: 20, currency: "USD" },
          statements: { incomeStatements: [], balanceSheets: [], cashFlowStatements: [] }
        },
        { ticker: "UNV", providerSymbol: "UNV", canonicalName: "Unverified Corp" }
      ),
    (err) => err instanceof AppError && err.code === "PROVIDER_IDENTITY_UNVERIFIED" && err.statusCode === 502
  );

  const withoutListing = normalizeFinancialBundle({
    provider: "Financial Modeling Prep",
    providerSymbol: "UNV",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Unverified Corp", ticker: null, providerSymbol: null, currency: "USD" },
    quote: { price: 20, currency: "USD" },
    statements: {
      incomeStatements: [{ fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", revenue: 100, netIncome: 10, eps: 1 }],
      balanceSheets: [{ fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", totalAssets: 200, totalLiabilities: 50, cashAndEquivalents: 20 }],
      cashFlowStatements: []
    }
  });

  assert.equal(withoutListing.metadata.providerIdentity.verified, false);
  assert.equal(withoutListing.metadata.completeness.requiredForAnalysis, false);
  assert.ok(withoutListing.metadata.completeness.missingRequiredFields.includes("metadata.providerIdentity.verified"));
});

test("15. IndianAPI adapter propagates 401/429/5xx/timeout and rejects malformed non-object responses", async () => {
  for (const [label, err] of [
    ["401 AUTH_ERROR", new AppError("Auth failed", 500, "AUTH_ERROR")],
    ["429 RATE_LIMIT_EXCEEDED", new AppError("Rate limit", 429, "RATE_LIMIT_EXCEEDED")],
    ["504 FINANCIAL_PROVIDER_TIMEOUT", new AppError("Timeout", 504, "FINANCIAL_PROVIDER_TIMEOUT")],
    ["502 upstream", new AppError("Upstream 500", 502)]
  ]) {
    const adapter = createIndianApiFinancialAdapter({
      fetchEndpoint: async () => {
        throw err;
      }
    });
    await assert.rejects(
      () => adapter.fetchFinancialBundle("ERR.NS", { companyName: "Error Corp" }),
      (caught) => caught === err,
      `Expected ${label} to propagate`
    );
  }

  const malformedAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => "not-an-object"
  });
  await assert.rejects(
    () => malformedAdapter.fetchFinancialBundle("ERR.NS", { companyName: "Error Corp" }),
    (caught) => caught instanceof AppError && caught.code === "MALFORMED_PROVIDER_RESPONSE" && caught.statusCode === 502
  );
});

test("16. Period classification maps FY/ANNUAL, Q1-Q4/QUARTERLY, YTD, and missing/unknown values without assuming FY", async () => {
  assert.equal(normalizePeriodType("FY"), "Annual");
  assert.equal(normalizePeriodType("ANNUAL"), "Annual");
  assert.equal(normalizePeriodType("Q1"), "Quarterly");
  assert.equal(normalizePeriodType("Q2"), "Quarterly");
  assert.equal(normalizePeriodType("Q3"), "Quarterly");
  assert.equal(normalizePeriodType("Q4"), "Quarterly");
  assert.equal(normalizePeriodType("QUARTERLY"), "Quarterly");
  assert.equal(normalizePeriodType("YTD"), "YTD");
  assert.equal(normalizePeriodType(null), "Unknown");
  assert.equal(normalizePeriodType(undefined), "Unknown");
  assert.equal(normalizePeriodType(""), "Unknown");
  assert.equal(normalizePeriodType("TTM"), "Unknown");
  assert.equal(normalizePeriodType("SEMIANNUAL"), "Unknown");

  const adapter = createFinancialProviderAdapter({
    providerName: "Custom Test Provider",
    fetchFinancialBundle: async () => ({
      provider: "Custom Test Provider",
      providerSymbol: "PER",
      retrievedAt: "2026-12-05T12:00:00.000Z",
      identity: { name: "Period Corp", ticker: "PER", providerSymbol: "PER", currency: "USD" },
      quote: { price: 100, currency: "USD" },
      statements: {
        incomeStatements: [
          { fiscalDate: "2026-09-30", periodType: "Q3", revenue: 300, netIncome: 30, eps: 0.3 },
          { fiscalDate: "2026-06-30", periodType: "Q2", revenue: 280, netIncome: 28, eps: 0.28 },
          { fiscalDate: "2026-03-31", periodType: "Q1", revenue: 260, netIncome: 26, eps: 0.26 },
          { fiscalDate: "2026-06-30", periodType: "YTD", revenue: 540, netIncome: 54, eps: 0.54 },
          { fiscalDate: "2026-01-15", periodType: null, revenue: 111, netIncome: 11, eps: 0.11 }, // missing period
          { fiscalDate: "2025-12-31", periodType: "ANNUAL", revenue: 1000, netIncome: 100, eps: 1.0 },
          { fiscalDate: "2024-12-31", periodType: "FY", revenue: 900, netIncome: 90, eps: 0.9 },
          { fiscalDate: "2024-09-30", periodType: "QUARTERLY", revenue: 220, netIncome: 22, eps: 0.22 },
          { fiscalDate: "2024-06-30", periodType: "UNKNOWN_TAG", revenue: 200, netIncome: 20, eps: 0.2 }
        ],
        balanceSheets: [
          { fiscalDate: "2025-12-31", periodType: "FY", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 },
          { fiscalDate: "2025-06-30", periodType: null, totalAssets: 1900, totalLiabilities: 750, cashAndEquivalents: 250 } // missing period
        ],
        cashFlowStatements: []
      }
    })
  });

  const bundle = await adapter.fetchFinancialBundle("PER");
  assert.equal(bundle.statements.incomeStatements[4].periodType, null);
  assert.equal(bundle.statements.balanceSheets[1].periodType, null);

  const normalized = normalizeFinancialBundle(bundle);
  validateNormalizedFinancialData(normalized);
  assert.equal(normalized.periods.availableAnnualPeriods, 2);

  const byDateAndPeriod = new Map(
    normalized.statements.incomeStatements.map((s) => [`${s.fiscalDate}::${s.periodType}`, s])
  );
  assert.equal(byDateAndPeriod.has("2025-12-31::Annual"), true);
  assert.equal(byDateAndPeriod.has("2024-12-31::Annual"), true);
  assert.equal(byDateAndPeriod.has("2026-09-30::Quarterly"), true);
  assert.equal(byDateAndPeriod.has("2026-06-30::Quarterly"), true);
  assert.equal(byDateAndPeriod.has("2026-03-31::Quarterly"), true);
  assert.equal(byDateAndPeriod.has("2024-09-30::Quarterly"), true);
  assert.equal(byDateAndPeriod.has("2026-06-30::YTD"), true);
  assert.equal(byDateAndPeriod.has("2026-01-15::Unknown"), true);
  assert.equal(byDateAndPeriod.has("2024-06-30::Unknown"), true);
  assert.equal(normalized.statements.balanceSheets[1].periodType, "Unknown");
});

test("17. Multiple records sharing a fiscalDate with different periodTypes are preserved without collapsing", () => {
  const normalized = normalizeFinancialBundle({
    provider: "Financial Modeling Prep",
    providerSymbol: "SAME",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Same Date Corp", ticker: "SAME", providerSymbol: "SAME", currency: "USD" },
    quote: { price: 80, currency: "USD" },
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "Q4", currency: "USD", revenue: 300, netIncome: 30, eps: 0.3 },
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", revenue: 1000, netIncome: 100, eps: 1.0 },
        { fiscalDate: "2025-12-31", periodType: "YTD", currency: "USD", revenue: 1000, netIncome: 100, eps: 1.0 },
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", revenue: 1000, netIncome: 100, eps: 1.0 } // identical duplicate (date, Annual)
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ],
      cashFlowStatements: []
    }
  });

  assert.equal(normalized.statements.incomeStatements.length, 3);
  assert.deepEqual(
    normalized.statements.incomeStatements.map((s) => [s.periodType, s.revenue]),
    [
      ["Annual", 1000],
      ["Quarterly", 300],
      ["YTD", 1000]
    ]
  );
  assert.equal(normalized.periods.availableAnnualPeriods, 1);
});

test("18. MAX_ANNUAL_PERIODS caps only Annual statements and does not truncate Quarterly or YTD history", () => {
  const normalized = normalizeFinancialBundle({
    provider: "Financial Modeling Prep",
    providerSymbol: "CAP",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Cap Corp", ticker: "CAP", providerSymbol: "CAP", currency: "USD" },
    quote: { price: 100, currency: "USD" },
    statements: {
      incomeStatements: [
        { fiscalDate: "2026-09-30", periodType: "Q3", currency: "USD", revenue: 300, netIncome: 30, eps: 0.3 },
        { fiscalDate: "2026-06-30", periodType: "Q2", currency: "USD", revenue: 280, netIncome: 28, eps: 0.28 },
        { fiscalDate: "2026-03-31", periodType: "Q1", currency: "USD", revenue: 260, netIncome: 26, eps: 0.26 },
        { fiscalDate: "2026-09-30", periodType: "YTD", currency: "USD", revenue: 840, netIncome: 84, eps: 0.84 },
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", revenue: 1000, netIncome: 100, eps: 1.0 },
        { fiscalDate: "2024-12-31", periodType: "FY", currency: "USD", revenue: 900, netIncome: 90, eps: 0.9 },
        { fiscalDate: "2023-12-31", periodType: "FY", currency: "USD", revenue: 800, netIncome: 80, eps: 0.8 },
        { fiscalDate: "2022-12-31", periodType: "FY", currency: "USD", revenue: 700, netIncome: 70, eps: 0.7 },
        { fiscalDate: "2021-12-31", periodType: "FY", currency: "USD", revenue: 600, netIncome: 60, eps: 0.6 },
        { fiscalDate: "2020-12-31", periodType: "FY", currency: "USD", revenue: 500, netIncome: 50, eps: 0.5 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ],
      cashFlowStatements: []
    }
  });

  const annuals = normalized.statements.incomeStatements.filter((s) => s.periodType === "Annual");
  const quarterlies = normalized.statements.incomeStatements.filter((s) => s.periodType === "Quarterly");
  const ytds = normalized.statements.incomeStatements.filter((s) => s.periodType === "YTD");

  assert.equal(annuals.length, 5);
  assert.equal(annuals[4].fiscalDate, "2021-12-31");
  assert.equal(quarterlies.length, 3);
  assert.equal(ytds.length, 1);
  assert.equal(normalized.periods.availableAnnualPeriods, 5);
});

test("19. Annual financial calculations exclude Quarterly, YTD, and Unknown periods", async () => {
  clearFinancialCache();

  const adapter = createFinancialProviderAdapter({
    providerName: "Custom Test Provider",
    fetchFinancialBundle: async () => ({
      provider: "Custom Test Provider",
      providerSymbol: "MIX",
      retrievedAt: "2026-12-05T12:00:00.000Z",
      identity: {
        name: "Mixed Period Corp",
        ticker: "MIX",
        providerSymbol: "MIX",
        exchange: "NASDAQ",
        currency: "USD",
        industry: "Technology Services",
        sector: "Technology"
      },
      quote: { price: 100, marketCap: 10000, currency: "USD" },
      statements: {
        incomeStatements: [
          { fiscalDate: "2026-03-31", periodType: "Q1", revenue: 9999, netIncome: 999, eps: 9.9, currency: "USD" },
          { fiscalDate: "2026-06-30", periodType: "YTD", revenue: 8888, netIncome: 888, eps: 8.8, currency: "USD" },
          { fiscalDate: "2026-07-15", revenue: 7777, netIncome: 777, eps: 7.7, currency: "USD" }, // missing period -> Unknown
          { fiscalDate: "2025-12-31", periodType: "FY", revenue: 2000, netIncome: 200, eps: 5.0, currency: "USD" },
          { fiscalDate: "2024-12-31", periodType: "ANNUAL", revenue: 1000, netIncome: 100, eps: 2.5, currency: "USD" }
        ],
        balanceSheets: [
          { fiscalDate: "2026-03-31", periodType: "Q1", totalAssets: 9000, totalLiabilities: 4000, cashAndEquivalents: 900, currency: "USD" },
          { fiscalDate: "2025-12-31", periodType: "FY", totalAssets: 4000, totalLiabilities: 1000, cashAndEquivalents: 500, currency: "USD" },
          { fiscalDate: "2024-12-31", periodType: "FY", totalAssets: 3000, totalLiabilities: 1000, cashAndEquivalents: 400, currency: "USD" }
        ],
        cashFlowStatements: []
      }
    })
  });

  try {
    const data = await getFinancialData("MIX", { adapter });
    assert.equal(data.financials.annualPeriods.length, 2);
    assert.deepEqual(
      data.financials.annualPeriods.map((p) => [p.fiscalDate, p.periodType, p.revenue]),
      [
        ["2025-12-31", "Annual", 2000],
        ["2024-12-31", "Annual", 1000]
      ]
    );
    assert.equal(data.financials.revenue, 2000);
    assert.equal(data.periods.fiscalDate, "2025-12-31");
    assert.equal(data.periods.periodType, "Annual");

    const metrics = calculateFinancialMetrics(data);
    assert.equal(metrics.current.peRatio, null); // Unverified scale blocks P/E
    assert.ok(metrics.calculationGaps.some((g) => g.includes("unverified scale")));
    assert.equal(metrics.annual.length, 2);
    assert.equal(Object.hasOwn(metrics.annual[0], "revenueGrowth"), false); // Retired growth metric is absent
    assert.equal(data.metadata.completeness.historicalGrowthAvailable, false);
  } finally {
    clearFinancialCache();
  }
});

test("20. Annual-analysis completeness rejects Quarterly-only, YTD-only, Unknown-only, and missing Annual statements while accepting mixed Annual + newer non-Annual data", () => {
  const baseBundle = {
    provider: "Financial Modeling Prep",
    providerSymbol: "COMP",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Completeness Corp", ticker: "COMP", providerSymbol: "COMP", currency: "USD", industry: "Technology Services", sector: "Technology" },
    quote: { price: 50, currency: "USD" }
  };

  // 1. Quarterly-only (even with full reportingPeriodStart/End/financialYear) fails annual completeness,
  //    while preserving Quarterly records in normalized storage.
  const quarterlyOnly = normalizeFinancialBundle({
    ...baseBundle,
    statements: {
      incomeStatements: [
        {
          fiscalDate: "2026-03-31",
          periodType: "Q1",
          reportingPeriodStart: "2026-01-01",
          reportingPeriodEnd: "2026-03-31",
          financialYear: 2026,
          currency: "USD",
          revenue: 250,
          netIncome: 25,
          eps: 0.5
        }
      ],
      balanceSheets: [
        {
          fiscalDate: "2026-03-31",
          periodType: "Q1",
          reportingPeriodStart: "2026-01-01",
          reportingPeriodEnd: "2026-03-31",
          financialYear: 2026,
          currency: "USD",
          totalAssets: 1000,
          totalLiabilities: 400,
          cashAndEquivalents: 150
        }
      ],
      cashFlowStatements: []
    }
  });
  assert.equal(quarterlyOnly.statements.incomeStatements.length, 1);
  assert.equal(quarterlyOnly.statements.incomeStatements[0].periodType, "Quarterly");
  assert.equal(quarterlyOnly.metadata.completeness.status, "INCOMPLETE");
  assert.equal(quarterlyOnly.metadata.completeness.requiredForAnalysis, false);
  assert.ok(quarterlyOnly.metadata.completeness.missingRequiredFields.includes("statements.incomeStatements[0]"));
  assert.ok(quarterlyOnly.metadata.completeness.missingRequiredFields.includes("statements.balanceSheets[0]"));
  assert.throws(() => assertRequiredFinancialData(quarterlyOnly), (err) => err instanceof AppError && err.code === "FINANCIAL_DATA_INCOMPLETE");

  // 2. YTD-only fails annual completeness
  const ytdOnly = normalizeFinancialBundle({
    ...baseBundle,
    statements: {
      incomeStatements: [
        {
          fiscalDate: "2026-09-30",
          periodType: "YTD",
          reportingPeriodStart: "2026-01-01",
          reportingPeriodEnd: "2026-09-30",
          financialYear: 2026,
          currency: "USD",
          revenue: 750,
          netIncome: 75,
          eps: 1.5
        }
      ],
      balanceSheets: [
        {
          fiscalDate: "2026-09-30",
          periodType: "YTD",
          reportingPeriodStart: "2026-01-01",
          reportingPeriodEnd: "2026-09-30",
          financialYear: 2026,
          currency: "USD",
          totalAssets: 1000,
          totalLiabilities: 400,
          cashAndEquivalents: 150
        }
      ],
      cashFlowStatements: []
    }
  });
  assert.equal(ytdOnly.statements.incomeStatements[0].periodType, "YTD");
  assert.equal(ytdOnly.metadata.completeness.requiredForAnalysis, false);
  assert.ok(ytdOnly.metadata.completeness.missingRequiredFields.includes("statements.incomeStatements[0]"));
  assert.ok(ytdOnly.metadata.completeness.missingRequiredFields.includes("statements.balanceSheets[0]"));

  // 3. Unknown-only fails annual completeness
  const unknownOnly = normalizeFinancialBundle({
    ...baseBundle,
    statements: {
      incomeStatements: [
        { fiscalDate: "2026-06-30", periodType: null, currency: "USD", revenue: 500, netIncome: 50, eps: 1.0 }
      ],
      balanceSheets: [
        { fiscalDate: "2026-06-30", periodType: "TTM", currency: "USD", totalAssets: 1000, totalLiabilities: 400, cashAndEquivalents: 150 }
      ],
      cashFlowStatements: []
    }
  });
  assert.equal(unknownOnly.statements.incomeStatements[0].periodType, "Unknown");
  assert.equal(unknownOnly.statements.balanceSheets[0].periodType, "Unknown");
  assert.equal(unknownOnly.metadata.completeness.requiredForAnalysis, false);
  assert.ok(unknownOnly.metadata.completeness.missingRequiredFields.includes("statements.incomeStatements[0]"));
  assert.ok(unknownOnly.metadata.completeness.missingRequiredFields.includes("statements.balanceSheets[0]"));

  // 4. Missing Annual income independently fails completeness even when Annual balance + Quarterly income exist
  const missingAnnualIncome = normalizeFinancialBundle({
    ...baseBundle,
    statements: {
      incomeStatements: [
        { fiscalDate: "2026-03-31", periodType: "Q1", currency: "USD", revenue: 250, netIncome: 25, eps: 0.5 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ],
      cashFlowStatements: []
    }
  });
  assert.equal(missingAnnualIncome.metadata.completeness.requiredForAnalysis, false);
  assert.ok(missingAnnualIncome.metadata.completeness.missingRequiredFields.includes("statements.incomeStatements[0]"));
  assert.equal(missingAnnualIncome.metadata.completeness.missingRequiredFields.includes("statements.balanceSheets[0]"), false);

  // 5. Missing Annual balance independently fails completeness even when Annual income + Quarterly balance exist
  const missingAnnualBalance = normalizeFinancialBundle({
    ...baseBundle,
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", revenue: 1000, netIncome: 100, eps: 2.0 }
      ],
      balanceSheets: [
        { fiscalDate: "2026-03-31", periodType: "Q1", currency: "USD", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ],
      cashFlowStatements: []
    }
  });
  assert.equal(missingAnnualBalance.metadata.completeness.requiredForAnalysis, false);
  assert.equal(missingAnnualBalance.metadata.completeness.missingRequiredFields.includes("statements.incomeStatements[0]"), false);
  assert.ok(missingAnnualBalance.metadata.completeness.missingRequiredFields.includes("statements.balanceSheets[0]"));

  // 6. Mixed Annual + newer Quarterly/YTD passes completeness; Quarterly-only cash flow stays optional
  const mixedValid = normalizeFinancialBundle({
    ...baseBundle,
    statements: {
      incomeStatements: [
        { fiscalDate: "2026-06-30", periodType: "YTD", currency: "USD", revenue: 550, netIncome: 55, eps: 1.1 },
        { fiscalDate: "2026-03-31", periodType: "Q1", currency: "USD", revenue: 250, netIncome: 25, eps: 0.5 },
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", revenue: 1000, netIncome: 100, eps: 2.0 }
      ],
      balanceSheets: [
        { fiscalDate: "2026-03-31", periodType: "Q1", currency: "USD", totalAssets: 2100, totalLiabilities: 850, cashAndEquivalents: 310 },
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ],
      cashFlowStatements: [
        { fiscalDate: "2026-03-31", periodType: "Q1", operatingCashFlow: 60, capitalExpenditures: -10, freeCashFlow: 50 }
      ]
    }
  });
  assert.equal(mixedValid.metadata.completeness.requiredForAnalysis, true);
  assert.equal(mixedValid.metadata.completeness.status, "PARTIAL");
  assert.ok(mixedValid.metadata.completeness.missingOptionalFields.includes("statements.cashFlowStatements[0]"));
  assert.equal(mixedValid.metadata.completeness.calculationGaps.some((g) => g.includes("freeCashFlowConversion")), false);
});

test("21. Source and reporting metadata: filingDate/acceptedDate separation, latestFilingDate across statements, and legacy per-statement preservation", async () => {
  clearFinancialCache();

  // 1. Adapter-to-normalizer: missing filingDate stays null even when acceptedDate exists;
  //    explicit reporting boundaries, financialYear, consolidated, and sourceUrl survive;
  //    invalid optional metadata becomes null.
  const adapter = createFinancialProviderAdapter({
    providerName: "Custom Test Provider",
    fetchFinancialBundle: async () => ({
      provider: "Custom Test Provider",
      providerSymbol: "META4",
      retrievedAt: "2026-12-05T12:00:00.000Z",
      identity: { name: "Meta Four Corp", ticker: "META4", providerSymbol: "META4", currency: "USD" },
      quote: { price: 100, currency: "USD" },
      statements: {
        incomeStatements: [
          {
            fiscalDate: "2025-12-31",
            filingDate: null, // missing filingDate must NOT fall back to acceptedDate
            acceptedDate: "2026-02-01 08:30:45",
            periodType: "FY",
            reportingPeriodStart: "2025-01-01",
            reportingPeriodEnd: "2025-12-31",
            financialYear: 2025,
            consolidated: true,
            sourceUrl: "https://www.sec.gov/Archives/edgar/data/1/income.htm",
            currency: "USD",
            revenue: 1000,
            netIncome: 100,
            eps: 5
          }
        ],
        balanceSheets: [
          {
            fiscalDate: "2025-12-31",
            filingDate: "2026-01-20",
            acceptedDate: "2026-01-21T09:15:00Z",
            periodType: "FY",
            financialYear: 2025,
            consolidated: true,
            sourceUrl: "https://www.sec.gov/Archives/edgar/data/1/balance.htm",
            currency: "USD",
            totalAssets: 2000,
            totalLiabilities: 800,
            cashAndEquivalents: 300
          }
        ],
        cashFlowStatements: [
          {
            fiscalDate: "2025-12-31",
            filingDate: "2026-01-25",
            acceptedDate: "invalid-timestamp",
            periodType: "FY",
            reportingPeriodStart: "2025-01-01",
            reportingPeriodEnd: "2025-12-31",
            financialYear: "bad-year",
            sourceUrl: "javascript:alert(1)",
            currency: "USD",
            operatingCashFlow: 150,
            capitalExpenditures: -20,
            freeCashFlow: 130
          }
        ]
      }
    })
  });

  const bundle = await adapter.fetchFinancialBundle("META4");
  assert.equal(bundle.statements.incomeStatements[0].filingDate, null);
  assert.equal(bundle.statements.incomeStatements[0].acceptedDate, "2026-02-01 08:30:45");

  const normalized = normalizeFinancialBundle(bundle);
  validateNormalizedFinancialData(normalized);

  // Income: missing filingDate stays null; acceptedDate timestamp & boundaries preserved
  assert.equal(normalized.statements.incomeStatements[0].filingDate, null);
  assert.equal(normalized.statements.incomeStatements[0].acceptedDate, "2026-02-01T08:30:45.000Z");
  assert.equal(normalized.statements.incomeStatements[0].reportingPeriodStart, "2025-01-01");
  assert.equal(normalized.statements.incomeStatements[0].reportingPeriodEnd, "2025-12-31");
  assert.equal(normalized.statements.incomeStatements[0].financialYear, 2025);
  assert.equal(normalized.statements.incomeStatements[0].consolidated, true);
  assert.equal(normalized.statements.incomeStatements[0].sourceUrl, "https://www.sec.gov/Archives/edgar/data/1/income.htm");

  // Balance: independent metadata preserved
  assert.equal(normalized.statements.balanceSheets[0].filingDate, "2026-01-20");
  assert.equal(normalized.statements.balanceSheets[0].acceptedDate, "2026-01-21T09:15:00.000Z");
  assert.equal(normalized.statements.balanceSheets[0].sourceUrl, "https://www.sec.gov/Archives/edgar/data/1/balance.htm");

  // Cash flow: invalid optional metadata normalized to null; latestFilingDate picks 2026-01-25 (cash flow), NOT income acceptedDate 2026-02-01
  assert.equal(normalized.statements.cashFlowStatements[0].filingDate, "2026-01-25");
  assert.equal(normalized.statements.cashFlowStatements[0].acceptedDate, null);
  assert.equal(normalized.statements.cashFlowStatements[0].financialYear, null);
  assert.equal(normalized.statements.cashFlowStatements[0].sourceUrl, null);
  assert.equal(normalized.periods.latestFilingDate, "2026-01-25");

  // 2. Legacy view preserves separate statement metadata, keeps unusable cash flow numeric values null,
  //    and derives legacy periods.latestFilingDate only from selected compatible statements (2026-01-20 balance)
  const legacy = await getFinancialData("META4", { adapter });
  assert.equal(legacy.periods.latestFilingDate, "2026-01-20");
  assert.equal(legacy.financials.annualPeriods.length, 1);
  const period0 = legacy.financials.annualPeriods[0];
  assert.equal(period0.incomeStatement.filingDate, null);
  assert.equal(period0.incomeStatement.acceptedDate, "2026-02-01T08:30:45.000Z");
  assert.equal(period0.incomeStatement.sourceUrl, "https://www.sec.gov/Archives/edgar/data/1/income.htm");
  assert.equal(period0.balanceSheet.filingDate, "2026-01-20");
  assert.equal(period0.balanceSheet.acceptedDate, "2026-01-21T09:15:00.000Z");
  assert.equal(period0.balanceSheet.sourceUrl, "https://www.sec.gov/Archives/edgar/data/1/balance.htm");
  // Cash flow had consolidated: null (unusable under alignment rules) -> numeric values null, usable: false
  assert.equal(period0.operatingCashFlow, null);
  assert.equal(period0.freeCashFlow, null);
  assert.equal(period0.cashFlowStatement.usable, false);
  assert.equal(period0.cashFlowStatement.filingDate, "2026-01-25");

  clearFinancialCache();
});

test("22. financialYear normalization accepts valid 1980-2100 integers/4-digit strings and converts out-of-range/malformed values to null", () => {
  assert.equal(normalizeFinancialYear(2025), 2025);
  assert.equal(normalizeFinancialYear("2025"), 2025);
  assert.equal(normalizeFinancialYear(1980), 1980);
  assert.equal(normalizeFinancialYear(2100), 2100);
  assert.equal(normalizeFinancialYear(1700), null);
  assert.equal(normalizeFinancialYear(2200), null);
  assert.equal(normalizeFinancialYear("1700"), null);
  assert.equal(normalizeFinancialYear("2200"), null);
  assert.equal(normalizeFinancialYear("bad-year"), null);
  assert.equal(normalizeFinancialYear(null), null);

  const normalized = normalizeFinancialBundle({
    provider: "Financial Modeling Prep",
    providerSymbol: "FYR",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Fiscal Year Corp", ticker: "FYR", providerSymbol: "FYR", currency: "USD" },
    quote: { price: 100, currency: "USD" },
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", financialYear: 2025, currency: "USD", revenue: 1000, netIncome: 100, eps: 5 },
        { fiscalDate: "2024-12-31", periodType: "FY", financialYear: "2024", currency: "USD", revenue: 900, netIncome: 90, eps: 4.5 },
        { fiscalDate: "2023-12-31", periodType: "FY", financialYear: 1700, currency: "USD", revenue: 800, netIncome: 80, eps: 4.0 },
        { fiscalDate: "2022-12-31", periodType: "FY", financialYear: "2200", currency: "USD", revenue: 700, netIncome: 70, eps: 3.5 },
        { fiscalDate: "2021-12-31", periodType: "FY", financialYear: "bad-year", currency: "USD", revenue: 600, netIncome: 60, eps: 3.0 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", financialYear: 2200, currency: "USD", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ],
      cashFlowStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", financialYear: "1700", currency: "USD", operatingCashFlow: 150, capitalExpenditures: -20, freeCashFlow: 130 }
      ]
    }
  });

  validateNormalizedFinancialData(normalized);
  assert.equal(normalized.statements.incomeStatements[0].financialYear, 2025);
  assert.equal(normalized.statements.incomeStatements[1].financialYear, 2024);
  assert.equal(normalized.statements.incomeStatements[2].financialYear, null);
  assert.equal(normalized.statements.incomeStatements[3].financialYear, null);
  assert.equal(normalized.statements.incomeStatements[4].financialYear, null);
  assert.equal(normalized.statements.balanceSheets[0].financialYear, null);
  assert.equal(normalized.statements.cashFlowStatements[0].financialYear, null);
});
