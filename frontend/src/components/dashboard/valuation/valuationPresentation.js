import { basisLabel, formatMetric, verified } from "../financial/financialPresentation.js";

const methods = {
  PE_RELATIVE: "Price to earnings",
  PB_RELATIVE: "Price to book",
  EV_EBITDA_RELATIVE: "Enterprise value to EBITDA",
  HISTORICAL_COMPARISON: "Historical multiples",
  ANALYST_TARGET_COMPARISON: "Analyst targets",
  DISCOUNTED_CASH_FLOW: "Discounted cash flow",
  BANK_VALUATION: "Bank valuation"
};

const statusLabels = {
  PARTIAL: "Partial evidence",
  UNAVAILABLE: "Unavailable",
  NOT_APPLICABLE: "Not applicable"
};

const prerequisites = {
  VERIFIED_PRIMARY_IDENTITY: "verified issuer identity",
  ELIGIBLE_ANNUAL_EPS_PERIOD: "an eligible annual earnings period",
  POSITIVE_MARKET_PRICE: "a positive market price",
  POSITIVE_ANNUAL_EPS: "positive annual earnings per share",
  ELIGIBLE_PE_METRIC: "an eligible P/E multiple",
  COMPATIBLE_RELATIVE_BENCHMARK: "a compatible comparison benchmark",
  VERIFIED_COMMON_BOOK_VALUE_PER_SHARE: "verified book value per common share",
  VERIFIED_ENTERPRISE_VALUE: "verified enterprise value",
  VERIFIED_POSITIVE_EBITDA: "verified positive EBITDA",
  BANK_SPECIFIC_VALUATION_DEFINITION: "a bank-specific valuation definition",
  COMPARABLE_HISTORICAL_MULTIPLE_SERIES: "comparable historical multiples",
  HISTORICAL_BENCHMARK_POLICY: "a historical benchmark policy",
  ELIGIBLE_TARGET_PRICE_AND_CURRENCY: "an eligible target price and currency",
  COMPATIBLE_CURRENT_PRICE_AND_DATES: "a compatible current price and observation dates",
  ELIGIBLE_FCFF_OR_FCFE: "eligible free cash flow to the firm or to equity",
  SUPPORTED_DISCOUNT_RATE: "a supported discount rate",
  SUPPORTED_GROWTH_AND_TERMINAL_ASSUMPTIONS: "supported growth and terminal assumptions",
  COMPATIBLE_NET_DEBT_AND_SHARES: "compatible net debt and share counts",
  BANK_SPECIFIC_CASH_FLOW_VALUATION_DEFINITION: "a bank-specific cash flow definition",
  BANK_ISSUER: "a bank issuer",
  VERIFIED_BANK_VALUATION_INPUTS: "verified bank valuation inputs",
  COMPATIBLE_BANK_BENCHMARK: "a compatible banking benchmark"
};

const limitations = {
  NO_RELATIVE_CLASSIFICATION_WITHOUT_BENCHMARK: "A relative classification requires a benchmark.",
  EPS_IS_LATEST_ANNUAL_NOT_VERIFIED_TTM_OR_FORWARD: "EPS covers the latest annual period. Trailing twelve-month and forward earnings are unverified.",
  PRICE_OBSERVATION_TIME_MAY_BE_UNKNOWN: "The price observation time may be unknown.",
  SUPPLEMENTARY_OBSERVATION_UNVERIFIED: "Supplementary figures are unverified.",
  SUPPLEMENTARY_OBSERVATIONS_UNVERIFIED: "Supplementary figures are unverified.",
  NO_UNDERVALUATION_CLASSIFICATION: "No undervaluation conclusion is available.",
  CONVENTIONAL_EV_EBITDA_NOT_APPLICABLE_TO_BANKS: "Conventional EV/EBITDA does not apply to banks.",
  NO_HISTORICAL_BENCHMARKS_IN_CURRENT_INPUTS: "This report contains no historical valuation benchmark.",
  ANALYST_ESTIMATES_ARE_NOT_INTRINSIC_FAIR_VALUE: "Analyst estimates do not establish intrinsic fair value.",
  REPORTED_FCF_IS_NOT_AUTOMATICALLY_FCFF_OR_FCFE: "Reported free cash flow alone does not establish cash flow to the firm or to equity.",
  CONVENTIONAL_CORPORATE_DCF_NOT_AUTOMATICALLY_APPLICABLE_TO_BANKS: "The corporate cash flow model cannot be assumed to apply to a bank.",
  NO_SUPPORTED_BANK_VALUATION_MODEL: "No supported bank valuation model is available."
};

const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 20 });
function priceLabel(value) {
  return value < 1e-20 ? String(value) : money.format(value);
}
const list = new Intl.ListFormat("en");
const positive = value => Number.isFinite(value) && value > 0;
const validDay = day => typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
  Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;

function perShare(meta) {
  return meta?.currency === "INR" && meta.unit === "CURRENCY_PER_SHARE" && meta.scale === "FULL" &&
    ["POLICY_VERIFIED", "VERIFIED"].includes(meta.scaleVerification);
}

function priceTime(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value ? value.replace("T", " ").replace(/(\.000)?Z$/, " UTC") : "Time unavailable";
}

// Resolve only the controller's fixed P/E reference. Never traverse a supplied path.
function observation(report, method) {
  const { financialData: data, ticker, resolution } = report;
  const { financials, market, metadata, company } = data;
  const annual = financials.annualPeriods[0];
  const income = annual.incomeStatement;
  const identity = metadata.providerIdentity;
  const pe = report.financialMetrics?.current?.peRatio;
  if (method.source !== "INDIANAPI" || method.resultRef !== "financialMetrics.current.peRatio" ||
      method.periodDefinition !== "LATEST_ANNUAL_EPS" || !validDay(method.periodEnd) ||
      method.periodEnd !== annual.fiscalDate || annual.periodType !== "Annual" ||
      !Array.isArray(method.inputReferences) || method.inputReferences.length !== 2 ||
      !method.inputReferences.includes("financialData.market.price") ||
      !method.inputReferences.includes("financialData.financials.annualPeriods[0].eps") ||
      method.missingPrerequisites.length !== 1 || method.missingPrerequisites[0] !== "COMPATIBLE_RELATIVE_BENCHMARK" ||
      !verified(data) || metadata.source !== "IndianAPI" || identity.provider !== metadata.source ||
      identity.ticker !== ticker || company.ticker !== ticker || resolution.ticker !== ticker || !resolution.providerVerified ||
      annual.alignmentVerificationStatus === "INCOMPATIBLE" ||
      (income && (income.fiscalDate !== annual.fiscalDate || income.usable === false ||
        (income.periodType && income.periodType !== "Annual"))) ||
      !positive(pe) || !positive(market.price) || !positive(annual.eps) || annual.eps !== financials.eps ||
      market.currency !== "INR" || annual.currency !== "INR" ||
      !perShare(market.fieldMetadata?.price) || !perShare(annual.fieldMetadata?.eps) ||
      !perShare(financials.fieldMetadata?.eps ?? annual.fieldMetadata.eps)) return null;

  return {
    multiple: formatMetric(pe, "multiple"),
    price: priceLabel(market.price),
    timestamp: priceTime(market.priceTimestamp),
    eps: priceLabel(annual.eps),
    end: method.periodEnd,
    basis: basisLabel(annual.reportingBasis)
  };
}

function knownCodes(values, labels) {
  return Array.isArray(values) && values.length > 0 && values.length <= 6 &&
    values.every(code => typeof code === "string" && Object.hasOwn(labels, code));
}

function methodView(item, bank) {
  if (!item || typeof item.method !== "string" || !Object.hasOwn(methods, item.method) ||
      item.classification !== null || item.benchmark !== null ||
      !Array.isArray(item.assumptions) || item.assumptions.length !== 0 ||
      !knownCodes(item.missingPrerequisites, prerequisites) || !knownCodes(item.limitations, limitations)) return null;
  const excluded = bank ? ["EV_EBITDA_RELATIVE", "DISCOUNTED_CASH_FLOW"] : ["BANK_VALUATION"];
  const partial = item.method === "PE_RELATIVE" && item.status === "PARTIAL";
  if (!partial && (item.status !== (excluded.includes(item.method) ? "NOT_APPLICABLE" : "UNAVAILABLE") ||
      item.resultRef !== null || item.source !== "NONE")) return null;
  return {
    title: methods[item.method],
    status: statusLabels[item.status],
    needs: list.format(item.missingPrerequisites.map(code => prerequisites[code])),
    limits: item.limitations.map(code => limitations[code]).join(" ")
  };
}

export function valuationPresentation(report) {
  const assessment = report.valuationAssessment;
  if (assessment == null) return { notice: "This report does not include a valuation assessment." };
  const invalid = { notice: "The valuation evidence could not be verified for this report." };
  const entries = assessment.methods;
  if (assessment.classification !== null || !Array.isArray(entries) || entries.length !== 7 ||
      new Set(entries.map(item => item?.method)).size !== 7) return invalid;
  const bank = report.financialData.company.issuerType === "BANK";
  const rows = entries.map(item => methodView(item, bank));
  if (rows.some(row => !row)) return invalid;
  const pe = entries.find(item => item.method === "PE_RELATIVE");
  const metric = pe.status === "PARTIAL" ? observation(report, pe) : null;
  if (pe.status === "PARTIAL" && !metric) return invalid;
  return { rows, metric };
}
