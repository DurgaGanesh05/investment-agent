import { diagnostic, diagnosticNow, diagnosticElapsed, diagnosticReason } from "../../utils/diagnostics.js";
import { AppError } from "../../utils/appError.js";
import { normalizeCompanyName, normalizeTickerInput } from "./companyNameNormalizer.js";
import { lookupCompanyName, lookupTicker, getDirectoryVersion } from "./companyDirectoryRepository.js";
import {
  searchIndianApiListings,
  selectIndianApiListing,
  verifyIndianApiListing,
  verifyIndianApiListingWithProviderData,
  verifyDirectNseWithProviderData
} from "../providers/indianApiDiscoveryProvider.js";

const companyResolutionError = (companyInput) =>
  new AppError(
    `Could not reliably resolve company name "${companyInput}" to a ticker symbol.`,
    404,
    "COMPANY_NOT_FOUND"
  );

// Explicit, maintainable reference map for recognized global issuers outside
// the IndianAPI-only V1 NSE/BSE market. Never supplies financial data.
const UNSUPPORTED_GLOBAL_ISSUERS = [
  {
    canonicalName: "Apple Inc.",
    ticker: "AAPL",
    aliases: ["apple", "apple inc", "apple incorporated", "aapl"]
  },
  {
    canonicalName: "Microsoft Corporation",
    ticker: "MSFT",
    aliases: ["microsoft", "microsoft corp", "microsoft corporation", "msft"]
  },
  {
    canonicalName: "NVIDIA Corporation",
    ticker: "NVDA",
    aliases: ["nvidia", "nvidia corp", "nvidia corporation", "nvda"]
  }
];

const UNSUPPORTED_GLOBAL_ISSUER_INDEX = (() => {
  const index = new Map();
  for (const issuer of UNSUPPORTED_GLOBAL_ISSUERS) {
    index.set(issuer.ticker.toLowerCase(), issuer);
    for (const alias of issuer.aliases) {
      index.set(alias.toLowerCase(), issuer);
      try {
        const normalized = normalizeCompanyName(alias);
        for (const key of normalized.keys) {
          if (!index.has(key.value)) {
            index.set(key.value, issuer);
          }
        }
      } catch {
        // Ignore non-company-name tokens such as bare tickers if normalizer rejects them.
      }
    }
  }
  return index;
})();

const matchUnsupportedGlobalIssuer = (companyInput, normalized, directTicker) => {
  if (directTicker && isIndianExchangeTicker(directTicker)) {
    return null;
  }
  const trimmed = typeof companyInput === "string" ? companyInput.trim().toLowerCase() : "";
  if (trimmed && UNSUPPORTED_GLOBAL_ISSUER_INDEX.has(trimmed)) {
    return UNSUPPORTED_GLOBAL_ISSUER_INDEX.get(trimmed);
  }
  if (directTicker && UNSUPPORTED_GLOBAL_ISSUER_INDEX.has(directTicker.toLowerCase())) {
    return UNSUPPORTED_GLOBAL_ISSUER_INDEX.get(directTicker.toLowerCase());
  }
  for (const key of normalized?.keys ?? []) {
    if (UNSUPPORTED_GLOBAL_ISSUER_INDEX.has(key.value)) {
      return UNSUPPORTED_GLOBAL_ISSUER_INDEX.get(key.value);
    }
  }
  return null;
};

const unsupportedMarketError = (companyInput, issuer) => {
  const error = new AppError(
    `Company "${issuer.canonicalName}" (${issuer.ticker}) is outside the supported Indian market. V1 supports Indian NSE/BSE equities through IndianAPI only.`,
    422,
    "UNSUPPORTED_MARKET"
  );
  error.recognizedCompany = issuer.canonicalName;
  error.recognizedTicker = issuer.ticker;
  error.originalInput = companyInput;
  return error;
};

const isIndianExchangeTicker = (ticker) =>
  typeof ticker === "string" && /\.(?:NS|BO)$/i.test(ticker.trim());

const toResolutionResult = (match, resolutionMethod, originalInput) => ({
  originalInput,
  companyId: match.record.companyId,
  listingId: match.listing.listingId,
  canonicalName: match.record.canonicalName,
  ticker: match.listing.ticker,
  exchange: match.listing.exchange,
  exchangeMic: match.listing.exchangeMic,
  currency: match.listing.currency,
  shareClass: match.listing.shareClass,
  securityType: match.listing.securityType,
  verifiedAt: match.record.verifiedAt,
  status: "ACTIVE",
  active: true,
  verified: true,
  resolutionMethod,
  matchType: match.sourceKind,
  matchKeyKind: match.keyKind ?? "ticker",
  matchKey: match.keyValue ?? match.listing.ticker,
  matchProvenance: match.provenance ?? [],
  directoryVersion: getDirectoryVersion(),
  provenance: [...new Set([...match.record.provenance, ...match.listing.provenance])]
});

const toAmbiguityError = (companyInput, candidates) => {
  const error = new AppError(
    `Company name "${companyInput}" matches multiple verified listings.`,
    409,
    "AMBIGUOUS_COMPANY"
  );
  error.candidates = candidates;
  return error;
};

const handleDirectoryLookup = (companyInput, lookup, resolutionMethod) => {
  if (lookup.status === "MATCH") {
    return toResolutionResult(lookup.candidate, resolutionMethod, companyInput);
  }

  if (lookup.status === "AMBIGUOUS") {
    throw toAmbiguityError(companyInput, lookup.candidates);
  }

  if (lookup.status === "DELISTED") {
    throw new AppError(
      `Company name "${companyInput}" matched a delisted listing.`,
      410,
      "DELISTED_COMPANY"
    );
  }

  return null;
};

const unverifiedDirectTickerResult = (ticker, originalInput) => ({
  originalInput,
  companyId: null,
  listingId: null,
  canonicalName: null,
  ticker,
  exchange: null,
  exchangeMic: null,
  currency: null,
  shareClass: null,
  securityType: null,
  status: "UNVERIFIED_DIRECT_TICKER",
  active: null,
  verified: false,
  resolutionMethod: "direct-ticker-compatibility",
  matchType: "direct-ticker",
  matchKeyKind: "ticker",
  matchKey: ticker,
  matchProvenance: [],
  directoryVersion: getDirectoryVersion(),
  verifiedAt: null,
  provenance: []
});

const toProviderResolutionResult = (candidate, originalInput, searchType) => ({
  originalInput,
  companyId: null,
  listingId: null,
  canonicalName: candidate.canonicalName,
  ticker: candidate.ticker,
  exchange: candidate.exchange ?? (candidate.ticker?.endsWith(".NS") ? "NSE" : candidate.ticker?.endsWith(".BO") ? "BSE" : null),
  exchangeMic: candidate.exchangeMic,
  currency: candidate.currency,
  shareClass: candidate.shareClass,
  securityType: candidate.securityType,
  ...(candidate.isin !== undefined ? { isin: candidate.isin } : {}),
  ...(candidate.exchangeCodeNse !== undefined ? { exchangeCodeNse: candidate.exchangeCodeNse } : {}),
  ...(candidate.exchangeCodeBse !== undefined ? { exchangeCodeBse: candidate.exchangeCodeBse } : {}),
  status: "UNVERIFIED_DIRECT_TICKER",
  active: null,
  verified: false,
  providerVerified: candidate.providerVerified === true,
  resolutionMethod: candidate.matchSource === "indianapi-stock" ? "provider-direct-ticker" : "provider-search",
  matchType: candidate.matchSource === "indianapi-stock" ? "direct-ticker" : "provider-search",
  matchKeyKind: searchType === "symbol" ? "ticker" : "company-name",
  matchKey: searchType === "symbol" ? candidate.ticker : originalInput,
  ...(candidate.matchSource ? { matchSource: candidate.matchSource } : {}),
  matchProvenance: candidate.matchProvenance ?? [],
  providerSource: candidate.providerSource,
  directoryVersion: getDirectoryVersion(),
  verifiedAt: null,
  provenance: candidate.matchProvenance ?? []
});

const resolveDiscoveryProviderChoice = (options = {}) => {
  if (options.discoveryProvider === undefined || options.discoveryProvider === null) {
    return null;
  }
  if (typeof options.discoveryProvider !== "string" || !options.discoveryProvider.trim()) {
    throw new AppError("Unsupported discovery provider.", 400, "UNSUPPORTED_DISCOVERY_PROVIDER");
  }
  const normalized = options.discoveryProvider.trim().toLowerCase();
  if (normalized !== "indianapi") {
    throw new AppError(
      `Unsupported discovery provider "${options.discoveryProvider}".`,
      400,
      "UNSUPPORTED_DISCOVERY_PROVIDER"
    );
  }
  return normalized;
};

const isUppercaseSingleToken = (input, normalizedTicker) => {
  if (!normalizedTicker || typeof input !== "string") return false;
  const trimmed = input.trim();
  return !/\s/.test(trimmed) && trimmed.toUpperCase() === normalizedTicker && trimmed === trimmed.toUpperCase();
};

const discoverWithIndianApi = async (companyInput, { directTicker = null, includeProviderData = false } = {}) => {
  const trimmedInput = typeof companyInput === "string" ? companyInput.trim() : "";
  const verify = async (candidate, ticker) => includeProviderData
    ? verifyIndianApiListingWithProviderData(candidate, ticker)
    : { identity: await verifyIndianApiListing(candidate, ticker), verifiedStock: null };
  const resolveBare = async (selected) => {
    const ticker = selected.exchangeCodeNsi === directTicker
      ? `${directTicker}.NS` : `${directTicker}.BO`;
    const { identity: verified, verifiedStock } = await verify(selected, ticker);
    return { verifiedStock, resolution: toProviderResolutionResult(
      { ...verified, matchSource: "indianapi-search" }, companyInput, "symbol"
    ) };
  };

  if (directTicker?.endsWith(".NS")) {
    const { identity: verified, verifiedStock } = await verifyDirectNseWithProviderData(directTicker);
    return { verifiedStock: includeProviderData ? verifiedStock : null, resolution: toProviderResolutionResult(
      { ...verified, matchSource: "indianapi-stock" }, companyInput, "symbol"
    ) };
  }

  if (directTicker && isIndianExchangeTicker(directTicker)) {
    const baseQuery = directTicker.slice(0, -3);
    const candidates = await searchIndianApiListings(baseQuery);
    const selected = selectIndianApiListing(candidates, directTicker, "symbol");
    if (!selected) return null;

    const { identity: verified, verifiedStock } = await verify(selected, directTicker);
    return { verifiedStock, resolution: toProviderResolutionResult(
      { ...verified, matchSource: "indianapi-search" },
      companyInput,
      "symbol"
    ) };
  }

  // Bare Indian ticker check: only accept if it is an uppercase single token matching a verified NSE/BSE exchange code.
  let bareCandidates = null;
  if (directTicker && isUppercaseSingleToken(trimmedInput, directTicker)) {
    bareCandidates = await searchIndianApiListings(directTicker);
    const bareSelected = selectIndianApiListing(bareCandidates, directTicker, "symbol");
    if (bareSelected) {
      return resolveBare(bareSelected);
    }
  }

  const nameCandidates =
    bareCandidates !== null && trimmedInput === directTicker
      ? bareCandidates
      : await searchIndianApiListings(trimmedInput);
  const selectedByName = selectIndianApiListing(nameCandidates, trimmedInput, "name");
  if (!selectedByName) {
    // Lowercase/mixed-case single-token names are checked as names first, so
    // existing name ambiguity is never hidden by a symbol match. Reuse the
    // same discovery response for an exact exchange-code match only.
    if (directTicker && !isIndianExchangeTicker(directTicker) && !directTicker.includes(".")) {
      const selectedBySymbol = selectIndianApiListing(nameCandidates, directTicker, "symbol");
      if (selectedBySymbol) return resolveBare(selectedBySymbol);
    }
    return null;
  }

  const { identity: verified, verifiedStock } = await verify(selectedByName, null);
  let resolvedTicker = null;
  if (verified.exchangeCodeNse) {
    resolvedTicker = `${verified.exchangeCodeNse}.NS`;
  } else if (verified.exchangeCodeBse) {
    resolvedTicker = `${verified.exchangeCodeBse}.BO`;
  } else {
    throw new AppError(
      `IndianAPI verified "${verified.canonicalName ?? trimmedInput}" without an NSE or BSE symbol.`,
      502,
      "PROVIDER_IDENTITY_UNVERIFIED"
    );
  }

  return { verifiedStock, resolution: toProviderResolutionResult(
    {
      ...verified,
      ticker: resolvedTicker,
      matchSource: "indianapi-search"
    },
    companyInput,
    "name"
  ) };
};

/**
 * Resolves a full company name through the verified directory before using
 * provider discovery or legacy direct-ticker compatibility. No company name
 * is sent to an LLM and no ticker is invented when absent.
 */
const resolveCompanyInternalImpl = async (companyInput, options = {}, includeProviderData = false) => {
  resolveDiscoveryProviderChoice(options);
  const useDirectory = options?.useDirectory !== false;
  const normalized = normalizeCompanyName(companyInput);
  const directTicker = normalizeTickerInput(companyInput);

  // A qualified NSE request is verified through the provider directly; a name
  // index must not reinterpret an explicitly requested exchange listing.
  if (directTicker?.endsWith(".NS")) {
    return discoverWithIndianApi(companyInput, { directTicker, includeProviderData });
  }

  if (useDirectory) {
    const directoryMatch = handleDirectoryLookup(
      companyInput,
      lookupCompanyName(normalized),
      "directory"
    );
    if (directoryMatch) return { resolution: directoryMatch, verifiedStock: null };
  }

  if (useDirectory && directTicker) {
    // Check local directory ticker index first (case-insensitive) before any external call.
    const tickerMatch = handleDirectoryLookup(
      companyInput,
      lookupTicker(directTicker),
      "direct-ticker"
    );
    if (tickerMatch) return { resolution: tickerMatch, verifiedStock: null };
  }

  const indianResolved = await discoverWithIndianApi(companyInput, { directTicker, includeProviderData });
  if (indianResolved) return indianResolved;

  const unsupportedGlobal = matchUnsupportedGlobalIssuer(companyInput, normalized, directTicker);
  if (unsupportedGlobal) {
    throw unsupportedMarketError(companyInput, unsupportedGlobal);
  }

  throw companyResolutionError(companyInput);
};

const resolveCompanyInternal = async (companyInput, options = {}, includeProviderData = false) => {
  const started = diagnosticNow();
  const input = typeof companyInput === "string" ? companyInput.trim() : "";
  const upper = input.toUpperCase();
  const exchange = upper.endsWith(".NS") ? "NSE" : upper.endsWith(".BO") ? "BSE" : "none";
  const inputKind = /^\d+\.BO$/.test(upper) ? "numeric_exchange_code" : exchange !== "none" ? "suffixed_ticker" : /^[A-Z0-9]+$/.test(input) ? "ticker" : "company_name";
  try {
    const result = await resolveCompanyInternalImpl(companyInput, options, includeProviderData);
    diagnostic("resolution", { inputKind, exchange, outcome: "success", durationMs: diagnosticElapsed(started) });
    return result;
  } catch (error) {
    diagnostic("resolution", { inputKind, exchange, outcome: "failure", durationMs: diagnosticElapsed(started), reason: error?.code === "COMPANY_NOT_FOUND" ? "no_exact_match" : diagnosticReason(error) });
    throw error;
  }
};

export const resolveCompany = async (companyInput, options = {}) =>
  (await resolveCompanyInternal(companyInput, options)).resolution;

export const resolveCompanyWithProviderData = (companyInput, options = {}) =>
  resolveCompanyInternal(companyInput, options, true);

export const resolveCompanyToTicker = async (companyInput) => (await resolveCompany(companyInput)).ticker;

/**
 * Converts an internal resolution object to a public-facing summary.
 *
 * Verification-status semantics:
 *   directoryVerified   — ticker was found in the local verified company directory.
 *   providerVerified    — the discovery provider (IndianAPI) independently confirmed identity
 *                         either at resolution time (resolution.providerVerified) OR
 *                         through financial-data retrieval (financialData.metadata.providerIdentity.verified).
 *   verificationStatus  — highest achieved tier:
 *                           "DIRECTORY_VERIFIED" > "PROVIDER_VERIFIED" > "UNVERIFIED"
 *   financialDataStatus — completeness status from retrieved financial data, or
 *                         "UNAVAILABLE" when financial data has not been retrieved.
 *
 * @param {object} resolution      - Internal resolution object from resolveCompany().
 * @param {object|null} financialData - Financial data returned by getFinancialData(), or null.
 */
export const toPublicCompanyResolution = (resolution, financialData = null) => {
  const directoryVerified = resolution.verified === true;

  // Provider verification is true when the discovery provider confirmed it at
  // resolution time (resolution.providerVerified) OR when financial-data
  // retrieval independently verified the provider identity — whichever happens
  // first. Both sources use the same IndianAPI identity check; the distinction is
  // only temporal (discovery vs. financial-data fetch).
  const resolutionProviderVerified = resolution.providerVerified === true;
  const financialDataProviderVerified = Boolean(financialData?.metadata?.providerIdentity?.verified);
  const providerVerified = resolutionProviderVerified || financialDataProviderVerified;
  const financialDataVerified = Boolean(
    financialDataProviderVerified && financialData?.metadata?.completeness?.complete === true
  );

  return {
    status: resolution.status,
    verified: resolution.verified,
    directoryVerified,
    providerVerified,
    financialDataVerified,
    verificationStatus: directoryVerified
      ? "DIRECTORY_VERIFIED"
      : providerVerified
        ? "PROVIDER_VERIFIED"
        : "UNVERIFIED",
    resolutionMethod: resolution.resolutionMethod,
    matchSource: directoryVerified
      ? "company-directory"
      : resolution.matchSource ?? (resolution.resolutionMethod === "provider-search"
        ? "indianapi-search"
        : "direct-ticker-compatibility"),
    providerSource: resolution.providerSource ?? null,
    matchType: resolution.matchType ?? null,
    matchKeyKind: resolution.matchKeyKind ?? null,
    matchKey: resolution.matchKey ?? null,
    matchProvenance: Array.isArray(resolution.matchProvenance) ? [...resolution.matchProvenance] : [],
    provenance: Array.isArray(resolution.provenance) ? [...resolution.provenance] : [],
    canonicalName: resolution.canonicalName,
    ticker: resolution.ticker,
    listingId: resolution.listingId,
    exchange: resolution.exchange,
    exchangeMic: resolution.exchangeMic,
    currency: resolution.currency,
    shareClass: resolution.shareClass,
    securityType: resolution.securityType,
    directoryVersion: resolution.directoryVersion,
    directoryVerifiedAt: resolution.verifiedAt ?? null,
    financialDataStatus: financialData?.metadata?.completeness?.status ?? "UNAVAILABLE"
  };
};
