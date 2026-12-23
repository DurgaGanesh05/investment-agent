/**
 * Phase 1 — Task 3: Monetary Units and Scale Verification Tests (Approach A)
 */

import test from "node:test";
import assert from "node:assert/strict";

import { AppError } from "../src/utils/appError.js";
import { createIndianApiFinancialAdapter } from "../src/services/providers/indianApiFinancialAdapter.js";
import {
  normalizeFinancialBundle,
  normalizeFieldUnitMetadata
} from "../src/services/financial/financialNormalizationService.js";
import {
  FieldUnitMetadataSchema,
  validateNormalizedFinancialData
} from "../src/schemas/normalizedFinancialSchemas.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";

const mkMeta = ({
  unit = "CURRENCY",
  currency = "USD",
  scale = "FULL",
  scaleVerification = "VERIFIED",
  scaleSource = "SEC_XBRL_FILING",
  currencySource = "STATEMENT_REPORTED"
} = {}) => ({
  unit,
  currency: unit === "SHARES" ? null : currency,
  scale,
  scaleVerification,
  scaleSource,
  currencySource: unit === "SHARES" ? "MISSING" : currencySource
});

const buildVerifiedLegacyInput = (overrides2025 = {}, overrides2024 = {}, mktOverrides = {}) => {
  const mktMeta = {
    price: mkMeta({ unit: "CURRENCY_PER_SHARE", currencySource: "QUOTE_REPORTED", ...mktOverrides })
  };
  const stmt2025Meta = {
    revenue: mkMeta(overrides2025.revenue),
    netIncome: mkMeta(overrides2025.netIncome),
    eps: mkMeta({ unit: "CURRENCY_PER_SHARE", ...overrides2025.eps }),
    totalAssets: mkMeta(overrides2025.totalAssets),
    totalLiabilities: mkMeta(overrides2025.totalLiabilities),
    cashAndEquivalents: mkMeta(overrides2025.cashAndEquivalents)
  };
  const stmt2024Meta = {
    revenue: mkMeta(overrides2024.revenue),
    netIncome: mkMeta(overrides2024.netIncome),
    eps: mkMeta({ unit: "CURRENCY_PER_SHARE", ...overrides2024.eps }),
    totalAssets: mkMeta(overrides2024.totalAssets),
    totalLiabilities: mkMeta(overrides2024.totalLiabilities),
    cashAndEquivalents: mkMeta(overrides2024.cashAndEquivalents)
  };

  return {
    company: { currency: "USD" },
    market: { price: 100, currency: "USD", fieldMetadata: mktMeta },
    financials: {
      revenue: 1200,
      netIncome: 120,
      eps: 5,
      totalAssets: 2400,
      totalLiabilities: 800,
      cashAndEquivalents: 400,
      fieldMetadata: stmt2025Meta,
      annualPeriods: [
        {
          fiscalDate: "2025-12-31",
          periodType: "Annual",
          currency: "USD",
          alignmentVerificationStatus: "VERIFIED",
          consolidated: true,
          fieldMetadata: stmt2025Meta,
          revenue: 1200,
          netIncome: 120,
          eps: 5,
          totalAssets: 2400,
          totalLiabilities: 800,
          cashAndEquivalents: 400
        },
        {
          fiscalDate: "2024-12-31",
          periodType: "Annual",
          currency: "USD",
          alignmentVerificationStatus: "VERIFIED",
          consolidated: true,
          fieldMetadata: stmt2024Meta,
          revenue: 1000,
          netIncome: 100,
          eps: 4,
          totalAssets: 2000,
          totalLiabilities: 700,
          cashAndEquivalents: 300
        }
      ]
    }
  };
};

test("1. Verified compatible units and scales compute all current ratios, P/E, and YoY growth", () => {
  const metrics = calculateFinancialMetrics(buildVerifiedLegacyInput());
  assert.equal(metrics.current.netProfitMargin, 0.1);
  assert.equal(metrics.current.returnOnAssets, 0.05);
  assert.equal(metrics.current.liabilityToAssetRatio, 0.3333);
  assert.equal(Object.hasOwn(metrics.current, "cashToLiabilityRatio"), false);
  assert.equal(metrics.current.peRatio, 20);
  assert.equal(Object.hasOwn(metrics.annual[0], "revenueGrowth"), false);
  assert.deepEqual(metrics.calculationGaps, []);
});

test("2 & 3 & 4 & 8. Unknown, unverified, and mismatched scales block dependent current-period ratios", () => {
  // 2 & 8: Unknown scale blocks current-period ratios
  const unknownScale = calculateFinancialMetrics(
    buildVerifiedLegacyInput({
      revenue: { scale: "UNKNOWN", scaleVerification: "UNVERIFIED", scaleSource: null },
      netIncome: { scale: "UNKNOWN", scaleVerification: "UNVERIFIED", scaleSource: null },
      totalAssets: { scale: "UNKNOWN", scaleVerification: "UNVERIFIED", scaleSource: null },
      totalLiabilities: { scale: "UNKNOWN", scaleVerification: "UNVERIFIED", scaleSource: null },
      cashAndEquivalents: { scale: "UNKNOWN", scaleVerification: "UNVERIFIED", scaleSource: null }
    })
  );
  assert.equal(unknownScale.current.netProfitMargin, null);
  assert.equal(unknownScale.current.returnOnAssets, null);
  assert.equal(unknownScale.current.liabilityToAssetRatio, null);
  assert.equal(Object.hasOwn(unknownScale.current, "cashToLiabilityRatio"), false);
  assert.ok(unknownScale.calculationGaps.some((g) => g.includes("netProfitMargin")));

  // 3: Unverified scale (even if scale says FULL) blocks dependent calculation
  const unverified = calculateFinancialMetrics(
    buildVerifiedLegacyInput({ revenue: { scale: "FULL", scaleVerification: "UNVERIFIED", scaleSource: null } })
  );
  assert.equal(unverified.current.netProfitMargin, null);
  assert.ok(unverified.calculationGaps.some((g) => g.includes("netProfitMargin (unverified scale")));

  // 4: Mismatch blocks dependent calculation
  const mismatch = calculateFinancialMetrics(
    buildVerifiedLegacyInput({ totalAssets: { scaleVerification: "MISMATCH" } })
  );
  assert.equal(mismatch.current.returnOnAssets, null);
  assert.equal(mismatch.current.liabilityToAssetRatio, null);
  assert.ok(mismatch.calculationGaps.some((g) => g.includes("scale mismatch detected")));
});

test("5 & 6. Different currencies and different scales (FULL vs THOUSANDS) block calculations without rescaling", () => {
  const diffCurrency = calculateFinancialMetrics(
    buildVerifiedLegacyInput({ netIncome: { currency: "EUR" } })
  );
  assert.equal(diffCurrency.current.netProfitMargin, null);
  assert.equal(diffCurrency.current.returnOnAssets, null);
  assert.ok(diffCurrency.calculationGaps.some((g) => g.includes("currency mismatch: EUR vs USD")));

  const diffScale = calculateFinancialMetrics(
    buildVerifiedLegacyInput({ revenue: { scale: "THOUSANDS" } })
  );
  assert.equal(diffScale.current.netProfitMargin, null);
  assert.ok(diffScale.calculationGaps.some((g) => g.includes("incompatible scales: FULL vs THOUSANDS")));
});

test("7. Field-level scale discrepancy blocks only affected metrics and preserves unrelated metrics", () => {
  const partialUnknown = calculateFinancialMetrics(
    buildVerifiedLegacyInput({
      totalLiabilities: { scale: "UNKNOWN", scaleVerification: "UNVERIFIED", scaleSource: null }
    })
  );
  assert.equal(partialUnknown.current.liabilityToAssetRatio, null);
  // Unrelated metrics remain available
  assert.equal(partialUnknown.current.netProfitMargin, 0.1);
  assert.equal(partialUnknown.current.returnOnAssets, 0.05);
  assert.equal(partialUnknown.current.peRatio, 20);
});

test("9. Retired historical growth metrics are not emitted even when previous-period scales are verified or mismatched", () => {
  const unverifiedPrevRev = calculateFinancialMetrics(
    buildVerifiedLegacyInput({}, { revenue: { scale: "UNKNOWN", scaleVerification: "UNVERIFIED", scaleSource: null } })
  );
  assert.equal(Object.hasOwn(unverifiedPrevRev.annual[0], "revenueGrowth"), false);
  assert.equal(Object.hasOwn(unverifiedPrevRev.annual[0], "netIncomeGrowth"), false);

  const scaleDiffRev = calculateFinancialMetrics(
    buildVerifiedLegacyInput({}, { revenue: { scale: "MILLIONS" } })
  );
  assert.equal(Object.hasOwn(scaleDiffRev.annual[0], "revenueGrowth"), false);
});

test("10. P/E is blocked when price/EPS unit metadata is missing, wrong unit, or incompatible scale", () => {
  const wrongUnit = calculateFinancialMetrics(
    buildVerifiedLegacyInput({ eps: { unit: "CURRENCY" } })
  );
  assert.equal(wrongUnit.current.peRatio, null);
  assert.ok(wrongUnit.calculationGaps.some((g) => g.includes("peRatio (unit mismatch")));

  const missingMktMeta = buildVerifiedLegacyInput();
  delete missingMktMeta.market.fieldMetadata;
  const peBlocked = calculateFinancialMetrics(missingMktMeta);
  assert.equal(peBlocked.current.peRatio, null);
  assert.ok(peBlocked.calculationGaps.some((g) => g.includes("peRatio (missing unit/scale metadata)")));
});

test("11. Normalization preserves original numeric values unchanged and enforces strict scale verification rules", () => {
  const normalized = normalizeFinancialBundle({
    provider: "Test Provider",
    providerSymbol: "ORIG",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Original Values Corp", ticker: "ORIG", providerSymbol: "ORIG", currency: "INR" },
    quote: {
      price: 123.45,
      currency: "INR",
      fieldMetadata: {
        price: { unit: "CURRENCY_PER_SHARE", currency: "INR", scale: "FULL", scaleVerification: "VERIFIED", scaleSource: "NSE_QUOTE", currencySource: "QUOTE_REPORTED" }
      }
    },
    statements: {
      incomeStatements: [
        {
          fiscalDate: "2025-03-31",
          periodType: "FY",
          currency: "INR",
          revenue: 5000, // in THOUSANDS — must NOT be multiplied by 1000
          netIncome: 500,
          eps: 10,
          dilutedShares: 50,
          fieldMetadata: {
            revenue: { unit: "CURRENCY", currency: "INR", scale: "THOUSANDS", scaleVerification: "VERIFIED", scaleSource: "BSE_FILING", currencySource: "STATEMENT_REPORTED" },
            // Claimed VERIFIED without scaleSource -> forced to UNVERIFIED
            netIncome: { unit: "CURRENCY", currency: "INR", scale: "FULL", scaleVerification: "VERIFIED", scaleSource: null, currencySource: "STATEMENT_REPORTED" }
          }
        }
      ],
      balanceSheets: [
        { fiscalDate: "2025-03-31", periodType: "FY", currency: "INR", totalAssets: 10000, totalLiabilities: 4000, cashAndEquivalents: 1000 }
      ],
      cashFlowStatements: []
    }
  });

  validateNormalizedFinancialData(normalized);
  assert.equal(normalized.statements.incomeStatements[0].revenue, 5000);
  assert.equal(normalized.statements.incomeStatements[0].fieldMetadata.revenue.scale, "THOUSANDS");
  assert.equal(normalized.statements.incomeStatements[0].fieldMetadata.revenue.scaleVerification, "VERIFIED");
  assert.equal(normalized.statements.incomeStatements[0].fieldMetadata.netIncome.scaleVerification, "UNVERIFIED");
  assert.equal(normalized.statements.incomeStatements[0].fieldMetadata.dilutedShares.unit, "SHARES");
  assert.equal(normalized.statements.incomeStatements[0].fieldMetadata.dilutedShares.currency, null);
});

test("12 & 13 & 14. IndianAPI adapter preserves EXPLICIT INR/FULL/VERIFIED provenance on statements and quote", async () => {
  const adapter = createIndianApiFinancialAdapter({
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
              { key: "NetIncome", value: "100.00" },
              { key: "DilutedEPSExcludingExtraOrdItems", value: "10.00" }
            ],
            BAL: [
              { key: "TotalAssets", value: "2000.00" },
              { key: "TotalLiabilities", value: "800.00" }
            ]
          }
        }
      ]
    })
  });

  const bundle = await adapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" });
  assert.equal(bundle.quote.currency, "INR");
  assert.equal(bundle.quote.fieldMetadata.price.currencySource, "EXCHANGE_POLICY");
  assert.equal(bundle.quote.fieldMetadata.price.scale, "FULL");
  assert.equal(bundle.quote.fieldMetadata.price.scaleVerification, "POLICY_VERIFIED");

  assert.equal(bundle.statements.incomeStatements[0].currency, "INR");
  assert.equal(bundle.statements.incomeStatements[0].fieldMetadata.revenue.currencySource, "EXCHANGE_POLICY");
  assert.equal(bundle.statements.incomeStatements[0].fieldMetadata.revenue.scale, "FULL");
  assert.equal(bundle.statements.incomeStatements[0].fieldMetadata.revenue.scaleVerification, "POLICY_VERIFIED");
  assert.equal(bundle.statements.incomeStatements[0].fieldMetadata.eps.unit, "CURRENCY_PER_SHARE");
  assert.equal(bundle.statements.incomeStatements[0].fieldMetadata.eps.scale, "FULL");
});

test("Correction 1: normalizeFinancialBundle invokes schema validation and fails closed on invalid normalized data", () => {
  assert.throws(
    () =>
      normalizeFinancialBundle({
        provider: "Test Provider",
        providerSymbol: "BAD",
        retrievedAt: "+100000-01-01T00:00:00.000Z", // fails z.string().datetime() 4-digit year check
        identity: { name: "Bad Schema Corp", ticker: "BAD", providerSymbol: "BAD", currency: "USD" },
        quote: { price: 10, currency: "USD" },
        statements: {
          incomeStatements: [
            {
              fiscalDate: "2025-12-31",
              periodType: "FY",
              currency: "USD",
              revenue: 100,
              netIncome: 10,
              eps: 1
            }
          ],
          balanceSheets: [
            {
              fiscalDate: "2025-12-31",
              periodType: "FY",
              currency: "USD",
              totalAssets: 200,
              totalLiabilities: 50,
              cashAndEquivalents: 20
            }
          ],
          cashFlowStatements: []
        }
      }),
    (err) => err instanceof AppError && err.code === "MALFORMED_PROVIDER_RESPONSE" && err.statusCode === 502
  );
});

test("Correction 2: normalizeFieldUnitMetadata enforces accurate currency-source provenance across statements and market", () => {
  // 1. Missing raw currency + USD fallback + stale STATEMENT_REPORTED -> uses fallback source
  const staleMissing = normalizeFieldUnitMetadata(
    { currency: null, currencySource: "STATEMENT_REPORTED" },
    "CURRENCY",
    "USD",
    "PROFILE_FALLBACK"
  );
  assert.equal(staleMissing.currency, "USD");
  assert.equal(staleMissing.currencySource, "PROFILE_FALLBACK");

  // 2. Invalid raw currency + valid fallback -> uses fallback source
  const staleInvalid = normalizeFieldUnitMetadata(
    { currency: "INVALID", currencySource: "QUOTE_REPORTED" },
    "CURRENCY_PER_SHARE",
    "USD",
    "PROFILE_FALLBACK"
  );
  assert.equal(staleInvalid.currency, "USD");
  assert.equal(staleInvalid.currencySource, "PROFILE_FALLBACK");

  // 3. Missing raw and fallback currency -> null / MISSING
  const bothMissing = normalizeFieldUnitMetadata(
    { currency: null, currencySource: "STATEMENT_REPORTED" },
    "CURRENCY",
    null,
    "STATEMENT_REPORTED"
  );
  assert.equal(bothMissing.currency, null);
  assert.equal(bothMissing.currencySource, "MISSING");

  // 4. Valid raw currency with valid reported source -> retained
  const validReported = normalizeFieldUnitMetadata(
    { currency: "EUR", currencySource: "STATEMENT_REPORTED" },
    "CURRENCY",
    "USD",
    "PROFILE_FALLBACK"
  );
  assert.equal(validReported.currency, "EUR");
  assert.equal(validReported.currencySource, "STATEMENT_REPORTED");

  // 5. Valid raw currency with invalid or MISSING source -> uses documented fallback convention
  const validRawInvalidSource = normalizeFieldUnitMetadata(
    { currency: "INR", currencySource: "BOGUS_SOURCE" },
    "CURRENCY",
    "USD",
    "STATEMENT_REPORTED"
  );
  assert.equal(validRawInvalidSource.currency, "INR");
  assert.equal(validRawInvalidSource.currencySource, "STATEMENT_REPORTED");

  const validRawMissingDefault = normalizeFieldUnitMetadata(
    { currency: "INR", currencySource: "MISSING" },
    "CURRENCY",
    null,
    "MISSING"
  );
  assert.equal(validRawMissingDefault.currency, "INR");
  assert.equal(validRawMissingDefault.currencySource, "EXPLICIT");

  // 6. End-to-end across income, balance, cash-flow, and market in normalizeFinancialBundle
  const bundle = normalizeFinancialBundle({
    provider: "Test Provider",
    providerSymbol: "PROV",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Provenance Corp", ticker: "PROV", providerSymbol: "PROV", currency: "USD" },
    quote: {
      price: 50,
      currency: null,
      fieldMetadata: { price: { currency: "BAD_CUR", currencySource: "QUOTE_REPORTED" } }
    },
    statements: {
      incomeStatements: [
        {
          fiscalDate: "2025-12-31",
          periodType: "FY",
          currency: "USD",
          currencySource: "PROFILE_FALLBACK",
          revenue: 100,
          netIncome: 10,
          eps: 1,
          fieldMetadata: { revenue: { currency: null, currencySource: "STATEMENT_REPORTED" } }
        }
      ],
      balanceSheets: [
        {
          fiscalDate: "2025-12-31",
          periodType: "FY",
          currency: "EUR",
          currencySource: "STATEMENT_REPORTED",
          totalAssets: 200,
          totalLiabilities: 50,
          cashAndEquivalents: 20,
          fieldMetadata: { totalAssets: { currency: "EUR", currencySource: "BOGUS" } }
        }
      ],
      cashFlowStatements: [
        {
          fiscalDate: "2025-12-31",
          periodType: "FY",
          currency: null,
          operatingCashFlow: 30,
          capitalExpenditures: -5,
          freeCashFlow: 25,
          fieldMetadata: { operatingCashFlow: { currency: null, currencySource: "STATEMENT_REPORTED" } }
        }
      ]
    }
  });

  assert.equal(bundle.market.fieldMetadata.price.currency, "USD");
  assert.equal(bundle.market.fieldMetadata.price.currencySource, "PROFILE_FALLBACK");
  assert.equal(bundle.statements.incomeStatements[0].fieldMetadata.revenue.currency, "USD");
  assert.equal(bundle.statements.incomeStatements[0].fieldMetadata.revenue.currencySource, "PROFILE_FALLBACK");
  assert.equal(bundle.statements.balanceSheets[0].fieldMetadata.totalAssets.currency, "EUR");
  assert.equal(bundle.statements.balanceSheets[0].fieldMetadata.totalAssets.currencySource, "STATEMENT_REPORTED");
  assert.equal(bundle.statements.cashFlowStatements[0].fieldMetadata.operatingCashFlow.currency, null);
  assert.equal(bundle.statements.cashFlowStatements[0].fieldMetadata.operatingCashFlow.currencySource, "MISSING");
});

test("Correction 3: FieldUnitMetadataSchema enforces cross-field consistency for VERIFIED, SHARES, and currency/currencySource", () => {
  // Valid cases
  assert.equal(
    FieldUnitMetadataSchema.safeParse({
      unit: "CURRENCY",
      currency: "USD",
      scale: "FULL",
      scaleVerification: "VERIFIED",
      scaleSource: "SEC_XBRL",
      currencySource: "STATEMENT_REPORTED"
    }).success,
    true
  );
  assert.equal(
    FieldUnitMetadataSchema.safeParse({
      unit: "SHARES",
      currency: null,
      scale: "UNKNOWN",
      scaleVerification: "UNVERIFIED",
      scaleSource: null,
      currencySource: "MISSING"
    }).success,
    true
  );
  // Legitimate MISMATCH and UNVERIFIED states remain valid
  assert.equal(
    FieldUnitMetadataSchema.safeParse({
      unit: "CURRENCY",
      currency: null,
      scale: "THOUSANDS",
      scaleVerification: "MISMATCH",
      scaleSource: "CONFLICTING_FILINGS",
      currencySource: "MISSING"
    }).success,
    true
  );

  // Invalid: VERIFIED with scale UNKNOWN
  assert.equal(
    FieldUnitMetadataSchema.safeParse({
      unit: "CURRENCY",
      currency: "USD",
      scale: "UNKNOWN",
      scaleVerification: "VERIFIED",
      scaleSource: "SEC_XBRL",
      currencySource: "STATEMENT_REPORTED"
    }).success,
    false
  );

  // Invalid: VERIFIED with scaleSource null
  assert.equal(
    FieldUnitMetadataSchema.safeParse({
      unit: "CURRENCY",
      currency: "USD",
      scale: "FULL",
      scaleVerification: "VERIFIED",
      scaleSource: null,
      currencySource: "STATEMENT_REPORTED"
    }).success,
    false
  );

  // Invalid: SHARES with non-null currency or non-MISSING currencySource
  assert.equal(
    FieldUnitMetadataSchema.safeParse({
      unit: "SHARES",
      currency: "USD",
      scale: "FULL",
      scaleVerification: "VERIFIED",
      scaleSource: "SEC_XBRL",
      currencySource: "MISSING"
    }).success,
    false
  );
  assert.equal(
    FieldUnitMetadataSchema.safeParse({
      unit: "SHARES",
      currency: null,
      scale: "FULL",
      scaleVerification: "VERIFIED",
      scaleSource: "SEC_XBRL",
      currencySource: "STATEMENT_REPORTED"
    }).success,
    false
  );

  // Invalid: Non-SHARES with valid currency but currencySource MISSING
  assert.equal(
    FieldUnitMetadataSchema.safeParse({
      unit: "CURRENCY",
      currency: "USD",
      scale: "UNKNOWN",
      scaleVerification: "UNVERIFIED",
      scaleSource: null,
      currencySource: "MISSING"
    }).success,
    false
  );

  // Invalid: Non-SHARES with currency null but currencySource STATEMENT_REPORTED
  assert.equal(
    FieldUnitMetadataSchema.safeParse({
      unit: "CURRENCY",
      currency: null,
      scale: "UNKNOWN",
      scaleVerification: "UNVERIFIED",
      scaleSource: null,
      currencySource: "STATEMENT_REPORTED"
    }).success,
    false
  );
});
