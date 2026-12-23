import test from "node:test";
import assert from "node:assert/strict";

import {
  INCOME_FIELD_UNITS,
  normalizeFinancialBundle
} from "../src/services/financial/financialNormalizationService.js";
import { validateNormalizedFinancialData } from "../src/schemas/normalizedFinancialSchemas.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";

const BANKING_FIELDS = [
  "interestIncomeBank",
  "nonInterestIncomeBank",
  "totalInterestExpense",
  "netInterestIncome",
  "netInterestIncAfterLoanLossProv",
  "loanLossProvision",
  "nonInterestExpenseBank"
];

const buildVerifiedMeta = (unit = "CURRENCY", currency = "USD") => ({
  unit,
  currency: unit === "SHARES" ? null : currency,
  scale: "FULL",
  scaleVerification: "VERIFIED",
  scaleSource: "SEC_XBRL_FILING",
  currencySource: unit === "SHARES" ? "MISSING" : "STATEMENT_REPORTED"
});

const buildBaseBundle = ({
  symbol = "HDFCBANK.NS",
  name = "HDFC Bank",
  currency = null,
  incomeOverride = {}
} = {}) => ({
  provider: "MockProvider",
  providerSymbol: symbol,
  retrievedAt: "2026-12-05T12:00:00.000Z",
  identity: {
    name,
    ticker: symbol,
    providerSymbol: symbol,
    exchange: null,
    exchangeMic: null,
    country: "IN",
    currency,
    securityType: null,
    shareClass: null,
    isin: "INE040A01034"
  },
  quote: {
    price: 862.1,
    previousClose: 861.0,
    marketCap: null,
    sharesOutstanding: null,
    currency,
    currencySource: currency ? "QUOTE_REPORTED" : "MISSING",
    priceTimestamp: null,
    isDelayed: null
  },
  statements: {
    incomeStatements: [
      {
        fiscalDate: "2026-03-31",
        filingDate: null,
        acceptedDate: null,
        periodType: "Annual",
        reportingPeriodStart: null,
        reportingPeriodEnd: null,
        financialYear: 2026,
        consolidated: null,
        sourceUrl: null,
        currency,
        currencySource: currency ? "STATEMENT_REPORTED" : "MISSING",
        revenue: null,
        grossProfit: null,
        operatingIncome: null,
        netIncome: 76025.97,
        eps: 49.28,
        dilutedShares: 1542.8,
        ...incomeOverride
      }
    ],
    balanceSheets: [
      {
        fiscalDate: "2026-03-31",
        filingDate: null,
        acceptedDate: null,
        periodType: "Annual",
        reportingPeriodStart: null,
        reportingPeriodEnd: null,
        financialYear: 2026,
        consolidated: null,
        sourceUrl: null,
        currency,
        currencySource: currency ? "STATEMENT_REPORTED" : "MISSING",
        totalAssets: 4908040.84,
        totalLiabilities: 4321981.37,
        totalShareholderEquity: 586059.47,
        cashAndEquivalents: 250000.0,
        totalDebt: 588484.55
      }
    ],
    cashFlowStatements: []
  }
});

test("1. Preserves HDFC-style banking income statement fields with UNKNOWN/UNVERIFIED metadata and leaves corporate revenue/grossProfit/operatingIncome null", () => {
  const bundle = normalizeFinancialBundle(
    buildBaseBundle({
      incomeOverride: {
        interestIncomeBank: 348615.15,
        nonInterestIncomeBank: 146847.66,
        totalInterestExpense: 185491.23,
        netInterestIncome: 163123.92,
        netInterestIncAfterLoanLossProv: 148698.25,
        loanLossProvision: 14425.67,
        nonInterestExpenseBank: -193404.46
      }
    })
  );

  const inc = bundle.statements.incomeStatements[0];
  assert.equal(inc.interestIncomeBank, 348615.15);
  assert.equal(inc.nonInterestIncomeBank, 146847.66);
  assert.equal(inc.totalInterestExpense, 185491.23);
  assert.equal(inc.netInterestIncome, 163123.92);
  assert.equal(inc.netInterestIncAfterLoanLossProv, 148698.25);
  assert.equal(inc.loanLossProvision, 14425.67);
  assert.equal(inc.nonInterestExpenseBank, -193404.46);

  // Corporate fields must remain null and never be populated from banking metrics
  assert.equal(inc.revenue, null);
  assert.equal(inc.grossProfit, null);
  assert.equal(inc.operatingIncome, null);

  for (const field of BANKING_FIELDS) {
    assert.equal(INCOME_FIELD_UNITS[field], "CURRENCY");
    assert.deepEqual(inc.fieldMetadata[field], {
      unit: "CURRENCY",
      currency: null,
      scale: "UNKNOWN",
      scaleVerification: "UNVERIFIED",
      scaleSource: null,
      currencySource: "MISSING"
    });
  }
});

test("2. Ordinary corporate income statements without banking fields normalize banking fields to null", () => {
  const bundle = normalizeFinancialBundle(
    buildBaseBundle({
      symbol: "RELIANCE.NS",
      name: "Reliance Industries",
      currency: "INR",
      incomeOverride: {
        revenue: 1075675,
        grossProfit: 337540,
        operatingIncome: 121342,
        netIncome: 80775,
        eps: 59.69
      }
    })
  );

  const inc = bundle.statements.incomeStatements[0];
  assert.equal(inc.revenue, 1075675);
  assert.equal(inc.grossProfit, 337540);
  assert.equal(inc.operatingIncome, 121342);

  for (const field of BANKING_FIELDS) {
    assert.equal(inc[field], null);
  }
});

test("3. Missing and non-numeric optional banking fields normalize cleanly to null", () => {
  const bundle = normalizeFinancialBundle(
    buildBaseBundle({
      incomeOverride: {
        interestIncomeBank: 348615.15,
        nonInterestIncomeBank: undefined,
        loanLossProvision: "not-a-number",
        nonInterestExpenseBank: 0
      }
    })
  );

  const inc = bundle.statements.incomeStatements[0];
  assert.equal(inc.interestIncomeBank, 348615.15);
  assert.equal(inc.nonInterestIncomeBank, null);
  assert.equal(inc.totalInterestExpense, null);
  assert.equal(inc.netInterestIncome, null);
  assert.equal(inc.netInterestIncAfterLoanLossProv, null);
  assert.equal(inc.loanLossProvision, null);
  assert.equal(inc.nonInterestExpenseBank, 0);
});

test("4. Strict income statement schema still rejects genuinely unknown fields", () => {
  const validBundle = normalizeFinancialBundle(buildBaseBundle());
  validBundle.statements.incomeStatements[0].unexpectedBankingField = 123;

  assert.throws(
    () => validateNormalizedFinancialData(validBundle),
    (err) => err.name === "ZodError"
  );
});

test("5. Existing corporate financial metric calculations remain unchanged", () => {
  const stmtMeta = {
    revenue: buildVerifiedMeta("CURRENCY", "USD"),
    grossProfit: buildVerifiedMeta("CURRENCY", "USD"),
    operatingIncome: buildVerifiedMeta("CURRENCY", "USD"),
    netIncome: buildVerifiedMeta("CURRENCY", "USD"),
    eps: buildVerifiedMeta("CURRENCY_PER_SHARE", "USD"),
    totalAssets: buildVerifiedMeta("CURRENCY", "USD"),
    totalLiabilities: buildVerifiedMeta("CURRENCY", "USD"),
    totalShareholderEquity: buildVerifiedMeta("CURRENCY", "USD"),
    cashAndEquivalents: buildVerifiedMeta("CURRENCY", "USD"),
    totalDebt: buildVerifiedMeta("CURRENCY", "USD")
  };

  const metrics = calculateFinancialMetrics({
    company: { name: "Corp", ticker: "CORP", currency: "USD" },
    market: { price: 100, currency: "USD", fieldMetadata: { price: buildVerifiedMeta("CURRENCY_PER_SHARE", "USD") } },
    financials: {
      revenue: 1000,
      grossProfit: 400,
      operatingIncome: 250,
      netIncome: 150,
      eps: 5,
      totalAssets: 2000,
      totalLiabilities: 800,
      totalShareholderEquity: 1200,
      cashAndEquivalents: 300,
      totalDebt: 400,
      interestIncomeBank: null,
      nonInterestIncomeBank: null,
      fieldMetadata: stmtMeta,
      annualPeriods: [
        {
          fiscalDate: "2025-12-31",
          periodType: "Annual",
          currency: "USD",
          revenue: 1000,
          grossProfit: 400,
          operatingIncome: 250,
          netIncome: 150,
          eps: 5,
          totalAssets: 2000,
          totalLiabilities: 800,
          totalShareholderEquity: 1200,
          cashAndEquivalents: 300,
          totalDebt: 400,
          interestIncomeBank: null,
          nonInterestIncomeBank: null,
          fieldMetadata: stmtMeta
        }
      ]
    }
  });

  assert.equal(metrics.current.netProfitMargin, 0.15);
  assert.equal(metrics.current.grossProfitMargin, 40);
  assert.equal(metrics.current.operatingProfitMargin, 25);
  assert.equal(metrics.current.returnOnAssets, 0.075);
  assert.equal(metrics.current.roeEndingEquity, 12.5);
  assert.equal(metrics.current.peRatio, 20);
});
