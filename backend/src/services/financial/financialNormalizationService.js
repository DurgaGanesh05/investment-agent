import { diagnostic } from "../../utils/diagnostics.js";
import { ZodError } from "zod";
import { AppError } from "../../utils/appError.js";
import { normalizeCompanyName, normalizeTickerInput } from "../companyResolution/companyNameNormalizer.js";
import { validateFinancialCompleteness } from "./financialCompletenessValidator.js";
import { validateNormalizedFinancialData } from "../../schemas/normalizedFinancialSchemas.js";
import { isBalRecordEligible, resolveDuplicateBalRecords } from "./balPeriodSelector.js";
import { isDeepStrictEqual } from "node:util";

const MAX_ANNUAL_PERIODS = 5;

export const parseFiniteNumber = (value) => {
  if (
    value === null ||
    value === undefined ||
    typeof value === "boolean" ||
    typeof value === "object"
  ) {
    return null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (
      !trimmed ||
      trimmed === "None" ||
      trimmed === "null" ||
      trimmed === "NA" ||
      trimmed === "N/A" ||
      /^0[xbo]/i.test(trimmed)
    ) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return typeof value === "number" && Number.isFinite(value) ? value : null;
};

export const usableText = (value) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "None" || trimmed === "null" || trimmed === "NA" || trimmed === "N/A") {
    return null;
  }
  return trimmed;
};

export const normalizeCurrencyCode = (value) => {
  const text = usableText(value);
  if (!text) return null;
  const upper = text.toUpperCase();
  return /^[A-Z]{3}$/.test(upper) ? upper : null;
};

export const normalizeExchangeMic = (value) => {
  const text = usableText(value);
  if (!text) return null;
  const upper = text.toUpperCase();
  return /^[A-Z0-9]{4}$/.test(upper) ? upper : null;
};

export const normalizeIsoDate = (value) => {
  const text = usableText(value);
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}(?:$|[T\s])/.test(text)) return null;
  const candidate = text.slice(0, 10);
  const parsed = new Date(`${candidate}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== candidate) {
    return null;
  }
  return candidate;
};

export const normalizeIsoDateTime = (value) => {
  const text = usableText(value);
  if (!text) return null;
  // Treat timezone-less ISO-like timestamps (e.g., FMP acceptedDate "2025-11-01 06:01:23") as UTC
  const normalized = /^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(text)
    ? `${text.replace(" ", "T")}Z`
    : text;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
};

export const normalizeHttpUrl = (value) => {
  const text = usableText(value);
  if (!text) return null;
  try {
    const parsed = new URL(text);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? text : null;
  } catch {
    return null;
  }
};

export const normalizeFinancialYear = (value) => {
  let year = null;
  if (typeof value === "number" && Number.isInteger(value)) {
    year = value;
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d{4}$/.test(trimmed)) {
      year = Number(trimmed);
    }
  }
  return year !== null && year >= 1980 && year <= 2100 ? year : null;
};

const PERIOD_SORT_ORDER = new Map([
  ["Annual", 0],
  ["Quarterly", 1],
  ["YTD", 2],
  ["Unknown", 3]
]);

const VALID_FIELD_SCALES = new Set(["FULL", "THOUSANDS", "MILLIONS", "UNKNOWN"]);
const VALID_CURRENCY_SOURCES = new Set([
  "STATEMENT_REPORTED",
  "QUOTE_REPORTED",
  "PROFILE_FALLBACK",
  "EXCHANGE_POLICY",
  "EXPLICIT",
  "MISSING"
]);

export const INCOME_FIELD_UNITS = {
  revenue: "CURRENCY",
  grossProfit: "CURRENCY",
  operatingIncome: "CURRENCY",
  ebit: "CURRENCY",
  ebitda: "CURRENCY",
  depreciationAndAmortization: "CURRENCY",
  interestExpense: "CURRENCY",
  interestIncomeBank: "CURRENCY",
  nonInterestIncomeBank: "CURRENCY",
  totalInterestExpense: "CURRENCY",
  netInterestIncome: "CURRENCY",
  netInterestIncAfterLoanLossProv: "CURRENCY",
  loanLossProvision: "CURRENCY",
  nonInterestExpenseBank: "CURRENCY",
  netIncome: "CURRENCY",
  eps: "CURRENCY_PER_SHARE",
  dilutedShares: "SHARES"
};

export const BALANCE_FIELD_UNITS = {
  totalAssets: "CURRENCY",
  totalCurrentAssets: "CURRENCY",
  totalLiabilities: "CURRENCY",
  totalCurrentLiabilities: "CURRENCY",
  totalShareholderEquity: "CURRENCY",
  cashAndEquivalents: "CURRENCY",
  totalDebt: "CURRENCY"
};

export const CASH_FLOW_FIELD_UNITS = {
  operatingCashFlow: "CURRENCY",
  capitalExpenditures: "CURRENCY",
  freeCashFlow: "CURRENCY"
};

export const MARKET_FIELD_UNITS = {
  price: "CURRENCY_PER_SHARE",
  previousClose: "CURRENCY_PER_SHARE",
  marketCap: "CURRENCY",
  sharesOutstanding: "SHARES"
};

export const normalizeFieldUnitMetadata = (
  rawMeta,
  expectedUnit,
  fallbackCurrency = null,
  defaultCurrencySource = "MISSING"
) => {
  const meta = rawMeta && typeof rawMeta === "object" && !Array.isArray(rawMeta) ? rawMeta : {};
  const scale = VALID_FIELD_SCALES.has(meta.scale) ? meta.scale : "UNKNOWN";
  const scaleSource = usableText(meta.scaleSource);

  let scaleVerification = "UNVERIFIED";
  if (meta.scaleVerification === "MISMATCH") {
    scaleVerification = "MISMATCH";
  } else if (
    (meta.scaleVerification === "VERIFIED" || meta.scaleVerification === "POLICY_VERIFIED") &&
    scale !== "UNKNOWN" &&
    scaleSource !== null
  ) {
    scaleVerification = meta.scaleVerification;
  }

  const rawCurrency = expectedUnit === "SHARES" ? null : normalizeCurrencyCode(meta.currency);
  const resolvedFallback = expectedUnit === "SHARES" ? null : normalizeCurrencyCode(fallbackCurrency);
  const resolvedDefaultSource =
    VALID_CURRENCY_SOURCES.has(defaultCurrencySource) && defaultCurrencySource !== "MISSING"
      ? defaultCurrencySource
      : "EXPLICIT";

  let currency = null;
  let currencySource = "MISSING";
  if (expectedUnit !== "SHARES") {
    if (rawCurrency) {
      currency = rawCurrency;
      currencySource =
        VALID_CURRENCY_SOURCES.has(meta.currencySource) && meta.currencySource !== "MISSING"
          ? meta.currencySource
          : resolvedDefaultSource;
    } else if (resolvedFallback) {
      currency = resolvedFallback;
      currencySource = resolvedDefaultSource;
    }
  }

  return {
    unit: expectedUnit,
    currency,
    scale,
    scaleVerification,
    scaleSource,
    currencySource
  };
};

export const buildFieldMetadataMap = (
  rawFieldMetadata,
  fieldUnits,
  fallbackCurrency = null,
  defaultCurrencySource = "MISSING"
) => {
  const sourceMap =
    rawFieldMetadata && typeof rawFieldMetadata === "object" && !Array.isArray(rawFieldMetadata)
      ? rawFieldMetadata
      : {};
  const result = {};
  for (const [field, unit] of Object.entries(fieldUnits)) {
    result[field] = normalizeFieldUnitMetadata(sourceMap[field], unit, fallbackCurrency, defaultCurrencySource);
  }
  return result;
};

export const normalizePeriodType = (periodType) => {
  const text = usableText(periodType);
  if (!text) return "Unknown";
  const upper = text.toUpperCase();
  if (upper === "FY" || upper === "ANNUAL") return "Annual";
  if (upper === "Q1" || upper === "Q2" || upper === "Q3" || upper === "Q4" || upper === "QUARTERLY") {
    return "Quarterly";
  }
  if (upper === "YTD") return "YTD";
  return "Unknown";
};

const CONSOLIDATION_SORT_ORDER = (consolidated) =>
  consolidated === true ? 0 : consolidated === false ? 1 : 2;

const consolidationDedupTag = (consolidated) =>
  consolidated === true ? "CONSOLIDATED" : consolidated === false ? "STANDALONE" : "UNKNOWN";

const normalizeAndSortStatements = (rawStatements, mapFields, options = {}) => {
  if (!Array.isArray(rawStatements)) return [];

  const isBalanceSheet = options.isBalanceSheet === true;
  const byDatePeriodAndBasis = new Map();
  for (const raw of rawStatements) {
    if (!raw || typeof raw !== "object") continue;

    const fiscalDate = normalizeIsoDate(raw.fiscalDate);
    if (!fiscalDate) continue;

    const normalizedPeriodType = normalizePeriodType(raw.periodType);
    const consolidated = typeof raw.consolidated === "boolean" ? raw.consolidated : null;
    const dedupKey = `${fiscalDate}::${normalizedPeriodType}::${consolidationDedupTag(consolidated)}`;

    const currency = normalizeCurrencyCode(raw.currency);
    const defaultCurrencySource = VALID_CURRENCY_SOURCES.has(raw.currencySource)
      ? raw.currencySource
      : currency
        ? "STATEMENT_REPORTED"
        : "MISSING";
    const normalizedRecord = {
      fiscalDate,
      filingDate: normalizeIsoDate(raw.filingDate),
      acceptedDate: normalizeIsoDateTime(raw.acceptedDate),
      periodType: normalizedPeriodType,
      reportingPeriodStart: normalizeIsoDate(raw.reportingPeriodStart),
      reportingPeriodEnd: normalizeIsoDate(raw.reportingPeriodEnd),
      financialYear: normalizeFinancialYear(raw.financialYear),
      consolidated,
      sourceUrl: normalizeHttpUrl(raw.sourceUrl),
      currency,
      ...mapFields(raw, currency, defaultCurrencySource)
    };

    if (!byDatePeriodAndBasis.has(dedupKey)) byDatePeriodAndBasis.set(dedupKey, []);
    byDatePeriodAndBasis.get(dedupKey).push(normalizedRecord);
  }

  const all = [...byDatePeriodAndBasis.values()].map((records) => {
    const comparable = (record) => record;
    const same = (project) => records.every(record => isDeepStrictEqual(project(record), project(records[0])));
    if (same(comparable)) return isBalanceSheet && records[0].periodType === "Annual"
      ? resolveDuplicateBalRecords(records) : records[0];
    if (isBalanceSheet && records[0].periodType === "Annual" && records.some(isBalRecordEligible)) {
      const withoutBalMetricFields = (record) => {
        const { totalCurrentAssets, totalCurrentLiabilities, fieldMetadata, ...rest } = comparable(record);
        const { totalCurrentAssets: assetsMeta, totalCurrentLiabilities: liabilitiesMeta, ...otherMeta } = fieldMetadata;
        return { ...rest, fieldMetadata: otherMeta };
      };
      if (same(withoutBalMetricFields)) return resolveDuplicateBalRecords(records);
    }
    {
      const error = new AppError("Conflicting provider financial observations.", 502, "FINANCIAL_DATA_INCOMPLETE");
      error.missingFields = ["statements.conflictingObservations"];
      throw error;
    }
  });
  const annuals = all.filter((statement) => statement.periodType === "Annual");
  const retainedAnnualDates = new Set(
    [...new Set(annuals.map((statement) => statement.fiscalDate))]
      .sort((left, right) => right.localeCompare(left))
      .slice(0, MAX_ANNUAL_PERIODS)
  );
  const annualStatements = annuals.filter((statement) => retainedAnnualDates.has(statement.fiscalDate));

  const nonAnnualStatements = all.filter((statement) => statement.periodType !== "Annual");

  return [...annualStatements, ...nonAnnualStatements].sort((left, right) => {
    const dateCmp = right.fiscalDate.localeCompare(left.fiscalDate);
    if (dateCmp !== 0) return dateCmp;
    const periodCmp = (PERIOD_SORT_ORDER.get(left.periodType) ?? 99) - (PERIOD_SORT_ORDER.get(right.periodType) ?? 99);
    if (periodCmp !== 0) return periodCmp;
    return CONSOLIDATION_SORT_ORDER(left.consolidated) - CONSOLIDATION_SORT_ORDER(right.consolidated);
  });
};

const extractBaseTicker = (symbol) => {
  const normalized = normalizeTickerInput(symbol);
  if (!normalized) return null;
  const dotIndex = normalized.indexOf(".");
  return dotIndex > 0 ? normalized.slice(0, dotIndex) : normalized;
};

const normalizedCompanyKeys = (value) => {
  const text = usableText(value);
  if (!text) return new Set();
  try {
    return new Set(normalizeCompanyName(text).keys.map((key) => key.value));
  } catch {
    return new Set();
  }
};

const companyNamesMatch = (left, right) => {
  const leftKeys = normalizedCompanyKeys(left);
  const rightKeys = normalizedCompanyKeys(right);
  if (leftKeys.size === 0 || rightKeys.size === 0) return false;
  return [...leftKeys].some((key) => rightKeys.has(key));
};

const verifyProviderIdentity = ({ identityName, identitySymbol, requestedProviderSymbol, resolvedListing }) => {
  const normalizedRequested = normalizeTickerInput(requestedProviderSymbol);
  const normalizedReturned = normalizeTickerInput(identitySymbol);

  if (normalizedReturned && normalizedRequested && normalizedReturned !== normalizedRequested) {
    throw new AppError(
      `Financial data provider returned identity for symbol "${identitySymbol}", not "${requestedProviderSymbol}".`,
      502,
      "PROVIDER_IDENTITY_MISMATCH"
    );
  }

  if (resolvedListing && typeof resolvedListing === "object") {
    if (!normalizedReturned || !identityName) {
      throw new AppError(
        `Financial data provider could not independently verify identity for "${requestedProviderSymbol}".`,
        502,
        "PROVIDER_IDENTITY_UNVERIFIED"
      );
    }

    const expectedSymbol = normalizeTickerInput(
      resolvedListing.providerSymbol ?? resolvedListing.ticker
    );
    if (expectedSymbol && normalizedReturned !== expectedSymbol) {
      throw new AppError(
        `Financial data provider symbol "${identitySymbol}" does not match resolved listing "${expectedSymbol}".`,
        502,
        "PROVIDER_IDENTITY_MISMATCH"
      );
    }

    const expectedName = usableText(resolvedListing.canonicalName ?? resolvedListing.name);
    if (expectedName && !companyNamesMatch(identityName, expectedName)) {
      throw new AppError(
        `Financial data provider company "${identityName}" does not match resolved company "${expectedName}".`,
        502,
        "PROVIDER_IDENTITY_MISMATCH"
      );
    }
  }

  return {
    verified: Boolean(
      identityName &&
      normalizedReturned &&
      normalizedRequested &&
      normalizedReturned === normalizedRequested
    ),
    providerSymbol: normalizedReturned,
    companyName: identityName
  };
};

/**
 * Pure normalization service.
 * Maps a provider-neutral RawProviderFinancialBundle into the
 * NormalizedFinancialData contract without inventing missing fields.
 *
 * @param {object} rawBundle - Output of financialProviderAdapter.fetchFinancialBundle()
 * @param {object} [resolvedListing] - Optional resolved listing for identity verification
 */
const BANKING_INCOME_FIELDS = [
  "interestIncomeBank",
  "nonInterestIncomeBank",
  "totalInterestExpense",
  "netInterestIncome",
  "netInterestIncAfterLoanLossProv",
  "loanLossProvision",
  "nonInterestExpenseBank"
];

const NON_BANK_FINANCIAL_LABEL_PATTERN =
  /\b(investment\s+banking|brokerage|insurance|insurer|reinsurance|nbfc|non-banking|asset\s+management|capital\s+markets|consumer\s+finance|credit\s+services|mortgage\s+finance|reit|real\s+estate\s+investment\s+trust|financial\s+services|financial\s+data|diversified\s+financials|specialty\s+finance)\b/i;

const BANKING_LABEL_PATTERN = /\b(banks?|banking)\b/i;

const GENERIC_OR_AMBIGUOUS_LABEL_PATTERN =
  /^(other|others|general|unknown|unspecified|unclassified|miscellaneous|misc|conglomerates?|diversified|holdings?|holding\s+compan(y|ies)|multi-sector\s+holdings|financial|finance|financials|corporate|company|enterprise|business|-+|\.+)$/i;

const isNonBankFinancialLabel = (label) => {
  const text = usableText(label);
  return text ? NON_BANK_FINANCIAL_LABEL_PATTERN.test(text) : false;
};

const isRecognisedBankingLabel = (label) => {
  const text = usableText(label);
  if (!text || isNonBankFinancialLabel(text)) {
    return false;
  }
  return BANKING_LABEL_PATTERN.test(text);
};

const isMeaningfulNonFinancialLabel = (label) => {
  const text = usableText(label);
  if (!text || !/[a-zA-Z]{2,}/.test(text)) {
    return false;
  }
  if (GENERIC_OR_AMBIGUOUS_LABEL_PATTERN.test(text)) {
    return false;
  }
  return !isNonBankFinancialLabel(text) && !isRecognisedBankingLabel(text);
};

const isFiniteMetric = (value) => typeof value === "number" && Number.isFinite(value);

/**
 * Derives issuer classification strictly from verified financial-provider identity
 * and normalized statement structure. Never infers from company names or tickers.
 */
export const classifyIssuerType = ({ verified, industry, sector, incomeStatements }) => {
  if (verified !== true) {
    return { issuerType: "UNKNOWN", issuerTypeBasis: "UNVERIFIED_PROVIDER_IDENTITY" };
  }

  const list = Array.isArray(incomeStatements) ? incomeStatements : [];
  const primaryIncome = list.find((s) => s?.periodType === "Annual") ?? list[0] ?? null;
  if (!primaryIncome) {
    return { issuerType: "UNKNOWN", issuerTypeBasis: "MISSING_INCOME_STATEMENT" };
  }

  const hasCorporateRevenue = isFiniteMetric(primaryIncome.revenue);
  const hasCoreBankingFields =
    isFiniteMetric(primaryIncome.interestIncomeBank) &&
    isFiniteMetric(primaryIncome.netInterestIncome);
  const hasAnyBankingField = BANKING_INCOME_FIELDS.some((field) => isFiniteMetric(primaryIncome[field]));

  const hasIndustryOrSector = Boolean(usableText(industry) || usableText(sector));
  const hasNonBankFinancial = isNonBankFinancialLabel(industry) || isNonBankFinancialLabel(sector);
  const hasBankingLabel = isRecognisedBankingLabel(industry) || isRecognisedBankingLabel(sector);
  const hasMeaningfulNonFinancial =
    isMeaningfulNonFinancialLabel(industry) || isMeaningfulNonFinancialLabel(sector);

  if (hasBankingLabel && hasCoreBankingFields && !hasCorporateRevenue && !hasNonBankFinancial) {
    return { issuerType: "BANK", issuerTypeBasis: "VERIFIED_BANK_INDUSTRY_AND_STATEMENTS" };
  }

  if (
    hasCorporateRevenue &&
    !hasAnyBankingField &&
    !hasBankingLabel &&
    !hasNonBankFinancial &&
    hasMeaningfulNonFinancial
  ) {
    return {
      issuerType: "CORPORATE",
      issuerTypeBasis: "VERIFIED_CORPORATE_INDUSTRY_AND_STATEMENTS"
    };
  }

  if (hasNonBankFinancial) {
    return { issuerType: "UNKNOWN", issuerTypeBasis: "NON_BANK_FINANCIAL_INSTITUTION" };
  }
  if ((hasBankingLabel && hasCorporateRevenue) || (hasCorporateRevenue && hasAnyBankingField)) {
    return { issuerType: "UNKNOWN", issuerTypeBasis: "CONFLICTING_BANK_AND_CORPORATE_EVIDENCE" };
  }
  if (hasBankingLabel && !hasCoreBankingFields) {
    return { issuerType: "UNKNOWN", issuerTypeBasis: "BANK_INDUSTRY_WITHOUT_BANK_STATEMENTS" };
  }
  if (hasAnyBankingField && !hasBankingLabel) {
    return { issuerType: "UNKNOWN", issuerTypeBasis: "BANK_STATEMENTS_WITHOUT_BANK_INDUSTRY" };
  }
  if (!hasIndustryOrSector) {
    return { issuerType: "UNKNOWN", issuerTypeBasis: "MISSING_INDUSTRY_CLASSIFICATION_EVIDENCE" };
  }
  if (hasCorporateRevenue && !hasMeaningfulNonFinancial) {
    return { issuerType: "UNKNOWN", issuerTypeBasis: "AMBIGUOUS_OR_GENERIC_INDUSTRY_EVIDENCE" };
  }
  return { issuerType: "UNKNOWN", issuerTypeBasis: "INSUFFICIENT_CLASSIFICATION_EVIDENCE" };
};

export const normalizeFinancialBundle = (rawBundle, resolvedListing = null) => {
  if (!rawBundle || typeof rawBundle !== "object") {
    throw new AppError("Financial provider returned an empty bundle.", 502, "MALFORMED_PROVIDER_RESPONSE");
  }

  const provider = usableText(rawBundle.provider) ?? "Unknown";
  const requestedProviderSymbol =
    normalizeTickerInput(rawBundle.providerSymbol) ??
    normalizeTickerInput(resolvedListing?.providerSymbol) ??
    normalizeTickerInput(resolvedListing?.ticker);

  if (!requestedProviderSymbol) {
    throw new AppError("Provider symbol is required for normalization.", 400, "INVALID_TICKER_INPUT");
  }

  const identity = rawBundle.identity ?? {};
  const quote = rawBundle.quote ?? {};
  const statements = rawBundle.statements ?? {};

  const identityName = usableText(identity.name);
  const identitySymbol = normalizeTickerInput(identity.providerSymbol ?? identity.ticker);

  const identityCheck = verifyProviderIdentity({
    identityName,
    identitySymbol,
    requestedProviderSymbol,
    resolvedListing
  });

  const userTicker =
    normalizeTickerInput(resolvedListing?.ticker) ??
    extractBaseTicker(requestedProviderSymbol) ??
    requestedProviderSymbol;

  const incomeStatements = normalizeAndSortStatements(
    statements.incomeStatements,
    (raw, currency, defaultCurrencySource) => ({
      revenue: parseFiniteNumber(raw.revenue),
      grossProfit: parseFiniteNumber(raw.grossProfit),
      operatingIncome: parseFiniteNumber(raw.operatingIncome),
      ebit: parseFiniteNumber(raw.ebit),
      ebitda: parseFiniteNumber(raw.ebitda),
      depreciationAndAmortization: parseFiniteNumber(raw.depreciationAndAmortization),
      interestExpense: parseFiniteNumber(raw.interestExpense),
      interestIncomeBank: parseFiniteNumber(raw.interestIncomeBank),
      nonInterestIncomeBank: parseFiniteNumber(raw.nonInterestIncomeBank),
      totalInterestExpense: parseFiniteNumber(raw.totalInterestExpense),
      netInterestIncome: parseFiniteNumber(raw.netInterestIncome),
      netInterestIncAfterLoanLossProv: parseFiniteNumber(raw.netInterestIncAfterLoanLossProv),
      loanLossProvision: parseFiniteNumber(raw.loanLossProvision),
      nonInterestExpenseBank: parseFiniteNumber(raw.nonInterestExpenseBank),
      netIncome: parseFiniteNumber(raw.netIncome),
      eps: parseFiniteNumber(raw.eps),
      dilutedShares: parseFiniteNumber(raw.dilutedShares),
      fieldMetadata: buildFieldMetadataMap(raw.fieldMetadata, INCOME_FIELD_UNITS, currency, defaultCurrencySource)
    })
  );

  const balanceSheets = normalizeAndSortStatements(
    statements.balanceSheets,
    (raw, currency, defaultCurrencySource) => ({
      totalAssets: parseFiniteNumber(raw.totalAssets),
      totalCurrentAssets: parseFiniteNumber(raw.totalCurrentAssets),
      totalLiabilities: parseFiniteNumber(raw.totalLiabilities),
      totalCurrentLiabilities: parseFiniteNumber(raw.totalCurrentLiabilities),
      totalShareholderEquity: parseFiniteNumber(raw.totalShareholderEquity),
      cashAndEquivalents: parseFiniteNumber(raw.cashAndEquivalents),
      totalDebt: parseFiniteNumber(raw.totalDebt),
      fieldMetadata: buildFieldMetadataMap(raw.fieldMetadata, BALANCE_FIELD_UNITS, currency, defaultCurrencySource)
    }),
    { isBalanceSheet: true }
  );

  const cashFlowStatements = normalizeAndSortStatements(
    statements.cashFlowStatements,
    (raw, currency, defaultCurrencySource) => ({
      operatingCashFlow: parseFiniteNumber(raw.operatingCashFlow),
      capitalExpenditures: parseFiniteNumber(raw.capitalExpenditures),
      freeCashFlow: parseFiniteNumber(raw.freeCashFlow),
      fieldMetadata: buildFieldMetadataMap(raw.fieldMetadata, CASH_FLOW_FIELD_UNITS, currency, defaultCurrencySource)
    })
  );

  const annualIncome = incomeStatements.filter((s) => s.periodType === "Annual");
  const annualBalance = balanceSheets.filter((s) => s.periodType === "Annual");
  const annualCashFlow = cashFlowStatements.filter((s) => s.periodType === "Annual");

  const latestIncome = annualIncome[0] ?? incomeStatements[0] ?? null;
  const latestBalance = annualBalance[0] ?? balanceSheets[0] ?? null;
  const latestFiscalDate = latestIncome?.fiscalDate ?? latestBalance?.fiscalDate ?? null;

  // Latest valid filingDate across all normalized statements (never using acceptedDate)
  const allFilingDates = [...incomeStatements, ...balanceSheets, ...cashFlowStatements]
    .map((statement) => statement?.filingDate)
    .filter((date) => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date));
  const latestFilingDate = allFilingDates.length
    ? allFilingDates.sort((left, right) => right.localeCompare(left))[0]
    : null;

  const summaryPeriodType = latestIncome?.periodType ?? latestBalance?.periodType ?? "Unknown";

  const availableAnnualPeriods = Math.max(
    new Set(annualIncome.map((s) => s.fiscalDate)).size,
    new Set(annualBalance.map((s) => s.fiscalDate)).size,
    new Set(annualCashFlow.map((s) => s.fiscalDate)).size
  );

  const providerIndustry = usableText(identity.industry);
  const providerSector = usableText(identity.sector);
  const industrySource = providerIndustry
    ? (usableText(identity.industrySource) ?? "PROVIDER_IDENTITY")
    : null;
  const sectorSource = providerSector
    ? (usableText(identity.sectorSource) ?? "PROVIDER_IDENTITY")
    : null;
  const { issuerType, issuerTypeBasis } = classifyIssuerType({
    verified: identityCheck.verified,
    industry: providerIndustry,
    sector: providerSector,
    incomeStatements
  });

  const normalized = {
    company: {
      name: identityName,
      ticker: userTicker,
      providerSymbol: requestedProviderSymbol,
      exchange: usableText(identity.exchange) ?? usableText(resolvedListing?.exchange),
      exchangeMic: normalizeExchangeMic(identity.exchangeMic) ?? normalizeExchangeMic(resolvedListing?.exchangeMic),
      country: usableText(identity.country) ?? usableText(resolvedListing?.country),
      currency: normalizeCurrencyCode(identity.currency) ?? normalizeCurrencyCode(resolvedListing?.currency),
      securityType: usableText(identity.securityType) ?? usableText(resolvedListing?.securityType),
      shareClass: usableText(identity.shareClass) ?? usableText(resolvedListing?.shareClass),
      isin: usableText(identity.isin) ?? usableText(resolvedListing?.isin),
      industry: providerIndustry,
      sector: providerSector,
      industrySource,
      sectorSource,
      issuerType,
      issuerTypeBasis
    },
    market: (() => {
      const quoteCurrency = normalizeCurrencyCode(quote.currency);
      const profileCurrency = normalizeCurrencyCode(identity.currency);
      const marketCurrency = quoteCurrency ?? profileCurrency;
      const marketCurrencySource = VALID_CURRENCY_SOURCES.has(quote.currencySource)
        ? quote.currencySource
        : quoteCurrency
          ? "QUOTE_REPORTED"
          : profileCurrency
            ? "PROFILE_FALLBACK"
            : "MISSING";
      return {
        price: parseFiniteNumber(quote.price) > 0 ? parseFiniteNumber(quote.price) : null,
        previousClose: parseFiniteNumber(quote.previousClose),
        marketCap: parseFiniteNumber(quote.marketCap),
        sharesOutstanding: parseFiniteNumber(quote.sharesOutstanding),
        ...(parseFiniteNumber(quote.sharesOutstanding) !== null && normalizeIsoDate(quote.sharesOutstandingAsOf)
          ? { sharesOutstandingAsOf: normalizeIsoDate(quote.sharesOutstandingAsOf) } : {}),
        currency: marketCurrency,
        priceTimestamp: normalizeIsoDateTime(quote.priceTimestamp),
        isDelayed: typeof quote.isDelayed === "boolean" ? quote.isDelayed : null,
        fieldMetadata: buildFieldMetadataMap(
          quote.fieldMetadata,
          MARKET_FIELD_UNITS,
          marketCurrency,
          marketCurrencySource
        )
      };
    })(),
    statements: {
      incomeStatements,
      balanceSheets,
      cashFlowStatements
    },
    periods: {
      latestFiscalDate,
      latestFilingDate,
      periodType: summaryPeriodType,
      availableAnnualPeriods
    },
    metadata: {
      provider,
      providerSymbol: requestedProviderSymbol,
      retrievedAt: normalizeIsoDateTime(rawBundle.retrievedAt) ?? new Date().toISOString(),
      providerIdentity: {
        verified: identityCheck.verified,
        provider,
        providerSymbol: identityCheck.providerSymbol,
        companyName: identityCheck.companyName
      },
      completeness: {
        status: "INCOMPLETE",
        complete: false,
        requiredForAnalysis: false,
        missingRequiredFields: [],
        missingOptionalFields: [],
        calculationGaps: []
      }
    }
  };

  normalized.metadata.completeness = validateFinancialCompleteness(normalized);
  normalized.periods.selectedFiscalDate = normalized.metadata.completeness.selectedFiscalDate ?? null;
  try {
    const validated = validateNormalizedFinancialData(normalized);
    diagnostic("acquisition", { stage: "schema", outcome: "success" });
    return validated;
  } catch (error) {
    if (error instanceof ZodError) {
      diagnostic("acquisition", { stage: "schema", outcome: "failure", reason: "schema" });
      throw new AppError(
        "Normalized financial data failed schema validation.",
        502,
        "MALFORMED_PROVIDER_RESPONSE"
      );
    }
    throw error;
  }
};
