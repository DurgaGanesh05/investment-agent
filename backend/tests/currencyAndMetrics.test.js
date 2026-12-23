import test from "node:test";
import assert from "node:assert/strict";

import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";
import { assessFinancialDataCompleteness } from "../src/services/financialDataService.js";
import { normalizeFinancialBundle } from "../src/services/financial/financialNormalizationService.js";
import { GLOBAL_COMPANY_FIXTURES, toLegacyFinancialData } from "./fixtures/globalCompanyFixtures.js";

test("Independently calculated metrics match calculateFinancialMetrics across USD, INR, JPY, KRW, GBP", () => {
  const representativeKeys = ["AAPL", "INFY.NS", "7203.T", "005930.KS", "VOD.L"];
  const currenciesSeen = new Set();

  for (const key of representativeKeys) {
    const fixture = GLOBAL_COMPANY_FIXTURES[key];
    currenciesSeen.add(fixture.currency);
    const legacy = toLegacyFinancialData(fixture);
    const metrics = calculateFinancialMetrics(legacy);

    assert.equal(metrics.current.netProfitMargin, fixture.expectedMetrics.netProfitMargin, `${key} netProfitMargin`);
    assert.equal(metrics.current.returnOnAssets, fixture.expectedMetrics.returnOnAssets, `${key} returnOnAssets`);
    assert.equal(metrics.current.liabilityToAssetRatio, fixture.expectedMetrics.liabilityToAssetRatio, `${key} liabilityToAssetRatio`);
    assert.equal(Object.hasOwn(metrics.current, "cashToLiabilityRatio"), false, `${key} retired cashToLiabilityRatio`);
    assert.equal(metrics.current.peRatio, fixture.expectedMetrics.peRatio, `${key} peRatio`);
    assert.equal(Object.hasOwn(metrics.annual[0], "revenueGrowth"), false, `${key} retired revenueGrowth`);
    assert.equal(Object.hasOwn(metrics.annual[0], "netIncomeGrowth"), false, `${key} retired netIncomeGrowth`);
  }

  assert.deepEqual([...currenciesSeen].sort(), ["GBP", "INR", "JPY", "KRW", "USD"]);
});

test("Currency safety: matching, mismatched, missing quote/EPS/company currency, and cross-period currency changes", () => {
  // 1. Mismatched quote (USD) vs EPS/income (INR) -> explicit calculationGap
  const mismatched = normalizeFinancialBundle({
    provider: "Financial Modeling Prep",
    providerSymbol: "INFY",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Infosys ADR", ticker: "INFY", providerSymbol: "INFY", currency: "USD" },
    quote: { price: 22.0, currency: "USD" },
    statements: {
      incomeStatements: [
        { fiscalDate: "2026-03-31", periodType: "FY", currency: "INR", revenue: 1650000000000, netIncome: 270000000000, eps: 65.0 }
      ],
      balanceSheets: [
        { fiscalDate: "2026-03-31", periodType: "FY", currency: "INR", totalAssets: 1400000000000, totalLiabilities: 500000000000, cashAndEquivalents: 280000000000 }
      ],
      cashFlowStatements: []
    }
  });
  assert.ok(mismatched.metadata.completeness.calculationGaps.includes("peRatio (currency mismatch: USD vs INR)"));
  assert.ok(mismatched.metadata.completeness.calculationGaps.includes("valuationToBalance (currency mismatch: USD vs INR)"));

  // 2. Missing quote currency / missing EPS currency / missing company currency
  const missingQuoteCur = normalizeFinancialBundle({
    provider: "Financial Modeling Prep",
    providerSymbol: "TEST",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Test Corp", ticker: "TEST", providerSymbol: "TEST", currency: null },
    quote: { price: 50, currency: null },
    statements: {
      incomeStatements: [{ fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", revenue: 100, netIncome: 10, eps: 2 }],
      balanceSheets: [{ fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", totalAssets: 200, totalLiabilities: 50, cashAndEquivalents: 20 }],
      cashFlowStatements: []
    }
  });
  assert.ok(missingQuoteCur.metadata.completeness.calculationGaps.includes("peRatio (missing market or statement currency)"));

  const missingStatementCur = normalizeFinancialBundle({
    provider: "Financial Modeling Prep",
    providerSymbol: "TEST2",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Test Two", ticker: "TEST2", providerSymbol: "TEST2", currency: "GBP" },
    quote: { price: 50, currency: "GBP" },
    statements: {
      incomeStatements: [{ fiscalDate: "2025-12-31", periodType: "FY", currency: null, revenue: 100, netIncome: 10, eps: 2 }],
      balanceSheets: [{ fiscalDate: "2025-12-31", periodType: "FY", currency: "GBP", totalAssets: 200, totalLiabilities: 50, cashAndEquivalents: 20 }],
      cashFlowStatements: []
    }
  });
  assert.ok(missingStatementCur.metadata.completeness.calculationGaps.includes("peRatio (missing market or statement currency)"));

  // 3. Different currencies across statement periods are preserved per period
  const crossPeriod = normalizeFinancialBundle({
    provider: "Financial Modeling Prep",
    providerSymbol: "FX",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "FX Corp", ticker: "FX", providerSymbol: "FX", currency: "USD" },
    quote: { price: 50, currency: "USD" },
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", revenue: 200, netIncome: 20, eps: 2 },
        { fiscalDate: "2024-12-31", periodType: "FY", currency: "EUR", revenue: 180, netIncome: 18, eps: 1.8 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", totalAssets: 400, totalLiabilities: 100, cashAndEquivalents: 50 }
      ],
      cashFlowStatements: []
    }
  });
  assert.equal(crossPeriod.statements.incomeStatements[0].currency, "USD");
  assert.equal(crossPeriod.statements.incomeStatements[1].currency, "EUR");
});

test("Zero denominators, negative earnings, missing historical periods, and misaligned fiscal dates return null", () => {
  const zeroDenom = calculateFinancialMetrics({
    market: { price: 100 },
    financials: {
      revenue: 0,
      netIncome: -50,
      eps: 0,
      totalAssets: 0,
      totalLiabilities: 0,
      cashAndEquivalents: 20,
      annualPeriods: [
        {
          fiscalDate: "2025-12-31",
          periodType: "Annual",
          revenue: 0,
          netIncome: -50,
          eps: 0,
          totalAssets: 0,
          totalLiabilities: 0,
          cashAndEquivalents: 20
        }
      ]
    }
  });

  assert.equal(zeroDenom.current.netProfitMargin, null);
  assert.equal(zeroDenom.current.returnOnAssets, null);
  assert.equal(zeroDenom.current.liabilityToAssetRatio, null);
  assert.equal(Object.hasOwn(zeroDenom.current, "cashToLiabilityRatio"), false);
  assert.equal(zeroDenom.current.peRatio, null);
  assert.equal(Object.hasOwn(zeroDenom.annual[0], "revenueGrowth"), false);
  assert.equal(Object.hasOwn(zeroDenom.annual[0], "netIncomeGrowth"), false);

  // Misaligned fiscal dates flagged in completeness calculationGaps
  const misaligned = normalizeFinancialBundle({
    provider: "Financial Modeling Prep",
    providerSymbol: "MIS",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Misaligned Corp", ticker: "MIS", providerSymbol: "MIS", currency: "USD" },
    quote: { price: 10, currency: "USD" },
    statements: {
      incomeStatements: [{ fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", revenue: 100, netIncome: 10, eps: 1 }],
      balanceSheets: [{ fiscalDate: "2025-09-30", periodType: "FY", currency: "USD", totalAssets: 200, totalLiabilities: 50, cashAndEquivalents: 20 }],
      cashFlowStatements: []
    }
  });
  assert.ok(
    misaligned.metadata.completeness.calculationGaps.some((g) => g.includes("crossStatementAlignment"))
  );
});

test("Task 2.1: Missing market or statement currency blocks P/E calculation and retains calculation gap", () => {
  // 1. Missing market currency
  const missingMarketCur = calculateFinancialMetrics({
    company: { currency: "USD" },
    market: { price: 150, currency: null },
    financials: {
      revenue: 1000,
      netIncome: 200,
      eps: 5,
      totalAssets: 2000,
      totalLiabilities: 500,
      cashAndEquivalents: 300,
      annualPeriods: [
        { fiscalDate: "2025-12-31", periodType: "Annual", currency: "USD", revenue: 1000, netIncome: 200, eps: 5, totalAssets: 2000, totalLiabilities: 500, cashAndEquivalents: 300 }
      ]
    }
  });
  assert.equal(missingMarketCur.current.peRatio, null);
  assert.ok(missingMarketCur.calculationGaps.includes("peRatio (missing market or statement currency)"));

  // 2. Missing statement currency
  const missingStatementCur = calculateFinancialMetrics({
    company: { currency: "USD" },
    market: { price: 150, currency: "USD" },
    financials: {
      revenue: 1000,
      netIncome: 200,
      eps: 5,
      totalAssets: 2000,
      totalLiabilities: 500,
      cashAndEquivalents: 300,
      annualPeriods: [
        { fiscalDate: "2025-12-31", periodType: "Annual", currency: null, revenue: 1000, netIncome: 200, eps: 5, totalAssets: 2000, totalLiabilities: 500, cashAndEquivalents: 300 }
      ]
    }
  });
  assert.equal(missingStatementCur.current.peRatio, null);
  assert.ok(missingStatementCur.calculationGaps.includes("peRatio (missing market or statement currency)"));
});

test("Task 2.1: Cross-period USD/EUR mismatch and missing period currency block YoY growth, while same-currency calculates normally", () => {
  // 1. USD/EUR mismatch between annual periods (both normalizer and metrics service)
  const normalizedMismatch = normalizeFinancialBundle({
    provider: "Financial Modeling Prep",
    providerSymbol: "FX",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "FX Corp", ticker: "FX", providerSymbol: "FX", currency: "USD" },
    quote: { price: 50, currency: "USD" },
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", revenue: 200, netIncome: 20, eps: 2 },
        { fiscalDate: "2024-12-31", periodType: "FY", currency: "EUR", revenue: 180, netIncome: 18, eps: 1.8 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", currency: "USD", totalAssets: 400, totalLiabilities: 100, cashAndEquivalents: 50 },
        { fiscalDate: "2024-12-31", periodType: "FY", currency: "EUR", totalAssets: 360, totalLiabilities: 90, cashAndEquivalents: 40 }
      ],
      cashFlowStatements: []
    }
  });
  assert.ok(
    normalizedMismatch.metadata.completeness.calculationGaps.some((g) => g.includes("crossPeriodGrowth[0] (currency mismatch: USD vs EUR)"))
  );

  const mkVerifiedMeta = (unit, currency = "USD") => ({
    unit,
    currency,
    scale: "FULL",
    scaleVerification: "VERIFIED",
    scaleSource: "SYNTHETIC_TEST_FIXTURE",
    currencySource: "EXPLICIT"
  });
  const mkVerifiedStmtMeta = (currency = "USD") => ({
    revenue: mkVerifiedMeta("CURRENCY", currency),
    netIncome: mkVerifiedMeta("CURRENCY", currency),
    eps: mkVerifiedMeta("CURRENCY_PER_SHARE", currency),
    totalAssets: mkVerifiedMeta("CURRENCY", currency),
    totalLiabilities: mkVerifiedMeta("CURRENCY", currency),
    cashAndEquivalents: mkVerifiedMeta("CURRENCY", currency)
  });
  const verifiedStmtMeta = mkVerifiedStmtMeta("USD");
  const verifiedMktMeta = { price: mkVerifiedMeta("CURRENCY_PER_SHARE", "USD") };

  const metricsMismatch = calculateFinancialMetrics({
    company: { currency: "USD" },
    market: { price: 50, currency: "USD", fieldMetadata: verifiedMktMeta },
    financials: {
      revenue: 200,
      netIncome: 20,
      eps: 2,
      totalAssets: 400,
      totalLiabilities: 100,
      cashAndEquivalents: 50,
      fieldMetadata: verifiedStmtMeta,
      annualPeriods: [
        { fiscalDate: "2025-12-31", periodType: "Annual", currency: "USD", fieldMetadata: verifiedStmtMeta, revenue: 200, netIncome: 20, eps: 2, totalAssets: 400, totalLiabilities: 100, cashAndEquivalents: 50 },
        { fiscalDate: "2024-12-31", periodType: "Annual", currency: "EUR", fieldMetadata: mkVerifiedStmtMeta("EUR"), revenue: 180, netIncome: 18, eps: 1.8, totalAssets: 360, totalLiabilities: 90, cashAndEquivalents: 40 }
      ]
    }
  });
  assert.equal(metricsMismatch.current.peRatio, 25); // current period & quote are both USD
  assert.equal(Object.hasOwn(metricsMismatch.annual[0], "revenueGrowth"), false);
  assert.equal(Object.hasOwn(metricsMismatch.annual[0], "netIncomeGrowth"), false);
  assert.equal(Object.hasOwn(metricsMismatch.annual[0], "epsGrowth"), false);
  assert.equal(Object.hasOwn(metricsMismatch.annual[0], "cashGrowth"), false);
  assert.equal(Object.hasOwn(metricsMismatch.annual[0], "liabilityGrowth"), false);

  // 2. Valid same-currency periods retain historicalDataStatus while retired growth keys stay absent

  const sameCurrency = calculateFinancialMetrics({
    company: { currency: "USD" },
    market: { price: 50, currency: "USD", fieldMetadata: verifiedMktMeta },
    financials: {
      revenue: 220,
      netIncome: 22,
      eps: 2.2,
      totalAssets: 440,
      totalLiabilities: 110,
      cashAndEquivalents: 55,
      fieldMetadata: verifiedStmtMeta,
      annualPeriods: [
        { fiscalDate: "2025-12-31", periodType: "Annual", currency: "USD", alignmentVerificationStatus: "VERIFIED", consolidated: true, fieldMetadata: verifiedStmtMeta, revenue: 220, netIncome: 22, eps: 2.2, totalAssets: 440, totalLiabilities: 110, cashAndEquivalents: 55 },
        { fiscalDate: "2024-12-31", periodType: "Annual", currency: "USD", alignmentVerificationStatus: "VERIFIED", consolidated: true, fieldMetadata: verifiedStmtMeta, revenue: 200, netIncome: 20, eps: 2.0, totalAssets: 400, totalLiabilities: 100, cashAndEquivalents: 50 }
      ]
    }
  });
  assert.equal(Object.hasOwn(sameCurrency.annual[0], "revenueGrowth"), false);
  assert.equal(Object.hasOwn(sameCurrency.annual[0], "netIncomeGrowth"), false);
  assert.equal(sameCurrency.historicalDataStatus, "MULTI_PERIOD");
  assert.deepEqual(sameCurrency.calculationGaps, []);
});

test("Task 2.1: Single-period company remains COMPLETE for mandatory data while reporting unavailable historical growth", () => {
  const mkVerifiedMeta = (unit) => ({
    unit,
    currency: "USD",
    scale: "FULL",
    scaleVerification: "VERIFIED",
    scaleSource: "SYNTHETIC_TEST_FIXTURE",
    currencySource: "EXPLICIT"
  });
  const verifiedStmtMeta = {
    revenue: mkVerifiedMeta("CURRENCY"),
    netIncome: mkVerifiedMeta("CURRENCY"),
    eps: mkVerifiedMeta("CURRENCY_PER_SHARE"),
    totalAssets: mkVerifiedMeta("CURRENCY"),
    totalLiabilities: mkVerifiedMeta("CURRENCY"),
    cashAndEquivalents: mkVerifiedMeta("CURRENCY")
  };
  const singlePeriodData = {
    company: { name: "Recent IPO Corp", ticker: "RIPO", currency: "USD", issuerType: "CORPORATE" },
    market: { price: 40, currency: "USD", fieldMetadata: { price: mkVerifiedMeta("CURRENCY_PER_SHARE") } },
    financials: {
      revenue: 500,
      netIncome: 50,
      eps: 2,
      totalAssets: 1000,
      totalLiabilities: 300,
      cashAndEquivalents: 150,
      fieldMetadata: verifiedStmtMeta,
      annualPeriods: [
        { fiscalDate: "2025-12-31", periodType: "Annual", currency: "USD", fieldMetadata: verifiedStmtMeta, revenue: 500, netIncome: 50, eps: 2, totalAssets: 1000, totalLiabilities: 300, cashAndEquivalents: 150 }
      ]
    }
  };

  const completeness = assessFinancialDataCompleteness(singlePeriodData);
  assert.equal(completeness.status, "PARTIAL");
  assert.equal(completeness.complete, true);
  assert.equal(completeness.coreAnalysisAvailable, true);
  assert.equal(completeness.alignmentVerificationStatus, "UNVERIFIED");
  assert.equal(completeness.historicalDataStatus, "SINGLE_PERIOD_ONLY");
  assert.equal(completeness.historicalGrowthAvailable, false);

  const metrics = calculateFinancialMetrics(singlePeriodData);
  assert.equal(metrics.current.peRatio, 20);
  assert.equal(Object.hasOwn(metrics.annual[0], "revenueGrowth"), false);
  assert.equal(Object.hasOwn(metrics.annual[0], "netIncomeGrowth"), false);
  assert.equal(metrics.historicalDataStatus, "SINGLE_PERIOD_ONLY");
});
