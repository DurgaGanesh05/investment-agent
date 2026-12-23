import test from "node:test";
import assert from "node:assert/strict";

import { createIndianApiFinancialAdapter } from "../src/services/providers/indianApiFinancialAdapter.js";
import { createFinancialProviderAdapter } from "../src/services/providers/financialProviderAdapter.js";
import { clearFinancialCache, getFinancialData } from "../src/services/financialDataService.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";
import {
  buildAnalysisPrompt,
  formatVerifiedFinancialContext
} from "../src/prompts/researchPrompts.js";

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

test("1 & 2 & 3 & 6 & 7 & 9 & 10. Corporate prompt context is materially reduced, preserves all essential metadata/nulls/gaps, and never mutates inputs", async () => {
  clearFinancialCache();
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildReliancePayload()
  });
  const financialData = await getFinancialData("RELIANCE.NS", {
    adapter,
    companyName: "Reliance Industries"
  });
  const financialMetrics = calculateFinancialMetrics(financialData);
  const originalDataSnapshot = structuredClone(financialData);
  const originalMetricsSnapshot = structuredClone(financialMetrics);

  const rawJsonLength = JSON.stringify(financialData).length;
  const compactJson = formatVerifiedFinancialContext(financialData, 0);
  const parsedCompact = JSON.parse(compactJson);

  // Material size reduction (no per-field fieldMetadata bloat, no duplicated top-level financials)
  assert.ok(compactJson.length < rawJsonLength * 0.5, `Expected >50% reduction, got ${compactJson.length} vs ${rawJsonLength}`);
  assert.equal(Object.hasOwn(parsedCompact.financials, "fieldMetadata"), false);
  assert.equal(Object.hasOwn(parsedCompact.financials, "revenue"), false);
  assert.equal(parsedCompact.financials.annualPeriods.length, 2);
  assert.equal(Object.hasOwn(parsedCompact.financials.annualPeriods[0], "fieldMetadata"), false);

  // Essential corporate, currency, scale, consolidation, null, and gap metadata preserved
  assert.equal(parsedCompact.company.issuerType, "CORPORATE");
  assert.equal(parsedCompact.company.currency, "INR");
  assert.equal(parsedCompact.market.unitSummary.scale, "FULL");
  assert.equal(parsedCompact.market.unitSummary.scaleVerification, "POLICY_VERIFIED");
  assert.equal(parsedCompact.financials.annualPeriods[0].unitSummary.scale, "FULL");
  assert.equal(parsedCompact.financials.annualPeriods[0].unitSummary.scaleVerification, "POLICY_VERIFIED");
  assert.ok(parsedCompact.financials.annualPeriods[0].unitSummary.scaleSources.includes("INDIANAPI_STOCK_INR_CRORES_POLICY"));
  assert.equal(parsedCompact.financials.annualPeriods[0].consolidated, null);
  assert.equal(parsedCompact.financials.annualPeriods[0].cashAndEquivalents, null);
  assert.equal(parsedCompact.metadata.completeness.status, "PARTIAL");
  assert.equal(parsedCompact.metadata.completeness.consolidationCompatibility, "UNVERIFIED_UNKNOWN");
  assert.equal(parsedCompact.metadata.completeness.calculationGaps.some((g) => g.includes("cashToLiabilityRatio")), false);
  assert.ok(parsedCompact.metadata.completeness.missingOptionalFields.includes("statements.balanceSheets[0].cashAndEquivalents"));

  // Full prompt with 3 external snippets preserves all integrity rules
  const prompt = buildAnalysisPrompt({
    company: "Reliance Industries",
    externalResearch: buildExternalResearch(),
    financialData,
    financialMetrics
  });
  assert.match(prompt, /<<<BEGIN_UNTRUSTED_EXTERNAL_RESEARCH_DATA>>>/);
  assert.match(prompt, /EXTERNAL RESEARCH INTEGRITY RULES:/);
  assert.match(prompt, /FINANCIAL DATA INTEGRITY RULES:/);
  assert.match(prompt, /DERIVED METRICS INTEGRITY RULES:/);
  assert.match(prompt, /NO FUTURE QUANTITATIVE CLAIMS/);
  assert.doesNotMatch(prompt, /BANKING ISSUER ANALYSIS RULES:/);

  // Original objects are never mutated
  assert.deepEqual(financialData, originalDataSnapshot);
  assert.deepEqual(financialMetrics, originalMetricsSnapshot);
});

test("4 & 11. Banking prompt context preserves all 7 banking fields, unit provenance, and BANKING ISSUER ANALYSIS RULES", async () => {
  clearFinancialCache();
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildHdfcPayload()
  });
  const financialData = await getFinancialData("HDFCBANK.NS", {
    adapter,
    companyName: "HDFC Bank"
  });
  const financialMetrics = calculateFinancialMetrics(financialData);

  const compact = JSON.parse(formatVerifiedFinancialContext(financialData, 0));
  assert.equal(compact.company.issuerType, "BANK");
  assert.equal(compact.company.currency, "INR");
  assert.equal(compact.financials.annualPeriods[0].interestIncomeBank, 348615.15 * 10_000_000);
  assert.equal(compact.financials.annualPeriods[0].netInterestIncome, 163123.92 * 10_000_000);
  assert.equal(compact.financials.annualPeriods[0].revenue, null);
  assert.equal(compact.financials.annualPeriods[0].unitSummary.scale, "FULL");

  const prompt = buildAnalysisPrompt({
    company: "HDFC Bank",
    externalResearch: buildExternalResearch(),
    financialData,
    financialMetrics
  });
  assert.match(prompt, /BANKING ISSUER ANALYSIS RULES:/);
  assert.match(prompt, /bankingOperatingIncome/);
});

test("5 & 8. USD custom adapter corporate vs INR and period/consolidation distinctions are preserved", async () => {
  clearFinancialCache();
  const usdAdapter = createFinancialProviderAdapter({
    providerName: "Custom Test Provider",
    fetchFinancialBundle: async () => ({
      provider: "Custom Test Provider",
      providerSymbol: "AAPL",
      retrievedAt: "2026-12-05T12:00:00.000Z",
      identity: {
        name: "Apple Inc.",
        ticker: "AAPL",
        providerSymbol: "AAPL",
        exchange: "NASDAQ",
        currency: "USD",
        industry: "Consumer Electronics",
        sector: "Technology"
      },
      quote: { price: 220, currency: "USD" },
      statements: {
        incomeStatements: [
          {
            fiscalDate: "2025-09-30",
            periodType: "FY",
            currency: "USD",
            currencySource: "STATEMENT_REPORTED",
            consolidated: true,
            revenue: 391035000000,
            netIncome: 93736000000,
            eps: 6.08
          }
        ],
        balanceSheets: [
          {
            fiscalDate: "2025-09-30",
            periodType: "FY",
            currency: "USD",
            currencySource: "STATEMENT_REPORTED",
            consolidated: true,
            totalAssets: 364980000000,
            totalLiabilities: 308030000000,
            cashAndEquivalents: 29943000000
          }
        ],
        cashFlowStatements: []
      }
    })
  });
  const aaplData = await getFinancialData("AAPL", { adapter: usdAdapter });
  const compact = JSON.parse(formatVerifiedFinancialContext(aaplData, 0));

  assert.equal(compact.company.currency, "USD");
  assert.equal(compact.financials.annualPeriods[0].periodType, "Annual");
  assert.equal(compact.financials.annualPeriods[0].consolidated, true);
  assert.equal(compact.financials.annualPeriods[0].unitSummary.scale, "UNKNOWN");
  assert.equal(compact.financials.annualPeriods[0].unitSummary.scaleVerification, "UNVERIFIED");
  assert.equal(compact.metadata.completeness.consolidationCompatibility, "VERIFIED_COMPATIBLE");
});

test("Hardening: MIXED scales, PARTIAL verification, explicit MISMATCH, currencyMismatches, annualPeriods: [], and cashFlowStatement.usable: false", () => {
  const mkMeta = (overrides = {}) => ({
    unit: "CURRENCY",
    currency: "USD",
    scale: "FULL",
    scaleVerification: "VERIFIED",
    scaleSource: "SEC_XBRL",
    currencySource: "STATEMENT_REPORTED",
    ...overrides
  });

  // 1 & 2. Mixed verified scales -> MIXED; one UNVERIFIED field -> PARTIAL + unverifiedFields
  const mixedAndPartialData = {
    company: { name: "Mixed Corp", ticker: "MIX", currency: "USD", issuerType: "CORPORATE" },
    market: {
      price: 100,
      currency: "USD",
      fieldMetadata: { price: mkMeta({ unit: "CURRENCY_PER_SHARE" }) }
    },
    financials: {
      annualPeriods: [
        {
          fiscalDate: "2025-12-31",
          periodType: "Annual",
          currency: "USD",
          consolidated: true,
          revenue: 1000,
          netIncome: 100,
          totalAssets: 2000,
          totalLiabilities: 800,
          dilutedShares: 50,
          operatingCashFlow: 120,
          fieldMetadata: {
            revenue: mkMeta({ scale: "FULL" }),
            netIncome: mkMeta({ scale: "THOUSANDS" }),
            totalAssets: mkMeta({ scale: "UNKNOWN", scaleVerification: "UNVERIFIED", scaleSource: null }),
            totalLiabilities: mkMeta({ scale: "FULL" }),
            dilutedShares: mkMeta({ unit: "SHARES", currency: null, currencySource: "MISSING" }),
            operatingCashFlow: mkMeta({ currency: "EUR" })
          },
          cashFlowStatement: {
            fiscalDate: "2025-12-31",
            periodType: "Annual",
            consolidated: true,
            usable: false
          }
        }
      ]
    }
  };

  const snapshot = structuredClone(mixedAndPartialData);
  const compactMixed = JSON.parse(formatVerifiedFinancialContext(mixedAndPartialData, 0));
  const summary = compactMixed.financials.annualPeriods[0].unitSummary;

  assert.equal(summary.scale, "MIXED");
  assert.equal(summary.scaleVerification, "PARTIAL");
  assert.deepEqual(summary.unverifiedFields, ["totalAssets"]);
  // Only CURRENCY / CURRENCY_PER_SHARE with differing currency are flagged (SHARES with null currency is NOT flagged)
  assert.deepEqual(summary.currencyMismatches, [{ field: "operatingCashFlow", currency: "EUR" }]);
  assert.equal(compactMixed.financials.annualPeriods[0].cashFlowStatement.usable, false);

  // 3. Explicit MISMATCH remains distinguishable and never collapses into UNVERIFIED or PARTIAL
  const mismatchData = structuredClone(mixedAndPartialData);
  mismatchData.financials.annualPeriods[0].fieldMetadata.totalAssets = mkMeta({
    scale: "FULL",
    scaleVerification: "MISMATCH",
    scaleSource: "CONFLICTING_FILINGS"
  });
  const compactMismatch = JSON.parse(formatVerifiedFinancialContext(mismatchData, 0));
  const mismatchSummary = compactMismatch.financials.annualPeriods[0].unitSummary;
  assert.equal(mismatchSummary.scaleVerification, "MISMATCH");
  assert.deepEqual(mismatchSummary.mismatchedFields, ["totalAssets"]);

  // 5. annualPeriods: [] safely uses top-level financials fallback without fieldMetadata bloat
  const emptyAnnualData = {
    company: { name: "Fallback Corp", ticker: "FBC", currency: "INR", issuerType: "CORPORATE" },
    financials: {
      revenue: 5000,
      netIncome: 400,
      cashAndEquivalents: null,
      fieldMetadata: {
        revenue: mkMeta({ currency: "INR", scaleVerification: "VERIFIED" }),
        netIncome: mkMeta({ currency: "USD", scaleVerification: "MISMATCH" }),
        cashAndEquivalents: mkMeta({ currency: null, scale: "UNKNOWN", scaleVerification: "UNVERIFIED", scaleSource: null, currencySource: "MISSING" })
      },
      annualPeriods: []
    }
  };
  const compactFallback = JSON.parse(formatVerifiedFinancialContext(emptyAnnualData, 0));
  assert.equal(compactFallback.financials.revenue, 5000);
  assert.equal(compactFallback.financials.cashAndEquivalents, null);
  assert.equal(Object.hasOwn(compactFallback.financials, "fieldMetadata"), false);
  assert.deepEqual(compactFallback.financials.annualPeriods, []);
  assert.equal(compactFallback.financials.unitSummary.scaleVerification, "MISMATCH");
  assert.deepEqual(compactFallback.financials.unitSummary.mismatchedFields, ["netIncome"]);
  assert.deepEqual(compactFallback.financials.unitSummary.currencyMismatches, [{ field: "netIncome", currency: "USD" }]);

  // Original object remains completely unmodified
  assert.deepEqual(mixedAndPartialData, snapshot);
});
