import { AppError } from "../../utils/appError.js";
import { createFinancialProviderAdapter } from "./financialProviderAdapter.js";
import { fetchIndianApiEndpoint, FINANCIAL_PROVIDER_SOURCE } from "./indianApiProvider.js";
import {
  INCOME_FIELD_UNITS,
  BALANCE_FIELD_UNITS,
  CASH_FLOW_FIELD_UNITS,
  MARKET_FIELD_UNITS,
  buildFieldMetadataMap,
  normalizeIsoDate,
  normalizePeriodType,
  parseFiniteNumber,
  usableText
} from "../financial/financialNormalizationService.js";
import { normalizeTickerInput, verifyCompanyNameIdentity } from "../companyResolution/companyNameNormalizer.js";
import { readVerifiedIndianApiStock } from "./indianApiDiscoveryProvider.js";

// Internally applied exchange-scoped policies for IndianAPI .NS / .BO equities.
// IndianAPI JSON payloads omit explicit currency and unit labels; these identifiers
// record policy-derived assumptions (supported by P1.2A arithmetic checks) rather than
// provider-confirmed unit metadata, and cannot detect unexpected provider unit changes.
export const INDIANAPI_STOCK_INR_CRORES_POLICY = "INDIANAPI_STOCK_INR_CRORES_POLICY";
export const INDIANAPI_STOCK_INR_PER_SHARE_POLICY = "INDIANAPI_STOCK_INR_PER_SHARE_POLICY";
export const INDIANAPI_EXCHANGE_POLICY_CURRENCY_SOURCE = "EXCHANGE_POLICY";
const CRORE_MULTIPLIER = 10_000_000;
const CONFLICTING_OBSERVATION = Symbol("conflicting observation");
const RELEVANT_STATEMENT_KEYS = new Set([
  "TotalRevenue", "Revenue", "GrossProfit", "OperatingIncome", "Depreciation/Amortization",
  "InterestIncomeBank", "Non-InterestIncomeBank", "TotalInterestExpense", "NetInterestIncome",
  "NetInterestIncAfterLoanLossProv", "LoanLossProvision", "Non-InterestExpenseBank", "NetIncome",
  "DilutedEPSExcludingExtraOrdItems", "DilutedNormalizedEPS", "DilutedWeightedAverageShares",
  "TotalAssets", "TotalCurrentAssets", "TotalLiabilities", "TotalCurrentLiabilities", "TotalEquity",
  "TotalDebt", "TotalCommonSharesOutstanding", "CashfromOperatingActivities", "CapitalExpenditures"
]);

const scaleFromCrores = (value) => {
  if (value === null || value === undefined) {
    return null;
  }
  if (value === 0) {
    return 0;
  }
  const scaled = value * CRORE_MULTIPLIER;
  return Number.isFinite(scaled) ? Number(scaled.toFixed(6)) : null;
};

const buildVerifiedPolicyMetadata = (valuesByField, unitMap, isVerifiedExchange) => {
  if (!isVerifiedExchange) {
    return buildFieldMetadataMap(null, unitMap, null, "MISSING");
  }

  const rawMetadata = {};
  for (const [field, unit] of Object.entries(unitMap)) {
    const value = valuesByField[field];
    if (value !== null && value !== undefined) {
      rawMetadata[field] = {
        unit,
        currency: unit === "SHARES" ? null : "INR",
        currencySource: unit === "SHARES" ? "MISSING" : INDIANAPI_EXCHANGE_POLICY_CURRENCY_SOURCE,
        scale: "FULL",
        scaleVerification: "POLICY_VERIFIED",
        scaleSource:
          unit === "CURRENCY_PER_SHARE"
            ? INDIANAPI_STOCK_INR_PER_SHARE_POLICY
            : INDIANAPI_STOCK_INR_CRORES_POLICY
      };
    } else {
      rawMetadata[field] = {
        unit,
        currency: null,
        currencySource: "MISSING",
        scale: "UNKNOWN",
        scaleVerification: "UNVERIFIED",
        scaleSource: null
      };
    }
  }
  return buildFieldMetadataMap(rawMetadata, unitMap, null, "MISSING");
};

const buildStatementMap = (entries, label) => {
  if (entries === undefined || entries === null) {
    return null;
  }
  if (!Array.isArray(entries)) {
    throw new AppError(
      `IndianAPI returned a malformed ${label} statement structure.`,
      502,
      "MALFORMED_PROVIDER_RESPONSE"
    );
  }
  const map = new Map();
  for (const item of entries) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new AppError(
        `IndianAPI returned a malformed ${label} statement entry.`,
        502,
        "MALFORMED_PROVIDER_RESPONSE"
      );
    }
    const key = usableText(item.key);
    if (key) {
      const value = parseFiniteNumber(item.value);
      if (!map.has(key)) map.set(key, value);
      else if (RELEVANT_STATEMENT_KEYS.has(key) && map.get(key) !== value) {
        if (key === "TotalCommonSharesOutstanding") map.set(key, CONFLICTING_OBSERVATION);
        else {
          const error = new AppError("Conflicting provider financial observations.", 502, "FINANCIAL_DATA_INCOMPLETE");
          error.missingFields = ["statements.conflictingObservations"];
          throw error;
        }
      }
    }
  }
  return map;
};

const getFirstFinite = (map, keys) => {
  if (!map) return null;
  for (const key of keys) {
    if (map.has(key)) {
      const value = map.get(key);
      if (value !== null && value !== CONFLICTING_OBSERVATION) {
        return value;
      }
    }
  }
  return null;
};

// Shares are a dated balance-sheet observation, not a live quote. Select only
// the newest identifiable annual BAL record; ambiguous duplicates fail closed.
const selectLatestAnnualShares = (records) => {
  if (!records.length || records.some(record => !record.fiscalDate)) return { value: null, fiscalDate: null };
  const latestDate = records.reduce((latest, record) => record.fiscalDate > latest ? record.fiscalDate : latest, "");
  const latest = records.filter(record => record.fiscalDate === latestDate);
  if (latest.some(record => record.conflicting)) return { value: null, fiscalDate: null };
  const value = latest[0].shares;
  return value !== null && value >= 0 && latest.every(record => record.shares === value)
    ? { value, fiscalDate: latestDate } : { value: null, fiscalDate: null };
};

const selectFinancialRecords = (payload) => {
  const hasFinancials = payload.financials !== undefined && payload.financials !== null;
  if (hasFinancials) {
    if (!Array.isArray(payload.financials)) {
      throw new AppError(
        "IndianAPI returned a malformed financials array.",
        502,
        "MALFORMED_PROVIDER_RESPONSE"
      );
    }
    if (payload.financials.length > 0) {
      return payload.financials;
    }
  }

  const hasStockFinancialData =
    payload.stockFinancialData !== undefined && payload.stockFinancialData !== null;
  if (hasStockFinancialData) {
    if (!Array.isArray(payload.stockFinancialData)) {
      throw new AppError(
        "IndianAPI returned a malformed stockFinancialData array.",
        502,
        "MALFORMED_PROVIDER_RESPONSE"
      );
    }
    return payload.stockFinancialData;
  }

  return [];
};

// Reject structurally malformed supplied snapshots even when a financial cache
// hit means the adapter will not otherwise consume their statement records.
export const assertIndianApiStockStructure = (payload) => {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new AppError("IndianAPI returned a malformed /stock response.", 502, "MALFORMED_PROVIDER_RESPONSE");
  }
  for (const record of selectFinancialRecords(payload)) {
    if (!record || typeof record !== "object" || Array.isArray(record) ||
        !record.stockFinancialMap || typeof record.stockFinancialMap !== "object" || Array.isArray(record.stockFinancialMap)) {
      throw new AppError("IndianAPI returned a malformed financial record.", 502, "MALFORMED_PROVIDER_RESPONSE");
    }
    for (const label of ["INC", "BAL", "CAS"]) buildStatementMap(record.stockFinancialMap[label], label);
  }
  return payload;
};

const verifyExchangeIdentity = (requestedSymbol, companyProfile) => {
  const nseCode = usableText(companyProfile?.exchangeCodeNse)?.toUpperCase() ?? null;
  const bseCode = usableText(companyProfile?.exchangeCodeBse)?.toUpperCase() ?? null;

  if (requestedSymbol.endsWith(".NS")) {
    const base = requestedSymbol.slice(0, -3);
    if (!nseCode || nseCode !== base) {
      throw new AppError(
        `IndianAPI NSE code "${nseCode ?? "missing"}" does not match requested ticker "${requestedSymbol}".`,
        502,
        "PROVIDER_IDENTITY_MISMATCH"
      );
    }
    return { matchedTicker: nseCode, exchangeSuffix: "NS" };
  }

  if (requestedSymbol.endsWith(".BO")) {
    const base = requestedSymbol.slice(0, -3);
    if (!bseCode || bseCode !== base) {
      throw new AppError(
        `IndianAPI BSE code "${bseCode ?? "missing"}" does not match requested ticker "${requestedSymbol}".`,
        502,
        "PROVIDER_IDENTITY_MISMATCH"
      );
    }
    return { matchedTicker: bseCode, exchangeSuffix: "BO" };
  }

  if (nseCode && nseCode === requestedSymbol) {
    return { matchedTicker: nseCode, exchangeSuffix: null };
  }
  if (bseCode && bseCode === requestedSymbol) {
    return { matchedTicker: bseCode, exchangeSuffix: null };
  }

  throw new AppError(
    `IndianAPI exchange codes do not match requested ticker "${requestedSymbol}".`,
    502,
    "PROVIDER_IDENTITY_MISMATCH"
  );
};

const extractExchangeSpecificPrice = (currentPrice, exchangeSuffix) => {
  if (!currentPrice || typeof currentPrice !== "object" || Array.isArray(currentPrice)) {
    return null;
  }
  const value = exchangeSuffix === "NS" ? parseFiniteNumber(currentPrice.NSE)
    : exchangeSuffix === "BO" ? parseFiniteNumber(currentPrice.BSE) : null;
  return value !== null && value > 0 ? value : null;
};

/**
 * Creates an IndianAPI-backed implementation of the provider-neutral adapter.
 * Accepts an optional `fetchEndpoint` dependency for deterministic testing.
 */
export const createIndianApiFinancialAdapter = ({
  fetchEndpoint = fetchIndianApiEndpoint
} = {}) => {
  const adapter = createFinancialProviderAdapter({
    providerName: FINANCIAL_PROVIDER_SOURCE,

    async fetchFinancialBundle(providerSymbol, options = {}) {
      const normalizedSymbol = normalizeTickerInput(providerSymbol);
      if (!normalizedSymbol) {
        throw new AppError("Provider symbol is required.", 400, "INVALID_TICKER_INPUT");
      }

      const lookupName =
        usableText(options?.companyName) ??
        usableText(options?.expectedIdentity?.canonicalName);
      if (!lookupName) {
        throw new AppError(
          "Company name is required for IndianAPI financial data lookup.",
          400,
          "COMPANY_NAME_REQUIRED"
        );
      }

      if (options.verifiedStock !== undefined && adapter !== indianApiFinancialAdapter) {
        throw new AppError("Verified IndianAPI stock cannot be used with a custom adapter.", 500, "INVALID_PROVIDER_ADAPTER");
      }
      const reused = options.verifiedStock === undefined ? null :
        readVerifiedIndianApiStock(options.verifiedStock, normalizedSymbol, options.expectedIdentity);
      const payload = reused ? reused.payload : await fetchEndpoint("/stock", { name: lookupName });
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new AppError(
          "IndianAPI returned a malformed /stock response.",
          502,
          "MALFORMED_PROVIDER_RESPONSE"
        );
      }

      if (reused && !verifyCompanyNameIdentity(lookupName, usableText(payload.companyName))) {
        throw new AppError("IndianAPI company does not match the requested identity.", 502, "PROVIDER_IDENTITY_MISMATCH");
      }

      const { exchangeSuffix } = verifyExchangeIdentity(normalizedSymbol, payload.companyProfile);
      const isVerifiedExchange = exchangeSuffix === "NS" || exchangeSuffix === "BO";
      const scaleValue = (val) => (isVerifiedExchange ? scaleFromCrores(val) : val);
      const statementCurrency = isVerifiedExchange ? "INR" : null;
      const statementCurrencySource = isVerifiedExchange ? INDIANAPI_EXCHANGE_POLICY_CURRENCY_SOURCE : "MISSING";

      const records = selectFinancialRecords(payload);
      const incomeStatements = [];
      const balanceSheets = [];
      const cashFlowStatements = [];
      const annualShareRecords = [];

      for (const record of records) {
        if (!record || typeof record !== "object" || Array.isArray(record)) {
          throw new AppError(
            "IndianAPI returned a malformed financial record.",
            502,
            "MALFORMED_PROVIDER_RESPONSE"
          );
        }

        const financialMap = record.stockFinancialMap;
        if (!financialMap || typeof financialMap !== "object" || Array.isArray(financialMap)) {
          throw new AppError(
            "IndianAPI returned a malformed stockFinancialMap.",
            502,
            "MALFORMED_PROVIDER_RESPONSE"
          );
        }

        // Use EndDate as the fiscal date; StatementDate is a static repeated field on IndianAPI.
        const fiscalDate = usableText(record.EndDate);
        const periodType = normalizePeriodType(record.Type);
        const rawYear = parseFiniteNumber(record.FiscalYear);
        const financialYear =
          rawYear !== null && Number.isInteger(rawYear) ? rawYear : null;

        const baseMeta = {
          fiscalDate,
          filingDate: null,
          acceptedDate: null,
          periodType,
          reportingPeriodStart: null,
          reportingPeriodEnd: null,
          financialYear,
          consolidated: null,
          sourceUrl: null,
          currency: statementCurrency,
          currencySource: statementCurrencySource
        };

        const incMap = buildStatementMap(financialMap.INC, "INC");
        if (incMap) {
          const incValues = {
            revenue: scaleValue(getFirstFinite(incMap, ["TotalRevenue", "Revenue"])),
            grossProfit: scaleValue(getFirstFinite(incMap, ["GrossProfit"])),
            operatingIncome: scaleValue(getFirstFinite(incMap, ["OperatingIncome"])),
            ebit: null,
            ebitda: null,
            depreciationAndAmortization: scaleValue(getFirstFinite(incMap, ["Depreciation/Amortization"])),
            interestExpense: null,
            interestIncomeBank: scaleValue(getFirstFinite(incMap, ["InterestIncomeBank"])),
            nonInterestIncomeBank: scaleValue(getFirstFinite(incMap, ["Non-InterestIncomeBank"])),
            totalInterestExpense: scaleValue(getFirstFinite(incMap, ["TotalInterestExpense"])),
            netInterestIncome: scaleValue(getFirstFinite(incMap, ["NetInterestIncome"])),
            netInterestIncAfterLoanLossProv: scaleValue(getFirstFinite(incMap, ["NetInterestIncAfterLoanLossProv"])),
            loanLossProvision: scaleValue(getFirstFinite(incMap, ["LoanLossProvision"])),
            nonInterestExpenseBank: scaleValue(getFirstFinite(incMap, ["Non-InterestExpenseBank"])),
            netIncome: scaleValue(getFirstFinite(incMap, ["NetIncome"])),
            eps: getFirstFinite(incMap, ["DilutedEPSExcludingExtraOrdItems", "DilutedNormalizedEPS"]),
            dilutedShares: scaleValue(getFirstFinite(incMap, ["DilutedWeightedAverageShares"]))
          };
          incomeStatements.push({
            ...baseMeta,
            ...incValues,
            fieldMetadata: buildVerifiedPolicyMetadata(incValues, INCOME_FIELD_UNITS, isVerifiedExchange)
          });
        }

        const balMap = buildStatementMap(financialMap.BAL, "BAL");
        if (balMap) {
          const shares = scaleValue(getFirstFinite(balMap, ["TotalCommonSharesOutstanding"]));
          if (periodType === "Annual") {
            annualShareRecords.push({
              fiscalDate: normalizeIsoDate(fiscalDate),
              shares,
              conflicting: balMap.get("TotalCommonSharesOutstanding") === CONFLICTING_OBSERVATION
            });
          }
          // Leave cashAndEquivalents null when IndianAPI does not distinguish pure cash & equivalents
          // from short-term investments or bank-specific cash lines.
          const balValues = {
            totalAssets: scaleValue(getFirstFinite(balMap, ["TotalAssets"])),
            totalCurrentAssets: scaleValue(getFirstFinite(balMap, ["TotalCurrentAssets"])),
            totalLiabilities: scaleValue(getFirstFinite(balMap, ["TotalLiabilities"])),
            totalCurrentLiabilities: scaleValue(getFirstFinite(balMap, ["TotalCurrentLiabilities"])),
            totalShareholderEquity: scaleValue(getFirstFinite(balMap, ["TotalEquity"])),
            cashAndEquivalents: null,
            totalDebt: scaleValue(getFirstFinite(balMap, ["TotalDebt"]))
          };
          balanceSheets.push({
            ...baseMeta,
            ...balValues,
            fieldMetadata: buildVerifiedPolicyMetadata(balValues, BALANCE_FIELD_UNITS, isVerifiedExchange)
          });
        }

        const casMap = buildStatementMap(financialMap.CAS, "CAS");
        if (casMap) {
          const casValues = {
            operatingCashFlow: scaleValue(getFirstFinite(casMap, ["CashfromOperatingActivities"])),
            capitalExpenditures: scaleValue(getFirstFinite(casMap, ["CapitalExpenditures"])),
            freeCashFlow: null
          };
          cashFlowStatements.push({
            ...baseMeta,
            ...casValues,
            fieldMetadata: buildVerifiedPolicyMetadata(casValues, CASH_FLOW_FIELD_UNITS, isVerifiedExchange)
          });
        }
      }

      const selectedShares = selectLatestAnnualShares(annualShareRecords);
      const quoteValues = {
        price: extractExchangeSpecificPrice(payload.currentPrice, exchangeSuffix),
        // stockDetailsReusableData.close lacks exchange attribution (its sibling .price reflects BSE);
        // keep previousClose null rather than claiming verified NSE or BSE previousClose.
        previousClose: null,
        marketCap: scaleValue(parseFiniteNumber(payload.stockDetailsReusableData?.marketCap)),
        sharesOutstanding: selectedShares.value
      };

      return {
        provider: FINANCIAL_PROVIDER_SOURCE,
        providerSymbol: normalizedSymbol,
        retrievedAt: reused?.retrievedAt ?? new Date().toISOString(),
        identity: {
          name: usableText(payload.companyName),
          ticker: normalizedSymbol,
          providerSymbol: normalizedSymbol,
          exchange: null,
          exchangeMic: null,
          country: null,
          currency: statementCurrency,
          securityType: null,
          shareClass: null,
          isin: usableText(payload.companyProfile?.isInId),
          industry: usableText(payload.industry),
          sector: null,
          industrySource: usableText(payload.industry) ? "INDIANAPI_STOCK_INDUSTRY" : null,
          sectorSource: null
        },
        quote: {
          ...quoteValues,
          ...(selectedShares.fiscalDate ? { sharesOutstandingAsOf: selectedShares.fiscalDate } : {}),
          currency: statementCurrency,
          currencySource: statementCurrencySource,
          priceTimestamp: null,
          isDelayed: null,
          fieldMetadata: buildVerifiedPolicyMetadata(quoteValues, MARKET_FIELD_UNITS, isVerifiedExchange)
        },
        statements: {
          incomeStatements,
          balanceSheets,
          cashFlowStatements
        }
      };
    }
  });
  return adapter;
};

export const indianApiFinancialAdapter = createIndianApiFinancialAdapter();
