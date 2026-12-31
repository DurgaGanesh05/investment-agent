import { diagnostic, diagnosticNow, diagnosticElapsed } from "../utils/diagnostics.js";
import { isDeepStrictEqual } from "node:util";
import { createHmac, randomBytes } from "node:crypto";
import { env } from "../config/env.js";
import { AppError } from "../utils/appError.js";
import { logger } from "../utils/logger.js";
import { FINANCIAL_PROVIDER_SOURCE } from "./providers/indianApiProvider.js";
import { indianApiConfigurationKey, assertIndianApiConfiguration } from "./providers/indianApiConfiguration.js";
import { indianApiFinancialAdapter, assertIndianApiStockStructure } from "./providers/indianApiFinancialAdapter.js";
import { readVerifiedIndianApiStock } from "./providers/indianApiDiscoveryProvider.js";
import { ResearchFinancialProjectionSchema } from "../schemas/normalizedFinancialSchemas.js";
import { normalizeFinancialBundle } from "./financial/financialNormalizationService.js";
import {
  selectAnnualPeriods
} from "./financial/financialCompletenessValidator.js";
import {
  resolveCompany,
  resolveCompanyToTicker
} from "./companyResolution/companyResolutionService.js";
import { normalizeCompanyName, normalizeTickerInput } from "./companyResolution/companyNameNormalizer.js";
import { areConsecutiveAnnualFiscalDates } from "./financialMetricsService.js";

// Process-local LRU-ish cache: Map preserves insertion order.
// On read/write, a key is moved to the newest position. When size exceeds
// MAX_FINANCIAL_CACHE_ENTRIES, the oldest entry is evicted. No Redis/DB.
const cache = new Map();
const inFlightRequests = new Map();
// Bounded identity-only associations; payloads remain solely in the financial cache.
const identityIndex = new Map();
const identityKeySecret = randomBytes(32);
export const MAX_VERIFIED_IDENTITY_ENTRIES = 256;
export const verifiedIdentityKey = (input) => {
  if (typeof input !== "string" || !input.trim()) return null;
  return createHmac("sha256", identityKeySecret).update(JSON.stringify([
    input.trim(), indianApiConfigurationKey()
  ])).digest("hex");
};
let diagnosticOperationId = 0;
export const MAX_FINANCIAL_CACHE_ENTRIES = 256;

export { resolveCompany, resolveCompanyToTicker };

const parseNumber = (val) => {
  if (val === null || val === undefined || val === "" || val === "None" || val === "null") {
    return null;
  }
  const parsed = Number(val);
  return Number.isFinite(parsed) ? parsed : null;
};

const usableText = (val) => {
  if (typeof val !== "string") {
    return null;
  }
  const trimmed = val.trim();
  if (!trimmed || trimmed === "None" || trimmed === "null") {
    return null;
  }
  return trimmed;
};

const usableFiscalDate = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value
    ? null
    : value;
};

const isFiniteNumber = (value) => typeof value === "number" && Number.isFinite(value);

// Research requires the inputs used by every current metric: quote price for
// P/E, and one aligned annual income/balance period containing revenue,
// netIncome, eps, totalAssets, totalLiabilities, and cashAndEquivalents.
// Market cap, exchange, currency, and older periods remain optional here.
export const assessFinancialDataCompleteness = (financialData) => {
  const missingFields = [];
  const company = financialData?.company ?? {};
  const market = financialData?.market ?? {};
  const financials = financialData?.financials ?? {};
  const latestPeriod = Array.isArray(financials.annualPeriods)
    ? financials.annualPeriods[0]
    : null;

  const issuerType = company.issuerType;
  const isBankIssuer = issuerType === "BANK";
  const isCorporateIssuer = issuerType === "CORPORATE";
  const providerName =
    usableText(financialData?.metadata?.source) ??
    usableText(financialData?.metadata?.provider);
  const isVerifiedIndianApiCorporate =
    isCorporateIssuer &&
    providerName === "IndianAPI" &&
    financialData?.metadata?.providerIdentity?.verified === true;
  if (!isBankIssuer && !isCorporateIssuer) {
    missingFields.push("company.issuerType");
  }

  if (!usableText(company.name)) missingFields.push("company.name");
  if (!usableText(company.ticker)) missingFields.push("company.ticker");
  if (!isFiniteNumber(market.price) || market.price <= 0) missingFields.push("market.price");
  const requiredPeriodFields = isBankIssuer
    ? [
        "interestIncomeBank",
        "netInterestIncome",
        "netIncome",
        "eps",
        "totalAssets",
        "totalLiabilities",
        "totalShareholderEquity"
      ]
    : isVerifiedIndianApiCorporate
      ? ["revenue", "netIncome", "eps", "totalAssets", "totalLiabilities"]
      : ["revenue", "netIncome", "eps", "totalAssets", "totalLiabilities", "cashAndEquivalents"];
  if (!latestPeriod) {
    missingFields.push("financials.annualPeriods");
  } else {
    for (const field of requiredPeriodFields) {
      if (!isFiniteNumber(latestPeriod[field])) {
        missingFields.push(`financials.annualPeriods[0].${field}`);
      }
    }
  }

  const marketCurrency = usableText(market.currency)?.toUpperCase() ?? null;
  const periodCurrency = usableText(latestPeriod?.currency)?.toUpperCase() ?? null;
  const existingGaps = financialData?.metadata?.completeness?.calculationGaps;
  const hasCurrencyMismatch = Boolean(
    (marketCurrency && periodCurrency && marketCurrency !== periodCurrency) ||
    (Array.isArray(existingGaps) && existingGaps.some((gap) => typeof gap === "string" && gap.includes("currency mismatch")))
  );
  if (hasCurrencyMismatch) {
    missingFields.push("currency.compatibility");
  }
  const isOlderPeriodFallbackNotice = (gap) =>
    typeof gap === "string" &&
    gap.startsWith("crossStatementAlignment (newest fiscalDate ") &&
    gap.includes("had no compatible pair; selected ");

  const hasCrossStatementIncompatibility = Boolean(
    Array.isArray(existingGaps) &&
    existingGaps.some(
      (gap) =>
        typeof gap === "string" &&
        gap.startsWith("crossStatementAlignment (") &&
        !isOlderPeriodFallbackNotice(gap)
    )
  );
  if (hasCrossStatementIncompatibility) {
    missingFields.push("statements.crossStatementAlignment");
  }

  const periodCount = Array.isArray(financials.annualPeriods) ? financials.annualPeriods.length : 0;
  const historicalDataStatus =
    periodCount >= 2 ? "MULTI_PERIOD" : periodCount === 1 ? "SINGLE_PERIOD_ONLY" : "UNAVAILABLE";

  const coreAnalysisAvailable = missingFields.length === 0;
  const normalizedStatus = financialData?.metadata?.completeness?.normalizedStatus ?? null;
  const consolidationCompatibility =
    financialData?.metadata?.completeness?.consolidationCompatibility ??
    (typeof latestPeriod?.consolidated === "boolean" ? "VERIFIED_COMPATIBLE" : "UNVERIFIED_UNKNOWN");
  const rawAlignmentStatus = financialData?.metadata?.completeness?.alignmentVerificationStatus ?? null;
  const alignmentVerificationStatus =
    hasCrossStatementIncompatibility || consolidationCompatibility === "INCOMPATIBLE"
      ? "INCOMPATIBLE"
      : coreAnalysisAvailable &&
          consolidationCompatibility === "VERIFIED_COMPATIBLE" &&
          (rawAlignmentStatus ? rawAlignmentStatus === "VERIFIED" : latestPeriod?.alignmentVerificationStatus === "VERIFIED")
        ? "VERIFIED"
        : "UNVERIFIED";

  const status = !coreAnalysisAvailable
    ? "INCOMPLETE"
    : normalizedStatus === "PARTIAL" ||
        consolidationCompatibility !== "VERIFIED_COMPATIBLE" ||
        alignmentVerificationStatus !== "VERIFIED"
      ? "PARTIAL"
      : "COMPLETE";

  const sortedPeriods = periodCount >= 2
    ? [...financials.annualPeriods].sort((a, b) => (b?.fiscalDate ?? "").localeCompare(a?.fiscalDate ?? ""))
    : [];
  const companyCurrency = usableText(company.currency)?.toUpperCase() ?? null;
  let hasVerifiedGrowthPair = false;
  for (let i = 0; i + 1 < sortedPeriods.length; i++) {
    const curr = sortedPeriods[i];
    const prev = sortedPeriods[i + 1];
    if (!curr || !prev) continue;
    if (curr.periodType !== "Annual" || prev.periodType !== "Annual") continue;
    if (curr.alignmentVerificationStatus !== "VERIFIED" || prev.alignmentVerificationStatus !== "VERIFIED") continue;
    if (typeof curr.consolidated !== "boolean" || typeof prev.consolidated !== "boolean" || curr.consolidated !== prev.consolidated) {
      continue;
    }
    const currDate = usableFiscalDate(curr.fiscalDate);
    const prevDate = usableFiscalDate(prev.fiscalDate);
    if (!areConsecutiveAnnualFiscalDates(currDate, prevDate)) continue;
    const currCur = Object.hasOwn(curr, "currency") ? usableText(curr.currency)?.toUpperCase() ?? null : companyCurrency;
    const prevCur = Object.hasOwn(prev, "currency") ? usableText(prev.currency)?.toUpperCase() ?? null : companyCurrency;
    if (!currCur || !prevCur || currCur !== prevCur) continue;
    hasVerifiedGrowthPair = true;
    break;
  }

  const historicalGrowthAvailable =
    !hasCurrencyMismatch &&
    alignmentVerificationStatus === "VERIFIED" &&
    hasVerifiedGrowthPair;

  return {
    status,
    complete: coreAnalysisAvailable,
    coreAnalysisAvailable,
    alignmentVerificationStatus,
    consolidationCompatibility,
    missingFields,
    historicalDataStatus,
    historicalGrowthAvailable,
    ...(normalizedStatus ? { normalizedStatus } : {}),
    ...(Array.isArray(financialData?.metadata?.completeness?.missingOptionalFields)
      ? { missingOptionalFields: financialData.metadata.completeness.missingOptionalFields }
      : {}),
    ...(Array.isArray(existingGaps) ? { calculationGaps: existingGaps } : {})
  };
};

export const assertCompleteFinancialData = (financialData) => {
  const completeness = assessFinancialDataCompleteness(financialData);
  if (!completeness.complete) {
    const error = new AppError(
      `Required financial data is incomplete: ${completeness.missingFields.join(", ")}.`,
      502,
      "FINANCIAL_DATA_INCOMPLETE"
    );
    error.ticker = financialData?.company?.ticker ?? null;
    error.missingFields = completeness.missingFields;
    throw error;
  }
  return financialData;
};

// Research can describe partial coverage, but never accept contradictory
// statements, incompatible currencies, or an unidentified issuer type.
const assertFinancialProjection = data => {
  if (!ResearchFinancialProjectionSchema.safeParse(data).success) {
    throw new AppError("The financial data is incomplete for this request.", 502, "FINANCIAL_DATA_INCOMPLETE");
  }
  return data;
};

export const assertResearchFinancialReadiness = (financialData) => {
  assertFinancialProjection(financialData);
  const completeness = assessFinancialDataCompleteness(financialData);
  const blocking = completeness.missingFields.filter(field =>
    !field.startsWith('financials.annualPeriods') && field !== 'market.price');
  if (blocking.length) return assertCompleteFinancialData(financialData);
  return financialData;
};

const normalizedCompanyNameKeys = (value) => {
  if (typeof value !== "string" || !value.trim()) return new Set();
  try {
    return new Set(normalizeCompanyName(value).keys.map((key) => key.value));
  } catch {
    return new Set();
  }
};

const providerCompanyMatchesExpectedIdentity = (providerName, expectedName) => {
  const providerKeys = normalizedCompanyNameKeys(providerName);
  const expectedKeys = normalizedCompanyNameKeys(expectedName);
  return [...providerKeys].some((key) => expectedKeys.has(key));
};

const assertProviderIdentityMatches = (financialData, expectedIdentity) => {
  const expectedProvider = usableText(expectedIdentity?.providerSource);
  if (expectedProvider) {
    const actualProvider =
      usableText(financialData?.metadata?.providerIdentity?.provider) ??
      usableText(financialData?.metadata?.source);
    if (actualProvider !== expectedProvider) {
      throw new AppError(
        `Financial data provider "${actualProvider ?? "unknown"}" does not match expected provider "${expectedProvider}".`,
        502,
        "PROVIDER_IDENTITY_MISMATCH"
      );
    }
  }

  const providerVerificationRequired = expectedIdentity?.verified === true || expectedIdentity?.providerVerified === true;
  if (!providerVerificationRequired) return financialData;

  const providerIdentity = financialData?.metadata?.providerIdentity;
  if (!providerIdentity?.verified) {
    throw new AppError(
      "Financial data provider could not independently verify the resolved company identity.",
      502,
      "PROVIDER_IDENTITY_UNVERIFIED"
    );
  }

  if (
    normalizeTickerInput(providerIdentity.ticker) !== normalizeTickerInput(expectedIdentity.ticker) ||
    !providerCompanyMatchesExpectedIdentity(providerIdentity.companyName, expectedIdentity.canonicalName)
  ) {
    throw new AppError(
      "Financial data provider identity does not match the resolved company.",
      502,
      "PROVIDER_IDENTITY_MISMATCH"
    );
  }

  return financialData;
};

// Cache eligibility is independent of consumer-specific completeness.
// Provider labels are consistency checks, not proof of a custom adapter's origin.
const assertCacheSnapshotIntegrity = (data, ticker, adapter) => {
  const identity = data?.metadata?.providerIdentity;
  if (!identity?.verified || !usableText(identity.companyName)) {
    throw new AppError("Financial data provider identity is unverified.", 502, "PROVIDER_IDENTITY_UNVERIFIED");
  }
  if (
    normalizeTickerInput(identity.ticker) !== ticker ||
    normalizeTickerInput(data?.company?.ticker) !== ticker ||
    !providerCompanyMatchesExpectedIdentity(identity.companyName, data?.company?.name)
  ) {
    throw new AppError("Financial data provider identity does not match the requested listing.", 502, "PROVIDER_IDENTITY_MISMATCH");
  }
  const source = usableText(data?.metadata?.source);
  const declared = usableText(adapter?.providerName);
  if (!source || usableText(identity.provider) !== source || (declared && declared !== source)) {
    throw new AppError("Financial data provider does not match the selected adapter.", 502, "PROVIDER_IDENTITY_MISMATCH");
  }
  return assertFinancialProjection(data);
};

/**
 * Confirms that normalized provider data belongs to the resolution supplied to
 * the research workflow. Directory-backed resolutions additionally require the
 * provider company name to match the canonical directory issuer. Unknown direct
 * tickers have no invented canonical name; their provider identity must match
 * the returned financial company identity instead.
 */
export const assertFinancialDataMatchesResolution = (financialData, resolution) => {
  const ticker = normalizeTickerInput(resolution?.ticker);
  const companyTicker = normalizeTickerInput(financialData?.company?.ticker);
  const providerIdentity = financialData?.metadata?.providerIdentity;

  if (!ticker || companyTicker !== ticker) {
    throw new AppError(
      "Financial data does not belong to the resolved company listing.",
      502,
      "PROVIDER_IDENTITY_MISMATCH"
    );
  }

  if (!providerIdentity?.verified) {
    throw new AppError(
      "Financial data provider could not independently verify the resolved company identity.",
      502,
      "PROVIDER_IDENTITY_UNVERIFIED"
    );
  }

  if (
    normalizeTickerInput(providerIdentity.ticker) !== ticker ||
    !providerCompanyMatchesExpectedIdentity(providerIdentity.companyName, financialData?.company?.name)
  ) {
    throw new AppError(
      "Financial data provider identity does not match the resolved company.",
      502,
      "PROVIDER_IDENTITY_MISMATCH"
    );
  }

  if (resolution?.directoryVerified === true || resolution?.verified === true) {
    return assertProviderIdentityMatches(financialData, {
      ...resolution,
      verified: true,
      ticker
    });
  }

  return financialData;
};

const annualStatementsByDate = (statements) => {
  const byDate = new Map();
  for (const statement of statements) {
    const date = usableFiscalDate(statement?.date ?? statement?.fiscalDateEnding);
    if (!date || (statement?.period && statement.period !== "FY" && statement.period !== "Annual")) {
      continue;
    }
    // Provider order is authoritative for duplicate dates, making this deterministic.
    if (!byDate.has(date)) byDate.set(date, { ...statement, date, fiscalDateEnding: date });
  }
  return byDate;
};

const safeCacheLog = (event, meta) => {
  try {
    logger.debug(event, meta);
  } catch {
    // Logging failures must never affect financial-data requests or cache cleanup.
  }
};

const safeProviderLog = (level, event, meta) => {
  try {
    logger[level](event, meta);
  } catch {
    // Logging failures must never affect provider calls, errors, or in-flight cleanup.
  }
};

const toElapsedMs = (startedAtNs) => {
  const elapsedNs = process.hrtime.bigint() - startedAtNs;
  return Math.max(0, Math.round((Number(elapsedNs) / 1_000_000) * 100) / 100);
};

const setCacheEntry = (ticker, entry, { provider } = {}) => {
  entry.generation = Symbol();
  if (cache.has(ticker)) {
    cache.delete(ticker);
  }
  cache.set(ticker, entry);
  while (cache.size > MAX_FINANCIAL_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    const evictedProvider = cache.get(oldestKey)?.provider ?? provider;
    cache.delete(oldestKey);
    safeCacheLog("financial_cache_evicted", {
      provider: evictedProvider,
      cacheSize: cache.size,
      maxEntries: MAX_FINANCIAL_CACHE_ENTRIES
    });
  }
};

const getCachedData = (ticker, { provider, ticker: symbol } = {}) => {
  const cached = cache.get(ticker);
  if (!cached) {
    safeCacheLog("financial_cache_miss", {
      provider,
      ticker: symbol,
      cacheSize: cache.size
    });
    return null;
  }

  if (Date.now() >= cached.expiresAt) {
    cache.delete(ticker);
    safeCacheLog("financial_cache_expired", {
      provider,
      ticker: symbol,
      cacheSize: cache.size
    });
    return null;
  }

  cache.delete(ticker);
  cache.set(ticker, cached);
  safeCacheLog("financial_cache_hit", {
    provider,
    ticker: symbol,
    cacheSize: cache.size
  });
  return cached.data;
};

const extractStatementMetadata = (statement, extra = {}) => {
  if (!statement || typeof statement !== "object") return null;
  return {
    fiscalDate: statement.fiscalDate ?? null,
    filingDate: statement.filingDate ?? null,
    acceptedDate: statement.acceptedDate ?? null,
    reportingPeriodStart: statement.reportingPeriodStart ?? null,
    reportingPeriodEnd: statement.reportingPeriodEnd ?? null,
    financialYear: statement.financialYear ?? null,
    consolidated: typeof statement.consolidated === "boolean" ? statement.consolidated : null,
    sourceUrl: statement.sourceUrl ?? null,
    ...extra
  };
};

const isIsoDateString = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

const deriveSelectedPeriodLatestFilingDate = (selected) => {
  if (!selected || typeof selected !== "object") return null;

  const candidates = [
    selected.incomeStatement?.filingDate,
    selected.balanceStatement?.filingDate,
    selected.cashFlowStatement && selected.cashFlowAlignment?.usable === true
      ? selected.cashFlowStatement.filingDate
      : null
  ].filter(isIsoDateString);

  if (candidates.length === 0) return null;
  return candidates.sort((left, right) => right.localeCompare(left))[0];
};

const toLegacyFinancialDataView = (normalized, requestedTicker) => {
  const selection = selectAnnualPeriods({
    incomeStatements: normalized.statements?.incomeStatements ?? [],
    balanceSheets: normalized.statements?.balanceSheets ?? [],
    cashFlowStatements: normalized.statements?.cashFlowStatements ?? []
  });

  const annualPeriods = selection.selectedPeriods.slice(0, 5).map((selected) => {
    const {
      fiscalDate,
      incomeStatement,
      balanceStatement,
      cashFlowStatement,
      rawCashFlow,
      alignment,
      cashFlowAlignment,
      reportingBasis,
      selectionReason
    } = selected;

    return {
      fiscalDate,
      periodType: "Annual",
      currency: incomeStatement.currency ?? null,
      alignmentVerificationStatus: alignment.alignmentVerificationStatus,
      reportingBasis,
      selectionReason,
      consolidated:
        alignment.consolidationCompatibility === "VERIFIED_COMPATIBLE"
          ? incomeStatement.consolidated
          : null,
      fieldMetadata: {
        ...(incomeStatement.fieldMetadata ?? {}),
        ...(balanceStatement.fieldMetadata ?? {}),
        ...(cashFlowStatement?.fieldMetadata ?? {})
      },
      revenue: incomeStatement.revenue ?? null,
      grossProfit: incomeStatement.grossProfit ?? null,
      operatingIncome: incomeStatement.operatingIncome ?? null,
      ebit: incomeStatement.ebit ?? null,
      ebitda: incomeStatement.ebitda ?? null,
      depreciationAndAmortization: incomeStatement.depreciationAndAmortization ?? null,
      interestExpense: incomeStatement.interestExpense ?? null,
      interestIncomeBank: incomeStatement.interestIncomeBank ?? null,
      nonInterestIncomeBank: incomeStatement.nonInterestIncomeBank ?? null,
      totalInterestExpense: incomeStatement.totalInterestExpense ?? null,
      netInterestIncome: incomeStatement.netInterestIncome ?? null,
      netInterestIncAfterLoanLossProv: incomeStatement.netInterestIncAfterLoanLossProv ?? null,
      loanLossProvision: incomeStatement.loanLossProvision ?? null,
      nonInterestExpenseBank: incomeStatement.nonInterestExpenseBank ?? null,
      netIncome: incomeStatement.netIncome ?? null,
      eps: incomeStatement.eps ?? null,
      dilutedShares: incomeStatement.dilutedShares ?? null,
      totalAssets: balanceStatement.totalAssets ?? null,
      totalCurrentAssets: balanceStatement.totalCurrentAssets ?? null,
      totalLiabilities: balanceStatement.totalLiabilities ?? null,
      totalCurrentLiabilities: balanceStatement.totalCurrentLiabilities ?? null,
      totalShareholderEquity: balanceStatement.totalShareholderEquity ?? null,
      cashAndEquivalents: balanceStatement.cashAndEquivalents ?? null,
      totalDebt: balanceStatement.totalDebt ?? null,
      operatingCashFlow: cashFlowStatement?.operatingCashFlow ?? null,
      capitalExpenditures: cashFlowStatement?.capitalExpenditures ?? null,
      freeCashFlow: cashFlowStatement?.freeCashFlow ?? null,
      incomeStatement: extractStatementMetadata(incomeStatement),
      balanceSheet: extractStatementMetadata(balanceStatement),
      cashFlowStatement: rawCashFlow
        ? extractStatementMetadata(rawCashFlow, { usable: Boolean(cashFlowAlignment?.usable) })
        : null
    };
  });

  const balanceSheetAnnualPeriods = (selection.selectedBalanceSheets ?? [])
    .slice(0, 5)
    .map(({ fiscalDate, balanceStatement, reportingBasis, balConflict, balConflictReason }) => ({
      fiscalDate,
      periodType: "Annual",
      currency: balanceStatement.currency ?? null,
      reportingBasis,
      consolidated: typeof balanceStatement.consolidated === "boolean" ? balanceStatement.consolidated : null,
      ...(balConflict ? { balConflict: true, ...(balConflictReason ? { balConflictReason } : {}) } : {}),
      fieldMetadata: balanceStatement.fieldMetadata ?? {},
      totalAssets: balanceStatement.totalAssets ?? null,
      totalCurrentAssets: balanceStatement.totalCurrentAssets ?? null,
      totalLiabilities: balanceStatement.totalLiabilities ?? null,
      totalCurrentLiabilities: balanceStatement.totalCurrentLiabilities ?? null,
      totalShareholderEquity: balanceStatement.totalShareholderEquity ?? null,
      cashAndEquivalents: balanceStatement.cashAndEquivalents ?? null,
      totalDebt: balanceStatement.totalDebt ?? null,
      balanceSheet: extractStatementMetadata(balanceStatement)
    }));

  const latestPeriod = annualPeriods[0] ?? null;
  const providerCompleteness = normalized.metadata?.completeness ?? {};
  const gaps = Array.isArray(providerCompleteness.calculationGaps) ? providerCompleteness.calculationGaps : [];
  const hasCurrencyMismatch = gaps.some((gap) => typeof gap === "string" && gap.includes("currency mismatch"));
  const missingRequired = Array.isArray(providerCompleteness.missingRequiredFields)
    ? [...providerCompleteness.missingRequiredFields]
    : [];
  if (hasCurrencyMismatch && !missingRequired.includes("currency.compatibility")) {
    missingRequired.push("currency.compatibility");
  }

  const requiredComplete = Boolean(providerCompleteness.requiredForAnalysis) && !hasCurrencyMismatch;

  const result = {
    company: {
      name: normalized.company?.name ?? null,
      ticker: requestedTicker,
      providerSymbol: normalized.company?.providerSymbol ?? requestedTicker,
      exchange: normalized.company?.exchange ?? null,
      country: normalized.company?.country ?? null,
      currency: normalized.company?.currency ?? null,
      securityType: normalized.company?.securityType ?? null,
      isin: normalized.company?.isin ?? null,
      industry: normalized.company?.industry ?? null,
      sector: normalized.company?.sector ?? null,
      industrySource: normalized.company?.industrySource ?? null,
      sectorSource: normalized.company?.sectorSource ?? null,
      issuerType: normalized.company?.issuerType ?? "UNKNOWN",
      issuerTypeBasis: normalized.company?.issuerTypeBasis ?? null
    },
    market: {
      price: normalized.market?.price ?? null,
      previousClose: normalized.market?.previousClose ?? null,
      marketCap: normalized.market?.marketCap ?? null,
      sharesOutstanding: normalized.market?.sharesOutstanding ?? null,
      ...(normalized.market?.sharesOutstandingAsOf ? { sharesOutstandingAsOf: normalized.market.sharesOutstandingAsOf } : {}),
      currency: normalized.market?.currency ?? null,
      priceTimestamp: normalized.market?.priceTimestamp ?? null,
      ...(normalized.market?.fieldMetadata ? { fieldMetadata: normalized.market.fieldMetadata } : {})
    },
    financials: {
      revenue: latestPeriod?.revenue ?? null,
      grossProfit: latestPeriod?.grossProfit ?? null,
      operatingIncome: latestPeriod?.operatingIncome ?? null,
      ebit: latestPeriod?.ebit ?? null,
      ebitda: latestPeriod?.ebitda ?? null,
      depreciationAndAmortization: latestPeriod?.depreciationAndAmortization ?? null,
      interestExpense: latestPeriod?.interestExpense ?? null,
      interestIncomeBank: latestPeriod?.interestIncomeBank ?? null,
      nonInterestIncomeBank: latestPeriod?.nonInterestIncomeBank ?? null,
      totalInterestExpense: latestPeriod?.totalInterestExpense ?? null,
      netInterestIncome: latestPeriod?.netInterestIncome ?? null,
      netInterestIncAfterLoanLossProv: latestPeriod?.netInterestIncAfterLoanLossProv ?? null,
      loanLossProvision: latestPeriod?.loanLossProvision ?? null,
      nonInterestExpenseBank: latestPeriod?.nonInterestExpenseBank ?? null,
      netIncome: latestPeriod?.netIncome ?? null,
      eps: latestPeriod?.eps ?? null,
      dilutedShares: latestPeriod?.dilutedShares ?? null,
      totalAssets: latestPeriod?.totalAssets ?? null,
      totalCurrentAssets: latestPeriod?.totalCurrentAssets ?? null,
      totalLiabilities: latestPeriod?.totalLiabilities ?? null,
      totalCurrentLiabilities: latestPeriod?.totalCurrentLiabilities ?? null,
      totalShareholderEquity: latestPeriod?.totalShareholderEquity ?? null,
      cashAndEquivalents: latestPeriod?.cashAndEquivalents ?? null,
      totalDebt: latestPeriod?.totalDebt ?? null,
      operatingCashFlow: latestPeriod?.operatingCashFlow ?? null,
      capitalExpenditures: latestPeriod?.capitalExpenditures ?? null,
      freeCashFlow: latestPeriod?.freeCashFlow ?? null,
      ...(latestPeriod?.fieldMetadata ? { fieldMetadata: latestPeriod.fieldMetadata } : {}),
      annualPeriods,
      ...(balanceSheetAnnualPeriods.length > 0 ? { balanceSheetAnnualPeriods } : {})
    },
    periods: {
      fiscalDate: latestPeriod?.fiscalDate ?? null,
      latestAvailableFiscalDate: normalized.periods?.latestFiscalDate ?? null,
      latestFilingDate: deriveSelectedPeriodLatestFilingDate(selection.newestSelected),
      periodType: latestPeriod ? "Annual" : (normalized.periods?.periodType ?? "Unknown")
    },
    metadata: {
      source: normalized.metadata?.provider ?? FINANCIAL_PROVIDER_SOURCE,
      retrievedAt: normalized.metadata?.retrievedAt ?? new Date().toISOString(),
      providerIdentity: {
        verified: normalized.metadata?.providerIdentity?.verified === true,
        ticker: normalized.metadata?.providerIdentity?.providerSymbol ?? null,
        companyName: normalized.metadata?.providerIdentity?.companyName ?? null,
        provider: normalized.metadata?.provider ?? FINANCIAL_PROVIDER_SOURCE
      },
      completeness: {
        status: requiredComplete ? "COMPLETE" : "INCOMPLETE",
        complete: requiredComplete,
        coreAnalysisAvailable: requiredComplete,
        missingFields: missingRequired,
        consolidationCompatibility: providerCompleteness.consolidationCompatibility ?? "UNVERIFIED_UNKNOWN",
        alignmentVerificationStatus: providerCompleteness.alignmentVerificationStatus ?? "UNVERIFIED",
        ...(providerCompleteness.reportingBasis ? { reportingBasis: providerCompleteness.reportingBasis } : {}),
        ...(providerCompleteness.selectionReason ? { selectionReason: providerCompleteness.selectionReason } : {}),
        ...(providerCompleteness.selectedFiscalDate ? { selectedFiscalDate: providerCompleteness.selectedFiscalDate } : {}),
        normalizedStatus: providerCompleteness.status ?? (requiredComplete ? "COMPLETE" : "INCOMPLETE"),
        missingOptionalFields: Array.isArray(providerCompleteness.missingOptionalFields)
          ? providerCompleteness.missingOptionalFields
          : [],
        calculationGaps: gaps
      }
    }
  };

  // Re-run shared completeness assessment to guarantee consistent missingFields
  const assessed = assessFinancialDataCompleteness(result);
  result.metadata.completeness = {
    ...result.metadata.completeness,
    status: assessed.status,
    complete: assessed.complete,
    coreAnalysisAvailable: assessed.coreAnalysisAvailable,
    alignmentVerificationStatus: assessed.alignmentVerificationStatus,
    consolidationCompatibility: assessed.consolidationCompatibility,
    missingFields: assessed.missingFields,
    historicalDataStatus: assessed.historicalDataStatus,
    historicalGrowthAvailable: assessed.historicalGrowthAvailable
  };

  return result;
};

const customAdapterNamespaces = new WeakMap();
let nextCustomAdapterId = 0;

const getAdapterCacheNamespace = (adapter) => {
  if (adapter === indianApiFinancialAdapter) {
    return `${indianApiFinancialAdapter.providerName}:${indianApiConfigurationKey()}`;
  }
  let namespace = customAdapterNamespaces.get(adapter);
  if (!namespace) {
    namespace = `\u0000custom:${++nextCustomAdapterId}`;
    customAdapterNamespaces.set(adapter, namespace);
  }
  return namespace;
};

const FINANCIAL_ADAPTER_REGISTRY = new Map([
  [indianApiFinancialAdapter.providerName, indianApiFinancialAdapter]
]);

const resolveFinancialAdapter = (options = {}) => {
  const explicitAdapter = options.adapter;
  const expectedProvider = usableText(options.expectedIdentity?.providerSource);

  if (explicitAdapter !== undefined) {
    if (
      !explicitAdapter ||
      typeof explicitAdapter !== "object" ||
      typeof explicitAdapter.fetchFinancialBundle !== "function"
    ) {
      throw new AppError("Financial provider adapter is invalid.", 500, "INVALID_PROVIDER_ADAPTER");
    }
    const adapterProviderName = usableText(explicitAdapter.providerName);
    if (expectedProvider && adapterProviderName !== expectedProvider) {
      throw new AppError(
        `Explicit financial adapter "${adapterProviderName ?? "unspecified"}" does not match expected provider "${expectedProvider}".`,
        500,
        "INVALID_PROVIDER_ADAPTER"
      );
    }
    return explicitAdapter;
  }

  if (expectedProvider) {
    const registered = FINANCIAL_ADAPTER_REGISTRY.get(expectedProvider);
    if (!registered) {
      throw new AppError(
        `Unknown financial provider "${expectedProvider}".`,
        500,
        "INVALID_PROVIDER_ADAPTER"
      );
    }
    return registered;
  }

  return indianApiFinancialAdapter;
};

/**
 * Retrieves and normalizes financial data for a ticker through the
 * provider-independent adapter and normalization pipeline.
 */
export const getFinancialData = async (symbol, options = {}) => {
  if (typeof symbol !== "string" || !symbol.trim()) {
    throw new AppError("Ticker symbol is required.", 400);
  }

  const ticker = normalizeTickerInput(symbol);
  if (!ticker) {
    throw new AppError("Ticker symbol is invalid.", 400, "INVALID_TICKER_INPUT");
  }
  const ttl = options.ttl ?? env.financialCacheTtlMs;
  const adapter = resolveFinancialAdapter(options);
  const configurationKey = adapter === indianApiFinancialAdapter ? indianApiConfigurationKey() : null;
  let verifiedPayload;
  if (options.verifiedStock !== undefined) {
    if (adapter !== indianApiFinancialAdapter) {
      throw new AppError("Verified IndianAPI stock cannot be used with a custom adapter.", 500, "INVALID_PROVIDER_ADAPTER");
    }
    let stock;
    try {
      stock = readVerifiedIndianApiStock(options.verifiedStock, ticker, options.expectedIdentity);
      assertIndianApiStockStructure(stock.payload);
      verifiedPayload = stock.payload;
      if (options.companyName && !providerCompanyMatchesExpectedIdentity(stock.canonicalName, options.companyName)) {
        throw new AppError("Verified IndianAPI stock does not match the requested company.", 502, "PROVIDER_IDENTITY_MISMATCH");
      }
      diagnostic("acquisition", { stage: "capability", outcome: "success" });
    } catch (error) {
      diagnostic("acquisition", { stage: "capability", outcome: "failure" });
      throw error;
    }
  }
  const providerName = usableText(adapter.providerName) ?? "CUSTOM_UNSPECIFIED";
  const cacheKey = `${getAdapterCacheNamespace(adapter)}::${ticker}`;

  const cacheStarted = diagnosticNow();
  const cached = getCachedData(cacheKey, { provider: providerName, ticker });
  diagnostic("acquisition", { stage: "cache", outcome: cached ? "hit" : "miss", durationMs: diagnosticElapsed(cacheStarted) });
  if (cached) {
    assertCacheSnapshotIntegrity(cached, ticker, adapter);
    assertProviderIdentityMatches(cached, options.expectedIdentity);
    return structuredClone(cached);
  }

  const adapterOptions = {
    ...(options.verifiedStock !== undefined ? { verifiedStock: options.verifiedStock } : {}),
    ...(options.expectedIdentity !== undefined ? { expectedIdentity: options.expectedIdentity } : {}),
    ...(options.companyName !== undefined
      ? { companyName: options.companyName }
      : options.expectedIdentity?.canonicalName
        ? { companyName: options.expectedIdentity.canonicalName }
        : {})
  };
  // Resolution metadata can vary for the same listing. Keep caller-specific
  // failures separate while still coalescing equivalent verified payloads.
  const acquisitions = inFlightRequests.get(cacheKey) ?? new Set();
  const inFlightRequest = [...acquisitions].find(entry =>
    entry.ttl === ttl &&
    entry.companyName === adapterOptions.companyName &&
    isDeepStrictEqual(entry.expectedIdentity, adapterOptions.expectedIdentity) &&
    isDeepStrictEqual(entry.verifiedPayload, verifiedPayload)
  );
  if (inFlightRequest) {
    safeCacheLog("financial_cache_inflight_deduplicated", {
      provider: providerName,
      ticker
    });
    const waitStarted = diagnosticNow();
    return inFlightRequest.promise.then((data) => {
      assertCacheSnapshotIntegrity(data, ticker, adapter);
      assertProviderIdentityMatches(data, options.expectedIdentity);
      return structuredClone(data);
    }).finally(() => diagnostic("acquisition", { stage: "wait", outcome: "joined", operationId: inFlightRequest.operationId, durationMs: diagnosticElapsed(waitStarted) }));
  }

  const operationId = diagnosticOperationId = (diagnosticOperationId % 999999999) + 1;
  const entry = {
    operationId, ttl, verifiedPayload,
    expectedIdentity: adapterOptions.expectedIdentity,
    companyName: adapterOptions.companyName
  };
  entry.promise = Promise.resolve().then(async () => {
    if (configurationKey !== null) assertIndianApiConfiguration(configurationKey);
    const startedAtNs = process.hrtime.bigint();
    let rawBundle;
    try {
      rawBundle = await adapter.fetchFinancialBundle(ticker, adapterOptions);
      diagnostic("acquisition", { stage: "adapter", outcome: options.verifiedStock !== undefined ? "reused" : "success", operationId, durationMs: toElapsedMs(startedAtNs) });
    } catch (error) {
      diagnostic("acquisition", { stage: "adapter", outcome: "failure", operationId, durationMs: toElapsedMs(startedAtNs) });
      const durationMs = toElapsedMs(startedAtNs);
      const rawStatus = Number(error?.statusCode ?? error?.status);
      const hasValidStatus =
        Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599;
      const isExpectedUpstreamFailure =
        error instanceof AppError &&
        error.isOperational === true &&
        (error.code !== "INTERNAL_ERROR" || (hasValidStatus && rawStatus < 500));
      const errorCode =
        error instanceof AppError
          ? error.code ?? `APP_ERROR_${hasValidStatus ? rawStatus : 500}`
          : typeof error?.code === "string" && error.code
            ? error.code
            : typeof error?.name === "string" && error.name
              ? error.name
              : "UNKNOWN_ERROR";

      safeProviderLog(isExpectedUpstreamFailure ? "warn" : "error", "financial_provider_failed", {
        provider: providerName,
        ticker,
        durationMs,
        errorCode,
        ...(hasValidStatus ? { statusCode: rawStatus } : {})
      });
      throw error;
    }

    safeProviderLog("info", "financial_provider_completed", {
      provider: providerName,
      ticker,
      durationMs: toElapsedMs(startedAtNs)
    });

    const normalizationStarted = diagnosticNow();
    let normalized;
    try {
      normalized = normalizeFinancialBundle(rawBundle, {
        ticker,
        providerSymbol: ticker,
        ...(options.expectedIdentity && typeof options.expectedIdentity === "object"
          ? options.expectedIdentity
          : {})
      });
      diagnostic("acquisition", { stage: "normalization", outcome: "success", operationId, durationMs: diagnosticElapsed(normalizationStarted) });
    } catch (error) {
      diagnostic("acquisition", { stage: "normalization", outcome: "failure", operationId, durationMs: diagnosticElapsed(normalizationStarted), reason: "other" });
      throw error;
    }
    const legacyView = toLegacyFinancialDataView(normalized, ticker);

    if (configurationKey !== null) assertIndianApiConfiguration(configurationKey);

    assertCacheSnapshotIntegrity(legacyView, ticker, adapter);
    assertProviderIdentityMatches(legacyView, options.expectedIdentity);

    // An independently successful acquisition may have populated the cache
    // while this one ran. Preserve that generation and check this caller.
    const current = cache.get(cacheKey);
    if (current && Date.now() < current.expiresAt) {
      assertCacheSnapshotIntegrity(current.data, ticker, adapter);
      assertProviderIdentityMatches(current.data, options.expectedIdentity);
      return current.data;
    }

    // The cache and in-flight promise own this snapshot; callers receive copies.
    const snapshot = structuredClone(legacyView);

    setCacheEntry(
      cacheKey,
      {
        data: snapshot,
        expiresAt: Date.now() + ttl,
        provider: providerName
      },
      { provider: providerName }
    );

    return snapshot;
  }).finally(() => {
    acquisitions.delete(entry);
    if (!acquisitions.size) inFlightRequests.delete(cacheKey);
  });

  acquisitions.add(entry);
  inFlightRequests.set(cacheKey, acquisitions);
  return entry.promise.then((data) => structuredClone(data));
};

export const clearFinancialCache = () => {
  cache.clear();
  identityIndex.clear();
};

export const getFinancialCacheSize = () => cache.size;

// An association never authorizes a new provider fetch: it is usable only
// alongside the exact still-live, independently validated cache generation.
export const getVerifiedIdentitySnapshot = (input) => {
  const key = verifiedIdentityKey(input);
  const association = key && identityIndex.get(key);
  if (!association) return null;
  const entry = cache.get(association.financialKey);
  if (!entry || entry.generation !== association.generation || Date.now() >= entry.expiresAt) {
    identityIndex.delete(key);
    return null;
  }
  try {
    assertCacheSnapshotIntegrity(entry.data, association.resolution.ticker, indianApiFinancialAdapter);
    assertProviderIdentityMatches(entry.data, association.resolution);
    assertCompleteFinancialData(entry.data);
  } catch {
    identityIndex.delete(key);
    return null;
  }
  identityIndex.delete(key); identityIndex.set(key, association);
  const financialData = getCachedData(association.financialKey, { provider: FINANCIAL_PROVIDER_SOURCE, ticker: association.resolution.ticker });
  if (!financialData) { identityIndex.delete(key); return null; }
  return { resolution: structuredClone(association.resolution), financialData: structuredClone(financialData) };
};

export const rememberVerifiedIdentity = (input, capturedKey, resolution, financialData) => {
  if (!capturedKey || capturedKey !== verifiedIdentityKey(input) || !resolution?.providerVerified ||
      resolution.providerSource !== FINANCIAL_PROVIDER_SOURCE) return;
  const ticker = normalizeTickerInput(resolution.ticker);
  const financialKey = `${getAdapterCacheNamespace(indianApiFinancialAdapter)}::${ticker}`;
  const entry = cache.get(financialKey);
  if (!entry || entry.expiresAt <= Date.now() || !isDeepStrictEqual(entry.data, financialData)) return;
  try {
    assertCacheSnapshotIntegrity(entry.data, ticker, indianApiFinancialAdapter);
    assertProviderIdentityMatches(entry.data, resolution);
    assertCompleteFinancialData(entry.data);
  } catch { return; }
  identityIndex.delete(capturedKey);
  identityIndex.set(capturedKey, { financialKey, generation: entry.generation, resolution: structuredClone(resolution) });
  while (identityIndex.size > MAX_VERIFIED_IDENTITY_ENTRIES) identityIndex.delete(identityIndex.keys().next().value);
};

export const getVerifiedIdentityIndexSize = () => identityIndex.size;

// Research snapshots may only live as long as the exact financial snapshot on
// which they were validated. Do not refresh the financial cache's LRU or TTL.
export const inspectFinancialSnapshot = (ticker, data) => {
  const normalizedTicker = normalizeTickerInput(ticker);
  const entry = cache.get(`${getAdapterCacheNamespace(indianApiFinancialAdapter)}::${normalizedTicker}`);
  if (!entry) return { expiresAt: null, reason: "financial_missing" };
  if (entry.expiresAt <= Date.now()) return { expiresAt: null, reason: "financial_expired" };
  if (!isDeepStrictEqual(entry.data, data)) return { expiresAt: null, reason: "financial_mismatch" };
  return { expiresAt: entry.expiresAt, reason: null };
};
export const getFinancialSnapshotExpiry = (ticker, data) => inspectFinancialSnapshot(ticker, data).expiresAt;

// Diagnostic only: matches any adapter namespace with this provider label.
// Like getFinancialCacheSize, this reports stored entries, including expired
// entries until a normal cache read removes them; it does not drive retrieval.
export const hasFinancialCacheEntry = (ticker, providerName = null) => {
  if (typeof ticker !== "string") {
    return false;
  }
  const normalizedTicker = normalizeTickerInput(ticker);
  if (!normalizedTicker) {
    return false;
  }
  if (typeof providerName === "string" && providerName.trim()) {
    return [...cache.entries()].some(([key, entry]) =>
      key.endsWith(`::${normalizedTicker}`) && entry.provider === providerName.trim()
    );
  }
  return [...cache.keys()].some((key) => key.endsWith(`::${normalizedTicker}`));
};
