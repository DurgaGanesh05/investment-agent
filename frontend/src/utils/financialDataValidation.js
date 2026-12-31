const CORPORATE_REQUIRED_PERIOD_FIELDS = [
  "revenue",
  "netIncome",
  "eps",
  "totalAssets",
  "totalLiabilities",
  "cashAndEquivalents"
];

const INDIAN_API_CORPORATE_REQUIRED_PERIOD_FIELDS = [
  "revenue",
  "netIncome",
  "eps",
  "totalAssets",
  "totalLiabilities"
];

const BANK_REQUIRED_PERIOD_FIELDS = [
  "interestIncomeBank",
  "netInterestIncome",
  "netIncome",
  "eps",
  "totalAssets",
  "totalLiabilities",
  "totalShareholderEquity"
];

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === "string" && value.trim().length > 0;

export const hasCompleteFinancialData = (financialData, ticker) => {
  if (!isObject(financialData) || !isObject(financialData.company) || !isObject(financialData.market)) {
    return false;
  }

  if (
    !isNonEmptyString(financialData.company.name) ||
    financialData.company.ticker !== ticker ||
    typeof financialData.market.price !== "number" ||
    !Number.isFinite(financialData.market.price)
  ) {
    return false;
  }

  const annualPeriods = financialData.financials?.annualPeriods;
  const latestPeriod = annualPeriods?.[0];
  if (!Array.isArray(annualPeriods) || annualPeriods.length === 0 || !isObject(latestPeriod)) {
    return false;
  }

  if (!isObject(financialData.metadata)) {
    return false;
  }

  const completeness = financialData.metadata.completeness;
  const isAcceptableCompleteness =
    isObject(completeness) &&
    completeness.complete === true &&
    (completeness.status === "COMPLETE" || completeness.status === "PARTIAL");

  if (!isAcceptableCompleteness || financialData.metadata.providerIdentity?.verified !== true) {
    return false;
  }

  const issuerType = financialData.company.issuerType;
  if (issuerType !== "BANK" && issuerType !== "CORPORATE") {
    return false;
  }

  const isVerifiedIndianApiCorporate =
    issuerType === "CORPORATE" &&
    (financialData.metadata.source === "IndianAPI" || financialData.metadata.provider === "IndianAPI");

  const requiredFields =
    issuerType === "BANK"
      ? BANK_REQUIRED_PERIOD_FIELDS
      : isVerifiedIndianApiCorporate
        ? INDIAN_API_CORPORATE_REQUIRED_PERIOD_FIELDS
        : CORPORATE_REQUIRED_PERIOD_FIELDS;
  return requiredFields.every(
    (field) => typeof latestPeriod[field] === "number" && Number.isFinite(latestPeriod[field])
  );
};
