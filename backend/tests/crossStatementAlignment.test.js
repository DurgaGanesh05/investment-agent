/**
 * Phase 1 — Cross-Statement Period Alignment Tests
 */

import test from "node:test";
import assert from "node:assert/strict";

import { env } from "../src/config/env.js";
import { normalizeFinancialBundle } from "../src/services/financial/financialNormalizationService.js";
import { validateNormalizedFinancialData } from "../src/schemas/normalizedFinancialSchemas.js";
import {
  getFinancialData,
  assessFinancialDataCompleteness,
  assertCompleteFinancialData,
  clearFinancialCache
} from "../src/services/financialDataService.js";
import {
  areConsecutiveAnnualFiscalDates,
  calculateFinancialMetrics
} from "../src/services/financialMetricsService.js";
import { evaluateMandatoryStatementAlignment } from "../src/services/financial/financialCompletenessValidator.js";

const BASE_BUNDLE = {
  provider: "Financial Modeling Prep",
  providerSymbol: "ALN",
  retrievedAt: "2026-11-26T12:00:00.000Z",
  identity: { name: "Aligned Corp", ticker: "ALN", providerSymbol: "ALN", currency: "USD", industry: "Technology Services", sector: "Technology" },
  quote: { price: 100, currency: "USD" }
};

const mkVerifiedMeta = (unit, currency = "USD") => ({
  unit,
  currency: unit === "SHARES" ? null : currency,
  scale: "FULL",
  scaleVerification: "VERIFIED",
  scaleSource: "SYNTHETIC_TEST_FIXTURE",
  currencySource: unit === "SHARES" ? "MISSING" : "EXPLICIT"
});

const VERIFIED_MKT_META = {
  price: mkVerifiedMeta("CURRENCY_PER_SHARE")
};

const VERIFIED_STMT_META = {
  revenue: mkVerifiedMeta("CURRENCY"),
  netIncome: mkVerifiedMeta("CURRENCY"),
  eps: mkVerifiedMeta("CURRENCY_PER_SHARE"),
  totalAssets: mkVerifiedMeta("CURRENCY"),
  totalLiabilities: mkVerifiedMeta("CURRENCY"),
  cashAndEquivalents: mkVerifiedMeta("CURRENCY")
};

test("1. Matching Annual income and balance with compatible currency and explicit matching consolidation -> VERIFIED_COMPATIBLE", () => {
  const normalized = normalizeFinancialBundle({
    ...BASE_BUNDLE,
    statements: {
      incomeStatements: [
        {
          fiscalDate: "2025-12-31",
          periodType: "FY",
          reportingPeriodStart: "2025-01-01",
          reportingPeriodEnd: "2025-12-31",
          financialYear: 2025,
          consolidated: true,
          currency: "USD",
          revenue: 1000,
          netIncome: 100,
          eps: 5
        }
      ],
      balanceSheets: [
        {
          fiscalDate: "2025-12-31",
          periodType: "FY",
          financialYear: 2025,
          consolidated: true,
          currency: "USD",
          totalAssets: 2000,
          totalLiabilities: 800,
          cashAndEquivalents: 300
        }
      ],
      cashFlowStatements: [
        {
          fiscalDate: "2025-12-31",
          periodType: "FY",
          reportingPeriodStart: "2025-01-01",
          reportingPeriodEnd: "2025-12-31",
          financialYear: 2025,
          consolidated: true,
          currency: "USD",
          operatingCashFlow: 150,
          capitalExpenditures: -30,
          freeCashFlow: 120
        }
      ]
    }
  });

  validateNormalizedFinancialData(normalized);
  assert.equal(normalized.metadata.completeness.requiredForAnalysis, true);
  assert.equal(normalized.metadata.completeness.consolidationCompatibility, "VERIFIED_COMPATIBLE");
  assert.equal(normalized.metadata.completeness.missingRequiredFields.length, 0);
  assert.equal(
    normalized.metadata.completeness.calculationGaps.some((g) => g.startsWith("crossStatementAlignment")),
    false
  );
});

test("2. Different income and balance fiscalDates fail mandatory completeness as INCOMPLETE", () => {
  const normalized = normalizeFinancialBundle({
    ...BASE_BUNDLE,
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", revenue: 1000, netIncome: 100, eps: 5 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-09-30", periodType: "FY", consolidated: true, currency: "USD", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ],
      cashFlowStatements: []
    }
  });

  assert.equal(normalized.metadata.completeness.status, "INCOMPLETE");
  assert.equal(normalized.metadata.completeness.requiredForAnalysis, false);
  assert.ok(normalized.metadata.completeness.missingRequiredFields.includes("statements.crossStatementAlignment.fiscalDate"));
  assert.ok(normalized.metadata.completeness.calculationGaps.some((g) => g.includes("crossStatementAlignment (income 2025-12-31 vs balance 2025-09-30)")));
});

test("3. Income and balance currency mismatch fails mandatory completeness as INCOMPLETE", () => {
  const normalized = normalizeFinancialBundle({
    ...BASE_BUNDLE,
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", revenue: 1000, netIncome: 100, eps: 5 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "EUR", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ],
      cashFlowStatements: []
    }
  });

  assert.equal(normalized.metadata.completeness.status, "INCOMPLETE");
  assert.equal(normalized.metadata.completeness.requiredForAnalysis, false);
  assert.ok(normalized.metadata.completeness.missingRequiredFields.includes("statements.crossStatementAlignment.currency"));
  assert.ok(normalized.metadata.completeness.calculationGaps.some((g) => g.includes("currency mismatch: income USD vs balance EUR")));
});

test("4. Missing currency on one mandatory statement fails mandatory completeness as INCOMPLETE", () => {
  const normalized = normalizeFinancialBundle({
    ...BASE_BUNDLE,
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", revenue: 1000, netIncome: 100, eps: 5 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: null, totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ],
      cashFlowStatements: []
    }
  });

  assert.equal(normalized.metadata.completeness.status, "INCOMPLETE");
  assert.equal(normalized.metadata.completeness.requiredForAnalysis, false);
  assert.ok(normalized.metadata.completeness.missingRequiredFields.includes("statements.crossStatementAlignment.currency"));
});

test("5. Different financialYears when both are supplied fail mandatory completeness as INCOMPLETE", () => {
  const normalized = normalizeFinancialBundle({
    ...BASE_BUNDLE,
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", financialYear: 2025, consolidated: true, currency: "USD", revenue: 1000, netIncome: 100, eps: 5 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", financialYear: 2024, consolidated: true, currency: "USD", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ],
      cashFlowStatements: []
    }
  });

  assert.equal(normalized.metadata.completeness.status, "INCOMPLETE");
  assert.equal(normalized.metadata.completeness.requiredForAnalysis, false);
  assert.ok(normalized.metadata.completeness.missingRequiredFields.includes("statements.crossStatementAlignment.financialYear"));
  assert.ok(normalized.metadata.completeness.calculationGaps.some((g) => g.includes("financialYear mismatch: income 2025 vs balance 2024")));
});

test("6. Matching fiscal dates with conflicting consolidation status (consolidated vs standalone) fails as INCOMPLETE", () => {
  const normalized = normalizeFinancialBundle({
    ...BASE_BUNDLE,
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", revenue: 1000, netIncome: 100, eps: 5 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: false, currency: "USD", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ],
      cashFlowStatements: []
    }
  });

  assert.equal(normalized.metadata.completeness.status, "INCOMPLETE");
  assert.equal(normalized.metadata.completeness.requiredForAnalysis, false);
  assert.equal(normalized.metadata.completeness.consolidationCompatibility, "INCOMPATIBLE");
  assert.ok(normalized.metadata.completeness.missingRequiredFields.includes("statements.crossStatementAlignment.consolidated"));
  assert.ok(normalized.metadata.completeness.calculationGaps.some((g) => g.includes("consolidation mismatch")));
});

test("7. Unknown consolidation status (null) is represented as UNVERIFIED_UNKNOWN and never claimed verified compatible", () => {
  const normalized = normalizeFinancialBundle({
    ...BASE_BUNDLE,
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: null, currency: "USD", revenue: 1000, netIncome: 100, eps: 5 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: null, currency: "USD", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ],
      cashFlowStatements: []
    }
  });

  assert.equal(normalized.metadata.completeness.consolidationCompatibility, "UNVERIFIED_UNKNOWN");
  assert.notEqual(normalized.metadata.completeness.status, "COMPLETE");
  assert.ok(normalized.metadata.completeness.missingOptionalFields.includes("statements.crossStatementAlignment.consolidated"));
});

test("8. Matching income/balance with missing cash flow keeps core analysis available", () => {
  const normalized = normalizeFinancialBundle({
    ...BASE_BUNDLE,
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", revenue: 1000, netIncome: 100, eps: 5 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ],
      cashFlowStatements: []
    }
  });

  assert.equal(normalized.metadata.completeness.requiredForAnalysis, true);
  assert.ok(normalized.metadata.completeness.missingOptionalFields.includes("statements.cashFlowStatements[0]"));
});

test("9 & 10 & 11. Cash-flow fiscalDate, currency, and consolidation mismatches keep core analysis available while marking cash-flow metrics unavailable", () => {
  // 9. Cash-flow fiscalDate mismatch
  const cfDateMismatch = normalizeFinancialBundle({
    ...BASE_BUNDLE,
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", revenue: 1000, netIncome: 100, eps: 5 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ],
      cashFlowStatements: [
        { fiscalDate: "2024-12-31", periodType: "FY", consolidated: true, currency: "USD", operatingCashFlow: 150, capitalExpenditures: -20, freeCashFlow: 130 }
      ]
    }
  });
  assert.equal(cfDateMismatch.metadata.completeness.requiredForAnalysis, true);
  assert.ok(cfDateMismatch.metadata.completeness.calculationGaps.some((g) => g.includes("cashFlowAlignment (fiscalDate mismatch")));
  assert.equal(cfDateMismatch.metadata.completeness.calculationGaps.some((g) => g.includes("freeCashFlowConversion")), false);

  // 10. Cash-flow currency mismatch
  const cfCurrencyMismatch = normalizeFinancialBundle({
    ...BASE_BUNDLE,
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", revenue: 1000, netIncome: 100, eps: 5 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ],
      cashFlowStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "INR", operatingCashFlow: 150, capitalExpenditures: -20, freeCashFlow: 130 }
      ]
    }
  });
  assert.equal(cfCurrencyMismatch.metadata.completeness.requiredForAnalysis, true);
  assert.ok(cfCurrencyMismatch.metadata.completeness.calculationGaps.some((g) => g.includes("cashFlowAlignment (currency mismatch: cashFlow INR vs statement USD)")));

  // 11a. Cash-flow consolidation mismatch
  const cfConsMismatch = normalizeFinancialBundle({
    ...BASE_BUNDLE,
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", revenue: 1000, netIncome: 100, eps: 5 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ],
      cashFlowStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: false, currency: "USD", operatingCashFlow: 150, capitalExpenditures: -20, freeCashFlow: 130 }
      ]
    }
  });
  assert.equal(cfConsMismatch.metadata.completeness.requiredForAnalysis, true);
  assert.ok(cfConsMismatch.metadata.completeness.calculationGaps.some((g) => g.includes("cashFlowAlignment (consolidation mismatch)")));

  // 11b. Unknown cash-flow consolidation keeps core analysis available and marks cash-flow consolidated unverified
  const cfConsUnknown = normalizeFinancialBundle({
    ...BASE_BUNDLE,
    statements: {
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", revenue: 1000, netIncome: 100, eps: 5 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ],
      cashFlowStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: null, currency: "USD", operatingCashFlow: 150, capitalExpenditures: -20, freeCashFlow: 130 }
      ]
    }
  });
  assert.equal(cfConsUnknown.metadata.completeness.requiredForAnalysis, true);
  assert.ok(cfConsUnknown.metadata.completeness.missingOptionalFields.includes("statements.cashFlowStatements[0].consolidated"));
});

test("12 & 13. Historical annual periods calculate YoY growth only for compatible consecutive Annual periods", () => {
  const compatibleMetrics = calculateFinancialMetrics({
    company: { currency: "USD" },
    market: { price: 100, currency: "USD", fieldMetadata: VERIFIED_MKT_META },
    financials: {
      revenue: 1200,
      netIncome: 120,
      eps: 6,
      totalAssets: 2200,
      totalLiabilities: 900,
      cashAndEquivalents: 350,
      fieldMetadata: VERIFIED_STMT_META,
      annualPeriods: [
        { fiscalDate: "2025-12-31", periodType: "Annual", currency: "USD", alignmentVerificationStatus: "VERIFIED", consolidated: true, fieldMetadata: VERIFIED_STMT_META, revenue: 1200, netIncome: 120, eps: 6, totalAssets: 2200, totalLiabilities: 900, cashAndEquivalents: 350 },
        { fiscalDate: "2024-12-31", periodType: "Annual", currency: "USD", alignmentVerificationStatus: "VERIFIED", consolidated: true, fieldMetadata: VERIFIED_STMT_META, revenue: 1000, netIncome: 100, eps: 5, totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ]
    }
  });
  assert.equal(Object.hasOwn(compatibleMetrics.annual[0], "revenueGrowth"), false);
  assert.deepEqual(compatibleMetrics.calculationGaps, []);

  // Non-consecutive years (2025 vs 2023)
  const nonConsecutive = calculateFinancialMetrics({
    company: { currency: "USD" },
    market: { price: 100, currency: "USD" },
    financials: {
      revenue: 1200,
      netIncome: 120,
      eps: 6,
      totalAssets: 2200,
      totalLiabilities: 900,
      cashAndEquivalents: 350,
      annualPeriods: [
        { fiscalDate: "2025-12-31", periodType: "Annual", currency: "USD", revenue: 1200, netIncome: 120, eps: 6, totalAssets: 2200, totalLiabilities: 900, cashAndEquivalents: 350 },
        { fiscalDate: "2023-12-31", periodType: "Annual", currency: "USD", revenue: 1000, netIncome: 100, eps: 5, totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ]
    }
  });
  assert.equal(Object.hasOwn(nonConsecutive.annual[0], "revenueGrowth"), false);

  // Incompatible currency across historical periods
  const currencyMismatch = calculateFinancialMetrics({
    company: { currency: "USD" },
    market: { price: 100, currency: "USD" },
    financials: {
      revenue: 1200,
      netIncome: 120,
      eps: 6,
      totalAssets: 2200,
      totalLiabilities: 900,
      cashAndEquivalents: 350,
      annualPeriods: [
        { fiscalDate: "2025-12-31", periodType: "Annual", currency: "USD", revenue: 1200, netIncome: 120, eps: 6, totalAssets: 2200, totalLiabilities: 900, cashAndEquivalents: 350 },
        { fiscalDate: "2024-12-31", periodType: "Annual", currency: "EUR", revenue: 1000, netIncome: 100, eps: 5, totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
      ]
    }
  });
  assert.equal(Object.hasOwn(currencyMismatch.annual[0], "revenueGrowth"), false);
});

test("14. Legacy financial view does not combine incompatible statements or report them as complete, and excludes Quarterly/YTD/Unknown", async () => {
  clearFinancialCache();

  const incompatibleAdapter = {
    async fetchFinancialBundle(symbol) {
      return {
        provider: "Financial Modeling Prep",
        providerSymbol: symbol,
        retrievedAt: "2026-11-26T12:00:00.000Z",
        identity: { name: "Mismatch Corp", ticker: symbol, providerSymbol: symbol, currency: "USD" },
        quote: { price: 100, currency: "USD" },
        statements: {
          incomeStatements: [
            { fiscalDate: "2026-03-31", periodType: "Q1", currency: "USD", revenue: 9999, netIncome: 999, eps: 9.9 },
            { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", revenue: 1000, netIncome: 100, eps: 5 }
          ],
          balanceSheets: [
            { fiscalDate: "2025-12-31", periodType: "FY", consolidated: false, currency: "USD", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
          ],
          cashFlowStatements: [
            { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "INR", operatingCashFlow: 150, capitalExpenditures: -20, freeCashFlow: 130 }
          ]
        }
      };
    }
  };

  const legacy = await getFinancialData("MISCON", { adapter: incompatibleAdapter });
  assert.equal(legacy.financials.annualPeriods.length, 0);
  assert.equal(legacy.financials.revenue, null);
  assert.equal(legacy.financials.totalAssets, null);
  assert.equal(legacy.metadata.completeness.status, "INCOMPLETE");
  assert.equal(legacy.metadata.completeness.complete, false);
  assert.equal(legacy.metadata.completeness.consolidationCompatibility, "INCOMPATIBLE");
  assert.equal(assessFinancialDataCompleteness(legacy).complete, false);
  clearFinancialCache();
});

test("15. Cash-flow missing currency, missing/mismatched reporting-period boundaries, and unknown consolidation exclude cash-flow values from legacy view without blocking core analysis", async () => {
  const mkAdapter = (cfOverrides, incOverrides = {}) => ({
    async fetchFinancialBundle(symbol) {
      return {
        provider: "Financial Modeling Prep",
        providerSymbol: symbol,
        retrievedAt: "2026-11-26T12:00:00.000Z",
        identity: { name: "CashFlow Edge Corp", ticker: symbol, providerSymbol: symbol, currency: "USD", industry: "Technology Services", sector: "Technology" },
        quote: { price: 100, currency: "USD" },
        statements: {
          incomeStatements: [
            {
              fiscalDate: "2025-12-31",
              periodType: "FY",
              reportingPeriodStart: "2025-01-01",
              reportingPeriodEnd: "2025-12-31",
              financialYear: 2025,
              consolidated: true,
              currency: "USD",
              revenue: 1000,
              netIncome: 100,
              eps: 5,
              ...incOverrides
            }
          ],
          balanceSheets: [
            {
              fiscalDate: "2025-12-31",
              periodType: "FY",
              financialYear: 2025,
              consolidated: true,
              currency: "USD",
              totalAssets: 2000,
              totalLiabilities: 800,
              cashAndEquivalents: 300
            }
          ],
          cashFlowStatements: [
            {
              fiscalDate: "2025-12-31",
              periodType: "FY",
              reportingPeriodStart: "2025-01-01",
              reportingPeriodEnd: "2025-12-31",
              financialYear: 2025,
              consolidated: true,
              currency: "USD",
              operatingCashFlow: 150,
              capitalExpenditures: -20,
              freeCashFlow: 130,
              ...cfOverrides
            }
          ]
        }
      };
    }
  });

  // 1. Missing cash-flow currency
  clearFinancialCache();
  const missingCfCurrency = await getFinancialData("CF1", { adapter: mkAdapter({ currency: null }) });
  assert.equal(missingCfCurrency.metadata.completeness.coreAnalysisAvailable, true);
  assert.equal(missingCfCurrency.financials.operatingCashFlow, null);
  assert.equal(missingCfCurrency.financials.freeCashFlow, null);
  assert.ok(missingCfCurrency.metadata.completeness.calculationGaps.some((g) => g.includes("missing cashFlow currency")));

  // 2. Missing reporting-period boundaries on income/cash-flow -> alignmentVerificationStatus UNVERIFIED, status PARTIAL
  clearFinancialCache();
  const missingBoundaries = await getFinancialData("CF2", {
    adapter: mkAdapter({ reportingPeriodStart: null, reportingPeriodEnd: null }, { reportingPeriodStart: null, reportingPeriodEnd: null })
  });
  assert.equal(missingBoundaries.metadata.completeness.coreAnalysisAvailable, true);
  assert.equal(missingBoundaries.metadata.completeness.alignmentVerificationStatus, "UNVERIFIED");
  assert.equal(missingBoundaries.metadata.completeness.status, "PARTIAL");
  assert.ok(missingBoundaries.metadata.completeness.missingOptionalFields.includes("statements.cashFlowStatements[0].reportingPeriod"));

  // 3. Mismatched income/cash-flow reporting-period boundaries -> cash-flow excluded from legacy view
  clearFinancialCache();
  const mismatchedBoundaries = await getFinancialData("CF3", {
    adapter: mkAdapter({ reportingPeriodStart: "2025-04-01" })
  });
  assert.equal(mismatchedBoundaries.metadata.completeness.coreAnalysisAvailable, true);
  assert.equal(mismatchedBoundaries.financials.operatingCashFlow, null);
  assert.ok(mismatchedBoundaries.metadata.completeness.calculationGaps.some((g) => g.includes("reportingPeriodStart mismatch")));

  // 4. Cash-flow consolidation unknown while income & balance are known -> cash-flow excluded from legacy view, core analysis intact
  clearFinancialCache();
  const unknownCfCons = await getFinancialData("CF4", {
    adapter: mkAdapter({ consolidated: null })
  });
  assert.equal(unknownCfCons.metadata.completeness.coreAnalysisAvailable, true);
  assert.equal(unknownCfCons.metadata.completeness.consolidationCompatibility, "VERIFIED_COMPATIBLE");
  assert.equal(unknownCfCons.financials.operatingCashFlow, null);
  assert.equal(unknownCfCons.financials.freeCashFlow, null);
  assert.ok(unknownCfCons.metadata.completeness.missingOptionalFields.includes("statements.cashFlowStatements[0].consolidated"));

  // 12. Fully verified compatible Annual alignment + cash flow -> VERIFIED, coreAnalysisAvailable, cash-flow preserved
  clearFinancialCache();
  const fullyVerified = await getFinancialData("CF5", { adapter: mkAdapter({}) });
  assert.equal(fullyVerified.metadata.completeness.coreAnalysisAvailable, true);
  assert.equal(fullyVerified.metadata.completeness.alignmentVerificationStatus, "VERIFIED");
  assert.equal(fullyVerified.metadata.completeness.consolidationCompatibility, "VERIFIED_COMPATIBLE");
  assert.equal(fullyVerified.financials.operatingCashFlow, 150);
  assert.equal(fullyVerified.financials.freeCashFlow, 130);
  clearFinancialCache();
});

test("16. Legacy view with unknown income/balance consolidation reports PARTIAL + UNVERIFIED while preserving coreAnalysisAvailable", async () => {
  clearFinancialCache();
  const unknownAdapter = {
    async fetchFinancialBundle(symbol) {
      return {
        provider: "Financial Modeling Prep",
        providerSymbol: symbol,
        retrievedAt: "2026-11-26T12:00:00.000Z",
        identity: { name: "Unknown Cons Corp", ticker: symbol, providerSymbol: symbol, currency: "USD", industry: "Technology Services", sector: "Technology" },
        quote: { price: 100, currency: "USD" },
        statements: {
          incomeStatements: [
            { fiscalDate: "2025-12-31", periodType: "FY", consolidated: null, currency: "USD", revenue: 1000, netIncome: 100, eps: 5 }
          ],
          balanceSheets: [
            { fiscalDate: "2025-12-31", periodType: "FY", consolidated: null, currency: "USD", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
          ],
          cashFlowStatements: []
        }
      };
    }
  };

  const legacy = await getFinancialData("UNKCON", { adapter: unknownAdapter });
  const assessed = assessFinancialDataCompleteness(legacy);
  assert.equal(assessed.coreAnalysisAvailable, true);
  assert.equal(assessed.complete, true);
  assert.equal(assessed.status, "PARTIAL");
  assert.equal(assessed.consolidationCompatibility, "UNVERIFIED_UNKNOWN");
  assert.equal(assessed.alignmentVerificationStatus, "UNVERIFIED");
  assert.equal(assessed.historicalGrowthAvailable, false);
  clearFinancialCache();
});

test("17. Historical growth requires known matching consolidation on both periods (blocks missing, partial-missing, and conflicting)", () => {
  const mkMetricsInput = (cons1, cons2) =>
    calculateFinancialMetrics({
      company: { currency: "USD" },
      market: { price: 100, currency: "USD", fieldMetadata: VERIFIED_MKT_META },
      financials: {
        revenue: 1200,
        netIncome: 120,
        eps: 6,
        totalAssets: 2200,
        totalLiabilities: 900,
        cashAndEquivalents: 350,
        fieldMetadata: VERIFIED_STMT_META,
        annualPeriods: [
          { fiscalDate: "2025-12-31", periodType: "Annual", currency: "USD", alignmentVerificationStatus: "VERIFIED", consolidated: cons1, fieldMetadata: VERIFIED_STMT_META, revenue: 1200, netIncome: 120, eps: 6, totalAssets: 2200, totalLiabilities: 900, cashAndEquivalents: 350 },
          { fiscalDate: "2024-12-31", periodType: "Annual", currency: "USD", alignmentVerificationStatus: "VERIFIED", consolidated: cons2, fieldMetadata: VERIFIED_STMT_META, revenue: 1000, netIncome: 100, eps: 5, totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
        ]
      }
    });

  // Both missing -> workingCapital/currentRatio still require verified scale/currency metadata (or compute with UNKNOWN reportingBasis if present); retired growth absent
  const bothMissing = mkMetricsInput(null, null);
  assert.equal(bothMissing.metricMetadata.annual[0].currentRatio.reportingBasis, "UNKNOWN");
  assert.equal(Object.hasOwn(bothMissing.annual[0], "revenueGrowth"), false);

  // Only one known -> blocked
  const oneMissing = mkMetricsInput(true, null);
  assert.equal(Object.hasOwn(oneMissing.annual[0], "revenueGrowth"), false);

  // Conflicting -> blocked
  const conflicting = mkMetricsInput(true, false);
  assert.equal(Object.hasOwn(conflicting.annual[0], "revenueGrowth"), false);

  // Explicitly matching (false/false and true/true) -> active metrics compute cleanly
  const matchingFalse = mkMetricsInput(false, false);
  assert.equal(matchingFalse.annual[0].netProfitMargin, 0.1);
  assert.equal(Object.hasOwn(matchingFalse.annual[0], "revenueGrowth"), false);
  assert.deepEqual(matchingFalse.calculationGaps, []);
});

test("18. End-to-end legacy annualPeriods alignment verification controls historicalGrowthAvailable and historical growth without blocking current metrics", async () => {
  const mkHistoricalAdapter = (inc2025Overrides = {}, bal2025Overrides = {}, inc2024Overrides = {}, bal2024Overrides = {}) => ({
    async fetchFinancialBundle(symbol) {
      return {
        provider: "Financial Modeling Prep",
        providerSymbol: symbol,
        retrievedAt: "2026-11-26T12:00:00.000Z",
        identity: { name: "Hist Align Corp", ticker: symbol, providerSymbol: symbol, currency: "USD", industry: "Technology Services", sector: "Technology" },
        quote: { price: 100, currency: "USD", fieldMetadata: VERIFIED_MKT_META },
        statements: {
          incomeStatements: [
            {
              fiscalDate: "2025-12-31",
              periodType: "FY",
              reportingPeriodStart: "2025-01-01",
              reportingPeriodEnd: "2025-12-31",
              financialYear: 2025,
              consolidated: true,
              currency: "USD",
              fieldMetadata: VERIFIED_STMT_META,
              revenue: 1200,
              netIncome: 120,
              eps: 5,
              ...inc2025Overrides
            },
            {
              fiscalDate: "2024-12-31",
              periodType: "FY",
              reportingPeriodStart: "2024-01-01",
              reportingPeriodEnd: "2024-12-31",
              financialYear: 2024,
              consolidated: true,
              currency: "USD",
              fieldMetadata: VERIFIED_STMT_META,
              revenue: 1000,
              netIncome: 100,
              eps: 4,
              ...inc2024Overrides
            }
          ],
          balanceSheets: [
            {
              fiscalDate: "2025-12-31",
              periodType: "FY",
              financialYear: 2025,
              consolidated: true,
              currency: "USD",
              fieldMetadata: VERIFIED_STMT_META,
              totalAssets: 2200,
              totalLiabilities: 900,
              cashAndEquivalents: 350,
              ...bal2025Overrides
            },
            {
              fiscalDate: "2024-12-31",
              periodType: "FY",
              financialYear: 2024,
              consolidated: true,
              currency: "USD",
              fieldMetadata: VERIFIED_STMT_META,
              totalAssets: 2000,
              totalLiabilities: 800,
              cashAndEquivalents: 300,
              ...bal2024Overrides
            }
          ],
          cashFlowStatements: []
        }
      };
    }
  });

  // 1. Both consecutive annual periods fully verified -> historicalGrowthAvailable true, growth calculated
  clearFinancialCache();
  const verified = await getFinancialData("HIST1", { adapter: mkHistoricalAdapter() });
  assert.equal(verified.financials.annualPeriods[0].alignmentVerificationStatus, "VERIFIED");
  assert.equal(verified.financials.annualPeriods[1].alignmentVerificationStatus, "VERIFIED");
  assert.equal(verified.metadata.completeness.coreAnalysisAvailable, true);
  assert.equal(verified.metadata.completeness.alignmentVerificationStatus, "VERIFIED");
  assert.equal(verified.metadata.completeness.historicalGrowthAvailable, true);
  const verifiedMetrics = calculateFinancialMetrics(verified);
  assert.equal(Object.hasOwn(verifiedMetrics.annual[0], "revenueGrowth"), false);
  assert.equal(verifiedMetrics.current.peRatio, 20);

  // 2. Missing reporting boundaries in previous period -> historicalGrowthAvailable false, current metrics intact
  clearFinancialCache();
  const missingPrevBoundaries = await getFinancialData("HIST2", {
    adapter: mkHistoricalAdapter({}, {}, { reportingPeriodStart: null, reportingPeriodEnd: null }, {})
  });
  assert.equal(missingPrevBoundaries.financials.annualPeriods[0].alignmentVerificationStatus, "VERIFIED");
  assert.equal(missingPrevBoundaries.financials.annualPeriods[1].alignmentVerificationStatus, "UNVERIFIED");
  assert.equal(missingPrevBoundaries.metadata.completeness.coreAnalysisAvailable, true);
  assert.equal(missingPrevBoundaries.metadata.completeness.historicalGrowthAvailable, false);
  const missingPrevBoundariesMetrics = calculateFinancialMetrics(missingPrevBoundaries);
  assert.equal(Object.hasOwn(missingPrevBoundariesMetrics.annual[0], "revenueGrowth"), false);
  assert.equal(missingPrevBoundariesMetrics.current.peRatio, 20);
  assert.equal(missingPrevBoundariesMetrics.current.netProfitMargin, 0.1);

  // 3. Missing financialYear in current period -> historicalGrowthAvailable false, current metrics intact
  clearFinancialCache();
  const missingYear = await getFinancialData("HIST3", {
    adapter: mkHistoricalAdapter({ financialYear: null }, {}, {}, {})
  });
  assert.equal(missingYear.metadata.completeness.coreAnalysisAvailable, true);
  assert.equal(missingYear.metadata.completeness.alignmentVerificationStatus, "UNVERIFIED");
  assert.equal(missingYear.metadata.completeness.historicalGrowthAvailable, false);
  const missingYearMetrics = calculateFinancialMetrics(missingYear);
  assert.equal(Object.hasOwn(missingYearMetrics.annual[0], "revenueGrowth"), false);
  assert.equal(missingYearMetrics.current.peRatio, 20);

  // 4. Unknown consolidation in previous period -> historicalGrowthAvailable false, current metrics intact
  clearFinancialCache();
  const unknownPrevCons = await getFinancialData("HIST4", {
    adapter: mkHistoricalAdapter({}, {}, { consolidated: null }, { consolidated: null })
  });
  assert.equal(unknownPrevCons.metadata.completeness.coreAnalysisAvailable, true);
  assert.equal(unknownPrevCons.metadata.completeness.historicalGrowthAvailable, false);
  const unknownPrevConsMetrics = calculateFinancialMetrics(unknownPrevCons);
  assert.equal(Object.hasOwn(unknownPrevConsMetrics.annual[0], "revenueGrowth"), false);
  assert.equal(unknownPrevConsMetrics.current.peRatio, 20);

  // 5. Conflicting consolidation bases between 2025 (true) and 2024 (false) -> historicalGrowthAvailable false
  clearFinancialCache();
  const conflictingCons = await getFinancialData("HIST5", {
    adapter: mkHistoricalAdapter({}, {}, { consolidated: false }, { consolidated: false })
  });
  assert.equal(conflictingCons.metadata.completeness.coreAnalysisAvailable, true);
  assert.equal(conflictingCons.metadata.completeness.historicalGrowthAvailable, false);
  const conflictingConsMetrics = calculateFinancialMetrics(conflictingCons);
  assert.equal(Object.hasOwn(conflictingConsMetrics.annual[0], "revenueGrowth"), false);
  assert.equal(conflictingConsMetrics.current.peRatio, 20);
  clearFinancialCache();
});

test("19. Consolidated-first statement selection, standalone fallback, mixed-basis rejection, unknown-basis preservation, and cash-flow basis matching", async () => {
  const mkAdapter = ({ incomeStatements, balanceSheets, cashFlowStatements = [] }) => ({
    async fetchFinancialBundle(symbol) {
      return {
        provider: "Financial Modeling Prep",
        providerSymbol: symbol,
        retrievedAt: "2026-11-26T12:00:00.000Z",
        identity: { name: "Basis Select Corp", ticker: symbol, providerSymbol: symbol, currency: "USD", industry: "Technology Services", sector: "Technology" },
        quote: { price: 100, currency: "USD", fieldMetadata: VERIFIED_MKT_META },
        statements: { incomeStatements, balanceSheets, cashFlowStatements }
      };
    }
  });

  // 1 & 7. Both consolidated & standalone pairs + multiple cash-flow variants -> consolidated selected with consolidated cash flow
  clearFinancialCache();
  const bothAvailable = await getFinancialData("SEL1", {
    adapter: mkAdapter({
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: false, currency: "USD", revenue: 500, netIncome: 50, eps: 2, fieldMetadata: VERIFIED_STMT_META },
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", revenue: 1200, netIncome: 120, eps: 5, fieldMetadata: VERIFIED_STMT_META }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: false, currency: "USD", totalAssets: 1000, totalLiabilities: 400, cashAndEquivalents: 100, fieldMetadata: VERIFIED_STMT_META },
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", totalAssets: 2400, totalLiabilities: 900, cashAndEquivalents: 350, fieldMetadata: VERIFIED_STMT_META }
      ],
      cashFlowStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: false, currency: "USD", operatingCashFlow: 60, capitalExpenditures: -10, freeCashFlow: 50 },
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", operatingCashFlow: 180, capitalExpenditures: -30, freeCashFlow: 150 }
      ]
    })
  });
  assert.equal(bothAvailable.financials.annualPeriods.length, 1);
  assert.equal(bothAvailable.financials.annualPeriods[0].reportingBasis, "CONSOLIDATED");
  assert.equal(bothAvailable.financials.annualPeriods[0].selectionReason, "CONSOLIDATED_PAIR_PREFERRED");
  assert.equal(bothAvailable.financials.revenue, 1200);
  assert.equal(bothAvailable.financials.operatingCashFlow, 180);
  assert.equal(bothAvailable.metadata.completeness.reportingBasis, "CONSOLIDATED");
  assert.equal(bothAvailable.metadata.completeness.selectionReason, "CONSOLIDATED_PAIR_PREFERRED");

  // 2. Only consolidated pair available -> CONSOLIDATED
  clearFinancialCache();
  const onlyConsolidated = await getFinancialData("SEL2", {
    adapter: mkAdapter({
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", revenue: 1200, netIncome: 120, eps: 5 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", totalAssets: 2400, totalLiabilities: 900, cashAndEquivalents: 350 }
      ]
    })
  });
  assert.equal(onlyConsolidated.financials.annualPeriods[0].reportingBasis, "CONSOLIDATED");
  assert.equal(onlyConsolidated.financials.annualPeriods[0].selectionReason, "CONSOLIDATED_PAIR_PREFERRED");

  // 3. Only standalone pair available -> STANDALONE + STANDALONE_FALLBACK
  clearFinancialCache();
  const onlyStandalone = await getFinancialData("SEL3", {
    adapter: mkAdapter({
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: false, currency: "USD", revenue: 500, netIncome: 50, eps: 2 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: false, currency: "USD", totalAssets: 1000, totalLiabilities: 400, cashAndEquivalents: 100 }
      ]
    })
  });
  assert.equal(onlyStandalone.financials.annualPeriods[0].reportingBasis, "STANDALONE");
  assert.equal(onlyStandalone.financials.annualPeriods[0].selectionReason, "STANDALONE_FALLBACK");
  assert.equal(onlyStandalone.metadata.completeness.reportingBasis, "STANDALONE");
  assert.equal(onlyStandalone.metadata.completeness.selectionReason, "STANDALONE_FALLBACK");

  // 4 & 8. Consolidated income + standalone balance alongside complete standalone pair + incompatible cash flow ->
  //        standalone pair selected, no mixed pair, incompatible cash flow excluded without blocking core analysis
  clearFinancialCache();
  const standaloneOverMixed = await getFinancialData("SEL4", {
    adapter: mkAdapter({
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", revenue: 1200, netIncome: 120, eps: 5 },
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: false, currency: "USD", revenue: 500, netIncome: 50, eps: 2 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: false, currency: "USD", totalAssets: 1000, totalLiabilities: 400, cashAndEquivalents: 100 }
      ],
      cashFlowStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", operatingCashFlow: 180, capitalExpenditures: -30, freeCashFlow: 150 }
      ]
    })
  });
  assert.equal(standaloneOverMixed.financials.annualPeriods.length, 1);
  assert.equal(standaloneOverMixed.financials.revenue, 500);
  assert.equal(standaloneOverMixed.financials.annualPeriods[0].reportingBasis, "STANDALONE");
  assert.equal(standaloneOverMixed.financials.annualPeriods[0].selectionReason, "STANDALONE_FALLBACK");
  assert.equal(standaloneOverMixed.financials.operatingCashFlow, null);
  assert.equal(standaloneOverMixed.financials.annualPeriods[0].cashFlowStatement.usable, false);
  assert.equal(standaloneOverMixed.metadata.completeness.coreAnalysisAvailable, true);

  // 5. Only mismatched consolidated/standalone pair -> no combined annual period, completeness INCOMPLETE
  clearFinancialCache();
  const onlyMismatched = await getFinancialData("SEL5", {
    adapter: mkAdapter({
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", revenue: 1200, netIncome: 120, eps: 5 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: false, currency: "USD", totalAssets: 1000, totalLiabilities: 400, cashAndEquivalents: 100 }
      ]
    })
  });
  assert.equal(onlyMismatched.financials.annualPeriods.length, 0);
  assert.equal(onlyMismatched.metadata.completeness.status, "INCOMPLETE");
  assert.equal(onlyMismatched.metadata.completeness.complete, false);

  // 6. Unknown-basis pair -> UNVERIFIED_UNKNOWN, UNKNOWN_BASIS_UNVERIFIED, never labelled standalone or consolidated
  clearFinancialCache();
  const unknownBasis = await getFinancialData("SEL6", {
    adapter: mkAdapter({
      incomeStatements: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: null, currency: "USD", revenue: 900, netIncome: 90, eps: 4 }
      ],
      balanceSheets: [
        { fiscalDate: "2025-12-31", periodType: "FY", consolidated: null, currency: "USD", totalAssets: 1800, totalLiabilities: 700, cashAndEquivalents: 250 }
      ]
    })
  });
  assert.equal(unknownBasis.financials.annualPeriods[0].reportingBasis, "UNKNOWN");
  assert.equal(unknownBasis.financials.annualPeriods[0].selectionReason, "UNKNOWN_BASIS_UNVERIFIED");
  assert.equal(unknownBasis.financials.annualPeriods[0].consolidated, null);
  assert.equal(unknownBasis.metadata.completeness.consolidationCompatibility, "UNVERIFIED_UNKNOWN");
  assert.equal(unknownBasis.metadata.completeness.alignmentVerificationStatus, "UNVERIFIED");
  assert.equal(unknownBasis.metadata.completeness.status, "PARTIAL");
  assert.equal(unknownBasis.metadata.completeness.reportingBasis, "UNKNOWN");
  clearFinancialCache();
});

test("20. Newest fiscal date incompatible falls back to newest compatible older date while keeping core analysis available and preserving fallback warning", async () => {
  clearFinancialCache();
  const olderStandalone = await getFinancialData("SELOLD", {
    adapter: {
      async fetchFinancialBundle(symbol) {
        return {
          provider: "Financial Modeling Prep",
          providerSymbol: symbol,
          retrievedAt: "2026-11-26T12:00:00.000Z",
          identity: { name: "Older Fallback Corp", ticker: symbol, providerSymbol: symbol, currency: "USD", industry: "Technology Services", sector: "Technology" },
          quote: { price: 100, currency: "USD" },
          statements: {
            incomeStatements: [
              // 2025 has only mismatched consolidated vs standalone
              { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", revenue: 1200, netIncome: 120, eps: 5 },
              // 2024 has a compatible standalone pair
              { fiscalDate: "2024-12-31", periodType: "FY", consolidated: false, currency: "USD", revenue: 1000, netIncome: 100, eps: 4 }
            ],
            balanceSheets: [
              { fiscalDate: "2025-12-31", periodType: "FY", consolidated: false, currency: "USD", totalAssets: 2200, totalLiabilities: 900, cashAndEquivalents: 350 },
              { fiscalDate: "2024-12-31", periodType: "FY", consolidated: false, currency: "USD", totalAssets: 2000, totalLiabilities: 800, cashAndEquivalents: 300 }
            ],
            cashFlowStatements: []
          }
        };
      }
    }
  });

  assert.equal(olderStandalone.financials.annualPeriods.length, 1);
  assert.equal(olderStandalone.financials.annualPeriods[0].fiscalDate, "2024-12-31");
  assert.equal(olderStandalone.periods.fiscalDate, "2024-12-31");
  assert.equal(olderStandalone.metadata.completeness.selectedFiscalDate, "2024-12-31");
  assert.equal(olderStandalone.metadata.completeness.reportingBasis, "STANDALONE");
  assert.equal(olderStandalone.metadata.completeness.selectionReason, "STANDALONE_FALLBACK");
  assert.equal(olderStandalone.metadata.completeness.coreAnalysisAvailable, true);
  assert.equal(olderStandalone.metadata.completeness.complete, true);
  assert.equal(olderStandalone.metadata.completeness.missingFields.includes("statements.crossStatementAlignment"), false);
  assert.ok(
    olderStandalone.metadata.completeness.calculationGaps.some((g) =>
      g.includes("newest fiscalDate 2025-12-31 had no compatible pair; selected 2024-12-31")
    )
  );
  assert.doesNotThrow(() => assertCompleteFinancialData(olderStandalone));

  // Older compatible consolidated pair selected with full verification
  clearFinancialCache();
  const olderConsolidated = await getFinancialData("SELOLDC", {
    adapter: {
      async fetchFinancialBundle(symbol) {
        return {
          provider: "Financial Modeling Prep",
          providerSymbol: symbol,
          retrievedAt: "2026-11-26T12:00:00.000Z",
          identity: { name: "Older Consolidated Corp", ticker: symbol, providerSymbol: symbol, currency: "USD", industry: "Technology Services", sector: "Technology" },
          quote: { price: 100, currency: "USD" },
          statements: {
            incomeStatements: [
              { fiscalDate: "2025-12-31", periodType: "FY", consolidated: true, currency: "USD", revenue: 1200, netIncome: 120, eps: 5 },
              {
                fiscalDate: "2024-12-31",
                periodType: "FY",
                reportingPeriodStart: "2024-01-01",
                reportingPeriodEnd: "2024-12-31",
                financialYear: 2024,
                consolidated: true,
                currency: "USD",
                revenue: 1000,
                netIncome: 100,
                eps: 4
              }
            ],
            balanceSheets: [
              { fiscalDate: "2025-12-31", periodType: "FY", consolidated: false, currency: "USD", totalAssets: 2200, totalLiabilities: 900, cashAndEquivalents: 350 },
              {
                fiscalDate: "2024-12-31",
                periodType: "FY",
                financialYear: 2024,
                consolidated: true,
                currency: "USD",
                totalAssets: 2000,
                totalLiabilities: 800,
                cashAndEquivalents: 300
              }
            ],
            cashFlowStatements: []
          }
        };
      }
    }
  });

  assert.equal(olderConsolidated.financials.annualPeriods[0].fiscalDate, "2024-12-31");
  assert.equal(olderConsolidated.metadata.completeness.coreAnalysisAvailable, true);
  assert.equal(olderConsolidated.metadata.completeness.complete, true);
  assert.equal(olderConsolidated.metadata.completeness.reportingBasis, "CONSOLIDATED");
  assert.equal(olderConsolidated.metadata.completeness.selectionReason, "CONSOLIDATED_PAIR_PREFERRED");
  assert.equal(olderConsolidated.metadata.completeness.alignmentVerificationStatus, "VERIFIED");
  assert.ok(
    olderConsolidated.metadata.completeness.calculationGaps.some((g) =>
      g.includes("newest fiscalDate 2025-12-31 had no compatible pair; selected 2024-12-31")
    )
  );
  assert.doesNotThrow(() => assertCompleteFinancialData(olderConsolidated));
  clearFinancialCache();
});

test("21. Five-distinct-fiscal-date retention preserves multiple consolidation variants and deduplicates identical observations", () => {
  const incomeStatements = [];
  const balanceSheets = [];
  for (const year of [2026, 2025, 2024, 2023, 2022, 2021]) {
    const fiscalDate = `${year}-12-31`;
    incomeStatements.push(
      { fiscalDate, periodType: "FY", consolidated: true, currency: "USD", revenue: year * 10, netIncome: year, eps: 5 },
      { fiscalDate, periodType: "FY", consolidated: false, currency: "USD", revenue: year * 5, netIncome: year / 2, eps: 2 },
      // An identical consolidated observation is deduplicated.
      { fiscalDate, periodType: "FY", consolidated: true, currency: "USD", revenue: year * 10, netIncome: year, eps: 5 }
    );
    balanceSheets.push(
      { fiscalDate, periodType: "FY", consolidated: true, currency: "USD", totalAssets: year * 20, totalLiabilities: year * 8, cashAndEquivalents: year * 3 },
      { fiscalDate, periodType: "FY", consolidated: false, currency: "USD", totalAssets: year * 10, totalLiabilities: year * 4, cashAndEquivalents: year }
    );
  }

  const normalized = normalizeFinancialBundle({
    ...BASE_BUNDLE,
    statements: { incomeStatements, balanceSheets, cashFlowStatements: [] }
  });

  // 5 distinct fiscal dates (2026..2022), 2 variants per date = 10 records (2021 excluded)
  assert.equal(normalized.periods.availableAnnualPeriods, 5);
  assert.equal(normalized.statements.incomeStatements.length, 10);
  assert.equal(normalized.statements.balanceSheets.length, 10);
  assert.equal(normalized.statements.incomeStatements.some((s) => s.fiscalDate === "2021-12-31"), false);
  // Identical 2026 consolidated records retain their shared value.
  const inc2026Cons = normalized.statements.incomeStatements.find(
    (s) => s.fiscalDate === "2026-12-31" && s.consolidated === true
  );
  assert.equal(inc2026Cons.revenue, 20260);
});

const mkCurrencyProvenanceMeta = (currencySource, currency = "USD") => ({
  revenue: { ...mkVerifiedMeta("CURRENCY", currency), currencySource },
  netIncome: { ...mkVerifiedMeta("CURRENCY", currency), currencySource },
  eps: { ...mkVerifiedMeta("CURRENCY_PER_SHARE", currency), currencySource },
  totalAssets: { ...mkVerifiedMeta("CURRENCY", currency), currencySource },
  totalLiabilities: { ...mkVerifiedMeta("CURRENCY", currency), currencySource },
  cashAndEquivalents: { ...mkVerifiedMeta("CURRENCY", currency), currencySource }
});

const buildCurrencyProvenanceStatements = (incomeCurrencySource, balanceCurrencySource, {
  incomeCurrency = "USD",
  balanceCurrency = "USD"
} = {}) => {
  const buildIncome = (year, revenue) => ({
    fiscalDate: `${year}-12-31`,
    periodType: "FY",
    reportingPeriodStart: `${year}-01-01`,
    reportingPeriodEnd: `${year}-12-31`,
    financialYear: year,
    consolidated: true,
    currency: incomeCurrency,
    revenue,
    netIncome: revenue * 0.1,
    eps: 5,
    ...(incomeCurrencySource !== null
      ? {
          fieldMetadata: {
            revenue: { ...mkVerifiedMeta("CURRENCY", incomeCurrency), currencySource: incomeCurrencySource },
            netIncome: { ...mkVerifiedMeta("CURRENCY", incomeCurrency), currencySource: incomeCurrencySource },
            eps: { ...mkVerifiedMeta("CURRENCY_PER_SHARE", incomeCurrency), currencySource: incomeCurrencySource }
          }
        }
      : {})
  });

  const buildBalance = (year, totalAssets) => ({
    fiscalDate: `${year}-12-31`,
    periodType: "FY",
    financialYear: year,
    consolidated: true,
    currency: balanceCurrency,
    totalAssets,
    totalLiabilities: totalAssets * 0.4,
    cashAndEquivalents: totalAssets * 0.15,
    ...(balanceCurrencySource !== null
      ? {
          fieldMetadata: {
            totalAssets: { ...mkVerifiedMeta("CURRENCY", balanceCurrency), currencySource: balanceCurrencySource },
            totalLiabilities: { ...mkVerifiedMeta("CURRENCY", balanceCurrency), currencySource: balanceCurrencySource },
            cashAndEquivalents: { ...mkVerifiedMeta("CURRENCY", balanceCurrency), currencySource: balanceCurrencySource }
          }
        }
      : {})
  });

  return {
    incomeStatements: [buildIncome(2025, 1200), buildIncome(2024, 1000)],
    balanceSheets: [buildBalance(2025, 2200), buildBalance(2024, 2000)],
    cashFlowStatements: []
  };
};

test("22. Currency provenance: both statements STATEMENT_REPORTED -> alignment VERIFIED and historical growth enabled", async () => {
  const statements = buildCurrencyProvenanceStatements("STATEMENT_REPORTED", "STATEMENT_REPORTED");
  const normalized = normalizeFinancialBundle({
    ...BASE_BUNDLE,
    statements
  });

  assert.equal(normalized.metadata.completeness.requiredForAnalysis, true);
  assert.equal(normalized.metadata.completeness.alignmentVerificationStatus, "VERIFIED");
  assert.equal(
    normalized.metadata.completeness.missingOptionalFields.includes("statements.crossStatementAlignment.currencySource"),
    false
  );

  clearFinancialCache();
  const financialData = await getFinancialData("ALN", {
    adapter: {
      fetchFinancialBundle: async () => ({
        ...BASE_BUNDLE,
        quote: { price: 100, currency: "USD", fieldMetadata: VERIFIED_MKT_META },
        statements
      })
    }
  });

  assert.equal(financialData.metadata.completeness.complete, true);
  assert.equal(financialData.metadata.completeness.alignmentVerificationStatus, "VERIFIED");
  assert.equal(financialData.metadata.completeness.historicalGrowthAvailable, true);
  const metrics = calculateFinancialMetrics(financialData);
  assert.equal(Object.hasOwn(metrics.annual[0], "revenueGrowth"), false);
  clearFinancialCache();
});

test("23. Currency provenance: both statements PROFILE_FALLBACK -> compatible but UNVERIFIED and blocks historical growth", async () => {
  const statements = buildCurrencyProvenanceStatements("PROFILE_FALLBACK", "PROFILE_FALLBACK");
  const normalized = normalizeFinancialBundle({
    ...BASE_BUNDLE,
    statements
  });

  assert.equal(normalized.metadata.completeness.requiredForAnalysis, true);
  assert.equal(normalized.metadata.completeness.alignmentVerificationStatus, "UNVERIFIED");
  assert.ok(
    normalized.metadata.completeness.missingOptionalFields.includes("statements.crossStatementAlignment.currencySource")
  );

  clearFinancialCache();
  const financialData = await getFinancialData("ALN", {
    adapter: {
      fetchFinancialBundle: async () => ({
        ...BASE_BUNDLE,
        quote: { price: 100, currency: "USD", fieldMetadata: VERIFIED_MKT_META },
        statements
      })
    }
  });

  assert.equal(financialData.metadata.completeness.complete, true);
  assert.equal(financialData.metadata.completeness.status, "PARTIAL");
  assert.equal(financialData.metadata.completeness.alignmentVerificationStatus, "UNVERIFIED");
  assert.equal(financialData.metadata.completeness.historicalGrowthAvailable, false);
  const metrics = calculateFinancialMetrics(financialData);
  assert.equal(Object.hasOwn(metrics.annual[0], "revenueGrowth"), false);
  clearFinancialCache();
});

test("24. Currency provenance: mixed STATEMENT_REPORTED and PROFILE_FALLBACK -> compatible but UNVERIFIED", () => {
  const statements = buildCurrencyProvenanceStatements("STATEMENT_REPORTED", "PROFILE_FALLBACK");
  const normalized = normalizeFinancialBundle({
    ...BASE_BUNDLE,
    statements
  });

  assert.equal(normalized.metadata.completeness.requiredForAnalysis, true);
  assert.equal(normalized.metadata.completeness.alignmentVerificationStatus, "UNVERIFIED");
  assert.ok(
    normalized.metadata.completeness.missingOptionalFields.includes("statements.crossStatementAlignment.currencySource")
  );
});

test("25. Currency provenance: missing currency provenance -> compatible but UNVERIFIED", () => {
  const alignmentMissingFieldMeta = evaluateMandatoryStatementAlignment(
    {
      fiscalDate: "2025-12-31",
      periodType: "Annual",
      reportingPeriodStart: "2025-01-01",
      reportingPeriodEnd: "2025-12-31",
      financialYear: 2025,
      consolidated: true,
      currency: "USD"
    },
    {
      fiscalDate: "2025-12-31",
      periodType: "Annual",
      financialYear: 2025,
      consolidated: true,
      currency: "USD"
    }
  );
  assert.equal(alignmentMissingFieldMeta.compatible, true);
  assert.equal(alignmentMissingFieldMeta.alignmentVerificationStatus, "UNVERIFIED");
  assert.ok(
    alignmentMissingFieldMeta.missingOptionalFields.includes("statements.crossStatementAlignment.currencySource")
  );

  const alignmentMissingSource = evaluateMandatoryStatementAlignment(
    {
      fiscalDate: "2025-12-31",
      periodType: "Annual",
      reportingPeriodStart: "2025-01-01",
      reportingPeriodEnd: "2025-12-31",
      financialYear: 2025,
      consolidated: true,
      currency: "USD",
      fieldMetadata: { revenue: { ...mkVerifiedMeta("CURRENCY", "USD"), currencySource: "MISSING" } }
    },
    {
      fiscalDate: "2025-12-31",
      periodType: "Annual",
      financialYear: 2025,
      consolidated: true,
      currency: "USD",
      fieldMetadata: mkCurrencyProvenanceMeta("STATEMENT_REPORTED")
    }
  );
  assert.equal(alignmentMissingSource.compatible, true);
  assert.equal(alignmentMissingSource.alignmentVerificationStatus, "UNVERIFIED");
  assert.ok(
    alignmentMissingSource.missingOptionalFields.includes("statements.crossStatementAlignment.currencySource")
  );
});

test("26. Currency provenance: actual currency mismatch remains INCOMPATIBLE", () => {
  const statements = buildCurrencyProvenanceStatements("STATEMENT_REPORTED", "STATEMENT_REPORTED", {
    incomeCurrency: "USD",
    balanceCurrency: "EUR"
  });
  const normalized = normalizeFinancialBundle({
    ...BASE_BUNDLE,
    statements
  });

  assert.equal(normalized.metadata.completeness.requiredForAnalysis, false);
  assert.equal(normalized.metadata.completeness.alignmentVerificationStatus, "INCOMPATIBLE");
  assert.ok(
    normalized.metadata.completeness.missingRequiredFields.includes("statements.crossStatementAlignment.currency")
  );
});

test("27. Direct calculateFinancialMetrics blocks base ratios on non-Annual periods while preserving valid Annual ratios", () => {
  const mkMeta = (unit) => ({
    unit,
    currency: "INR",
    scale: "FULL",
    scaleVerification: "VERIFIED",
    scaleSource: "INDIANAPI_STOCK_INR_CRORES_POLICY",
    currencySource: "EXPLICIT"
  });
  const stmtMeta = {
    revenue: mkMeta("CURRENCY"),
    netIncome: mkMeta("CURRENCY"),
    eps: { ...mkMeta("CURRENCY_PER_SHARE"), scaleSource: "INDIANAPI_STOCK_INR_PER_SHARE_POLICY" },
    totalAssets: mkMeta("CURRENCY"),
    totalLiabilities: mkMeta("CURRENCY"),
    cashAndEquivalents: mkMeta("CURRENCY")
  };

  const nonAnnualMetrics = calculateFinancialMetrics({
    company: { name: "Test Corp", ticker: "TEST.NS", currency: "INR", issuerType: "CORPORATE" },
    market: { price: 100, currency: "INR", fieldMetadata: { price: stmtMeta.eps } },
    financials: {
      revenue: 500,
      netIncome: 50,
      eps: 5,
      totalAssets: 1000,
      totalLiabilities: 400,
      cashAndEquivalents: 200,
      fieldMetadata: stmtMeta,
      annualPeriods: [
        {
          fiscalDate: "2026-09-30",
          periodType: "Quarterly",
          currency: "INR",
          alignmentVerificationStatus: "VERIFIED",
          consolidated: true,
          fieldMetadata: stmtMeta,
          revenue: 500,
          netIncome: 50,
          eps: 5,
          totalAssets: 1000,
          totalLiabilities: 400,
          cashAndEquivalents: 200
        }
      ]
    }
  });

  assert.equal(nonAnnualMetrics.current.netProfitMargin, null);
  assert.equal(nonAnnualMetrics.current.returnOnAssets, null);
  assert.equal(nonAnnualMetrics.current.liabilityToAssetRatio, null);
  assert.equal(Object.hasOwn(nonAnnualMetrics.current, "cashToLiabilityRatio"), false);
  assert.equal(nonAnnualMetrics.annual[0].netProfitMargin, null);
  assert.equal(nonAnnualMetrics.annual[0].returnOnAssets, null);
  assert.ok(nonAnnualMetrics.calculationGaps.some((g) => g.includes("non-annual period: Quarterly")));

  const validAnnualMetrics = calculateFinancialMetrics({
    company: { name: "Test Corp", ticker: "TEST.NS", currency: "INR", issuerType: "CORPORATE" },
    market: { price: 100, currency: "INR", fieldMetadata: { price: stmtMeta.eps } },
    financials: {
      revenue: 500,
      netIncome: 50,
      eps: 5,
      totalAssets: 1000,
      totalLiabilities: 400,
      cashAndEquivalents: 200,
      fieldMetadata: stmtMeta,
      annualPeriods: [
        {
          fiscalDate: "2026-03-31",
          periodType: "Annual",
          currency: "INR",
          alignmentVerificationStatus: "VERIFIED",
          consolidated: true,
          fieldMetadata: stmtMeta,
          revenue: 500,
          netIncome: 50,
          eps: 5,
          totalAssets: 1000,
          totalLiabilities: 400,
          cashAndEquivalents: 200
        }
      ]
    }
  });
  assert.equal(validAnnualMetrics.current.netProfitMargin, 0.1);
  assert.equal(validAnnualMetrics.current.returnOnAssets, 0.05);
  assert.equal(validAnnualMetrics.current.liabilityToAssetRatio, 0.4);
  assert.equal(Object.hasOwn(validAnnualMetrics.current, "cashToLiabilityRatio"), false);
});

test("28. YoY annual growth requires matching fiscal month/day in consecutive years (blocks FYE shift 2025-12-31 -> 2026-03-31)", () => {
  const mkMeta = (unit) => ({
    unit,
    currency: "INR",
    scale: "FULL",
    scaleVerification: "VERIFIED",
    scaleSource: "SYNTHETIC_TEST_FIXTURE",
    currencySource: "EXPLICIT"
  });
  const stmtMeta = {
    revenue: mkMeta("CURRENCY"),
    netIncome: mkMeta("CURRENCY"),
    eps: mkMeta("CURRENCY_PER_SHARE"),
    totalAssets: mkMeta("CURRENCY"),
    totalLiabilities: mkMeta("CURRENCY"),
    cashAndEquivalents: mkMeta("CURRENCY")
  };
  const basePeriod = (fiscalDate, revenue, netIncome) => ({
    fiscalDate,
    periodType: "Annual",
    currency: "INR",
    alignmentVerificationStatus: "VERIFIED",
    consolidated: true,
    fieldMetadata: stmtMeta,
    revenue,
    netIncome,
    eps: 5,
    totalAssets: 1000,
    totalLiabilities: 400,
    cashAndEquivalents: 200
  });

  // Retired YoY growth metrics are not emitted regardless of FYE alignment
  const sameFye = calculateFinancialMetrics({
    company: { currency: "INR" },
    market: { price: 100, currency: "INR", fieldMetadata: { price: stmtMeta.eps } },
    financials: {
      ...basePeriod("2026-03-31", 1200, 120),
      fieldMetadata: stmtMeta,
      annualPeriods: [basePeriod("2026-03-31", 1200, 120), basePeriod("2025-03-31", 1000, 100)]
    }
  });
  assert.equal(Object.hasOwn(sameFye.annual[0], "revenueGrowth"), false);
  assert.equal(Object.hasOwn(sameFye.annual[0], "netIncomeGrowth"), false);

  const shiftedFye = calculateFinancialMetrics({
    company: { currency: "INR" },
    market: { price: 100, currency: "INR", fieldMetadata: { price: stmtMeta.eps } },
    financials: {
      ...basePeriod("2026-03-31", 1200, 120),
      fieldMetadata: stmtMeta,
      annualPeriods: [basePeriod("2026-03-31", 1200, 120), basePeriod("2025-12-31", 1000, 100)]
    }
  });
  assert.equal(Object.hasOwn(shiftedFye.annual[0], "revenueGrowth"), false);
  assert.equal(Object.hasOwn(shiftedFye.annual[0], "netIncomeGrowth"), false);

  const skippedYear = calculateFinancialMetrics({
    company: { currency: "INR" },
    market: { price: 100, currency: "INR", fieldMetadata: { price: stmtMeta.eps } },
    financials: {
      ...basePeriod("2026-03-31", 1200, 120),
      fieldMetadata: stmtMeta,
      annualPeriods: [basePeriod("2026-03-31", 1200, 120), basePeriod("2024-03-31", 1000, 100)]
    }
  });
  assert.equal(Object.hasOwn(skippedYear.annual[0], "revenueGrowth"), false);
  assert.equal(Object.hasOwn(skippedYear.annual[0], "netIncomeGrowth"), false);
});

test("29. Strict annual comparability helper allows Feb leap-year equivalence and rejects 5-day/short/cross-year shifts", () => {
  // 1. Matching fixed-date Annual periods -> eligible
  assert.equal(areConsecutiveAnnualFiscalDates("2026-03-31", "2025-03-31"), true);

  // 2. Leap-year February-end equivalence (02-29 -> 02-28 and 02-28 -> 02-29) -> eligible
  assert.equal(areConsecutiveAnnualFiscalDates("2025-02-28", "2024-02-29"), true);
  assert.equal(areConsecutiveAnnualFiscalDates("2024-02-29", "2023-02-28"), true);

  // 3. 5-day fiscal-year-end shift (2025-03-31 -> 2026-04-05) -> rejected
  assert.equal(areConsecutiveAnnualFiscalDates("2026-04-05", "2025-03-31"), false);

  // 4. Short fiscal-year transition (2025-12-31 -> 2026-03-31) -> rejected
  assert.equal(areConsecutiveAnnualFiscalDates("2026-03-31", "2025-12-31"), false);

  // 5. Cross-year pair without verified comparability (2025-12-27 -> 2027-01-02) -> rejected
  assert.equal(areConsecutiveAnnualFiscalDates("2027-01-02", "2025-12-27"), false);
});

test("30. Missing annualPeriods[0] blocks all five current-metric helpers even when periods.periodType is Annual or missing", () => {
  const mkMeta = (unit, currency = "INR") => ({
    unit,
    currency: unit === "SHARES" ? null : currency,
    scale: "FULL",
    scaleVerification: "VERIFIED",
    scaleSource: "TEST_FIXTURE",
    currencySource: unit === "SHARES" ? "MISSING" : "EXPLICIT"
  });
  const corpMeta = {
    revenue: mkMeta("CURRENCY"),
    grossProfit: mkMeta("CURRENCY"),
    operatingIncome: mkMeta("CURRENCY"),
    netIncome: mkMeta("CURRENCY"),
    eps: mkMeta("CURRENCY_PER_SHARE"),
    totalAssets: mkMeta("CURRENCY"),
    totalCurrentAssets: mkMeta("CURRENCY"),
    totalLiabilities: mkMeta("CURRENCY"),
    totalCurrentLiabilities: mkMeta("CURRENCY"),
    totalShareholderEquity: mkMeta("CURRENCY"),
    cashAndEquivalents: mkMeta("CURRENCY"),
    totalDebt: mkMeta("CURRENCY"),
    operatingCashFlow: mkMeta("CURRENCY"),
    freeCashFlow: mkMeta("CURRENCY")
  };
  const bankMeta = {
    ...corpMeta,
    netInterestIncome: mkMeta("CURRENCY"),
    nonInterestIncomeBank: mkMeta("CURRENCY")
  };

  for (const periodsField of [undefined, { fiscalDate: "2026-03-31", periodType: "Annual" }]) {
    for (const annualPeriodsVariant of [[], undefined]) {
      const corpData = {
        company: { currency: "INR", issuerType: "CORPORATE" },
        market: { price: 100, currency: "INR", fieldMetadata: { price: corpMeta.eps } },
        financials: {
          revenue: 1000,
          grossProfit: 400,
          operatingIncome: 200,
          netIncome: 100,
          eps: 5,
          totalAssets: 2000,
          totalCurrentAssets: 600,
          totalLiabilities: 800,
          totalCurrentLiabilities: 300,
          totalShareholderEquity: 1200,
          cashAndEquivalents: 400,
          totalDebt: 300,
          operatingCashFlow: 150,
          freeCashFlow: 110,
          fieldMetadata: corpMeta,
          ...(annualPeriodsVariant !== undefined ? { annualPeriods: annualPeriodsVariant } : {})
        },
        ...(periodsField ? { periods: periodsField } : {})
      };
      const corpMetrics = calculateFinancialMetrics(corpData);

      // 1. computeCurrentRatio
      assert.equal(corpMetrics.current.netProfitMargin, null);
      assert.equal(corpMetrics.current.returnOnAssets, null);
      assert.equal(corpMetrics.current.liabilityToAssetRatio, null);
      assert.equal(Object.hasOwn(corpMetrics.current, "cashToLiabilityRatio"), false);
      // 2. computeCurrentTask22Metric
      assert.equal(corpMetrics.current.grossProfitMargin, null);
      assert.equal(corpMetrics.current.operatingProfitMargin, null);
      assert.equal(corpMetrics.current.roeEndingEquity, null);
      assert.equal(corpMetrics.current.debtToEquityRatio, null);
      // 3. Retired cash-flow metrics are absent
      assert.equal(Object.hasOwn(corpMetrics.current, "operatingCashFlowMargin"), false);
      assert.equal(Object.hasOwn(corpMetrics.current, "operatingCashFlowToNetIncome"), false);
      assert.equal(Object.hasOwn(corpMetrics.current, "freeCashFlowToNetIncome"), false);
      // 4. computeCurrentWorkingCapitalMetric
      assert.equal(corpMetrics.current.currentRatio, null);
      assert.equal(corpMetrics.current.workingCapital, null);

      for (const metricName of [
        "netProfitMargin",
        "grossProfitMargin",
        "currentRatio",
        "workingCapital"
      ]) {
        assert.ok(
          corpMetrics.calculationGaps.some((g) => g.includes(`${metricName} (missing verified annual period)`)),
          `Expected missing-period gap for ${metricName}`
        );
      }

      // 5. computeVerifiedBankingMetrics
      const bankData = {
        company: { currency: "INR", issuerType: "BANK" },
        market: { price: 100, currency: "INR", fieldMetadata: { price: bankMeta.eps } },
        financials: {
          netInterestIncome: 500,
          nonInterestIncomeBank: 200,
          netIncome: 150,
          eps: 10,
          totalAssets: 5000,
          totalLiabilities: 4200,
          totalShareholderEquity: 800,
          fieldMetadata: bankMeta,
          ...(annualPeriodsVariant !== undefined ? { annualPeriods: annualPeriodsVariant } : {})
        },
        ...(periodsField ? { periods: periodsField } : {})
      };
      const bankMetrics = calculateFinancialMetrics(bankData);
      assert.equal(bankMetrics.current.bankingOperatingIncome, null);
      assert.equal(bankMetrics.current.niiShare, null);
      assert.equal(bankMetrics.current.nonInterestIncomeShare, null);
      assert.ok(
        bankMetrics.calculationGaps.some((g) =>
          g.includes("bankingOperatingIncome (missing verified annual period)")
        )
      );
    }
  }
});

test("31. Impossible fiscal dates (2025-02-30, 2025-13-01, 2025-02-29) are rejected by areConsecutiveAnnualFiscalDates", () => {
  assert.equal(areConsecutiveAnnualFiscalDates("2025-02-30", "2024-02-28"), false);
  assert.equal(areConsecutiveAnnualFiscalDates("2025-13-01", "2024-12-31"), false);
  assert.equal(areConsecutiveAnnualFiscalDates("2025-02-29", "2024-02-29"), false);
});

test("32. Area 3: isPeriodEligibleForMetrics enforces matching dates/consolidation and rejects missing metadata for both balanceSheet and balanceStatement", () => {
  const mkMeta = (unit, currency = "INR") => ({
    unit,
    currency: unit === "SHARES" ? null : currency,
    scale: "FULL",
    scaleVerification: "VERIFIED",
    scaleSource: "TEST_FIXTURE",
    currencySource: unit === "SHARES" ? "MISSING" : "EXPLICIT"
  });
  const stmtMeta = {
    revenue: mkMeta("CURRENCY"),
    netIncome: mkMeta("CURRENCY"),
    eps: mkMeta("CURRENCY_PER_SHARE"),
    totalAssets: mkMeta("CURRENCY"),
    totalLiabilities: mkMeta("CURRENCY"),
    cashAndEquivalents: mkMeta("CURRENCY")
  };
  const runWithPeriod = (periodOverrides) =>
    calculateFinancialMetrics({
      company: { currency: "INR", issuerType: "CORPORATE" },
      market: { price: 100, currency: "INR", fieldMetadata: { price: stmtMeta.eps } },
      financials: {
        revenue: 1000,
        netIncome: 100,
        eps: 5,
        totalAssets: 2000,
        totalLiabilities: 800,
        cashAndEquivalents: 400,
        fieldMetadata: stmtMeta,
        annualPeriods: [
          {
            fiscalDate: "2026-03-31",
            periodType: "Annual",
            alignmentVerificationStatus: "VERIFIED",
            consolidated: true,
            fieldMetadata: stmtMeta,
            revenue: 1000,
            netIncome: 100,
            eps: 5,
            totalAssets: 2000,
            totalLiabilities: 800,
            cashAndEquivalents: 400,
            ...periodOverrides
          }
        ]
      }
    });

  for (const key of ["balanceSheet", "balanceStatement"]) {
    // Matching dates & matching consolidation -> eligible
    const matching = runWithPeriod({
      incomeStatement: { fiscalDate: "2026-03-31", consolidated: true },
      [key]: { fiscalDate: "2026-03-31", consolidated: true }
    });
    assert.equal(matching.current.netProfitMargin, 0.1);
    assert.equal(matching.current.returnOnAssets, 0.05);

    // Mismatched dates -> blocked
    const mismatchedDates = runWithPeriod({
      incomeStatement: { fiscalDate: "2026-03-31", consolidated: true },
      [key]: { fiscalDate: "2025-03-31", consolidated: true }
    });
    assert.equal(mismatchedDates.current.netProfitMargin, null);
    assert.ok(mismatchedDates.calculationGaps.some((g) => g.includes("incompatible fiscal periods")));

    // Conflicting consolidation -> blocked
    const conflictingCons = runWithPeriod({
      incomeStatement: { fiscalDate: "2026-03-31", consolidated: true },
      [key]: { fiscalDate: "2026-03-31", consolidated: false }
    });
    assert.equal(conflictingCons.current.netProfitMargin, null);
    assert.ok(conflictingCons.calculationGaps.some((g) => g.includes("incompatible consolidation basis")));
  }

  // Missing balanceSheet / balanceStatement when incomeStatement is present -> blocked
  const missingBalMeta = runWithPeriod({
    incomeStatement: { fiscalDate: "2026-03-31", consolidated: true }
  });
  assert.equal(missingBalMeta.current.netProfitMargin, null);
  assert.ok(missingBalMeta.calculationGaps.some((g) => g.includes("incompatible fiscal periods: 2026-03-31 vs missing")));
});

test("33. Area 4: historicalGrowthAvailable matches strict annual comparability rules across valid, leap-year, shifted, invalid, and missing dates", () => {
  const mkMeta = (unit, currency = "INR") => ({
    unit,
    currency: unit === "SHARES" ? null : currency,
    scale: "FULL",
    scaleVerification: "VERIFIED",
    scaleSource: "TEST_FIXTURE",
    currencySource: unit === "SHARES" ? "MISSING" : "EXPLICIT"
  });
  const stmtMeta = {
    revenue: mkMeta("CURRENCY"),
    netIncome: mkMeta("CURRENCY"),
    eps: mkMeta("CURRENCY_PER_SHARE"),
    totalAssets: mkMeta("CURRENCY"),
    totalLiabilities: mkMeta("CURRENCY"),
    cashAndEquivalents: mkMeta("CURRENCY")
  };
  const mkPeriod = (fiscalDate, revenue = 1000, netIncome = 100) => ({
    fiscalDate,
    periodType: "Annual",
    alignmentVerificationStatus: "VERIFIED",
    consolidated: true,
    currency: "INR",
    fieldMetadata: stmtMeta,
    revenue,
    netIncome,
    eps: 5,
    totalAssets: 2000,
    totalLiabilities: 800,
    cashAndEquivalents: 400
  });
  const checkPair = (currDate, prevDate) => {
    const fd = {
      company: { name: "Test Corp", ticker: "TEST.NS", currency: "INR", issuerType: "CORPORATE" },
      market: { price: 100, currency: "INR", fieldMetadata: { price: stmtMeta.eps } },
      financials: {
        ...mkPeriod(currDate, 1200, 120),
        annualPeriods: [mkPeriod(currDate, 1200, 120), mkPeriod(prevDate, 1000, 100)]
      },
      metadata: { completeness: { alignmentVerificationStatus: "VERIFIED", consolidationCompatibility: "VERIFIED_COMPATIBLE" } }
    };
    const completeness = assessFinancialDataCompleteness(fd);
    const metrics = calculateFinancialMetrics(fd);
    return {
      historicalGrowthAvailable: completeness.historicalGrowthAvailable,
      revenueGrowth: metrics.annual[0]?.revenueGrowth ?? null
    };
  };

  // Eligible pairs
  for (const [curr, prev] of [
    ["2026-03-31", "2025-03-31"], // matching FYE
    ["2025-02-28", "2024-02-29"], // Feb 29 -> Feb 28
    ["2024-02-29", "2023-02-28"]  // Feb 28 -> Feb 29
  ]) {
    const res = checkPair(curr, prev);
    assert.equal(res.historicalGrowthAvailable, true, `Expected historicalGrowthAvailable=true for ${prev} -> ${curr}`);
  }

  // Rejected pairs (historicalGrowthAvailable=false)
  for (const [curr, prev] of [
    ["2026-04-05", "2025-03-31"], // different MM-DD FYE
    ["2026-03-31", "2025-12-31"], // short transition period
    ["2025-02-30", "2024-02-28"], // invalid calendar date
    ["2025-13-01", "2024-12-31"], // invalid month
    ["2025-02-29", "2024-02-29"], // invalid non-leap Feb 29
    [null, "2025-03-31"],         // missing date
    ["2026-03-31", "2024-03-31"]  // non-consecutive years
  ]) {
    const res = checkPair(curr, prev);
    assert.equal(res.historicalGrowthAvailable, false, `Expected historicalGrowthAvailable=false for ${prev} -> ${curr}`);
  }
});

test("34. Retired metrics are absent from outputs while unsupported LLM claims about retired growth and cash ratios remain rejected", async () => {
  const { buildVerifiedFacts, validateFinancialCandidates } = await import("../src/utils/researchIntegrity.js");
  const { formatCanonicalFinancialFacts } = await import("../src/prompts/researchPrompts.js");
  const mkMeta = (unit, currency = "INR") => ({
    unit,
    currency: unit === "SHARES" ? null : currency,
    scale: "FULL",
    scaleVerification: "VERIFIED",
    scaleSource: "TEST_FIXTURE",
    currencySource: unit === "SHARES" ? "MISSING" : "EXPLICIT"
  });
  const stmtMeta = {
    revenue: mkMeta("CURRENCY"),
    netIncome: mkMeta("CURRENCY"),
    eps: mkMeta("CURRENCY_PER_SHARE"),
    totalAssets: mkMeta("CURRENCY"),
    totalLiabilities: mkMeta("CURRENCY"),
    cashAndEquivalents: mkMeta("CURRENCY")
  };
  const fd = {
    company: { name: "Test Corp", ticker: "TEST.NS", currency: "INR", issuerType: "CORPORATE" },
    market: { price: 100, currency: "INR", fieldMetadata: { price: stmtMeta.eps } },
    financials: {
      revenue: 1200,
      netIncome: 120,
      eps: 5,
      totalAssets: 2000,
      totalLiabilities: 800,
      cashAndEquivalents: 400,
      fieldMetadata: stmtMeta,
      annualPeriods: [
        {
          fiscalDate: "2026-03-31",
          periodType: "Annual",
          alignmentVerificationStatus: "VERIFIED",
          consolidated: true,
          fieldMetadata: stmtMeta,
          revenue: 1200,
          netIncome: 120,
          eps: 5,
          totalAssets: 2000,
          totalLiabilities: 800,
          cashAndEquivalents: 400
        }
      ]
    }
  };
  const metrics = calculateFinancialMetrics(fd);

  for (const retired of [
    "cashToLiabilityRatio",
    "revenueGrowth",
    "netIncomeGrowth",
    "epsGrowth",
    "cashGrowth",
    "liabilityGrowth",
    "netProfitMarginChange",
    "returnOnAssetsChange",
    "liabilityToAssetRatioChange",
    "cashToLiabilityRatioChange"
  ]) {
    assert.equal(Object.hasOwn(metrics.current, retired), false, `current.${retired} must be absent`);
    assert.equal(Object.hasOwn(metrics.annual[0], retired), false, `annual[0].${retired} must be absent`);
  }

  const canonical = formatCanonicalFinancialFacts(fd, metrics);
  assert.equal(/cash-to-liability|revenue growth|net income growth|EPS growth|cash growth/i.test(canonical), false);

  const verifiedFacts = buildVerifiedFacts(fd, metrics);
  const growthViolation = validateFinancialCandidates(
    "Fiscal 2026 revenue grew 20%.",
    verifiedFacts
  );
  assert.equal(growthViolation.valid, false);

  const cashRatioViolation = validateFinancialCandidates(
    "The cash-to-liability ratio was 50%.",
    verifiedFacts
  );
  assert.equal(cashRatioViolation.valid, false);
});
