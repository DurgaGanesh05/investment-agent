/**
 * Phase 2 — Task 2.1: Expose Existing Normalized Statement Fields & Cash-Flow Integrity Facts
 */

import test from "node:test";
import assert from "node:assert/strict";

import { getFinancialData, clearFinancialCache } from "../src/services/financialDataService.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";
import { buildVerifiedFacts, validateFinancialCandidates } from "../src/utils/researchIntegrity.js";

const BASE_BUNDLE = {
  provider: "Financial Modeling Prep",
  providerSymbol: "T21",
  retrievedAt: "2026-11-26T12:00:00.000Z",
  identity: { name: "Task Two One Corp", ticker: "T21", providerSymbol: "T21", currency: "USD", industry: "Technology Services", sector: "Technology" },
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

const MKT_META = {
  price: mkVerifiedMeta("CURRENCY_PER_SHARE")
};

const INCOME_META = {
  revenue: mkVerifiedMeta("CURRENCY"),
  grossProfit: mkVerifiedMeta("CURRENCY"),
  operatingIncome: mkVerifiedMeta("CURRENCY"),
  netIncome: mkVerifiedMeta("CURRENCY"),
  eps: mkVerifiedMeta("CURRENCY_PER_SHARE"),
  dilutedShares: mkVerifiedMeta("SHARES")
};

const BALANCE_META = {
  totalAssets: mkVerifiedMeta("CURRENCY"),
  totalLiabilities: mkVerifiedMeta("CURRENCY"),
  totalShareholderEquity: mkVerifiedMeta("CURRENCY"),
  cashAndEquivalents: mkVerifiedMeta("CURRENCY"),
  totalDebt: mkVerifiedMeta("CURRENCY")
};

const CF_META = {
  operatingCashFlow: mkVerifiedMeta("CURRENCY"),
  capitalExpenditures: mkVerifiedMeta("CURRENCY"),
  freeCashFlow: mkVerifiedMeta("CURRENCY")
};

const buildAlignedBundle = (overrides = {}) => ({
  ...BASE_BUNDLE,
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
        revenue: 1000000000,
        grossProfit: 600000000,
        operatingIncome: 250000000,
        netIncome: 200000000,
        eps: 5,
        dilutedShares: 40000000,
        fieldMetadata: INCOME_META
      }
    ],
    balanceSheets: [
      {
        fiscalDate: "2025-12-31",
        periodType: "FY",
        financialYear: 2025,
        consolidated: true,
        currency: "USD",
        totalAssets: 2000000000,
        totalLiabilities: 800000000,
        totalShareholderEquity: 1200000000,
        cashAndEquivalents: 300000000,
        totalDebt: 400000000,
        fieldMetadata: BALANCE_META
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
        operatingCashFlow: 280000000,
        capitalExpenditures: -50000000,
        freeCashFlow: 230000000,
        fieldMetadata: CF_META
      }
    ],
    ...overrides
  }
});

test("1 & 2 & 3. Existing income, balance, and aligned cash-flow fields reach legacy representation", async () => {
  clearFinancialCache();
  const legacy = await getFinancialData("T21", {
    adapter: { fetchFinancialBundle: async () => buildAlignedBundle() }
  });

  // Income fields
  assert.equal(legacy.financials.grossProfit, 600000000);
  assert.equal(legacy.financials.operatingIncome, 250000000);
  assert.equal(legacy.financials.dilutedShares, 40000000);
  assert.equal(legacy.financials.annualPeriods[0].grossProfit, 600000000);
  assert.equal(legacy.financials.annualPeriods[0].operatingIncome, 250000000);
  assert.equal(legacy.financials.annualPeriods[0].dilutedShares, 40000000);

  // Balance fields
  assert.equal(legacy.financials.totalShareholderEquity, 1200000000);
  assert.equal(legacy.financials.totalDebt, 400000000);
  assert.equal(legacy.financials.annualPeriods[0].totalShareholderEquity, 1200000000);
  assert.equal(legacy.financials.annualPeriods[0].totalDebt, 400000000);

  // Aligned cash-flow fields
  assert.equal(legacy.financials.operatingCashFlow, 280000000);
  assert.equal(legacy.financials.capitalExpenditures, -50000000);
  assert.equal(legacy.financials.freeCashFlow, 230000000);
  assert.equal(legacy.financials.annualPeriods[0].operatingCashFlow, 280000000);
  assert.equal(legacy.financials.annualPeriods[0].capitalExpenditures, -50000000);
  assert.equal(legacy.financials.annualPeriods[0].freeCashFlow, 230000000);
  assert.equal(legacy.financials.annualPeriods[0].cashFlowStatement.usable, true);

  // Field-level metadata preserved
  assert.equal(legacy.financials.fieldMetadata.grossProfit.scaleVerification, "VERIFIED");
  assert.equal(legacy.financials.fieldMetadata.dilutedShares.unit, "SHARES");
  assert.equal(legacy.financials.fieldMetadata.totalShareholderEquity.currency, "USD");
  assert.equal(legacy.financials.fieldMetadata.operatingCashFlow.currencySource, "STATEMENT_REPORTED");
  clearFinancialCache();
});

test("4. Unusable or mismatched cash-flow data does not leak into legacy values or verified facts", async () => {
  clearFinancialCache();
  const legacy = await getFinancialData("T21", {
    adapter: {
      fetchFinancialBundle: async () =>
        buildAlignedBundle({
          cashFlowStatements: [
            {
              fiscalDate: "2025-12-31",
              periodType: "FY",
              reportingPeriodStart: "2025-01-01",
              reportingPeriodEnd: "2025-12-31",
              financialYear: 2025,
              consolidated: false, // mismatches consolidated income/balance
              currency: "USD",
              operatingCashFlow: 280000000,
              capitalExpenditures: -50000000,
              freeCashFlow: 230000000,
              fieldMetadata: CF_META
            }
          ]
        })
    }
  });

  assert.equal(legacy.metadata.completeness.complete, true);
  assert.equal(legacy.financials.operatingCashFlow, null);
  assert.equal(legacy.financials.capitalExpenditures, null);
  assert.equal(legacy.financials.freeCashFlow, null);
  assert.equal(legacy.financials.annualPeriods[0].cashFlowStatement.usable, false);

  const metrics = calculateFinancialMetrics(legacy);
  const facts = buildVerifiedFacts(legacy, metrics);
  assert.equal(facts.some((f) => f.field === "operatingCashFlow"), false);
  assert.equal(facts.some((f) => f.field === "capitalExpenditures"), false);
  assert.equal(facts.some((f) => f.field === "freeCashFlow"), false);
  clearFinancialCache();
});

test("5. Missing optional fields remain null (never zero) and do not fail completeness", async () => {
  clearFinancialCache();
  const legacy = await getFinancialData("T21", {
    adapter: {
      fetchFinancialBundle: async () => ({
        ...BASE_BUNDLE,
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
              revenue: 1000000000,
              grossProfit: null,
              operatingIncome: null,
              netIncome: 200000000,
              eps: 5,
              dilutedShares: null,
              fieldMetadata: INCOME_META
            }
          ],
          balanceSheets: [
            {
              fiscalDate: "2025-12-31",
              periodType: "FY",
              financialYear: 2025,
              consolidated: true,
              currency: "USD",
              totalAssets: 2000000000,
              totalLiabilities: 800000000,
              totalShareholderEquity: null,
              cashAndEquivalents: 300000000,
              totalDebt: null,
              fieldMetadata: BALANCE_META
            }
          ],
          cashFlowStatements: []
        }
      })
    }
  });

  assert.equal(legacy.metadata.completeness.complete, true);
  assert.equal(legacy.metadata.completeness.status, "PARTIAL");
  assert.equal(legacy.financials.grossProfit, null);
  assert.equal(legacy.financials.operatingIncome, null);
  assert.equal(legacy.financials.dilutedShares, null);
  assert.equal(legacy.financials.totalShareholderEquity, null);
  assert.equal(legacy.financials.totalDebt, null);
  assert.equal(legacy.financials.operatingCashFlow, null);
  assert.equal(legacy.financials.capitalExpenditures, null);
  assert.equal(legacy.financials.freeCashFlow, null);
  clearFinancialCache();
});

test("6. Research integrity recognizes all 8 newly supported facts and enforces shares vs currency formatting", async () => {
  clearFinancialCache();
  const legacy = await getFinancialData("T21", {
    adapter: { fetchFinancialBundle: async () => buildAlignedBundle() }
  });
  const metrics = calculateFinancialMetrics(legacy);
  const facts = buildVerifiedFacts(legacy, metrics);

  for (const field of [
    "grossProfit",
    "operatingIncome",
    "dilutedShares",
    "totalShareholderEquity",
    "totalDebt",
    "operatingCashFlow",
    "capitalExpenditures",
    "freeCashFlow"
  ]) {
    assert.ok(facts.some((f) => f.field === field && !f.fiscalDate), `Missing current fact for ${field}`);
    assert.ok(
      facts.some((f) => f.field === field && f.fiscalDate === "2025-12-31" && f.periodType === "Annual"),
      `Missing annual period fact for ${field}`
    );
  }

  const validClaimText =
    "In 2025, gross profit was $600 million. " +
    "In 2025, operating income was $250 million. " +
    "In 2025, diluted shares stood at 40 million. " +
    "In 2025, stockholders equity was $1.2 billion. " +
    "In 2025, total debt was $400 million. " +
    "In 2025, operating cash flow was $280 million. " +
    "In 2025, capex was -50000000. " +
    "In 2025, free cash flow was $230 million.";
  const validResult = validateFinancialCandidates(validClaimText, facts);
  assert.equal(validResult.valid, true);
  assert.equal(validResult.unsupported.length, 0);

  // Dollar sign must NOT match shares factType
  const badSharesClaim = validateFinancialCandidates("In 2025, diluted shares was $40 million.", facts);
  assert.equal(badSharesClaim.valid, false);
  assert.equal(badSharesClaim.unsupported.length, 1);
  clearFinancialCache();
});

test("7. Unverified field metadata cannot produce verified facts", async () => {
  clearFinancialCache();
  const legacy = await getFinancialData("T21", {
    adapter: {
      fetchFinancialBundle: async () => {
        const bundle = buildAlignedBundle();
        bundle.statements.incomeStatements[0].fieldMetadata = {
          ...INCOME_META,
          grossProfit: {
            unit: "CURRENCY",
            currency: "USD",
            scale: "UNKNOWN",
            scaleVerification: "UNVERIFIED",
            scaleSource: "",
            currencySource: "STATEMENT_REPORTED"
          }
        };
        bundle.statements.balanceSheets[0].fieldMetadata = {
          ...BALANCE_META,
          totalDebt: {
            unit: "CURRENCY",
            currency: "USD",
            scale: "MILLIONS",
            scaleVerification: "MISMATCH",
            scaleSource: "CONFLICT",
            currencySource: "STATEMENT_REPORTED"
          }
        };
        return bundle;
      }
    }
  });

  const metrics = calculateFinancialMetrics(legacy);
  const facts = buildVerifiedFacts(legacy, metrics);

  // Unverified/mismatched fields must be excluded from verified facts
  assert.equal(facts.some((f) => f.field === "grossProfit"), false);
  assert.equal(facts.some((f) => f.field === "totalDebt"), false);

  // Verified sibling fields remain included
  assert.equal(facts.some((f) => f.field === "operatingIncome"), true);
  assert.equal(facts.some((f) => f.field === "totalShareholderEquity"), true);
  assert.equal(facts.some((f) => f.field === "operatingCashFlow"), true);
  clearFinancialCache();
});
