import { amount, metrics, rows, usable, verified } from "./financialPresentation.js";

// These are provenance requirements only. Never recompute the backend ratios.
const inputs = {
  netProfitMargin: ["netIncome", "revenue"],
  grossProfitMargin: ["grossProfit", "revenue"],
  operatingProfitMargin: ["operatingIncome", "revenue"],
  returnOnAssets: ["netIncome", "totalAssets"],
  roeEndingEquity: ["netIncome", "totalShareholderEquity"],
  liabilityToAssetRatio: ["totalLiabilities", "totalAssets"],
  debtToEquityRatio: ["totalDebt", "totalShareholderEquity"],
  niiShare: ["netInterestIncome", "nonInterestIncomeBank"],
  nonInterestIncomeShare: ["netInterestIncome", "nonInterestIncomeBank"]
};

const fields = [
  ...Object.entries(rows).flatMap(([statement, list]) =>
    list.map(([key, label, sector]) => ({ key, label, sector, statement }))),
  ...metrics.map(([key, label, unit, sector]) => ({ key, label, unit, sector }))
];

export function chartFields(issuer) {
  if (!["CORPORATE", "BANK"].includes(issuer)) return [];
  return fields.filter(field => !field.sector || field.sector === issuer);
}

function authorized({ ticker, resolution, financialData: data }) {
  const meta = data?.metadata;
  const coverage = meta?.completeness;
  return Boolean(typeof ticker === "string" && ticker.trim() && data?.company && resolution?.providerVerified === true &&
    (!resolution.providerSource || resolution.providerSource === meta?.source) &&
    ["DIRECTORY_VERIFIED", "PROVIDER_VERIFIED"].includes(resolution.verificationStatus) &&
    [coverage?.status, resolution.financialDataStatus].every(s => ["COMPLETE", "PARTIAL"].includes(s)) &&
    coverage.complete === true && meta.source === "IndianAPI" &&
    meta.providerIdentity?.provider === meta.source && verified(data) &&
    [resolution.ticker, data.company.ticker, meta.providerIdentity.ticker].every(t => t === ticker) &&
    (!data.company.providerSymbol || data.company.providerSymbol === ticker) &&
    (!data.company.currency || data.company.currency === "INR"));
}

function validDate(date) {
  return typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
}

function fullYear(statement) {
  const { fiscalDate, financialYear, reportingPeriodStart: start, reportingPeriodEnd: end } = statement;
  if (!validDate(start) || end !== fiscalDate || financialYear !== Number(end.slice(0, 4))) return false;
  const next = new Date(start);
  next.setUTCFullYear(next.getUTCFullYear() + 1);
  return next.getTime() === Date.parse(end) + 86400000;
}

function validAmount(p, key) {
  const meta = p.fieldMetadata?.[key];
  const policy = key === "eps" ? "INDIANAPI_STOCK_INR_PER_SHARE_POLICY" : "INDIANAPI_STOCK_INR_CRORES_POLICY";
  return p.currency === "INR" && amount(p, key) !== null &&
    meta.scale === "FULL" && meta.scaleVerification === "POLICY_VERIFIED" &&
    meta.currencySource === "EXCHANGE_POLICY" && meta.scaleSource === policy;
}

function validStatement(p, key) {
  const s = p[key];
  if (!usable(p, key) || (s.usable != null && s.usable !== true) ||
      (s.financialYear != null && s.financialYear !== Number(p.fiscalDate.slice(0, 4))) ||
      (s.reportingPeriodEnd != null && s.reportingPeriodEnd !== p.fiscalDate) ||
      (s.reportingPeriodStart != null && (!validDate(s.reportingPeriodStart) || s.reportingPeriodStart > p.fiscalDate))) return false;
  const basis = p.reportingBasis;
  if (basis === "UNKNOWN") return key !== "cashFlowStatement" && p.consolidated == null && s.consolidated == null;
  return ["CONSOLIDATED", "STANDALONE"].includes(basis) &&
    p.consolidated === (basis === "CONSOLIDATED") && s.consolidated === p.consolidated;
}

function unique(records, date) {
  const matches = records.filter(p => p?.fiscalDate === date);
  return matches.length === 1 ? matches[0] : null;
}

function observe(p, field, annual, balances) {
  const date = p?.fiscalDate;
  if (!validDate(date) || p.periodType !== "Annual" || p.balConflict) return null;
  const keys = field.unit ? inputs[field.key] : [field.key];
  const usesBalance = keys.some(k => rows.balanceSheet.some(([name]) => k === name));
  const independent = field.statement === "balanceSheet" && balances !== undefined;
  if ((!independent || p.alignmentVerificationStatus != null) &&
      !["VERIFIED", "UNVERIFIED"].includes(p.alignmentVerificationStatus)) return null;
  const statements = independent ? ["balanceSheet"] : ["incomeStatement", "balanceSheet"];
  if (field.statement === "cashFlowStatement") statements.push(field.statement);
  if (!statements.every(k => validStatement(p, k)) || !keys.every(k => validAmount(p, k))) return null;

  // Non-working-capital metrics use the paired snapshot. An independent conflict
  // vetoes a balance input, but never supplies a replacement value.
  if (field.unit && usesBalance && balances !== undefined) {
    const match = unique(balances, date);
    if (!match || !validStatement(match, "balanceSheet") || match.reportingBasis !== p.reportingBasis ||
        !keys.filter(k => rows.balanceSheet.some(([name]) => k === name))
          .every(k => validAmount(match, k) && match[k] === p[k])) return null;
  }
  const source = field.unit ? unique(annual, date) : p;
  const value = source?.[field.key];
  if (source?.periodType !== "Annual" || !Number.isFinite(value) ||
      (source.reportingBasis != null && source.reportingBasis !== p.reportingBasis) ||
      source.balConflict || source.alignmentVerificationStatus === "INCOMPATIBLE") return null;
  if (field.statement === "cashFlowStatement" && p.cashFlowStatement.reportingPeriodStart &&
      p.incomeStatement.reportingPeriodStart &&
      p.cashFlowStatement.reportingPeriodStart !== p.incomeStatement.reportingPeriodStart) return null;
  const comparable = p.reportingBasis !== "UNKNOWN" &&
    (independent || p.alignmentVerificationStatus === "VERIFIED") &&
    statements.every(k => fullYear(p[k]));
  return { date, basis: p.reportingBasis, value, comparable,
    display: field.unit ? null : amount(p, field.key) };
}

function unavailable(reason) {
  return { mode: "UNAVAILABLE", points: [], reason };
}

export function chartSeries(report, key) {
  if (!authorized(report)) return unavailable("The issuer, source or financial coverage could not be verified for this explorer.");
  const { company, financials } = report.financialData;
  const field = chartFields(company.issuerType).find(f => f.key === key);
  if (!field) return unavailable("This measure is outside the issuer’s financial coverage.");
  const balances = financials?.balanceSheetAnnualPeriods;
  const annual = report.financialMetrics?.annual;
  const periods = field.statement === "balanceSheet" && balances !== undefined ? balances : financials?.annualPeriods;
  if (!Array.isArray(periods) || !periods.length || periods.length > 5 ||
      (balances !== undefined && (!Array.isArray(balances) || balances.length > 5)) ||
      (field.unit && (!Array.isArray(annual) || annual.length > 10))) return unavailable("The report lacks a usable annual timeline for this measure.");

  const points = periods.map(p => unique(periods, p?.fiscalDate) && observe(p, field, annual, balances))
    .filter(Boolean).sort((a, b) => a.date.localeCompare(b.date));
  if (!points.length) {
    if (field.statement === "cashFlowStatement" && !periods.some(p => p?.cashFlowStatement?.usable === true))
      return unavailable("The report contains no annual cash flow statement marked usable.");
    if (periods.every(p => p?.balConflict))
      return unavailable("The balance sheet records conflict for all available periods.");
    const source = field.unit ? annual : periods;
    if (!source.some(p => Number.isFinite(p?.[key])))
      return unavailable("The report supplies no numeric annual value for this measure.");
    return unavailable("No annual value passed all date, statement and unit checks.");
  }
  const omitted = points.length !== periods.length;
  const coverage = report.financialData.metadata.completeness;
  const independent = field.statement === "balanceSheet" && balances !== undefined;
  const conflict = !independent && (
    (coverage.reportingBasis != null && coverage.reportingBasis !== periods[0]?.reportingBasis) ||
    (coverage.selectedFiscalDate != null && coverage.selectedFiscalDate !== periods[0]?.fiscalDate) ||
    (coverage.alignmentVerificationStatus != null && coverage.alignmentVerificationStatus !== "VERIFIED") ||
    (coverage.consolidationCompatibility != null && coverage.consolidationCompatibility !== "VERIFIED_COMPATIBLE")
  );
  let reason = "";
  // IndianAPI can choose different underlying EPS and revenue definitions.
  if (points.some(p => p.basis === "UNKNOWN")) reason = "The reporting basis is unknown.";
  else if (points.some(p => p.basis !== points[0].basis)) reason = "The reporting bases differ.";
  else if (conflict || omitted || (field.unit && annual.some(m => m?.[key] != null && !unique(periods, m.fiscalDate))))
    reason = "Some periods are missing or have conflicting evidence.";
  else if (points.length < 2) reason = "Only one verified observation is available.";
  else if (["eps", "revenue"].includes(key) || inputs[key]?.includes("revenue"))
    reason = "The provider does not establish a consistent definition across years.";
  else if (points.some((p, i) => !p.comparable || (i && (
    p.date.slice(4) !== points[i - 1].date.slice(4) ||
    Number(p.date.slice(0, 4)) !== Number(points[i - 1].date.slice(0, 4)) + 1))))
    reason = "Consecutive annual periods of comparable duration could not be verified.";
  return { mode: reason ? "DISCRETE_ONLY" : "COMPARABLE", reason, points, omitted };
}
