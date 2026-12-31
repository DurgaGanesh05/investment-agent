/**
 * Research Integrity – Canonical Financial-Number Normalization & Matching
 * (B4.3.2.1)
 *
 * Pure, deterministic utility.  No HTTP, no filesystem, no environment access,
 * no LangGraph, no Groq calls, no company-specific hardcoding.
 *
 * Public API:
 *   buildVerifiedFacts(financialData, financialMetrics)  → VerifiedFact[]
 *   normalizeFinancialString(text)                       → number | null
 *   matchesVerifiedValue(candidate, canonicalValue, factType) → boolean
 *   isNonFinancialNumber(text)                           → boolean
 *   extractFinancialCandidates(text)                     → ExtractedCandidate[]
 *   validateFinancialCandidates(candidatesOrText, facts) → FinancialValidationResult
 */

import { FieldUnitMetadataSchema } from "../schemas/normalizedFinancialSchemas.js";
import {
  isBalRecordEligible,
  resolveBalReportingBasis,
  selectBestBalRecordForDate,
  selectNewestBalPeriod
} from "../services/financial/balPeriodSelector.js";

// ---------------------------------------------------------------------------
// Fact-type definitions
// ---------------------------------------------------------------------------

/**
 * Maps field names to their fact-type categories.
 * Fact types determine format compatibility and tolerance during matching.
 */
const FACT_TYPE_MAP = {
  // currency – large-magnitude dollar values
  marketCap: "currency",
  revenue: "currency",
  grossProfit: "currency",
  operatingIncome: "currency",
  interestIncomeBank: "currency",
  nonInterestIncomeBank: "currency",
  totalInterestExpense: "currency",
  netInterestIncome: "currency",
  netInterestIncAfterLoanLossProv: "currency",
  loanLossProvision: "currency",
  nonInterestExpenseBank: "currency",
  bankingOperatingIncome: "currency",
  netIncome: "currency",
  totalAssets: "currency",
  totalLiabilities: "currency",
  totalShareholderEquity: "currency",
  cashAndEquivalents: "currency",
  totalDebt: "currency",
  operatingCashFlow: "currency",
  capitalExpenditures: "currency",
  freeCashFlow: "currency",
  workingCapital: "currency",
  // perShare – small-magnitude dollar values
  price: "perShare",
  eps: "perShare",
  // shares – share counts
  dilutedShares: "shares",
  // ratio – decimal proportions (0–1 range, or percentage form)
  netProfitMargin: "ratio",
  returnOnAssets: "ratio",
  liabilityToAssetRatio: "ratio",
  cashToLiabilityRatio: "ratio",
  debtToEquityRatio: "ratio",
  operatingCashFlowToNetIncome: "ratio",
  freeCashFlowToNetIncome: "ratio",
  currentRatio: "ratio",
  niiShare: "ratio",
  nonInterestIncomeShare: "ratio",
  // percentage – already scaled ×100 (e.g. 60 means 60%)
  grossProfitMargin: "percentage",
  operatingProfitMargin: "percentage",
  roeEndingEquity: "percentage",
  operatingCashFlowMargin: "percentage",
  revenueGrowth: "ratio",
  netIncomeGrowth: "ratio",
  epsGrowth: "ratio",
  cashGrowth: "ratio",
  liabilityGrowth: "ratio",
  netProfitMarginChange: "ratio",
  returnOnAssetsChange: "ratio",
  liabilityToAssetRatioChange: "ratio",
  cashToLiabilityRatioChange: "ratio",
  // multiple – valuation multiples
  peRatio: "multiple",
};

const VALID_FACT_TYPES = new Set(["currency", "perShare", "shares", "ratio", "percentage", "multiple"]);

/**
 * Checks whether candidate text notation is semantically compatible with the factType.
 *
 * Rules:
 *  - "percentage" (%) notation: only valid for "ratio"
 *  - "multiplier" (x/×) notation: only valid for "multiple" and "ratio"
 *  - "scaled" (billion/million/trillion etc.) notation: only valid for "currency"
 *  - "dollar" ($) notation: only valid for "currency" and "perShare"
 */
const isFormatCompatibleWithFactType = (text, factType) => {
  if (typeof text !== "string") return true;
  let s = text.trim();
  if (!s) return false;

  const isDollar = s.startsWith("$");
  if (isDollar) s = s.slice(1).trim();

  const isUsd = /^USD\s+/i.test(s);
  if (isUsd) s = s.replace(/^USD\s+/i, "").trim();

  s = s.replace(/,/g, "");

  const isPct = s.endsWith("%") || /percentage\s+points?$/i.test(s);
  const isMult = /[x×]$/i.test(s);
  const isScaled = /^([+-]?\d+(?:\.\d+)?)\s*(trillion|tn|t|billion|bn|b|million|mil|mn|m)$/i.test(s);

  if (isPct) {
    return factType === "ratio" || factType === "percentage";
  }

  if (isMult) {
    return factType === "multiple" || factType === "ratio";
  }

  if (isScaled) {
    return factType === "currency" || (factType === "shares" && !isDollar && !isUsd);
  }

  if (isDollar || isUsd) {
    return factType === "currency" || factType === "perShare";
  }

  // Plain numeric string (no currency $, USD prefix, scale suffix, %, or multiplier x)
  return true;
};

// ---------------------------------------------------------------------------
// Non-financial number detection
// ---------------------------------------------------------------------------

/**
 * Patterns that identify contextual / non-financial numbers which should NOT
 * be treated as unsupported financial claims.
 */
const YEAR_PATTERN = /^(?:FY\s*)?(?:19|20)\d{2}(?:[–\-\/](?:(?:19|20)?\d{2}))?$/i;

/**
 * Returns true when `text` looks like a non-financial contextual number
 * (e.g. fiscal-year labels) that must NOT be validated against verified facts.
 */
export const isNonFinancialNumber = (text) => {
  if (typeof text !== "string") return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  return YEAR_PATTERN.test(trimmed);
};

// ---------------------------------------------------------------------------
// Normalization helpers (pure)
// ---------------------------------------------------------------------------

const SCALE_SUFFIXES = {
  t: 1e12,
  tn: 1e12,
  trillion: 1e12,
  b: 1e9,
  bn: 1e9,
  billion: 1e9,
  m: 1e6,
  mn: 1e6,
  mil: 1e6,
  million: 1e6,
};

/**
 * Attempts to parse a human-readable financial string into a canonical number.
 *
 * Recognised formats:
 *   "$416.161 billion"  → 416161000000
 *   "416.161B"          → 416161000000
 *   "$416161000000"     → 416161000000
 *   "416161000000"      → 416161000000
 *   "26.92%"            → 0.2692
 *   "45.36x" / "45.36×" → 45.36
 *   "$7.49"             → 7.49
 *
 * Returns `null` when the string cannot be meaningfully interpreted as a
 * single financial number.
 */
export const normalizeFinancialString = (text) => {
  if (typeof text !== "string") return null;

  let s = text.trim();
  if (!s) return null;

  // Strip leading dollar sign or USD prefix
  if (s.startsWith("$")) {
    s = s.slice(1).trim();
  } else if (/^USD\s+/i.test(s)) {
    s = s.replace(/^USD\s+/i, "").trim();
  }

  // Strip commas used as thousands separators
  s = s.replace(/,/g, "");

  // Percentage → divide by 100
  if (s.endsWith("%") || /percentage\s+points?$/i.test(s)) {
    const numericText = s.endsWith("%") ? s.slice(0, -1) : s.replace(/percentage\s+points?$/i, "");
    const num = Number(numericText.trim());
    return Number.isFinite(num) ? num / 100 : null;
  }

  // Multiplier suffix: "x" or "×"
  if (/[x×]$/i.test(s)) {
    const num = Number(s.slice(0, -1).trim());
    return Number.isFinite(num) ? num : null;
  }

  // Scale suffix: billion, million, trillion (and abbreviations)
  // e.g. "416.161 billion", "416.161B", "3.0T"
  const scaleMatch = s.match(
    /^([+-]?\d+(?:\.\d+)?)\s*(trillion|tn|t|billion|bn|b|million|mil|mn|m)$/i
  );
  if (scaleMatch) {
    const base = Number(scaleMatch[1]);
    const suffix = scaleMatch[2].toLowerCase();
    const multiplier = SCALE_SUFFIXES[suffix];
    if (Number.isFinite(base) && multiplier !== undefined) {
      return base * multiplier;
    }
    return null;
  }

  // Plain number
  const num = Number(s);
  return Number.isFinite(num) ? num : null;
};

// ---------------------------------------------------------------------------
// Tolerance calculation (precision-aware, NOT blanket ±1%)
// ---------------------------------------------------------------------------

/**
 * Computes a controlled tolerance appropriate for matching `candidate` against
 * `canonical` for the given `factType`.
 *
 * Rules:
 *  1. Exact unit conversions (e.g. 416161000000 === $416161000000) must match
 *     exactly (tolerance = 0).
 *  2. Rounded human-readable representations (e.g. "$416.161 billion") use a
 *     tolerance derived from the _displayed precision_ of the candidate.
 *  3. Fact type determines which notation formats are valid and eligible for
 *     tolerance scaling.
 *
 * The approach: if `candidate` was produced by scaling (billion/million/trillion
 * suffix or by percentage), we derive a half-unit-of-last-place tolerance from
 * the original text's decimal places. Otherwise tolerance is zero (exact match).
 *
 * @param {string} originalText  - the raw text that was parsed
 * @param {number} candidate     - the parsed numeric value
 * @param {number} canonical     - the verified canonical value
 * @param {string} factType      - one of "currency", "perShare", "ratio", "multiple"
 * @returns {number} absolute tolerance
 */
const computeTolerance = (originalText, candidate, canonical, factType) => {
  if (typeof originalText !== "string") return 0;

  let s = originalText.trim();
  if (s.startsWith("$")) s = s.slice(1).trim();
  if (/^USD\s+/i.test(s)) s = s.replace(/^USD\s+/i, "").trim();
  s = s.replace(/,/g, "");

  // Percentage form: tolerance comes from displayed decimal places of the percentage
  if (s.endsWith("%") || /percentage\s+points?$/i.test(s)) {
    if (factType !== "ratio" && factType !== "percentage") return 0;
    const pctStr = s.endsWith("%") ? s.slice(0, -1).trim() : s.replace(/percentage\s+points?$/i, "").trim();
    return factType === "percentage" ? halfUnitOfLastPlace(pctStr) : halfUnitOfLastPlace(pctStr) / 100;
  }

  // Multiplier suffix
  if (/[x×]$/i.test(s)) {
    if (factType !== "multiple" && factType !== "ratio") return 0;
    const numStr = s.slice(0, -1).trim();
    return halfUnitOfLastPlace(numStr);
  }

  // Scale suffix
  const scaleMatch = s.match(
    /^([+-]?\d+(?:\.\d+)?)\s*(trillion|tn|t|billion|bn|b|million|mil|mn|m)$/i
  );
  if (scaleMatch) {
    if (factType !== "currency" && factType !== "shares") return 0;
    const baseStr = scaleMatch[1];
    const suffix = scaleMatch[2].toLowerCase();
    const multiplier = SCALE_SUFFIXES[suffix];
    if (multiplier !== undefined) {
      return halfUnitOfLastPlace(baseStr) * multiplier;
    }
  }

  // No scaling involved → exact match required
  return 0;
};

/**
 * Returns half a unit of the last decimal place of the numeric string.
 *
 * Examples:
 *   "416.161"  → 0.0005   (3 decimal places → half of 0.001)
 *   "416"      → 0.5      (0 decimal places → half of 1)
 *   "26.92"    → 0.005
 */
const halfUnitOfLastPlace = (numStr) => {
  const dotIndex = numStr.indexOf(".");
  if (dotIndex === -1) {
    return 0.5;
  }
  const decimals = numStr.length - dotIndex - 1;
  return 0.5 * Math.pow(10, -decimals);
};

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/**
 * Determines whether a candidate value (parsed from LLM prose) matches a
 * canonical verified value for the given fact type.
 *
 * @param {number|string} candidate     - the candidate value (number or raw text)
 * @param {number}        canonicalValue - the verified canonical number
 * @param {string}        factType       - "currency" | "perShare" | "ratio" | "multiple"
 * @returns {boolean}
 */
export const matchesVerifiedValue = (candidate, canonicalValue, factType) => {
  if (canonicalValue === null || canonicalValue === undefined) return false;
  if (!Number.isFinite(canonicalValue)) return false;
  if (!VALID_FACT_TYPES.has(factType)) return false;

  let candidateNum;
  let originalText = null;

  if (typeof candidate === "string") {
    originalText = candidate;
    if (!isFormatCompatibleWithFactType(originalText, factType)) {
      return false;
    }
    candidateNum = normalizeFinancialString(candidate);
    if (
      candidateNum !== null &&
      factType === "percentage" &&
      (originalText.trim().endsWith("%") || /percentage\s+points?$/i.test(originalText.trim()))
    ) {
      candidateNum *= 100;
    }
  } else if (typeof candidate === "number") {
    candidateNum = Number.isFinite(candidate) ? candidate : null;
  } else {
    return false;
  }

  if (candidateNum === null) return false;

  // Special case: both are zero
  if (candidateNum === 0 && canonicalValue === 0) return true;

  const tolerance = originalText !== null
    ? computeTolerance(originalText, candidateNum, canonicalValue, factType)
    : 0;

  return Math.abs(candidateNum - canonicalValue) <= tolerance;
};

// ---------------------------------------------------------------------------
// Verified-facts builder
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} VerifiedFact
 * @property {string} field          - field name (e.g. "revenue", "peRatio")
 * @property {string} factType       - "currency" | "perShare" | "ratio" | "multiple"
 * @property {number} canonicalValue - the verified numeric value
 */

/**
 * Builds a canonical set of verified facts from financialData and
 * financialMetrics.  Only fields with finite numeric values are included.
 *
 * @param {object|null|undefined} financialData    - normalised financial data
 * @param {object|null|undefined} financialMetrics - derived financial metrics
 * @returns {VerifiedFact[]}
 */
const NEW_OPTIONAL_FINANCIAL_FIELDS = new Set([
  "grossProfit",
  "operatingIncome",
  "dilutedShares",
  "totalShareholderEquity",
  "totalDebt",
  "operatingCashFlow",
  "capitalExpenditures",
  "freeCashFlow"
]);

const CASH_FLOW_FINANCIAL_FIELDS = new Set([
  "operatingCashFlow",
  "capitalExpenditures",
  "freeCashFlow"
]);

const isFieldMetadataVerifiedForFact = (fieldMetadata, field, factType) => {
  const meta = fieldMetadata?.[field];
  if (!meta || typeof meta !== "object") {
    return !NEW_OPTIONAL_FINANCIAL_FIELDS.has(field);
  }
  if ((meta.scaleVerification !== "VERIFIED" && meta.scaleVerification !== "POLICY_VERIFIED") || !meta.scale || meta.scale === "UNKNOWN") {
    return false;
  }
  const expectedUnit =
    factType === "shares" ? "SHARES" : factType === "perShare" ? "CURRENCY_PER_SHARE" : "CURRENCY";
  if (meta.unit !== expectedUnit) {
    return false;
  }
  if (expectedUnit !== "SHARES") {
    const hasCurrency = typeof meta.currency === "string" && /^[A-Z]{3}$/.test(meta.currency.trim().toUpperCase());
    if (!hasCurrency || !meta.currencySource || meta.currencySource === "MISSING") {
      return false;
    }
  }
  return true;
};

const isAnnualObservation = (period) => {
  if (period?.periodType !== "Annual" || typeof period.fiscalDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(period.fiscalDate)) return false;
  const date = new Date(period.fiscalDate + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === period.fiscalDate;
};

// Supplied observations and calculation eligibility are distinct. Read the
// normalized rows and already-computed metrics, never infer absence from facts.
export const suppliedObservationAvailable = ({ financialData, financialMetrics, verifiedFacts }, field, scope, year, qualifier) => {
  const financials = financialData?.financials;
  if (!financials) return null;
  const metric = Object.hasOwn(financialMetrics?.current ?? {}, field);
  const balance = ["totalAssets", "totalCurrentAssets", "totalLiabilities", "totalCurrentLiabilities",
    "totalDebt", "cashAndEquivalents", "totalShareholderEquity"].includes(field);
  const current = metric ? financialMetrics.current : financials;
  const annual = metric ? financialMetrics.annual
    : balance ? financials.balanceSheetAnnualPeriods ?? financials.annualPeriods : financials.annualPeriods;
  const cashFlow = CASH_FLOW_FINANCIAL_FIELDS.has(field);

  const present = (row, period) => {
    if (!row || !Object.hasOwn(row, field)) return null;
    if (row[field] === null) return false;
    if (!Number.isFinite(row[field])) return null;
    if (period?.balConflict || period?.alignmentVerificationStatus === "INCOMPATIBLE") return null;
    if (metric) {
      // The calculator already enforced applicability and calculation eligibility.
      // A stronger verification claim needs the corresponding authorized fact.
      if (qualifier !== "verified") return true;
      if (!Array.isArray(verifiedFacts)) return null;
      const facts = verifiedFacts.filter(fact => fact?.field === field &&
        fact.fiscalDate === period?.fiscalDate && fact.periodType === period?.periodType);
      return facts.length === 1 && facts[0].factType === FACT_TYPE_MAP[field] &&
        facts[0].canonicalValue === row[field] ? true : null;
    }
    const statement = cashFlow ? period?.cashFlowStatement : balance ? period?.balanceSheet : period?.incomeStatement;
    if (statement && (statement.fiscalDate !== period.fiscalDate ||
        (statement.periodType && statement.periodType !== "Annual"))) return null;
    if (cashFlow && statement?.usable !== true) return statement?.usable === false ? false : null;
    if (qualifier === "usable") {
      // Only an explicit statement decision establishes usability. Scale
      // verification alone says nothing about eligibility for a calculation.
      return typeof statement?.usable === "boolean" ? statement.usable : null;
    }
    if (qualifier !== "verified") return true;
    const metadata = row.fieldMetadata;
    const meta = metadata?.[field];
    if (!FieldUnitMetadataSchema.safeParse(meta).success || (period?.currency && meta.currency !== period.currency)) return null;
    return isFieldMetadataVerifiedForFact(metadata, field, FACT_TYPE_MAP[field] ?? "currency");
  };

  const observations = [];
  if (!year && scope !== "annual" && scope !== "historical") {
    // Current raw values are from the selected paired snapshot. Never borrow
    // metadata from a different year or from the independent balance timeline.
    const periods = financials.annualPeriods;
    const date = financialData.periods?.fiscalDate;
    const paired = !metric && date && Array.isArray(periods)
      ? periods.filter(row => row?.fiscalDate === date) : [];
    const period = paired[0];
    if (paired.length > 1 || (period && (!isAnnualObservation(period) ||
        (financialData.periods.periodType && financialData.periods.periodType !== "Annual")))) return null;
    if (cashFlow && period && Number.isFinite(current[field]) && current[field] !== period[field]) return null;
    observations.push(present(current, period));
  }
  if (scope !== "current" && Array.isArray(annual)) {
    for (const row of annual) {
      if (!isAnnualObservation(row)) return null;
      if (!year || row.fiscalDate.startsWith(year + "-")) observations.push(present(row, row));
    }
    if (year && observations.length > 1) return null;
  }
  if (observations.includes(true)) return true;
  if (observations.includes(null) || (scope !== "current" && !Array.isArray(annual))) return null;
  return false;
};

// Statement provenance only. A current balance in the paired snapshot and
// a separately selected annual balance sheet need not have the same date.
export const supportsStatementBasis = (data, subject, scope, year, basis, field) => {
  const financials = data.financials;
  const paired = financials?.annualPeriods;
  const balances = scope === "current" ? paired : financials?.balanceSheetAnnualPeriods ?? paired;
  const currentDate = scope === "current" ? data.periods?.fiscalDate : null;
  if (scope === "current" && (!currentDate || data.periods.periodType !== "Annual")) return false;
  const selected = rows => {
    if (!Array.isArray(rows) || !rows.every(isAnnualObservation)) return [];
    const matches = rows.filter(row => (!currentDate || row.fiscalDate === currentDate) &&
      (!year || row.fiscalDate.startsWith(year + "-")));
    if ((year || currentDate) && matches.length !== 1) return [];
    return new Set(matches.map(row => row.fiscalDate)).size === matches.length ? matches : [];
  };
  const supports = (row, key) => {
    const statement = row[key];
    if (!statement || statement.fiscalDate !== row.fiscalDate || row.balConflict ||
        row.alignmentVerificationStatus === "INCOMPATIBLE" || statement.usable === false ||
        (statement.periodType && statement.periodType !== "Annual") ||
        (key === "cashFlowStatement" && statement.usable !== true)) return false;
    if (row.incomeStatement && row.balanceSheet &&
        (row.incomeStatement.fiscalDate !== row.balanceSheet.fiscalDate ||
         row.incomeStatement.consolidated !== row.balanceSheet.consolidated)) return false;
    const actual = key === "balanceSheet" ? resolveBalReportingBasis(row) : row.reportingBasis;
    const consolidated = basis === "CONSOLIDATED";
    return actual === basis && statement.consolidated === consolidated &&
      (row.consolidated == null || row.consolidated === consolidated) &&
      (!field || (Number.isFinite(row[field]) && (!currentDate || row[field] === financials[field])));
  };
  if (subject === "balanceSheet") {
    const rows = selected(balances);
    return rows.length > 0 && rows.every(row => supports(row, subject));
  }
  const rows = selected(paired);
  if (!rows.length) return false;
  if (subject !== "all" && subject !== "common") return rows.every(row => supports(row, subject));
  const independent = selected(balances);
  return independent.length > 0 && independent.every(row => supports(row, "balanceSheet")) &&
    rows.every(row => supports(row, "incomeStatement") && supports(row, "balanceSheet") &&
      (subject !== "all" || !row.cashFlowStatement || supports(row, "cashFlowStatement"))) &&
    (subject !== "common" || (rows.length === independent.length &&
      rows.every(row => independent.some(other => other.fiscalDate === row.fiscalDate))));
};

export const buildVerifiedFacts = (financialData, financialMetrics) => {
  /** @type {VerifiedFact[]} */
  const facts = [];

  const addFact = (field, value, fieldMetadata = null) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return;
    const factType = FACT_TYPE_MAP[field];
    if (!factType) return;
    if (["currency", "perShare", "shares"].includes(factType) && !isFieldMetadataVerifiedForFact(fieldMetadata, field, factType)) {
      return;
    }
    facts.push({ field, factType, canonicalValue: value });
  };

  const addPeriodFact = (field, value, period, fieldMetadata = null) => {
    if (!isAnnualObservation(period)) return;
    if (typeof value !== "number" || !Number.isFinite(value)) return;
    const factType = FACT_TYPE_MAP[field];
    if (!factType) return;
    if (["currency", "perShare", "shares"].includes(factType) && !isFieldMetadataVerifiedForFact(fieldMetadata, field, factType)) {
      return;
    }
    facts.push({ field, factType, canonicalValue: value, fiscalDate: period.fiscalDate, periodType: period.periodType });
  };

  // --- From financialData ---
  if (financialData && typeof financialData === "object") {
    const market = financialData.market;
    if (market && typeof market === "object") {
      if (typeof market.price === "number" && Number.isFinite(market.price) && market.price > 0) {
        addFact("price", market.price, market.fieldMetadata ?? null);
      }
      addFact("marketCap", market.marketCap, market.fieldMetadata ?? null);
    }

    const financials = financialData.financials;
    if (financials && typeof financials === "object") {
      const annualPeriods = Array.isArray(financials.annualPeriods) ? financials.annualPeriods : [];
      const latestPeriod = annualPeriods[0] ?? null;
      const topFieldMeta = financials.fieldMetadata ?? latestPeriod?.fieldMetadata ?? null;
      const topCashFlowUsable = latestPeriod ? latestPeriod.cashFlowStatement?.usable === true : Boolean(topFieldMeta);

      for (const field of [
        "revenue",
        "grossProfit",
        "operatingIncome",
        "interestIncomeBank",
        "nonInterestIncomeBank",
        "totalInterestExpense",
        "netInterestIncome",
        "netInterestIncAfterLoanLossProv",
        "loanLossProvision",
        "nonInterestExpenseBank",
        "netIncome",
        "eps",
        "dilutedShares",
        "totalAssets",
        "totalLiabilities",
        "totalShareholderEquity",
        "cashAndEquivalents",
        "totalDebt"
      ]) {
        addFact(field, financials[field], topFieldMeta);
      }

      if (topCashFlowUsable) {
        for (const field of CASH_FLOW_FINANCIAL_FIELDS) {
          addFact(field, financials[field], topFieldMeta);
        }
      }

      for (const period of annualPeriods) {
        if (!period) continue;
        const periodMeta = period.fieldMetadata ?? null;
        for (const field of [
          "revenue",
          "grossProfit",
          "operatingIncome",
          "interestIncomeBank",
          "nonInterestIncomeBank",
          "totalInterestExpense",
          "netInterestIncome",
          "netInterestIncAfterLoanLossProv",
          "loanLossProvision",
          "nonInterestExpenseBank",
          "netIncome",
          "eps",
          "dilutedShares",
          "totalAssets",
          "totalLiabilities",
          "totalShareholderEquity",
          "cashAndEquivalents",
          "totalDebt"
        ]) {
          addPeriodFact(field, period[field], period, periodMeta);
        }
        if (period.cashFlowStatement?.usable === true) {
          for (const field of CASH_FLOW_FINANCIAL_FIELDS) {
            addPeriodFact(field, period[field], period, periodMeta);
          }
        }
      }
    }
  }

  // --- From financialMetrics ---
  if (financialMetrics && typeof financialMetrics === "object") {
    const isBankIssuer = financialData?.company?.issuerType === "BANK";
    const annualPeriods = Array.isArray(financialData?.financials?.annualPeriods)
      ? financialData.financials.annualPeriods
      : [];
    const balanceSheetAnnualPeriods = Array.isArray(financialData?.financials?.balanceSheetAnnualPeriods)
      ? financialData.financials.balanceSheetAnnualPeriods
      : [];
    const latestAnnualPeriod = annualPeriods[0] ?? null;
    const hasExplicitBalPeriods = balanceSheetAnnualPeriods.length > 0;
    const newestBalSelection = hasExplicitBalPeriods
      ? selectNewestBalPeriod(balanceSheetAnnualPeriods)
      : selectNewestBalPeriod(annualPeriods);
    const latestBalancePeriod = newestBalSelection?.record ?? (hasExplicitBalPeriods ? balanceSheetAnnualPeriods[0] : latestAnnualPeriod);

    const isWorkingCapitalPeriodEligible = (periodData, field, fallbackFieldMeta = null) => {
      if (isBankIssuer) return false;
      if (!financialData || typeof financialData !== "object") return true;
      if (!periodData || typeof periodData !== "object") return false;
      if (periodData.balConflict === true) return false;
      const effectivePeriod =
        !periodData.fieldMetadata && fallbackFieldMeta
          ? { ...periodData, fieldMetadata: fallbackFieldMeta }
          : periodData;
      if (!isBalRecordEligible(effectivePeriod)) return false;
      const assets = effectivePeriod.totalCurrentAssets;
      const liabilities = effectivePeriod.totalCurrentLiabilities;
      if (field === "currentRatio" && (assets < 0 || liabilities <= 0)) {
        return false;
      }
      return true;
    };

    const resolveWcReportingBasis = (periodData, field, fiscalDate = null) => {
      const metaEntry = fiscalDate
        ? (Array.isArray(financialMetrics.metricMetadata?.annual)
            ? financialMetrics.metricMetadata.annual.find((entry) => entry?.fiscalDate === fiscalDate)?.[field]
            : null)
        : financialMetrics.metricMetadata?.current?.[field];
      if (
        metaEntry?.reportingBasis === "CONSOLIDATED" ||
        metaEntry?.reportingBasis === "STANDALONE" ||
        metaEntry?.reportingBasis === "UNKNOWN"
      ) {
        return metaEntry.reportingBasis;
      }
      return resolveBalReportingBasis(periodData);
    };

    const addWorkingCapitalFact = (field, value, periodData, fiscalDate = null, fallbackFieldMeta = null) => {
      if (typeof value !== "number" || !Number.isFinite(value)) return;
      if (!isWorkingCapitalPeriodEligible(periodData, field, fallbackFieldMeta)) return;
      const factType = FACT_TYPE_MAP[field];
      if (!factType) return;
      const reportingBasis = resolveWcReportingBasis(periodData, field, fiscalDate);
      if (fiscalDate) {
        if (!periodData || periodData.periodType !== "Annual") return;
        facts.push({ field, factType, canonicalValue: value, fiscalDate, periodType: "Annual", reportingBasis });
      } else {
        facts.push({ field, factType, canonicalValue: value, reportingBasis });
      }
    };

    const current = financialMetrics.current ?? financialMetrics;
    addFact("netProfitMargin", current.netProfitMargin);
    addFact("grossProfitMargin", current.grossProfitMargin);
    addFact("operatingProfitMargin", current.operatingProfitMargin);
    addFact("returnOnAssets", current.returnOnAssets);
    addFact("roeEndingEquity", current.roeEndingEquity);
    addFact("liabilityToAssetRatio", current.liabilityToAssetRatio);
    addFact("debtToEquityRatio", current.debtToEquityRatio);
    addWorkingCapitalFact("currentRatio", current.currentRatio, latestBalancePeriod, null, financialData?.financials?.fieldMetadata ?? null);
    addWorkingCapitalFact("workingCapital", current.workingCapital, latestBalancePeriod, null, financialData?.financials?.fieldMetadata ?? null);
    addFact("peRatio", current.peRatio);
    addFact("bankingOperatingIncome", current.bankingOperatingIncome);
    addFact("niiShare", current.niiShare);
    addFact("nonInterestIncomeShare", current.nonInterestIncomeShare);
    for (const period of Array.isArray(financialMetrics.annual) ? financialMetrics.annual : []) {
      if (!period) continue;
      for (const field of [
        "netProfitMargin",
        "grossProfitMargin",
        "operatingProfitMargin",
        "returnOnAssets",
        "roeEndingEquity",
        "liabilityToAssetRatio",
        "debtToEquityRatio",
        "bankingOperatingIncome",
        "niiShare",
        "nonInterestIncomeShare"
      ]) {
        addPeriodFact(field, period[field], period);
      }
      const balSelectionForDate = hasExplicitBalPeriods
        ? selectBestBalRecordForDate(balanceSheetAnnualPeriods, period.fiscalDate)
        : selectBestBalRecordForDate(annualPeriods, period.fiscalDate);
      const matchingDataPeriod =
        balSelectionForDate?.record ??
        (!financialData ? period : null);
      addWorkingCapitalFact("currentRatio", period.currentRatio, matchingDataPeriod, period.fiscalDate);
      addWorkingCapitalFact("workingCapital", period.workingCapital, matchingDataPeriod, period.fiscalDate);
    }
  }

  return facts;
};

// ---------------------------------------------------------------------------
// Candidate extraction (B4.3.2.2)
// ---------------------------------------------------------------------------

/**
 * Patterns for extracting financial candidates with explicit notation.
 * Order matters for overlap disambiguation (e.g. dollar_scaled tested before plain dollar).
 */
const CANDIDATE_PATTERNS = [
  {
    inferredNotation: "currency_code_scaled",
    regex: /\bUSD\s+(?:\d+(?:\.\d+)?)\s*(?:trillion|tn|t|billion|bn|b|million|mil|mn|m)\b/gi,
  },
  {
    inferredNotation: "currency_code",
    regex: /\bUSD\s+(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\b/gi,
  },
  {
    inferredNotation: "dollar_scaled",
    regex: /(?:(?:\$\d+(?:\.\d+)?)|(?:\b\d+(?:\.\d+)?))\s*(?:trillion|tn|t|billion|bn|b|million|mil|mn|m)\b/gi,
  },
  {
    inferredNotation: "dollar",
    regex: /\$\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:[eE][+-]?\d+)?|\$\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
  },
  {
    inferredNotation: "percentage",
    regex: /(?:[+-]?\d+(?:\.\d+)?|\b\d+(?:\.\d+)?)\s*(?:%|percentage\s+points?)/gi,
  },
  {
    inferredNotation: "multiplier",
    regex: /\b\d+(?:\.\d+)?\s*[x×](?![a-zA-Z0-9])/gi,
  },
];

/**
 * Extracts conservatively recognizable financial-looking numeric expressions from
 * arbitrary research text.
 *
 * Recognised forms:
 *   - "dollar_scaled": $416.161 billion, $416.161B, $3.47T, 30.74 million, $30.74 million
 *   - "dollar": $7.49, $227.48, $416,161,000,000
 *   - "percentage": 26.92%, 30.69%, 27%, -5.4%
 *   - "multiplier": 30.3711x, 30.37x, 45.36×
 *
 * Ignores: plain small integers, years, year ranges, quarter/section labels, plain decimals.
 *
 * @param {string|null|undefined} text
 * @returns {Array<{ rawText: string, normalizedValue: number, inferredNotation: string, startIndex: number, endIndex: number }>}
 */
export const extractFinancialCandidates = (text) => {
  if (typeof text !== "string" || !text.trim()) {
    return [];
  }

  const matches = [];

  for (const { inferredNotation, regex } of CANDIDATE_PATTERNS) {
    regex.lastIndex = 0;
    let match;
    while ((match = regex.exec(text)) !== null) {
      const rawText = match[0];
      const startIndex = match.index;
      const endIndex = startIndex + rawText.length;
      const normalizedValue = normalizeFinancialString(rawText);

      if (normalizedValue !== null && Number.isFinite(normalizedValue)) {
        matches.push({
          rawText,
          normalizedValue,
          inferredNotation,
          startIndex,
          endIndex,
        });
      }
    }
  }

  // Explicit decimal ratio changes are financial claims; unrelated plain
  // decimals remain outside the existing extractor's conservative scope.
  const decimalChange = /(?:net\s+(?:profit\s+)?margin|return\s+on\s+assets|liability[-\s]+to[-\s]+asset\s+ratio|cash[-\s]+to[-\s]+liability\s+ratio)\s+change\s+(?:was|is|of)\s+([+-]?\d+\.\d+)(?![\d%])/gi;
  let changeMatch;
  while ((changeMatch = decimalChange.exec(text)) !== null) {
    const rawText = changeMatch[1];
    const startIndex = changeMatch.index + changeMatch[0].lastIndexOf(rawText);
    matches.push({ rawText, normalizedValue: Number(rawText), inferredNotation: "decimal_change", startIndex, endIndex: startIndex + rawText.length });
  }

  // Deduplicate overlapping matches by prioritizing longer matches and earlier start positions
  matches.sort((a, b) => {
    if (a.startIndex !== b.startIndex) {
      return a.startIndex - b.startIndex;
    }
    return (b.endIndex - b.startIndex) - (a.endIndex - a.startIndex);
  });

  const accepted = [];
  for (const candidate of matches) {
    const overlaps = accepted.some(
      (existing) =>
        candidate.startIndex < existing.endIndex &&
        candidate.endIndex > existing.startIndex
    );
    if (!overlaps) {
      accepted.push(candidate);
    }
  }

  // Sort final accepted candidates strictly by startIndex ascending
  accepted.sort((a, b) => a.startIndex - b.startIndex);

  // Keep historical context when callers use the candidate-array API. Dropping
  // a year during extraction must not turn a historical claim into a current one.
  return accepted.map((candidate) => ({ ...candidate, sourceText: text }));
};

// ---------------------------------------------------------------------------
// Candidate verification (B4.3.2.3)
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} SupportedCandidateMatch
 * @property {ExtractedCandidate} candidate
 * @property {{ field: string, factType: string, canonicalValue: number }} matchedFact
 */

/**
 * @typedef {Object} UnsupportedCandidateMatch
 * @property {ExtractedCandidate} candidate
 * @property {string} reason
 * @property {{ startIndex: number, endIndex: number }} [span] Full rejection span when the candidate alone cannot locate the claim.
 */

/**
 * @typedef {Object} FinancialValidationResult
 * @property {boolean} valid
 * @property {SupportedCandidateMatch[]} supported
 * @property {UnsupportedCandidateMatch[]} unsupported
 * @property {number} totalCandidates
 */

// ---------------------------------------------------------------------------
// Directional benchmarking detection
// ---------------------------------------------------------------------------

const DIRECTIONAL_BENCHMARK_PATTERN = new RegExp(
  "\\b(" +
    // Directional action / scenario verbs followed by optional noun phrase + preposition/target
    "(?:ris(?:e|ing)|grow(?:ing)?|climb(?:ing)?|fall(?:ing)?|drop(?:ping)?|pressur(?:e|ing)|push(?:ing)?|lift(?:ing)?|expand(?:ing)?|sustain(?:ing)?)\\s+(?:[a-z0-9_\\-\\.]+\\s+)*(?:to|beyond|above|below|near)|" +
    // Future / modal projection constructions (e.g. will exceed, could rise beyond, expected to fall below, set to reach)
    "(?:will|could|may|can|should|would|expect(?:ed)?\\s+to|project(?:ed)?\\s+to|set\\s+to|target(?:s|ed)?(?:\\s+to)?)\\s+(?:[a-z0-9_\\-\\.]+\\s+)*(?:reach|exceed|surpass|hit|target|rise|fall|grow|climb|drop|push|lift|expand|sustain)?\\s*(?:to|beyond|above|below|near)?" +
  ")\\b",
  "i"
);

export const isDirectionalProjectionContext = (sourceText, startIndex) => {
  if (typeof sourceText !== "string" || typeof startIndex !== "number" || startIndex <= 0) {
    return false;
  }
  const contextBefore = sourceText.slice(Math.max(0, startIndex - 45), startIndex);
  return DIRECTIONAL_BENCHMARK_PATTERN.test(contextBefore);
};

/**
 * Verifies extracted financial candidates against canonical verified facts.
 * Pure, deterministic utility isolated from LangGraph workflow logic.
 *
 * @param {string | ExtractedCandidate[] | null | undefined} candidatesOrText
 * @param {VerifiedFact[] | null | undefined} verifiedFacts
 * @returns {FinancialValidationResult}
 */
export const validateFinancialCandidates = (candidatesOrText, verifiedFacts) => {
  let candidates = [];
  let sourceText = null;

  if (typeof candidatesOrText === "string") {
    sourceText = candidatesOrText;
    candidates = extractFinancialCandidates(sourceText);
  } else if (Array.isArray(candidatesOrText)) {
    candidates = candidatesOrText;
  }

  const facts = Array.isArray(verifiedFacts) ? verifiedFacts : [];

  const supported = [];
  const unsupported = [];

  const fieldHints = [
    ["revenueGrowth", /revenue\s+(?:grew|growth|increased|declined|fell|rose)/i],
    ["netIncomeGrowth", /(?:net\s+income|earnings)\s+(?:grew|growth|increased|declined|fell|rose)/i],
    ["epsGrowth", /eps\s+(?:grew|growth|increased|declined|fell|rose)/i],
    ["cashGrowth", /cash\s+(?:grew|growth|increased|declined|fell|rose)/i],
    ["liabilityGrowth", /liabilit(?:y|ies)\s+(?:grew|growth|increased|declined|fell|rose)/i],
    ["netProfitMarginChange", /net\s+(?:profit\s+)?margin\s+(?:improved|increased|declined|fell|rose|change)/i],
    ["returnOnAssetsChange", /return\s+on\s+assets\s+(?:improved|increased|declined|fell|rose|change)/i],
    ["liabilityToAssetRatioChange", /liabilit(?:y|ies)[-\s]+to[-\s]+asset\s+ratio\s+(?:improved|increased|declined|fell|rose|change)/i],
    ["cashToLiabilityRatioChange", /cash[-\s]+to[-\s]+liabilit(?:y|ies)\s+ratio\s+(?:improved|increased|declined|fell|rose|change)/i],
    ["netProfitMargin", /(?:net\s+(?:profit\s+)?margin|net\s+margin)\s+(?:was|is|stood)/i],
    ["grossProfitMargin", /gross\s+(?:profit\s+)?margin\s+(?:was|is|stood)/i],
    ["operatingProfitMargin", /operating\s+(?:profit\s+)?margin\s+(?:was|is|stood)/i],
    ["returnOnAssets", /return\s+on\s+assets\s+(?:was|is|stood)/i],
    ["roeEndingEquity", /(?:roe\s*\(\s*ending\s+equity\s*\)|return\s+on\s+equity|roe)\s+(?:was|is|stood)/i],
    ["liabilityToAssetRatio", /liabilit(?:y|ies)[-\s]+to[-\s]+asset\s+ratio\s+(?:was|is|stood)/i],
    ["cashToLiabilityRatio", /cash[-\s]+to[-\s]+liabilit(?:y|ies)\s+ratio\s+(?:was|is|stood)/i],
    ["debtToEquityRatio", /debt[-\s]+to[-\s]+equity(?:\s+ratio)?\s+(?:was|is|stood)/i],
    ["marketCap", /market\s+cap(?:italization)?/i], ["price", /share\s+price|stock\s+price/i],
    ["grossProfit", /gross\s+profit/i], ["operatingIncome", /operating\s+income/i],
    ["dilutedShares", /diluted\s+shares/i],
    ["totalShareholderEquity", /(?:total\s+)?(?:shareholders?['’]?|stockholders?['’]?)\s+equity/i],
    ["totalDebt", /total\s+debt/i],
    ["operatingCashFlowMargin", /operating\s+cash\s+flow\s+margin/i],
    ["operatingCashFlowToNetIncome", /operating\s+cash\s+flow\s+to\s+net\s+income(?:\s+ratio)?/i],
    ["freeCashFlowToNetIncome", /free\s+cash\s+flow\s+to\s+net\s+income(?:\s+ratio)?/i],
    ["currentRatio", /current\s+ratio\s+(?:was|is|stood)/i],
    ["workingCapital", /working\s+capital/i],
    ["bankingOperatingIncome", /banking\s+operating\s+income/i],
    ["niiShare", /(?:nii\s+share|net\s+interest\s+income\s+share)\s+(?:was|is|stood)/i],
    ["nonInterestIncomeShare", /non[-\s]?interest\s+income\s+share\s+(?:was|is|stood)/i],
    ["netInterestIncAfterLoanLossProv", /net\s+interest\s+income\s+after\s+loan\s+loss\s+provisions?/i],
    ["netInterestIncome", /net\s+interest\s+income(?!\s+(?:share|after\s+loan\s+loss))|\bnii\b(?!\s+share)/i],
    ["interestIncomeBank", /(?<!non[-\s]?|net\s+)(?:bank\s+)?interest\s+income(?!\s+(?:share|after\s+loan\s+loss))/i],
    ["nonInterestIncomeBank", /non[-\s]?interest\s+income(?!\s+share)/i],
    ["totalInterestExpense", /(?:total\s+)?interest\s+expense/i],
    ["loanLossProvision", /loan\s+loss\s+provisions?/i],
    ["nonInterestExpenseBank", /non[-\s]?interest\s+expense/i],
    ["operatingCashFlow", /operating\s+cash\s+flow/i],
    ["capitalExpenditures", /capital\s+expenditures?|capex/i],
    ["freeCashFlow", /free\s+cash\s+flow/i],
    ["revenue", /revenue/i], ["netIncome", /net\s+income|earnings/i], ["eps", /\beps\b/i],
    ["cashAndEquivalents", /(?<!operating\s+|free\s+)cash/i], ["totalLiabilities", /liabilit/i], ["totalAssets", /assets/i]
  ];
  // Bind periods to the individual sentence/JSON string, never a neighbouring
  // claim. A sentence containing multiple years is intentionally ambiguous.
  const claimContext = (text, index) => {
    if (typeof text !== "string" || typeof index !== "number") return { text: text ?? "", start: null };
    const isBoundary = (position) => {
      const character = text[position];
      if (character === '"') return text[position - 1] !== "\\";
      return /[.!?;\n]/.test(character) && !(character === "." && /\d/.test(text[position - 1] ?? "") && /\d/.test(text[position + 1] ?? ""));
    };
    let left = index;
    let right = index;
    while (left > 0 && !isBoundary(left - 1)) left--;
    while (right < text.length && !isBoundary(right)) right++;
    return { text: text.slice(left, right), start: left };
  };
  const claimYears = (text) => [...new Set((text ?? "").match(/\b(?:19|20)\d{2}\b/g) ?? [])];
  const hintedField = (text) => {
    const matches = fieldHints.filter(([, pattern]) => pattern.test(text ?? "")).map(([field]) => field);
    const primary = matches[0];
    const impliedRaw = {
      revenueGrowth: ["revenue"], netIncomeGrowth: ["netIncome"], epsGrowth: ["eps"],
      cashGrowth: ["cashAndEquivalents"], liabilityGrowth: ["totalLiabilities"],
      returnOnAssets: ["totalAssets"], liabilityToAssetRatio: ["totalAssets", "totalLiabilities"],
      cashToLiabilityRatio: ["cashAndEquivalents", "totalLiabilities"]
    };
    const allowed = new Set([primary, ...(impliedRaw[primary?.replace(/Change$/, "")] ?? [])]);
    // Multiple independent financial subjects in one unsplit claim are not
    // sufficient evidence to bind a number to a field confidently.
    return matches.every((field) => allowed.has(field)) ? primary ?? null : null;
  };
  const decrease = /\b(?:declined|decreased|fell|dropped|contracted)\b/i;
  const increase = /\b(?:grew|increased|rose|improved|expanded)\b/i;
  const isDerivedMovement = (field) => /(?:Growth|Change)$/.test(field ?? "");

  // Non-numeric historical direction claims still require a real, non-null
  // D2 change/growth metric. Do not let "zero candidates" accept them blindly.
  if (sourceText) {
    const trendPattern = /(return\s+on\s+assets|liability[-\s]+to[-\s]+asset\s+ratio|cash[-\s]+to[-\s]+liability\s+ratio|net\s+(?:profit\s+)?margin|revenue|net\s+income|eps|cash|liabilities)\s+(increased|decreased|declined|grew|rose|fell|improved|deteriorated)\s+(?:in\s+)?(?:fiscal\s+(?:year\s+)?|financial\s+year\s+|fy\s*)?((?:19|20)\d{2})\b/gi;
    const improvementFields = new Set([
      "revenueGrowth", "netIncomeGrowth", "epsGrowth", "netProfitMarginChange", "returnOnAssetsChange"
    ]);
    let trend;
    while ((trend = trendPattern.exec(sourceText)) !== null) {
      const [claim, measure, verb, year] = trend;
      const { text: context, start } = claimContext(sourceText, trend.index);
      const prefix = context.slice(0, trend.index - start).trim();
      const suffix = context.slice(trend.index - start + claim.length).trim();
      // Only a complete evidence disclaimer. Other clauses and fields are still checked.
      if (!suffix && /^the data do not establish whether$/i.test(prefix)) continue;

      // Use a common movement verb for field lookup only. The original verb
      // determines direction; a positive financial level never proves growth.
      const field = hintedField(measure + " increased");
      const evaluative = /^(improved|deteriorated)$/i.test(verb);
      const direction = decrease.test(verb) || /^deteriorated$/i.test(verb) ? -1 : 1;
      const years = claimYears(context.replace(/\bFY(?=\d{4}\b)/gi, "FY "));
      const basis = context.match(/\b(?:standalone|consolidated)\b/gi) ?? [];
      const eligible = facts.filter(fact => fact?.field === field && fact.periodType === "Annual" &&
        typeof fact.fiscalDate === "string" && fact.fiscalDate.startsWith(year + "-"));
      const fact = eligible.length === 1 ? eligible[0] : null;
      const matched = isDerivedMovement(field) && (!evaluative || improvementFields.has(field)) &&
        years.length === 1 && years[0] === year &&
        !/\b(?:Q[1-4]|quarter(?:ly)?)\b|\d{4}[-/]\d/i.test(context) &&
        isAnnualObservation(fact) && fact.factType === FACT_TYPE_MAP[field] &&
        (!basis.length || (basis.length === 1 && fact.reportingBasis === basis[0].toUpperCase())) &&
        Number.isFinite(fact.canonicalValue) && Math.sign(fact.canonicalValue) === direction ? fact : null;
      const candidate = { rawText: trend[0], startIndex: trend.index, endIndex: trend.index + trend[0].length, inferredNotation: "historical_direction" };
      if (matched && !isDirectionalProjectionContext(sourceText, trend.index)) supported.push({ candidate, matchedFact: { ...matched } });
      else unsupported.push({ candidate, reason: "unsupported_historical_direction" });
    }
  }

  for (const item of candidates) {
    if (!item) continue;
    let candidate = null;
    if (typeof item === "string") {
      candidate = { rawText: item };
    } else if (typeof item === "object" && typeof item.rawText === "string") {
      candidate = item;
    } else {
      continue;
    }

    // Directional projection benchmark check
    const textToInspect = sourceText || (typeof candidate.sourceText === "string" ? candidate.sourceText : null);
    const startIdx = typeof candidate.startIndex === "number" ? candidate.startIndex : null;

    const { text: claimText } = claimContext(textToInspect, startIdx);
    const years = claimYears(claimText);
    const year = years.length === 1 ? years[0] : null;
    const explicitDates = [...new Set(claimText.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [])];
    const unsupportedPeriod = /\bQ[1-4]\b|\bquarter(?:ly)?\b/i.test(claimText);
    const field = hintedField(claimText);
    const movement = isDerivedMovement(field);
    const eligibleFacts = facts.filter((fact) => {
      if (!fact || years.length > 1 || explicitDates.length > 1 || unsupportedPeriod) return false;
      if (year) return fact.periodType === "Annual" && typeof fact.fiscalDate === "string" && fact.fiscalDate.startsWith(`${year}-`) && (explicitDates.length === 0 || fact.fiscalDate === explicitDates[0]) && field !== null && fact.field === field;
      // Unqualified current facts retain legacy matching, but growth/change
      // claims may not borrow a current ratio that happens to have the value.
      return !fact.fiscalDate && !movement;
    });

    if (textToInspect !== null && startIdx !== null && isDirectionalProjectionContext(textToInspect, startIdx)) {
      unsupported.push({
        candidate,
        reason: "directional_projection_claim",
      });
      continue;
    }

    let matchedFact = null;
    for (const fact of eligibleFacts) {
      if (!fact || typeof fact.canonicalValue !== "number" || typeof fact.factType !== "string") {
        continue;
      }

      let valueToMatch = candidate.rawText;
      if (/percentage\s+points?/i.test(valueToMatch) && !/Change$/.test(field ?? "")) continue;
      if (movement) {
        const negativeDirection = decrease.test(claimText);
        const positiveDirection = increase.test(claimText);
        if ((negativeDirection && fact.canonicalValue >= 0) || (positiveDirection && fact.canonicalValue <= 0)) continue;
        // "declined 2.8%" expresses the magnitude of an already-calculated
        // negative growth rate. This is notation conversion, not recalculation.
        if (negativeDirection && !/^[+-]/.test(valueToMatch)) valueToMatch = `-${valueToMatch}`;
      }
      if (matchesVerifiedValue(valueToMatch, fact.canonicalValue, fact.factType)) {
        matchedFact = {
            field: fact.field,
            factType: fact.factType,
            canonicalValue: fact.canonicalValue,
            ...(fact.fiscalDate && { fiscalDate: fact.fiscalDate, periodType: fact.periodType }),
        };
        break;
      }
    }

    if (matchedFact !== null) {
      supported.push({ candidate, matchedFact });
    } else {
      unsupported.push({
        candidate,
          reason: year && eligibleFacts.length === 0 ? "historical_period_not_available" : facts.length === 0 ? "no_verified_facts_available" : "unsupported_numeric_claim",
      });
    }
  }

  // Reject unsupported or contradictory consolidated/standalone claims for
  // currentRatio and workingCapital (e.g. when reportingBasis is UNKNOWN).
  if (sourceText) {
    const wcMetricPattern = /\b(current\s+ratio|working\s+capital)\b/gi;
    let wcMatch;
    while ((wcMatch = wcMetricPattern.exec(sourceText)) !== null) {
      const { text: claimText, start } = claimContext(sourceText, wcMatch.index);
      const basisMatch = claimText.match(/\b(consolidated|standalone)\b/i);
      if (!basisMatch) continue;
      const claimedBasis = basisMatch[1].toUpperCase();
      const targetField = /current\s+ratio/i.test(wcMatch[1]) ? "currentRatio" : "workingCapital";
      const years = claimYears(claimText);
      const year = years.length === 1 ? years[0] : null;
      const matchingFacts = facts.filter((fact) => {
        if (!fact || fact.field !== targetField) return false;
        if (years.length > 1) return false;
        if (year) return fact.periodType === "Annual" && typeof fact.fiscalDate === "string" && fact.fiscalDate.startsWith(`${year}-`);
        return !fact.fiscalDate;
      });
      const hasMatchingBasis = matchingFacts.length === 1 &&
        matchingFacts[0].reportingBasis === claimedBasis && Number.isFinite(matchingFacts[0].canonicalValue) &&
        (!year || isAnnualObservation(matchingFacts[0]));
      if (!hasMatchingBasis) {
        const basisStart = start + basisMatch.index;
        unsupported.push({
          candidate: { rawText: basisMatch[0], field: targetField, startIndex: wcMatch.index },
          reason: "unsupported_reporting_basis_claim",
          span: {
            startIndex: Math.min(wcMatch.index, basisStart),
            endIndex: Math.max(wcMatch.index + wcMatch[0].length, basisStart + basisMatch[0].length)
          }
        });
      }
    }
  }

  const totalCandidates = supported.length + unsupported.length;

  return {
    valid: unsupported.length === 0,
    supported,
    unsupported,
    totalCandidates,
  };
};

// ---------------------------------------------------------------------------
// Post-generation event restrictions. External search snippets do not bind an
// issuer, target and event stage strongly enough to authorize an assertion.
// These deliberately bounded detectors cannot establish general factuality.
const EVENT_NOUN = "(?:acquisition|merger|takeover|buyout|transaction|deal)";
const EVENT_VERB = "(?:complet(?:ed|es)|clos(?:ed|es)|finali[sz](?:ed|es)|consummat(?:ed|es)|propos(?:ed|es)|announc(?:ed|es)|approv(?:ed|es)|pending|den(?:ied|ies)|cancell?ed|cancel(?:s)?|terminated|withdrawn|abandoned)";
const CORPORATE_OBJECT = "(?:subsidiar(?:y|ies)|joint\\s+ventures?|business(?:es)?|companies|company|firms?|divisions?|branches|branch|facilit(?:y|ies)|assets?|stake|shares?)";
const EVENT_PATTERNS = [
  { reason: "unconfirmed_transaction_or_approval_claim", pattern: new RegExp(`\\b${EVENT_VERB}\\b(?:\\s+[\\p{L}\\p{N}'-]+){0,4}\\s+${EVENT_NOUN}\\b`, "giu") },
  { reason: "unconfirmed_transaction_or_approval_claim", pattern: new RegExp(`\\b${EVENT_NOUN}\\b(?:\\s+[\\p{L}\\p{N}'-]+){0,7}\\s+(?:was|were|is|are|has\\s+been|have\\s+been|had\\s+been|will\\s+be|could\\s+be|may\\s+be|might\\s+be|would\\s+be)\\s+${EVENT_VERB}\\b`, "giu") },
  { reason: "unconfirmed_transaction_or_approval_claim", nominal: true, pattern: new RegExp(`\\b(?:completion|closing|finali[sz]ation|consummation)\\s+of\\s+(?:(?:the|an?|its)\\s+)?${EVENT_NOUN}\\b`, "giu") },
  { reason: "unconfirmed_transaction_or_approval_claim", pattern: /\b(?:acquired|acquires|took\s+over|merged\s+with|merges\s+with)\b/giu },
  // Purchase is restricted only when its object indicates a corporate transaction.
  { reason: "unconfirmed_transaction_or_approval_claim", pattern: new RegExp(`\\b(?:purchased|purchases|bought|buys)\\s+(?:(?:the|an?|its|a\\s+new)\\s+)?${CORPORATE_OBJECT}\\b`, "giu") },
  { reason: "unconfirmed_transaction_or_approval_claim", pattern: /\b(?:purchased|purchases|bought|buys)\s+(?:(?:the|an?)\s+)?\p{Lu}[\p{L}\p{N}&.-]*/gu },
  { reason: "unconfirmed_transaction_or_approval_claim", pattern: /\b(?:regulatory|antitrust|shareholder|stockholder|court)\s+approval\s+(?:was|is|has\s+been|had\s+been|will\s+be|could\s+be|may\s+be|might\s+be|would\s+be)\s+(?:granted|received|obtained|denied|withdrawn)\b/giu },
  { reason: "unconfirmed_transaction_or_approval_claim", pattern: /\b(?:granted|grants|gave|gives|received|receives|obtained|obtains|denied|denies)\s+(?:(?:the|an?|its|regulatory|antitrust|shareholder|court)\s+){0,2}approval\b/giu },
  { reason: "unconfirmed_regulatory_violation_claim", pattern: /\b(?:found\s+guilty|found\s+liable|convicted|fined|penali[sz]ed|sanctioned|proven\s+(?:regulatory\s+)?violation|under\s+(?:regulatory\s+)?investigation|settled\s+(?:a\s+|the\s+)?(?:fraud|regulatory|legal)\s+(?:claim|case|charge|investigation)|penalt(?:y|ies)\s+(?:was\s+|were\s+|is\s+|are\s+)?imposed)\b/giu },
  { reason: "unconfirmed_corporate_event_claim", pattern: new RegExp(`\\b(?:launched|launches|established|establishes|formed|forms|opened|opens|created|creates|set\\s+up)\\s+(?:(?:the|an?|its|new)\\s+){0,3}${CORPORATE_OBJECT}\\b`, "giu") },
  { reason: "unconfirmed_corporate_event_claim", pattern: new RegExp(`\\b${CORPORATE_OBJECT}\\b(?:\\s+[\\p{L}\\p{N}'-]+){0,5}\\s+(?:was|were|is|are|has\\s+been|have\\s+been|could\\s+be|may\\s+be|might\\s+be|would\\s+be)\\s+(?:launched|established|formed|opened|created)\\b`, "giu") },
  { reason: "unconfirmed_corporate_event_claim", nominal: true, pattern: new RegExp(`\\b(?:launch|establishment|formation|opening)\\s+of\\s+(?:(?:the|an?|its|new)\\s+){0,3}${CORPORATE_OBJECT}\\b`, "giu") }
];

// Only a modal immediately governing the matched predicate is a future
// possibility. A modal on a different clause is never an exemption. Perfect
// tense speculation ("may have completed") is not a future scenario.
const isHypotheticalEvent = (text, match, nominal) => {
  const before = text.slice(0, match.index);
  if (nominal && /\b(?:potential|possible|hypothetical)\s+$/iu.test(before)) return true;
  if (/\b(?:may|might|could|would)\s+(?:be\s+)?$/iu.test(before)) return true;
  if (/\bif\s+(?:(?:the|an?|its)\s+)?$/iu.test(before) && !/\b(?:was|has|had)\b/iu.test(match[0])) return true;
  return /\b(?:may|might|could|would)\s+be\s+\w+$/iu.test(match[0]);
};

const narrativeStrings = (value, out = []) => {
  if (typeof value === "string") out.push(value.normalize("NFKC"));
  else if (Array.isArray(value)) value.forEach(item => narrativeStrings(item, out));
  else if (value && typeof value === "object") Object.values(value).forEach(item => narrativeStrings(item, out));
  return out;
};

// Model-authored definitive event claims are restricted even for CONFIRMED or
// fresh evidence; the separately returned source evidence remains available.
export const validateEventStatusClaims = (outputData, _externalResearch) => {
  const unsupported = [];
  for (const text of narrativeStrings(outputData)) {
    for (const { reason, pattern, nominal } of EVENT_PATTERNS) {
      pattern.lastIndex = 0;
      for (const match of text.matchAll(pattern)) {
        if (!isHypotheticalEvent(text, match, nominal)) unsupported.push({ sentence: text, reason });
      }
    }
  }
  return { valid: unsupported.length === 0, unsupported };
};
