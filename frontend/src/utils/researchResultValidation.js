import { hasCompleteFinancialData } from "./financialDataValidation.js";

const CURRENT_METRIC_FIELDS = ["netProfitMargin", "returnOnAssets", "liabilityToAssetRatio", "peRatio"];
const ANNUAL_METRIC_FIELDS = ["netProfitMargin", "returnOnAssets", "liabilityToAssetRatio"];
const NARRATIVE_FIELDS = ["company", "ticker", "industry", "overview", "investmentThesis", "bullCase", "bearCase", "reasoning"];
const REQUIRED_ARRAYS = ["strengths", "risks", "keyCatalysts", "keyConcerns"];
const ASSESSMENT_FIELDS = ["businessQuality", "competitiveAdvantage", "financialHealth"];

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === "string" && value.trim().length > 0;
const isFiniteOrNull = (value) => value === null || (typeof value === "number" && Number.isFinite(value));
const isNonEmptyStringList = (value) => Array.isArray(value) && value.length > 0 && value.every(isNonEmptyString);

// This result contains only a fixed rule identifier, never any report content.
export const validateResearchResult = (value) => {
  if (!isObject(value)) return { valid: false, rule: "REPORT_STRUCTURE" };
  if (!NARRATIVE_FIELDS.every((field) => isNonEmptyString(value[field]))) return { valid: false, rule: "NARRATIVE_FIELDS" };
  if (!REQUIRED_ARRAYS.every((field) => isNonEmptyStringList(value[field]))) return { valid: false, rule: "REQUIRED_ARRAYS" };
  if (!isObject(value.fundamentalAssessment) || !ASSESSMENT_FIELDS.every((field) => isNonEmptyString(value.fundamentalAssessment[field]))) return { valid: false, rule: "FUNDAMENTAL_ASSESSMENT" };
  if (value.recommendation !== null && !["Invest", "Hold", "Avoid"].includes(value.recommendation)) return { valid: false, rule: "RECOMMENDATION" };
  if (value.confidence !== null && (!Number.isInteger(value.confidence) || value.confidence < 0 || value.confidence > 100)) return { valid: false, rule: "CONFIDENCE" };

  const resolution = value.resolution;
  if (!isObject(resolution) || !isNonEmptyString(resolution.ticker) || resolution.ticker !== value.ticker ||
      !isNonEmptyString(resolution.verificationStatus) || resolution.providerVerified !== true ||
      (resolution.financialDataStatus !== "COMPLETE" && resolution.financialDataStatus !== "PARTIAL")) {
    return { valid: false, rule: "RESOLUTION_IDENTITY" };
  }
  if (!hasCompleteFinancialData(value.financialData, value.ticker)) {
    const completeness = value.financialData?.metadata?.completeness;
    const identity = value.financialData?.metadata?.providerIdentity;
    return { valid: false, rule: identity?.verified !== true || completeness?.complete !== true ||
      (completeness?.status !== "COMPLETE" && completeness?.status !== "PARTIAL")
      ? "FINANCIAL_COMPLETENESS" : "FINANCIAL_DATA_SHAPE" };
  }

  const metrics = value.financialMetrics;
  if (!isObject(metrics) || !isObject(metrics.current) ||
      !CURRENT_METRIC_FIELDS.every((field) => isFiniteOrNull(metrics.current[field]))) {
    return { valid: false, rule: "CURRENT_METRIC_SHAPE" };
  }
  if (!Array.isArray(metrics.annual) || metrics.annual.length === 0 || !metrics.annual.every((period) =>
    isObject(period) && isNonEmptyString(period.fiscalDate) &&
    ANNUAL_METRIC_FIELDS.every((field) => isFiniteOrNull(period[field])))) {
    return { valid: false, rule: "ANNUAL_METRIC_SHAPE" };
  }
  return { valid: true, rule: null };
};

export const isResearchResult = (value) => validateResearchResult(value).valid;
