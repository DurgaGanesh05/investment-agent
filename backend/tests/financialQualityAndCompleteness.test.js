import test from "node:test";
import assert from "node:assert/strict";

import { AppError } from "../src/utils/appError.js";
import { validateNormalizedFinancialData } from "../src/schemas/normalizedFinancialSchemas.js";
import { createFinancialProviderAdapter } from "../src/services/providers/financialProviderAdapter.js";
import { normalizeFinancialBundle } from "../src/services/financial/financialNormalizationService.js";
import { assertRequiredFinancialData } from "../src/services/financial/financialCompletenessValidator.js";
import { GLOBAL_COMPANY_FIXTURES } from "./fixtures/globalCompanyFixtures.js";

const runFixtureThroughPipeline = async (fixture) => {
  const adapter = createFinancialProviderAdapter({
    providerName: "Custom Test Provider",
    fetchFinancialBundle: async () => ({
      provider: "Custom Test Provider",
      providerSymbol: fixture.providerSymbol,
      retrievedAt: "2026-11-26T12:00:00.000Z",
      identity: {
        name: fixture.companyName,
        ticker: fixture.canonicalTicker,
        providerSymbol: fixture.providerSymbol,
        exchange: fixture.exchange,
        exchangeMic: null,
        country: fixture.country,
        currency: fixture.currency,
        securityType: fixture.securityType,
        shareClass: fixture.shareClass,
        isin: fixture.isin,
        industry: "Technology Services",
        sector: "Technology"
      },
      quote: {
        price: fixture.price,
        previousClose: fixture.previousClose,
        marketCap: fixture.marketCap,
        sharesOutstanding: fixture.sharesOutstanding,
        currency: fixture.currency,
        currencySource: "QUOTE_REPORTED"
      },
      statements: {
        incomeStatements: fixture.incomeStatements.map((s) => ({
          ...s,
          periodType: s.periodType ?? "FY",
          currency: s.currency ?? fixture.currency,
          currencySource: "STATEMENT_REPORTED"
        })),
        balanceSheets: fixture.balanceSheets.map((s) => ({
          ...s,
          periodType: s.periodType ?? "FY",
          currency: s.currency ?? fixture.currency,
          currencySource: "STATEMENT_REPORTED"
        })),
        cashFlowStatements: (fixture.cashFlowStatements ?? []).map((s) => ({
          ...s,
          periodType: s.periodType ?? "FY",
          currency: s.currency ?? fixture.currency,
          currencySource: "STATEMENT_REPORTED"
        }))
      }
    })
  });
  const raw = await adapter.fetchFinancialBundle(fixture.providerSymbol);
  const normalized = normalizeFinancialBundle(raw, {
    ticker: fixture.canonicalTicker,
    providerSymbol: fixture.providerSymbol,
    canonicalName: fixture.companyName
  });
  return validateNormalizedFinancialData(normalized);
};

test("All 15 global company fixtures (US, India, International) normalize and pass completeness", async () => {
  const keys = Object.keys(GLOBAL_COMPANY_FIXTURES);
  assert.equal(keys.length, 15);

  for (const key of keys) {
    const fixture = GLOBAL_COMPANY_FIXTURES[key];
    const normalized = await runFixtureThroughPipeline(fixture);
    assert.equal(normalized.company.name, fixture.companyName);
    assert.equal(normalized.company.ticker, fixture.canonicalTicker);
    assert.equal(normalized.company.providerSymbol, fixture.providerSymbol);
    assert.equal(normalized.company.currency, fixture.currency);
    assert.equal(normalized.metadata.providerIdentity.verified, true);
    assert.equal(normalized.metadata.completeness.requiredForAnalysis, true);
    assert.doesNotThrow(() => assertRequiredFinancialData(normalized));
  }
});

test("Missing required fields each produce INCOMPLETE and exact missingRequiredFields path", () => {
  const baseBundle = () => ({
    provider: "Custom Test Provider",
    providerSymbol: "QUAL",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Quality Corp", ticker: "QUAL", providerSymbol: "QUAL", currency: "USD" },
    quote: { price: 100, currency: "USD" },
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", revenue: 1000, netIncome: 100, eps: 2.0 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ],
      cashFlowStatements: []
    }
  });

  const cases = [
    ["missing income statement", (b) => { b.statements.incomeStatements = []; }, "statements.incomeStatements[0]"],
    ["missing balance sheet", (b) => { b.statements.balanceSheets = []; }, "statements.balanceSheets[0]"],
    ["missing market price", (b) => { b.quote.price = null; }, "market.price"],
    ["missing EPS", (b) => { b.statements.incomeStatements[0].eps = null; }, "statements.incomeStatements[0].eps"],
    ["missing revenue", (b) => { b.statements.incomeStatements[0].revenue = null; }, "statements.incomeStatements[0].revenue"],
    ["missing assets", (b) => { b.statements.balanceSheets[0].totalAssets = null; }, "statements.balanceSheets[0].totalAssets"],
    ["missing liabilities", (b) => { b.statements.balanceSheets[0].totalLiabilities = null; }, "statements.balanceSheets[0].totalLiabilities"],
    ["missing cash", (b) => { b.statements.balanceSheets[0].cashAndEquivalents = null; }, "statements.balanceSheets[0].cashAndEquivalents"]
  ];

  for (const [label, mutate, expectedPath] of cases) {
    const bundle = baseBundle();
    mutate(bundle);
    const normalized = normalizeFinancialBundle(bundle);
    assert.equal(normalized.metadata.completeness.status, "INCOMPLETE", label);
    assert.equal(normalized.metadata.completeness.requiredForAnalysis, false, label);
    assert.ok(
      normalized.metadata.completeness.missingRequiredFields.includes(expectedPath),
      `${label}: expected ${expectedPath} in ${normalized.metadata.completeness.missingRequiredFields.join(", ")}`
    );
    assert.throws(
      () => assertRequiredFinancialData(normalized),
      (err) => err instanceof AppError && err.code === "FINANCIAL_DATA_INCOMPLETE"
    );
  }
});

test("Zero values, negative earnings, negative cash flow, invalid numbers, and period edge cases", () => {
  const normalized = normalizeFinancialBundle({
    provider: "Custom Test Provider",
    providerSymbol: "EDGE2",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Edge Two Corp", ticker: "EDGE2", providerSymbol: "EDGE2", currency: "USD", industry: "Technology Services", sector: "Technology" },
    quote: { price: 15, previousClose: "   ", marketCap: NaN, sharesOutstanding: Infinity },
    statements: {
      incomeStatements: [
        // Out of order + duplicate + quarterly + invalid date + zero revenue + negative earnings
        { fiscalDate: "2024-12-31", periodType: "FY", currency: "USD", revenue: 500, netIncome: 50, eps: 1.0 },
        { fiscalDate: "2026-03-31", periodType: "Q1", currency: "USD", revenue: 120, netIncome: 10, eps: 0.2 },
        { fiscalDate: "2025-02-30", periodType: "FY", currency: "USD", revenue: 999, netIncome: 99, eps: 9.9 },
        { fiscalDate: "2025-12-31", filingDate: null, periodType: "FY", currency: "USD", revenue: 0, netIncome: -25, eps: 0 },
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", revenue: 0, netIncome: -25, eps: 0 } // identical duplicate
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", totalAssets: 1000, totalLiabilities: 600, cashAndEquivalents: 100, totalDebt: "invalid" }
      ],
      cashFlowStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "INR", operatingCashFlow: -40, capitalExpenditures: -10, freeCashFlow: -50 }
      ]
    }
  });

  // Newest-first ordering, quarterly preservation, & duplicate deduplication
  assert.deepEqual(
    normalized.statements.incomeStatements.map((s) => [s.fiscalDate, s.periodType]),
    [
      ["2026-03-31", "Quarterly"],
      ["2025-12-31", "Annual"],
      ["2024-12-31", "Annual"]
    ]
  );
  // Genuine zero and negative values preserved
  const annual2025 = normalized.statements.incomeStatements.find((s) => s.fiscalDate === "2025-12-31");
  assert.equal(annual2025.revenue, 0);
  assert.equal(annual2025.netIncome, -25);
  assert.equal(annual2025.eps, 0);
  assert.equal(normalized.statements.cashFlowStatements[0].operatingCashFlow, -40);
  assert.equal(normalized.statements.cashFlowStatements[0].freeCashFlow, -50);

  // Invalid numbers -> null
  assert.equal(normalized.market.previousClose, null);
  assert.equal(normalized.market.marketCap, null);
  assert.equal(normalized.market.sharesOutstanding, null);
  assert.equal(normalized.statements.balanceSheets[0].totalDebt, null);

  // Missing filingDate remains null
  assert.equal(normalized.statements.incomeStatements[0].filingDate, null);

  // Inconsistent currency preserved per statement
  assert.equal(normalized.statements.incomeStatements[0].currency, "USD");
  assert.equal(normalized.statements.cashFlowStatements[0].currency, "INR");

  // Required fields are all present even though revenue=0, eps=0, netIncome=-25
  assert.equal(normalized.metadata.completeness.requiredForAnalysis, true);
  assert.ok(normalized.metadata.completeness.calculationGaps.includes("peRatio (non-positive EPS)"));
});
