import { statements, statementView } from "../financial/financialPresentation.js";

const topics = {
  PROMOTER_OWNERSHIP: "Promoter ownership",
  INSTITUTIONAL_OWNERSHIP: "Institutional ownership",
  SHAREHOLDING_CONCENTRATION: "Shareholding concentration",
  PROMOTER_PLEDGING: "Promoter pledging",
  BOARD_AND_MANAGEMENT: "Board and management",
  AUDITOR_AND_OPINION: "Auditor and audit opinion",
  RELATED_PARTY_TRANSACTIONS: "Related-party transactions",
  REGULATORY_PROCEEDINGS: "Regulatory proceedings",
  GOVERNANCE_CONTROVERSIES: "Governance controversies",
  DISCLOSURE_AND_TRANSPARENCY: "Disclosure and transparency"
};

const categories = {
  official_issuer: "Issuer", official_exchange_nse: "NSE", official_exchange_bse: "BSE",
  regulatory_sec: "SEC", other: "Other source"
};
const announcements = {
  CONFIRMED: "Confirmed", PROPOSED: "Proposed", PENDING_APPROVAL: "Pending approval",
  REPORTED_UNCONFIRMED: "Reported, unconfirmed", SPECULATIVE: "Speculative", UNKNOWN: "Unknown"
};
const ratingReasons = {
  VERIFIED_PRIMARY_IDENTITY_REQUIRED: "Primary issuer verification is required.",
  SECTOR_APPLICABILITY_UNVERIFIED: "Sector applicability is unverified.",
  CORE_FINANCIAL_DATA_INCOMPLETE: "Core financial data is incomplete.",
  FINANCIAL_INPUTS_INCOMPATIBLE: "Financial inputs are incompatible.",
  ELIGIBLE_BANK_VALUATION_UNAVAILABLE: "An eligible bank valuation is unavailable.",
  ELIGIBLE_VALUATION_UNAVAILABLE: "An eligible valuation is unavailable.",
  COMPARABLE_VALUATION_BENCHMARK_UNAVAILABLE: "A comparable valuation benchmark is missing.",
  NO_VALIDATED_DIRECTIONAL_RATING_METHOD: "No validated method supports a directional rating."
};

function label(map, key) {
  return typeof key === "string" && Object.hasOwn(map, key) ? map[key] : null;
}

function labels(map, keys) {
  return Array.isArray(keys) ? keys.slice(0, Object.keys(map).length).map(key => label(map, key)).filter(Boolean) : [];
}

export function utcDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value) ||
      !Number.isFinite(Date.parse(value))) return null;
  const iso = new Date(value).toISOString();
  return iso.slice(0, 19) === value.slice(0, 19) ? iso.slice(0, 19).replace("T", " ") + " UTC" : null;
}

export function sourceLink(value, domain) {
  if (typeof value !== "string" || !/^https?:\/\/[^/?#@\\]+(?:[/?#]|$)/i.test(value) ||
      /[\s\\]|%(?![a-f\d]{2})/i.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || domain !== url.hostname ||
        [...url.searchParams.keys()].some(key => /^(?:api[_-]?key|access[_-]?token|token|password|secret|authorization)$/i.test(key)) ||
        !/^[a-z\d.-]+$/i.test(url.hostname) ||
        url.hostname.split(".").some(part => !part || part.startsWith("-") || part.endsWith("-"))) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function sourcesFor(external) {
  if (!Array.isArray(external?.results)) return [];
  // Retain original positions even when a malformed record cannot be displayed.
  return external.results.slice(0, 8).map((item, index) => {
    if (typeof item?.title !== "string" || !item.title.trim()) return null;
    const published = utcDate(item.publishedDate);
    const href = sourceLink(item.url, item.domain);
    return {
      index, title: item.title, href, domain: href ? item.domain : null,
      category: label(categories, item.sourceType) ?? "Other source",
      announcement: label(announcements, item.announcementStatus) ?? "Unknown",
      published: published?.slice(0, 10) ?? null,
      freshness: !published || typeof item.isStale !== "boolean" ? "Freshness unknown"
        : item.isStale ? "Outside freshness window" : "Within freshness window"
    };
  }).filter(Boolean);
}

export function governanceFor(assessment, sources) {
  const partial = assessment?.status === "PARTIAL";
  if (!partial && assessment?.status !== "UNAVAILABLE") return null;
  const leads = [];
  if (partial && Array.isArray(assessment.evidence)) {
    for (const item of assessment.evidence.slice(0, 8)) {
      const source = sources.find(s => item?.sourceRef === `externalResearch.results[${s.index}]`);
      const classification = label({ ATTRIBUTED_REPORT: "Attributed report", UNCONFIRMED_CLAIM: "Unconfirmed claim" }, item?.classification);
      const subjects = labels(topics, item?.topics);
      if (source && classification && subjects.length) leads.push({ source, classification, subjects });
    }
  }
  const missing = labels({
    VERIFIED_STRUCTURED_GOVERNANCE_OBSERVATIONS: "verified structured governance observations",
    INDEPENDENTLY_CONFIRMED_REGULATORY_FINDINGS: "independently confirmed regulatory findings"
  }, assessment.unavailable);
  return { partial, leads, missing, gaps: labels(topics, assessment.topicsWithoutEvidence) };
}

export function provenanceFor(data) {
  const { metadata, company } = data;
  const identity = metadata.providerIdentity;
  const primary = metadata.source === "IndianAPI";
  const verified = primary && identity?.verified === true && identity.provider === metadata.source &&
    identity.ticker === company.ticker;
  const periods = Object.entries(statements).map(([key, title]) => {
    const view = verified ? statementView(data, key) : null;
    const latest = view?.columns.filter(c => typeof c.date === "string" && utcDate(c.date + "T00:00:00Z"))
      .sort((a, b) => b.date.localeCompare(a.date))[0];
    return { title, date: latest?.date, basis: latest?.basis };
  });
  return { primary, verified, periods, retrieved: utcDate(metadata.retrievedAt) };
}

export function ratingFor(rating) {
  return rating?.status === "INSUFFICIENT_EVIDENCE" && rating.rating === null
    ? labels(ratingReasons, rating.reasons) : null;
}

export function supplementFor(data) {
  if (data?.provider !== "YAHOO_FINANCE") return null;
  return label({ AVAILABLE: "Available", PARTIAL: "Partial", DISABLED: "Disabled", UNAVAILABLE: "Unavailable" }, data.status);
}
