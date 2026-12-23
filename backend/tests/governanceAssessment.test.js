import test from "node:test";
import assert from "node:assert/strict";
import { assessGovernance } from "../src/services/governanceAssessmentService.js";

const ticker = "EXAMPLE.NS";
const financialData = {
  company: { name: "Example Industries Limited", ticker },
  metadata: { providerIdentity: { verified: true, ticker, provider: "IndianAPI", companyName: "Example Industries Limited" } }
};

function research(results, symbol = ticker) {
  return {
    company: { name: "Example Industries Limited", ticker: symbol },
    metadata: { provider: "tavily", retrievedAt: "2026-12-01T00:00:00Z", responseTimeMs: 1, requestId: "fixture", query: "fixture" },
    results
  };
}

function item(title, extra = {}) {
  return {
    title, url: "https://example.test/news", domain: "example.test", content: "Synthetic test evidence.",
    publishedDate: "2026-11-30T00:00:00Z", relevanceScore: 0.9, ...extra
  };
}

test("absence, unrelated evidence and failed identity binding yield unavailable governance", () => {
  const headline = item("Example Industries promoter holdings disclosed");
  for (const externalResearch of [null, research([]), research([headline], "OTHER.NS"), research([
    item("Other Industries auditor resigns", { content: "Mentions Example Industries." }),
    item("Other Industries promoter holdings", { url: "https://example.test/EXAMPLE.NS" }),
    item("Example Industries Board Meeting Outcome"),
    item("Example Industries auditor resigns", { url: "javascript:alert(1)", domain: "" })
  ])]) {
    const result = assessGovernance({ financialData, externalResearch, supplementaryFinancialData: { promoterOwnership: 80 } });
    assert.equal(result.status, "UNAVAILABLE");
    assert.deepEqual(result.evidence, []);
    assert.equal(result.topicsWithoutEvidence.length, 10);
    assert.ok(result.limitations.includes("MISSING_EVIDENCE_DOES_NOT_IMPLY_GOOD_GOVERNANCE"));
  }
  assert.equal(assessGovernance({ externalResearch: research([headline]) }).status, "UNAVAILABLE");
});

test("evidence retains source indices and separates unconfirmed claims from attributed reports", () => {
  const sources = [
    item("Example Industries quarterly results"),
    item("Example Industries promoter holdings and institutional ownership in shareholding pattern"),
    item("EXAMPLE.NS: Alleged promoter pledging and disclosure failures", { announcementStatus: "CONFIRMED" }),
    item("Example Industries regulatory order", { sourceType: "regulatory_sec", announcementStatus: "CONFIRMED" }),
    item("Example Industries director appointment and related-party transactions", { announcementStatus: "PENDING_APPROVAL" }),
    item("Example Industries auditor change and governance controversy", { content: "A whistleblower reportedly made allegations." })
  ];
  const result = assessGovernance({ financialData, externalResearch: research(sources) });
  assert.equal(result.status, "PARTIAL");
  assert.deepEqual(result.evidence, [
    { sourceRef: "externalResearch.results[1]", topics: ["PROMOTER_OWNERSHIP", "INSTITUTIONAL_OWNERSHIP", "SHAREHOLDING_CONCENTRATION"], classification: "ATTRIBUTED_REPORT" },
    { sourceRef: "externalResearch.results[2]", topics: ["PROMOTER_PLEDGING", "DISCLOSURE_AND_TRANSPARENCY"], classification: "UNCONFIRMED_CLAIM" },
    { sourceRef: "externalResearch.results[3]", topics: ["REGULATORY_PROCEEDINGS"], classification: "ATTRIBUTED_REPORT" },
    { sourceRef: "externalResearch.results[4]", topics: ["BOARD_AND_MANAGEMENT", "RELATED_PARTY_TRANSACTIONS"], classification: "UNCONFIRMED_CLAIM" },
    { sourceRef: "externalResearch.results[5]", topics: ["AUDITOR_AND_OPINION", "GOVERNANCE_CONTROVERSIES"], classification: "UNCONFIRMED_CLAIM" }
  ]);
  assert.deepEqual(result.topicsWithoutEvidence, []);
  assert.deepEqual(result.unavailable, ["VERIFIED_STRUCTURED_GOVERNANCE_OBSERVATIONS", "INDEPENDENTLY_CONFIRMED_REGULATORY_FINDINGS"]);
});
