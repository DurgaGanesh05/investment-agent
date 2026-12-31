import { createResearchRequest } from "../src/utils/researchRequest.js";
import test from "node:test";
import assert from "node:assert/strict";
import { validateResearchResult, isResearchResult } from "../src/utils/researchResultValidation.js";

const report = () => ({
  company: "Example", ticker: "EXAMPLE.NS", industry: "Industry", overview: "Overview",
  investmentThesis: "Thesis", bullCase: "Bull", bearCase: "Bear", reasoning: "Reasoning",
  strengths: ["Strength"], risks: ["Risk"], keyCatalysts: ["Catalyst"], keyConcerns: ["Concern"],
  fundamentalAssessment: { businessQuality: "Good", competitiveAdvantage: "Scale", financialHealth: "Stable" },
  recommendation: "Hold", confidence: 50,
  resolution: { ticker: "EXAMPLE.NS", verificationStatus: "PROVIDER_VERIFIED", providerVerified: true, financialDataStatus: "PARTIAL" },
  financialData: {
    company: { name: "Example", ticker: "EXAMPLE.NS", issuerType: "CORPORATE" }, market: { price: 1 },
    metadata: { source: "IndianAPI", providerIdentity: { verified: true }, completeness: { complete: true, status: "PARTIAL" } },
    financials: { annualPeriods: [{ revenue: 1, netIncome: 1, eps: 1, totalAssets: 1, totalLiabilities: 1 }] }
  },
  financialMetrics: {
    current: { netProfitMargin: null, returnOnAssets: 1, liabilityToAssetRatio: 1, peRatio: null },
    annual: [{ fiscalDate: "2026-03-31", netProfitMargin: null, returnOnAssets: 1, liabilityToAssetRatio: 1 }]
  }
});

test("research validator accepts nullable supported metrics without annual P/E", () => {
  assert.deepEqual(validateResearchResult(report()), { valid: true, rule: null });
  assert.equal(isResearchResult(report()), true);
});

test("research validator reports only a fixed rule for malformed report data", () => {
  const value = report();
  delete value.financialMetrics.current.peRatio;
  value.secret = "private-response-sentinel";
  assert.deepEqual(validateResearchResult(value), { valid: false, rule: "CURRENT_METRIC_SHAPE" });
  assert.equal(JSON.stringify(validateResearchResult(value)).includes("private-response-sentinel"), false);
});

test("accepts the controller's unrated report with complete or partial financial coverage", () => {
  for (const status of ["COMPLETE", "PARTIAL"]) {
    const value = report();
    value.recommendation = null;
    value.confidence = null;
    value.ratingAssessment = { status: "INSUFFICIENT_EVIDENCE", rating: null, methodology: "V1_E_EVIDENCE_ELIGIBILITY" };
    value.resolution.financialDataStatus = status;
    value.financialData.metadata.completeness.status = status;
    assert.deepEqual(validateResearchResult(value), { valid: true, rule: null });
  }
});

test("nullable rating fields still reject missing, malformed and out-of-range values", () => {
  for (const recommendation of [undefined, "", "Unknown", 0]) {
    assert.equal(validateResearchResult({ ...report(), recommendation, confidence: null }).rule, "RECOMMENDATION");
  }
  for (const confidence of [undefined, "50", -1, 101, 0.5]) {
    assert.equal(validateResearchResult({ ...report(), recommendation: null, confidence }).rule, "CONFIDENCE");
  }
});

test("the request lifecycle delivers validated partial reports with explicit null ratings", async () => {
  const data = { ...report(), recommendation: null, confidence: null,
    ratingAssessment: { status: "INSUFFICIENT_EVIDENCE", rating: null } };
  const states = [];
  const request = createResearchRequest({ post: async () => ({ data }) }, state => states.push(state));
  await request.submit(data.company);
  assert.deepEqual(states.map(state => state.status), ["pending", "success"]);
  assert.equal(states[1].result, data);
});

test("long conditional scenarios and unequal nonempty lists survive validation intact", () => {
  const value = report();
  value.bullCase = "If demand improves, utilization could recover. ".repeat(40);
  value.risks = ["Demand may soften.", "Input costs could rise.", "Supply may be disrupted."];
  value.keyCatalysts = ["Subject to approval, expansion may proceed.", "Demand could improve."];
  value.recommendation = null;
  value.confidence = null;
  const original = structuredClone(value);
  assert.equal(isResearchResult(value), true);
  assert.deepEqual(value, original);
  for (const key of ["strengths", "risks", "keyCatalysts", "keyConcerns"]) {
    assert.equal(isResearchResult({ ...value, [key]: [] }), false);
  }
  for (const key of ["overview", "investmentThesis", "bullCase", "bearCase", "reasoning"]) {
    assert.equal(isResearchResult({ ...value, [key]: " " }), false);
  }
});

test("an immediate valid response publishes success without waiting for motion or a timer", async () => {
  const data = report();
  const states = [];
  const request = createResearchRequest({ post: async () => ({ data }) }, s => states.push(s));
  const done = request.submit(data.company);
  await Promise.resolve();
  assert.deepEqual(states.map(s => s.status), ["pending", "success"]);
  assert.equal(states[1].result, data);
  await done;
});
