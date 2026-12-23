/**
 * Phase 2 — Task 2.2: Calculate Financial Metrics Using Existing Verified Fields
 */

import test from "node:test";
import assert from "node:assert/strict";

import { getFinancialData, clearFinancialCache } from "../src/services/financialDataService.js";
import {
  calculateFinancialMetrics,
  calculateGrossProfitMargin,
  calculateOperatingProfitMargin,
  calculateRoeEndingEquity,
  calculateDebtToEquityRatio
} from "../src/services/financialMetricsService.js";
import { buildVerifiedFacts, validateFinancialCandidates } from "../src/utils/researchIntegrity.js";
import { formatCanonicalFinancialFacts } from "../src/prompts/researchPrompts.js";

const mkVerifiedMeta = (unit = "CURRENCY", currency = "USD", scale = "FULL") => ({
  unit,
  currency: unit === "SHARES" ? null : currency,
  scale,
  scaleVerification: "VERIFIED",
  scaleSource: "SYNTHETIC_TEST_FIXTURE",
  currencySource: unit === "SHARES" ? "MISSING" : "STATEMENT_REPORTED"
});

const FULL_FIELD_META = {
  revenue: mkVerifiedMeta("CURRENCY"),
  grossProfit: mkVerifiedMeta("CURRENCY"),
  operatingIncome: mkVerifiedMeta("CURRENCY"),
  netIncome: mkVerifiedMeta("CURRENCY"),
  eps: mkVerifiedMeta("CURRENCY_PER_SHARE"),
  totalAssets: mkVerifiedMeta("CURRENCY"),
  totalLiabilities: mkVerifiedMeta("CURRENCY"),
  totalShareholderEquity: mkVerifiedMeta("CURRENCY"),
  cashAndEquivalents: mkVerifiedMeta("CURRENCY"),
  totalDebt: mkVerifiedMeta("CURRENCY")
};

const MKT_META = {
  price: mkVerifiedMeta("CURRENCY_PER_SHARE")
};

const buildFinancialData = (periodOverrides = {}, fieldMetaOverrides = {}, rootOverrides = {}) => {
  const period = {
    fiscalDate: "2025-12-31",
    periodType: "Annual",
    currency: "USD",
    alignmentVerificationStatus: "VERIFIED",
    consolidated: true,
    revenue: 1000,
    grossProfit: 600,
    operatingIncome: 250,
    netIncome: 150,
    eps: 5,
    totalAssets: 2000,
    totalLiabilities: 800,
    totalShareholderEquity: 1200,
    cashAndEquivalents: 300,
    totalDebt: 400,
    incomeStatement: { fiscalDate: "2025-12-31", consolidated: true },
    balanceStatement: { fiscalDate: "2025-12-31", consolidated: true },
    fieldMetadata: { ...FULL_FIELD_META, ...fieldMetaOverrides },
    ...periodOverrides
  };

  return {
    company: { name: "Task Two Two Corp", ticker: "T22", currency: "USD" },
    market: { price: 100, currency: "USD", fieldMetadata: MKT_META },
    financials: {
      revenue: period.revenue,
      grossProfit: period.grossProfit,
      operatingIncome: period.operatingIncome,
      netIncome: period.netIncome,
      eps: period.eps,
      totalAssets: period.totalAssets,
      totalLiabilities: period.totalLiabilities,
      totalShareholderEquity: period.totalShareholderEquity,
      cashAndEquivalents: period.cashAndEquivalents,
      totalDebt: period.totalDebt,
      fieldMetadata: period.fieldMetadata,
      annualPeriods: [period]
    },
    periods: { fiscalDate: period.fiscalDate, periodType: period.periodType },
    metadata: { completeness: { complete: true, status: "COMPLETE", calculationGaps: [] } },
    ...rootOverrides
  };
};

test("1 & 2 & 3 & 4. Gross margin, operating margin, ROE (Ending Equity), and debt-to-equity compute accurately", () => {
  const metrics = calculateFinancialMetrics(buildFinancialData());

  // 600 / 1000 * 100 = 60
  assert.equal(metrics.grossProfitMargin, 60);
  assert.equal(metrics.current.grossProfitMargin, 60);
  assert.equal(metrics.annual[0].grossProfitMargin, 60);

  // 250 / 1000 * 100 = 25
  assert.equal(metrics.operatingProfitMargin, 25);
  assert.equal(metrics.current.operatingProfitMargin, 25);
  assert.equal(metrics.annual[0].operatingProfitMargin, 25);

  // 150 / 1200 * 100 = 12.5
  assert.equal(metrics.roeEndingEquity, 12.5);
  assert.equal(metrics.current.roeEndingEquity, 12.5);
  assert.equal(metrics.annual[0].roeEndingEquity, 12.5);

  // 400 / 1200 = 0.3333 (numeric ratio, not percentage)
  assert.equal(metrics.debtToEquityRatio, 0.3333);
  assert.equal(metrics.current.debtToEquityRatio, 0.3333);
  assert.equal(metrics.annual[0].debtToEquityRatio, 0.3333);

  // Zero debt is valid and produces 0 ratio
  const zeroDebtMetrics = calculateFinancialMetrics(buildFinancialData({ totalDebt: 0 }));
  assert.equal(zeroDebtMetrics.debtToEquityRatio, 0);
});

test("5. Negative net income produces negative ROE (Ending Equity)", () => {
  const metrics = calculateFinancialMetrics(buildFinancialData({ netIncome: -120 }));
  assert.equal(metrics.roeEndingEquity, -10);
  assert.equal(metrics.annual[0].roeEndingEquity, -10);
  assert.equal(calculateRoeEndingEquity(-120, 1200), -10);
});

test("6. Zero or negative revenue blocks gross and operating margin calculations", () => {
  const zeroRev = calculateFinancialMetrics(buildFinancialData({ revenue: 0 }));
  assert.equal(zeroRev.grossProfitMargin, null);
  assert.equal(zeroRev.operatingProfitMargin, null);
  assert.equal(zeroRev.annual[0].grossProfitMargin, null);
  assert.equal(zeroRev.annual[0].operatingProfitMargin, null);

  const negRev = calculateFinancialMetrics(buildFinancialData({ revenue: -500 }));
  assert.equal(negRev.grossProfitMargin, null);
  assert.equal(negRev.operatingProfitMargin, null);
  assert.equal(calculateGrossProfitMargin(100, 0), null);
  assert.equal(calculateOperatingProfitMargin(100, -10), null);
});

test("7 & 8. Zero/negative shareholder equity blocks ROE & debt-to-equity; negative debt is rejected", () => {
  const zeroEquity = calculateFinancialMetrics(buildFinancialData({ totalShareholderEquity: 0 }));
  assert.equal(zeroEquity.roeEndingEquity, null);
  assert.equal(zeroEquity.debtToEquityRatio, null);

  const negEquity = calculateFinancialMetrics(buildFinancialData({ totalShareholderEquity: -200 }));
  assert.equal(negEquity.roeEndingEquity, null);
  assert.equal(negEquity.debtToEquityRatio, null);

  const negDebt = calculateFinancialMetrics(buildFinancialData({ totalDebt: -50 }));
  assert.equal(negDebt.debtToEquityRatio, null);
  assert.equal(calculateDebtToEquityRatio(-50, 1000), null);
  // ROE remains unaffected by negative debt
  assert.equal(negDebt.roeEndingEquity, 12.5);
});

test("9. Missing optional source fields produce null (never zero)", () => {
  const metrics = calculateFinancialMetrics(
    buildFinancialData({
      grossProfit: null,
      operatingIncome: null,
      totalShareholderEquity: null,
      totalDebt: null
    })
  );

  assert.equal(metrics.grossProfitMargin, null);
  assert.equal(metrics.operatingProfitMargin, null);
  assert.equal(metrics.roeEndingEquity, null);
  assert.equal(metrics.debtToEquityRatio, null);
  assert.equal(metrics.annual[0].grossProfitMargin, null);
  assert.equal(metrics.annual[0].operatingProfitMargin, null);
  assert.equal(metrics.annual[0].roeEndingEquity, null);
  assert.equal(metrics.annual[0].debtToEquityRatio, null);
});

test("10. Mismatched currency blocks affected calculations while preserving unaffected metrics", () => {
  const metrics = calculateFinancialMetrics(
    buildFinancialData({}, {
      grossProfit: mkVerifiedMeta("CURRENCY", "EUR"),
      totalDebt: mkVerifiedMeta("CURRENCY", "EUR")
    })
  );

  assert.equal(metrics.grossProfitMargin, null);
  assert.equal(metrics.debtToEquityRatio, null);
  // Operating margin (USD/USD) and ROE (USD/USD) remain valid
  assert.equal(metrics.operatingProfitMargin, 25);
  assert.equal(metrics.roeEndingEquity, 12.5);
});

test("11. Unverified or incompatible scale blocks affected calculations", () => {
  const metrics = calculateFinancialMetrics(
    buildFinancialData({}, {
      operatingIncome: {
        unit: "CURRENCY",
        currency: "USD",
        scale: "UNKNOWN",
        scaleVerification: "UNVERIFIED",
        scaleSource: "",
        currencySource: "STATEMENT_REPORTED"
      },
      totalShareholderEquity: mkVerifiedMeta("CURRENCY", "USD", "MILLIONS")
    })
  );

  assert.equal(metrics.operatingProfitMargin, null);
  assert.equal(metrics.roeEndingEquity, null);
  assert.equal(metrics.debtToEquityRatio, null);
  // Gross margin (FULL vs FULL) remains valid
  assert.equal(metrics.grossProfitMargin, 60);
});

test("12 & 13. Incompatible fiscal periods, incompatible consolidation bases, and Quarterly/YTD/Unknown periods are excluded", () => {
  const incompatibleAlignment = calculateFinancialMetrics(
    buildFinancialData({ alignmentVerificationStatus: "INCOMPATIBLE" })
  );
  assert.equal(incompatibleAlignment.grossProfitMargin, null);
  assert.equal(incompatibleAlignment.operatingProfitMargin, null);
  assert.equal(incompatibleAlignment.roeEndingEquity, null);
  assert.equal(incompatibleAlignment.debtToEquityRatio, null);

  const incompatibleConsolidation = calculateFinancialMetrics(
    buildFinancialData({
      incomeStatement: { fiscalDate: "2025-12-31", consolidated: true },
      balanceStatement: { fiscalDate: "2025-12-31", consolidated: false }
    })
  );
  assert.equal(incompatibleConsolidation.grossProfitMargin, null);
  assert.equal(incompatibleConsolidation.roeEndingEquity, null);

  for (const periodType of ["Quarterly", "YTD", "Unknown"]) {
    const nonAnnual = calculateFinancialMetrics(buildFinancialData({ periodType }));
    assert.equal(nonAnnual.grossProfitMargin, null, `${periodType} must block grossProfitMargin`);
    assert.equal(nonAnnual.operatingProfitMargin, null, `${periodType} must block operatingProfitMargin`);
    assert.equal(nonAnnual.roeEndingEquity, null, `${periodType} must block roeEndingEquity`);
    assert.equal(nonAnnual.debtToEquityRatio, null, `${periodType} must block debtToEquityRatio`);
  }
});

test("14. End-to-end getFinancialData preserves Phase 1 completeness and computes Task 2.2 metrics", async () => {
  clearFinancialCache();
  const financialData = await getFinancialData("T22", {
    adapter: {
      fetchFinancialBundle: async () => ({
        provider: "Financial Modeling Prep",
        providerSymbol: "T22",
        retrievedAt: "2026-11-26T12:00:00.000Z",
        identity: { name: "Task Two Two Corp", ticker: "T22", providerSymbol: "T22", currency: "USD", industry: "Technology Services", sector: "Technology" },
        quote: { price: 100, currency: "USD", fieldMetadata: MKT_META },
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
              grossProfit: 600,
              operatingIncome: 250,
              netIncome: 150,
              eps: 5,
              fieldMetadata: FULL_FIELD_META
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
              totalShareholderEquity: 1200,
              cashAndEquivalents: 300,
              totalDebt: 400,
              fieldMetadata: FULL_FIELD_META
            }
          ],
          cashFlowStatements: []
        }
      })
    }
  });

  assert.equal(financialData.metadata.completeness.complete, true);
  const metrics = calculateFinancialMetrics(financialData);

  // Existing Phase 1 metrics unchanged
  assert.equal(metrics.netProfitMargin, 0.15);
  assert.equal(metrics.returnOnAssets, 0.075);
  assert.equal(metrics.liabilityToAssetRatio, 0.4);
  assert.equal(Object.hasOwn(metrics, "cashToLiabilityRatio"), false);
  assert.equal(metrics.peRatio, 20);

  // New Task 2.2 metrics
  assert.equal(metrics.grossProfitMargin, 60);
  assert.equal(metrics.operatingProfitMargin, 25);
  assert.equal(metrics.roeEndingEquity, 12.5);
  assert.equal(metrics.debtToEquityRatio, 0.3333);
  clearFinancialCache();
});

test("15. Research integrity & prompts recognize verified new metrics and reject unavailable/unverified ones", () => {
  const data = buildFinancialData();
  const metrics = calculateFinancialMetrics(data);
  const facts = buildVerifiedFacts(data, metrics);

  for (const field of ["grossProfitMargin", "operatingProfitMargin", "roeEndingEquity", "debtToEquityRatio"]) {
    assert.ok(facts.some((f) => f.field === field && !f.fiscalDate), `Missing current fact for ${field}`);
    assert.ok(facts.some((f) => f.field === field && f.fiscalDate === "2025-12-31"), `Missing annual fact for ${field}`);
  }

  const canonicalPromptText = formatCanonicalFinancialFacts(data, metrics);
  assert.ok(canonicalPromptText.includes("Current gross profit margin was 60.00%."));
  assert.ok(canonicalPromptText.includes("Current operating profit margin was 25.00%."));
  assert.ok(canonicalPromptText.includes("Current ROE (Ending Equity) was 12.50%."));
  assert.ok(canonicalPromptText.includes("Current debt-to-equity ratio was 0.3333."));

  const validValidation = validateFinancialCandidates(canonicalPromptText, facts);
  assert.equal(validValidation.valid, true);

  // Unavailable/unverified metrics must NOT become verified facts
  const unverifiedData = buildFinancialData({}, {
    grossProfit: {
      unit: "CURRENCY",
      currency: "USD",
      scale: "UNKNOWN",
      scaleVerification: "UNVERIFIED",
      scaleSource: "",
      currencySource: "STATEMENT_REPORTED"
    },
    totalDebt: mkVerifiedMeta("CURRENCY", "EUR")
  });
  const unverifiedMetrics = calculateFinancialMetrics(unverifiedData);
  const unverifiedFacts = buildVerifiedFacts(unverifiedData, unverifiedMetrics);

  assert.equal(unverifiedFacts.some((f) => f.field === "grossProfitMargin"), false);
  assert.equal(unverifiedFacts.some((f) => f.field === "debtToEquityRatio"), false);

  const fabricatedClaim = validateFinancialCandidates("In 2025, gross profit margin was 60.00%.", unverifiedFacts);
  assert.equal(fabricatedClaim.valid, false);
});
