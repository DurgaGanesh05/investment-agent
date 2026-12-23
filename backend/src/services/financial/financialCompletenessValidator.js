import { AppError } from "../../utils/appError.js";
import { selectBestBalRecordForDate } from "./balPeriodSelector.js";

const isFiniteNumber = (value) => typeof value === "number" && Number.isFinite(value);
const hasText = (value) => typeof value === "string" && value.trim().length > 0;

const isBoolean = (value) => typeof value === "boolean";

const VERIFIED_STATEMENT_CURRENCY_SOURCES = new Set(["STATEMENT_REPORTED", "EXPLICIT"]);

const hasVerifiedStatementCurrencyProvenance = (statement) => {
  const fieldMetadata = statement?.fieldMetadata;
  if (!fieldMetadata || typeof fieldMetadata !== "object") {
    return false;
  }

  const currencyEntries = Object.values(fieldMetadata).filter(
    (meta) => meta && typeof meta === "object" && meta.unit !== "SHARES"
  );

  if (currencyEntries.length === 0) {
    return false;
  }

  return currencyEntries.every((meta) => VERIFIED_STATEMENT_CURRENCY_SOURCES.has(meta.currencySource));
};

/**
 * Evaluates cross-statement compatibility between an Annual income statement
 * and an Annual balance sheet.
 */
export const evaluateMandatoryStatementAlignment = (income, balance) => {
  if (!income || !balance) {
    return {
      compatible: false,
      consolidationCompatibility: "UNVERIFIED_UNKNOWN",
      alignmentVerificationStatus: "INCOMPATIBLE",
      missingRequiredFields: [],
      missingOptionalFields: [],
      calculationGaps: []
    };
  }

  const missingRequiredFields = [];
  const missingOptionalFields = [];
  const calculationGaps = [];

  if (income.periodType !== "Annual" || balance.periodType !== "Annual") {
    missingRequiredFields.push("statements.crossStatementAlignment.periodType");
    calculationGaps.push(
      `crossStatementAlignment (periodType mismatch: income ${income.periodType ?? "unknown"} vs balance ${balance.periodType ?? "unknown"})`
    );
  }

  if (!hasText(income.fiscalDate) || !hasText(balance.fiscalDate) || income.fiscalDate !== balance.fiscalDate) {
    missingRequiredFields.push("statements.crossStatementAlignment.fiscalDate");
    calculationGaps.push(
      `crossStatementAlignment (income ${income.fiscalDate ?? "missing"} vs balance ${balance.fiscalDate ?? "missing"})`
    );
  }

  if (!hasText(income.currency) || !hasText(balance.currency)) {
    missingRequiredFields.push("statements.crossStatementAlignment.currency");
    calculationGaps.push(
      `crossStatementAlignment (missing statement currency: income ${income.currency ?? "missing"} vs balance ${balance.currency ?? "missing"})`
    );
  } else if (income.currency !== balance.currency) {
    missingRequiredFields.push("statements.crossStatementAlignment.currency");
    calculationGaps.push(
      `crossStatementAlignment (currency mismatch: income ${income.currency} vs balance ${balance.currency})`
    );
  }

  const hasBothFinancialYears = isFiniteNumber(income.financialYear) && isFiniteNumber(balance.financialYear);
  if (hasBothFinancialYears && income.financialYear !== balance.financialYear) {
    missingRequiredFields.push("statements.crossStatementAlignment.financialYear");
    calculationGaps.push(
      `crossStatementAlignment (financialYear mismatch: income ${income.financialYear} vs balance ${balance.financialYear})`
    );
  } else if (!hasBothFinancialYears) {
    missingOptionalFields.push("statements.crossStatementAlignment.financialYear");
  }

  const hasIncomeReportingBoundaries = hasText(income.reportingPeriodStart) && hasText(income.reportingPeriodEnd);
  if (!hasIncomeReportingBoundaries) {
    missingOptionalFields.push("statements.crossStatementAlignment.reportingPeriod");
  }

  let consolidationCompatibility;
  if (isBoolean(income.consolidated) && isBoolean(balance.consolidated)) {
    if (income.consolidated === balance.consolidated) {
      consolidationCompatibility = "VERIFIED_COMPATIBLE";
    } else {
      consolidationCompatibility = "INCOMPATIBLE";
      missingRequiredFields.push("statements.crossStatementAlignment.consolidated");
      calculationGaps.push(
        `crossStatementAlignment (consolidation mismatch: income ${income.consolidated ? "consolidated" : "standalone"} vs balance ${balance.consolidated ? "consolidated" : "standalone"})`
      );
    }
  } else {
    consolidationCompatibility = "UNVERIFIED_UNKNOWN";
    missingOptionalFields.push("statements.crossStatementAlignment.consolidated");
  }

  const hasVerifiedCurrencyProvenance =
    hasVerifiedStatementCurrencyProvenance(income) &&
    hasVerifiedStatementCurrencyProvenance(balance);

  if (
    hasText(income.currency) &&
    hasText(balance.currency) &&
    income.currency === balance.currency &&
    !hasVerifiedCurrencyProvenance
  ) {
    missingOptionalFields.push("statements.crossStatementAlignment.currencySource");
  }

  const compatible = missingRequiredFields.length === 0;
  const alignmentVerificationStatus = !compatible
    ? "INCOMPATIBLE"
    : consolidationCompatibility === "VERIFIED_COMPATIBLE" &&
        hasBothFinancialYears &&
        hasIncomeReportingBoundaries &&
        hasVerifiedCurrencyProvenance
      ? "VERIFIED"
      : "UNVERIFIED";

  return {
    compatible,
    consolidationCompatibility,
    alignmentVerificationStatus,
    missingRequiredFields,
    missingOptionalFields,
    calculationGaps
  };
};

/**
 * Evaluates optional Annual cash-flow statement compatibility against the
 * aligned Annual income statement and balance sheet.
 * Balance sheets are point-in-time positions, so reportingPeriodStart/End are
 * only compared between period-activity statements (income vs cash flow).
 */
export const evaluateCashFlowAlignment = (cashFlow, income, balance) => {
  if (!cashFlow) {
    return {
      compatible: false,
      usable: false,
      consolidationCompatibility: "UNVERIFIED_UNKNOWN",
      periodCompatibility: "UNVERIFIED_UNKNOWN",
      missingOptionalFields: [],
      calculationGaps: []
    };
  }

  const missingOptionalFields = [];
  const calculationGaps = [];

  if (cashFlow.periodType !== "Annual") {
    calculationGaps.push(`cashFlowAlignment (non-annual periodType: ${cashFlow.periodType ?? "unknown"})`);
  }

  const targetFiscalDate = income?.fiscalDate ?? balance?.fiscalDate ?? null;
  if (!hasText(cashFlow.fiscalDate) || !hasText(targetFiscalDate) || cashFlow.fiscalDate !== targetFiscalDate) {
    calculationGaps.push(
      `cashFlowAlignment (fiscalDate mismatch: cashFlow ${cashFlow.fiscalDate ?? "missing"} vs statement ${targetFiscalDate ?? "missing"})`
    );
  }

  const targetCurrency = income?.currency ?? balance?.currency ?? null;
  if (!hasText(cashFlow.currency)) {
    calculationGaps.push("cashFlowAlignment (missing cashFlow currency)");
  } else if (hasText(targetCurrency) && cashFlow.currency !== targetCurrency) {
    calculationGaps.push(
      `cashFlowAlignment (currency mismatch: cashFlow ${cashFlow.currency} vs statement ${targetCurrency})`
    );
  }

  if (
    isFiniteNumber(cashFlow.financialYear) &&
    ((isFiniteNumber(income?.financialYear) && cashFlow.financialYear !== income.financialYear) ||
      (isFiniteNumber(balance?.financialYear) && cashFlow.financialYear !== balance.financialYear))
  ) {
    calculationGaps.push(`cashFlowAlignment (financialYear mismatch: cashFlow ${cashFlow.financialYear})`);
  } else if (!isFiniteNumber(cashFlow.financialYear) || !isFiniteNumber(income?.financialYear)) {
    missingOptionalFields.push("statements.cashFlowStatements[0].financialYear");
  }

  let periodCompatibility = "VERIFIED_COMPATIBLE";
  const hasStartComparison = hasText(cashFlow.reportingPeriodStart) && hasText(income?.reportingPeriodStart);
  const hasEndComparison = hasText(cashFlow.reportingPeriodEnd) && hasText(income?.reportingPeriodEnd);

  if (hasStartComparison && cashFlow.reportingPeriodStart !== income.reportingPeriodStart) {
    periodCompatibility = "INCOMPATIBLE";
    calculationGaps.push(
      `cashFlowAlignment (reportingPeriodStart mismatch: cashFlow ${cashFlow.reportingPeriodStart} vs income ${income.reportingPeriodStart})`
    );
  }
  if (hasEndComparison && cashFlow.reportingPeriodEnd !== income.reportingPeriodEnd) {
    periodCompatibility = "INCOMPATIBLE";
    calculationGaps.push(
      `cashFlowAlignment (reportingPeriodEnd mismatch: cashFlow ${cashFlow.reportingPeriodEnd} vs income ${income.reportingPeriodEnd})`
    );
  }
  if (periodCompatibility !== "INCOMPATIBLE" && (!hasStartComparison || !hasEndComparison)) {
    periodCompatibility = "UNVERIFIED_UNKNOWN";
    missingOptionalFields.push("statements.cashFlowStatements[0].reportingPeriod");
  }

  let consolidationCompatibility = "UNVERIFIED_UNKNOWN";
  if (isBoolean(cashFlow.consolidated) && isBoolean(income?.consolidated) && isBoolean(balance?.consolidated)) {
    if (cashFlow.consolidated === income.consolidated && cashFlow.consolidated === balance.consolidated) {
      consolidationCompatibility = "VERIFIED_COMPATIBLE";
    } else {
      consolidationCompatibility = "INCOMPATIBLE";
      calculationGaps.push("cashFlowAlignment (consolidation mismatch)");
    }
  } else if (
    isBoolean(cashFlow.consolidated) &&
    ((isBoolean(income?.consolidated) && cashFlow.consolidated !== income.consolidated) ||
      (isBoolean(balance?.consolidated) && cashFlow.consolidated !== balance.consolidated))
  ) {
    consolidationCompatibility = "INCOMPATIBLE";
    calculationGaps.push("cashFlowAlignment (consolidation mismatch)");
  } else {
    consolidationCompatibility = "UNVERIFIED_UNKNOWN";
    missingOptionalFields.push("statements.cashFlowStatements[0].consolidated");
  }

  const compatible = calculationGaps.length === 0;
  const usable = compatible && consolidationCompatibility === "VERIFIED_COMPATIBLE";

  return {
    compatible,
    usable,
    consolidationCompatibility,
    periodCompatibility,
    missingOptionalFields,
    calculationGaps
  };
};

const selectCashFlowForPair = (cashFlowCandidates, incomeStatement, balanceStatement) => {
  if (!Array.isArray(cashFlowCandidates) || cashFlowCandidates.length === 0) {
    return { cashFlowStatement: null, rawCashFlow: null, cashFlowAlignment: null };
  }

  let firstDiagnostic = null;
  for (const cf of cashFlowCandidates) {
    const cfAlignment = evaluateCashFlowAlignment(cf, incomeStatement, balanceStatement);
    if (!firstDiagnostic) {
      firstDiagnostic = { rawCashFlow: cf, cashFlowAlignment: cfAlignment };
    }
    if (cfAlignment.usable) {
      return {
        cashFlowStatement: cf,
        rawCashFlow: cf,
        cashFlowAlignment: cfAlignment
      };
    }
  }

  return {
    cashFlowStatement: null,
    rawCashFlow: firstDiagnostic?.rawCashFlow ?? null,
    cashFlowAlignment: firstDiagnostic?.cashFlowAlignment ?? null
  };
};

/**
 * Shared per-date statement pair selector:
 * 1. Consolidated Annual income + balance pair (CONSOLIDATED_PAIR_PREFERRED)
 * 2. Standalone Annual income + balance pair (STANDALONE_FALLBACK)
 * 3. Unknown-basis Annual income + balance pair (UNKNOWN_BASIS_UNVERIFIED)
 */
export const selectBestAnnualPairForDate = (
  incomeCandidates = [],
  balanceCandidates = [],
  cashFlowCandidates = []
) => {
  const tiers = [
    {
      reportingBasis: "CONSOLIDATED",
      selectionReason: "CONSOLIDATED_PAIR_PREFERRED",
      match: (inc, bal) => inc?.consolidated === true && bal?.consolidated === true
    },
    {
      reportingBasis: "STANDALONE",
      selectionReason: "STANDALONE_FALLBACK",
      match: (inc, bal) => inc?.consolidated === false && bal?.consolidated === false
    },
    {
      reportingBasis: "UNKNOWN",
      selectionReason: "UNKNOWN_BASIS_UNVERIFIED",
      match: (inc, bal) => inc?.consolidated === null || bal?.consolidated === null
    }
  ];

  for (const tier of tiers) {
    for (const inc of incomeCandidates) {
      for (const bal of balanceCandidates) {
        if (!tier.match(inc, bal)) continue;
        const alignment = evaluateMandatoryStatementAlignment(inc, bal);
        if (!alignment.compatible) continue;

        const { cashFlowStatement, rawCashFlow, cashFlowAlignment } = selectCashFlowForPair(
          cashFlowCandidates,
          inc,
          bal
        );

        return {
          fiscalDate: inc.fiscalDate,
          incomeStatement: inc,
          balanceStatement: bal,
          cashFlowStatement,
          rawCashFlow,
          alignment,
          cashFlowAlignment,
          reportingBasis: tier.reportingBasis,
          selectionReason: tier.selectionReason
        };
      }
    }
  }

  return null;
};

const selectBestAnnualBalanceSheetForDate = (balanceCandidates = []) => {
  const picked = selectBestBalRecordForDate(balanceCandidates);
  if (!picked) return null;
  return {
    fiscalDate: picked.fiscalDate,
    balanceStatement: picked.record,
    reportingBasis: picked.reportingBasis,
    ...(picked.conflict ? { balConflict: true, balConflictReason: picked.conflictReason } : {})
  };
};

/**
 * Shared selector across all Annual fiscal dates (newest-first).
 */
export const selectAnnualPeriods = ({
  incomeStatements = [],
  balanceSheets = [],
  cashFlowStatements = []
} = {}) => {
  const groupByDate = (list) => {
    const map = new Map();
    for (const item of Array.isArray(list) ? list : []) {
      if (!item || item.periodType !== "Annual" || !hasText(item.fiscalDate)) continue;
      if (!map.has(item.fiscalDate)) map.set(item.fiscalDate, []);
      map.get(item.fiscalDate).push(item);
    }
    return map;
  };

  const incomeByDate = groupByDate(incomeStatements);
  const balanceByDate = groupByDate(balanceSheets);
  const cashFlowByDate = groupByDate(cashFlowStatements);

  const allAnnualDates = [...new Set([...incomeByDate.keys(), ...balanceByDate.keys()])]
    .sort((left, right) => right.localeCompare(left));

  const selectedPeriods = [];
  const selectedBalanceSheets = [];
  for (const date of allAnnualDates) {
    const selected = selectBestAnnualPairForDate(
      incomeByDate.get(date) ?? [],
      balanceByDate.get(date) ?? [],
      cashFlowByDate.get(date) ?? []
    );
    if (selected) {
      selectedPeriods.push(selected);
    }
    const selectedBal = selectBestAnnualBalanceSheetForDate(balanceByDate.get(date) ?? []);
    if (selectedBal) {
      selectedBalanceSheets.push(selectedBal);
    }
  }

  const newestSelected = selectedPeriods[0] ?? null;
  const newestCandidateDate = allAnnualDates[0] ?? null;
  const fallbackToOlderDate = Boolean(
    newestSelected && newestCandidateDate && newestSelected.fiscalDate !== newestCandidateDate
  );

  return {
    selectedPeriods,
    selectedBalanceSheets,
    newestSelected,
    newestCandidateDate,
    fallbackToOlderDate
  };
};

/**
 * Deterministic completeness validator for NormalizedFinancialData.
 *
 * Distinguishes:
 *   1. Required fields for basic investment analysis (missing -> INCOMPLETE, blocks analysis).
 *   2. Optional fields that enrich analysis (missing -> PARTIAL, does NOT block analysis).
 *   3. Calculation gaps (specific derived metrics that cannot be computed safely).
 */
export const validateFinancialCompleteness = (normalizedData) => {
  const missingRequiredFields = [];
  const missingOptionalFields = [];
  const calculationGaps = [];

  const company = normalizedData?.company ?? {};
  const market = normalizedData?.market ?? {};
  const statements = normalizedData?.statements ?? {};

  const incomeList = Array.isArray(statements.incomeStatements) ? statements.incomeStatements : [];
  const balanceList = Array.isArray(statements.balanceSheets) ? statements.balanceSheets : [];
  const cashFlowList = Array.isArray(statements.cashFlowStatements) ? statements.cashFlowStatements : [];

  const annualIncomeList = incomeList.filter((s) => s?.periodType === "Annual");
  const annualBalanceList = balanceList.filter((s) => s?.periodType === "Annual");
  const annualCashFlowList = cashFlowList.filter((s) => s?.periodType === "Annual");

  const selection = selectAnnualPeriods({
    incomeStatements: annualIncomeList,
    balanceSheets: annualBalanceList,
    cashFlowStatements: annualCashFlowList
  });
  const newestSelected = selection.newestSelected;

  const latestIncome = newestSelected?.incomeStatement ?? annualIncomeList[0] ?? null;
  const latestBalance = newestSelected?.balanceStatement ?? annualBalanceList[0] ?? null;
  const diagnosticCashFlow = newestSelected?.rawCashFlow ?? annualCashFlowList[0] ?? null;

  // --- 1. Required fields for basic investment analysis ---
  const issuerType = company.issuerType;
  const isBankIssuer = issuerType === "BANK";
  const isCorporateIssuer = issuerType === "CORPORATE";
  const isVerifiedIndianApiCorporate =
    isCorporateIssuer &&
    normalizedData?.metadata?.provider === "IndianAPI" &&
    normalizedData?.metadata?.providerIdentity?.verified === true;
  if (!isBankIssuer && !isCorporateIssuer) {
    missingRequiredFields.push("company.issuerType");
    calculationGaps.push(
      `issuerClassification (${issuerType === "UNKNOWN" ? "UNKNOWN_ISSUER_TYPE" : "MISSING_ISSUER_TYPE"})`
    );
  }

  if (!hasText(company.name)) missingRequiredFields.push("company.name");
  if (!hasText(company.ticker)) missingRequiredFields.push("company.ticker");
  if (!hasText(company.providerSymbol)) missingRequiredFields.push("company.providerSymbol");
  if (normalizedData?.metadata?.providerIdentity?.verified !== true) {
    missingRequiredFields.push("metadata.providerIdentity.verified");
  }
  if (!isFiniteNumber(market.price) || market.price <= 0) missingRequiredFields.push("market.price");

  const requiredIncomeFields = isBankIssuer
    ? ["interestIncomeBank", "netInterestIncome", "netIncome", "eps"]
    : ["revenue", "netIncome", "eps"];
  const requiredBalanceFields = isBankIssuer
    ? ["totalAssets", "totalLiabilities", "totalShareholderEquity"]
    : isVerifiedIndianApiCorporate
      ? ["totalAssets", "totalLiabilities"]
      : ["totalAssets", "totalLiabilities", "cashAndEquivalents"];

  if (!latestIncome) {
    missingRequiredFields.push("statements.incomeStatements[0]");
  } else {
    if (!hasText(latestIncome.fiscalDate)) missingRequiredFields.push("statements.incomeStatements[0].fiscalDate");
    for (const field of requiredIncomeFields) {
      if (!isFiniteNumber(latestIncome[field])) {
        missingRequiredFields.push(`statements.incomeStatements[0].${field}`);
      }
    }
    // Annual analysis requires an Annual periodType
    if (latestIncome.periodType !== "Annual") {
      missingRequiredFields.push("statements.incomeStatements[0].periodType");
    }
  }

  if (!latestBalance) {
    missingRequiredFields.push("statements.balanceSheets[0]");
  } else {
    if (!hasText(latestBalance.fiscalDate)) missingRequiredFields.push("statements.balanceSheets[0].fiscalDate");
    for (const field of requiredBalanceFields) {
      if (!isFiniteNumber(latestBalance[field])) {
        missingRequiredFields.push(`statements.balanceSheets[0].${field}`);
      }
    }
    // Annual analysis requires an Annual periodType
    if (latestBalance.periodType !== "Annual") {
      missingRequiredFields.push("statements.balanceSheets[0].periodType");
    }
  }

  // --- 2. Optional fields (missing never blocks the company) ---
  for (const field of ["exchange", "exchangeMic", "country", "currency", "securityType", "shareClass", "isin"]) {
    if (!hasText(company[field])) {
      missingOptionalFields.push(`company.${field}`);
    }
  }

  for (const field of ["previousClose", "marketCap", "sharesOutstanding"]) {
    if (!isFiniteNumber(market[field])) {
      missingOptionalFields.push(`market.${field}`);
    }
  }
  if (!hasText(market.priceTimestamp)) {
    missingOptionalFields.push("market.priceTimestamp");
  }

  if (latestIncome) {
    if (!hasText(latestIncome.filingDate)) missingOptionalFields.push("statements.incomeStatements[0].filingDate");
    const optionalIncomeFields = isBankIssuer
      ? [
          "nonInterestIncomeBank",
          "totalInterestExpense",
          "netInterestIncAfterLoanLossProv",
          "loanLossProvision",
          "nonInterestExpenseBank",
          "dilutedShares"
        ]
      : ["grossProfit", "operatingIncome", "dilutedShares"];
    for (const field of optionalIncomeFields) {
      if (!isFiniteNumber(latestIncome[field])) {
        missingOptionalFields.push(`statements.incomeStatements[0].${field}`);
      }
    }
    // Optional for Quarterly/YTD
    if (latestIncome.periodType === "YTD" || latestIncome.periodType === "Quarterly") {
      if (!hasText(latestIncome.reportingPeriodStart)) missingOptionalFields.push("statements.incomeStatements[0].reportingPeriodStart");
      if (!hasText(latestIncome.reportingPeriodEnd)) missingOptionalFields.push("statements.incomeStatements[0].reportingPeriodEnd");
      if (!latestIncome.financialYear) missingOptionalFields.push("statements.incomeStatements[0].financialYear");
      if (latestIncome.consolidated === null) missingOptionalFields.push("statements.incomeStatements[0].consolidated");
    }
  }

  if (latestBalance) {
    if (!hasText(latestBalance.filingDate)) missingOptionalFields.push("statements.balanceSheets[0].filingDate");
    const optionalBalanceFields = isBankIssuer
      ? ["totalDebt"]
      : isVerifiedIndianApiCorporate
        ? ["cashAndEquivalents", "totalShareholderEquity", "totalDebt"]
        : ["totalShareholderEquity", "totalDebt"];
    for (const field of optionalBalanceFields) {
      if (!isFiniteNumber(latestBalance[field])) {
        missingOptionalFields.push(`statements.balanceSheets[0].${field}`);
      }
    }
    if (latestBalance.periodType === "YTD" || latestBalance.periodType === "Quarterly") {
      if (!hasText(latestBalance.reportingPeriodStart)) missingOptionalFields.push("statements.balanceSheets[0].reportingPeriodStart");
      if (!hasText(latestBalance.reportingPeriodEnd)) missingOptionalFields.push("statements.balanceSheets[0].reportingPeriodEnd");
      if (!latestBalance.financialYear) missingOptionalFields.push("statements.balanceSheets[0].financialYear");
      if (latestBalance.consolidated === null) missingOptionalFields.push("statements.balanceSheets[0].consolidated");
    }
  }

  if (!diagnosticCashFlow) {
    missingOptionalFields.push("statements.cashFlowStatements[0]");
  } else {
    if (!hasText(diagnosticCashFlow.filingDate)) missingOptionalFields.push("statements.cashFlowStatements[0].filingDate");
    for (const field of ["operatingCashFlow", "capitalExpenditures", "freeCashFlow"]) {
      if (!isFiniteNumber(diagnosticCashFlow[field])) {
        missingOptionalFields.push(`statements.cashFlowStatements[0].${field}`);
      }
    }
  }

  // --- 3. Cross-statement alignment & calculation gaps ---
  const mandatoryAlignment = newestSelected?.alignment ?? evaluateMandatoryStatementAlignment(latestIncome, latestBalance);
  if (selection.fallbackToOlderDate) {
    calculationGaps.push(
      `crossStatementAlignment (newest fiscalDate ${selection.newestCandidateDate} had no compatible pair; selected ${newestSelected.fiscalDate})`
    );
  }
  for (const field of mandatoryAlignment.missingRequiredFields) {
    if (!missingRequiredFields.includes(field)) {
      missingRequiredFields.push(field);
    }
  }
  for (const field of mandatoryAlignment.missingOptionalFields) {
    if (!missingOptionalFields.includes(field)) {
      missingOptionalFields.push(field);
    }
  }
  for (const gap of mandatoryAlignment.calculationGaps) {
    calculationGaps.push(gap);
  }

  const cashFlowAlignment =
    newestSelected?.cashFlowAlignment ??
    (diagnosticCashFlow ? evaluateCashFlowAlignment(diagnosticCashFlow, latestIncome, latestBalance) : null);
  if (cashFlowAlignment) {
    for (const field of cashFlowAlignment.missingOptionalFields) {
      if (!missingOptionalFields.includes(field)) {
        missingOptionalFields.push(field);
      }
    }
    for (const gap of cashFlowAlignment.calculationGaps) {
      calculationGaps.push(gap);
    }
  }

  if (!hasText(market.currency) || !hasText(latestIncome?.currency)) {
    calculationGaps.push("peRatio (missing market or statement currency)");
  } else if (market.currency !== latestIncome.currency) {
    calculationGaps.push(`peRatio (currency mismatch: ${market.currency} vs ${latestIncome.currency})`);
  } else if (isFiniteNumber(latestIncome?.eps) && latestIncome.eps <= 0) {
    calculationGaps.push("peRatio (non-positive EPS)");
  }
  if (
    hasText(market.currency) &&
    hasText(latestBalance?.currency) &&
    market.currency !== latestBalance.currency
  ) {
    calculationGaps.push(`valuationToBalance (currency mismatch: ${market.currency} vs ${latestBalance.currency})`);
  }

  // Cross-period currency compatibility for year-over-year annual growth calculations
  for (let i = 0; i + 1 < selection.selectedPeriods.length; i++) {
    const current = selection.selectedPeriods[i].incomeStatement;
    const previous = selection.selectedPeriods[i + 1].incomeStatement;
    if (!hasText(current?.currency) || !hasText(previous?.currency)) {
      calculationGaps.push(
        `crossPeriodGrowth[${i}] (missing currency between ${current?.fiscalDate ?? "unknown"} and ${previous?.fiscalDate ?? "unknown"})`
      );
    } else if (current.currency !== previous.currency) {
      calculationGaps.push(
        `crossPeriodGrowth[${i}] (currency mismatch: ${current.currency} vs ${previous.currency})`
      );
    }
  }

  const requiredForAnalysis = missingRequiredFields.length === 0;
  const status = !requiredForAnalysis
    ? "INCOMPLETE"
    : missingOptionalFields.length > 0
      ? "PARTIAL"
      : "COMPLETE";

  for (const selectedBal of selection.selectedBalanceSheets ?? []) {
    if (selectedBal?.balConflict && selectedBal.balConflictReason) {
      calculationGaps.push(`currentRatio (${selectedBal.balConflictReason})`);
      calculationGaps.push(`workingCapital (${selectedBal.balConflictReason})`);
    }
  }

  return {
    status,
    complete: requiredForAnalysis,
    requiredForAnalysis,
    consolidationCompatibility: mandatoryAlignment.consolidationCompatibility,
    alignmentVerificationStatus: mandatoryAlignment.alignmentVerificationStatus,
    ...(newestSelected
      ? {
          reportingBasis: newestSelected.reportingBasis,
          selectionReason: newestSelected.selectionReason,
          selectedFiscalDate: newestSelected.fiscalDate
        }
      : {}),
    missingRequiredFields,
    missingOptionalFields,
    calculationGaps
  };
};

export const assertRequiredFinancialData = (normalizedData) => {
  const completeness = validateFinancialCompleteness(normalizedData);
  if (!completeness.requiredForAnalysis) {
    const error = new AppError(
      `Required financial data is incomplete: ${completeness.missingRequiredFields.join(", ")}.`,
      502,
      "FINANCIAL_DATA_INCOMPLETE"
    );
    error.ticker = normalizedData?.company?.ticker ?? null;
    error.providerSymbol = normalizedData?.company?.providerSymbol ?? null;
    error.missingFields = completeness.missingRequiredFields;
    throw error;
  }
  return normalizedData;
};
