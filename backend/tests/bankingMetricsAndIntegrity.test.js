import test from "node:test";
import assert from "node:assert/strict";

import { createIndianApiFinancialAdapter } from "../src/services/providers/indianApiFinancialAdapter.js";
import { clearFinancialCache, getFinancialData } from "../src/services/financialDataService.js";
import {
  calculateFinancialMetrics,
  calculateBankingOperatingIncome,
  calculateNiiShare,
  calculateNonInterestIncomeShare
} from "../src/services/financialMetricsService.js";
import {
  buildVerifiedFacts,
  validateFinancialCandidates
} from "../src/utils/researchIntegrity.js";
import {
  buildAnalysisPrompt,
  formatCanonicalFinancialFacts
} from "../src/prompts/researchPrompts.js";

const CRORE = 10_000_000;

const buildHdfcStockPayload = ({ period2 = false, extraInc = [], extraBal = [], extraCas = [] } = {}) => {
  const financials = [
    {
      FiscalYear: "2026",
      EndDate: "2026-03-31",
      Type: "Annual",
      stockFinancialMap: {
        INC: [
          { key: "InterestIncomeBank", value: "348615.15" },
          { key: "Non-InterestIncomeBank", value: "146847.66" },
          { key: "TotalInterestExpense", value: "185491.23" },
          { key: "NetInterestIncome", value: "163123.92" },
          { key: "NetInterestIncAfterLoanLossProv", value: "148698.25" },
          { key: "LoanLossProvision", value: "14425.67" },
          { key: "Non-InterestExpenseBank", value: "-193404.46" },
          { key: "NetIncome", value: "76025.97" },
          { key: "DilutedEPSExcludingExtraOrdItems", value: "49.28" },
          ...extraInc
        ],
        BAL: [
          { key: "TotalAssets", value: "4908040.84" },
          { key: "TotalLiabilities", value: "4321981.37" },
          { key: "TotalEquity", value: "586059.47" },
          { key: "TotalDebt", value: "588484.55" },
          ...extraBal
        ],
        CAS: [
          { key: "CashfromOperatingActivities", value: "95000.00" },
          { key: "CapitalExpenditures", value: "-4200.00" },
          ...extraCas
        ]
      }
    }
  ];

  if (period2) {
    financials.push({
      FiscalYear: "2025",
      EndDate: "2025-03-31",
      Type: "Annual",
      stockFinancialMap: {
        INC: [
          { key: "InterestIncomeBank", value: "310000.00" },
          { key: "Non-InterestIncomeBank", value: "130000.00" },
          { key: "TotalInterestExpense", value: "165000.00" },
          { key: "NetInterestIncome", value: "145000.00" },
          { key: "NetIncome", value: "68000.00" },
          { key: "DilutedEPSExcludingExtraOrdItems", value: "44.10" }
        ],
        BAL: [
          { key: "TotalAssets", value: "4500000.00" },
          { key: "TotalLiabilities", value: "3980000.00" },
          { key: "TotalEquity", value: "520000.00" }
        ],
        CAS: []
      }
    });
  }

  return {
    companyName: "HDFC Bank",
    industry: "Regional Banks",
    companyProfile: {
      isInId: "INE040A01034",
      exchangeCodeBse: "500180",
      exchangeCodeNse: "HDFCBANK"
    },
    currentPrice: { NSE: "862.10", BSE: "862.55" },
    stockDetailsReusableData: { close: "861.50", marketCap: "1327000.00" },
    financials
  };
};

test("1 & 6 & 7. HDFC BANK computes bankingOperatingIncome, niiShare, nonInterestIncomeShare and valid existing BANK metrics while unverified consolidation blocks growth", async () => {
  clearFinancialCache();
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildHdfcStockPayload({ period2: true })
  });
  const data = await getFinancialData("HDFCBANK.NS", { adapter, companyName: "HDFC Bank" });
  const metrics = calculateFinancialMetrics(data);

  const expectedBoi = Number(((163123.92 + 146847.66) * CRORE).toFixed(4));
  const expectedNiiShare = Number(((163123.92 * CRORE) / expectedBoi).toFixed(4));
  const expectedNonIiShare = Number(((146847.66 * CRORE) / expectedBoi).toFixed(4));

  assert.equal(metrics.current.bankingOperatingIncome, expectedBoi);
  assert.equal(metrics.current.niiShare, expectedNiiShare);
  assert.equal(metrics.current.nonInterestIncomeShare, expectedNonIiShare);
  assert.equal(metrics.annual[0].bankingOperatingIncome, expectedBoi);
  assert.equal(metrics.annual[0].niiShare, expectedNiiShare);
  assert.equal(metrics.annual[0].nonInterestIncomeShare, expectedNonIiShare);

  // Valid existing BANK metrics
  assert.equal(metrics.current.peRatio, Number((862.1 / 49.28).toFixed(4)));
  assert.equal(metrics.current.returnOnAssets, Number((76025.97 / 4908040.84).toFixed(4)));
  assert.equal(metrics.current.roeEndingEquity, Number(((76025.97 / 586059.47) * 100).toFixed(4)));
  assert.equal(metrics.current.liabilityToAssetRatio, Number((4321981.37 / 4908040.84).toFixed(4)));

  // Retired YoY growth metrics are not emitted
  assert.equal(Object.hasOwn(metrics.annual[0], "netIncomeGrowth"), false);
  assert.equal(Object.hasOwn(metrics.annual[0], "epsGrowth"), false);
  assert.equal(Object.hasOwn(metrics.annual[0], "liabilityGrowth"), false);

  const facts = buildVerifiedFacts(data, metrics);
  assert.equal(data.financials.annualPeriods.length, 2);
  const movement = validateFinancialCandidates("Net income improved in 2026.", facts);
  assert.equal(movement.valid, false);
  assert.equal(movement.unsupported[0].reason, "unsupported_historical_direction");

  // Unavailable metrics must not exist / be calculated
  assert.equal(metrics.current.costToIncomeRatio, undefined);
  assert.equal(metrics.current.ppop, undefined);
  assert.equal(metrics.current.nim, undefined);
  assert.equal(metrics.current.loanToDepositRatio, undefined);
  assert.equal(metrics.current.car, undefined);

  // Sign of nonInterestExpenseBank and loanLossProvision must remain untouched
  assert.equal(data.financials.nonInterestExpenseBank, -193404.46 * CRORE);
  assert.equal(data.financials.loanLossProvision, 14425.67 * CRORE);
});

test("2 & 3. Missing, null, non-finite, zero inputs and non-positive bankingOperatingIncome handled safely", async () => {
  // Pure helper edge cases
  assert.equal(calculateBankingOperatingIncome(null, 100), null);
  assert.equal(calculateBankingOperatingIncome(100, Infinity), null);
  assert.equal(calculateNiiShare(100, 0), null);
  assert.equal(calculateNiiShare(100, -50), null);
  assert.equal(calculateNonInterestIncomeShare(0, 100), 0);

  clearFinancialCache();
  const zeroNonIiAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => {
      const p = buildHdfcStockPayload();
      const nonIi = p.financials[0].stockFinancialMap.INC.find((e) => e.key === "Non-InterestIncomeBank");
      nonIi.value = "0";
      return p;
    }
  });
  const zeroNonIiData = await getFinancialData("HDFCBANK.NS", { adapter: zeroNonIiAdapter, companyName: "HDFC Bank" });
  const zeroNonIiMetrics = calculateFinancialMetrics(zeroNonIiData);
  assert.equal(zeroNonIiMetrics.current.bankingOperatingIncome, 163123.92 * CRORE);
  assert.equal(zeroNonIiMetrics.current.niiShare, 1);
  assert.equal(zeroNonIiMetrics.current.nonInterestIncomeShare, 0);

  // Negative bankingOperatingIncome -> share metrics null, bankingOperatingIncome preserved
  clearFinancialCache();
  const negBoiAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => {
      const p = buildHdfcStockPayload();
      const nonIi = p.financials[0].stockFinancialMap.INC.find((e) => e.key === "Non-InterestIncomeBank");
      nonIi.value = "-200000.00";
      return p;
    }
  });
  const negBoiData = await getFinancialData("HDFCBANK.NS", { adapter: negBoiAdapter, companyName: "HDFC Bank" });
  const negBoiMetrics = calculateFinancialMetrics(negBoiData);
  assert.equal(negBoiMetrics.current.bankingOperatingIncome, Number((163123.92 * CRORE - 200000 * CRORE).toFixed(6)));
  assert.equal(negBoiMetrics.current.niiShare, null);
  assert.equal(negBoiMetrics.current.nonInterestIncomeShare, null);
  assert.ok(negBoiMetrics.calculationGaps.some((g) => g.includes("non-positive bankingOperatingIncome")));

  // Missing / null nonInterestIncomeBank -> all 3 null
  clearFinancialCache();
  const missingNonIiAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => {
      const p = buildHdfcStockPayload();
      p.financials[0].stockFinancialMap.INC = p.financials[0].stockFinancialMap.INC.filter(
        (e) => e.key !== "Non-InterestIncomeBank"
      );
      return p;
    }
  });
  const missingNonIiData = await getFinancialData("HDFCBANK.NS", { adapter: missingNonIiAdapter, companyName: "HDFC Bank" });
  const missingNonIiMetrics = calculateFinancialMetrics(missingNonIiData);
  assert.equal(missingNonIiMetrics.current.bankingOperatingIncome, null);
  assert.equal(missingNonIiMetrics.current.niiShare, null);
  assert.equal(missingNonIiMetrics.current.nonInterestIncomeShare, null);
});

test("4. Incompatible currency, scale, or period metadata blocks BANK derived metrics", async () => {
  clearFinancialCache();
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildHdfcStockPayload()
  });
  const base = await getFinancialData("HDFCBANK.NS", { adapter, companyName: "HDFC Bank" });

  // Scale mismatch on nonInterestIncomeBank
  const badScale = structuredClone(base);
  badScale.financials.fieldMetadata.nonInterestIncomeBank.scale = "UNKNOWN";
  badScale.financials.fieldMetadata.nonInterestIncomeBank.scaleVerification = "UNVERIFIED";
  const badScaleMetrics = calculateFinancialMetrics(badScale);
  assert.equal(badScaleMetrics.current.bankingOperatingIncome, null);
  assert.equal(badScaleMetrics.current.niiShare, null);
  assert.equal(badScaleMetrics.current.nonInterestIncomeShare, null);

  // Currency mismatch between netInterestIncome and nonInterestIncomeBank
  const badCurrency = structuredClone(base);
  badCurrency.financials.fieldMetadata.nonInterestIncomeBank.currency = "USD";
  const badCurrencyMetrics = calculateFinancialMetrics(badCurrency);
  assert.equal(badCurrencyMetrics.current.bankingOperatingIncome, null);
  assert.ok(badCurrencyMetrics.calculationGaps.some((g) => g.includes("currency mismatch")));

  // Non-Annual period blocked
  const nonAnnual = structuredClone(base);
  nonAnnual.financials.annualPeriods[0].periodType = "Quarterly";
  const nonAnnualMetrics = calculateFinancialMetrics(nonAnnual);
  assert.equal(nonAnnualMetrics.current.bankingOperatingIncome, null);
});

test("5. Corporate-only metrics are suppressed for BANK even when raw values exist", async () => {
  clearFinancialCache();
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildHdfcStockPayload({ period2: true })
  });
  const data = await getFinancialData("HDFCBANK.NS", { adapter, companyName: "HDFC Bank" });

  // Inject corporate raw values onto the BANK payload to prove explicit suppression
  data.financials.revenue = 500000 * CRORE;
  data.financials.grossProfit = 200000 * CRORE;
  data.financials.operatingIncome = 100000 * CRORE;
  data.financials.cashAndEquivalents = 250000 * CRORE;
  data.financials.freeCashFlow = 50000 * CRORE;
  data.financials.annualPeriods[0].revenue = 500000 * CRORE;
  data.financials.annualPeriods[0].totalCurrentAssets = 300000 * CRORE;
  data.financials.annualPeriods[0].totalCurrentLiabilities = 200000 * CRORE;
  data.financials.annualPeriods[0].cashAndEquivalents = 250000 * CRORE;

  const metrics = calculateFinancialMetrics(data);
  const suppressedCurrent = [
    "grossProfitMargin",
    "operatingProfitMargin",
    "netProfitMargin",
    "currentRatio",
    "workingCapital",
    "debtToEquityRatio"
  ];
  for (const field of suppressedCurrent) {
    assert.equal(metrics.current[field], null, `Expected current.${field} to be suppressed (null)`);
    assert.ok(
      metrics.calculationGaps.some((g) => g.includes(`${field} (suppressed for BANK issuer)`)),
      `Expected suppression gap for ${field}`
    );
  }
  for (const retiredField of [
    "cashToLiabilityRatio",
    "operatingCashFlowMargin",
    "operatingCashFlowToNetIncome",
    "freeCashFlowToNetIncome"
  ]) {
    assert.equal(Object.hasOwn(metrics.current, retiredField), false);
  }
  for (const field of ["revenueGrowth", "cashGrowth", "netProfitMarginChange", "cashToLiabilityRatioChange"]) {
    assert.equal(Object.hasOwn(metrics.annual[0], field), false, `Expected annual[0].${field} to be retired`);
  }
});

test("8 & 9. Research integrity registers verified banking facts/metrics and rejects fabricated banking or unavailable claims", async () => {
  clearFinancialCache();
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildHdfcStockPayload()
  });
  const data = await getFinancialData("HDFCBANK.NS", { adapter, companyName: "HDFC Bank" });
  const metrics = calculateFinancialMetrics(data);

  const facts = buildVerifiedFacts(data, metrics);
  assert.ok(facts.some((f) => f.field === "netInterestIncome" && f.canonicalValue === 163123.92 * CRORE));
  assert.ok(facts.some((f) => f.field === "interestIncomeBank" && f.canonicalValue === 348615.15 * CRORE));
  assert.ok(facts.some((f) => f.field === "bankingOperatingIncome" && f.canonicalValue === metrics.current.bankingOperatingIncome));
  assert.ok(facts.some((f) => f.field === "niiShare" && f.canonicalValue === metrics.current.niiShare));
  assert.ok(facts.some((f) => f.field === "nonInterestIncomeShare" && f.canonicalValue === metrics.current.nonInterestIncomeShare));

  // Unverified metadata excludes raw banking field from verified facts
  const unverifiedData = structuredClone(data);
  unverifiedData.financials.fieldMetadata.netInterestIncome.scaleVerification = "UNVERIFIED";
  const unverifiedFacts = buildVerifiedFacts(unverifiedData, metrics);
  assert.equal(unverifiedFacts.some((f) => f.field === "netInterestIncome"), false);

  // Verified banking fact sentences pass validation
  const canonicalText = formatCanonicalFinancialFacts(data, metrics);
  const validResult = validateFinancialCandidates(canonicalText, facts);
  assert.equal(validResult.valid, true);
  assert.deepEqual(validResult.unsupported, []);

  // Fabricated unavailable banking claims (NIM, CAR, cost-to-income, PPOP) are rejected
  const fabricatedResult = validateFinancialCandidates(
    "HDFC Bank reported a net interest margin (NIM) of 4.1%, cost-to-income ratio of 39.5%, CAR of 18.8%, and PPOP of 120000 million.",
    facts
  );
  assert.equal(fabricatedResult.valid, false);
  assert.ok(fabricatedResult.unsupported.length >= 4);
});

test("10. Canonical prompt formatting renders finite banking metrics, omits null corporate metrics, and includes BANK rules", async () => {
  clearFinancialCache();
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildHdfcStockPayload()
  });
  const data = await getFinancialData("HDFCBANK.NS", { adapter, companyName: "HDFC Bank" });
  const metrics = calculateFinancialMetrics(data);

  const canonical = formatCanonicalFinancialFacts(data, metrics);
  assert.match(canonical, /Current banking operating income was /);
  assert.match(canonical, /Current NII share was 52\.63%\./);
  assert.match(canonical, /Current non-interest income share was 47\.37%\./);
  assert.doesNotMatch(canonical, /gross profit margin/i);
  assert.doesNotMatch(canonical, /debt-to-equity/i);
  assert.doesNotMatch(canonical, /current ratio/i);

  const prompt = buildAnalysisPrompt({
    company: "HDFC Bank",
    externalResearch: null,
    financialData: data,
    financialMetrics: metrics
  });
  assert.match(prompt, /BANKING ISSUER ANALYSIS RULES:/);
  assert.match(prompt, /Corporate-only metrics .* are intentionally unavailable \(null\) for banks/);
});

test("11. CORPORATE regression protection: corporate metric formulas and exact key shape remain unchanged", () => {
  const mkMeta = (unit) => ({
    unit,
    currency: unit === "SHARES" ? null : "USD",
    scale: "FULL",
    scaleVerification: "VERIFIED",
    scaleSource: "SYNTHETIC_TEST_FIXTURE",
    currencySource: unit === "SHARES" ? "MISSING" : "EXPLICIT"
  });
  const stmtMeta = {
    revenue: mkMeta("CURRENCY"),
    grossProfit: mkMeta("CURRENCY"),
    operatingIncome: mkMeta("CURRENCY"),
    netIncome: mkMeta("CURRENCY"),
    eps: mkMeta("CURRENCY_PER_SHARE"),
    totalAssets: mkMeta("CURRENCY"),
    totalLiabilities: mkMeta("CURRENCY"),
    totalShareholderEquity: mkMeta("CURRENCY"),
    cashAndEquivalents: mkMeta("CURRENCY"),
    totalDebt: mkMeta("CURRENCY")
  };
  const corpData = {
    company: { name: "Corp Co", ticker: "CORP", currency: "USD", issuerType: "CORPORATE" },
    market: { price: 100, currency: "USD", fieldMetadata: { price: mkMeta("CURRENCY_PER_SHARE") } },
    financials: {
      revenue: 1000,
      grossProfit: 400,
      operatingIncome: 200,
      netIncome: 100,
      eps: 5,
      totalAssets: 2000,
      totalLiabilities: 800,
      totalShareholderEquity: 1200,
      cashAndEquivalents: 300,
      totalDebt: 400,
      fieldMetadata: stmtMeta,
      annualPeriods: [{
        fiscalDate: "2025-12-31",
        periodType: "Annual",
        currency: "USD",
        consolidated: true,
        alignmentVerificationStatus: "VERIFIED",
        fieldMetadata: stmtMeta,
        revenue: 1000,
        grossProfit: 400,
        operatingIncome: 200,
        netIncome: 100,
        eps: 5,
        totalAssets: 2000,
        totalLiabilities: 800,
        totalShareholderEquity: 1200,
        cashAndEquivalents: 300,
        totalDebt: 400
      }]
    }
  };

  const corpMetrics = calculateFinancialMetrics(corpData);
  assert.equal(corpMetrics.current.grossProfitMargin, 40);
  assert.equal(corpMetrics.current.operatingProfitMargin, 20);
  assert.equal(corpMetrics.current.netProfitMargin, 0.1);
  assert.equal(corpMetrics.current.debtToEquityRatio, 0.3333);
  assert.equal(corpMetrics.current.peRatio, 20);
  assert.equal(Object.hasOwn(corpMetrics.current, "bankingOperatingIncome"), false);
  assert.equal(Object.hasOwn(corpMetrics.current, "niiShare"), false);
  assert.equal(Object.hasOwn(corpMetrics.current, "nonInterestIncomeShare"), false);

  const corpPrompt = buildAnalysisPrompt({
    company: "Corp Co",
    externalResearch: null,
    financialData: corpData,
    financialMetrics: corpMetrics
  });
  assert.doesNotMatch(corpPrompt, /BANKING ISSUER ANALYSIS RULES:/);
});
