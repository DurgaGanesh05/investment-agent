/**
 * Deterministic financial metrics service.
 *
 * Accepts the normalized financialData object produced by financialDataService
 * and returns derived metrics. All calculations are pure functions with no
 * external I/O, no mutation of inputs, and strict null-safety.
 *
 * Input contract (from financialDataService normalizeFinancialData):
 *   financialData.financials: { revenue, netIncome, eps, totalAssets, totalLiabilities, cashAndEquivalents }
 *   financialData.market:     { price, marketCap }
 *
 * Output contract preserves the existing flat current metrics and adds an
 * authoritative period-aware `annual` analysis array.
 *
 * Every metric is either a number rounded to 4 decimal places or null.
 * Never returns NaN or Infinity.
 */

import {
  resolveBalReportingBasis,
  selectAllBalPeriodsNewestFirst,
  selectBestBalRecordForDate,
  selectNewestBalPeriod
} from "./financial/balPeriodSelector.js";

/**
 * Returns true only when value is a finite number (not null, undefined, NaN, or ±Infinity).
 * Legitimate zero passes this check.
 */
const isFiniteNumber = (value) =>
  typeof value === "number" && Number.isFinite(value);

/**
 * Rounds a finite number to 4 decimal places.
 * Assumes the caller has already verified the value is finite.
 */
const roundTo4 = (value) => {
  if (!isFiniteNumber(value)) return null;
  // At this magnitude fractional decimal rounding is below float precision.
  if (Math.abs(value) >= Number.MAX_VALUE / 10000) return value;
  const result = Math.round(value * 10000) / 10000;
  return isFiniteNumber(result) ? result : null;
};

/**
 * Safely divides numerator by denominator.
 *
 * Returns null when:
 *   - either operand is null, undefined, or not a finite number
 *   - the denominator is zero (avoids Infinity / -Infinity)
 *
 * Otherwise returns the quotient rounded to 4 decimal places.
 */
const safeDivide = (numerator, denominator) => {
  if (!isFiniteNumber(numerator) || !isFiniteNumber(denominator)) {
    return null;
  }
  if (denominator === 0) {
    return null;
  }
  return roundTo4(numerator / denominator);
};

/**
 * Calculates conventional growth only for positive-to-positive values.
 * Sign changes and negative bases are intentionally null because a percentage
 * growth interpretation is misleading for those cases.
 */
export const calculateGrowth = (current, previous) => {
  if (!isFiniteNumber(current) || !isFiniteNumber(previous) || previous <= 0 || current < 0) {
    return null;
  }
  return roundTo4((current / previous) - 1);
};

export const calculateChange = (current, previous) => {
  if (!isFiniteNumber(current) || !isFiniteNumber(previous)) return null;
  return roundTo4(current - previous);
};

export const calculateMargin = (netIncome, revenue) => safeDivide(netIncome, revenue);
export const calculateROA = (netIncome, assets) => safeDivide(netIncome, assets);
export const calculateLiabilityToAsset = (liabilities, assets) => safeDivide(liabilities, assets);
export const calculateCashToLiability = (cash, liabilities) => safeDivide(cash, liabilities);

export const calculateGrossProfitMargin = (grossProfit, revenue) => {
  if (!isFiniteNumber(grossProfit) || !isFiniteNumber(revenue) || revenue <= 0) {
    return null;
  }
  return roundTo4((grossProfit / revenue) * 100);
};

export const calculateOperatingProfitMargin = (operatingIncome, revenue) => {
  if (!isFiniteNumber(operatingIncome) || !isFiniteNumber(revenue) || revenue <= 0) {
    return null;
  }
  return roundTo4((operatingIncome / revenue) * 100);
};

export const calculateRoeEndingEquity = (netIncome, totalShareholderEquity) => {
  if (!isFiniteNumber(netIncome) || !isFiniteNumber(totalShareholderEquity) || totalShareholderEquity <= 0) {
    return null;
  }
  return roundTo4((netIncome / totalShareholderEquity) * 100);
};

export const calculateDebtToEquityRatio = (totalDebt, totalShareholderEquity) => {
  if (!isFiniteNumber(totalDebt) || !isFiniteNumber(totalShareholderEquity) || totalDebt < 0 || totalShareholderEquity <= 0) {
    return null;
  }
  return safeDivide(totalDebt, totalShareholderEquity);
};

export const calculateCurrentRatio = (totalCurrentAssets, totalCurrentLiabilities) => {
  if (
    !isFiniteNumber(totalCurrentAssets) ||
    !isFiniteNumber(totalCurrentLiabilities) ||
    totalCurrentAssets < 0 ||
    totalCurrentLiabilities <= 0
  ) {
    return null;
  }
  return safeDivide(totalCurrentAssets, totalCurrentLiabilities);
};

export const calculateWorkingCapital = (totalCurrentAssets, totalCurrentLiabilities) => {
  if (!isFiniteNumber(totalCurrentAssets) || !isFiniteNumber(totalCurrentLiabilities)) {
    return null;
  }
  return roundTo4(totalCurrentAssets - totalCurrentLiabilities);
};

/**
 * Derived banking operating income measure (net of interest expense):
 *   bankingOperatingIncome = netInterestIncome + nonInterestIncomeBank
 */
export const calculateBankingOperatingIncome = (netInterestIncome, nonInterestIncomeBank) => {
  if (!isFiniteNumber(netInterestIncome) || !isFiniteNumber(nonInterestIncomeBank)) {
    return null;
  }
  const total = netInterestIncome + nonInterestIncomeBank;
  return isFiniteNumber(total) ? Number(total.toFixed(6)) : null;
};

export const calculateNiiShare = (netInterestIncome, bankingOperatingIncome) => {
  if (!isFiniteNumber(netInterestIncome) || !isFiniteNumber(bankingOperatingIncome) || bankingOperatingIncome <= 0) {
    return null;
  }
  return safeDivide(netInterestIncome, bankingOperatingIncome);
};

export const calculateNonInterestIncomeShare = (nonInterestIncomeBank, bankingOperatingIncome) => {
  if (!isFiniteNumber(nonInterestIncomeBank) || !isFiniteNumber(bankingOperatingIncome) || bankingOperatingIncome <= 0) {
    return null;
  }
  return safeDivide(nonInterestIncomeBank, bankingOperatingIncome);
};

const suppressForBank = (name, gaps, prefix = "") => {
  const label = prefix ? `${prefix}.${name}` : name;
  if (gaps) {
    gaps.push(`${label} (suppressed for BANK issuer)`);
  }
  return null;
};

const computeVerifiedBankingMetrics = ({
  isBankIssuer,
  netInterestIncome,
  nonInterestIncomeBank,
  fieldMetadata,
  period,
  fallbackPeriodType = null,
  gaps,
  prefix = ""
}) => {
  if (!isBankIssuer) {
    return {};
  }

  const boiLabel = prefix ? `${prefix}.bankingOperatingIncome` : "bankingOperatingIncome";
  const niiShareLabel = prefix ? `${prefix}.niiShare` : "niiShare";
  const nonIiShareLabel = prefix ? `${prefix}.nonInterestIncomeShare` : "nonInterestIncomeShare";

  if (!period) {
    if (gaps) gaps.push(`${boiLabel} (missing verified annual period)`);
    return { bankingOperatingIncome: null, niiShare: null, nonInterestIncomeShare: null };
  }
  if (!isPeriodEligibleForMetrics(period, "bankingOperatingIncome", gaps, prefix)) {
    return { bankingOperatingIncome: null, niiShare: null, nonInterestIncomeShare: null };
  }

  if (!isFiniteNumber(netInterestIncome) || !isFiniteNumber(nonInterestIncomeBank)) {
    if (gaps) {
      gaps.push(`${boiLabel} (missing netInterestIncome or nonInterestIncomeBank)`);
    }
    return { bankingOperatingIncome: null, niiShare: null, nonInterestIncomeShare: null };
  }

  const unitCheck = validatePairUnitMetadata(
    boiLabel,
    fieldMetadata?.netInterestIncome,
    fieldMetadata?.nonInterestIncomeBank,
    "CURRENCY",
    "CURRENCY"
  );
  if (!unitCheck.valid) {
    if (gaps && unitCheck.reason) gaps.push(unitCheck.reason);
    return { bankingOperatingIncome: null, niiShare: null, nonInterestIncomeShare: null };
  }

  const bankingOperatingIncome = calculateBankingOperatingIncome(netInterestIncome, nonInterestIncomeBank);
  if (!isFiniteNumber(bankingOperatingIncome) || bankingOperatingIncome <= 0) {
    if (gaps) {
      gaps.push(`${niiShareLabel} (non-positive bankingOperatingIncome)`);
      gaps.push(`${nonIiShareLabel} (non-positive bankingOperatingIncome)`);
    }
    return { bankingOperatingIncome, niiShare: null, nonInterestIncomeShare: null };
  }

  return {
    bankingOperatingIncome,
    niiShare: calculateNiiShare(netInterestIncome, bankingOperatingIncome),
    nonInterestIncomeShare: calculateNonInterestIncomeShare(nonInterestIncomeBank, bankingOperatingIncome)
  };
};

const normalizeCurrency = (value) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(trimmed) ? trimmed : null;
};

const VERIFIED_SCALE_VERIFICATION_STATUSES = new Set(["VERIFIED", "POLICY_VERIFIED"]);

/**
 * Validates unit, currency, and scale verification metadata for a pair of inputs.
 * Strict Approach A: UNKNOWN, UNVERIFIED, MISMATCH, or incompatible scales/units/currencies block calculation.
 * Both provider-confirmed ("VERIFIED") and exchange-policy ("POLICY_VERIFIED") scales are accepted.
 */
export const validatePairUnitMetadata = (
  metricName,
  leftMeta,
  rightMeta,
  expectedLeftUnit = "CURRENCY",
  expectedRightUnit = "CURRENCY"
) => {
  if (!leftMeta || !rightMeta) {
    return { valid: false, reason: `${metricName} (missing unit/scale metadata)` };
  }
  if (leftMeta.unit !== expectedLeftUnit || rightMeta.unit !== expectedRightUnit) {
    return {
      valid: false,
      reason: `${metricName} (unit mismatch: ${leftMeta.unit ?? "unknown"} vs ${rightMeta.unit ?? "unknown"})`
    };
  }
  if (leftMeta.scaleVerification === "MISMATCH" || rightMeta.scaleVerification === "MISMATCH") {
    return { valid: false, reason: `${metricName} (scale mismatch detected)` };
  }
  if (
    !VERIFIED_SCALE_VERIFICATION_STATUSES.has(leftMeta.scaleVerification) ||
    !VERIFIED_SCALE_VERIFICATION_STATUSES.has(rightMeta.scaleVerification)
  ) {
    return {
      valid: false,
      reason: `${metricName} (unverified scale: ${leftMeta.scale ?? "UNKNOWN"}/${leftMeta.scaleVerification ?? "UNVERIFIED"} vs ${rightMeta.scale ?? "UNKNOWN"}/${rightMeta.scaleVerification ?? "UNVERIFIED"})`
    };
  }
  if (!leftMeta.scale || !rightMeta.scale || leftMeta.scale === "UNKNOWN" || rightMeta.scale === "UNKNOWN") {
    return { valid: false, reason: `${metricName} (unknown scale)` };
  }
  if (leftMeta.scale !== rightMeta.scale) {
    return { valid: false, reason: `${metricName} (incompatible scales: ${leftMeta.scale} vs ${rightMeta.scale})` };
  }
  if (expectedLeftUnit !== "SHARES" || expectedRightUnit !== "SHARES") {
    const leftCur = normalizeCurrency(leftMeta.currency);
    const rightCur = normalizeCurrency(rightMeta.currency);
    if (!leftCur || !rightCur) {
      return { valid: false, reason: `${metricName} (missing currency metadata)` };
    }
    if (leftCur !== rightCur) {
      return { valid: false, reason: `${metricName} (currency mismatch: ${leftCur} vs ${rightCur})` };
    }
  }
  return { valid: true, reason: null };
};

const isPeriodEligibleForMetrics = (period, metricName, gaps, gapPrefix = "") => {
  if (!period) return true;
  const label = gapPrefix ? `${gapPrefix}.${metricName}` : metricName;
  if (period.periodType !== "Annual") {
    if (gaps) gaps.push(`${label} (non-annual period: ${period.periodType ?? "unknown"})`);
    return false;
  }
  if (period.alignmentVerificationStatus === "INCOMPATIBLE") {
    if (gaps) gaps.push(`${label} (incompatible statement alignment)`);
    return false;
  }
  const incMeta = period.incomeStatement ?? null;
  const balMeta = period.balanceStatement ?? period.balanceSheet ?? null;
  const incDate = incMeta?.fiscalDate;
  const balDate = balMeta?.fiscalDate;
  if ((incMeta || balMeta) && (!incDate || !balDate || incDate !== balDate)) {
    if (gaps) gaps.push(`${label} (incompatible fiscal periods: ${incDate ?? "missing"} vs ${balDate ?? "missing"})`);
    return false;
  }
  const incCons = incMeta?.consolidated;
  const balCons = balMeta?.consolidated;
  if (typeof incCons === "boolean" && typeof balCons === "boolean" && incCons !== balCons) {
    if (gaps) gaps.push(`${label} (incompatible consolidation basis)`);
    return false;
  }
  return true;
};

const resolveWorkingCapitalReportingBasis = (period) => resolveBalReportingBasis(period);

const isWorkingCapitalEligibleForMetrics = (period, metricName, gaps, gapPrefix = "") => {
  if (!period) return true;
  const label = gapPrefix ? `${gapPrefix}.${metricName}` : metricName;
  if (period.balConflict === true) {
    if (gaps) gaps.push(`${label} (${period.balConflictReason ?? "conflicting duplicate BAL records"})`);
    return false;
  }
  if (period.periodType !== "Annual") {
    if (gaps) gaps.push(`${label} (non-annual period: ${period.periodType ?? "unknown"})`);
    return false;
  }
  const balMeta = period.balanceStatement ?? period.balanceSheet ?? null;
  const balDate = balMeta ? balMeta.fiscalDate : period.fiscalDate;
  if (!isValidFiscalDate(balDate)) {
    if (gaps) gaps.push(`${label} (missing balance-sheet fiscal period: ${balDate ?? "missing"})`);
    return false;
  }
  if (balMeta?.periodType && balMeta.periodType !== "Annual") {
    if (gaps) gaps.push(`${label} (non-annual balance-sheet period: ${balMeta.periodType})`);
    return false;
  }
  return true;
};

const periodMetrics = (period, previous, options = {}) => {
  const currMeta = period?.fieldMetadata ?? null;
  const prevMeta = previous?.fieldMetadata ?? null;
  const gaps = options.calculationGaps ?? null;
  const prefix = options.gapPrefix ?? "";
  const isBankIssuer = options.isBankIssuer === true;
  const balPeriod = options.balancePeriod ?? period;
  const balCurrMeta = balPeriod?.fieldMetadata ?? currMeta;

  const computeVerifiedRatio = (name, numVal, denVal, numField, denField, fn) => {
    if (!isPeriodEligibleForMetrics(period, name, gaps, prefix)) {
      return null;
    }
    const check = validatePairUnitMetadata(
      prefix ? `${prefix}.${name}` : name,
      currMeta?.[numField],
      currMeta?.[denField],
      "CURRENCY",
      "CURRENCY"
    );
    if (!check.valid) {
      if (gaps && check.reason) gaps.push(check.reason);
      return null;
    }
    return fn(numVal, denVal);
  };

  const computeVerifiedTask22Metric = (name, numVal, denVal, numField, denField, fn, guardFn = null) => {
    if (!isPeriodEligibleForMetrics(period, name, gaps, prefix)) {
      return null;
    }
    if (!isFiniteNumber(numVal) || !isFiniteNumber(denVal)) {
      return null;
    }
    const label = prefix ? `${prefix}.${name}` : name;
    const check = validatePairUnitMetadata(
      label,
      currMeta?.[numField],
      currMeta?.[denField],
      "CURRENCY",
      "CURRENCY"
    );
    if (!check.valid) {
      if (gaps && check.reason) gaps.push(check.reason);
      return null;
    }
    if (guardFn) {
      const guardReason = guardFn(numVal, denVal);
      if (guardReason) {
        if (gaps) gaps.push(`${label} (${guardReason})`);
        return null;
      }
    }
    return fn(numVal, denVal);
  };

  const netProfitMargin = computeVerifiedRatio("netProfitMargin", period.netIncome, period.revenue, "netIncome", "revenue", calculateMargin);
  const returnOnAssets = computeVerifiedRatio("returnOnAssets", period.netIncome, period.totalAssets, "netIncome", "totalAssets", calculateROA);
  const liabilityToAssetRatio = computeVerifiedRatio("liabilityToAssetRatio", period.totalLiabilities, period.totalAssets, "totalLiabilities", "totalAssets", calculateLiabilityToAsset);

  const grossProfitMargin = computeVerifiedTask22Metric(
    "grossProfitMargin",
    period.grossProfit,
    period.revenue,
    "grossProfit",
    "revenue",
    calculateGrossProfitMargin,
    (num, den) => (isFiniteNumber(num) && isFiniteNumber(den) && den <= 0 ? "non-positive revenue" : null)
  );
  const operatingProfitMargin = computeVerifiedTask22Metric(
    "operatingProfitMargin",
    period.operatingIncome,
    period.revenue,
    "operatingIncome",
    "revenue",
    calculateOperatingProfitMargin,
    (num, den) => (isFiniteNumber(num) && isFiniteNumber(den) && den <= 0 ? "non-positive revenue" : null)
  );
  const roeEndingEquity = computeVerifiedTask22Metric(
    "roeEndingEquity",
    period.netIncome,
    period.totalShareholderEquity,
    "netIncome",
    "totalShareholderEquity",
    calculateRoeEndingEquity,
    (num, den) => (isFiniteNumber(num) && isFiniteNumber(den) && den <= 0 ? "non-positive shareholder equity" : null)
  );
  const debtToEquityRatio = computeVerifiedTask22Metric(
    "debtToEquityRatio",
    period.totalDebt,
    period.totalShareholderEquity,
    "totalDebt",
    "totalShareholderEquity",
    calculateDebtToEquityRatio,
    (num, den) => {
      if (isFiniteNumber(num) && num < 0) return "negative total debt";
      if (isFiniteNumber(den) && den <= 0) return "non-positive shareholder equity";
      return null;
    }
  );

  const computeVerifiedWorkingCapitalMetric = (name, fn, guardFn = null) => {
    if (!isWorkingCapitalEligibleForMetrics(balPeriod, name, gaps, prefix)) {
      return null;
    }
    if (!isFiniteNumber(balPeriod?.totalCurrentAssets) || !isFiniteNumber(balPeriod?.totalCurrentLiabilities)) {
      return null;
    }
    const label = prefix ? `${prefix}.${name}` : name;
    const check = validatePairUnitMetadata(
      label,
      balCurrMeta?.totalCurrentAssets,
      balCurrMeta?.totalCurrentLiabilities,
      "CURRENCY",
      "CURRENCY"
    );
    if (!check.valid) {
      if (gaps && check.reason) gaps.push(check.reason);
      return null;
    }
    if (guardFn) {
      const guardReason = guardFn(balPeriod.totalCurrentAssets, balPeriod.totalCurrentLiabilities);
      if (guardReason) {
        if (gaps) gaps.push(`${label} (${guardReason})`);
        return null;
      }
    }
    return fn(balPeriod.totalCurrentAssets, balPeriod.totalCurrentLiabilities);
  };

  const currentRatio = computeVerifiedWorkingCapitalMetric(
    "currentRatio",
    calculateCurrentRatio,
    (assets, liabilities) => {
      if (assets < 0) return "negative current assets";
      if (liabilities <= 0) return "non-positive current liabilities";
      return null;
    }
  );
  const workingCapital = computeVerifiedWorkingCapitalMetric("workingCapital", calculateWorkingCapital);

  const bankingPeriodMetrics = computeVerifiedBankingMetrics({
    isBankIssuer,
    netInterestIncome: period?.netInterestIncome ?? null,
    nonInterestIncomeBank: period?.nonInterestIncomeBank ?? null,
    fieldMetadata: currMeta,
    period,
    gaps,
    prefix
  });

  if (isBankIssuer) {
    return {
      fiscalDate: period.fiscalDate,
      periodType: period.periodType,
      netProfitMargin: suppressForBank("netProfitMargin", gaps, prefix),
      grossProfitMargin: suppressForBank("grossProfitMargin", gaps, prefix),
      operatingProfitMargin: suppressForBank("operatingProfitMargin", gaps, prefix),
      returnOnAssets,
      roeEndingEquity,
      liabilityToAssetRatio,
      debtToEquityRatio: suppressForBank("debtToEquityRatio", gaps, prefix),
      currentRatio: suppressForBank("currentRatio", gaps, prefix),
      workingCapital: suppressForBank("workingCapital", gaps, prefix),
      ...bankingPeriodMetrics
    };
  }

  return {
    fiscalDate: period.fiscalDate,
    periodType: period.periodType,
    netProfitMargin,
    grossProfitMargin,
    operatingProfitMargin,
    returnOnAssets,
    roeEndingEquity,
    liabilityToAssetRatio,
    debtToEquityRatio,
    currentRatio,
    workingCapital
  };
};

/**
 * Calculates deterministic financial metrics from normalized financial data.
 *
 * @param {object|null|undefined} financialData - The normalized financialData
 *   object as returned by financialDataService.getFinancialData().
 * @returns {{ netProfitMargin: number|null, returnOnAssets: number|null,
 *             liabilityToAssetRatio: number|null, cashToLiabilityRatio: number|null,
 *             peRatio: number|null }}
 */
const isValidFiscalDate = (date) => {
  if (typeof date !== "string") return false;
  const match = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const [, year, month, day] = match;
  const y = parseInt(year, 10);
  const m = parseInt(month, 10);
  const d = parseInt(day, 10);
  if (m < 1 || m > 12) return false;
  const daysInMonth = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const isLeap = (y % 4 === 0 && y % 100 !== 0) || (y % 400 === 0);
  const maxDay = m === 2 && isLeap ? 29 : daysInMonth[m];
  return d >= 1 && d <= maxDay;
};

/**
 * Conservative fixed-date annual comparability:
 * Both periods must have valid YYYY-MM-DD fiscal dates in consecutive calendar years
 * with identical month-day (MM-DD), except for leap-year February-end equivalence
 * (02-29 <-> 02-28). 52/53-week calendars are not inferred from day intervals, and
 * fiscal-year-end shifts are rejected because reporting-period boundaries are unavailable.
 */
export const areConsecutiveAnnualFiscalDates = (currentFiscalDate, previousFiscalDate) => {
  if (!isValidFiscalDate(currentFiscalDate) || !isValidFiscalDate(previousFiscalDate)) {
    return false;
  }
  const currentYear = parseInt(currentFiscalDate.slice(0, 4), 10);
  const previousYear = parseInt(previousFiscalDate.slice(0, 4), 10);
  if (currentYear !== previousYear + 1) {
    return false;
  }
  const currentMonthDay = currentFiscalDate.slice(5, 10);
  const previousMonthDay = previousFiscalDate.slice(5, 10);
  return (
    currentMonthDay === previousMonthDay ||
    (previousMonthDay === "02-29" && currentMonthDay === "02-28") ||
    (previousMonthDay === "02-28" && currentMonthDay === "02-29")
  );
};

export const calculateFinancialMetrics = (financialData) => {
  const company = financialData?.company;
  const financials = financialData?.financials;
  const market = financialData?.market;
  const calculationGaps = [];
  const isBankIssuer = company?.issuerType === "BANK";

  const revenue = financials?.revenue ?? null;
  const grossProfit = financials?.grossProfit ?? null;
  const operatingIncome = financials?.operatingIncome ?? null;
  const netIncome = financials?.netIncome ?? null;
  const eps = financials?.eps ?? null;
  const totalAssets = financials?.totalAssets ?? null;
  const totalCurrentAssets = financials?.totalCurrentAssets ?? null;
  const totalLiabilities = financials?.totalLiabilities ?? null;
  const totalCurrentLiabilities = financials?.totalCurrentLiabilities ?? null;
  const totalShareholderEquity = financials?.totalShareholderEquity ?? null;
  const cashAndEquivalents = financials?.cashAndEquivalents ?? null;
  const totalDebt = financials?.totalDebt ?? null;
  const price = market?.price ?? null;

  const annualPeriods = Array.isArray(financials?.annualPeriods) ? financials.annualPeriods : [];
  const balanceSheetAnnualPeriods = Array.isArray(financials?.balanceSheetAnnualPeriods)
    ? financials.balanceSheetAnnualPeriods
    : [];
  const latestPeriod = annualPeriods[0] ?? null;
  const hasExplicitBalPeriods = balanceSheetAnnualPeriods.length > 0;
  const newestBalSelection = hasExplicitBalPeriods
    ? selectNewestBalPeriod(balanceSheetAnnualPeriods)
    : selectNewestBalPeriod(annualPeriods);
  const latestBalancePeriod = newestBalSelection?.record ?? (hasExplicitBalPeriods ? balanceSheetAnnualPeriods[0] : latestPeriod);
  const wcCurrentAssets = hasExplicitBalPeriods
    ? (latestBalancePeriod?.totalCurrentAssets ?? null)
    : totalCurrentAssets;
  const wcCurrentLiabilities = hasExplicitBalPeriods
    ? (latestBalancePeriod?.totalCurrentLiabilities ?? null)
    : totalCurrentLiabilities;
  const currentFieldMeta = financials?.fieldMetadata ?? latestPeriod?.fieldMetadata ?? null;
  const wcCurrentFieldMeta = hasExplicitBalPeriods
    ? (latestBalancePeriod?.fieldMetadata ?? null)
    : currentFieldMeta;
  const marketFieldMeta = market?.fieldMetadata ?? null;

  const computeCurrentRatio = (name, numVal, denVal, numField, denField, fn) => {
    if (!latestPeriod) {
      calculationGaps.push(`${name} (missing verified annual period)`);
      return null;
    }
    if (!isPeriodEligibleForMetrics(latestPeriod, name, calculationGaps)) {
      return null;
    }
    const check = validatePairUnitMetadata(
      name,
      currentFieldMeta?.[numField],
      currentFieldMeta?.[denField],
      "CURRENCY",
      "CURRENCY"
    );
    if (!check.valid) {
      if (check.reason) calculationGaps.push(check.reason);
      return null;
    }
    return fn(numVal, denVal);
  };

  const computeCurrentTask22Metric = (name, numVal, denVal, numField, denField, fn, guardFn = null) => {
    if (!latestPeriod) {
      calculationGaps.push(`${name} (missing verified annual period)`);
      return null;
    }
    if (!isPeriodEligibleForMetrics(latestPeriod, name, calculationGaps)) {
      return null;
    }
    if (!isFiniteNumber(numVal) || !isFiniteNumber(denVal)) {
      return null;
    }
    const check = validatePairUnitMetadata(
      name,
      currentFieldMeta?.[numField],
      currentFieldMeta?.[denField],
      "CURRENCY",
      "CURRENCY"
    );
    if (!check.valid) {
      if (check.reason) calculationGaps.push(check.reason);
      return null;
    }
    if (guardFn) {
      const guardReason = guardFn(numVal, denVal);
      if (guardReason) {
        calculationGaps.push(`${name} (${guardReason})`);
        return null;
      }
    }
    return fn(numVal, denVal);
  };

  const netProfitMargin = computeCurrentRatio("netProfitMargin", netIncome, revenue, "netIncome", "revenue", calculateMargin);
  const returnOnAssets = computeCurrentRatio("returnOnAssets", netIncome, totalAssets, "netIncome", "totalAssets", calculateROA);
  const liabilityToAssetRatio = computeCurrentRatio("liabilityToAssetRatio", totalLiabilities, totalAssets, "totalLiabilities", "totalAssets", calculateLiabilityToAsset);

  const grossProfitMargin = computeCurrentTask22Metric(
    "grossProfitMargin",
    grossProfit,
    revenue,
    "grossProfit",
    "revenue",
    calculateGrossProfitMargin,
    (num, den) => (isFiniteNumber(num) && isFiniteNumber(den) && den <= 0 ? "non-positive revenue" : null)
  );
  const operatingProfitMargin = computeCurrentTask22Metric(
    "operatingProfitMargin",
    operatingIncome,
    revenue,
    "operatingIncome",
    "revenue",
    calculateOperatingProfitMargin,
    (num, den) => (isFiniteNumber(num) && isFiniteNumber(den) && den <= 0 ? "non-positive revenue" : null)
  );
  const roeEndingEquity = computeCurrentTask22Metric(
    "roeEndingEquity",
    netIncome,
    totalShareholderEquity,
    "netIncome",
    "totalShareholderEquity",
    calculateRoeEndingEquity,
    (num, den) => (isFiniteNumber(num) && isFiniteNumber(den) && den <= 0 ? "non-positive shareholder equity" : null)
  );
  const debtToEquityRatio = computeCurrentTask22Metric(
    "debtToEquityRatio",
    totalDebt,
    totalShareholderEquity,
    "totalDebt",
    "totalShareholderEquity",
    calculateDebtToEquityRatio,
    (num, den) => {
      if (isFiniteNumber(num) && num < 0) return "negative total debt";
      if (isFiniteNumber(den) && den <= 0) return "non-positive shareholder equity";
      return null;
    }
  );

  const computeCurrentWorkingCapitalMetric = (name, fn, guardFn = null) => {
    if (!latestBalancePeriod) {
      calculationGaps.push(`${name} (missing verified annual period)`);
      return null;
    }
    if (!isWorkingCapitalEligibleForMetrics(latestBalancePeriod, name, calculationGaps)) {
      return null;
    }
    if (!isFiniteNumber(wcCurrentAssets) || !isFiniteNumber(wcCurrentLiabilities)) {
      return null;
    }
    const check = validatePairUnitMetadata(
      name,
      wcCurrentFieldMeta?.totalCurrentAssets,
      wcCurrentFieldMeta?.totalCurrentLiabilities,
      "CURRENCY",
      "CURRENCY"
    );
    if (!check.valid) {
      if (check.reason) calculationGaps.push(check.reason);
      return null;
    }
    if (guardFn) {
      const guardReason = guardFn(wcCurrentAssets, wcCurrentLiabilities);
      if (guardReason) {
        calculationGaps.push(`${name} (${guardReason})`);
        return null;
      }
    }
    return fn(wcCurrentAssets, wcCurrentLiabilities);
  };

  const currentRatio = computeCurrentWorkingCapitalMetric(
    "currentRatio",
    calculateCurrentRatio,
    (assets, liabilities) => {
      if (assets < 0) return "negative current assets";
      if (liabilities <= 0) return "non-positive current liabilities";
      return null;
    }
  );
  const workingCapital = computeCurrentWorkingCapitalMetric("workingCapital", calculateWorkingCapital);

  // 5. P/E ratio: price / eps
  //    Additional constraints: negative or zero EPS -> null; missing or
  //    incompatible quote vs. statement currency/unit/scale -> null.
  const companyCurrency = normalizeCurrency(company?.currency);
  const marketCurrency = market && Object.hasOwn(market, "currency")
    ? normalizeCurrency(market.currency)
    : companyCurrency;
  const firstPeriodCurrency = latestPeriod && Object.hasOwn(latestPeriod, "currency")
    ? normalizeCurrency(latestPeriod.currency)
    : companyCurrency;

  const existingGaps = Array.isArray(financialData?.metadata?.completeness?.calculationGaps)
    ? financialData.metadata.completeness.calculationGaps
    : [];
  const hasExplicitPeCurrencyGap = existingGaps.some((gap) =>
    typeof gap === "string" &&
    (gap.startsWith("peRatio (currency mismatch") || gap.startsWith("peRatio (missing market or statement currency)"))
  );

  let peCurrencyBlocked = false;
  if (hasExplicitPeCurrencyGap) {
    peCurrencyBlocked = true;
    const gap = existingGaps.find((g) => g.startsWith("peRatio ("));
    if (gap) calculationGaps.push(gap);
  } else if (!marketCurrency || !firstPeriodCurrency) {
    peCurrencyBlocked = true;
    calculationGaps.push("peRatio (missing market or statement currency)");
  } else if (marketCurrency !== firstPeriodCurrency) {
    peCurrencyBlocked = true;
    calculationGaps.push(`peRatio (currency mismatch: ${marketCurrency} vs ${firstPeriodCurrency})`);
  }

  const peUnitCheck = validatePairUnitMetadata(
    "peRatio",
    marketFieldMeta?.price,
    currentFieldMeta?.eps,
    "CURRENCY_PER_SHARE",
    "CURRENCY_PER_SHARE"
  );
  if (!peUnitCheck.valid && !peCurrencyBlocked && peUnitCheck.reason) {
    calculationGaps.push(peUnitCheck.reason);
  }

  let peRatio;
  if (!isFiniteNumber(price) || price <= 0 || !isFiniteNumber(eps) || eps <= 0 || peCurrencyBlocked || !peUnitCheck.valid) {
    peRatio = null;
  } else {
    peRatio = safeDivide(price, eps);
  }

  const bankingCurrentMetrics = computeVerifiedBankingMetrics({
    isBankIssuer,
    netInterestIncome: financials?.netInterestIncome ?? null,
    nonInterestIncomeBank: financials?.nonInterestIncomeBank ?? null,
    fieldMetadata: currentFieldMeta,
    period: latestPeriod,
    fallbackPeriodType: financialData?.periods?.periodType ?? null,
    gaps: calculationGaps
  });

  const current = isBankIssuer
    ? {
        netProfitMargin: suppressForBank("netProfitMargin", calculationGaps),
        grossProfitMargin: suppressForBank("grossProfitMargin", calculationGaps),
        operatingProfitMargin: suppressForBank("operatingProfitMargin", calculationGaps),
        returnOnAssets,
        roeEndingEquity,
        liabilityToAssetRatio,
        debtToEquityRatio: suppressForBank("debtToEquityRatio", calculationGaps),
        currentRatio: suppressForBank("currentRatio", calculationGaps),
        workingCapital: suppressForBank("workingCapital", calculationGaps),
        peRatio,
        ...bankingCurrentMetrics
      }
    : {
        netProfitMargin,
        grossProfitMargin,
        operatingProfitMargin,
        returnOnAssets,
        roeEndingEquity,
        liabilityToAssetRatio,
        debtToEquityRatio,
        currentRatio,
        workingCapital,
        peRatio
      };

  // Sort periods by fiscalDate descending (newest first) without mutating original
  const sortedPeriods = [...annualPeriods].sort((a, b) => {
    const dateA = a.fiscalDate ?? "";
    const dateB = b.fiscalDate ?? "";
    return dateB.localeCompare(dateA);
  });
  const selectedBalancePicks = selectAllBalPeriodsNewestFirst(balanceSheetAnnualPeriods);
  const balPickByDate = new Map(selectedBalancePicks.map((pick) => [pick.fiscalDate, pick]));
  const incBalByDate = new Map();
  for (const period of sortedPeriods) {
    if (period?.fiscalDate && !incBalByDate.has(period.fiscalDate)) {
      incBalByDate.set(period.fiscalDate, period);
    }
  }

  // Unified annual timeline: union of compatible annualPeriods and eligible/conflicted BAL dates.
  const unifiedDates = [...new Set([
    ...sortedPeriods.map((p) => p?.fiscalDate).filter(Boolean),
    ...selectedBalancePicks.map((p) => p.fiscalDate)
  ])].sort((a, b) => b.localeCompare(a));

  const annualSourcePeriods =
    unifiedDates.length > 0
      ? unifiedDates.map((date) => {
          const incBal = incBalByDate.get(date);
          if (incBal) return { period: incBal, hasIncBal: true };
          const balPick = balPickByDate.get(date);
          const balRecord = balPick.record;
          return {
            hasIncBal: false,
            period: {
              fiscalDate: date,
              periodType: "Annual",
              currency: balRecord.currency ?? null,
              reportingBasis: balPick.reportingBasis,
              alignmentVerificationStatus: "UNVERIFIED",
              consolidated: null,
              ...(balPick.conflict ? { balConflict: true, balConflictReason: balPick.conflictReason } : {}),
              balanceSheet: balRecord.balanceSheet ?? null,
              fieldMetadata: balRecord.fieldMetadata ?? {}
            }
          };
        })
      : sortedPeriods.map((period) => ({ period, hasIncBal: true }));

  const annual = annualSourcePeriods.map(({ period, hasIncBal }, index) => {
    const incIndex = hasIncBal ? sortedPeriods.indexOf(period) : -1;
    const previous = incIndex >= 0 && incIndex + 1 < sortedPeriods.length ? sortedPeriods[incIndex + 1] : null;
    const balPick = period?.fiscalDate ? balPickByDate.get(period.fiscalDate) : null;
    const balancePeriod = balPick
      ? {
          ...balPick.record,
          reportingBasis: balPick.reportingBasis,
          ...(balPick.conflict ? { balConflict: true, balConflictReason: balPick.conflictReason } : {})
        }
      : period;
    return periodMetrics(period, previous, {
      calculationGaps,
      gapPrefix: `annual[${index}]`,
      isBankIssuer,
      balancePeriod
    });
  });

  const historicalDataStatus =
    annualPeriods.length >= 2 ? "MULTI_PERIOD" : annualPeriods.length === 1 ? "SINGLE_PERIOD_ONLY" : "UNAVAILABLE";

  const currentWcReportingBasis = resolveWorkingCapitalReportingBasis(latestBalancePeriod);
  const metricMetadata = {
    current: {
      currentRatio: { reportingBasis: currentWcReportingBasis },
      workingCapital: { reportingBasis: currentWcReportingBasis }
    },
    annual: annualSourcePeriods.map(({ period }) => {
      const balPick = period?.fiscalDate ? balPickByDate.get(period.fiscalDate) : null;
      const balancePeriod = balPick?.record ?? period;
      const basis = balPick?.reportingBasis ?? resolveWorkingCapitalReportingBasis(balancePeriod);
      return {
        fiscalDate: period?.fiscalDate ?? null,
        currentRatio: { reportingBasis: basis },
        workingCapital: { reportingBasis: basis }
      };
    })
  };

  return {
    ...current,
    current,
    annual,
    metricMetadata,
    historicalDataStatus,
    calculationGaps
  };
};
