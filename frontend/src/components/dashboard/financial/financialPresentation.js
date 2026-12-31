export const metrics = [
  ["netProfitMargin", "Net profit margin", "ratio", "CORPORATE"],
  ["grossProfitMargin", "Gross margin", "percent", "CORPORATE"],
  ["operatingProfitMargin", "Operating margin", "percent", "CORPORATE"],
  ["niiShare", "Net interest income share", "ratio", "BANK"],
  ["nonInterestIncomeShare", "Non-interest income share", "ratio", "BANK"],
  ["returnOnAssets", "Return on ending assets", "ratio"],
  ["roeEndingEquity", "Return on ending equity", "percent"],
  ["liabilityToAssetRatio", "Liabilities to assets", "ratio"],
  ["debtToEquityRatio", "Debt to equity", "multiple", "CORPORATE"]
];

const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 15 });
const ratio = new Intl.NumberFormat("en-US", { style: "percent", maximumSignificantDigits: 15 });
const precision = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
const decimal = new Intl.NumberFormat("en-US", precision);
const percentage = new Intl.NumberFormat("en-US", { ...precision, style: "percent" });

export function formatMetric(value, unit) {
  const suffix = unit === "multiple" ? "×" : "%";
  const fraction = unit === "ratio";
  const formatter = fraction ? percentage : decimal;
  const rounded = formatter.format(value);
  if (value !== 0 && !/[1-9]/.test(rounded)) {
    const small = new Intl.NumberFormat("en-US", {
      style: fraction ? "percent" : "decimal", maximumSignificantDigits: 4
    });
    return small.format(value) + (fraction ? "" : suffix);
  }
  return rounded + (fraction ? "" : suffix);
}

export function verified(data) {
  const identity = data.metadata.providerIdentity;
  return identity?.verified === true && (!identity.ticker || identity.ticker === data.company.ticker) &&
    data.metadata.completeness?.alignmentVerificationStatus !== "INCOMPATIBLE";
}

export function currentMetrics({ financialData, financialMetrics }) {
  if (!verified(financialData)) return [];
  const issuer = financialData.company.issuerType;
  return metrics.flatMap(([field, label, unit, sector]) => {
    const value = financialMetrics.current[field];
    if ((sector && issuer !== sector) || !Number.isFinite(value)) return [];
    // The backend returns some margins in percentage points and others as fractions.
    const formatted = unit === "ratio" ? ratio.format(value)
      : number.format(value) + (unit === "percent" ? "%" : "×");
    return [{ label, formatted, display: formatMetric(value, unit) }];
  });
}

export const statements = {
  incomeStatement: "Income statement",
  balanceSheet: "Balance sheet",
  cashFlowStatement: "Cash flow statement"
};

export const rows = {
  incomeStatement: [
    ["revenue", "Revenue", "CORPORATE"],
    ["grossProfit", "Gross profit", "CORPORATE"],
    ["operatingIncome", "Operating income", "CORPORATE"],
    ["interestIncomeBank", "Interest income", "BANK"],
    ["totalInterestExpense", "Interest expense", "BANK"],
    ["netInterestIncome", "Net interest income", "BANK"],
    ["nonInterestIncomeBank", "Non-interest income", "BANK"],
    ["loanLossProvision", "Loan loss provision", "BANK"],
    ["nonInterestExpenseBank", "Non-interest expense", "BANK"],
    ["netIncome", "Net income"],
    ["eps", "Earnings per share"]
  ],
  balanceSheet: [
    ["totalAssets", "Total assets"],
    ["totalCurrentAssets", "Current assets", "CORPORATE"],
    ["totalLiabilities", "Total liabilities"],
    ["totalCurrentLiabilities", "Current liabilities", "CORPORATE"],
    ["totalShareholderEquity", "Shareholders’ equity"],
    ["cashAndEquivalents", "Cash and equivalents"],
    ["totalDebt", "Total debt", "CORPORATE"]
  ],
  cashFlowStatement: [
    ["operatingCashFlow", "Operating cash flow"],
    ["capitalExpenditures", "Capital expenditures"]
  ]
};

export function basisLabel(basis) {
  if (basis === "CONSOLIDATED") return "Consolidated";
  if (basis === "STANDALONE") return "Standalone";
  return "Unknown reporting basis";
}

export function usable(period, key) {
  const statement = period?.[key];
  if (!statement || period.periodType !== "Annual" || period.balConflict ||
      period.alignmentVerificationStatus === "INCOMPATIBLE" || statement.usable === false ||
      (key === "cashFlowStatement" && statement.usable !== true)) return false;
  if (statement.fiscalDate !== period.fiscalDate || !/^\d{4}-\d{2}-\d{2}$/.test(period.fiscalDate) ||
      (statement.periodType && statement.periodType !== period.periodType)) return false;
  if (period.reportingBasis === "CONSOLIDATED" && (statement.consolidated === false || period.consolidated === false)) return false;
  if (period.reportingBasis === "STANDALONE" && (statement.consolidated === true || period.consolidated === true)) return false;
  return true;
}

export function amount(period, field) {
  const meta = period.fieldMetadata?.[field];
  const value = period[field];
  const perShare = field === "eps";
  if (!Number.isFinite(value) || !meta || meta.unit !== (perShare ? "CURRENCY_PER_SHARE" : "CURRENCY") ||
      !["VERIFIED", "POLICY_VERIFIED"].includes(meta.scaleVerification) ||
      typeof meta.scaleSource !== "string" || !meta.scaleSource.trim() ||
      !["STATEMENT_REPORTED", "EXPLICIT", "EXCHANGE_POLICY"].includes(meta.currencySource) ||
      !/^[A-Z]{3}$/.test(meta.currency) || meta.currency !== period.currency) return null;
  if (perShare && meta.scale !== "FULL") return null;
  if (meta.scale === "FULL" && meta.currency === "INR" && !perShare) {
    return `INR ${number.format(value / 10_000_000)} cr`;
  }
  const scales = { FULL: "", THOUSANDS: " thousand", MILLIONS: " million" };
  if (!Object.hasOwn(scales, meta.scale)) return null;
  return `${meta.currency} ${number.format(value)}${scales[meta.scale]}${perShare ? " / share" : ""}`;
}

export function statementView(data, key) {
  if (!verified(data)) return null;
  const { annualPeriods, balanceSheetAnnualPeriods } = data.financials;
  // The standalone balance timeline can have its own dates and conflicts. Never join by date.
  const source = key === "balanceSheet" && Array.isArray(balanceSheetAnnualPeriods)
    ? balanceSheetAnnualPeriods : annualPeriods;
  const periods = source.filter(period => usable(period, key));
  const fields = rows[key].filter(([, , sector]) => !sector || sector === data.company.issuerType);
  const columns = periods.map(period => ({
    date: period.fiscalDate,
    basis: basisLabel(period.reportingBasis),
    values: fields.map(([field]) => amount(period, field))
  })).filter(column => column.values.some(value => value !== null));
  if (!columns.length) return null;
  return {
    columns,
    rows: fields.map(([, label], index) => ({ label, values: columns.map(column => column.values[index]) })),
    omitted: columns.length < source.length
  };
}
