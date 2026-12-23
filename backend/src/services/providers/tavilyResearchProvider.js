import { diagnostic, diagnosticNow, diagnosticElapsed, diagnosticReason } from "../../utils/diagnostics.js";
import { env } from "../../config/env.js";
import { waitForSignal, delayWithSignal } from "../../utils/requestDeadline.js";
import { AppError } from "../../utils/appError.js";
import { validateExternalResearch } from "../../schemas/externalResearchSchemas.js";
import { ZodError } from "zod";

const TAVILY_SEARCH_URL = "https://api.tavily.com/search";
const REQUEST_TIMEOUT_MS = 5000;
const MAX_RETRIES = 2; // 3 total attempts
const INITIAL_RETRY_DELAY_MS = 100;

const RFC1123_MONTHS = {
  Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6,
  Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12
};

const RFC1123_WEEKDAYS = {
  Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6
};

function toValidatedUtcIso(year, month, day, hour, minute, second, ms = 0, offsetMinutes = 0, expectedWeekday = null) {
  if (
    month < 1 || month > 12 ||
    day < 1 || day > 31 ||
    hour < 0 || hour > 23 ||
    minute < 0 || minute > 59 ||
    second < 0 || second > 59 ||
    ms < 0 || ms > 999
  ) {
    return null;
  }

  // Use setUTCFullYear so years 0000-0099 are not shifted to 1900-1999 by Date.UTC.
  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, day);
  check.setUTCHours(hour, minute, second, ms);
  const utcBaseMs = check.getTime();
  if (
    Number.isNaN(utcBaseMs) ||
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    return null;
  }

  if (expectedWeekday !== null && check.getUTCDay() !== expectedWeekday) {
    return null;
  }

  return new Date(utcBaseMs - offsetMinutes * 60 * 1000).toISOString();
}

function parseTimezoneOffsetMinutes(sign, hoursStr, minutesStr) {
  const hours = Number(hoursStr);
  const minutes = Number(minutesStr);
  if (hours > 23 || minutes > 59) {
    return null;
  }
  const total = hours * 60 + minutes;
  return sign === "+" ? total : -total;
}

/**
 * Normalizes provider-reported publication dates to UTC ISO-8601 strings
 * compatible with Zod `z.string().datetime()`, or returns null when invalid/unsupported.
 */
export const parsePublishedDate = (dateValue) => {
  if (dateValue == null || typeof dateValue !== "string") {
    return null;
  }
  const trimmed = dateValue.trim();
  if (!trimmed) {
    return null;
  }

  // RFC 1123: "Tue, 11 Mar 2025 17:00:00 GMT" or "+05:30" / "-08:00"
  const rfc1123Match = trimmed.match(
    /^([A-Za-z]{3}), (\d{1,2}) ([A-Za-z]{3}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) (GMT|UTC|([+-])(\d{2}):?(\d{2}))$/
  );
  if (rfc1123Match) {
    const [, weekdayName, dayStr, monthName, yearStr, hourStr, minStr, secStr, tz, sign, offH, offM] = rfc1123Match;
    const expectedWeekday = RFC1123_WEEKDAYS[weekdayName];
    const month = RFC1123_MONTHS[monthName];
    if (expectedWeekday === undefined || !month) return null;

    let offsetMinutes = 0;
    if (tz !== "GMT" && tz !== "UTC") {
      offsetMinutes = parseTimezoneOffsetMinutes(sign, offH, offM);
      if (offsetMinutes === null) return null;
    }

    return toValidatedUtcIso(
      Number(yearStr),
      month,
      Number(dayStr),
      Number(hourStr),
      Number(minStr),
      Number(secStr),
      0,
      offsetMinutes,
      expectedWeekday
    );
  }

  // ISO 8601 datetime with optional fractional seconds and optional Z or ±HH:MM offset
  const isoMatch = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(?:(Z)|([+-])(\d{2}):?(\d{2}))?$/
  );
  if (isoMatch) {
    const [, yearStr, monthStr, dayStr, hourStr, minStr, secStr, msStr, zFlag, sign, offH, offM] = isoMatch;
    let offsetMinutes = 0;
    if (!zFlag && sign) {
      offsetMinutes = parseTimezoneOffsetMinutes(sign, offH, offM);
      if (offsetMinutes === null) return null;
    }
    const ms = msStr ? Number(msStr.padEnd(3, "0")) : 0;

    return toValidatedUtcIso(
      Number(yearStr),
      Number(monthStr),
      Number(dayStr),
      Number(hourStr),
      Number(minStr),
      Number(secStr),
      ms,
      offsetMinutes
    );
  }

  // Date-only ISO: YYYY-MM-DD -> midnight UTC
  const dateOnlyMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnlyMatch) {
    const [, yearStr, monthStr, dayStr] = dateOnlyMatch;
    return toValidatedUtcIso(Number(yearStr), Number(monthStr), Number(dayStr), 0, 0, 0, 0, 0);
  }

  return null;
};

const MS_PER_DAY = 86_400_000;
const FUTURE_CLOCK_SKEW_MS = 86_400_000;

// Whole-day age is stale once it exceeds the applicable maximum.
const evidenceFreshnessDeadline = (publishedMs, maxAgeDays) =>
  publishedMs + (Math.floor(maxAgeDays) + 1) * MS_PER_DAY;

/**
 * Evaluates publication freshness relative to retrieval time.
 * - Valid dates: whole elapsed days, isStale = ageInDays > maxAgeDays.
 * - Future date within 24h clock-skew allowance: clamped to ageInDays = 0, isStale = false.
 * - Future date > 24h after retrievedAt or missing/invalid dates: { publishedDate: null/parsed, ageInDays: null, isStale: null }.
 */
export const evaluateEvidenceFreshness = (publishedDate, retrievedAt, { maxAgeDays } = {}) => {
  const parsedPublished = parsePublishedDate(publishedDate);
  const parsedRetrieved = parsePublishedDate(retrievedAt);

  if (
    !parsedPublished ||
    !parsedRetrieved ||
    typeof maxAgeDays !== "number" ||
    !Number.isFinite(maxAgeDays) ||
    maxAgeDays <= 0
  ) {
    return {
      publishedDate: parsedPublished,
      ageInDays: null,
      isStale: null
    };
  }

  const publishedMs = Date.parse(parsedPublished);
  const retrievedMs = Date.parse(parsedRetrieved);

  if (publishedMs > retrievedMs + FUTURE_CLOCK_SKEW_MS) {
    return {
      publishedDate: null,
      ageInDays: null,
      isStale: null
    };
  }

  const ageInDays = publishedMs > retrievedMs ? 0 : Math.floor((retrievedMs - publishedMs) / MS_PER_DAY);
  return {
    publishedDate: parsedPublished,
    ageInDays,
    isStale: retrievedMs >= evidenceFreshnessDeadline(publishedMs, maxAgeDays)
  };
};

const OFFICIAL_EXCHANGE_DOMAINS = new Map([
  ["nseindia.com", "official_exchange_nse"],
  ["bseindia.com", "official_exchange_bse"]
]);

// Known regulatory, directory, and market-data infrastructure domains that may
// appear in resolution provenance but are NOT the issuer's own domain.
const NON_ISSUER_PROVENANCE_DOMAINS = new Set([
  "sec.gov",
  "nasdaqtrader.com",
  "financialmodelingprep.com",
  "nseindia.com",
  "bseindia.com"
]);

const MIN_OFFICIAL_RELEVANCE_SCORE = 0.45;
const SOURCE_PRIORITY_BOOST = new Map([
  ["official_issuer", 0.25],
  ["official_exchange_nse", 0.2],
  ["official_exchange_bse", 0.2],
  ["regulatory_sec", 0.2],
  ["other", 0]
]);

const matchesDomainOrSubdomain = (hostname, targetDomain) =>
  hostname === targetDomain || hostname.endsWith(`.${targetDomain}`);

const parseHttpHostname = (rawUrl) => {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    return host || null;
  } catch {
    return null;
  }
};

export const extractOfficialIssuerDomains = (officialUrls = [], explicitDomains = []) => {
  const domains = new Set();

  const isExcludedDomain = (host) =>
    [...NON_ISSUER_PROVENANCE_DOMAINS].some((excluded) =>
      matchesDomainOrSubdomain(host, excluded)
    );

  for (const domain of Array.isArray(explicitDomains) ? explicitDomains : []) {
    if (typeof domain !== "string" || !domain.trim()) continue;
    const normalized = domain.trim().toLowerCase().replace(/^\.+|\.+$/g, "");
    if (normalized && !isExcludedDomain(normalized)) {
      domains.add(normalized);
    }
  }

  for (const url of Array.isArray(officialUrls) ? officialUrls : []) {
    const host = parseHttpHostname(url);
    if (!host) continue;
    if (!isExcludedDomain(host)) {
      domains.add(host);
    }
  }

  return [...domains];
};

export const classifyExternalSource = (url, { officialIssuerDomains = [] } = {}) => {
  const hostname = parseHttpHostname(url);
  if (!hostname) {
    return {
      valid: false,
      hostname: null,
      sourceType: "invalid",
      isOfficial: false
    };
  }

  for (const issuerDomain of officialIssuerDomains) {
    const normalizedIssuer = typeof issuerDomain === "string" ? issuerDomain.trim().toLowerCase() : "";
    if (normalizedIssuer && matchesDomainOrSubdomain(hostname, normalizedIssuer)) {
      return {
        valid: true,
        hostname,
        sourceType: "official_issuer",
        isOfficial: true
      };
    }
  }

  for (const [exchangeDomain, sourceType] of OFFICIAL_EXCHANGE_DOMAINS.entries()) {
    if (matchesDomainOrSubdomain(hostname, exchangeDomain)) {
      return {
        valid: true,
        hostname,
        sourceType,
        isOfficial: true
      };
    }
  }

  if (matchesDomainOrSubdomain(hostname, "sec.gov")) {
    return {
      valid: true,
      hostname,
      sourceType: "regulatory_sec",
      isOfficial: true
    };
  }

  return {
    valid: true,
    hostname,
    sourceType: "other",
    isOfficial: false
  };
};

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Common business/connector words used only to prevent single-word false positives
// and to require >= 2 distinctive tokens for unordered token matching.
// They are NOT stripped from normalized full-name or legal-suffix-stripped phrase matching.
const COMMON_COMPANY_WORDS = new Set([
  "inc", "incorporated", "corp", "corporation", "ltd", "limited", "plc", "llc",
  "co", "sa", "se", "nv", "group", "holding", "holdings", "the", "and", "of",
  "for", "in", "company", "bank", "industries", "technologies", "technology",
  "financial", "services", "solutions", "systems", "motors", "india", "global",
  "international", "enterprise", "enterprises", "communications", "electronics",
  "capital"
]);

const normalizeTextForMatching = (value) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const LEGAL_ENTITY_SUFFIXES = new Set([
  "inc", "incorporated", "corp", "corporation", "ltd", "limited", "plc", "llc",
  "co", "sa", "se", "nv"
]);

// Two-character tickers that frequently collide with ordinary English words or
// common acronyms require an explicit market/ticker cue when matched standalone.
const AMBIGUOUS_TWO_CHAR_TICKERS = new Set([
  "AI", "AM", "AN", "AS", "AT", "BE", "BY", "DO", "GO", "HE",
  "IF", "IN", "IS", "IT", "ME", "MY", "NO", "OF", "ON", "OR",
  "SO", "TO", "UP", "US", "WE", "UK", "EU", "FY", "PE"
]);

// Bare single-word tickers that collide with ordinary English words or unrelated
// corporate names (e.g., "RELIANCE, INC.") require an explicit ticker cue unless
// matched with an exchange suffix (e.g., "RELIANCE.NS").
const AMBIGUOUS_BARE_TICKERS = new Set(["RELIANCE"]);

const hasExplicitTwoCharTickerCue = (haystack, ticker) => {
  const escaped = escapeRegExp(ticker);
  const dollarPattern = new RegExp(`\\$${escaped}(?![A-Za-z0-9])`);
  const marketPrefixPattern = new RegExp(
    `(?:[Nn][Yy][Ss][Ee]|[Nn][Aa][Ss][Dd][Aa][Qq]|[Nn][Ss][Ee]|[Bb][Ss][Ee]|[Tt][Ii][Cc][Kk][Ee][Rr]|[Ss][Yy][Mm][Bb][Oo][Ll])\\s*[:\\-]?\\s*${escaped}(?![A-Za-z0-9])`
  );
  const parenPattern = new RegExp(`\\(${escaped}(?:\\.[A-Z]{1,4})?\\)`);
  return dollarPattern.test(haystack) || marketPrefixPattern.test(haystack) || parenPattern.test(haystack);
};

const stripTrailingLegalSuffixes = (tokens) => {
  const result = [...tokens];
  while (result.length > 1 && LEGAL_ENTITY_SUFFIXES.has(result[result.length - 1])) {
    result.pop();
  }
  return result;
};

export const formatQueryTicker = (ticker) => {
  if (typeof ticker !== "string") return "";
  return ticker.trim().replace(/\.(?:NS|BO)$/i, "");
};

export const buildTargetedDomainGroups = ({ ticker, officialIssuerDomains = [] } = {}) => {
  const issuerDomains = [
    ...new Set(
      (Array.isArray(officialIssuerDomains) ? officialIssuerDomains : [])
        .filter((d) => typeof d === "string" && d.trim())
        .map((d) => d.trim().toLowerCase())
    )
  ];
  const exchangeDomains =
    typeof ticker === "string" && /\.(?:NS|BO)$/i.test(ticker.trim())
      ? ["nseindia.com", "bseindia.com"]
      : [];
  return { issuerDomains, exchangeDomains };
};

export const buildTargetedOfficialDomains = ({ ticker, officialIssuerDomains = [] } = {}) => {
  const { issuerDomains, exchangeDomains } = buildTargetedDomainGroups({ ticker, officialIssuerDomains });
  return [...new Set([...issuerDomains, ...exchangeDomains])];
};

const COMPETING_RELIANCE_ENTITIES_PATTERN = /\breliance\s+(?:power|infrastructure|infra|communications?|comm|capital|home\s+finance|naval|defen[cs]e|entertainment|mutual|nippon|health|big|broadcast)\b/i;
const RELIANCE_INC_OR_US_PATTERN = /\breliance,?\s+inc\.?(?![A-Za-z0-9])|(?:https?:\/\/)?(?:www\.)?reliance\.com\b/i;
const RELIANCE_INDUSTRIES_CONTEXT_PATTERN = /\b(?:jio|reliance\s+retail|oil[\s-]+to[\s-]+chemicals|o2c|petrochemicals?|jamnagar|mukesh\s+ambani)\b|(?<![./])\bril\b(?![./])/i;

export const matchesCompanyIdentity = (item, { company, ticker, officialIssuerDomains = [] } = {}) => {
  const title = typeof item?.title === "string" ? item.title : "";
  const content = typeof item?.content === "string" ? item.content : "";
  const rawHaystack = `${title} ${content}`.normalize("NFKC").trim();
  if (!rawHaystack) return false;

  const normalizedHaystack = normalizeTextForMatching(rawHaystack);
  if (!normalizedHaystack) return false;

  // 1. Exact uppercase, case-sensitive ticker match (supports exchange-suffixed symbols like INFY.NS and base symbol INFY)
  const tickerText = typeof ticker === "string" ? ticker.trim().toUpperCase() : "";
  if (tickerText) {
    const baseTicker = tickerText.includes(".") ? tickerText.split(".")[0].trim() : tickerText;
    const candidates = baseTicker && baseTicker !== tickerText ? [tickerText, baseTicker] : [tickerText];
    for (const candidate of candidates) {
      if (candidate.length < 2) continue;
      if (
        (candidate.length === 2 && AMBIGUOUS_TWO_CHAR_TICKERS.has(candidate)) ||
        AMBIGUOUS_BARE_TICKERS.has(candidate)
      ) {
        if (hasExplicitTwoCharTickerCue(rawHaystack, candidate)) {
          return true;
        }
        continue;
      }
      const pattern = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(candidate)}(?![A-Za-z0-9])`);
      if (pattern.test(rawHaystack)) {
        return true;
      }
    }
  }

  // 2. Normalized company-name matching (title/content only, never URL alone)
  const companyText = typeof company === "string" ? company.trim() : "";
  if (!companyText) return false;

  const companyTokens = normalizeTextForMatching(companyText)
    .split(/\s+/)
    .filter(Boolean);
  if (companyTokens.length === 0) return false;

  const distinctiveTokens = companyTokens.filter(
    (token) => token.length >= 2 && !COMMON_COMPANY_WORDS.has(token)
  );

  // 2a. Exact normalized full-company-name match (and legal-suffix-stripped name when non-generic).
  // Preserves all meaningful identity words such as "General", "Motors", and "Bank".
  const strippedTokens = stripTrailingLegalSuffixes(companyTokens);
  const nameCandidates = [];
  if (companyTokens.length >= 2 || distinctiveTokens.length === 1) {
    nameCandidates.push(companyTokens.join(" "));
  }
  if (
    strippedTokens.length !== companyTokens.length &&
    (strippedTokens.length >= 2 || (strippedTokens.length === 1 && !COMMON_COMPANY_WORDS.has(strippedTokens[0])))
  ) {
    nameCandidates.push(strippedTokens.join(" "));
  }

  for (const candidateName of nameCandidates) {
    const fullNamePattern = new RegExp(
      `(?<![\\p{L}\\p{N}])${escapeRegExp(candidateName)}(?![\\p{L}\\p{N}])`,
      "u"
    );
    if (fullNamePattern.test(normalizedHaystack)) {
      return true;
    }
  }

  // 2b. Unordered all-distinctive-tokens fallback (only when >= 2 distinctive tokens remain)
  if (distinctiveTokens.length >= 2) {
    return distinctiveTokens.every((token) =>
      new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(token)}(?![\\p{L}\\p{N}])`, "u").test(normalizedHaystack)
    );
  }

  // 2c. Contextual Reliance Industries matching: accept verified official-domain
  // pages or unambiguous Reliance Industries business context while rejecting
  // unrelated Reliance Group entities and US Reliance, Inc. (www.reliance.com).
  const itemHostname = parseHttpHostname(item?.url);
  const isCompetingReliance =
    COMPETING_RELIANCE_ENTITIES_PATTERN.test(rawHaystack) ||
    RELIANCE_INC_OR_US_PATTERN.test(rawHaystack) ||
    (itemHostname !== null && matchesDomainOrSubdomain(itemHostname, "reliance.com"));

  if (
    companyTokens.includes("reliance") &&
    companyTokens.includes("industries") &&
    /(?<![A-Za-z-])(?:Reliance|RELIANCE)\b/.test(rawHaystack) &&
    !isCompetingReliance
  ) {
    const classification = classifyExternalSource(item?.url, { officialIssuerDomains });
    if (classification.sourceType === "official_issuer" || RELIANCE_INDUSTRIES_CONTEXT_PATTERN.test(rawHaystack)) {
      return true;
    }
  }

  return false;
};

const EXCHANGE_HUB_PATH_PATTERN = /\/(?:corp-announcements|stock-share-price|get-quotes)\b/i;

export const isGenericExchangeBoilerplate = (
  item,
  { company, ticker, officialIssuerDomains = [] } = {}
) => {
  const classification = classifyExternalSource(item?.url, { officialIssuerDomains });
  if (
    classification.sourceType !== "official_exchange_nse" &&
    classification.sourceType !== "official_exchange_bse"
  ) {
    return false;
  }
  let pathname = "";
  try {
    pathname = new URL(item.url).pathname;
  } catch {
    return false;
  }
  if (!EXCHANGE_HUB_PATH_PATTERN.test(pathname)) {
    return false;
  }
  const contentOnly = typeof item?.content === "string" ? item.content : "";
  return !matchesCompanyIdentity(
    { title: "", content: contentOnly, url: item?.url },
    { company, ticker, officialIssuerDomains }
  );
};

const OFFICIAL_SOURCE_TYPES = new Set([
  "official_issuer",
  "official_exchange_nse",
  "official_exchange_bse",
  "regulatory_sec"
]);

const SPECULATIVE_CUES_PATTERN = /\b(?:rumou?r(?:ed|s)?|speculat(?:ion|ive|ed|ing)|unconfirmed\s+(?:report|reports|talk|talks|claim|claims)|anonymous\s+sources?|sources\s+(?:say|said|familiar)|people\s+familiar\s+with|reportedly\s+(?:in\s+talks|considering|exploring|weighing|seeking)|market\s+chatter)\b/i;
const ANALYST_FORECAST_PATTERN = /\b(?:analysts?\s+(?:expect|expects|expected|forecast|forecasts|forecasted|estimate|estimates|estimated|predict|predicts|predicted|project|projects|projected|ratings?|recommendations?)|ratings?,?\s+estimates?\s+(?:&|and)\s+forecasts?|brokerage\s+ratings?|consensus\s+estimates?|wall\s+street\s+estimates?|earnings\s+estimates?|price\s+targets?)\b/i;
const PENDING_APPROVAL_CUES_PATTERN = /\b(?:subject\s+to\s+(?:regulatory|antitrust|shareholder|stockholder|court|board|government)\s+approval|awaiting\s+(?:regulatory|antitrust|shareholder|stockholder|court|government)\s+approval|pending\s+(?:regulatory|antitrust|shareholder|stockholder|court|government)\s+approval|pending\s+approval|subject\s+to\s+closing\s+conditions|awaiting\s+clearance)\b/i;
const PROPOSED_CUES_PATTERN = /\b(?:proposed\s+(?:merger|acquisition|takeover|buyout|transaction|deal|spin-?off|restructuring)|board\s+(?:recommends?|recommended)\s+(?:the\s+)?(?:merger|acquisition|transaction|offer|proposal)|non-binding\s+(?:offer|proposal|bid)|letter\s+of\s+intent|memorandum\s+of\s+understanding|\bLOI\b|\bMOU\b|intends\s+to\s+(?:acquire|merge|buy)|plans\s+to\s+(?:acquire|merge|buy)|proposed\s+to\s+(?:acquire|merge))\b/i;
const STAGE_RESOLVED_PATTERN = /\b(?:subsequently\s+(?:approved|completed|closed|finalized)|(?:has|have)\s+now\s+(?:been\s+)?(?:approved|completed|closed|finalized)|received\s+(?:all\s+)?(?:regulatory|shareholder|court)\s+approvals?\s+and\s+(?:completed|closed)|transaction\s+(?:has\s+)?closed|acquisition\s+(?:has\s+)?closed|merger\s+(?:has\s+)?closed|deal\s+(?:has\s+)?closed)\b/i;
const NEGATED_OR_HYPOTHETICAL_PATTERN = /\b(?:not\s+(?:yet\s+)?(?:completed|closed|approved|finalized|executed|confirmed)|did\s+not\s+(?:complete|close|approve|finalize)|never\s+(?:completed|closed|finalized)|no\s+agreement\s+reached|denied\s+rumou?rs?|canceled|cancelled|terminated|withdrawn|abandoned|if\s+approved|if\s+completed|would\s+(?:complete|close|acquire|merge)|could\s+(?:complete|close|acquire|merge))\b/i;
const CONFIRMED_OFFICIAL_CUES_PATTERN = /\b(?:completed\s+(?:the\s+|its\s+|a\s+)?(?:acquisition|merger|transaction|deal|buyout|offering|sale)|closed\s+(?:the\s+|its\s+)?(?:acquisition|merger|transaction|deal)|finalized\s+(?:the\s+|its\s+)?(?:acquisition|merger|transaction|agreement)|executed\s+(?:a\s+|the\s+)?definitive\s+agreement|shareholders?\s+approved|regulatory\s+approval\s+(?:was\s+)?granted|declared\s+(?:a\s+|quarterly\s+|annual\s+)?(?:dividend|financial\s+results|earnings)|reported\s+(?:Q[1-4]|FY\s*\d{4}|quarterly|annual|full-year)\s+(?:financial\s+)?(?:results|earnings|revenue)|filed\s+(?:Form\s+)?(?:10-K|10-Q|8-K|20-F)|issued\s+(?:a\s+)?(?:final\s+)?(?:regulatory\s+)?order|opened\s+(?:an?\s+)?(?:formal\s+)?investigation|launched\s+(?:an?\s+)?(?:formal\s+)?(?:investigation|probe|inquiry)|(?:company|management)\s+(?:guided|expects|projects|reaffirmed\s+guidance))\b/i;
const NON_OFFICIAL_EVENT_CUES_PATTERN = /\b(?:acquired|merged|announced|reported|filed|signed|agreed\s+to\s+acquire|launched|issued|declared|settled|fined|approved)\b/i;

/**
 * Conservative, deterministic classifier separating source credibility from
 * the status of the specific event described in an external research item.
 */
export const classifyAnnouncementStatus = (item, { sourceType } = {}) => {
  const title = typeof item?.title === "string" ? item.title : "";
  const content = typeof item?.content === "string" ? item.content : "";
  const text = `${title} ${content}`.trim();
  if (!text) return "UNKNOWN";

  const resolvedSourceType =
    sourceType ??
    item?.sourceType ??
    classifyExternalSource(item?.url).sourceType;
  const isOfficial = OFFICIAL_SOURCE_TYPES.has(resolvedSourceType);

  const hasSpeculative = SPECULATIVE_CUES_PATTERN.test(text);
  const hasPending = PENDING_APPROVAL_CUES_PATTERN.test(text);
  const hasProposed = PROPOSED_CUES_PATTERN.test(text);
  const hasStageResolved = STAGE_RESOLVED_PATTERN.test(text);
  const hasNegatedOrHypothetical = NEGATED_OR_HYPOTHETICAL_PATTERN.test(text);
  const hasConfirmedCue = CONFIRMED_OFFICIAL_CUES_PATTERN.test(text);
  const hasAnalystForecast = ANALYST_FORECAST_PATTERN.test(text);

  if (hasSpeculative) {
    if (isOfficial && hasConfirmedCue) {
      return "UNKNOWN";
    }
    return "SPECULATIVE";
  }

  if (hasPending && !hasStageResolved) {
    return "PENDING_APPROVAL";
  }

  if (hasProposed && !hasStageResolved) {
    return "PROPOSED";
  }

  if (hasStageResolved && !hasPending && !hasNegatedOrHypothetical) {
    return isOfficial ? "CONFIRMED" : "REPORTED_UNCONFIRMED";
  }

  if (hasAnalystForecast && !hasConfirmedCue && !hasPending && !hasProposed) {
    return "UNKNOWN";
  }

  if (hasNegatedOrHypothetical && !hasStageResolved) {
    return "UNKNOWN";
  }

  if (isOfficial) {
    if (hasConfirmedCue && !hasPending && !hasProposed) {
      return "CONFIRMED";
    }
    return "UNKNOWN";
  }

  if (NON_OFFICIAL_EVENT_CUES_PATTERN.test(text) && !hasAnalystForecast) {
    return "REPORTED_UNCONFIRMED";
  }

  return "UNKNOWN";
};

const isOfficialItem = (item, officialIssuerDomains = []) => {
  if (item?.sourceType && OFFICIAL_SOURCE_TYPES.has(item.sourceType)) {
    return true;
  }
  return classifyExternalSource(item?.url, { officialIssuerDomains }).isOfficial;
};

export const filterCompanyRelevantResults = (
  results,
  { company, ticker, minRelevanceScore = null, officialIssuerDomains = [] } = {}
) => {
  if (!Array.isArray(results) || results.length === 0) return [];
  const hasScoreThreshold = typeof minRelevanceScore === "number" && Number.isFinite(minRelevanceScore);

  return results.filter((item) => {
    if (!matchesCompanyIdentity(item, { company, ticker, officialIssuerDomains })) {
      return false;
    }
    if (isGenericExchangeBoilerplate(item, { company, ticker, officialIssuerDomains })) {
      return false;
    }
    if (!hasScoreThreshold) {
      return true;
    }
    // Cross-topic score comparability guard: Tavily scores from `finance` queries
    // and official/regulatory domains are not directly comparable to general `news`
    // scores, so only non-official non-finance results are gated by minRelevanceScore.
    if (isOfficialItem(item, officialIssuerDomains) || item?._searchTopic === "finance") {
      return true;
    }
    return (
      typeof item?.relevanceScore === "number" &&
      Number.isFinite(item.relevanceScore) &&
      item.relevanceScore >= minRelevanceScore
    );
  });
};

const isCompanyRelevantResult = (item, { company, ticker } = {}) => {
  const score = typeof item?.relevanceScore === "number" && Number.isFinite(item.relevanceScore)
    ? item.relevanceScore
    : 0;
  if (score < MIN_OFFICIAL_RELEVANCE_SCORE) return false;
  return matchesCompanyIdentity(item, { company, ticker });
};

const freshnessSortTier = (item) => {
  if (item?.isStale === false) return 0;
  if (item?.isStale === true) return 2;
  return 1;
};

export const prioritizeExternalResearchResults = (
  results,
  { company, ticker, officialIssuerDomains = [] } = {}
) => {
  if (!Array.isArray(results) || results.length === 0) return [];

  const scored = results.map((item, index) => {
    const classification = classifyExternalSource(item?.url, { officialIssuerDomains });
    const baseScore = typeof item?.relevanceScore === "number" && Number.isFinite(item.relevanceScore)
      ? item.relevanceScore
      : 0;
    const relevant = isCompanyRelevantResult(item, { company, ticker });
    const boost = classification.isOfficial && relevant
      ? (SOURCE_PRIORITY_BOOST.get(classification.sourceType) ?? 0)
      : 0;
    const stalePenalty = item?.isStale === true ? 0.08 : 0;

    return {
      item,
      index,
      effectiveScore: baseScore + boost - stalePenalty,
      isBoostedOfficial: boost > 0,
      freshnessTier: freshnessSortTier(item),
      baseScore
    };
  });

  scored.sort((left, right) => {
    if (right.effectiveScore !== left.effectiveScore) {
      return right.effectiveScore - left.effectiveScore;
    }
    if (left.isBoostedOfficial !== right.isBoostedOfficial) {
      return left.isBoostedOfficial ? -1 : 1;
    }
    if (left.freshnessTier !== right.freshnessTier) {
      return left.freshnessTier - right.freshnessTier;
    }
    if (right.baseScore !== left.baseScore) {
      return right.baseScore - left.baseScore;
    }
    return left.index - right.index;
  });

  return scored.map((entry) => entry.item);
};

const redactApiKey = (text, apiKey) => {
  if (typeof text !== "string") return "External research request failed.";
  let clean = text;
  if (apiKey) {
    clean = clean.replaceAll(apiKey, "[REDACTED]");
  }
  return clean;
};

export class TavilyResearchProvider {
  constructor({ attemptTimeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    this.attemptTimeoutMs = attemptTimeoutMs;
  }
  /**
   * Executes one Tavily Search request.
   * Only documented Search API parameters are sent:
   * api_key, query, search_depth, max_results, topic, time_range.
   */
  async _executeSingleSearch(apiKey, query, options = {}) {
    const started = diagnosticNow();
    const trace = { operation: options.diagnosticKind ?? "baseline_finance", attempts: 0 };
    try {
      const result = await this._executeSingleSearchInternal(apiKey, query, options, trace);
      diagnostic("provider_operation", { provider: "tavily", operation: trace.operation, outcome: "success", durationMs: diagnosticElapsed(started), attemptCount: trace.attempts });
      return result;
    } catch (error) {
      diagnostic("provider_operation", { provider: "tavily", operation: trace.operation, outcome: "failure", durationMs: diagnosticElapsed(started), attemptCount: trace.attempts, reason: diagnosticReason(error) });
      throw error;
    }
  }
  async _executeSingleSearchInternal(apiKey, query, { topic, time_range, include_published_date = false, include_domains = null, operationDeadline = null } = {}, trace) {
    const payload = {
      api_key: apiKey,
      query,
      search_depth: "basic",
      max_results: 4,
      topic,
      time_range,
      ...(include_published_date ? { include_published_date: true } : {}),
      ...(Array.isArray(include_domains) && include_domains.length > 0 ? { include_domains } : {})
    };

    const startTime = Date.now();
    let lastError = null;

    for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt++) {
      operationDeadline?.assertActive();
      let response;
      let timeoutId;
      let controller;
      let onOperationAbort;
      const cleanup = () => { if (timeoutId) clearTimeout(timeoutId); if (onOperationAbort) operationDeadline?.signal.removeEventListener("abort", onOperationAbort); };
      const attemptStarted = diagnosticNow();
      let headerMs, bodyMs, statusCode;
      let phase = "headers", timedOut = false, outcome = "failure", emitted = false;
      const finish = () => {
        if (emitted) return;
        emitted = true;
        diagnostic("provider_attempt", { provider: "tavily", operation: trace.operation, attempt: trace.attempts, outcome,
          durationMs: diagnosticElapsed(attemptStarted), headerMs, bodyMs, statusCode, ...(timedOut ? { timeoutPhase: phase } : {}) });
      };
      try {
        controller = new AbortController();
        onOperationAbort = () => controller.abort(operationDeadline.signal.reason);
        operationDeadline?.signal.addEventListener("abort", onOperationAbort, { once: true });
        operationDeadline?.assertActive();
        timeoutId = setTimeout(() => controller.abort(), Math.min(this.attemptTimeoutMs, operationDeadline?.remainingMs() ?? Infinity));

        trace.attempts++;
        response = await waitForSignal(fetch(TAVILY_SEARCH_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal
        }), controller.signal);
        headerMs = diagnosticElapsed(attemptStarted);
        statusCode = response.status;
      } catch (err) {
        cleanup();
        operationDeadline?.assertActive();
        timedOut = err.name === "AbortError" || err.name === "TimeoutError";
        if (err.name === "AbortError" || err.name === "TimeoutError") {
          lastError = new AppError("Tavily research request timed out.", 504, "TIMEOUT_ERROR");
        } else {
          const rawMsg = err.message || "Network error during external research query.";
          lastError = new AppError(redactApiKey(rawMsg, apiKey), 502, "NETWORK_ERROR");
        }

        if (attempt <= MAX_RETRIES) {
          const jitter = 0.8 + Math.random() * 0.4;
          const waitTime = Math.round(INITIAL_RETRY_DELAY_MS * Math.pow(2, attempt - 1) * jitter);
          finish();
          if (operationDeadline && waitTime >= operationDeadline.remainingMs()) {
            diagnostic("provider_retry_diagnostic", { provider: "tavily", operation: trace.operation, attempt, reason: "retry_suppressed" });
            throw new AppError("Research request timed out. Please try again.", 504, "REQUEST_TIMEOUT");
          }
          diagnostic("provider_retry_diagnostic", { provider: "tavily", operation: trace.operation, attempt, reason: timedOut ? "timeout" : "network", delayMs: waitTime });
          await delayWithSignal(waitTime, operationDeadline?.signal);
          continue;
        } else {
          finish();
          throw lastError;
        }
      }

      if (response.status === 401 || response.status === 403) {
        cleanup();
        finish();
        throw new AppError("Tavily API authentication failed.", 500, "AUTH_ERROR");
      }

      if (response.status === 429) {
        cleanup();
        finish();
        throw new AppError("Tavily rate limit exceeded.", 429, "RATE_LIMIT_EXCEEDED");
      }

      if (response.status >= 400 && response.status < 500) {
        cleanup();
        finish();
        throw new AppError(`Tavily search request rejected (HTTP ${response.status}).`, response.status, "PROVIDER_ERROR");
      }

      if (!response.ok) {
        cleanup();
        lastError = new AppError(`Tavily search provider unavailable (HTTP ${response.status}).`, 502, "PROVIDER_ERROR");
        if (attempt <= MAX_RETRIES) {
          const jitter = 0.8 + Math.random() * 0.4;
          const waitTime = Math.round(INITIAL_RETRY_DELAY_MS * Math.pow(2, attempt - 1) * jitter);
          finish();
          if (operationDeadline && waitTime >= operationDeadline.remainingMs()) {
            diagnostic("provider_retry_diagnostic", { provider: "tavily", operation: trace.operation, attempt, reason: "retry_suppressed" });
            throw new AppError("Research request timed out. Please try again.", 504, "REQUEST_TIMEOUT");
          }
          diagnostic("provider_retry_diagnostic", { provider: "tavily", operation: trace.operation, attempt, reason: "server", delayMs: waitTime });
          await delayWithSignal(waitTime, operationDeadline?.signal);
          continue;
        } else {
          finish();
          throw lastError;
        }
      }

      let data;
      phase = "body";
      const bodyStarted = diagnosticNow();
      try {
        data = await waitForSignal(response.json(), controller.signal);
      } catch {
        bodyMs = diagnosticElapsed(bodyStarted);
        timedOut = controller.signal.aborted;
        finish();
        operationDeadline?.assertActive();
        if (timedOut) throw new AppError("Tavily research request timed out.", 504, "TIMEOUT_ERROR");
        throw new AppError("Tavily search provider returned unparseable JSON.", 502, "PROVIDER_ERROR");
      } finally { cleanup(); }
      bodyMs = diagnosticElapsed(bodyStarted);

      if (!data || typeof data !== "object" || !Array.isArray(data.results)) {
        finish();
        throw new AppError("Tavily search provider returned a malformed response structure.", 502, "PROVIDER_ERROR");
      }

      const durationMs = Date.now() - startTime;
      const responseTimeMs =
        typeof data.response_time === "number" && Number.isFinite(data.response_time) && data.response_time >= 0
          ? Math.round(data.response_time * 1000)
          : durationMs;

      const requestId =
        typeof data.request_id === "string" && data.request_id.trim()
          ? data.request_id.trim()
          : `tavily-${Date.now()}`;

      outcome = "success";
      finish();
      return {
        results: data.results,
        responseTimeMs,
        requestId,
        query
      };
    }
  }

  async searchCompanyResearch(options = {}) {
    const started = diagnosticNow();
    const trace = {};
    try {
      const result = await this._searchCompanyResearchInternal(options, trace);
      diagnostic("qualitative_research", { ...trace, outcome: trace.failureCount ? "partial" : "success", durationMs: diagnosticElapsed(started) });
      return result;
    } catch (error) {
      diagnostic("qualitative_research", { ...trace, outcome: "failure", durationMs: diagnosticElapsed(started) });
      throw error;
    }
  }
  async _searchCompanyResearchInternal({ company, ticker, officialUrls, officialDomains, operationDeadline = null } = {}, trace) {
    operationDeadline?.assertActive();
    if (typeof company !== "string" || !company.trim()) {
      throw new AppError("Company name must be a non-empty string.", 400, "INVALID_INPUT");
    }
    if (typeof ticker !== "string" || !ticker.trim()) {
      throw new AppError("Ticker symbol must be a non-empty string.", 400, "INVALID_INPUT");
    }

    const name = company.trim();
    const symbol = ticker.trim();
    const officialIssuerDomains = extractOfficialIssuerDomains(officialUrls, officialDomains);

    const apiKey = env.tavilyApiKey;
    if (!apiKey || typeof apiKey !== "string" || !apiKey.trim()) {
      throw new AppError("TAVILY_API_KEY is not configured.", 500, "CONFIG_ERROR");
    }

    // Search A: recent company news / catalysts / risks (news topic, last month).
    // Search B: earnings / guidance / financial outlook (finance topic, last year).
    // Search C (bounded): targeted official issuer domain search when verified issuer domains exist.
    // Search D (bounded): targeted exchange domain search when applicable (e.g., NSE/BSE for .NS/.BO).
    // Maximum requests per company: 4 (2 base + up to 2 targeted).
    const querySymbol = formatQueryTicker(symbol);
    const query1 = `${name} ${querySymbol} company announcements developments catalysts regulatory operational risks`;
    const query2 = `${name} ${querySymbol} earnings results quarterly annual performance financial guidance outlook`;
    const { issuerDomains, exchangeDomains } = buildTargetedDomainGroups({
      ticker: symbol,
      officialIssuerDomains
    });
    const issuerQuery = `${name} ${querySymbol} investor relations financial results annual report announcements`;
    const exchangeQuery = `${name} ${querySymbol} official announcements filings results`;

    const searchPromises = [
      this._executeSingleSearch(apiKey, query1, { topic: "news", time_range: "month", include_published_date: true, diagnosticKind: "baseline_news", operationDeadline }),
      this._executeSingleSearch(apiKey, query2, { topic: "finance", time_range: "year", include_published_date: true, diagnosticKind: "baseline_finance", operationDeadline }),
      ...(issuerDomains.length > 0
        ? [
            this._executeSingleSearch(apiKey, issuerQuery, {
              topic: "finance",
              time_range: "year",
              include_published_date: true,
              diagnosticKind: "targeted_issuer",
              operationDeadline,
              include_domains: issuerDomains
            })
          ]
        : []),
      ...(exchangeDomains.length > 0
        ? [
            this._executeSingleSearch(apiKey, exchangeQuery, {
              topic: "finance",
              time_range: "year",
              include_published_date: true,
              diagnosticKind: "targeted_exchange",
              operationDeadline,
              include_domains: exchangeDomains
            })
          ]
        : [])
    ];

    const settled = await Promise.allSettled(searchPromises);
    operationDeadline?.assertActive();
    trace.attemptedCount = settled.length;
    trace.successCount = settled.filter((r) => r.status === "fulfilled").length;
    trace.failureCount = settled.length - trace.successCount;
    const [res1, res2, ...targetedSettled] = settled;

    if (settled.every((r) => r.status === "rejected")) {
      throw res1.reason;
    }

    const successfulQueries = [];
    let combinedRawResults = [];
    let maxResponseTimeMs = 0;
    let fallbackRequestId = `tavily-${Date.now()}`;

    const processResult = (res, searchTopic) => {
      if (res?.status === "fulfilled") {
        successfulQueries.push(res.value.query);
        const tagged = res.value.results.map((item) => ({ ...item, _searchTopic: searchTopic }));
        combinedRawResults = combinedRawResults.concat(tagged);
        maxResponseTimeMs = Math.max(maxResponseTimeMs, res.value.responseTimeMs);
        fallbackRequestId = res.value.requestId;
      }
    };

    processResult(res1, "news");
    processResult(res2, "finance");
    for (const targetedRes of targetedSettled) {
      processResult(targetedRes, "finance");
    }
    const primaryPartialFailure = res1.status === "rejected" || res2.status === "rejected";

    const normalizeUrl = (u) => {
      try {
        const parsed = new URL(u);
        let pathname = parsed.pathname;
        if (pathname.length > 1 && pathname.endsWith('/')) {
          pathname = pathname.slice(0, -1);
        }
        return parsed.origin + pathname + parsed.search;
      } catch {
        return u;
      }
    };

    const seenByUrl = new Map();
    const deduplicatedResults = [];

    const parseDomain = (u) => {
      try {
        return new URL(u).hostname;
      } catch {
        return null;
      }
    };

    for (const item of combinedRawResults) {
      if (!item || !item.url) continue;
      const normalized = normalizeUrl(item.url);
      const existing = seenByUrl.get(normalized);
      if (!existing) {
        const classification = classifyExternalSource(item.url, { officialIssuerDomains });
        const sourceTypeValue = classification.valid ? classification.sourceType : undefined;
        const entry = {
          title: item?.title,
          url: item?.url,
          domain: parseDomain(item?.url),
          ...(sourceTypeValue ? { sourceType: sourceTypeValue } : {}),
          announcementStatus: classifyAnnouncementStatus(item, { sourceType: sourceTypeValue }),
          content: item?.content,
          relevanceScore: item?.score,
          publishedDate: parsePublishedDate(item?.published_date),
          _searchTopic: item._searchTopic
        };
        seenByUrl.set(normalized, entry);
        deduplicatedResults.push(entry);
      } else {
        if (item._searchTopic === "finance") {
          existing._searchTopic = "finance";
        }
        if (
          typeof item?.score === "number" &&
          Number.isFinite(item.score) &&
          (typeof existing.relevanceScore !== "number" ||
            !Number.isFinite(existing.relevanceScore) ||
            item.score > existing.relevanceScore)
        ) {
          existing.relevanceScore = item.score;
        }
      }
    }

    if (deduplicatedResults.length === 0) {
      throw new AppError("Tavily search provider returned a malformed response structure.", 502, "PROVIDER_ERROR");
    }

    const relevantResults = filterCompanyRelevantResults(deduplicatedResults, {
      company: name,
      ticker: symbol,
      minRelevanceScore: env.externalResearchMinRelevanceScore,
      officialIssuerDomains
    });

    if (relevantResults.length === 0) {
      throw new AppError(
        "No company-relevant external research results were found.",
        404,
        "NO_RELEVANT_EXTERNAL_RESEARCH"
      );
    }

    const retrievedAt = new Date().toISOString();
    const enrichedResults = relevantResults.map(({ _searchTopic, ...rest }) => {
      const maxAgeDays =
        _searchTopic === "finance" || isOfficialItem(rest, officialIssuerDomains)
          ? env.externalResearchFinanceMaxAgeDays
          : env.externalResearchNewsMaxAgeDays;
      const freshness = evaluateEvidenceFreshness(rest.publishedDate, retrievedAt, { maxAgeDays });
      // Match evaluateEvidenceFreshness's whole-day, strictly-greater boundary.
      // Undated and already-stale evidence is never represented as fresh.
      const freshnessDeadline = freshness.isStale === false
        ? evidenceFreshnessDeadline(Date.parse(freshness.publishedDate), maxAgeDays)
        : null;
      const normalizedScore =
        typeof rest.relevanceScore === "number" && Number.isFinite(rest.relevanceScore)
          ? rest.relevanceScore
          : 0;
      return {
        ...rest,
        relevanceScore: normalizedScore,
        publishedDate: freshness.publishedDate,
        ageInDays: freshness.ageInDays,
        isStale: freshness.isStale,
        ...(Number.isFinite(freshnessDeadline) ? { _freshnessDeadline: freshnessDeadline } : {})
      };
    });

    const prioritizedResults = prioritizeExternalResearchResults(enrichedResults, {
      company: name,
      ticker: symbol,
      officialIssuerDomains
    });

    const finalResults = prioritizedResults.slice(0, 8);

    const result = {
      company: {
        name,
        ticker: symbol
      },
      results: finalResults,
      metadata: {
        provider: "tavily",
        query: successfulQueries.length === 1 ? successfulQueries[0] : successfulQueries,
        retrievedAt,
        responseTimeMs: maxResponseTimeMs,
        requestId: fallbackRequestId,
        ...(primaryPartialFailure && { partialFailure: true })
      }
    };

    try {
      validateExternalResearch(result);
    } catch (err) {
      if (err instanceof ZodError) {
        throw new AppError(
          "Tavily search provider returned a malformed response structure.",
          502,
          "SCHEMA_VALIDATION_FAILED"
        );
      }
      throw err;
    }

    return result;
  }
}

export const tavilyResearchProvider = new TavilyResearchProvider();
