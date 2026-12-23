import { ExternalResearchMetadataSchema, ExternalResearchResultItemSchema } from "../schemas/externalResearchSchemas.js";
import { normalizeCompanyName, verifyCompanyNameIdentity } from "./companyResolution/companyNameNormalizer.js";

const topics = {
  PROMOTER_OWNERSHIP: /\bpromoters?['’]?\s+(?:shareholdings?|holdings?|ownership|stakes?)\b/iu,
  INSTITUTIONAL_OWNERSHIP: /\binstitutional\s+(?:shareholdings?|holdings?|ownership|stakes?)\b/iu,
  SHAREHOLDING_CONCENTRATION: /\b(?:shareholding\s+(?:pattern|concentration)|ownership\s+concentration|concentrated\s+ownership)\b/iu,
  PROMOTER_PLEDGING: /\b(?:promoters?[^.;!?]{0,40}\bpledg\w*|pledg\w*[^.;!?]{0,40}\bpromoters?)\b/iu,
  BOARD_AND_MANAGEMENT: /\b(?:board\s+(?:composition|independence|appointment|resignation)|independent\s+directors?|director\s+(?:appointment|resignation)|(?:ceo|chairperson|chief executive)\s+(?:appointment|resignation|succession|steps down|resigns)|appoints\s+(?:a\s+)?(?:new\s+)?(?:ceo|chairperson|chief executive))\b/iu,
  AUDITOR_AND_OPINION: /\b(?:auditors?|audit\s+(?:opinion|qualification|report)|qualified\s+audit)\b/iu,
  RELATED_PARTY_TRANSACTIONS: /\brelated[-\s]+party\s+(?:transactions?|deals?|disclosures?)\b/iu,
  REGULATORY_PROCEEDINGS: /\b(?:regulatory\s+(?:investigations?|probes?|proceedings?|enforcement|orders?|findings?|penalt(?:y|ies))|show[-\s]+cause\s+notice|enforcement\s+actions?|(?:sebi|rbi)\s+(?:probes?|investigates?|fines?|penali[sz]es|orders?))\b/iu,
  GOVERNANCE_CONTROVERSIES: /\b(?:governance\s+(?:controvers(?:y|ies)|concerns?|failures?|allegations?)|whistle[-\s]?blower|accounting\s+fraud)\b/iu,
  DISCLOSURE_AND_TRANSPARENCY: /\b(?:disclosure\s+(?:failures?|breaches?|concerns?|violations?|lapses?)|transparency\s+(?:concerns?|failures?)|inadequate\s+disclosures?|delayed\s+disclosures?)\b/iu
};

const unconfirmedStatuses = new Set(["PROPOSED", "PENDING_APPROVAL", "REPORTED_UNCONFIRMED", "SPECULATIVE"]);
const unconfirmedWording = /\b(?:alleg\w*|unconfirmed|rumou?rs?|speculat\w*|reportedly|accus\w*|suspect\w*|claims?|proposed|pending)\b/iu;
const searchText = value => value.normalize("NFKC").replace(/[\u2010-\u2015\u2212]/gu, "-");

function issuerTitleMatcher(company) {
  // Require a qualified ticker or a full issuer name in the headline. A
  // mention is enough to surface a source lead, never to establish a finding.
  const ticker = company.ticker;
  const words = value => searchText(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const tickerPattern = /^[A-Z0-9-]+\.(?:NS|BO)$/.test(ticker)
    ? new RegExp(`(?<![\\p{L}\\p{N}.-])${ticker.replace(".", "\\.")}(?![\\p{L}\\p{N}.-])`, "iu")
    : null;
  let names = [];
  try {
    const normalized = normalizeCompanyName(company.name);
    names = [normalized.tokenKey, ...normalized.keys.filter(key => key.kind === "legal-suffix-token").map(key => key.value)]
      .map(words).filter(name => name.includes(" "));
  } catch {
    // An unusable company name may still have an exact listing ticker.
  }
  return title => tickerPattern?.test(title) || names.some(name => ` ${words(title)} `.includes(` ${name} `));
}

export function assessGovernance({ financialData, externalResearch } = {}) {
  const evidence = [];
  const company = financialData?.company;
  const identity = financialData?.metadata?.providerIdentity;
  const metadata = ExternalResearchMetadataSchema.safeParse(externalResearch?.metadata);
  if (identity?.verified === true && identity.provider === "IndianAPI" && identity.ticker &&
      identity.ticker === company?.ticker && verifyCompanyNameIdentity(identity.companyName, company.name) &&
      externalResearch?.company?.ticker === company.ticker && metadata.success &&
      metadata.data.provider === "tavily" && Array.isArray(externalResearch.results)) {
    const matchesIssuer = issuerTitleMatcher(company);
    // Keep the original indices so every reference resolves in the public
    // externalResearch array, which preserves the upstream order.
    externalResearch.results.slice(0, 8).forEach((item, index) => {
      const result = ExternalResearchResultItemSchema.safeParse(item);
      if (!result.success) return;
      const { title, url, content, announcementStatus } = result.data;
      const source = URL.parse(url);
      if (!source) return;
      if (!["https:", "http:"].includes(source.protocol) || source.username || source.password || !matchesIssuer(title)) return;
      const matched = Object.entries(topics)
        .filter(([, pattern]) => pattern.test(searchText(title)))
        .map(([topic]) => topic);
      if (!matched.length) return;
      evidence.push({
        sourceRef: `externalResearch.results[${index}]`,
        topics: matched,
        classification: unconfirmedStatuses.has(announcementStatus) || unconfirmedWording.test(`${title} ${content}`)
          ? "UNCONFIRMED_CLAIM" : "ATTRIBUTED_REPORT"
      });
    });
  }

  return {
    status: evidence.length ? "PARTIAL" : "UNAVAILABLE",
    evidence,
    unavailable: ["VERIFIED_STRUCTURED_GOVERNANCE_OBSERVATIONS", "INDEPENDENTLY_CONFIRMED_REGULATORY_FINDINGS"],
    topicsWithoutEvidence: Object.keys(topics).filter(topic => !evidence.some(item => item.topics.includes(topic))),
    limitations: [
      "EXISTING_RESEARCH_ONLY",
      "HEADLINE_MATCHING_DOES_NOT_BIND_CLAIMS_TO_ISSUER",
      "SOURCE_REPORTS_NOT_INDEPENDENTLY_VERIFIED",
      "MISSING_EVIDENCE_DOES_NOT_IMPLY_GOOD_GOVERNANCE"
    ]
  };
}
