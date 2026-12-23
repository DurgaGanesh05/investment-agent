/**
 * Phase 2 — Task 2.3: Financial Adapter and Schema Expansion
 */

import test from "node:test";
import assert from "node:assert/strict";

import { createFinancialProviderAdapter } from "../src/services/providers/financialProviderAdapter.js";
import { createIndianApiFinancialAdapter } from "../src/services/providers/indianApiFinancialAdapter.js";
import { normalizeFinancialBundle } from "../src/services/financial/financialNormalizationService.js";
import { validateNormalizedFinancialData } from "../src/schemas/normalizedFinancialSchemas.js";
import { getFinancialData, clearFinancialCache } from "../src/services/financialDataService.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";

test("1 & 2 & 3 & 4 & 5 & 6. Adapter and schema expansion map EBIT, EBITDA, D&A, interestExpense (preserving sign), current assets/liabilities, and metadata separately", async () => {
  clearFinancialCache();

  try {
    const adapter = createFinancialProviderAdapter({
      providerName: "Custom Test Provider",
      fetchFinancialBundle: async () => ({
        provider: "Custom Test Provider",
        providerSymbol: "T23",
        retrievedAt: "2026-11-26T12:00:00.000Z",
        identity: {
          name: "Task Two Three Corp",
          ticker: "T23",
          providerSymbol: "T23",
          currency: "USD",
          industry: "Technology Services",
          sector: "Technology"
        },
        quote: { price: 100, currency: "USD" },
        statements: {
          incomeStatements: [
            {
              fiscalDate: "2025-12-31",
              filingDate: "2026-02-10",
              periodType: "FY",
              reportingPeriodStart: "2025-01-01",
              reportingPeriodEnd: "2025-12-31",
              financialYear: 2025,
              consolidated: true,
              currency: "USD",
              currencySource: "STATEMENT_REPORTED",
              revenue: 1000,
              grossProfit: 600,
              operatingIncome: 250,
              ebit: 260,
              ebitda: 310,
              depreciationAndAmortization: 50,
              interestExpense: -18,
              netIncome: 150,
              eps: 5,
              dilutedShares: 30
            },
            {
              fiscalDate: "2024-12-31",
              filingDate: "2025-02-10",
              periodType: "FY",
              reportingPeriodStart: "2024-01-01",
              reportingPeriodEnd: "2024-12-31",
              financialYear: 2024,
              consolidated: true,
              currency: "USD",
              currencySource: "STATEMENT_REPORTED",
              revenue: 900,
              grossProfit: 540,
              operatingIncome: 200,
              ebit: null, // Must NOT silently alias operatingIncome (200)
              ebitda: 245,
              depreciationAndAmortization: 45,
              interestExpense: 15, // Positive sign preserved
              netIncome: 120,
              eps: 4,
              dilutedShares: 30
            }
          ],
          balanceSheets: [
            {
              fiscalDate: "2025-12-31",
              filingDate: "2026-02-10",
              periodType: "FY",
              financialYear: 2025,
              consolidated: true,
              currency: "USD",
              currencySource: "STATEMENT_REPORTED",
              totalAssets: 2000,
              totalCurrentAssets: 700,
              totalLiabilities: 800,
              totalCurrentLiabilities: 350,
              totalShareholderEquity: 1200,
              cashAndEquivalents: 300,
              totalDebt: 400
            },
            {
              fiscalDate: "2024-12-31",
              filingDate: "2025-02-10",
              periodType: "FY",
              financialYear: 2024,
              consolidated: true,
              currency: "USD",
              currencySource: "STATEMENT_REPORTED",
              totalAssets: 1800,
              totalCurrentAssets: 600,
              totalLiabilities: 750,
              totalCurrentLiabilities: 300,
              totalShareholderEquity: 1050,
              cashAndEquivalents: 250,
              totalDebt: 380
            }
          ],
          cashFlowStatements: []
        }
      })
    });

    const bundle = await adapter.fetchFinancialBundle("T23");
    const normalized = normalizeFinancialBundle(bundle);
    validateNormalizedFinancialData(normalized);

    const inc2025 = normalized.statements.incomeStatements[0];
    const inc2024 = normalized.statements.incomeStatements[1];
    const bal2025 = normalized.statements.balanceSheets[0];
    const bal2024 = normalized.statements.balanceSheets[1];

    // 1 & 2. EBIT mapped separately and never aliased from operatingIncome
    assert.equal(inc2025.operatingIncome, 250);
    assert.equal(inc2025.ebit, 260);
    assert.equal(inc2024.operatingIncome, 200);
    assert.equal(inc2024.ebit, null);

    // 3. EBITDA and D&A mapped separately
    assert.equal(inc2025.ebitda, 310);
    assert.equal(inc2025.depreciationAndAmortization, 50);
    assert.equal(inc2024.ebitda, 245);
    assert.equal(inc2024.depreciationAndAmortization, 45);

    // 4. Interest expense preserves provider-reported sign (-18 and +15)
    assert.equal(inc2025.interestExpense, -18);
    assert.equal(inc2024.interestExpense, 15);

    // 5. Current assets and current liabilities mapped on both years
    assert.equal(bal2025.totalCurrentAssets, 700);
    assert.equal(bal2025.totalCurrentLiabilities, 350);
    assert.equal(bal2024.totalCurrentAssets, 600);
    assert.equal(bal2024.totalCurrentLiabilities, 300);

    // 6 & 9. Field-level metadata preserved and unverified scale never becomes VERIFIED
    for (const field of ["ebit", "ebitda", "depreciationAndAmortization", "interestExpense"]) {
      assert.equal(inc2025.fieldMetadata[field].unit, "CURRENCY");
      assert.equal(inc2025.fieldMetadata[field].currency, "USD");
      assert.equal(inc2025.fieldMetadata[field].currencySource, "STATEMENT_REPORTED");
      assert.equal(inc2025.fieldMetadata[field].scale, "UNKNOWN");
      assert.equal(inc2025.fieldMetadata[field].scaleVerification, "UNVERIFIED");
    }
    for (const field of ["totalCurrentAssets", "totalCurrentLiabilities"]) {
      assert.equal(bal2025.fieldMetadata[field].unit, "CURRENCY");
      assert.equal(bal2025.fieldMetadata[field].currency, "USD");
      assert.equal(bal2025.fieldMetadata[field].currencySource, "STATEMENT_REPORTED");
      assert.equal(bal2025.fieldMetadata[field].scale, "UNKNOWN");
      assert.equal(bal2025.fieldMetadata[field].scaleVerification, "UNVERIFIED");
    }

    // 10 & 11 & 13. Legacy representation and completeness
    const legacy = await getFinancialData("T23", { adapter });
    assert.equal(legacy.metadata.completeness.complete, true);
    assert.equal(legacy.financials.ebit, 260);
    assert.equal(legacy.financials.ebitda, 310);
    assert.equal(legacy.financials.depreciationAndAmortization, 50);
    assert.equal(legacy.financials.interestExpense, -18);
    assert.equal(legacy.financials.totalCurrentAssets, 700);
    assert.equal(legacy.financials.totalCurrentLiabilities, 350);

    assert.equal(legacy.financials.annualPeriods[1].ebit, null);
    assert.equal(legacy.financials.annualPeriods[1].ebitda, 245);
    assert.equal(legacy.financials.annualPeriods[1].interestExpense, 15);
    assert.equal(legacy.financials.annualPeriods[1].totalCurrentAssets, 600);
    assert.equal(legacy.financials.annualPeriods[1].totalCurrentLiabilities, 300);

    // IndianAPI adapter maps D&A, TotalCurrentAssets, TotalCurrentLiabilities in FULL INR and leaves ebit/ebitda/interestExpense null
    const indianAdapter = createIndianApiFinancialAdapter({
      fetchEndpoint: async () => ({
        companyName: "Reliance Industries",
        industry: "Oil & Gas Operations",
        companyProfile: { exchangeCodeNse: "RELIANCE" },
        currentPrice: { NSE: "1340.00" },
        financials: [
          {
            FiscalYear: "2026",
            EndDate: "2026-03-31",
            Type: "Annual",
            stockFinancialMap: {
              INC: [
                { key: "TotalRevenue", value: "1000.00" },
                { key: "OperatingIncome", value: "200.00" },
                { key: "Depreciation/Amortization", value: "50.00" },
                { key: "NetIncome", value: "120.00" },
                { key: "DilutedEPSExcludingExtraOrdItems", value: "10.00" }
              ],
              BAL: [
                { key: "TotalAssets", value: "2000.00" },
                { key: "TotalCurrentAssets", value: "700.00" },
                { key: "TotalLiabilities", value: "800.00" },
                { key: "TotalCurrentLiabilities", value: "350.00" }
              ]
            }
          }
        ]
      })
    });
    const indBundle = await indianAdapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" });
    const indNorm = validateNormalizedFinancialData(normalizeFinancialBundle(indBundle));
    assert.equal(indNorm.statements.incomeStatements[0].depreciationAndAmortization, 50 * 10_000_000);
    assert.equal(indNorm.statements.incomeStatements[0].ebit, null);
    assert.equal(indNorm.statements.incomeStatements[0].ebitda, null);
    assert.equal(indNorm.statements.incomeStatements[0].interestExpense, null);
    assert.equal(indNorm.statements.balanceSheets[0].totalCurrentAssets, 700 * 10_000_000);
    assert.equal(indNorm.statements.balanceSheets[0].totalCurrentLiabilities, 350 * 10_000_000);
  } finally {
    clearFinancialCache();
  }
});

test("7 & 8 & 9. Missing and invalid optional fields normalize to null (never zero), preserve 0, and do not fail completeness", () => {
  const normalized = normalizeFinancialBundle({
    provider: "Custom Test Provider",
    providerSymbol: "T23B",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Task Two Three B", ticker: "T23B", providerSymbol: "T23B", currency: "USD", industry: "Technology Services", sector: "Technology" },
    quote: { price: 100, currency: "USD" },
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
          revenue: 1000,
          netIncome: 100,
          eps: 5,
          ebit: "N/A",
          ebitda: undefined,
          depreciationAndAmortization: "0x10",
          interestExpense: 0 // legitimate zero
        }
      ],
      balanceSheets: [
        {
          fiscalDate: "2025-12-31",
          periodType: "FY",
          financialYear: 2025,
          consolidated: true,
          currency: "USD",
          totalAssets: 2000,
          totalLiabilities: 800,
          cashAndEquivalents: 300,
          totalCurrentAssets: null,
          totalCurrentLiabilities: "None"
        }
      ],
      cashFlowStatements: []
    }
  });

  validateNormalizedFinancialData(normalized);
  assert.equal(normalized.metadata.completeness.requiredForAnalysis, true);

  const inc = normalized.statements.incomeStatements[0];
  const bal = normalized.statements.balanceSheets[0];

  assert.equal(inc.ebit, null);
  assert.equal(inc.ebitda, null);
  assert.equal(inc.depreciationAndAmortization, null);
  assert.equal(inc.interestExpense, 0);
  assert.equal(bal.totalCurrentAssets, null);
  assert.equal(bal.totalCurrentLiabilities, null);

  // Missing currency on statement leaves currencySource MISSING
  const noCurNorm = normalizeFinancialBundle({
    provider: "Custom Test Provider",
    providerSymbol: "T23C",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Task Two Three C", ticker: "T23C", providerSymbol: "T23C", currency: "USD", industry: "Technology Services", sector: "Technology" },
    quote: { price: 100, currency: "USD" },
    statements: {
      incomeStatements: [
        {
          fiscalDate: "2025-12-31",
          periodType: "FY",
          consolidated: true,
          currency: null,
          revenue: 1000,
          netIncome: 100,
          eps: 5,
          ebit: 200
        }
      ],
      balanceSheets: [
        {
          fiscalDate: "2025-12-31",
          periodType: "FY",
          consolidated: true,
          currency: null,
          totalAssets: 2000,
          totalLiabilities: 800,
          cashAndEquivalents: 300,
          totalCurrentAssets: 500
        }
      ],
      cashFlowStatements: []
    }
  });
  assert.equal(noCurNorm.statements.incomeStatements[0].fieldMetadata.ebit.currencySource, "MISSING");
  assert.equal(noCurNorm.statements.incomeStatements[0].fieldMetadata.ebit.scaleVerification, "UNVERIFIED");
  assert.equal(noCurNorm.statements.balanceSheets[0].fieldMetadata.totalCurrentAssets.currencySource, "MISSING");
});

test("12. Existing Task 2.1 and Task 2.2 calculations remain unchanged when Task 2.3 fields are present", async () => {
  const mkVerified = (unit = "CURRENCY") => ({
    unit,
    currency: "USD",
    scale: "FULL",
    scaleVerification: "VERIFIED",
    scaleSource: "SYNTHETIC_TEST_FIXTURE",
    currencySource: "STATEMENT_REPORTED"
  });

  clearFinancialCache();
  const legacy = await getFinancialData("T23", {
    adapter: {
      fetchFinancialBundle: async () => ({
        provider: "Custom Test Provider",
        providerSymbol: "T23",
        retrievedAt: "2026-11-26T12:00:00.000Z",
        identity: { name: "Task Two Three Corp", ticker: "T23", providerSymbol: "T23", currency: "USD", industry: "Technology Services", sector: "Technology" },
        quote: { price: 100, currency: "USD", fieldMetadata: { price: mkVerified("CURRENCY_PER_SHARE") } },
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
              revenue: 1000,
              grossProfit: 600,
              operatingIncome: 250,
              ebit: 260,
              ebitda: 310,
              depreciationAndAmortization: 50,
              interestExpense: -18,
              netIncome: 150,
              eps: 5,
              fieldMetadata: {
                revenue: mkVerified(),
                grossProfit: mkVerified(),
                operatingIncome: mkVerified(),
                ebit: mkVerified(),
                ebitda: mkVerified(),
                depreciationAndAmortization: mkVerified(),
                interestExpense: mkVerified(),
                netIncome: mkVerified(),
                eps: mkVerified("CURRENCY_PER_SHARE")
              }
            }
          ],
          balanceSheets: [
            {
              fiscalDate: "2025-12-31",
              periodType: "FY",
              financialYear: 2025,
              consolidated: true,
              currency: "USD",
              totalAssets: 2000,
              totalCurrentAssets: 700,
              totalLiabilities: 800,
              totalCurrentLiabilities: 350,
              totalShareholderEquity: 1200,
              cashAndEquivalents: 300,
              totalDebt: 400,
              fieldMetadata: {
                totalAssets: mkVerified(),
                totalCurrentAssets: mkVerified(),
                totalLiabilities: mkVerified(),
                totalCurrentLiabilities: mkVerified(),
                totalShareholderEquity: mkVerified(),
                cashAndEquivalents: mkVerified(),
                totalDebt: mkVerified()
              }
            }
          ],
          cashFlowStatements: []
        }
      })
    }
  });

  const metrics = calculateFinancialMetrics(legacy);
  assert.equal(metrics.netProfitMargin, 0.15);
  assert.equal(metrics.grossProfitMargin, 60);
  assert.equal(metrics.operatingProfitMargin, 25);
  assert.equal(metrics.roeEndingEquity, 12.5);
  assert.equal(metrics.debtToEquityRatio, 0.3333);
  assert.equal(metrics.peRatio, 20);
  clearFinancialCache();
});
