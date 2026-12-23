/**
 * Phase 2 — Retired Cash-Conversion Metrics Regression Tests
 *
 * operatingCashFlowMargin, operatingCashFlowToNetIncome, and
 * freeCashFlowToNetIncome are retired for V1 because IndianAPI does not
 * provide reliable consolidation metadata or freeCashFlow.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { getFinancialData, clearFinancialCache } from "../src/services/financialDataService.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";
import { buildVerifiedFacts, validateFinancialCandidates } from "../src/utils/researchIntegrity.js";
import { formatCanonicalFinancialFacts } from "../src/prompts/researchPrompts.js";

const RETIRED_CASH_FLOW_METRICS = [
  "operatingCashFlowMargin",
  "operatingCashFlowToNetIncome",
  "freeCashFlowToNetIncome"
];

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
  netIncome: mkVerifiedMeta("CURRENCY"),
  eps: mkVerifiedMeta("CURRENCY_PER_SHARE"),
  totalAssets: mkVerifiedMeta("CURRENCY"),
  totalLiabilities: mkVerifiedMeta("CURRENCY"),
  operatingCashFlow: mkVerifiedMeta("CURRENCY"),
  capitalExpenditures: mkVerifiedMeta("CURRENCY"),
  freeCashFlow: mkVerifiedMeta("CURRENCY")
};

const MKT_META = {
  price: mkVerifiedMeta("CURRENCY_PER_SHARE")
};

const buildCashFlowFinancialData = () => {
  const period = {
    fiscalDate: "2025-12-31",
    periodType: "Annual",
    currency: "USD",
    alignmentVerificationStatus: "VERIFIED",
    consolidated: true,
    revenue: 1000,
    netIncome: 200,
    eps: 5,
    totalAssets: 2000,
    totalLiabilities: 800,
    operatingCashFlow: 280,
    capitalExpenditures: -50,
    freeCashFlow: 230,
    incomeStatement: { fiscalDate: "2025-12-31", consolidated: true },
    balanceStatement: { fiscalDate: "2025-12-31", consolidated: true },
    cashFlowStatement: { fiscalDate: "2025-12-31", consolidated: true, usable: true },
    fieldMetadata: FULL_FIELD_META
  };

  return {
    company: { name: "Task Two Four Corp", ticker: "T24", issuerType: "CORPORATE", currency: "USD" },
    market: { price: 100, currency: "USD", fieldMetadata: MKT_META },
    financials: {
      revenue: period.revenue,
      netIncome: period.netIncome,
      eps: period.eps,
      totalAssets: period.totalAssets,
      totalLiabilities: period.totalLiabilities,
      operatingCashFlow: period.operatingCashFlow,
      capitalExpenditures: period.capitalExpenditures,
      freeCashFlow: period.freeCashFlow,
      fieldMetadata: period.fieldMetadata,
      annualPeriods: [period]
    },
    periods: { fiscalDate: period.fiscalDate, periodType: period.periodType },
    metadata: { completeness: { complete: true, status: "COMPLETE", calculationGaps: [] } }
  };
};

test("1. Retired cash-flow metrics are absent from top-level, current, and annual metric outputs", () => {
  const metrics = calculateFinancialMetrics(buildCashFlowFinancialData());

  for (const field of RETIRED_CASH_FLOW_METRICS) {
    assert.equal(Object.hasOwn(metrics, field), false, `Expected top-level ${field} to be absent`);
    assert.equal(Object.hasOwn(metrics.current, field), false, `Expected current.${field} to be absent`);
    assert.equal(Object.hasOwn(metrics.annual[0], field), false, `Expected annual[0].${field} to be absent`);
  }
});

test("2. Retired cash-flow metrics are excluded from prompts and verified facts, and claims remain rejected", () => {
  const data = buildCashFlowFinancialData();
  const metrics = calculateFinancialMetrics(data);
  const facts = buildVerifiedFacts(data, metrics);

  for (const field of RETIRED_CASH_FLOW_METRICS) {
    assert.equal(facts.some((f) => f.field === field), false, `Expected ${field} not to be registered as a verified fact`);
  }

  const promptText = formatCanonicalFinancialFacts(data, metrics);
  assert.equal(/operating\s+cash\s+flow\s+margin/i.test(promptText), false);
  assert.equal(/operating\s+cash\s+flow\s+to\s+net\s+income/i.test(promptText), false);
  assert.equal(/free\s+cash\s+flow\s+to\s+net\s+income/i.test(promptText), false);

  assert.equal(validateFinancialCandidates("Operating cash flow margin was 28%.", facts).valid, false);
  assert.equal(validateFinancialCandidates("Operating cash flow to net income ratio was 1.4x.", facts).valid, false);
  assert.equal(validateFinancialCandidates("Free cash flow to net income ratio was 1.15x.", facts).valid, false);
});

test("3. Raw operatingCashFlow and capitalExpenditures fields and cash-flow alignment diagnostics remain preserved", async () => {
  clearFinancialCache();
  const legacy = await getFinancialData("T24", {
    adapter: {
      fetchFinancialBundle: async () => ({
        provider: "IndianAPI",
        providerSymbol: "T24",
        retrievedAt: "2026-11-26T12:00:00.000Z",
        identity: { name: "Task Two Four Corp", ticker: "T24", providerSymbol: "T24", currency: "USD" },
        quote: { price: 100, currency: "USD", fieldMetadata: MKT_META },
        statements: {
          incomeStatements: [
            {
              fiscalDate: "2025-12-31",
              periodType: "FY",
              reportingPeriodStart: "2025-01-01",
              reportingPeriodEnd: "2025-12-31",
              financialYear: 2025,
              consolidated: null,
              currency: "USD",
              revenue: 1000,
              netIncome: 200,
              eps: 5,
              fieldMetadata: FULL_FIELD_META
            }
          ],
          balanceSheets: [
            {
              fiscalDate: "2025-12-31",
              periodType: "FY",
              financialYear: 2025,
              consolidated: null,
              currency: "USD",
              totalAssets: 2000,
              totalLiabilities: 800,
              fieldMetadata: FULL_FIELD_META
            }
          ],
          cashFlowStatements: [
            {
              fiscalDate: "2025-12-31",
              periodType: "FY",
              financialYear: 2025,
              consolidated: null,
              currency: "USD",
              operatingCashFlow: 280,
              capitalExpenditures: -50,
              freeCashFlow: null,
              fieldMetadata: FULL_FIELD_META
            }
          ]
        }
      })
    }
  });

  assert.equal(legacy.financials.operatingCashFlow, null);
  assert.equal(legacy.financials.capitalExpenditures, null);
  assert.equal(legacy.financials.freeCashFlow, null);
  assert.ok(
    legacy.metadata.completeness.missingOptionalFields.includes("statements.cashFlowStatements[0].consolidated")
  );
  assert.equal(
    legacy.metadata.completeness.calculationGaps.some((g) => g.includes("freeCashFlowConversion")),
    false
  );
  clearFinancialCache();
});
