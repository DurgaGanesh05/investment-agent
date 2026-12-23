import { diagnostic } from "../../utils/diagnostics.js";
import { AppError } from "../../utils/appError.js";
import { fetchIndianApiEndpoint, FINANCIAL_PROVIDER_SOURCE } from "./indianApiProvider.js";
import { indianApiConfigurationKey, assertIndianApiConfiguration } from "./indianApiConfiguration.js";
import {
  normalizeCompanyName,
  normalizeTickerInput,
  sameCompanyName,
  verifyCompanyNameIdentity
} from "../companyResolution/companyNameNormalizer.js";

const usableText = (value) => (typeof value === "string" && value.trim() ? value.trim() : null);

const GENERIC_SHORT_NAME_TOKENS = new Set([
  "bank", "company", "co", "corp", "corporation", "group", "holding", "holdings",
  "inc", "incorporated", "india", "industries", "limited", "ltd", "llc", "plc",
  "services", "financial", "capital", "etf", "fund"
]);

const getCanonicalTokens = (name) => {
  try {
    const norm = normalizeCompanyName(name);
    const canonical =
      norm.keys.find((k) => k.kind === "legal-suffix-token")?.value ??
      norm.keys.find((k) => k.kind === "token")?.value;
    return canonical ? canonical.split(/\s+/).filter(Boolean) : [];
  } catch {
    return [];
  }
};

const isMeaningfulShortNameMatch = (queryName, candidateName) => {
  const queryTokens = getCanonicalTokens(queryName);
  const candTokens = getCanonicalTokens(candidateName);
  if (queryTokens.length === 0 || candTokens.length <= queryTokens.length) {
    return false;
  }
  const hasDistinctiveToken = queryTokens.some(
    (token) => token.length >= 2 && !GENERIC_SHORT_NAME_TOKENS.has(token)
  );
  if (!hasDistinctiveToken) {
    return false;
  }
  return queryTokens.every((token, index) => candTokens[index] === token);
};

const toCandidate = (item) => {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return null;
  }

  const commonName = usableText(item.commonName);
  if (!commonName) {
    return null;
  }

  const exchangeCodeNsi = usableText(item.exchangeCodeNsi)?.toUpperCase() ?? null;
  const exchangeCodeBse = usableText(item.exchangeCodeBse)?.toUpperCase() ?? null;
  const nseTicker = exchangeCodeNsi ? `${exchangeCodeNsi}.NS` : null;
  const bseTicker = exchangeCodeBse ? `${exchangeCodeBse}.BO` : null;

  return {
    id: usableText(item.id),
    commonName,
    canonicalName: commonName,
    exchangeCodeNsi,
    exchangeCodeBse,
    ticker: null,
    nseTicker,
    bseTicker,
    isin: null,
    exchange: null,
    exchangeMic: null,
    currency: null,
    shareClass: null,
    securityType: null,
    providerVerified: false,
    providerSource: FINANCIAL_PROVIDER_SOURCE,
    matchProvenance: ["/industry_search"]
  };
};

const ambiguityError = (input, candidates) => {
  const error = new AppError(
    `Company input "${input}" matched multiple IndianAPI candidates.`,
    409,
    "AMBIGUOUS_COMPANY"
  );
  error.candidates = candidates;
  return error;
};

export const searchIndianApiListings = async (
  query,
  { fetchEndpoint = fetchIndianApiEndpoint } = {}
) => {
  const trimmed = usableText(query);
  if (!trimmed) {
    return [];
  }

  const results = await fetchEndpoint("/industry_search", { query: trimmed });
  if (!Array.isArray(results)) {
    throw new AppError(
      "IndianAPI /industry_search returned a malformed response.",
      502,
      "MALFORMED_PROVIDER_RESPONSE"
    );
  }

  const candidates = [];
  for (const item of results) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new AppError(
        "IndianAPI /industry_search returned a malformed candidate entry.",
        502,
        "MALFORMED_PROVIDER_RESPONSE"
      );
    }
    const candidate = toCandidate(item);
    if (candidate) {
      candidates.push(candidate);
    }
  }

  diagnostic("discovery", { stage: "search", outcome: "success", candidateCount: candidates.length });
  return candidates;
};

const selectIndianApiListingInternal = (candidates, input, mode = "name") => {
  if (!Array.isArray(candidates)) {
    throw new AppError(
      "IndianAPI candidate list must be an array.",
      502,
      "MALFORMED_PROVIDER_RESPONSE"
    );
  }

  if (candidates.length === 0) {
    return null;
  }

  if (mode === "name") {
    const queryName = usableText(input);
    if (!queryName) return null;

    const exactMatches = candidates.filter((candidate) =>
      sameCompanyName(queryName, candidate?.commonName)
    );
    if (exactMatches.length === 1) {
      return exactMatches[0];
    }
    if (exactMatches.length > 1) {
      throw ambiguityError(input, exactMatches);
    }

    const shortNameMatches = candidates.filter((candidate) =>
      isMeaningfulShortNameMatch(queryName, candidate?.commonName)
    );
    if (shortNameMatches.length > 1) {
      throw ambiguityError(input, shortNameMatches);
    }
    return null;
  }

  const normalizedTicker = normalizeTickerInput(input);
  if (!normalizedTicker) return null;

  if (normalizedTicker.endsWith(".NS")) {
    const base = normalizedTicker.slice(0, -3);
    const matches = candidates.filter((c) => c?.exchangeCodeNsi === base);
    if (matches.length === 0) return null;
    if (matches.length > 1) {
      throw ambiguityError(input, matches);
    }
    return {
      ...matches[0],
      ticker: `${base}.NS`
    };
  }

  if (normalizedTicker.endsWith(".BO")) {
    const base = normalizedTicker.slice(0, -3);
    const matches = candidates.filter((c) => c?.exchangeCodeBse === base);
    if (matches.length === 0) return null;
    if (matches.length > 1) {
      throw ambiguityError(input, matches);
    }
    return {
      ...matches[0],
      ticker: `${base}.BO`
    };
  }

  // Bare ticker input: match exact exchangeCodeNsi or exchangeCodeBse only; never fabricate an exchange.
  const matches = candidates.filter(
    (c) => c?.exchangeCodeNsi === normalizedTicker || c?.exchangeCodeBse === normalizedTicker
  );
  if (matches.length === 0) return null;
  if (matches.length > 1) {
    throw ambiguityError(input, matches);
  }

  const match = matches[0];
  if (match.exchangeCodeNsi === normalizedTicker && match.exchangeCodeBse === normalizedTicker) {
    throw ambiguityError(input, matches);
  }

  return {
    ...match,
    ticker: normalizedTicker
  };
};


export const selectIndianApiListing = (candidates, input, mode = "name") => {
  try {
    const result = selectIndianApiListingInternal(candidates, input, mode);
    const ticker = mode === "symbol" ? normalizeTickerInput(input) : null;
    const exact = Array.isArray(candidates) ? candidates.filter((c) => mode === "name"
      ? sameCompanyName(input, c?.commonName)
      : ticker?.endsWith(".NS") ? c?.exchangeCodeNsi === ticker.slice(0, -3)
      : ticker?.endsWith(".BO") ? c?.exchangeCodeBse === ticker.slice(0, -3)
      : ticker && (c?.exchangeCodeNsi === ticker || c?.exchangeCodeBse === ticker)).length : 0;
    diagnostic("discovery", { stage: "selection", outcome: result ? "success" : "failure", candidateCount: candidates?.length, matchCount: exact,
      ...(!result ? { reason: candidates?.length ? "no_exact_match" : "no_candidates" } : {}) });
    return result;
  } catch (error) {
    // For name ambiguities the selected candidates can be short-name matches;
    // report exact matches separately without changing the selection decision.
    let matchCount;
    try {
      const ticker = mode === "symbol" ? normalizeTickerInput(input) : null;
      if (Array.isArray(candidates)) matchCount = candidates.filter((c) => mode === "name"
        ? sameCompanyName(input, c?.commonName)
        : ticker?.endsWith(".NS") ? c?.exchangeCodeNsi === ticker.slice(0, -3)
        : ticker?.endsWith(".BO") ? c?.exchangeCodeBse === ticker.slice(0, -3)
        : ticker && (c?.exchangeCodeNsi === ticker || c?.exchangeCodeBse === ticker)).length;
    } catch { /* Diagnostic counting must not replace the original error. */ }
    diagnostic("discovery", { stage: "selection", outcome: "failure", reason: error?.code === "AMBIGUOUS_COMPANY" ? "multiple_matches" : "malformed_response", candidateCount: candidates?.length, matchCount });
    throw error;
  }
};

const verifyListing = async (
  candidate,
  requestedTicker = null,
  { fetchEndpoint = fetchIndianApiEndpoint, directNse = false } = {}
) => {
  const candidateName = usableText(candidate?.commonName ?? candidate?.canonicalName);
  if (!candidateName && !directNse) {
    throw new AppError(
      "IndianAPI candidate is missing commonName for verification.",
      502,
      "PROVIDER_IDENTITY_MISMATCH"
    );
  }

  const rawRequestedTicker = requestedTicker ?? candidate?.ticker ?? null;
  let targetTicker = null;
  if (rawRequestedTicker !== null && rawRequestedTicker !== undefined) {
    targetTicker = normalizeTickerInput(rawRequestedTicker);
    if (!targetTicker) {
      throw new AppError(
        "Requested ticker is invalid for IndianAPI verification.",
        502,
        "PROVIDER_IDENTITY_MISMATCH"
      );
    }
  }

  if (directNse && (!targetTicker || !/^[A-Z0-9]+(?:-[A-Z0-9]+)?\.NS$/.test(targetTicker))) {
    throw new AppError("A qualified NSE ticker is required for direct verification.", 400, "INVALID_TICKER_INPUT");
  }
  const payload = await fetchEndpoint("/stock", { name: directNse ? targetTicker.slice(0, -3) : candidateName });
  const retrievedAt = new Date().toISOString();
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new AppError(
      "IndianAPI /stock returned a malformed verification response.",
      502,
      "MALFORMED_PROVIDER_RESPONSE"
    );
  }

  const verifiedName = usableText(payload.companyName);
  let validName = false;
  try { validName = Boolean(verifiedName && /\p{L}/u.test(verifiedName) && normalizeCompanyName(verifiedName).keys.length); } catch { /* Invalid provider identity. */ }
  if (directNse ? !validName : !verifiedName || !verifyCompanyNameIdentity(candidateName, verifiedName)) {
    diagnostic("discovery", { stage: "identity", outcome: "failure", reason: "identity_mismatch" });
    throw new AppError(
      directNse ? "IndianAPI /stock did not return a valid company identity." : `IndianAPI /stock company "${verifiedName ?? "missing"}" does not match "${candidateName}".`,
      502,
      "PROVIDER_IDENTITY_MISMATCH"
    );
  }

  diagnostic("discovery", { stage: "identity", outcome: "success" });
  const stockNse = usableText(payload.companyProfile?.exchangeCodeNse)?.toUpperCase() ?? null;
  const stockBse = usableText(payload.companyProfile?.exchangeCodeBse)?.toUpperCase() ?? null;

  if (targetTicker) {
    if (targetTicker.endsWith(".NS")) {
      const base = targetTicker.slice(0, -3);
      if (!stockNse || stockNse !== base) {
        diagnostic("discovery", { stage: "exchange", outcome: "failure", reason: "exchange_mismatch" });
        throw new AppError(
          `IndianAPI /stock NSE code "${stockNse ?? "missing"}" does not match "${targetTicker}".`,
          502,
          "PROVIDER_IDENTITY_MISMATCH"
        );
      }
    } else if (targetTicker.endsWith(".BO")) {
      const base = targetTicker.slice(0, -3);
      if (!stockBse || stockBse !== base) {
        diagnostic("discovery", { stage: "exchange", outcome: "failure", reason: "exchange_mismatch" });
        throw new AppError(
          `IndianAPI /stock BSE code "${stockBse ?? "missing"}" does not match "${targetTicker}".`,
          502,
          "PROVIDER_IDENTITY_MISMATCH"
        );
      }
    } else if (stockNse !== targetTicker && stockBse !== targetTicker) {
      diagnostic("discovery", { stage: "exchange", outcome: "failure", reason: "exchange_mismatch" });
      throw new AppError(
        `IndianAPI /stock exchange codes do not match "${targetTicker}".`,
        502,
        "PROVIDER_IDENTITY_MISMATCH"
      );
    }
  }

  if (targetTicker) diagnostic("discovery", { stage: "exchange", outcome: "success" });
  return { payload, retrievedAt, identity: {
    canonicalName: verifiedName,
    ticker: targetTicker,
    exchangeCodeNse: stockNse,
    exchangeCodeBse: stockBse,
    exchange: null,
    exchangeMic: null,
    currency: null,
    shareClass: null,
    securityType: null,
    isin: usableText(payload.companyProfile?.isInId) ?? null,
    providerVerified: true,
    providerSource: FINANCIAL_PROVIDER_SOURCE,
    matchProvenance: [
      ...(directNse ? [] : Array.isArray(candidate?.matchProvenance) ? candidate.matchProvenance : ["/industry_search"]),
      "/stock"
    ]
  } };
};

// Capabilities hold frozen data only in their request-scoped closure. The WeakSet
// brands issued handles without retaining payloads or extending their lifetime.
const issuedStockCapabilities = new WeakMap();
const freezeJson = (value) => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeJson(child);
    Object.freeze(value);
  }
  return value;
};

export const verifyIndianApiListing = async (candidate, ticker = null, options = {}) =>
  (await verifyListing(candidate, ticker, options)).identity;

const issueVerifiedStock = ({ payload, retrievedAt, identity }, configurationKey) => {
  const boundTicker = identity.ticker ?? (identity.exchangeCodeNse
    ? `${identity.exchangeCodeNse}.NS`
    : identity.exchangeCodeBse ? `${identity.exchangeCodeBse}.BO` : null);
  if (!boundTicker) throw new AppError("IndianAPI verified a listing without an NSE or BSE symbol.", 502, "PROVIDER_IDENTITY_UNVERIFIED");
  freezeJson(payload);
  const canonicalName = identity.canonicalName;
  const capability = () => ({ payload, retrievedAt, ticker: boundTicker, canonicalName });
  issuedStockCapabilities.set(capability, configurationKey);
  return { identity, verifiedStock: Object.freeze(capability) };
};

export const verifyIndianApiListingWithProviderData = async (candidate, ticker = null) => {
  // Only the production transport can mint a trusted capability.
  const configurationKey = indianApiConfigurationKey();
  const result = await verifyListing(candidate, ticker);
  assertIndianApiConfiguration(configurationKey);
  return issueVerifiedStock(result, configurationKey);
};

// A direct NSE response binds its canonical name to the exact returned NSE
// code. There is no independent issuer or ISIN comparison in this path.
export const verifyDirectNseWithProviderData = async (ticker) => {
  const configurationKey = indianApiConfigurationKey();
  const result = await verifyListing(null, ticker, { directNse: true });
  assertIndianApiConfiguration(configurationKey);
  return issueVerifiedStock(result, configurationKey);
};

export const readVerifiedIndianApiStock = (capability, ticker, expectedIdentity) => {
  if (typeof capability !== "function" || !issuedStockCapabilities.has(capability)) {
    throw new AppError("Invalid verified IndianAPI stock capability.", 502, "PROVIDER_IDENTITY_UNVERIFIED");
  }
  assertIndianApiConfiguration(issuedStockCapabilities.get(capability));
  const stock = capability();
  if (normalizeTickerInput(ticker) !== stock.ticker ||
      (expectedIdentity?.providerSource && expectedIdentity.providerSource !== FINANCIAL_PROVIDER_SOURCE) ||
      (expectedIdentity?.ticker && normalizeTickerInput(expectedIdentity.ticker) !== stock.ticker) ||
      (expectedIdentity?.canonicalName && !verifyCompanyNameIdentity(stock.canonicalName, expectedIdentity.canonicalName))) {
    throw new AppError("Verified IndianAPI stock does not match the requested identity.", 502, "PROVIDER_IDENTITY_MISMATCH");
  }
  return stock;
};

export const createIndianApiDiscoveryProvider = ({
  fetchEndpoint = fetchIndianApiEndpoint
} = {}) => ({
  searchIndianApiListings: (query) => searchIndianApiListings(query, { fetchEndpoint }),
  selectIndianApiListing,
  verifyIndianApiListing: (candidate, requestedTicker) =>
    verifyIndianApiListing(candidate, requestedTicker, { fetchEndpoint })
});
