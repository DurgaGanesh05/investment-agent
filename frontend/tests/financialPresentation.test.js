import test from "node:test";
import assert from "node:assert/strict";
import { currentMetrics, statementView } from "../src/components/dashboard/financial/financialPresentation.js";

const fiscalDate = "2026-03-31";
function fixture(issuerType = "CORPORATE") {
  const amount = { currency: "INR", currencySource: "EXCHANGE_POLICY", unit: "CURRENCY",
    scale: "FULL", scaleVerification: "POLICY_VERIFIED", scaleSource: "INDIANAPI_STOCK_INR_CRORES_POLICY" };
  const period = {
    periodType: "Annual", fiscalDate, currency: "INR", reportingBasis: "UNKNOWN",
    incomeStatement: { fiscalDate }, balanceSheet: { fiscalDate }, cashFlowStatement: { fiscalDate, usable: false },
    fieldMetadata: { revenue: amount, netIncome: amount, interestIncomeBank: amount, totalAssets: amount,
      operatingCashFlow: amount, eps: { ...amount, unit: "CURRENCY_PER_SHARE" } },
    revenue: 0, interestIncomeBank: 12000000, netIncome: -25000000, eps: -2, totalAssets: 10000000, operatingCashFlow: 1
  };
  return {
    recommendation: null, confidence: null,
    financialData: { company: { issuerType, ticker: "TEST.NS" },
      metadata: { providerIdentity: { verified: true }, completeness: { status: "PARTIAL" } },
      financials: { annualPeriods: [period] } },
    financialMetrics: { current: { grossProfitMargin: 31.3794, netProfitMargin: .0751, returnOnAssets: 0,
      roeEndingEquity: -2.5, niiShare: .5263, currentRatio: 2, cashToLiabilityRatio: 1 } }
  };
}

test("corporate values preserve scale, per-share units, signs, zero and missing optional rows", () => {
  const report = fixture();
  const view = statementView(report.financialData, "incomeStatement");
  assert.deepEqual(view.rows.map(row => row.values[0]), ["INR 0 cr", null, null, "INR -2.5 cr", "INR -2 / share"]);
  assert.deepEqual(currentMetrics(report).map(item => item.formatted), ["7.51%", "31.3794%", "0%", "-2.5%"]);
  assert.equal(report.recommendation, null);
  assert.equal(report.confidence, null);
});

test("banking selection excludes corporate and retired metrics even if populated", () => {
  const report = fixture("BANK");
  assert.deepEqual(currentMetrics(report).map(item => item.formatted), ["52.63%", "0%", "-2.5%"]);
  const rows = statementView(report.financialData, "incomeStatement").rows;
  assert.equal(rows[0].values[0], "INR 1.2 cr");
  assert(!rows.some(row => row.label === "Revenue"));
});

test("annual records preserve separate bases and ignore same-date interim and YTD data", () => {
  const { financialData } = fixture();
  const periods = financialData.financials.annualPeriods;
  for (const reportingBasis of ["CONSOLIDATED", "STANDALONE"]) periods.push({ ...periods[0], reportingBasis });
  for (const periodType of ["Quarterly", "Interim", "YTD"]) periods.push({ ...periods[0], periodType });
  const view = statementView(financialData, "incomeStatement");
  assert.deepEqual(view.columns.map(column => column.basis), ["Unknown reporting basis", "Consolidated", "Standalone"]);
  assert(view.omitted);
});

test("complete coverage never overrides unit, currency, statement usability or source restrictions", () => {
  const report = fixture();
  const data = report.financialData;
  data.metadata.completeness.status = "COMPLETE";
  const period = data.financials.annualPeriods[0];
  report.supplementaryFinancialData = { observations: [{ operatingCashFlow: 99 }] };
  assert.equal(statementView(data, "cashFlowStatement"), null);
  period.cashFlowStatement.usable = true;
  assert.equal(statementView(data, "cashFlowStatement").columns.length, 1);
  delete period.cashFlowStatement;
  assert.equal(statementView(data, "cashFlowStatement"), null);
  period.currency = "USD";
  assert.equal(statementView(data, "balanceSheet"), null);
  Object.assign(period.fieldMetadata.totalAssets, { currency: "USD", currencySource: "EXPLICIT",
    scaleVerification: "VERIFIED", scaleSource: "statement", scale: "MILLIONS" });
  assert.equal(statementView(data, "balanceSheet").rows[0].values[0], "USD 10,000,000 million");
  period.fieldMetadata.totalAssets.scaleVerification = "MISMATCH";
  assert.equal(statementView(data, "balanceSheet"), null);
  data.metadata.providerIdentity.verified = false;
  assert.deepEqual(currentMetrics(report), []);
});

test("independent balance dates never merge with income, unavailable values remain absent", () => {
  const report = fixture();
  const data = report.financialData;
  const period = data.financials.annualPeriods[0];
  data.financials.balanceSheetAnnualPeriods = [{ ...period, balConflict: true }];
  assert.equal(statementView(data, "balanceSheet"), null);
  period.netIncome = Infinity;
  period.revenue = null;
  delete period.fieldMetadata.eps;
  assert.equal(statementView(data, "incomeStatement"), null);
  report.financialMetrics.current = { netProfitMargin: NaN, returnOnAssets: "0", roeEndingEquity: null };
  assert.deepEqual(currentMetrics(report), []);
});

test("cards use two decimals while retaining unrounded percentages and preserving nonzero signs", () => {
  const data = fixture();
  const original = structuredClone(data);
  const cards = currentMetrics(data);
  assert.deepEqual(cards.map(card => card.display), ["7.51%", "31.38%", "0.00%", "-2.50%"]);
  assert.equal(cards[1].formatted, "31.3794%");
  assert.deepEqual(data, original);
  data.financialMetrics.current = { netProfitMargin: -0.000001, grossProfitMargin: 0.0001, debtToEquityRatio: 1.5 };
  assert.deepEqual(currentMetrics(data).map(card => card.display), ["-0.0001%", "0.0001%", "1.50×"]);
});
