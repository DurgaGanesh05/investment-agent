import test from "node:test";
import assert from "node:assert/strict";

import { createIndianApiFinancialAdapter } from "../src/services/providers/indianApiFinancialAdapter.js";
import { createFinancialProviderAdapter } from "../src/services/providers/financialProviderAdapter.js";
import { normalizeFinancialBundle } from "../src/services/financial/financialNormalizationService.js";
import { validateNormalizedFinancialData } from "../src/schemas/normalizedFinancialSchemas.js";

const buildHdfcStockPayload = (overrides = {}) => ({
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
  ],
  ...overrides
});

const buildRelianceStockPayload = (overrides = {}) => ({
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
          { key: "TotalLiabilities", value: "1200000.00" },
          { key: "TotalEquity", value: "978140.00" }
        ],
        CAS: []
      }
    }
  ],
  ...overrides
});

test("1. HDFC Bank with verified banking industry and banking statements classifies as BANK", async () => {
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildHdfcStockPayload()
  });

  const bundle = await adapter.fetchFinancialBundle("HDFCBANK.NS", { companyName: "HDFC Bank" });
  const normalized = validateNormalizedFinancialData(normalizeFinancialBundle(bundle));

  assert.equal(normalized.company.issuerType, "BANK");
  assert.equal(normalized.company.issuerTypeBasis, "VERIFIED_BANK_INDUSTRY_AND_STATEMENTS");
  assert.equal(normalized.company.industry, "Regional Banks");
  assert.equal(normalized.company.industrySource, "INDIANAPI_STOCK_INDUSTRY");
  assert.equal(normalized.company.sector, null);
  assert.equal(normalized.company.sectorSource, null);
});

test("2. Reliance Industries with corporate industry and revenue classifies as CORPORATE", async () => {
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildRelianceStockPayload()
  });

  const bundle = await adapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" });
  const normalized = validateNormalizedFinancialData(normalizeFinancialBundle(bundle));

  assert.equal(normalized.company.issuerType, "CORPORATE");
  assert.equal(normalized.company.issuerTypeBasis, "VERIFIED_CORPORATE_INDUSTRY_AND_STATEMENTS");
  assert.equal(normalized.company.industry, "Oil & Gas Operations");
  assert.equal(normalized.company.industrySource, "INDIANAPI_STOCK_INDUSTRY");
});

test("3. Missing industry with insufficient statement evidence classifies as UNKNOWN", async () => {
  const payload = buildRelianceStockPayload({ industry: null });
  payload.financials[0].stockFinancialMap.INC = [
    { key: "NetIncome", value: "80775.00" },
    { key: "DilutedEPSExcludingExtraOrdItems", value: "59.69" }
  ];

  const adapter = createIndianApiFinancialAdapter({ fetchEndpoint: async () => payload });
  const bundle = await adapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" });
  const normalized = normalizeFinancialBundle(bundle);

  assert.equal(normalized.company.industry, null);
  assert.equal(normalized.company.industrySource, null);
  assert.equal(normalized.company.issuerType, "UNKNOWN");
  assert.equal(normalized.company.issuerTypeBasis, "MISSING_INDUSTRY_CLASSIFICATION_EVIDENCE");
});

test("4. Banking industry without banking statement fields classifies as UNKNOWN", async () => {
  const payload = buildHdfcStockPayload();
  payload.financials[0].stockFinancialMap.INC = [
    { key: "NetIncome", value: "76025.97" },
    { key: "DilutedEPSExcludingExtraOrdItems", value: "49.28" }
  ];

  const adapter = createIndianApiFinancialAdapter({ fetchEndpoint: async () => payload });
  const bundle = await adapter.fetchFinancialBundle("HDFCBANK.NS", { companyName: "HDFC Bank" });
  const normalized = normalizeFinancialBundle(bundle);

  assert.equal(normalized.company.industry, "Regional Banks");
  assert.equal(normalized.company.issuerType, "UNKNOWN");
  assert.equal(normalized.company.issuerTypeBasis, "BANK_INDUSTRY_WITHOUT_BANK_STATEMENTS");
});

test("5. Banking fields without verified banking industry (and ignoring discovery industry) classifies as UNKNOWN", async () => {
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildHdfcStockPayload({ industry: null })
  });

  const bundle = await adapter.fetchFinancialBundle("HDFCBANK.NS", { companyName: "HDFC Bank" });
  // Unverified discovery candidate industry must not leak into classification
  const normalized = normalizeFinancialBundle(bundle, {
    ticker: "HDFCBANK.NS",
    canonicalName: "HDFC Bank",
    industry: "Regional Banks"
  });

  assert.equal(normalized.company.industry, null);
  assert.equal(normalized.company.industrySource, null);
  assert.equal(normalized.company.issuerType, "UNKNOWN");
  assert.equal(normalized.company.issuerTypeBasis, "BANK_STATEMENTS_WITHOUT_BANK_INDUSTRY");
});

test("6. Conflicting corporate and banking evidence classifies as UNKNOWN", async () => {
  // Case A: Banking industry + corporate revenue
  const bankWithRevenue = buildHdfcStockPayload();
  bankWithRevenue.financials[0].stockFinancialMap.INC.push({ key: "TotalRevenue", value: "300000.00" });

  const adapterA = createIndianApiFinancialAdapter({ fetchEndpoint: async () => bankWithRevenue });
  const normA = normalizeFinancialBundle(
    await adapterA.fetchFinancialBundle("HDFCBANK.NS", { companyName: "HDFC Bank" })
  );
  assert.equal(normA.company.issuerType, "UNKNOWN");
  assert.equal(normA.company.issuerTypeBasis, "CONFLICTING_BANK_AND_CORPORATE_EVIDENCE");

  // Case B: Corporate industry + both revenue and banking netInterestIncome
  const corpWithNii = buildRelianceStockPayload();
  corpWithNii.financials[0].stockFinancialMap.INC.push({ key: "NetInterestIncome", value: "5000.00" });

  const adapterB = createIndianApiFinancialAdapter({ fetchEndpoint: async () => corpWithNii });
  const normB = normalizeFinancialBundle(
    await adapterB.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" })
  );
  assert.equal(normB.company.issuerType, "UNKNOWN");
  assert.equal(normB.company.issuerTypeBasis, "CONFLICTING_BANK_AND_CORPORATE_EVIDENCE");
});

test("7. Insurers, NBFCs, AMCs, and investment brokerages with revenue classify as UNKNOWN (not CORPORATE or BANK)", async () => {
  for (const label of [
    "Life Insurance",
    "Consumer Finance",
    "Asset Management",
    "Investment Banking & Brokerage",
    "Financial Services"
  ]) {
    const adapter = createIndianApiFinancialAdapter({
      fetchEndpoint: async () => buildRelianceStockPayload({ industry: label })
    });
    const norm = normalizeFinancialBundle(
      await adapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" })
    );
    assert.equal(norm.company.issuerType, "UNKNOWN", `Expected UNKNOWN for "${label}"`);
    assert.equal(norm.company.issuerTypeBasis, "NON_BANK_FINANCIAL_INSTITUTION");
  }
});

test("8. Unverified provider identity produces UNKNOWN classification", async () => {
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildHdfcStockPayload()
  });

  const bundle = await adapter.fetchFinancialBundle("HDFCBANK.NS", { companyName: "HDFC Bank" });
  bundle.identity.name = null;
  const normalized = normalizeFinancialBundle(bundle);

  assert.equal(normalized.metadata.providerIdentity.verified, false);
  assert.equal(normalized.company.issuerType, "UNKNOWN");
  assert.equal(normalized.company.issuerTypeBasis, "UNVERIFIED_PROVIDER_IDENTITY");
});

test("9. Custom provider / IndianAPI compatibility: missing industry/sector yields UNKNOWN, verified corporate industry yields CORPORATE, and provenance is preserved", async () => {
  const buildIndianAdapter = (overrides = {}) =>
    createIndianApiFinancialAdapter({
      fetchEndpoint: async () => buildRelianceStockPayload(overrides)
    });

  // Missing industry -> UNKNOWN (fetching & normalization still succeed)
  const legacyNorm = validateNormalizedFinancialData(
    normalizeFinancialBundle(
      await buildIndianAdapter({ industry: null }).fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" })
    )
  );
  assert.equal(legacyNorm.company.issuerType, "UNKNOWN");
  assert.equal(legacyNorm.company.issuerTypeBasis, "MISSING_INDUSTRY_CLASSIFICATION_EVIDENCE");
  assert.equal(legacyNorm.company.industry, null);
  assert.equal(legacyNorm.company.industrySource, null);
  assert.equal(legacyNorm.company.sector, null);
  assert.equal(legacyNorm.company.sectorSource, null);

  // Verified corporate industry -> CORPORATE
  const enrichedNorm = validateNormalizedFinancialData(
    normalizeFinancialBundle(
      await buildIndianAdapter({ industry: "Refineries" }).fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" })
    )
  );
  assert.equal(enrichedNorm.company.issuerType, "CORPORATE");
  assert.equal(enrichedNorm.company.issuerTypeBasis, "VERIFIED_CORPORATE_INDUSTRY_AND_STATEMENTS");
  assert.equal(enrichedNorm.company.industry, "Refineries");
  assert.equal(enrichedNorm.company.industrySource, "INDIANAPI_STOCK_INDUSTRY");

  // Company name containing "Bank" with non-bank corporate industry is not misclassified as BANK
  const softBankNorm = normalizeFinancialBundle(
    await buildIndianAdapter({
      companyName: "SoftBank India Corp",
      industry: "Telecom Services"
    }).fetchFinancialBundle("RELIANCE.NS", { companyName: "SoftBank India Corp" })
  );
  assert.equal(softBankNorm.company.issuerType, "CORPORATE");
});

test("10. Missing both industry and sector with corporate revenue classifies as UNKNOWN", async () => {
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildRelianceStockPayload({ industry: null })
  });

  const bundle = await adapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" });
  const normalized = validateNormalizedFinancialData(normalizeFinancialBundle(bundle));

  assert.equal(normalized.company.industry, null);
  assert.equal(normalized.company.sector, null);
  assert.equal(normalized.company.issuerType, "UNKNOWN");
  assert.equal(normalized.company.issuerTypeBasis, "MISSING_INDUSTRY_CLASSIFICATION_EVIDENCE");
});

test("11. Sector-only recognised non-financial evidence classifies as CORPORATE", async () => {
  const adapter = createFinancialProviderAdapter({
    providerName: "Custom Test Provider",
    fetchFinancialBundle: async () => ({
      provider: "Custom Test Provider",
      providerSymbol: "MSFT",
      retrievedAt: "2026-12-05T12:00:00.000Z",
      identity: {
        name: "Microsoft Corporation",
        ticker: "MSFT",
        providerSymbol: "MSFT",
        currency: "USD",
        exchange: "NASDAQ",
        sector: "Technology",
        sectorSource: "CUSTOM_SECTOR"
      },
      quote: { price: 420, currency: "USD" },
      statements: {
        incomeStatements: [{ fiscalDate: "2025-06-30", periodType: "FY", currency: "USD", revenue: 245122000000, netIncome: 88136000000, eps: 11.8 }],
        balanceSheets: [{ fiscalDate: "2025-06-30", periodType: "FY", currency: "USD", totalAssets: 512163000000, totalLiabilities: 243686000000, cashAndEquivalents: 75543000000 }],
        cashFlowStatements: []
      }
    })
  });

  const normalized = validateNormalizedFinancialData(
    normalizeFinancialBundle(await adapter.fetchFinancialBundle("MSFT"))
  );
  assert.equal(normalized.company.industry, null);
  assert.equal(normalized.company.sector, "Technology");
  assert.equal(normalized.company.sectorSource, "CUSTOM_SECTOR");
  assert.equal(normalized.company.issuerType, "CORPORATE");
  assert.equal(normalized.company.issuerTypeBasis, "VERIFIED_CORPORATE_INDUSTRY_AND_STATEMENTS");
});

test("12. Generic or ambiguous industry labels with corporate revenue classify as UNKNOWN", async () => {
  for (const label of ["Other", "Miscellaneous", "General", "Holdings", "Financial", "Finance", "Conglomerates", "---"]) {
    const adapter = createIndianApiFinancialAdapter({
      fetchEndpoint: async () => buildRelianceStockPayload({ industry: label })
    });
    const normalized = normalizeFinancialBundle(
      await adapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" })
    );
    assert.equal(normalized.company.issuerType, "UNKNOWN", `Expected UNKNOWN for generic/ambiguous label "${label}"`);
    assert.equal(normalized.company.issuerTypeBasis, "AMBIGUOUS_OR_GENERIC_INDUSTRY_EVIDENCE");
  }
});
