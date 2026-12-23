import test from "node:test";
import assert from "node:assert/strict";

import { createIndianApiFinancialAdapter } from "../src/services/providers/indianApiFinancialAdapter.js";
import { normalizeFinancialBundle } from "../src/services/financial/financialNormalizationService.js";
import {
  validateFinancialCompleteness,
  assertRequiredFinancialData
} from "../src/services/financial/financialCompletenessValidator.js";
import {
  assessFinancialDataCompleteness,
  assertCompleteFinancialData,
  clearFinancialCache,
  getFinancialData
} from "../src/services/financialDataService.js";
import { hasCompleteFinancialData } from "../../frontend/src/utils/financialDataValidation.js";

const CRORE = 10_000_000;

const buildHdfcPayload = ({ omitIncKeys = [], omitBalKeys = [] } = {}) => {
  const incEntries = [
    { key: "InterestIncomeBank", value: "348615.15" },
    { key: "Non-InterestIncomeBank", value: "146847.66" },
    { key: "TotalInterestExpense", value: "185491.23" },
    { key: "NetInterestIncome", value: "163123.92" },
    { key: "NetInterestIncAfterLoanLossProv", value: "148698.25" },
    { key: "LoanLossProvision", value: "14425.67" },
    { key: "Non-InterestExpenseBank", value: "-193404.46" },
    { key: "NetIncome", value: "76025.97" },
    { key: "DilutedEPSExcludingExtraOrdItems", value: "49.28" }
  ].filter((entry) => !omitIncKeys.includes(entry.key));

  const balEntries = [
    { key: "TotalAssets", value: "4908040.84" },
    { key: "TotalLiabilities", value: "4321981.37" },
    { key: "TotalEquity", value: "586059.47" }
  ].filter((entry) => !omitBalKeys.includes(entry.key));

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
    financials: [
      {
        FiscalYear: "2026",
        EndDate: "2026-03-31",
        Type: "Annual",
        stockFinancialMap: { INC: incEntries, BAL: balEntries, CAS: [] }
      }
    ]
  };
};

const buildReliancePayload = ({ omitIncKeys = [], omitBalKeys = [] } = {}) => ({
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
          { key: "NetIncome", value: "80775.00" },
          { key: "DilutedEPSExcludingExtraOrdItems", value: "59.69" }
        ].filter((entry) => !omitIncKeys.includes(entry.key)),
        BAL: [
          { key: "TotalAssets", value: "2178140.00" },
          { key: "TotalLiabilities", value: "1200000.00" },
          { key: "TotalEquity", value: "978140.00" }
        ].filter((entry) => !omitBalKeys.includes(entry.key)),
        CAS: []
      }
    }
  ]
});

test("1 & 4 & 8 & 9. HDFC BANK passes normalized and legacy completeness without revenue/cashAndEquivalents and preserves all 7 banking fields + classification provenance", async () => {
  clearFinancialCache();
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildHdfcPayload()
  });

  const normalized = normalizeFinancialBundle(
    await adapter.fetchFinancialBundle("HDFCBANK.NS", { companyName: "HDFC Bank" })
  );
  assert.equal(normalized.company.issuerType, "BANK");
  assert.equal(normalized.metadata.completeness.complete, true);
  assert.deepEqual(normalized.metadata.completeness.missingRequiredFields, []);
  assert.doesNotThrow(() => assertRequiredFinancialData(normalized));

  const legacy = await getFinancialData("HDFCBANK.NS", { adapter, companyName: "HDFC Bank" });
  assert.doesNotThrow(() => assertCompleteFinancialData(legacy));
  assert.equal(legacy.metadata.completeness.complete, true);
  assert.deepEqual(legacy.metadata.completeness.missingFields, []);

  // All 7 banking fields preserved in top-level financials and annualPeriods[0]
  for (const container of [legacy.financials, legacy.financials.annualPeriods[0]]) {
    assert.equal(container.interestIncomeBank, 348615.15 * CRORE);
    assert.equal(container.nonInterestIncomeBank, 146847.66 * CRORE);
    assert.equal(container.totalInterestExpense, 185491.23 * CRORE);
    assert.equal(container.netInterestIncome, 163123.92 * CRORE);
    assert.equal(container.netInterestIncAfterLoanLossProv, 148698.25 * CRORE);
    assert.equal(container.loanLossProvision, 14425.67 * CRORE);
    assert.equal(container.nonInterestExpenseBank, -193404.46 * CRORE);
    assert.equal(container.revenue, null);
    assert.equal(container.cashAndEquivalents, null);
  }

  // Classification and provenance fields preserved on legacy company object
  assert.equal(legacy.company.issuerType, "BANK");
  assert.equal(legacy.company.issuerTypeBasis, "VERIFIED_BANK_INDUSTRY_AND_STATEMENTS");
  assert.equal(legacy.company.industry, "Regional Banks");
  assert.equal(legacy.company.sector, null);
  assert.equal(legacy.company.industrySource, "INDIANAPI_STOCK_INDUSTRY");
  assert.equal(legacy.company.sectorSource, null);

  // Optional banking fields remain null when omitted (never fabricated)
  clearFinancialCache();
  const minimalBankAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildHdfcPayload({ omitIncKeys: ["LoanLossProvision", "Non-InterestExpenseBank"] })
  });
  const minimalLegacy = await getFinancialData("HDFCBANK.NS", { adapter: minimalBankAdapter, companyName: "HDFC Bank" });
  assert.equal(minimalLegacy.financials.loanLossProvision, null);
  assert.equal(minimalLegacy.financials.nonInterestExpenseBank, null);
  assert.equal(minimalLegacy.metadata.completeness.complete, true);
});

test("2 & 3. Missing interestIncomeBank, netInterestIncome, or totalShareholderEquity fails BANK completeness", async () => {
  // Missing totalShareholderEquity on a BANK-classified bundle fails BANK balance-sheet completeness
  clearFinancialCache();
  const equityAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildHdfcPayload({ omitBalKeys: ["TotalEquity"] })
  });
  const equityNorm = normalizeFinancialBundle(
    await equityAdapter.fetchFinancialBundle("HDFCBANK.NS", { companyName: "HDFC Bank" })
  );
  assert.equal(equityNorm.company.issuerType, "BANK");
  assert.equal(equityNorm.metadata.completeness.status, "INCOMPLETE");
  assert.ok(equityNorm.metadata.completeness.missingRequiredFields.includes("statements.balanceSheets[0].totalShareholderEquity"));

  const equityLegacy = await getFinancialData("HDFCBANK.NS", { adapter: equityAdapter, companyName: "HDFC Bank" });
  assert.equal(assessFinancialDataCompleteness(equityLegacy).complete, false);
  assert.ok(assessFinancialDataCompleteness(equityLegacy).missingFields.includes("financials.annualPeriods[0].totalShareholderEquity"));
  assert.throws(() => assertCompleteFinancialData(equityLegacy), (err) => err.code === "FINANCIAL_DATA_INCOMPLETE");

  // Missing interestIncomeBank or netInterestIncome from raw payload fails closed (UNKNOWN_ISSUER_TYPE)
  // AND direct BANK completeness validation rejects null interestIncomeBank / netInterestIncome
  clearFinancialCache();
  const fullAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildHdfcPayload()
  });
  const fullNorm = normalizeFinancialBundle(
    await fullAdapter.fetchFinancialBundle("HDFCBANK.NS", { companyName: "HDFC Bank" })
  );
  const fullLegacy = await getFinancialData("HDFCBANK.NS", { adapter: fullAdapter, companyName: "HDFC Bank" });

  for (const field of ["interestIncomeBank", "netInterestIncome"]) {
    const bankNormMissing = structuredClone(fullNorm);
    bankNormMissing.statements.incomeStatements[0][field] = null;
    const normCheck = validateFinancialCompleteness(bankNormMissing);
    assert.equal(normCheck.status, "INCOMPLETE");
    assert.equal(normCheck.complete, false);
    assert.ok(normCheck.missingRequiredFields.includes(`statements.incomeStatements[0].${field}`));

    const bankLegacyMissing = structuredClone(fullLegacy);
    bankLegacyMissing.financials.annualPeriods[0][field] = null;
    const legacyCheck = assessFinancialDataCompleteness(bankLegacyMissing);
    assert.equal(legacyCheck.complete, false);
    assert.ok(legacyCheck.missingFields.includes(`financials.annualPeriods[0].${field}`));
    assert.throws(() => assertCompleteFinancialData(bankLegacyMissing), (err) => err.code === "FINANCIAL_DATA_INCOMPLETE");
  }
});

test("5. IndianAPI CORPORATE passes as PARTIAL without cashAndEquivalents while FMP CORPORATE still fails when revenue or cashAndEquivalents are missing", async () => {
  clearFinancialCache();
  // Reliance IndianAPI has cashAndEquivalents: null -> passes as PARTIAL with cashAndEquivalents in missingOptionalFields
  const corpAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildReliancePayload()
  });
  const corpNorm = normalizeFinancialBundle(
    await corpAdapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" })
  );
  assert.equal(corpNorm.company.issuerType, "CORPORATE");
  assert.equal(corpNorm.metadata.completeness.complete, true);
  assert.equal(corpNorm.metadata.completeness.status, "PARTIAL");
  assert.ok(corpNorm.metadata.completeness.missingOptionalFields.includes("statements.balanceSheets[0].cashAndEquivalents"));
  assert.equal(corpNorm.metadata.completeness.calculationGaps.some((g) => g.includes("cashToLiabilityRatio")), false);

  const corpLegacy = await getFinancialData("RELIANCE.NS", { adapter: corpAdapter, companyName: "Reliance Industries" });
  assert.equal(corpLegacy.metadata.completeness.complete, true);
  assert.equal(corpLegacy.metadata.completeness.status, "PARTIAL");
  assert.equal(corpLegacy.financials.cashAndEquivalents, null);
  assert.equal(hasCompleteFinancialData(corpLegacy, "RELIANCE.NS"), true);

  // FMP CORPORATE missing cashAndEquivalents still fails as INCOMPLETE (both backend and frontend)
  const fmpMissingCash = structuredClone(corpLegacy);
  fmpMissingCash.metadata.source = "Financial Modeling Prep";
  fmpMissingCash.metadata.providerIdentity.provider = "Financial Modeling Prep";
  assert.equal(assessFinancialDataCompleteness(fmpMissingCash).complete, false);
  assert.ok(assessFinancialDataCompleteness(fmpMissingCash).missingFields.includes("financials.annualPeriods[0].cashAndEquivalents"));
  assert.equal(hasCompleteFinancialData(fmpMissingCash, "RELIANCE.NS"), false);

  // Missing corporate revenue still fails even for IndianAPI
  const missingRevAdapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildReliancePayload({ omitIncKeys: ["TotalRevenue"] })
  });
  const missingRevNorm = normalizeFinancialBundle(
    await missingRevAdapter.fetchFinancialBundle("RELIANCE.NS", { companyName: "Reliance Industries" })
  );
  assert.equal(missingRevNorm.metadata.completeness.status, "INCOMPLETE");
  assert.ok(missingRevNorm.metadata.completeness.missingRequiredFields.includes("statements.incomeStatements[0].revenue"));
});

test("6 & 7. UNKNOWN and missing issuerType always fail closed in both normalized and legacy completeness", async () => {
  clearFinancialCache();
  const payload = buildHdfcPayload();
  payload.industry = null; // banking fields without industry -> UNKNOWN
  const adapter = createIndianApiFinancialAdapter({ fetchEndpoint: async () => payload });

  const normalized = normalizeFinancialBundle(
    await adapter.fetchFinancialBundle("HDFCBANK.NS", { companyName: "HDFC Bank" })
  );
  assert.equal(normalized.company.issuerType, "UNKNOWN");
  assert.equal(normalized.metadata.completeness.status, "INCOMPLETE");
  assert.ok(normalized.metadata.completeness.missingRequiredFields.includes("company.issuerType"));
  assert.ok(normalized.metadata.completeness.calculationGaps.some((g) => g.includes("UNKNOWN_ISSUER_TYPE")));

  const legacy = await getFinancialData("HDFCBANK.NS", { adapter, companyName: "HDFC Bank" });
  const assessedUnknown = assessFinancialDataCompleteness(legacy);
  assert.equal(assessedUnknown.complete, false);
  assert.ok(assessedUnknown.missingFields.includes("company.issuerType"));
  assert.throws(() => assertCompleteFinancialData(legacy), (err) => err.code === "FINANCIAL_DATA_INCOMPLETE");

  // Missing issuerType on a corporate-shaped object must never silently default to CORPORATE
  const missingIssuerLegacy = structuredClone(legacy);
  delete missingIssuerLegacy.company.issuerType;
  missingIssuerLegacy.financials.annualPeriods[0].revenue = 1000;
  missingIssuerLegacy.financials.annualPeriods[0].cashAndEquivalents = 100;
  const assessedMissing = assessFinancialDataCompleteness(missingIssuerLegacy);
  assert.equal(assessedMissing.complete, false);
  assert.ok(assessedMissing.missingFields.includes("company.issuerType"));

  const missingIssuerNorm = structuredClone(normalized);
  delete missingIssuerNorm.company.issuerType;
  const normCheck = validateFinancialCompleteness(missingIssuerNorm);
  assert.equal(normCheck.complete, false);
  assert.ok(normCheck.missingRequiredFields.includes("company.issuerType"));
  assert.ok(normCheck.calculationGaps.some((g) => g.includes("MISSING_ISSUER_TYPE")));
});

test("10. Frontend hasCompleteFinancialData matches backend BANK, CORPORATE, UNKNOWN, and missing issuerType policy", async () => {
  clearFinancialCache();
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => buildHdfcPayload()
  });
  const bankLegacy = await getFinancialData("HDFCBANK.NS", { adapter, companyName: "HDFC Bank" });
  assert.equal(hasCompleteFinancialData(bankLegacy, "HDFCBANK.NS"), true);

  // BANK missing netInterestIncome -> false
  const bankMissingNii = structuredClone(bankLegacy);
  bankMissingNii.financials.annualPeriods[0].netInterestIncome = null;
  assert.equal(hasCompleteFinancialData(bankMissingNii, "HDFCBANK.NS"), false);

  // BANK missing totalShareholderEquity -> false
  const bankMissingEquity = structuredClone(bankLegacy);
  bankMissingEquity.financials.annualPeriods[0].totalShareholderEquity = null;
  assert.equal(hasCompleteFinancialData(bankMissingEquity, "HDFCBANK.NS"), false);

  // CORPORATE valid vs missing cashAndEquivalents
  const corpLegacy = {
    company: { name: "Corp Co", ticker: "CORP", issuerType: "CORPORATE" },
    market: { price: 100 },
    financials: {
      annualPeriods: [{
        revenue: 1000,
        netIncome: 100,
        eps: 5,
        totalAssets: 2000,
        totalLiabilities: 800,
        cashAndEquivalents: 300
      }]
    },
    metadata: {
      providerIdentity: { verified: true },
      completeness: { complete: true, status: "COMPLETE" }
    }
  };
  assert.equal(hasCompleteFinancialData(corpLegacy, "CORP"), true);

  const corpMissingCash = structuredClone(corpLegacy);
  corpMissingCash.financials.annualPeriods[0].cashAndEquivalents = null;
  assert.equal(hasCompleteFinancialData(corpMissingCash, "CORP"), false);

  // UNKNOWN, missing issuerType, and unsupported issuerType -> false even when corporate fields exist
  for (const badType of ["UNKNOWN", undefined, "INSURER"]) {
    const invalidCorp = structuredClone(corpLegacy);
    if (badType === undefined) {
      delete invalidCorp.company.issuerType;
    } else {
      invalidCorp.company.issuerType = badType;
    }
    assert.equal(hasCompleteFinancialData(invalidCorp, "CORP"), false);
  }
});
