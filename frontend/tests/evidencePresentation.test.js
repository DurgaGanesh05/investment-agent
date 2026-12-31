import assert from "node:assert/strict";
import test from "node:test";
import {
  governanceFor, provenanceFor, ratingFor, sourceLink, sourcesFor, supplementFor, utcDate
} from "../src/components/dashboard/evidence/evidencePresentation.js";
import { reportPresentation } from "../src/components/dashboard/reportPresentation.js";

const item = {
  title: "Example Industries proposed board appointment pending approval",
  url: "https://example.test/news", domain: "example.test", sourceType: "other",
  announcementStatus: "PENDING_APPROVAL", publishedDate: "2026-11-20T00:00:00.000Z",
  ageInDays: 5, isStale: false
};

test("source projection keeps headline qualifications and ordering without raw provider fields", () => {
  const external = { results: [
    { ...item, content: "private", relevanceScore: .8, _freshnessDeadline: 10 },
    { ...item, title: "If approved, the proposal could proceed", announcementStatus: "PROPOSED" },
    { ...item, title: "Alleged disclosure concerns", announcementStatus: "REPORTED_UNCONFIRMED" }
  ] };
  const before = structuredClone(external);
  const sources = sourcesFor(external);
  assert.deepEqual(sources.map(s => s.title), external.results.map(s => s.title));
  assert.deepEqual(sources.map(s => s.announcement), ["Pending approval", "Proposed", "Reported, unconfirmed"]);
  assert.equal(sources[0].published, "2026-11-20");
  assert.equal(sources[0].freshness, "Within freshness window");
  for (const key of ["content", "relevanceScore", "_freshnessDeadline", "claim", "citation"])
    assert(!Object.hasOwn(sources[0], key));
  assert.deepEqual(external, before);
});

test("missing or invalid publication never falls back to retrieval or a freshness claim", () => {
  for (const publishedDate of [undefined, null, "2026-02-30T00:00:00Z", "2026-01-01", 0, {}]) {
    const [source] = sourcesFor({ results: [{ ...item, publishedDate }], metadata: { retrievedAt: item.publishedDate } });
    assert.equal(source.published, null);
    assert.equal(source.freshness, "Freshness unknown");
  }
  assert.equal(utcDate("2026-11-25T12:02:01Z"), "2026-11-25 12:02:01 UTC");
  assert.equal(sourcesFor({ results: [{ ...item, isStale: true }] })[0].freshness, "Outside freshness window");
});

test("only HTTP(S) links with matching domains and no credentials are activated", () => {
  for (const url of [undefined, null, {}, "//example.test", "http:example.test", "https:///example.test",
    "javascript:alert(1)", "file:///etc/passwd", "data:text/html,Hi", "ftp://example.test",
    "https://example.test:99999", "https://other.test", "https://user:pass@example.test",
    "https://user@example.test","https://@example.test", "https://example.test/?api_key=secret",
    "https://example.test/space here", "https://example.test/%ZZ", "https://example.test\\other.test"]) {
    assert.equal(sourceLink(url, item.domain), null);
  }
  for (const url of ["http://example.test/", "https://example.test/news?q=press%20release#part"])
    assert.equal(sourceLink(url, item.domain), url);
});

test("unsafe and absent links retain plain text, malformed entries keep original index gaps", () => {
  const title = "<img src=x onerror=alert(1)>";
  const sources = sourcesFor({ results: [null, {}, { title: [] }, { title, url: "javascript:alert(1)" }, { title }] });
  assert.deepEqual(sources.map(s => [s.index, s.title, s.href]), [[3, title, null], [4, title, null]]);
  assert.deepEqual(sourcesFor(null), []);
  assert.deepEqual(sourcesFor({ results: "invalid" }), []);
});

test("only exact server governance references resolve, with no inferred links to narrative claims", () => {
  const sources = sourcesFor({ results: [null, item, { ...item, title: "Auditor opinion" }] });
  const lead = { sourceRef: "externalResearch.results[1]", topics: ["BOARD_AND_MANAGEMENT"], classification: "UNCONFIRMED_CLAIM" };
  const assessment = { status: "PARTIAL", evidence: [
    lead, { ...lead, sourceRef: "externalResearch.results[2]", topics: ["AUDITOR_AND_OPINION"], classification: "ATTRIBUTED_REPORT" },
    ...["externalResearch.results[0]", "externalResearch.results[01]", "externalResearch.results[1].title", "__proto__"].map(sourceRef => ({ ...lead, sourceRef }))
  ], topicsWithoutEvidence: ["PROMOTER_PLEDGING"], unavailable: ["INDEPENDENTLY_CONFIRMED_REGULATORY_FINDINGS"] };
  const before = structuredClone(assessment);
  const result = governanceFor(assessment, sources);
  assert.equal(result.partial, true);
  assert.deepEqual(result.leads.map(l => [l.source.title, l.classification]),
    [[item.title, "Unconfirmed claim"], ["Auditor opinion", "Attributed report"]]);
  assert.deepEqual(result.gaps, ["Promoter pledging"]);
  assert.deepEqual(result.missing, ["independently confirmed regulatory findings"]);
  assert.deepEqual(assessment, before);
});

test("unavailable and missing governance assessments generate no findings", () => {
  assert.equal(governanceFor(undefined, []), null);
  assert.equal(governanceFor({ status: "GOOD" }, []), null);
  const result = governanceFor({ status: "UNAVAILABLE", evidence: [] }, sourcesFor({ results: [item] }));
  assert.equal(result.partial, false);
  assert.deepEqual(result.leads, []);
});

test("financial provenance requires verified issuer, eligible units and separate statement dates", () => {
  const meta = { currency: "INR", currencySource: "EXCHANGE_POLICY", unit: "CURRENCY",
    scale: "FULL", scaleVerification: "POLICY_VERIFIED", scaleSource: "INDIANAPI_STOCK_INR_CRORES_POLICY" };
  const p = { fiscalDate: "2026-03-31", periodType: "Annual", currency: "INR", reportingBasis: "UNKNOWN",
    incomeStatement: { fiscalDate: "2026-03-31" }, revenue: 0, operatingCashFlow: 1,
    cashFlowStatement: { fiscalDate: "2026-03-31", usable: false },
    fieldMetadata: { revenue: meta, operatingCashFlow: meta } };
  const b = { ...p, fiscalDate: "2025-03-31", balanceSheet: { fiscalDate: "2025-03-31" },
    totalAssets: 1, fieldMetadata: { totalAssets: meta } };
  const data = { company: { ticker: "EX.NS", issuerType: "CORPORATE" }, financials: {
    annualPeriods: [p], balanceSheetAnnualPeriods: [b]
  }, metadata: { source: "IndianAPI", providerIdentity: { verified: true, ticker: "EX.NS", provider: "IndianAPI" } } };
  const before = structuredClone(data);
  assert.deepEqual(provenanceFor(data).periods.map(x => x.date), [p.fiscalDate, b.fiscalDate, undefined]);
  assert.equal(provenanceFor(data).periods[0].basis, "Unknown reporting basis");
  assert.deepEqual(data, before);
  meta.scaleVerification = "UNVERIFIED";
  assert(provenanceFor(data).periods.every(x => !x.date));
  data.metadata.providerIdentity.ticker = "OTHER.NS";
  assert.equal(provenanceFor(data).verified, false);
});

test("supplementary numeric values remain isolated from evidence and rating", () => {
  const supplemental = { provider: "YAHOO_FINANCE", status: "PARTIAL", observations: [{ value: 123456, calculationEligible: false }] };
  assert.equal(supplementFor(supplemental), "Partial");
  assert.equal(supplementFor({ ...supplemental, provider: "unknown" }), null);
  assert.equal(supplementFor(null), null);
  const r = { recommendation: null, confidence: null, financialData: { metadata: { completeness: { status: "COMPLETE" } } },
    resolution: { financialDataStatus: "COMPLETE" }, supplementaryFinancialData: supplemental,
    ratingAssessment: { status: "INSUFFICIENT_EVIDENCE", rating: null,
      reasons: ["ELIGIBLE_BANK_VALUATION_UNAVAILABLE", "NO_VALIDATED_DIRECTIONAL_RATING_METHOD", "unknown"] } };
  const before = structuredClone(r);
  assert.equal(ratingFor(r.ratingAssessment).length, 2);
  assert.equal(ratingFor(null), null);
  assert.equal(reportPresentation(r).rating, "Unrated");
  assert.equal(reportPresentation(r).confidence, "Unavailable");
  assert.deepEqual(r, before);
});
