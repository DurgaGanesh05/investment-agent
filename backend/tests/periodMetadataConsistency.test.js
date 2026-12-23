/**
 * Phase 1 — Period Metadata Consistency Regression Tests
 */

import test from "node:test";
import assert from "node:assert/strict";

import { normalizeFinancialBundle } from "../src/services/financial/financialNormalizationService.js";
import { validateNormalizedFinancialData } from "../src/schemas/normalizedFinancialSchemas.js";
import { getFinancialData, clearFinancialCache } from "../src/services/financialDataService.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";
import { hasCompleteFinancialData } from "../../frontend/src/utils/financialDataValidation.js";

const BASE_BUNDLE = {
  provider: "Financial Modeling Prep",
  providerSymbol: "PMETA",
  retrievedAt: "2026-11-26T12:00:00.000Z",
  identity: { name: "Period Meta Corp", ticker: "PMETA", providerSymbol: "PMETA", currency: "USD", industry: "Technology Services", sector: "Technology" },
  quote: { price: 100, currency: "USD" }
};

const mkVerifiedMeta = (unit, currency = "USD") => ({
  unit,
  currency: unit === "SHARES" ? null : currency,
  scale: "FULL",
  scaleVerification: "VERIFIED",
  scaleSource: "SYNTHETIC_TEST_FIXTURE",
  currencySource: unit === "SHARES" ? "MISSING" : "STATEMENT_REPORTED"
});

const STMT_INCOME_META = {
  revenue: mkVerifiedMeta("CURRENCY"),
  netIncome: mkVerifiedMeta("CURRENCY"),
  eps: mkVerifiedMeta("CURRENCY_PER_SHARE")
};

const STMT_BALANCE_META = {
  totalAssets: mkVerifiedMeta("CURRENCY"),
  totalLiabilities: mkVerifiedMeta("CURRENCY"),
  cashAndEquivalents: mkVerifiedMeta("CURRENCY")
};

const STMT_CF_META = {
  operatingCashFlow: mkVerifiedMeta("CURRENCY"),
  capitalExpenditures: mkVerifiedMeta("CURRENCY"),
  freeCashFlow: mkVerifiedMeta("CURRENCY")
};

const MKT_META = {
  price: mkVerifiedMeta("CURRENCY_PER_SHARE")
};

const buildIncome = (year, revenue, opts = {}) => ({
  fiscalDate: `${year}-12-31`,
  filingDate: `${year + 1}-02-10`,
  periodType: "FY",
  reportingPeriodStart: `${year}-01-01`,
  reportingPeriodEnd: `${year}-12-31`,
  financialYear: year,
  consolidated: true,
  currency: "USD",
  revenue,
  netIncome: revenue * 0.1,
  eps: 5,
  fieldMetadata: STMT_INCOME_META,
  ...opts
});

const buildBalance = (year, totalAssets, opts = {}) => ({
  fiscalDate: `${year}-12-31`,
  filingDate: `${year + 1}-02-12`,
  periodType: "FY",
  financialYear: year,
  consolidated: true,
  currency: "USD",
  totalAssets,
  totalLiabilities: totalAssets * 0.4,
  cashAndEquivalents: totalAssets * 0.15,
  fieldMetadata: STMT_BALANCE_META,
  ...opts
});

const buildCashFlow = (year, ocf, opts = {}) => ({
  fiscalDate: `${year}-12-31`,
  filingDate: `${year + 1}-02-14`,
  periodType: "FY",
  reportingPeriodStart: `${year}-01-01`,
  reportingPeriodEnd: `${year}-12-31`,
  financialYear: year,
  consolidated: true,
  currency: "USD",
  operatingCashFlow: ocf,
  capitalExpenditures: -20,
  freeCashFlow: ocf - 20,
  fieldMetadata: STMT_CF_META,
  ...opts
});

test("1. Normal aligned annual statements: latestFiscalDate, selectedFiscalDate, and latestFilingDate align", async () => {
  const statements = {
    incomeStatements: [buildIncome(2025, 1200), buildIncome(2024, 1000)],
    balanceSheets: [buildBalance(2025, 2200), buildBalance(2024, 2000)],
    cashFlowStatements: [buildCashFlow(2025, 200), buildCashFlow(2024, 150)]
  };

  const normalized = normalizeFinancialBundle({ ...BASE_BUNDLE, statements });
  validateNormalizedFinancialData(normalized);

  assert.equal(normalized.periods.latestFiscalDate, "2025-12-31");
  assert.equal(normalized.periods.selectedFiscalDate, "2025-12-31");
  assert.equal(normalized.metadata.completeness.selectedFiscalDate, "2025-12-31");

  clearFinancialCache();
  const legacy = await getFinancialData("PMETA", {
    adapter: {
      fetchFinancialBundle: async () => ({
        ...BASE_BUNDLE,
        quote: { price: 100, currency: "USD", fieldMetadata: MKT_META },
        statements
      })
    }
  });

  assert.equal(legacy.periods.fiscalDate, "2025-12-31");
  assert.equal(legacy.periods.latestAvailableFiscalDate, "2025-12-31");
  assert.equal(legacy.periods.latestFilingDate, "2026-02-14");
  assert.equal(legacy.periods.periodType, "Annual");
  assert.equal(legacy.metadata.completeness.selectedFiscalDate, "2025-12-31");
  assert.equal(legacy.financials.revenue, 1200);

  const metrics = calculateFinancialMetrics(legacy);
  assert.equal(metrics.netProfitMargin, 0.1);
  assert.equal(Object.hasOwn(metrics.annual[0], "revenueGrowth"), false);
  clearFinancialCache();
});

test("2. Newest incompatible period with older compatible period selected exposes both dates and excludes incompatible filingDate", async () => {
  const statements = {
    incomeStatements: [
      // Incompatible 2025 (consolidated vs standalone balance) with newer filingDate
      buildIncome(2025, 9999, { consolidated: true, filingDate: "2026-03-01" }),
      buildIncome(2024, 1200, { consolidated: true, filingDate: "2025-02-10" }),
      buildIncome(2023, 1000, { consolidated: true, filingDate: "2024-02-10" })
    ],
    balanceSheets: [
      buildBalance(2025, 8888, { consolidated: false, filingDate: "2026-03-02" }),
      buildBalance(2024, 2200, { consolidated: true, filingDate: "2025-02-12" }),
      buildBalance(2023, 2000, { consolidated: true, filingDate: "2024-02-12" })
    ],
    cashFlowStatements: [
      // Incompatible cash flow for 2024 (unknown consolidation) with newer filingDate must be excluded
      buildCashFlow(2024, 500, { consolidated: null, filingDate: "2025-02-20" })
    ]
  };

  const normalized = normalizeFinancialBundle({ ...BASE_BUNDLE, statements });
  validateNormalizedFinancialData(normalized);

  assert.equal(normalized.periods.latestFiscalDate, "2025-12-31");
  assert.equal(normalized.periods.selectedFiscalDate, "2024-12-31");
  assert.equal(normalized.metadata.completeness.selectedFiscalDate, "2024-12-31");

  clearFinancialCache();
  const legacy = await getFinancialData("PMETA", {
    adapter: {
      fetchFinancialBundle: async () => ({
        ...BASE_BUNDLE,
        quote: { price: 100, currency: "USD", fieldMetadata: MKT_META },
        statements
      })
    }
  });

  assert.equal(legacy.periods.fiscalDate, "2024-12-31");
  assert.equal(legacy.periods.latestAvailableFiscalDate, "2025-12-31");
  assert.equal(legacy.periods.latestFilingDate, "2025-02-12");
  assert.equal(legacy.metadata.completeness.selectedFiscalDate, "2024-12-31");
  assert.equal(legacy.financials.revenue, 1200);
  assert.equal(legacy.financials.annualPeriods[0].fiscalDate, "2024-12-31");
  assert.equal(legacy.financials.annualPeriods.some((p) => p.fiscalDate === "2025-12-31"), false);

  const metrics = calculateFinancialMetrics(legacy);
  assert.equal(metrics.netProfitMargin, 0.1);
  assert.equal(Object.hasOwn(metrics.annual[0], "revenueGrowth"), false);
  clearFinancialCache();
});

test("3. No compatible annual pair: selectedFiscalDate is null/omitted, legacy fiscalDate & latestFilingDate are null", async () => {
  const statements = {
    incomeStatements: [buildIncome(2025, 1200, { consolidated: true, filingDate: "2026-02-10" })],
    balanceSheets: [buildBalance(2025, 2200, { consolidated: false, filingDate: "2026-02-12" })],
    cashFlowStatements: []
  };

  const normalized = normalizeFinancialBundle({ ...BASE_BUNDLE, statements });
  validateNormalizedFinancialData(normalized);

  assert.equal(normalized.periods.latestFiscalDate, "2025-12-31");
  assert.equal(normalized.periods.selectedFiscalDate, null);
  assert.equal(normalized.metadata.completeness.selectedFiscalDate, undefined);
  assert.equal(normalized.metadata.completeness.requiredForAnalysis, false);

  clearFinancialCache();
  const legacy = await getFinancialData("PMETA", {
    adapter: {
      fetchFinancialBundle: async () => ({
        ...BASE_BUNDLE,
        quote: { price: 100, currency: "USD", fieldMetadata: MKT_META },
        statements
      })
    }
  });

  assert.equal(legacy.periods.fiscalDate, null);
  assert.equal(legacy.periods.latestAvailableFiscalDate, "2025-12-31");
  assert.equal(legacy.periods.latestFilingDate, null);
  assert.equal(legacy.metadata.completeness.complete, false);
  assert.equal(legacy.financials.annualPeriods.length, 0);
  clearFinancialCache();
});

test("4. Newer Quarterly/YTD statements alongside older selected Annual period do not leak into legacy latestFilingDate", async () => {
  const statements = {
    incomeStatements: [
      buildIncome(2026, 400, { fiscalDate: "2026-03-31", periodType: "Q1", filingDate: "2026-05-01" }),
      buildIncome(2025, 900, { fiscalDate: "2025-09-30", periodType: "YTD", filingDate: "2025-11-01" }),
      buildIncome(2024, 1200, { filingDate: "2025-02-10" })
    ],
    balanceSheets: [
      buildBalance(2026, 2500, { fiscalDate: "2026-03-31", periodType: "Q1", filingDate: "2026-05-02" }),
      buildBalance(2024, 2200, { filingDate: "2025-02-12" })
    ],
    cashFlowStatements: []
  };

  clearFinancialCache();
  const legacy = await getFinancialData("PMETA", {
    adapter: {
      fetchFinancialBundle: async () => ({
        ...BASE_BUNDLE,
        quote: { price: 100, currency: "USD", fieldMetadata: MKT_META },
        statements
      })
    }
  });

  assert.equal(legacy.periods.fiscalDate, "2024-12-31");
  assert.equal(legacy.periods.latestAvailableFiscalDate, "2024-12-31");
  assert.equal(legacy.periods.latestFilingDate, "2025-02-12");
  assert.equal(legacy.periods.periodType, "Annual");
  clearFinancialCache();
});

test("5. Missing filing date on one selected statement uses the other selected statement's valid filing date", async () => {
  const statements = {
    incomeStatements: [buildIncome(2025, 1200, { filingDate: null })],
    balanceSheets: [buildBalance(2025, 2200, { filingDate: "2026-01-20" })],
    cashFlowStatements: []
  };

  clearFinancialCache();
  const legacy = await getFinancialData("PMETA", {
    adapter: {
      fetchFinancialBundle: async () => ({
        ...BASE_BUNDLE,
        quote: { price: 100, currency: "USD", fieldMetadata: MKT_META },
        statements
      })
    }
  });

  assert.equal(legacy.periods.latestFilingDate, "2026-01-20");
  clearFinancialCache();
});

test("6. Missing filing dates on both selected statements returns null even if older/incompatible statements have filing dates", async () => {
  const statements = {
    incomeStatements: [
      buildIncome(2025, 1200, { filingDate: null }),
      buildIncome(2024, 1000, { filingDate: "2025-02-10" })
    ],
    balanceSheets: [
      buildBalance(2025, 2200, { filingDate: null }),
      buildBalance(2024, 2000, { filingDate: "2025-02-12" })
    ],
    cashFlowStatements: [
      buildCashFlow(2025, 200, { consolidated: null, filingDate: "2026-02-25" })
    ]
  };

  clearFinancialCache();
  const legacy = await getFinancialData("PMETA", {
    adapter: {
      fetchFinancialBundle: async () => ({
        ...BASE_BUNDLE,
        quote: { price: 100, currency: "USD", fieldMetadata: MKT_META },
        statements
      })
    }
  });

  assert.equal(legacy.periods.fiscalDate, "2025-12-31");
  assert.equal(legacy.periods.latestFilingDate, null);
  clearFinancialCache();
});

test("7. Legacy API response backward compatibility and frontend completeness validation remain intact", async () => {
  const statements = {
    incomeStatements: [
      buildIncome(2025, 9999, { consolidated: true }),
      buildIncome(2024, 1200, { consolidated: true })
    ],
    balanceSheets: [
      buildBalance(2025, 8888, { consolidated: false }),
      buildBalance(2024, 2200, { consolidated: true })
    ],
    cashFlowStatements: []
  };

  clearFinancialCache();
  const legacy = await getFinancialData("PMETA", {
    adapter: {
      fetchFinancialBundle: async () => ({
        ...BASE_BUNDLE,
        quote: { price: 100, currency: "USD", fieldMetadata: MKT_META },
        statements
      })
    }
  });

  assert.equal(typeof legacy.periods.fiscalDate, "string");
  assert.equal(typeof legacy.periods.latestAvailableFiscalDate, "string");
  assert.equal(typeof legacy.periods.latestFilingDate, "string");
  assert.equal(legacy.periods.periodType, "Annual");
  assert.equal(hasCompleteFinancialData(legacy, "PMETA"), true);
  clearFinancialCache();
});

test("8. Selected-date metadata consistency between normalized and legacy representations", async () => {
  const statements = {
    incomeStatements: [
      buildIncome(2025, 9999, { consolidated: true }),
      buildIncome(2024, 1200, { consolidated: true })
    ],
    balanceSheets: [
      buildBalance(2025, 8888, { consolidated: false }),
      buildBalance(2024, 2200, { consolidated: true })
    ],
    cashFlowStatements: []
  };

  const normalized = normalizeFinancialBundle({ ...BASE_BUNDLE, statements });
  clearFinancialCache();
  const legacy = await getFinancialData("PMETA", {
    adapter: {
      fetchFinancialBundle: async () => ({
        ...BASE_BUNDLE,
        quote: { price: 100, currency: "USD", fieldMetadata: MKT_META },
        statements
      })
    }
  });

  assert.equal(normalized.periods.selectedFiscalDate, normalized.metadata.completeness.selectedFiscalDate);
  assert.equal(normalized.periods.selectedFiscalDate, legacy.periods.fiscalDate);
  assert.equal(legacy.periods.fiscalDate, legacy.metadata.completeness.selectedFiscalDate);
  assert.equal(legacy.periods.fiscalDate, legacy.financials.annualPeriods[0].fiscalDate);
  assert.equal(normalized.periods.latestFiscalDate, legacy.periods.latestAvailableFiscalDate);
  assert.notEqual(legacy.periods.fiscalDate, legacy.periods.latestAvailableFiscalDate);
  clearFinancialCache();
});
