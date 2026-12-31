import assert from "node:assert/strict";
import test from "node:test";
import { activeSection, reportPresentation } from "../src/components/dashboard/reportPresentation.js";

function report() {
  return {
    ticker: "EX.NS", recommendation: null, confidence: null,
    ratingAssessment: { status: "INSUFFICIENT_EVIDENCE" },
    resolution: { providerVerified: true, ticker: "EX.NS", financialDataStatus: "COMPLETE", exchange: "NSE" },
    financialData: { metadata: { completeness: { status: "COMPLETE" } } }
  };
}

test("complete coverage does not imply a rating or supply missing period metadata", () => {
  assert.deepEqual(reportPresentation(report()), {
    partial: false, rating: "Unrated", confidence: "Unavailable", insufficient: true,
    exchange: "NSE", period: null, source: null, basis: null
  });
});

test("partial status on either source wins and unverified exchange is omitted", () => {
  const data = report();
  data.resolution.financialDataStatus = "PARTIAL";
  data.resolution.providerVerified = false;
  assert.equal(reportPresentation(data).partial, true);
  assert.equal(reportPresentation(data).exchange, null);
  data.resolution.financialDataStatus = "COMPLETE";
  data.financialData.metadata.completeness.status = "PARTIAL";
  delete data.resolution.exchange;
  delete data.ratingAssessment;
  assert.equal(reportPresentation(data).partial, true);
  assert.equal(reportPresentation(data).rating, "Unrated");
});

test("supported ratings and zero confidence are presented verbatim", () => {
  for (const recommendation of ["Hold", "Invest", "Avoid"]) {
    const display = reportPresentation({ ...report(), recommendation, confidence: 0, ratingAssessment: undefined });
    assert.equal(display.rating, recommendation);
    assert.equal(display.confidence, "0%");
  }
});

test("short reports keep the selected visible heading active at the scroll limit", () => {
  const targets = ["summary", "scenarios", "reasoning"].map((id, index) => ({
    id, getBoundingClientRect: () => ({ top: [-300, 168, 425][index] })
  }));
  assert.equal(activeSection(targets, true, targets[1]), "scenarios");
  assert.equal(activeSection(targets, true, targets[2]), "reasoning");
  assert.equal(activeSection(targets, true, targets[0]), "reasoning");
  assert.equal(activeSection(targets, false, null), "scenarios");
});
