import test from "node:test";
import assert from "node:assert/strict";
import { normalizeFinancialBundle } from "../src/services/financial/financialNormalizationService.js";
import { calculateCurrentRatio, calculateWorkingCapital, calculateBankingOperatingIncome, calculateGrowth, calculateChange, calculateGrossProfitMargin, calculateOperatingProfitMargin, calculateRoeEndingEquity, calculateDebtToEquityRatio, calculateMargin, calculateROA, calculateLiabilityToAsset, calculateCashToLiability, calculateNiiShare, calculateNonInterestIncomeShare } from "../src/services/financialMetricsService.js";

const bundle = () => ({ provider: "Test", providerSymbol: "TEST", retrievedAt: "2026-11-26T12:00:00Z", identity: { name: "Test Corp", ticker: "TEST", providerSymbol: "TEST", currency: "USD" }, quote: { price: 100 }, statements: { incomeStatements: [{ fiscalDate: "2025-12-31", periodType: "Annual", currency: "USD", revenue: 100, netIncome: -10, eps: -1 }], balanceSheets: [{ fiscalDate: "2025-12-31", periodType: "Annual", currency: "USD", totalAssets: 200, totalLiabilities: 100 }], cashFlowStatements: [{ fiscalDate: "2025-12-31", periodType: "Annual", currency: "USD", operatingCashFlow: -20 }] } });

test("IR-01 conflicting and complementary same-period observations fail closed regardless of order", () => {
  for (const [collection, field] of [["incomeStatements", "revenue"], ["balanceSheets", "totalAssets"], ["cashFlowStatements", "operatingCashFlow"]]) for (const value of [999, null]) for (const reverse of [false, true]) {
    const data = bundle(); const records = data.statements[collection]; const copy = structuredClone(records[0]); copy[field] = value; records.push(copy); if (reverse) records.reverse();
    assert.throws(() => normalizeFinancialBundle(data), error => error.code === "FINANCIAL_DATA_INCOMPLETE" && error.missingFields.includes("statements.conflictingObservations"));
  }
});

test("IR-01 exact duplicates deduplicate while distinct dates and reporting bases remain", () => {
  const data = bundle(); const original = data.statements.incomeStatements[0];
  data.statements.incomeStatements.push(structuredClone(original), { ...original, fiscalDate: "2024-12-31" }, { ...original, consolidated: true, revenue: 400 }, { ...original, consolidated: false, revenue: 300 });
  const normalized = normalizeFinancialBundle(data);
  assert.equal(normalized.statements.incomeStatements.length, 4);
  assert.deepEqual(normalized.statements.incomeStatements.slice(0, 3).map(record => record.consolidated), [true, false, null]);
});

test("IR-02 derived calculations never expose nonfinite values and preserve valid signs and zero", () => {
  const functions = [calculateCurrentRatio, calculateWorkingCapital, calculateBankingOperatingIncome, calculateGrowth, calculateChange, calculateGrossProfitMargin, calculateOperatingProfitMargin, calculateRoeEndingEquity, calculateDebtToEquityRatio, calculateMargin, calculateROA, calculateLiabilityToAsset, calculateCashToLiability, calculateNiiShare, calculateNonInterestIncomeShare];
  for (const fn of functions) for (const [a,b] of [[1e308,1e-308], [1e308,-1e308], [1e308,1e308], [0,1], [-1,1], [null,1]]) {
    const result = fn(a,b); assert.ok(result === null || Number.isFinite(result), `${fn.name}: ${result}`);
  }
  assert.equal(calculateCurrentRatio(1e308, 1e-308), null);
  assert.equal(calculateWorkingCapital(1e308, -1e308), null);
  assert.equal(calculateBankingOperatingIncome(1e308, 1e308), null);
  assert.equal(calculateChange(0, 10), -10);
  assert.equal(calculateMargin(0, 10), 0);
});
