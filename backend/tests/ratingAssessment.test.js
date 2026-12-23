import test from "node:test";
import assert from "node:assert/strict";
import { assessRating } from "../src/services/ratingAssessmentService.js";
import { assessValuation } from "../src/services/valuationAssessmentService.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";

function financialSnapshot(issuerType = "CORPORATE") {
  const ticker = "TEST.NS";
  const epsMeta = { unit: "CURRENCY_PER_SHARE", currency: "INR", scale: "FULL", scaleVerification: "VERIFIED" };
  const period = {
    fiscalDate: "2026-03-31", periodType: "Annual", currency: "INR", consolidated: true,
    alignmentVerificationStatus: "VERIFIED",
    eps: 5, revenue: 100, netIncome: 20, totalAssets: 200, totalLiabilities: 110,
    totalShareholderEquity: 90, interestIncomeBank: 50, netInterestIncome: 20,
    fieldMetadata: { eps: epsMeta }
  };
  return {
    company: { name: "Test Industries", ticker, issuerType, currency: "INR" },
    market: { price: 100, currency: "INR", fieldMetadata: { price: epsMeta } },
    financials: { ...period, annualPeriods: [period] },
    metadata: { source: "IndianAPI", providerIdentity: { provider: "IndianAPI", verified: true, ticker } }
  };
}

const assess = (financialData, externalResearch) => assessRating({
  financialData, valuationAssessment: assessValuation({ financialData }), externalResearch
});

test("eligible annual P/E and complete finances still cannot support a corporate or bank rating", () => {
  for (const issuerType of ["CORPORATE", "BANK"]) {
    const data = financialSnapshot(issuerType);
    const before = structuredClone(data);
    const metrics = calculateFinancialMetrics(data);
    assert.equal(metrics.current.peRatio, 20);
    const result = assess(data);
    assert.equal(result.status, "INSUFFICIENT_EVIDENCE");
    assert.equal(result.rating, null);
    assert.equal(result.issuerType, issuerType);
    assert.equal(result.coverage.financial.status, "COMPLETE");
    assert.ok(result.reasons.includes(issuerType === "BANK" ? "ELIGIBLE_BANK_VALUATION_UNAVAILABLE" : "ELIGIBLE_VALUATION_UNAVAILABLE"));
    assert.ok(result.reasons.includes("COMPARABLE_VALUATION_BENCHMARK_UNAVAILABLE"));
    assert.deepEqual(result.coverage.valuation, { status: "OBSERVATION_ONLY", benchmarkAvailable: false });
    assert.deepEqual(data, before);
    assert.deepEqual(calculateFinancialMetrics(data), metrics);
  }
});

test("missing, incompatible or unverified inputs have explicit coverage and no rating", () => {
  const missing = financialSnapshot();
  missing.market.price = null;
  assert.equal(assess(missing).coverage.financial.status, "INCOMPLETE");
  assert.ok(assess(missing).coverage.financial.missingFields.includes("market.price"));
  assert.equal(assess(missing).coverage.valuation.status, "UNAVAILABLE");

  const incompatible = financialSnapshot();
  incompatible.market.currency = "USD";
  const result = assess(incompatible);
  assert.equal(result.rating, null);
  assert.ok(result.reasons.includes("FINANCIAL_INPUTS_INCOMPATIBLE"));
  assert.equal(result.coverage.valuation.status, "UNAVAILABLE");

  const unverified = financialSnapshot("UNKNOWN");
  unverified.metadata.providerIdentity.ticker = "OTHER.NS";
  assert.equal(assess(unverified).coverage.financial.status, "UNAVAILABLE");
  assert.ok(assess(unverified).reasons.includes("VERIFIED_PRIMARY_IDENTITY_REQUIRED"));
  assert.ok(assess(unverified).reasons.includes("SECTOR_APPLICABILITY_UNVERIFIED"));

  const invalid = financialSnapshot();
  invalid.financials.eps = invalid.financials.annualPeriods[0].eps = -1;
  assert.equal(assess(invalid).coverage.valuation.status, "UNAVAILABLE");
  assert.equal(assess(invalid).rating, null);
});

test("external reports contribute freshness coverage only, including alleged or confirmed-looking reports", () => {
  const data = financialSnapshot();
  const absent = assess(data);
  const item = {
    title: "Unconfirmed issuer report", content: "Unverified allegations.",
    url: "https://example.test/report", domain: "example.test", relevanceScore: 0.9,
    announcementStatus: "CONFIRMED", sourceType: "official_exchange_nse",
    publishedDate: "2026-11-30T00:00:00Z"
  };
  const externalResearch = {
    company: { ticker: data.company.ticker, name: data.company.name },
    results: [{ ...item, isStale: false }, { ...item, isStale: true }, { ...item, publishedDate: null, isStale: null }],
    metadata: { provider: "tavily", query: "fixture", retrievedAt: "2026-12-01T00:00:00Z", requestId: "fixture", responseTimeMs: 1, partialFailure: true }
  };
  const result = assess(data, externalResearch);
  assert.deepEqual(result.coverage.externalEvidence, {
    status: "ATTRIBUTED_ONLY", sourceCount: 3, freshCount: 1, staleCount: 1, unknownFreshnessCount: 1, partialAcquisition: true
  });
  assert.equal(result.status, absent.status);
  assert.equal(result.rating, null);
  assert.deepEqual(result.reasons, absent.reasons);
  assert.equal(assess(data, { ...externalResearch, company: { name: "Other", ticker: "OTHER.NS" } }).coverage.externalEvidence.status, "UNAVAILABLE");
});
