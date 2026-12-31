// Synthetic fixtures adapted from existing offline prompt and cache tests. No live data is fetched.
import { createIndianApiFinancialAdapter } from "../../src/services/providers/indianApiFinancialAdapter.js";
import { createFinancialProviderAdapter } from "../../src/services/providers/financialProviderAdapter.js";
import { clearFinancialCache, getFinancialData } from "../../src/services/financialDataService.js";
import { calculateFinancialMetrics } from "../../src/services/financialMetricsService.js";

const buildReliancePayload = () => ({
  companyName: "Reliance Industries",
  industry: "Oil & Gas Operations",
  companyProfile: {
    isInId: "INE002A01018",
    exchangeCodeBse: "500325",
    exchangeCodeNse: "RELIANCE"
  },
  currentPrice: { NSE: "1341.60", BSE: "1341.00" },
  stockDetailsReusableData: { close: "1334.85", marketCap: "1814713.45" },
  financials: [
    {
      FiscalYear: "2026",
      EndDate: "2026-03-31",
      Type: "Annual",
      stockFinancialMap: {
        INC: [
          { key: "TotalRevenue", value: "1075675.00" },
          { key: "GrossProfit", value: "337540.00" },
          { key: "OperatingIncome", value: "121342.00" },
          { key: "NetIncome", value: "80775.00" },
          { key: "DilutedEPSExcludingExtraOrdItems", value: "59.69" }
        ],
        BAL: [
          { key: "TotalAssets", value: "2178140.00" },
          { key: "TotalLiabilities", value: "1274110.00" },
          { key: "TotalEquity", value: "904030.00" }
        ],
        CAS: []
      }
    },
    {
      FiscalYear: "2025",
      EndDate: "2025-03-31",
      Type: "Annual",
      stockFinancialMap: {
        INC: [
          { key: "TotalRevenue", value: "980136.00" },
          { key: "NetIncome", value: "69648.00" },
          { key: "DilutedEPSExcludingExtraOrdItems", value: "51.47" }
        ],
        BAL: [
          { key: "TotalAssets", value: "1950121.00" },
          { key: "TotalLiabilities", value: "1106921.00" },
          { key: "TotalEquity", value: "843200.00" }
        ],
        CAS: []
      }
    }
  ]
});

const buildHdfcPayload = () => ({
  companyName: "HDFC Bank",
  industry: "Regional Banks",
  companyProfile: {
    isInId: "INE040A01034",
    exchangeCodeBse: "500180",
    exchangeCodeNse: "HDFCBANK"
  },
  currentPrice: { NSE: "862.10", BSE: "862.55" },
  stockDetailsReusableData: { close: "861.50", marketCap: "1327000.00" },
  financials: [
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
          { key: "DilutedEPSExcludingExtraOrdItems", value: "49.28" }
        ],
        BAL: [
          { key: "TotalAssets", value: "4908040.84" },
          { key: "TotalLiabilities", value: "4321981.37" },
          { key: "TotalEquity", value: "586059.47" }
        ],
        CAS: []
      }
    }
  ]
});

const buildExternalResearch = () => ({
  metadata: { retrievedAt: "2026-12-06T00:00:00Z" },
  results: [1, 2, 3].map((i) => ({
    title: `Company operational update ${i}`,
    url: `https://example.com/update-${i}`,
    domain: "example.com",
    sourceType: "independent_news",
    announcementStatus: "CONFIRMED",
    relevanceScore: 0.9,
    publishedDate: "2026-11-20",
    ageInDays: 16,
    isStale: false,
    content: "B".repeat(300)
  }))
});

const buildMockBundle = (symbol = "RELIANCE.NS", price = 1350, provider = "IndianAPI") => ({
  provider,
  providerSymbol: symbol,
  retrievedAt: "2026-12-05T12:00:00.000Z",
  identity: {
    name: symbol === "RELIANCE.NS" ? "Reliance Industries" : `${symbol} Corp`,
    ticker: symbol,
    providerSymbol: symbol,
    exchange: symbol.endsWith(".NS") ? "NSE" : "NASDAQ",
    exchangeMic: null,
    country: symbol.endsWith(".NS") ? "IN" : "US",
    currency: symbol.endsWith(".NS") ? "INR" : "USD",
    securityType: "Common Stock",
    shareClass: null,
    isin: null
  },
  quote: {
    price,
    previousClose: price - 1,
    marketCap: 1_000_000,
    sharesOutstanding: 1_000,
    currency: symbol.endsWith(".NS") ? "INR" : "USD",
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
        consolidated: true,
        sourceUrl: null,
        revenue: 1000,
        grossProfit: 400,
        operatingIncome: 250,
        netIncome: 200,
        eps: 2.0,
        interestIncomeBank: null,
        netInterestIncome: null,
        nonInterestIncomeBank: null,
        currency: symbol.endsWith(".NS") ? "INR" : "USD",
        unitScale: 1,
        unitScaleSource: "EXPLICIT",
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
        consolidated: true,
        sourceUrl: null,
        totalAssets: 2000,
        totalLiabilities: 800,
        totalDebt: 300,
        cashAndEquivalents: 500,
        totalShareholderEquity: 1200,
        currentAssets: 900,
        currentLiabilities: 400,
        currency: symbol.endsWith(".NS") ? "INR" : "USD",
        unitScale: 1,
        unitScaleSource: "EXPLICIT",
        currencySource: "EXPLICIT"
      }
    ],
    cashFlows: []
  }
});


export const buildMeasurementFixtures = async () => {
  const dataFor = async (ticker, name, payload) => {
    clearFinancialCache();
    const adapter = createIndianApiFinancialAdapter({ fetchEndpoint: async () => payload });
    return getFinancialData(ticker, { adapter, companyName: name });
  };
  const corporate = await dataFor("RELIANCE.NS", "Reliance Industries", buildReliancePayload());
  const bank = await dataFor("HDFCBANK.NS", "HDFC Bank", buildHdfcPayload());
  clearFinancialCache();
  const completeAdapter = createFinancialProviderAdapter({ providerName: "Complete Fixture", fetchFinancialBundle: async (symbol) => {
    const bundle = buildMockBundle(symbol, 1350, "Complete Fixture");
    Object.assign(bundle.identity, { exchange: "NSE", exchangeMic: "XNSE", country: "IN", currency: "INR", securityType: "Common Stock", shareClass: "Ordinary", isin: "INE000000001", industry: "Software" });
    Object.assign(bundle.quote, { priceTimestamp: "2026-12-05T12:00:00.000Z" });
    const common = { fiscalDate: "2026-03-31", filingDate: "2026-05-01", periodType: "Annual", reportingPeriodStart: "2025-04-01", reportingPeriodEnd: "2026-03-31", financialYear: 2026, consolidated: true, currency: "INR", currencySource: "STATEMENT_REPORTED" };
    Object.assign(bundle.statements.incomeStatements[0], common, { dilutedShares: 100 });
    Object.assign(bundle.statements.balanceSheets[0], common);
    bundle.statements.cashFlowStatements = [{ ...common, operatingCashFlow: 250, capitalExpenditures: -50, freeCashFlow: 200 }];
    return bundle;
  } });
  const complete = await getFinancialData("RELIANCE.NS", { adapter: completeAdapter });
  clearFinancialCache();
  const evidence = buildExternalResearch();
  evidence.company = { name: "Reliance Industries", ticker: "RELIANCE.NS" };
  Object.assign(evidence.metadata, { provider: "tavily", query: "synthetic query", responseTimeMs: 1, requestId: "synthetic-id", retrievedAt: "2026-12-06T00:00:00.000Z" });
  for (const item of evidence.results) { item.sourceType = "other"; item.publishedDate = "2026-11-20T00:00:00.000Z"; }
  const fiveYears = buildReliancePayload();
  fiveYears.financials = Array.from({ length: 5 }, (_, i) => {
    const record = structuredClone(fiveYears.financials[i % 2]);
    record.FiscalYear = String(2026 - i); record.EndDate = `${2026 - i}-03-31`;
    return record;
  });
  const history = await dataFor("RELIANCE.NS", "Reliance Industries", fiveYears);
  const largeFinancialPayload = structuredClone(fiveYears);
  largeFinancialPayload.industry = "Synthetic industry descriptor ".repeat(500);
  const largeFinancial = await dataFor("RELIANCE.NS", "Reliance Industries", largeFinancialPayload);
  const bankEvidence = structuredClone(evidence);
  bankEvidence.company = { name: "HDFC Bank", ticker: "HDFCBANK.NS" };
  const longEvidence = structuredClone(evidence);
  for (const [i, item] of longEvidence.results.entries()) {
    item.title = `Synthetic evidence ${i} ${"long title ".repeat(40)}`;
    item.url = `https://example.com/${"path/".repeat(80)}${i}`;
    item.content = "Synthetic contextual detail. ".repeat(100);
  }
  const duplicateEvidence = structuredClone(evidence);
  duplicateEvidence.results = Array.from({ length: 3 }, () => structuredClone(duplicateEvidence.results[0]));
  const fixtures = [
    { id: "corporate_partial_no_evidence", data: corporate, evidence: null },
    { id: "corporate_partial_three_evidence", data: corporate, evidence },
    { id: "bank_partial_three_evidence", data: bank, evidence: bankEvidence },
    { id: "corporate_complete_no_evidence", data: complete, evidence: null },
    { id: "corporate_five_year_history", data: history, evidence },
    { id: "corporate_large_financial_metadata", data: largeFinancial, evidence },
    { id: "corporate_long_evidence_metadata", data: history, evidence: longEvidence },
    { id: "corporate_duplicate_preselected_evidence", data: corporate, evidence: duplicateEvidence }
  ];
  for (const item of fixtures) item.data.metadata.retrievedAt = "2026-12-05T12:00:00.000Z";
  return fixtures.map((item) => ({ ...item, metrics: calculateFinancialMetrics(item.data), company: item.data.company.name }));
};

// Reconstruct the historical instruction block without changing the evidence or JSON contract.
export const historicalPrompt = prompt => prompt.replace(
  /- Ground business, financial and competitive advantage claims[^\n]*\n- Never name or compare other companies[^\n]*\n- Do not assert external events as facts in any narrative; discuss risks or hypothetical future scenarios instead\. Source evidence is provided separately\.\n/,
  "- Ground financial claims in given data; note unavailable values. Never assert valuation or fair-value comparisons. Never name peers or give industry averages.\n"
);
