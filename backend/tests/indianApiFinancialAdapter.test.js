import test from "node:test";
import assert from "node:assert/strict";

import {
  createFinancialProviderAdapter,
  validateProviderAdapter
} from "../src/services/providers/financialProviderAdapter.js";
import {
  createIndianApiFinancialAdapter,
  INDIANAPI_STOCK_INR_CRORES_POLICY,
  INDIANAPI_STOCK_INR_PER_SHARE_POLICY
} from "../src/services/providers/indianApiFinancialAdapter.js";
import { normalizeFinancialBundle } from "../src/services/financial/financialNormalizationService.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";
import { env } from "../src/config/env.js";
import { buildAnalysisPrompt } from "../src/prompts/researchPrompts.js";
import { estimateMessagesTokens } from "../src/services/groqService.js";
import { fetchIndianApiEndpoint } from "../src/services/providers/indianApiProvider.js";
import {
  clearFinancialCache,
  getFinancialCacheSize,
  getFinancialData,
  hasFinancialCacheEntry
} from "../src/services/financialDataService.js";

const CRORE = 10_000_000;

const buildRelianceStockFixture = () => ({
  companyName: "Reliance Industries",
  industry: "Oil & Gas Operations",
  companyProfile: {
    isInId: "INE002A01018",
    exchangeCodeBse: "500325",
    exchangeCodeNse: "RELIANCE"
  },
  currentPrice: {
    BSE: "1341.00",
    NSE: "1341.60"
  },
  stockDetailsReusableData: {
    close: "1334.85",
    date: "4 Dec 2026",
    time: "10:29:36",
    price: "1341.00",
    marketCap: "1814713.45"
  },
  financials: [
    {
      FiscalYear: "2026",
      EndDate: "2026-03-31",
      Type: "Annual",
      StatementDate: "2021-03-31",
      fiscalPeriodNumber: 0,
      stockFinancialMap: {
        INC: [
          { key: "TotalRevenue", value: "1075675.00" },
          { key: "Revenue", value: "1075675.00" },
          { key: "GrossProfit", value: "337540.00" },
          { key: "OperatingIncome", value: "121342.00" },
          { key: "Depreciation/Amortization", value: "58941.00" },
          { key: "NetIncome", value: "80775.00" },
          { key: "DilutedEPSExcludingExtraOrdItems", value: "59.69" },
          { key: "DilutedWeightedAverageShares", value: "1353.27" }
        ],
        BAL: [
          { key: "TotalAssets", value: "2178140.00" },
          { key: "TotalCurrentAssets", value: "520000.00" },
          { key: "TotalLiabilities", value: "1200000.00" },
          { key: "TotalCurrentLiabilities", value: "410000.00" },
          { key: "TotalEquity", value: "978140.00" },
          { key: "CashandShortTermInvestments", value: "180000.00" },
          { key: "Cash", value: "98592.00" },
          { key: "TotalDebt", value: "304097.00" },
          { key: "TotalCommonSharesOutstanding", value: "1353.25" }
        ],
        CAS: [
          { key: "CashfromOperatingActivities", value: "178000.00" },
          { key: "CapitalExpenditures", value: "-115000.00" }
        ]
      }
    }
  ],
  stockFinancialData: []
});

test("malformed transport and identity errors never cache and each permits recovery", async () => {
  const oldFetch = globalThis.fetch;
  const oldKey = env.indianApiApiKey;
  const oldBase = env.indianApiBaseUrl;
  env.indianApiApiKey = "synthetic-offline-key";
  env.indianApiBaseUrl = "https://offline.invalid";
  const malformed = [
    { body: "not json", code: "MALFORMED_PROVIDER_RESPONSE" },
    { body: JSON.stringify([]), code: "MALFORMED_PROVIDER_RESPONSE" },
    { body: JSON.stringify({ ...buildRelianceStockFixture(), companyName: null }), code: "PROVIDER_IDENTITY_UNVERIFIED" },
    { body: JSON.stringify({ ...buildRelianceStockFixture(), companyProfile: { exchangeCodeNse: "WRONG" } }), code: "PROVIDER_IDENTITY_MISMATCH" }
  ];
  try {
    for (const scenario of malformed) {
      clearFinancialCache();
      let calls = 0;
      globalThis.fetch = async () => new Response(++calls === 1 ? scenario.body : JSON.stringify(buildRelianceStockFixture()), { status: 200 });
      const adapter = createIndianApiFinancialAdapter({ fetchEndpoint: (path, params) => fetchIndianApiEndpoint(path, params, { maxRetries: 0 }) });
      await assert.rejects(() => getFinancialData("RELIANCE.NS", { adapter, companyName: "Reliance Industries" }), { code: scenario.code });
      assert.equal(hasFinancialCacheEntry("RELIANCE.NS", "IndianAPI"), false);
      assert.equal((await getFinancialData("RELIANCE.NS", { adapter, companyName: "Reliance Industries" })).market.price, 1341.6);
      assert.equal(calls, 2);
    }
  } finally {
    globalThis.fetch = oldFetch;
    env.indianApiApiKey = oldKey;
    env.indianApiBaseUrl = oldBase;
    clearFinancialCache();
  }
});

const buildHdfcStockFixture = () => ({
  companyName: "HDFC Bank",
  industry: "Regional Banks",
  companyProfile: {
    isInId: "INE040A01034",
    exchangeCodeBse: "500180",
    exchangeCodeNse: "HDFCBANK"
  },
  currentPrice: {
    BSE: "862.55",
    NSE: "862.10"
  },
  stockDetailsReusableData: {
    close: "861.50",
    date: "4 Dec 2026",
    time: "10:29:36",
    price: "862.55",
    marketCap: "1327000.00"
  },
  financials: [
    {
      FiscalYear: "2026",
      EndDate: "2026-03-31",
      Type: "Annual",
      StatementDate: "2021-03-31",
      fiscalPeriodNumber: 0,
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
          { key: "DilutedWeightedAverageShares", value: "1542.80" }
        ],
        BAL: [
          { key: "TotalAssets", value: "4908040.84" },
          { key: "TotalLiabilities", value: "4321981.37" },
          { key: "TotalEquity", value: "586059.47" },
          { key: "CashDuefromBanks", value: "250000.00" },
          { key: "TotalDebt", value: "588484.55" },
          { key: "TotalCommonSharesOutstanding", value: "1539.34" }
        ],
        CAS: [
          { key: "CashfromOperatingActivities", value: "95000.00" },
          { key: "CapitalExpenditures", value: "-4200.00" }
        ]
      }
    }
  ]
});

test("1. Adapter satisfies provider-neutral contract and requires companyName or canonicalName", async () => {
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildRelianceStockFixture()
  });

  validateProviderAdapter(adapter);
  assert.equal(adapter.providerName, "IndianAPI");

  await assert.rejects(
    () => adapter.fetchFinancialBundle("RELIANCE.NS"),
    (err) => err.statusCode === 400 && err.code === "COMPANY_NAME_REQUIRED"
  );
});

test("2. Reliance corporate mapping converts Crores to FULL INR, keeps price/EPS in FULL INR, sets INR/EXPLICIT provenance, and leaves cashAndEquivalents null", async () => {
  let capturedPath = null;
  let capturedParams = null;
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async (path, params) => {
      capturedPath = path;
      capturedParams = params;
      return buildRelianceStockFixture();
    }
  });

  const rawBundle = await adapter.fetchFinancialBundle("RELIANCE.NS", {
    companyName: "Reliance Industries"
  });
  assert.equal(capturedPath, "/stock");
  assert.deepEqual(capturedParams, { name: "Reliance Industries" });

  const normalized = normalizeFinancialBundle(rawBundle);
  assert.equal(normalized.company.name, "Reliance Industries");
  assert.equal(normalized.company.isin, "INE002A01018");
  assert.equal(normalized.company.currency, "INR");
  assert.equal(normalized.company.exchange, null);
  assert.equal(normalized.company.securityType, null);

  // Price stays in FULL INR; exchange-ambiguous previousClose stays null/UNVERIFIED; marketCap & sharesOutstanding convert Crores -> FULL
  assert.equal(normalized.market.price, 1341.6);
  assert.equal(normalized.market.previousClose, null);
  assert.equal(normalized.market.marketCap, 1814713.45 * CRORE);
  assert.equal(normalized.market.sharesOutstanding, 1353.25 * CRORE);
  assert.equal(normalized.market.currency, "INR");
  assert.deepEqual(normalized.market.fieldMetadata.price, {
    unit: "CURRENCY_PER_SHARE",
    currency: "INR",
    scale: "FULL",
    scaleVerification: "POLICY_VERIFIED",
    scaleSource: INDIANAPI_STOCK_INR_PER_SHARE_POLICY,
    currencySource: "EXCHANGE_POLICY"
  });
  assert.deepEqual(normalized.market.fieldMetadata.previousClose, {
    unit: "CURRENCY_PER_SHARE",
    currency: "INR",
    scale: "UNKNOWN",
    scaleVerification: "UNVERIFIED",
    scaleSource: null,
    currencySource: "EXCHANGE_POLICY"
  });
  assert.deepEqual(normalized.market.fieldMetadata.marketCap, {
    unit: "CURRENCY",
    currency: "INR",
    scale: "FULL",
    scaleVerification: "POLICY_VERIFIED",
    scaleSource: INDIANAPI_STOCK_INR_CRORES_POLICY,
    currencySource: "EXCHANGE_POLICY"
  });
  assert.deepEqual(normalized.market.fieldMetadata.sharesOutstanding, {
    unit: "SHARES",
    currency: null,
    scale: "FULL",
    scaleVerification: "POLICY_VERIFIED",
    scaleSource: INDIANAPI_STOCK_INR_CRORES_POLICY,
    currencySource: "MISSING"
  });

  const inc = normalized.statements.incomeStatements[0];
  assert.equal(inc.fiscalDate, "2026-03-31");
  assert.equal(inc.periodType, "Annual");
  assert.equal(inc.financialYear, 2026);
  assert.equal(inc.currency, "INR");
  assert.equal(inc.consolidated, null);
  assert.equal(inc.revenue, 1075675 * CRORE);
  assert.equal(inc.grossProfit, 337540 * CRORE);
  assert.equal(inc.operatingIncome, 121342 * CRORE);
  assert.equal(inc.depreciationAndAmortization, 58941 * CRORE);
  assert.equal(inc.netIncome, 80775 * CRORE);
  assert.equal(inc.eps, 59.69);
  assert.equal(inc.dilutedShares, 1353.27 * CRORE);
  assert.deepEqual(inc.fieldMetadata.eps, {
    unit: "CURRENCY_PER_SHARE",
    currency: "INR",
    scale: "FULL",
    scaleVerification: "POLICY_VERIFIED",
    scaleSource: INDIANAPI_STOCK_INR_PER_SHARE_POLICY,
    currencySource: "EXCHANGE_POLICY"
  });
  assert.deepEqual(inc.fieldMetadata.revenue, {
    unit: "CURRENCY",
    currency: "INR",
    scale: "FULL",
    scaleVerification: "POLICY_VERIFIED",
    scaleSource: INDIANAPI_STOCK_INR_CRORES_POLICY,
    currencySource: "EXCHANGE_POLICY"
  });
  assert.deepEqual(inc.fieldMetadata.ebit, {
    unit: "CURRENCY",
    currency: "INR",
    scale: "UNKNOWN",
    scaleVerification: "UNVERIFIED",
    scaleSource: null,
    currencySource: "EXCHANGE_POLICY"
  });

  const bal = normalized.statements.balanceSheets[0];
  assert.equal(bal.totalAssets, 2178140 * CRORE);
  assert.equal(bal.totalLiabilities, 1200000 * CRORE);
  assert.equal(bal.totalShareholderEquity, 978140 * CRORE);
  assert.equal(bal.cashAndEquivalents, null);
  assert.equal(bal.fieldMetadata.cashAndEquivalents.scale, "UNKNOWN");
  assert.equal(bal.fieldMetadata.cashAndEquivalents.scaleVerification, "UNVERIFIED");

  const cas = normalized.statements.cashFlowStatements[0];
  assert.equal(cas.operatingCashFlow, 178000 * CRORE);
  assert.equal(cas.capitalExpenditures, -115000 * CRORE);
  assert.equal(cas.freeCashFlow, null);
});

test("3. HDFC banking mapping converts all 7 banking fields to FULL INR, leaves corporate revenue/profit and cashAndEquivalents null", async () => {
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildHdfcStockFixture()
  });

  const rawBundle = await adapter.fetchFinancialBundle("HDFCBANK.NS", {
    expectedIdentity: { canonicalName: "HDFC Bank" }
  });
  const normalized = normalizeFinancialBundle(rawBundle);

  const inc = normalized.statements.incomeStatements[0];
  assert.equal(inc.interestIncomeBank, 348615.15 * CRORE);
  assert.equal(inc.nonInterestIncomeBank, 146847.66 * CRORE);
  assert.equal(inc.totalInterestExpense, 185491.23 * CRORE);
  assert.equal(inc.netInterestIncome, 163123.92 * CRORE);
  assert.equal(inc.netInterestIncAfterLoanLossProv, 148698.25 * CRORE);
  assert.equal(inc.loanLossProvision, 14425.67 * CRORE);
  assert.equal(inc.nonInterestExpenseBank, -193404.46 * CRORE);
  assert.equal(inc.netIncome, 76025.97 * CRORE);
  assert.equal(inc.eps, 49.28);
  assert.equal(inc.revenue, null);
  assert.equal(inc.grossProfit, null);
  assert.equal(inc.operatingIncome, null);
  assert.equal(inc.fieldMetadata.netInterestIncome.scale, "FULL");
  assert.equal(inc.fieldMetadata.netInterestIncome.scaleVerification, "POLICY_VERIFIED");
  assert.equal(inc.fieldMetadata.revenue.scale, "UNKNOWN");

  const bal = normalized.statements.balanceSheets[0];
  assert.equal(bal.totalAssets, 4908040.84 * CRORE);
  assert.equal(bal.cashAndEquivalents, null);
  assert.equal(bal.totalCurrentAssets, null);
  assert.equal(bal.totalCurrentLiabilities, null);
});

test("4. Identity verification rejects mismatched NSE/BSE exchange codes even when companyName matches", async () => {
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildHdfcStockFixture()
  });

  await assert.rejects(
    () => adapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "HDFC Bank" }),
    (err) => err.statusCode === 502 && err.code === "PROVIDER_IDENTITY_MISMATCH"
  );

  await assert.rejects(
    () => adapter.fetchFinancialBundle("500325.BO", { companyName: "HDFC Bank" }),
    (err) => err.statusCode === 502 && err.code === "PROVIDER_IDENTITY_MISMATCH"
  );

  const missingCodeAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => ({
      ...buildHdfcStockFixture(),
      companyProfile: { isInId: "INE040A01034" }
    })
  });
  await assert.rejects(
    () => missingCodeAdapter.fetchFinancialBundle("HDFCBANK.NS", { companyName: "HDFC Bank" }),
    (err) => err.statusCode === 502 && err.code === "PROVIDER_IDENTITY_MISMATCH"
  );
});

test("5. Exchange-specific quote maps .NS to NSE only and .BO to BSE only without cross-exchange fallback", async () => {
  const nseOnlyMissingAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => ({
      ...buildRelianceStockFixture(),
      currentPrice: { BSE: "1341.00", NSE: null }
    })
  });
  const nseBundle = await nseOnlyMissingAdapter.fetchFinancialBundle("RELIANCE.NS", {
    companyName: "Reliance Industries"
  });
  assert.equal(nseBundle.quote.price, null);

  const bseOnlyMissingAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => ({
      ...buildRelianceStockFixture(),
      currentPrice: { BSE: null, NSE: "1341.60" }
    })
  });
  const bseBundle = await bseOnlyMissingAdapter.fetchFinancialBundle("500325.BO", {
    companyName: "Reliance Industries"
  });
  assert.equal(bseBundle.quote.price, null);

  const bsePresentAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildRelianceStockFixture()
  });
  const bsePresent = await bsePresentAdapter.fetchFinancialBundle("500325.BO", {
    companyName: "Reliance Industries"
  });
  assert.equal(bsePresent.quote.price, 1341.0);
  assert.equal(bsePresent.quote.currency, "INR");
  assert.equal(bsePresent.quote.marketCap, 1814713.45 * CRORE);
});

test("concurrent NSE and BSE cache entries are isolated and exchange mismatch recovers", async () => {
  clearFinancialCache();
  let calls = 0;
  let bad = true;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const adapter = createIndianApiFinancialAdapter({ fetchEndpoint: async () => {
    calls++;
    await gate;
    const payload = buildRelianceStockFixture();
    if (bad) payload.companyProfile.exchangeCodeNse = "WRONG";
    return payload;
  } });
  const nse = getFinancialData("RELIANCE.NS", { adapter, companyName: "Reliance Industries" });
  const bse = getFinancialData("500325.BO", { adapter, companyName: "Reliance Industries" });
  const nseRejected = assert.rejects(nse, { code: "PROVIDER_IDENTITY_MISMATCH" });
  release();
  await nseRejected;
  const bseData = await bse;
  assert.equal(bseData.market.price, 1341.0);
  assert.equal(hasFinancialCacheEntry("RELIANCE.NS", "IndianAPI"), false);
  assert.equal(hasFinancialCacheEntry("500325.BO", "IndianAPI"), true);
  bad = false;
  const nseData = await getFinancialData("RELIANCE.NS", { adapter, companyName: "Reliance Industries" });
  assert.equal(nseData.market.price, 1341.6);
  assert.equal(nseData.metadata.providerIdentity.ticker, "RELIANCE.NS");
  assert.equal(bseData.metadata.providerIdentity.ticker, "500325.BO");
  assert.equal(calls, 3);
  clearFinancialCache();
});

test("6. Unknown period types map to Unknown rather than Quarterly", async () => {
  const fixture = buildRelianceStockFixture();
  fixture.financials[0].Type = "Interim";

  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => fixture
  });
  const bundle = await adapter.fetchFinancialBundle("RELIANCE.NS", {
    companyName: "Reliance Industries"
  });
  assert.equal(bundle.statements.incomeStatements[0].periodType, "Unknown");
});

test("7. Consolidation stays unverified (null) and blocks YoY growth while verified FULL INR ratios compute safely", async () => {
  clearFinancialCache();
  const twoYearFixture = buildRelianceStockFixture();
  twoYearFixture.financials.push({
    FiscalYear: "2025",
    EndDate: "2025-03-31",
    Type: "Annual",
    StatementDate: "2021-03-31",
    stockFinancialMap: {
      INC: [
        { key: "TotalRevenue", value: "980136.00" },
        { key: "GrossProfit", value: "300000.00" },
        { key: "OperatingIncome", value: "110000.00" },
        { key: "NetIncome", value: "69648.00" },
        { key: "DilutedEPSExcludingExtraOrdItems", value: "51.47" }
      ],
      BAL: [
        { key: "TotalAssets", value: "1950121.00" },
        { key: "TotalLiabilities", value: "1100000.00" },
        { key: "TotalEquity", value: "850121.00" }
      ],
      CAS: []
    }
  });

  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => twoYearFixture
  });

  const data = await getFinancialData("RELIANCE.NS", {
    adapter,
    companyName: "Reliance Industries"
  });

  // Currency is INR, statements align on fiscalDate/currency, but consolidated is null and cashAndEquivalents is null
  assert.equal(data.company.currency, "INR");
  assert.equal(data.market.currency, "INR");
  assert.equal(data.periods.latestFilingDate, null);
  assert.equal(data.financials.freeCashFlow, null);
  assert.equal(data.financials.cashAndEquivalents, null);
  assert.equal(data.financials.annualPeriods.length, 2);
  assert.equal(data.financials.annualPeriods[0].consolidated, null);
  assert.equal(data.metadata.completeness.consolidationCompatibility, "UNVERIFIED_UNKNOWN");
  assert.equal(data.metadata.completeness.complete, true);
  assert.equal(data.metadata.completeness.status, "PARTIAL");
  assert.ok(data.metadata.completeness.missingOptionalFields.includes("statements.balanceSheets[0].cashAndEquivalents"));

  const metrics = calculateFinancialMetrics(data);
  // Verified FULL INR ratios compute accurately without Crore-scale distortion
  assert.equal(metrics.current.peRatio, Number((1341.6 / 59.69).toFixed(4)));
  assert.equal(Object.hasOwn(metrics.current, "cashToLiabilityRatio"), false);
  // Retired YoY growth metrics are not emitted
  assert.equal(Object.hasOwn(metrics.annual[0], "revenueGrowth"), false);
  assert.equal(Object.hasOwn(metrics.annual[0], "netIncomeGrowth"), false);
});

test("8. Zero, negative, and null Crore values convert accurately without sign or null distortion", async () => {
  const fixture = buildRelianceStockFixture();
  fixture.financials[0].stockFinancialMap.INC = [
    { key: "TotalRevenue", value: "0" },
    { key: "GrossProfit", value: "-12.50" },
    { key: "OperatingIncome", value: null },
    { key: "NetIncome", value: "0.00" },
    { key: "DilutedEPSExcludingExtraOrdItems", value: "0" }
  ];

  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => fixture
  });
  const bundle = await adapter.fetchFinancialBundle("RELIANCE.NS", {
    companyName: "Reliance Industries"
  });
  const inc = bundle.statements.incomeStatements[0];
  assert.equal(Object.is(inc.revenue, 0), true);
  assert.equal(inc.grossProfit, -125_000_000);
  assert.equal(inc.operatingIncome, null);
  assert.equal(Object.is(inc.netIncome, 0), true);
  assert.equal(Object.is(inc.eps, 0), true);
});

test("9. Financial array selection prefers financials, falls back to stockFinancialData only when absent/empty, and rejects malformed financials", async () => {
  const malformedAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => ({
      ...buildRelianceStockFixture(),
      financials: { unexpected: true },
      stockFinancialData: buildRelianceStockFixture().financials
    })
  });
  await assert.rejects(
    () => malformedAdapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" }),
    (err) => err.statusCode === 502 && err.code === "MALFORMED_PROVIDER_RESPONSE"
  );

  const fallbackAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => ({
      ...buildRelianceStockFixture(),
      financials: [],
      stockFinancialData: buildRelianceStockFixture().financials
    })
  });
  const fallbackBundle = await fallbackAdapter.fetchFinancialBundle("RELIANCE.NS", {
    companyName: "Reliance Industries"
  });
  assert.equal(fallbackBundle.statements.incomeStatements.length, 1);
});

test("10. Provider-specific cache isolates custom adapter and IndianAPI for the same ticker and keeps unverified custom metadata unchanged", async () => {
  clearFinancialCache();

  const customAdapter = createFinancialProviderAdapter({
    providerName: "Custom Test Provider",
    fetchFinancialBundle: async () => ({
      provider: "Custom Test Provider",
      providerSymbol: "RELIANCE.NS",
      retrievedAt: "2026-12-05T12:00:00.000Z",
      identity: {
        name: "Reliance Industries",
        ticker: "RELIANCE.NS",
        providerSymbol: "RELIANCE.NS",
        exchange: "NSE",
        exchangeMic: null,
        country: "IN",
        currency: "INR",
        securityType: "Common Stock",
        shareClass: null,
        isin: null
      },
      quote: {
        price: 1350,
        previousClose: null,
        marketCap: null,
        sharesOutstanding: null,
        currency: "INR",
        currencySource: "QUOTE_REPORTED",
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
            revenue: 1000,
            grossProfit: null,
            operatingIncome: null,
            netIncome: 100,
            eps: 10,
            interestIncomeBank: null,
            netInterestIncome: null,
            nonInterestIncomeBank: null,
            currency: "INR",
            unitScale: null,
            unitScaleSource: "UNKNOWN",
            currencySource: "EXPLICIT"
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
            totalAssets: 2000,
            totalLiabilities: 800,
            totalDebt: null,
            cashAndEquivalents: 200,
            totalShareholderEquity: null,
            currentAssets: null,
            currentLiabilities: null,
            currency: "INR",
            unitScale: null,
            unitScaleSource: "UNKNOWN",
            currencySource: "EXPLICIT"
          }
        ],
        cashFlows: []
      }
    })
  });

  const indianApiAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildRelianceStockFixture()
  });

  const customData = await getFinancialData("RELIANCE.NS", { adapter: customAdapter });
  const indianData = await getFinancialData("RELIANCE.NS", {
    adapter: indianApiAdapter,
    companyName: "Reliance Industries"
  });

  // Unverified custom adapter metadata remains UNKNOWN / UNVERIFIED
  assert.equal(customData.metadata.source, "Custom Test Provider");
  assert.equal(customData.financials.fieldMetadata.revenue.scale, "UNKNOWN");
  assert.equal(customData.financials.fieldMetadata.revenue.scaleVerification, "UNVERIFIED");
  // IndianAPI has exchange-scoped INR / FULL / POLICY_VERIFIED policy metadata
  assert.equal(indianData.metadata.source, "IndianAPI");
  assert.equal(indianData.financials.fieldMetadata.revenue.scale, "FULL");
  assert.equal(indianData.financials.fieldMetadata.revenue.scaleVerification, "POLICY_VERIFIED");
  assert.equal(getFinancialCacheSize(), 2);
});

test("11. End-to-end HDFC Bank through getFinancialData() converts banking fields to FULL INR, passes BANK completeness, and projects all 7 banking fields", async () => {
  clearFinancialCache();
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildHdfcStockFixture()
  });

  const normalized = normalizeFinancialBundle(
    await adapter.fetchFinancialBundle("HDFCBANK.NS", {
      expectedIdentity: { canonicalName: "HDFC Bank" }
    })
  );
  const inc = normalized.statements.incomeStatements[0];
  assert.equal(inc.interestIncomeBank, 348615.15 * CRORE);
  assert.equal(inc.netInterestIncome, 163123.92 * CRORE);
  assert.equal(inc.revenue, null);
  assert.equal(inc.grossProfit, null);
  assert.equal(inc.operatingIncome, null);
  assert.equal(normalized.metadata.completeness.complete, true);
  assert.deepEqual(normalized.metadata.completeness.missingRequiredFields, []);

  const data = await getFinancialData("HDFCBANK.NS", {
    adapter,
    expectedIdentity: {
      verified: true,
      ticker: "HDFCBANK.NS",
      canonicalName: "HDFC Bank"
    }
  });

  assert.equal(data.metadata.source, "IndianAPI");
  assert.equal(data.company.currency, "INR");
  assert.equal(data.company.issuerType, "BANK");
  assert.equal(data.company.issuerTypeBasis, "VERIFIED_BANK_INDUSTRY_AND_STATEMENTS");
  assert.equal(data.company.industry, "Regional Banks");
  assert.equal(data.company.industrySource, "INDIANAPI_STOCK_INDUSTRY");
  assert.equal(data.market.price, 862.1);
  assert.equal(data.financials.revenue, null);
  assert.equal(data.financials.cashAndEquivalents, null);
  assert.equal(data.financials.interestIncomeBank, 348615.15 * CRORE);
  assert.equal(data.financials.nonInterestIncomeBank, 146847.66 * CRORE);
  assert.equal(data.financials.totalInterestExpense, 185491.23 * CRORE);
  assert.equal(data.financials.netInterestIncome, 163123.92 * CRORE);
  assert.equal(data.financials.netInterestIncAfterLoanLossProv, 148698.25 * CRORE);
  assert.equal(data.financials.loanLossProvision, 14425.67 * CRORE);
  assert.equal(data.financials.nonInterestExpenseBank, -193404.46 * CRORE);
  assert.equal(data.financials.annualPeriods[0].interestIncomeBank, 348615.15 * CRORE);
  assert.equal(data.financials.annualPeriods[0].netInterestIncome, 163123.92 * CRORE);
  assert.equal(data.metadata.completeness.complete, true);
  assert.deepEqual(data.metadata.completeness.missingFields, []);
  assert.equal(data.metadata.completeness.status, "PARTIAL");
  assert.equal(data.metadata.completeness.normalizedStatus, "PARTIAL");
});

test("12. Unsuffixed ticker stays unverified (currency null, scale UNKNOWN, quote.price null)", async () => {
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildRelianceStockFixture()
  });

  const rawBundle = await adapter.fetchFinancialBundle("RELIANCE", {
    companyName: "Reliance Industries"
  });
  const normalized = normalizeFinancialBundle(rawBundle);

  assert.equal(normalized.company.providerSymbol, "RELIANCE");
  assert.equal(normalized.company.currency, null);
  assert.equal(normalized.market.price, null);
  assert.equal(normalized.statements.incomeStatements[0].revenue, 1075675);
  assert.equal(normalized.statements.incomeStatements[0].fieldMetadata.revenue.scale, "UNKNOWN");
  assert.equal(normalized.statements.incomeStatements[0].fieldMetadata.revenue.scaleVerification, "UNVERIFIED");
});

test("13. CAS mapping for Reliance corporate data scales Crores to FULL INR, ignores unsupported CAS keys, and never fabricates freeCashFlow", async () => {
  clearFinancialCache();
  const relianceWithCas = buildRelianceStockFixture();
  relianceWithCas.financials[0].stockFinancialMap.INC.push({ key: "MinorityInterest", value: "-14979.00" });
  relianceWithCas.financials[0].stockFinancialMap.CAS = [
    { key: "CashfromOperatingActivities", value: "192113.00" },
    { key: "CapitalExpenditures", value: "-122916.00" },
    { key: "NetChangeinCash", value: "39475.00" },
    { key: "CashTaxesPaid", value: "9608.00" },
    { key: "CashInterestPaid", value: "39981.00" },
    { key: "periodType", value: "Months" },
    { key: "periodLength", value: "12" }
  ];
  relianceWithCas.stockFinancialData = structuredClone(relianceWithCas.financials);

  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => relianceWithCas
  });

  const bundle = await adapter.fetchFinancialBundle("RELIANCE.NS", {
    companyName: "Reliance Industries"
  });
  const normalized = normalizeFinancialBundle(bundle);

  assert.equal(normalized.statements.cashFlowStatements.length, 1);
  const cas = normalized.statements.cashFlowStatements[0];
  assert.equal(cas.operatingCashFlow, 192113 * CRORE);
  assert.equal(cas.capitalExpenditures, -122916 * CRORE);
  assert.equal(cas.freeCashFlow, null);
  assert.equal(cas.consolidated, null);
  assert.equal(normalized.statements.incomeStatements[0].consolidated, null);
  assert.equal(normalized.statements.balanceSheets[0].consolidated, null);

  assert.equal(cas.fieldMetadata.operatingCashFlow.currency, "INR");
  assert.equal(cas.fieldMetadata.operatingCashFlow.scale, "FULL");
  assert.equal(cas.fieldMetadata.operatingCashFlow.scaleVerification, "POLICY_VERIFIED");
  assert.equal(cas.fieldMetadata.capitalExpenditures.scale, "FULL");
  assert.equal(cas.fieldMetadata.capitalExpenditures.scaleVerification, "POLICY_VERIFIED");
  assert.equal(cas.fieldMetadata.freeCashFlow.scale, "UNKNOWN");
  assert.equal(cas.fieldMetadata.freeCashFlow.scaleVerification, "UNVERIFIED");

  // Unsupported CAS keys do not leak into strict CashFlowStatementSchema
  assert.equal(Object.hasOwn(cas, "netChangeInCash"), false);
  assert.equal(Object.hasOwn(cas, "cashTaxesPaid"), false);
  assert.equal(Object.hasOwn(cas, "cashInterestPaid"), false);

  // Retired cash-flow metrics remain absent from metrics output
  const legacy = await getFinancialData("RELIANCE.NS", {
    adapter,
    companyName: "Reliance Industries"
  });
  const metrics = calculateFinancialMetrics(legacy);
  assert.equal(Object.hasOwn(metrics.current, "operatingCashFlowMargin"), false);
  assert.equal(Object.hasOwn(metrics.current, "operatingCashFlowToNetIncome"), false);
  assert.equal(Object.hasOwn(metrics.current, "freeCashFlowToNetIncome"), false);
});

test("14. CAS mapping for HDFC Bank scales Crores to FULL INR, preserves consolidated: null despite MinorityInterest, and keeps cash-flow metrics fail-closed", async () => {
  clearFinancialCache();
  const hdfcWithCas = buildHdfcStockFixture();
  hdfcWithCas.financials[0].stockFinancialMap.INC.push({ key: "MinorityInterest", value: "-3193.49" });
  hdfcWithCas.financials[0].stockFinancialMap.BAL.push({ key: "MinorityInterest", value: "22384.96" });
  hdfcWithCas.financials[0].stockFinancialMap.CAS = [
    { key: "CashfromOperatingActivities", value: "113506.38" },
    { key: "CapitalExpenditures", value: "-3889.97" },
    { key: "NetChangeinCash", value: "61978.15" },
    { key: "CashTaxesPaid", value: "22656.37" }
  ];

  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => hdfcWithCas
  });

  const normalized = normalizeFinancialBundle(
    await adapter.fetchFinancialBundle("HDFCBANK.NS", { companyName: "HDFC Bank" })
  );
  assert.equal(normalized.statements.cashFlowStatements.length, 1);
  const cas = normalized.statements.cashFlowStatements[0];
  assert.equal(cas.operatingCashFlow, 113506.38 * CRORE);
  assert.equal(cas.capitalExpenditures, -3889.97 * CRORE);
  assert.equal(cas.freeCashFlow, null);
  assert.equal(cas.consolidated, null);

  const legacy = await getFinancialData("HDFCBANK.NS", {
    adapter,
    companyName: "HDFC Bank"
  });
  const metrics = calculateFinancialMetrics(legacy);
  assert.equal(Object.hasOwn(metrics.current, "operatingCashFlowMargin"), false);
  assert.equal(Object.hasOwn(metrics.current, "operatingCashFlowToNetIncome"), false);
  assert.equal(Object.hasOwn(metrics.current, "freeCashFlowToNetIncome"), false);
});

test("15. Missing CAS record and missing CAS fields remain absent/null (never 0) and never fabricate freeCashFlow", async () => {
  clearFinancialCache();

  // Absent CAS section -> cashFlowStatements: []
  const noCasFixture = buildRelianceStockFixture();
  delete noCasFixture.financials[0].stockFinancialMap.CAS;
  const noCasAdapter = createIndianApiFinancialAdapter({ fetchEndpoint: async () => noCasFixture });
  const noCasNorm = normalizeFinancialBundle(
    await noCasAdapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" })
  );
  assert.deepEqual(noCasNorm.statements.cashFlowStatements, []);
  assert.equal(noCasNorm.metadata.completeness.status, "PARTIAL");

  // Present CAS section with missing operatingCashFlow & capitalExpenditures -> null (never 0)
  const emptyCasFieldsFixture = buildRelianceStockFixture();
  emptyCasFieldsFixture.financials[0].stockFinancialMap.CAS = [
    { key: "NetChangeinCash", value: "100.00" }
  ];
  const emptyCasAdapter = createIndianApiFinancialAdapter({ fetchEndpoint: async () => emptyCasFieldsFixture });
  const emptyCasNorm = normalizeFinancialBundle(
    await emptyCasAdapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" })
  );
  assert.equal(emptyCasNorm.statements.cashFlowStatements.length, 1);
  const cas = emptyCasNorm.statements.cashFlowStatements[0];
  assert.equal(cas.operatingCashFlow, null);
  assert.equal(cas.capitalExpenditures, null);
  assert.equal(cas.freeCashFlow, null);
  assert.equal(cas.fieldMetadata.operatingCashFlow.currencySource, "EXCHANGE_POLICY");
  assert.equal(cas.fieldMetadata.operatingCashFlow.scale, "UNKNOWN");
  assert.equal(cas.fieldMetadata.operatingCashFlow.scaleVerification, "UNVERIFIED");
});

test("16. Genuine zero CAS values are preserved distinctly from missing CAS fields", async () => {
  const zeroCasFixture = buildRelianceStockFixture();
  zeroCasFixture.financials[0].stockFinancialMap.CAS = [
    { key: "CashfromOperatingActivities", value: "0.00" }
    // CapitalExpenditures intentionally omitted -> must stay null, not 0
  ];
  const adapter = createIndianApiFinancialAdapter({ fetchEndpoint: async () => zeroCasFixture });
  const normalized = normalizeFinancialBundle(
    await adapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" })
  );

  const cas = normalized.statements.cashFlowStatements[0];
  assert.equal(cas.operatingCashFlow, 0);
  assert.equal(cas.fieldMetadata.operatingCashFlow.scale, "FULL");
  assert.equal(cas.fieldMetadata.operatingCashFlow.scaleVerification, "POLICY_VERIFIED");
  assert.equal(cas.capitalExpenditures, null);
  assert.equal(cas.fieldMetadata.capitalExpenditures.scale, "UNKNOWN");
  assert.equal(cas.fieldMetadata.capitalExpenditures.scaleVerification, "UNVERIFIED");
  assert.equal(cas.freeCashFlow, null);
});

test("17. Unsuffixed ticker CAS stays unscaled/unverified and cash-flow metrics fail closed", async () => {
  const unsuffixedFixture = buildRelianceStockFixture();
  unsuffixedFixture.financials[0].stockFinancialMap.CAS = [
    { key: "CashfromOperatingActivities", value: "192113.00" },
    { key: "CapitalExpenditures", value: "-122916.00" }
  ];
  const adapter = createIndianApiFinancialAdapter({ fetchEndpoint: async () => unsuffixedFixture });
  const normalized = normalizeFinancialBundle(
    await adapter.fetchFinancialBundle("RELIANCE", { companyName: "Reliance Industries" })
  );

  const cas = normalized.statements.cashFlowStatements[0];
  assert.equal(cas.operatingCashFlow, 192113);
  assert.equal(cas.capitalExpenditures, -122916);
  assert.equal(cas.fieldMetadata.operatingCashFlow.scale, "UNKNOWN");
  assert.equal(cas.fieldMetadata.operatingCashFlow.scaleVerification, "UNVERIFIED");
});

test("18. Exchange-safe quote mapping: .NS uses currentPrice.NSE only, .BO uses currentPrice.BSE only, and neither uses reusable.price or ambiguous close", async () => {
  const relianceAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildRelianceStockFixture()
  });
  const relianceNs = normalizeFinancialBundle(
    await relianceAdapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" })
  );
  assert.equal(relianceNs.market.price, 1341.6); // currentPrice.NSE, not stockDetailsReusableData.price (1341.00)
  assert.equal(relianceNs.market.previousClose, null);
  assert.equal(relianceNs.market.priceTimestamp, null);
  assert.equal(relianceNs.market.isDelayed, null);

  const relianceBo = normalizeFinancialBundle(
    await relianceAdapter.fetchFinancialBundle("500325.BO", { companyName: "Reliance Industries" })
  );
  assert.equal(relianceBo.market.price, 1341.0); // currentPrice.BSE
  assert.equal(relianceBo.market.previousClose, null);
  assert.equal(relianceBo.market.fieldMetadata.previousClose.scaleVerification, "UNVERIFIED");

  const hdfcAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildHdfcStockFixture()
  });
  const hdfcNs = normalizeFinancialBundle(
    await hdfcAdapter.fetchFinancialBundle("HDFCBANK.NS", { companyName: "HDFC Bank" })
  );
  assert.equal(hdfcNs.market.price, 862.1); // currentPrice.NSE, not stockDetailsReusableData.price (862.55)
  assert.equal(hdfcNs.market.previousClose, null);

  // Missing exchange-specific price remains null even when other exchange or reusable.price exists
  const missingNseFixture = buildRelianceStockFixture();
  missingNseFixture.currentPrice = { BSE: "1341.00" };
  const missingNseAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => missingNseFixture
  });
  const missingNse = normalizeFinancialBundle(
    await missingNseAdapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" })
  );
  assert.equal(missingNse.market.price, null);
  assert.equal(missingNse.metadata.completeness.status, "INCOMPLETE");
});

test("19. Reporting metadata hardening: stale StatementDate is ignored, EndDate/FiscalYear/Type map cleanly, and unsupported dates stay null", async () => {
  const fixture = buildRelianceStockFixture();
  fixture.financials[0].StatementDate = "2021-03-31";
  fixture.financials[0].EndDate = "2026-03-31";
  fixture.financials[0].FiscalYear = "2026";
  fixture.financials[0].Type = "Annual";

  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => fixture
  });
  const normalized = normalizeFinancialBundle(
    await adapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" })
  );

  const inc = normalized.statements.incomeStatements[0];
  assert.equal(inc.fiscalDate, "2026-03-31");
  assert.equal(inc.financialYear, 2026);
  assert.equal(inc.periodType, "Annual");
  assert.equal(inc.filingDate, null);
  assert.equal(inc.acceptedDate, null);
  assert.equal(inc.reportingPeriodStart, null);
  assert.equal(inc.reportingPeriodEnd, null);
  assert.equal(inc.sourceUrl, null);
  assert.equal(normalized.periods.latestFilingDate, null);
  assert.equal(normalized.periods.latestFiscalDate, "2026-03-31");
});

test("20. Area 1 & 2: Exchange-scoped Crore policy distinguishes POLICY_VERIFIED/EXCHANGE_POLICY from provider-explicit metadata and stays accepted downstream", async () => {
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildRelianceStockFixture()
  });

  // .BO also uses exchange-scoped policy without scaling per-share EPS/price or fabricating missing fields
  clearFinancialCache();
  const boData = await getFinancialData("500325.BO", {
    adapter,
    companyName: "Reliance Industries"
  });
  assert.equal(boData.financials.fieldMetadata.revenue.currencySource, "EXCHANGE_POLICY");
  assert.equal(boData.financials.fieldMetadata.revenue.scaleVerification, "POLICY_VERIFIED");
  assert.equal(boData.financials.fieldMetadata.revenue.scaleSource, INDIANAPI_STOCK_INR_CRORES_POLICY);
  assert.equal(boData.financials.fieldMetadata.eps.scaleVerification, "POLICY_VERIFIED");
  assert.equal(boData.financials.fieldMetadata.eps.scaleSource, INDIANAPI_STOCK_INR_PER_SHARE_POLICY);
  assert.equal(boData.financials.eps, 59.69); // per-share value NOT scaled by 1e7
  assert.equal(boData.market.price, 1341); // BSE price NOT scaled by 1e7
  assert.equal(boData.financials.cashAndEquivalents, null);

  // Downstream calculateFinancialMetrics accepts POLICY_VERIFIED / EXCHANGE_POLICY without downgrading verified ratios
  const metrics = calculateFinancialMetrics(boData);
  assert.equal(typeof metrics.current.netProfitMargin, "number");
  assert.equal(typeof metrics.current.returnOnAssets, "number");
  assert.equal(typeof metrics.current.peRatio, "number");
  assert.equal(Object.hasOwn(metrics.current, "cashToLiabilityRatio"), false);

  // Unknown/missing scale still fails closed even when currencySource is EXCHANGE_POLICY
  const downgraded = structuredClone(boData);
  downgraded.financials.fieldMetadata.revenue.scaleVerification = "UNVERIFIED";
  downgraded.financials.fieldMetadata.revenue.scale = "UNKNOWN";
  downgraded.financials.fieldMetadata.revenue.scaleSource = null;
  downgraded.financials.annualPeriods[0].fieldMetadata = downgraded.financials.fieldMetadata;
  const blockedMetrics = calculateFinancialMetrics(downgraded);
  assert.equal(blockedMetrics.current.netProfitMargin, null);
  assert.ok(blockedMetrics.calculationGaps.some((g) => g.includes("netProfitMargin (unverified scale")));
});

test("F-11 annual shares select newest dated BAL regardless of provider order and expose the as-of date", async () => {
  for (const [builder, symbol, company, expectedPrice] of [
    [buildRelianceStockFixture, "RELIANCE.NS", "Reliance Industries", 1341.6],
    [buildHdfcStockFixture, "500180.BO", "HDFC Bank", 862.55]
  ]) {
    const payload = builder();
    const newest = structuredClone(payload.financials[0]);
    const older = structuredClone(newest);
    older.EndDate = "2025-03-31"; older.FiscalYear = "2025";
    older.stockFinancialMap.BAL.find(entry => entry.key === "TotalCommonSharesOutstanding").value = "100";
    const newestShares = Number(newest.stockFinancialMap.BAL.find(entry => entry.key === "TotalCommonSharesOutstanding").value) * CRORE;
    for (const records of [[older, newest], [newest, older]]) {
      payload.financials = records;
      let calls = 0;
      const adapter = createIndianApiFinancialAdapter({ fetchEndpoint: async () => { calls++; return structuredClone(payload); } });
      const bundle = await adapter.fetchFinancialBundle(symbol, { companyName: company });
      assert.equal(calls, 1);
      const normalized = normalizeFinancialBundle(bundle);
      assert.equal(normalized.market.sharesOutstanding, newestShares);
      assert.equal(normalized.market.sharesOutstandingAsOf, "2026-03-31");
      assert.equal(normalized.market.price, expectedPrice);
      clearFinancialCache();
      const data = await getFinancialData(symbol, { adapter, companyName: company });
      assert.equal(data.market.sharesOutstanding, newestShares);
      assert.equal(data.market.sharesOutstandingAsOf, "2026-03-31");
      const datedPrompt = buildAnalysisPrompt({ company, financialData: data, financialMetrics: null, externalResearch: null });
      const withoutDate = structuredClone(data); delete withoutDate.market.sharesOutstandingAsOf;
      const oldPrompt = buildAnalysisPrompt({ company, financialData: withoutDate, financialMetrics: null, externalResearch: null });
      assert.match(datedPrompt, /"sharesOutstandingAsOf":\s*"2026-03-31"/);
      const tokens = prompt => estimateMessagesTokens([{ role: "user", content: prompt }]).estimatedInputTokens;
      assert.ok(tokens(datedPrompt) > tokens(oldPrompt));
      assert.ok(tokens(datedPrompt) - tokens(oldPrompt) <= 20);
      await getFinancialData(symbol, { adapter, companyName: company });
      assert.equal(calls, 2);
    }
  }
  clearFinancialCache();
});

test("F-11 annual shares fail closed for missing, invalid or conflicting source periods and preserve genuine zero", async () => {
  const original = buildRelianceStockFixture();
  const newest = original.financials[0];
  const older = structuredClone(newest);
  older.EndDate = "2025-03-31"; older.FiscalYear = "2025";
  const share = record => record.stockFinancialMap.BAL.find(entry => entry.key === "TotalCommonSharesOutstanding");
  const cases = [
    { kind: "newest-missing", change: records => { records[1].stockFinancialMap.BAL = records[1].stockFinancialMap.BAL.filter(item => item.key !== "TotalCommonSharesOutstanding"); }, expected: null },
    { kind: "newest-null", change: records => { share(records[1]).value = null; }, expected: null },
    { kind: "newest-malformed", change: records => { share(records[1]).value = "not-a-number"; }, expected: null },
    { kind: "negative-share-count", change: records => { share(records[1]).value = "-1"; }, expected: null },
    { kind: "unknown-date", change: records => { records[0].EndDate = null; }, expected: null },
    { kind: "invalid-date", change: records => { records[0].EndDate = "2025-02-30"; }, expected: null },
    { kind: "conflicting-annual-record", change: records => { const conflict = structuredClone(records[1]); share(conflict).value = "7"; records.push(conflict); }, expected: null },
    { kind: "conflicting-keys", change: records => { records[1].stockFinancialMap.BAL.push({ key: "TotalCommonSharesOutstanding", value: "7" }); }, expected: null },
    { kind: "zero", change: records => { share(records[1]).value = "0"; }, expected: 0 }
  ];
  for (const scenario of cases) {
    const payload = structuredClone(original);
    const records = [structuredClone(older), structuredClone(newest)];
    scenario.change(records); payload.financials = records;
    const adapter = createIndianApiFinancialAdapter({ fetchEndpoint: async () => payload });
    const normalized = normalizeFinancialBundle(await adapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" }));
    assert.equal(normalized.market.sharesOutstanding, scenario.expected, scenario.kind);
    assert.equal(normalized.market.sharesOutstandingAsOf ?? null, scenario.expected === 0 ? "2026-03-31" : null, scenario.kind);
  }
});

test("IR-05 normalized share identifiers reject conflicts in either order and deduplicate equal values", async () => {
  for (const reverse of [false, true]) for (const conflicting of [false, true]) {
    const payload = buildRelianceStockFixture();
    const entries = payload.financials[0].stockFinancialMap.BAL;
    const share = entries.find(item => item.key === "TotalCommonSharesOutstanding");
    entries.push({ key: " TotalCommonSharesOutstanding ", value: conflicting ? "7" : share.value });
    if (reverse) entries.reverse();
    const adapter = createIndianApiFinancialAdapter({ fetchEndpoint: async () => payload });
    const normalized = normalizeFinancialBundle(await adapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" }));
    assert.equal(normalized.market.sharesOutstanding, conflicting ? null : Number(share.value) * 10_000_000);
    assert.equal(normalized.market.sharesOutstandingAsOf ?? null, conflicting ? null : "2026-03-31");
  }
});
