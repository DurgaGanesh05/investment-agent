/**
 * Phase 2 — Task 2.5: Working Capital Metrics
 */

import test from "node:test";
import assert from "node:assert/strict";

import { getFinancialData, clearFinancialCache } from "../src/services/financialDataService.js";
import {
  calculateFinancialMetrics,
  calculateCurrentRatio,
  calculateWorkingCapital
} from "../src/services/financialMetricsService.js";
import { buildVerifiedFacts, validateFinancialCandidates } from "../src/utils/researchIntegrity.js";
import { formatCanonicalFinancialFacts } from "../src/prompts/researchPrompts.js";
import { normalizeFinancialBundle } from "../src/services/financial/financialNormalizationService.js";
import { CombinedAnalysisSchema, validateNodeOutput } from "../src/schemas/researchSchemas.js";
import { validateWorkflowInputs } from "../src/langgraph/investmentResearchGraph.js";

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
  totalCurrentAssets: mkVerifiedMeta("CURRENCY"),
  totalLiabilities: mkVerifiedMeta("CURRENCY"),
  totalCurrentLiabilities: mkVerifiedMeta("CURRENCY"),
  totalShareholderEquity: mkVerifiedMeta("CURRENCY"),
  cashAndEquivalents: mkVerifiedMeta("CURRENCY"),
  totalDebt: mkVerifiedMeta("CURRENCY"),
  operatingCashFlow: mkVerifiedMeta("CURRENCY"),
  freeCashFlow: mkVerifiedMeta("CURRENCY")
};

const MKT_META = {
  price: mkVerifiedMeta("CURRENCY_PER_SHARE")
};

const buildWorkingCapitalFinancialData = (periodOverrides = {}, fieldMetaOverrides = {}) => {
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
    totalCurrentAssets: 700,
    totalLiabilities: 800,
    totalCurrentLiabilities: 350,
    totalShareholderEquity: 1200,
    cashAndEquivalents: 300,
    totalDebt: 400,
    operatingCashFlow: 280,
    freeCashFlow: 230,
    incomeStatement: { fiscalDate: "2025-12-31", consolidated: true },
    balanceStatement: { fiscalDate: "2025-12-31", consolidated: true },
    cashFlowStatement: { fiscalDate: "2025-12-31", consolidated: true, usable: true },
    fieldMetadata: { ...FULL_FIELD_META, ...fieldMetaOverrides },
    ...periodOverrides
  };

  return {
    company: { name: "Task Two Five Corp", ticker: "T25", currency: "USD" },
    market: { price: 100, currency: "USD", fieldMetadata: MKT_META },
    financials: {
      revenue: period.revenue,
      grossProfit: period.grossProfit,
      operatingIncome: period.operatingIncome,
      netIncome: period.netIncome,
      eps: period.eps,
      totalAssets: period.totalAssets,
      totalCurrentAssets: period.totalCurrentAssets,
      totalLiabilities: period.totalLiabilities,
      totalCurrentLiabilities: period.totalCurrentLiabilities,
      totalShareholderEquity: period.totalShareholderEquity,
      cashAndEquivalents: period.cashAndEquivalents,
      totalDebt: period.totalDebt,
      operatingCashFlow: period.operatingCashFlow,
      freeCashFlow: period.freeCashFlow,
      fieldMetadata: period.fieldMetadata,
      annualPeriods: [period]
    },
    periods: { fiscalDate: period.fiscalDate, periodType: period.periodType },
    metadata: { completeness: { complete: true, status: "COMPLETE", calculationGaps: [] } }
  };
};

test("1 & 2. Correct current ratio and positive, zero, and negative working capital", () => {
  const positive = calculateFinancialMetrics(buildWorkingCapitalFinancialData());
  assert.equal(positive.currentRatio, 2);
  assert.equal(positive.current.currentRatio, 2);
  assert.equal(positive.annual[0].currentRatio, 2);
  assert.equal(positive.workingCapital, 350);
  assert.equal(positive.current.workingCapital, 350);
  assert.equal(positive.annual[0].workingCapital, 350);

  const zeroWc = calculateFinancialMetrics(
    buildWorkingCapitalFinancialData({ totalCurrentAssets: 350, totalCurrentLiabilities: 350 })
  );
  assert.equal(zeroWc.currentRatio, 1);
  assert.equal(zeroWc.workingCapital, 0);

  const negativeWc = calculateFinancialMetrics(
    buildWorkingCapitalFinancialData({ totalCurrentAssets: 250, totalCurrentLiabilities: 400 })
  );
  assert.equal(negativeWc.currentRatio, 0.625);
  assert.equal(negativeWc.workingCapital, -150);
  assert.equal(negativeWc.annual[0].workingCapital, -150);
});

test("3 & 4. Zero/negative current liabilities and negative current assets block current ratio while working capital obeys finite rules", () => {
  const zeroLiab = calculateFinancialMetrics(
    buildWorkingCapitalFinancialData({ totalCurrentAssets: 500, totalCurrentLiabilities: 0 })
  );
  assert.equal(zeroLiab.currentRatio, null);
  assert.equal(zeroLiab.workingCapital, 500);

  const negLiab = calculateFinancialMetrics(
    buildWorkingCapitalFinancialData({ totalCurrentAssets: 500, totalCurrentLiabilities: -100 })
  );
  assert.equal(negLiab.currentRatio, null);

  const negAssets = calculateFinancialMetrics(
    buildWorkingCapitalFinancialData({ totalCurrentAssets: -50, totalCurrentLiabilities: 200 })
  );
  assert.equal(negAssets.currentRatio, null);
  assert.equal(negAssets.workingCapital, -250);

  assert.equal(calculateCurrentRatio(500, 0), null);
  assert.equal(calculateCurrentRatio(-1, 100), null);
  assert.equal(calculateWorkingCapital(-50, 200), -250);
});

test("5 & 6. Missing values return null (never zero) and never fall back to totalLiabilities", () => {
  const missingBoth = calculateFinancialMetrics(
    buildWorkingCapitalFinancialData({ totalCurrentAssets: null, totalCurrentLiabilities: null })
  );
  assert.equal(missingBoth.currentRatio, null);
  assert.equal(missingBoth.workingCapital, null);

  const missingLiab = calculateFinancialMetrics(
    buildWorkingCapitalFinancialData({ totalCurrentAssets: 700, totalCurrentLiabilities: null, totalLiabilities: 800 })
  );
  assert.equal(missingLiab.currentRatio, null);
  assert.equal(missingLiab.workingCapital, null);
});

test("7 & 8. Currency mismatch and unverified/mismatched scale block both working capital metrics", () => {
  const currencyMismatch = calculateFinancialMetrics(
    buildWorkingCapitalFinancialData({}, {
      totalCurrentLiabilities: mkVerifiedMeta("CURRENCY", "EUR")
    })
  );
  assert.equal(currencyMismatch.currentRatio, null);
  assert.equal(currencyMismatch.workingCapital, null);

  const unverifiedScale = calculateFinancialMetrics(
    buildWorkingCapitalFinancialData({}, {
      totalCurrentAssets: {
        unit: "CURRENCY",
        currency: "USD",
        scale: "UNKNOWN",
        scaleVerification: "UNVERIFIED",
        scaleSource: "",
        currencySource: "STATEMENT_REPORTED"
      }
    })
  );
  assert.equal(unverifiedScale.currentRatio, null);
  assert.equal(unverifiedScale.workingCapital, null);

  const mismatchedScale = calculateFinancialMetrics(
    buildWorkingCapitalFinancialData({}, {
      totalCurrentAssets: mkVerifiedMeta("CURRENCY", "USD", "MILLIONS")
    })
  );
  assert.equal(mismatchedScale.currentRatio, null);
  assert.equal(mismatchedScale.workingCapital, null);
});

test("9 & 10 & 11. Non-Annual or invalid BAL fiscal dates are blocked; BAL-only metrics remain independent of INC/BAL alignment and consolidation mismatches", () => {
  const incompatibleAlignment = calculateFinancialMetrics(
    buildWorkingCapitalFinancialData({ alignmentVerificationStatus: "INCOMPATIBLE" })
  );
  assert.equal(incompatibleAlignment.currentRatio, 2);
  assert.equal(incompatibleAlignment.workingCapital, 350);

  const incompatibleCons = calculateFinancialMetrics(
    buildWorkingCapitalFinancialData({
      incomeStatement: { fiscalDate: "2025-12-31", consolidated: true },
      balanceStatement: { fiscalDate: "2025-12-31", consolidated: false }
    })
  );
  assert.equal(incompatibleCons.currentRatio, 2);
  assert.equal(incompatibleCons.workingCapital, 350);

  const nonAnnualBal = calculateFinancialMetrics(
    buildWorkingCapitalFinancialData({
      balanceStatement: { fiscalDate: "2025-12-31", periodType: "Quarterly", consolidated: true }
    })
  );
  assert.equal(nonAnnualBal.currentRatio, null);
  assert.equal(nonAnnualBal.workingCapital, null);

  const missingBalDate = calculateFinancialMetrics(
    buildWorkingCapitalFinancialData({
      balanceStatement: { fiscalDate: null, periodType: "Annual", consolidated: true }
    })
  );
  assert.equal(missingBalDate.currentRatio, null);
  assert.equal(missingBalDate.workingCapital, null);

  const unknownConsInput = buildWorkingCapitalFinancialData({
    consolidated: null,
    reportingBasis: "UNKNOWN",
    alignmentVerificationStatus: "UNVERIFIED",
    incomeStatement: { fiscalDate: "2025-12-31", consolidated: null },
    balanceStatement: { fiscalDate: "2025-12-31", consolidated: null }
  });
  const unknownCons = calculateFinancialMetrics(unknownConsInput);
  assert.equal(unknownCons.currentRatio, 2);
  assert.equal(unknownCons.workingCapital, 350);
  assert.equal(unknownCons.metricMetadata.current.currentRatio.reportingBasis, "UNKNOWN");
  assert.equal(unknownCons.metricMetadata.current.workingCapital.reportingBasis, "UNKNOWN");
  assert.equal(unknownCons.metricMetadata.annual[0].currentRatio.reportingBasis, "UNKNOWN");
  assert.equal(unknownConsInput.financials.annualPeriods[0].consolidated, null);

  for (const periodType of ["Quarterly", "YTD", "Unknown"]) {
    const nonAnnual = calculateFinancialMetrics(buildWorkingCapitalFinancialData({ periodType }));
    assert.equal(nonAnnual.currentRatio, null);
    assert.equal(nonAnnual.workingCapital, null);
  }

  // UNVERIFIED alignment (e.g. missing reportingPeriod on income) still computes same-balance-sheet working capital metrics
  const unverifiedAlign = calculateFinancialMetrics(
    buildWorkingCapitalFinancialData({ alignmentVerificationStatus: "UNVERIFIED", consolidated: true })
  );
  assert.equal(unverifiedAlign.currentRatio, 2);
  assert.equal(unverifiedAlign.workingCapital, 350);
});

test("12 & 13 & 14. End-to-end getFinancialData, research integrity, and prompt output integrate working capital metrics without altering Tasks 2.2-2.4", async () => {
  clearFinancialCache();
  const legacy = await getFinancialData("T25", {
    adapter: {
      fetchFinancialBundle: async () => ({
        provider: "Financial Modeling Prep",
        providerSymbol: "T25",
        retrievedAt: "2026-11-26T12:00:00.000Z",
        identity: { name: "Task Two Five Corp", ticker: "T25", providerSymbol: "T25", currency: "USD" },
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
              totalCurrentAssets: 700,
              totalLiabilities: 800,
              totalCurrentLiabilities: 350,
              totalShareholderEquity: 1200,
              cashAndEquivalents: 300,
              totalDebt: 400,
              fieldMetadata: FULL_FIELD_META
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
              operatingCashFlow: 280,
              capitalExpenditures: -50,
              freeCashFlow: 230,
              fieldMetadata: FULL_FIELD_META
            }
          ]
        }
      })
    }
  });

  const metrics = calculateFinancialMetrics(legacy);
  assert.equal(metrics.currentRatio, 2);
  assert.equal(metrics.workingCapital, 350);
  // Task 2.2 intact; retired cash-flow metric absent
  assert.equal(metrics.grossProfitMargin, 60);
  assert.equal(Object.hasOwn(metrics.current, "operatingCashFlowMargin"), false);

  const facts = buildVerifiedFacts(legacy, metrics);
  for (const field of ["currentRatio", "workingCapital"]) {
    assert.ok(facts.some((f) => f.field === field && !f.fiscalDate && f.reportingBasis === "CONSOLIDATED"), `Missing current fact for ${field}`);
    assert.ok(facts.some((f) => f.field === field && f.fiscalDate === "2025-12-31" && f.reportingBasis === "CONSOLIDATED"), `Missing annual fact for ${field}`);
  }

  const promptText = formatCanonicalFinancialFacts(legacy, metrics);
  assert.ok(promptText.includes("The current ratio was 2 (consolidated basis)."));
  assert.ok(promptText.includes("Current working capital was 350 (consolidated basis)."));
  assert.equal(promptText.includes("working capital was $"), false);

  const valid = validateFinancialCandidates(promptText, facts);
  assert.equal(valid.valid, true);

  // Unknown reporting basis: computes metrics, qualifies prompt, and rejects consolidated/standalone claims
  const unknownBasisData = buildWorkingCapitalFinancialData({
    consolidated: null,
    reportingBasis: "UNKNOWN",
    alignmentVerificationStatus: "UNVERIFIED",
    incomeStatement: { fiscalDate: "2025-12-31", consolidated: null },
    balanceStatement: { fiscalDate: "2025-12-31", consolidated: null }
  });
  const unknownBasisMetrics = calculateFinancialMetrics(unknownBasisData);
  const unknownBasisFacts = buildVerifiedFacts(unknownBasisData, unknownBasisMetrics);
  assert.ok(unknownBasisFacts.some((f) => f.field === "currentRatio" && f.reportingBasis === "UNKNOWN"));
  assert.ok(unknownBasisFacts.some((f) => f.field === "workingCapital" && f.reportingBasis === "UNKNOWN"));
  const unknownPrompt = formatCanonicalFinancialFacts(unknownBasisData, unknownBasisMetrics);
  assert.ok(unknownPrompt.includes("The current ratio was 2 (reporting basis unknown)."));
  assert.ok(unknownPrompt.includes("Current working capital was 350 (reporting basis unknown)."));
  assert.equal(validateFinancialCandidates(unknownPrompt, unknownBasisFacts).valid, true);
  assert.equal(
    validateFinancialCandidates("The current ratio was 2 on a consolidated basis.", unknownBasisFacts).valid,
    false
  );
  assert.equal(
    validateFinancialCandidates("Standalone working capital was 350.", unknownBasisFacts).valid,
    false
  );

  // Unverified underlying metadata cannot pass integrity registration even if metrics object is tampered
  const unverifiedMeta = buildWorkingCapitalFinancialData(
    { consolidated: null, alignmentVerificationStatus: "UNVERIFIED" },
    { totalCurrentAssets: { unit: "CURRENCY", currency: "USD", scale: "UNKNOWN", scaleVerification: "UNVERIFIED" } }
  );
  const tamperedMetrics = { ...unknownBasisMetrics };
  const unverifiedFacts = buildVerifiedFacts(unverifiedMeta, tamperedMetrics);
  assert.equal(unverifiedFacts.some((f) => f.field === "currentRatio"), false);
  assert.equal(unverifiedFacts.some((f) => f.field === "workingCapital"), false);
  assert.equal(
    validateFinancialCandidates("In 2025, the current ratio was 2.0x.", unverifiedFacts).valid,
    false
  );
  assert.equal(
    validateFinancialCandidates("In 2025, working capital was $350 million.", unverifiedFacts).valid,
    false
  );
  clearFinancialCache();
});

test("15. End-to-end BAL-only production path computes currentRatio and workingCapital when INC is missing, date-mismatched, or consolidation-mismatched", async () => {
  const runBalOnlyScenario = async ({ incomeStatements, balanceStatements }) => {
    clearFinancialCache();
    return getFinancialData("BALONLY", {
      adapter: {
        fetchFinancialBundle: async () => ({
          provider: "IndianAPI",
          providerSymbol: "BALONLY",
          retrievedAt: "2026-11-26T12:00:00.000Z",
          identity: { name: "Bal Only Corp", ticker: "BALONLY", providerSymbol: "BALONLY", currency: "USD" },
          quote: { price: 100, currency: "USD", fieldMetadata: MKT_META },
          statements: {
            incomeStatements,
            balanceSheets: balanceStatements,
            cashFlowStatements: []
          }
        })
      }
    });
  };

  const validBal = {
    fiscalDate: "2025-12-31",
    periodType: "FY",
    financialYear: 2025,
    consolidated: null,
    currency: "USD",
    totalAssets: 2000,
    totalCurrentAssets: 700,
    totalLiabilities: 800,
    totalCurrentLiabilities: 350,
    totalShareholderEquity: 1200,
    fieldMetadata: FULL_FIELD_META
  };

  // 1. Missing INC
  const noInc = await runBalOnlyScenario({ incomeStatements: [], balanceStatements: [validBal] });
  assert.equal(noInc.financials.annualPeriods.length, 0);
  assert.equal(noInc.financials.balanceSheetAnnualPeriods.length, 1);
  assert.equal(noInc.metadata.completeness.status, "INCOMPLETE");
  const noIncMetrics = calculateFinancialMetrics(noInc);
  assert.equal(noIncMetrics.currentRatio, 2);
  assert.equal(noIncMetrics.workingCapital, 350);
  assert.equal(noIncMetrics.netProfitMargin, null);
  assert.equal(noIncMetrics.metricMetadata.current.currentRatio.reportingBasis, "UNKNOWN");

  // 2. INC and BAL fiscal dates differ
  const dateMismatch = await runBalOnlyScenario({
    incomeStatements: [
      {
        fiscalDate: "2024-12-31",
        periodType: "FY",
        financialYear: 2024,
        consolidated: true,
        currency: "USD",
        revenue: 1000,
        netIncome: 150,
        eps: 5,
        fieldMetadata: FULL_FIELD_META
      }
    ],
    balanceStatements: [validBal]
  });
  assert.equal(dateMismatch.financials.annualPeriods.length, 0);
  const dateMismatchMetrics = calculateFinancialMetrics(dateMismatch);
  assert.equal(dateMismatchMetrics.currentRatio, 2);
  assert.equal(dateMismatchMetrics.workingCapital, 350);
  assert.equal(dateMismatchMetrics.netProfitMargin, null);

  // 3. INC consolidated vs BAL standalone -> BAL-only computes with STANDALONE reportingBasis; consolidated claim rejected
  const consMismatch = await runBalOnlyScenario({
    incomeStatements: [
      {
        fiscalDate: "2025-12-31",
        periodType: "FY",
        financialYear: 2025,
        consolidated: true,
        currency: "USD",
        revenue: 1000,
        netIncome: 150,
        eps: 5,
        fieldMetadata: FULL_FIELD_META
      }
    ],
    balanceStatements: [{ ...validBal, consolidated: false }]
  });
  assert.equal(consMismatch.financials.annualPeriods.length, 0);
  assert.equal(consMismatch.metadata.completeness.alignmentVerificationStatus, "INCOMPATIBLE");
  const consMismatchMetrics = calculateFinancialMetrics(consMismatch);
  assert.equal(consMismatchMetrics.currentRatio, 2);
  assert.equal(consMismatchMetrics.workingCapital, 350);
  assert.equal(consMismatchMetrics.netProfitMargin, null);
  assert.equal(consMismatchMetrics.metricMetadata.current.currentRatio.reportingBasis, "STANDALONE");
  const consMismatchFacts = buildVerifiedFacts(consMismatch, consMismatchMetrics);
  assert.ok(consMismatchFacts.some((f) => f.field === "currentRatio" && f.reportingBasis === "STANDALONE"));
  assert.equal(validateFinancialCandidates("The current ratio was 2 on a consolidated basis.", consMismatchFacts).valid, false);
  const consMismatchPrompt = formatCanonicalFinancialFacts(consMismatch, consMismatchMetrics);
  assert.ok(consMismatchPrompt.includes("The current ratio was 2 (standalone basis)."));

  // 4. Multi-period independent reportingBasis (2025 UNKNOWN vs 2024 CONSOLIDATED)
  const multiBasis = await runBalOnlyScenario({
    incomeStatements: [],
    balanceStatements: [
      validBal,
      { ...validBal, fiscalDate: "2024-12-31", financialYear: 2024, consolidated: true, totalCurrentAssets: 900, totalCurrentLiabilities: 300 }
    ]
  });
  const multiMetrics = calculateFinancialMetrics(multiBasis);
  assert.equal(multiMetrics.metricMetadata.annual[0].currentRatio.reportingBasis, "UNKNOWN");
  assert.equal(multiMetrics.metricMetadata.annual[1].currentRatio.reportingBasis, "CONSOLIDATED");
  assert.equal(multiMetrics.annual[0].currentRatio, 2);
  assert.equal(multiMetrics.annual[1].currentRatio, 3);
  clearFinancialCache();
});

test("16. Unified annual metric timeline includes newest and multiple BAL-only years without polluting annualPeriods", async () => {
  clearFinancialCache();
  const incRecord = (fiscalDate, consolidated = true) => ({
    fiscalDate,
    periodType: "FY",
    reportingPeriodStart: `${fiscalDate.slice(0, 4)}-01-01`,
    reportingPeriodEnd: fiscalDate,
    financialYear: Number(fiscalDate.slice(0, 4)),
    consolidated,
    currency: "USD",
    revenue: 1000,
    grossProfit: 600,
    operatingIncome: 250,
    netIncome: 150,
    eps: 5,
    fieldMetadata: FULL_FIELD_META
  });
  const balRecord = (fiscalDate, currentAssets, currentLiabilities, consolidated = null) => ({
    fiscalDate,
    periodType: "FY",
    financialYear: Number(fiscalDate.slice(0, 4)),
    consolidated,
    currency: "USD",
    totalAssets: 2000,
    totalCurrentAssets: currentAssets,
    totalLiabilities: 800,
    totalCurrentLiabilities: currentLiabilities,
    totalShareholderEquity: 1200,
    fieldMetadata: FULL_FIELD_META
  });

  const legacy = await getFinancialData("UNIFIED", {
    adapter: {
      fetchFinancialBundle: async () => ({
        provider: "IndianAPI",
        providerSymbol: "UNIFIED",
        retrievedAt: "2026-11-26T12:00:00.000Z",
        identity: { name: "Unified Corp", ticker: "UNIFIED", providerSymbol: "UNIFIED", currency: "USD" },
        quote: { price: 100, currency: "USD", fieldMetadata: MKT_META },
        statements: {
          // 2025 missing INC, 2024 date-mismatched INC (2024-06-30), 2023 & 2022 compatible
          incomeStatements: [
            incRecord("2024-06-30", true),
            incRecord("2023-03-31", true),
            incRecord("2022-03-31", true)
          ],
          balanceSheets: [
            balRecord("2025-03-31", 900, 300, null),
            balRecord("2024-03-31", 800, 400, false),
            balRecord("2023-03-31", 700, 350, true),
            balRecord("2022-03-31", 600, 300, true)
          ],
          cashFlowStatements: []
        }
      })
    }
  });

  // annualPeriods remains strictly compatible INC/BAL pairs (2023 & 2022 only)
  assert.deepEqual(
    legacy.financials.annualPeriods.map((p) => p.fiscalDate),
    ["2023-03-31", "2022-03-31"]
  );
  // balanceSheetAnnualPeriods retains all 4 Annual BAL dates newest-first
  assert.deepEqual(
    legacy.financials.balanceSheetAnnualPeriods.map((p) => p.fiscalDate),
    ["2025-03-31", "2024-03-31", "2023-03-31", "2022-03-31"]
  );

  const metrics = calculateFinancialMetrics(legacy);
  // Current agrees with newest BAL (2025-03-31)
  assert.equal(metrics.currentRatio, 3);
  assert.equal(metrics.workingCapital, 600);
  assert.equal(metrics.metricMetadata.current.currentRatio.reportingBasis, "UNKNOWN");

  // Annual timeline includes all 4 BAL dates newest-first
  assert.deepEqual(
    metrics.annual.map((p) => p.fiscalDate),
    ["2025-03-31", "2024-03-31", "2023-03-31", "2022-03-31"]
  );
  // 2025 & 2024 (BAL-only): BAL metrics computed, cross-statement metrics null
  assert.equal(metrics.annual[0].currentRatio, 3);
  assert.equal(metrics.annual[0].workingCapital, 600);
  assert.equal(metrics.annual[0].netProfitMargin, null);
  assert.equal(metrics.annual[1].currentRatio, 2);
  assert.equal(metrics.annual[1].workingCapital, 400);
  assert.equal(metrics.annual[1].netProfitMargin, null);
  // 2023 & 2022: both BAL and cross-statement metrics computed
  assert.equal(metrics.annual[2].currentRatio, 2);
  assert.equal(metrics.annual[2].netProfitMargin, 0.15);
  assert.equal(metrics.annual[3].currentRatio, 2);
  assert.equal(metrics.annual[3].netProfitMargin, 0.15);

  assert.deepEqual(
    metrics.metricMetadata.annual.map((m) => [m.fiscalDate, m.currentRatio.reportingBasis]),
    [
      ["2025-03-31", "UNKNOWN"],
      ["2024-03-31", "STANDALONE"],
      ["2023-03-31", "CONSOLIDATED"],
      ["2022-03-31", "CONSOLIDATED"]
    ]
  );
  clearFinancialCache();
});

test("17. Unsorted balanceSheetAnnualPeriods produces identical current/annual metrics and verified facts as sorted input", () => {
  const mkBal = (fiscalDate, assets, liabilities, consolidated) => ({
    fiscalDate,
    periodType: "Annual",
    currency: "USD",
    reportingBasis: consolidated === true ? "CONSOLIDATED" : consolidated === false ? "STANDALONE" : "UNKNOWN",
    consolidated,
    totalAssets: 2000,
    totalCurrentAssets: assets,
    totalLiabilities: 800,
    totalCurrentLiabilities: liabilities,
    fieldMetadata: FULL_FIELD_META
  });

  const sortedData = buildWorkingCapitalFinancialData();
  sortedData.financials.balanceSheetAnnualPeriods = [
    mkBal("2025-12-31", 900, 300, null),
    mkBal("2024-12-31", 800, 400, false),
    mkBal("2023-12-31", 700, 350, true)
  ];

  const unsortedData = buildWorkingCapitalFinancialData();
  unsortedData.financials.balanceSheetAnnualPeriods = [
    mkBal("2023-12-31", 700, 350, true),
    mkBal("2025-12-31", 900, 300, null),
    mkBal("2024-12-31", 800, 400, false)
  ];

  const sortedMetrics = calculateFinancialMetrics(sortedData);
  const unsortedMetrics = calculateFinancialMetrics(unsortedData);

  assert.deepEqual(unsortedMetrics.current, sortedMetrics.current);
  assert.deepEqual(unsortedMetrics.annual, sortedMetrics.annual);
  assert.deepEqual(unsortedMetrics.metricMetadata, sortedMetrics.metricMetadata);

  const sortedFacts = buildVerifiedFacts(sortedData, sortedMetrics);
  const unsortedFacts = buildVerifiedFacts(unsortedData, unsortedMetrics);
  assert.deepEqual(unsortedFacts, sortedFacts);
  assert.equal(unsortedFacts.find((f) => f.field === "currentRatio" && !f.fiscalDate)?.canonicalValue, 3);
  assert.equal(unsortedFacts.find((f) => f.field === "currentRatio" && f.fiscalDate === "2024-12-31")?.reportingBasis, "STANDALONE");
});

test("18. Duplicate BAL record integrity: exact dedup, eligible-over-ineligible, conflicting fail-closed, basis priority, and invalid-date exclusion", () => {
  const mkRawBundle = (balanceSheets) => ({
    provider: "IndianAPI",
    providerSymbol: "DUPBAL",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Dup Bal Corp", ticker: "DUPBAL", providerSymbol: "DUPBAL", currency: "USD" },
    quote: { price: 100, currency: "USD", fieldMetadata: MKT_META },
    statements: {
      incomeStatements: [],
      balanceSheets,
      cashFlowStatements: []
    }
  });

  const validBal = (overrides = {}) => ({
    fiscalDate: "2025-12-31",
    periodType: "FY",
    financialYear: 2025,
    consolidated: null,
    currency: "USD",
    totalAssets: 2000,
    totalCurrentAssets: 700,
    totalLiabilities: 800,
    totalCurrentLiabilities: 350,
    totalShareholderEquity: 1200,
    fieldMetadata: FULL_FIELD_META,
    ...overrides
  });

  // Case A: Exact duplicates -> deduplicated cleanly
  const exactNorm = normalizeFinancialBundle(mkRawBundle([validBal(), validBal()]));
  assert.equal(exactNorm.statements.balanceSheets.length, 1);
  assert.equal(exactNorm.statements.balanceSheets[0].balConflict, undefined);

  // Case B: One eligible + one ineligible (missing totalCurrentAssets) -> eligible selected
  const oneEligibleNorm = normalizeFinancialBundle(
    mkRawBundle([validBal({ totalCurrentAssets: null }), validBal()])
  );
  assert.equal(oneEligibleNorm.statements.balanceSheets.length, 1);
  assert.equal(oneEligibleNorm.statements.balanceSheets[0].totalCurrentAssets, 700);
  assert.equal(oneEligibleNorm.statements.balanceSheets[0].balConflict, undefined);

  // Case C: Conflicting eligible duplicates (value conflict) -> fail closed with diagnostic
  const conflictNorm = normalizeFinancialBundle(
    mkRawBundle([validBal({ totalCurrentAssets: 700 }), validBal({ totalCurrentAssets: 900 })])
  );
  assert.equal(conflictNorm.statements.balanceSheets[0].balConflict, true);
  assert.ok(conflictNorm.statements.balanceSheets[0].balConflictReason.includes("2025-12-31"));
  assert.ok(conflictNorm.metadata.completeness.calculationGaps.some((g) => g.includes("conflicting duplicate BAL records for 2025-12-31")));
  assert.equal(conflictNorm.metadata.completeness.calculationGaps.some((g) => g.includes("totalShareholderEquity")), false);

  // Case C2: Currency or scale mismatch between eligible duplicates -> fail closed
  assert.throws(() => normalizeFinancialBundle(
    mkRawBundle([
      validBal({ currency: "USD" }),
      validBal({ currency: "INR", fieldMetadata: { ...FULL_FIELD_META, totalCurrentAssets: mkVerifiedMeta("CURRENCY", "INR"), totalCurrentLiabilities: mkVerifiedMeta("CURRENCY", "INR") } })
    ])
  ), error => error.code === "FINANCIAL_DATA_INCOMPLETE");

  const scaleConflict = normalizeFinancialBundle(
    mkRawBundle([
      validBal(),
      validBal({ fieldMetadata: { ...FULL_FIELD_META, totalCurrentAssets: mkVerifiedMeta("CURRENCY", "USD", "MILLIONS"), totalCurrentLiabilities: mkVerifiedMeta("CURRENCY", "USD", "MILLIONS") } })
    ])
  );
  assert.equal(scaleConflict.statements.balanceSheets[0].balConflict, true);

  // Case D: Different reporting bases -> CONSOLIDATED > STANDALONE > UNKNOWN
  const multiBasisNorm = normalizeFinancialBundle(
    mkRawBundle([
      validBal({ consolidated: null, totalCurrentAssets: 500 }),
      validBal({ consolidated: false, totalCurrentAssets: 600 }),
      validBal({ consolidated: true, totalCurrentAssets: 700 })
    ])
  );
  assert.equal(multiBasisNorm.statements.balanceSheets[0].consolidated, true);
  assert.equal(multiBasisNorm.statements.balanceSheets[0].totalCurrentAssets, 700);

  // Case E: Invalid fiscal date or non-annual record excluded
  const invalidDateNorm = normalizeFinancialBundle(
    mkRawBundle([validBal({ fiscalDate: "2025-02-30" }), validBal({ periodType: "Q1" }), validBal()])
  );
  assert.equal(invalidDateNorm.statements.balanceSheets.filter((s) => s.periodType === "Annual").length, 1);

  // Conflicted BAL period produces null metrics and zero verified facts
  const conflictedLegacy = {
    company: { name: "Dup Bal Corp", ticker: "DUPBAL", issuerType: "CORPORATE", currency: "USD" },
    market: { price: 100, currency: "USD", fieldMetadata: MKT_META },
    financials: {
      annualPeriods: [],
      balanceSheetAnnualPeriods: [
        {
          fiscalDate: "2025-12-31",
          periodType: "Annual",
          currency: "USD",
          reportingBasis: "UNKNOWN",
          consolidated: null,
          balConflict: true,
          balConflictReason: "conflicting duplicate BAL records for 2025-12-31 (UNKNOWN)",
          totalCurrentAssets: null,
          totalCurrentLiabilities: null,
          fieldMetadata: FULL_FIELD_META
        }
      ]
    }
  };
  const conflictedMetrics = calculateFinancialMetrics(conflictedLegacy);
  assert.equal(conflictedMetrics.currentRatio, null);
  assert.equal(conflictedMetrics.workingCapital, null);
  assert.equal(conflictedMetrics.annual[0].currentRatio, null);
  assert.ok(conflictedMetrics.calculationGaps.some((g) => g.includes("conflicting duplicate BAL records for 2025-12-31")));
  const conflictedFacts = buildVerifiedFacts(conflictedLegacy, conflictedMetrics);
  assert.equal(conflictedFacts.some((f) => f.field === "currentRatio" || f.field === "workingCapital"), false);
});

test("19. Research integrity, validateNodeOutput, BANK suppression, and validateWorkflowInputs recomputation remain consistent", () => {
  const data = buildWorkingCapitalFinancialData({
    consolidated: null,
    reportingBasis: "UNKNOWN",
    alignmentVerificationStatus: "UNVERIFIED",
    incomeStatement: { fiscalDate: "2025-12-31", consolidated: null },
    balanceStatement: { fiscalDate: "2025-12-31", consolidated: null }
  });
  data.company.issuerType = "CORPORATE";
  data.company.providerIdentity = undefined;
  data.metadata = {
    source: "IndianAPI",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    providerIdentity: { verified: true, ticker: "T25", companyName: "Task Two Five Corp", provider: "IndianAPI" },
    completeness: {
      status: "PARTIAL",
      complete: true,
      coreAnalysisAvailable: true,
      missingFields: [],
      consolidationCompatibility: "UNVERIFIED_UNKNOWN",
      alignmentVerificationStatus: "UNVERIFIED",
      reportingBasis: "UNKNOWN",
      calculationGaps: []
    }
  };
  data.financials.balanceSheetAnnualPeriods = [
    {
      fiscalDate: "2025-12-31",
      periodType: "Annual",
      currency: "USD",
      reportingBasis: "UNKNOWN",
      consolidated: null,
      totalAssets: 2000,
      totalCurrentAssets: 700,
      totalLiabilities: 800,
      totalCurrentLiabilities: 350,
      fieldMetadata: FULL_FIELD_META
    }
  ];

  const metrics = calculateFinancialMetrics(data);
  const facts = buildVerifiedFacts(data, metrics);

  // validateWorkflowInputs recomputation matches calculateFinancialMetrics with balanceSheetAnnualPeriods
  assert.doesNotThrow(() =>
    validateWorkflowInputs({
      company: "Task Two Five Corp",
      ticker: "T25",
      resolution: { status: "ACTIVE", verified: true, canonicalName: "Task Two Five Corp", ticker: "T25", providerVerified: true },
      financialData: data,
      financialMetrics: metrics
    })
  );

  // validateNodeOutput rejects unsupported consolidated claim on UNKNOWN basis (initial & retry share validateNodeOutput)
  const badNodePayload = {
    industry: "Technology",
    overview: "The current ratio was 2 on a consolidated basis.",
    strengths: ["Liquidity"],
    risks: ["Competition"],
    fundamentalAssessment: {
      businessQuality: "Solid.",
      competitiveAdvantage: "Stable.",
      financialHealth: "Adequate."
    },
    investmentThesis: "Hold.",
    bullCase: "Growth.",
    bearCase: "Margin pressure.",
    keyCatalysts: ["Launch"],
    keyConcerns: ["Costs"],
    recommendation: "Hold",
    confidence: 70,
    reasoning: "Balanced."
  };
  assert.throws(
    () => validateNodeOutput(CombinedAnalysisSchema, badNodePayload, "analysis node", { verifiedFacts: facts }),
    /unsupported financial claims/i
  );

  // BANK suppression remains intact even when balanceSheetAnnualPeriods is present
  const bankData = buildWorkingCapitalFinancialData();
  bankData.company.issuerType = "BANK";
  bankData.financials.balanceSheetAnnualPeriods = data.financials.balanceSheetAnnualPeriods;
  const bankMetrics = calculateFinancialMetrics(bankData);
  assert.equal(bankMetrics.currentRatio, null);
  assert.equal(bankMetrics.workingCapital, null);
  assert.ok(bankMetrics.calculationGaps.some((g) => g.includes("currentRatio (suppressed for BANK issuer)")));
});
