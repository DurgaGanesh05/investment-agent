import test from "node:test";
import assert from "node:assert/strict";
import { CombinedAnalysisSchema, validateNodeOutput } from "../src/schemas/researchSchemas.js";
import { extractFinancialCandidates, validateFinancialCandidates, buildVerifiedFacts } from "../src/utils/researchIntegrity.js";
import { buildMeasurementFixtures } from "./fixtures/promptMeasurementFixtures.js";

// Characterization only: these assertions document an existing protection gap.
// Passing this test does not endorse accepting the unsupported claims.
const analysis = (overview) => ({
  overview, industry: "Synthetic industry", strengths: ["Strong network"], risks: ["Competition"],
  fundamentalAssessment: { businessQuality: "Stable", competitiveAdvantage: "Scale", financialHealth: "Healthy" },
  keyCatalysts: ["Demand"], keyConcerns: ["Competition"], investmentThesis: "Balanced outlook",
  bullCase: "Demand improves", bearCase: "Demand weakens", recommendation: "Hold", confidence: 50, reasoning: "Balanced risks"
});

test("historical extractor gap persists while production report validation now rejects it", async () => {
  const fixture = (await buildMeasurementFixtures()).find((f) => f.id === "corporate_partial_no_evidence");
  const facts = buildVerifiedFacts(fixture.data, fixture.metrics);
  const unsupported = [
    "Revenue was 999999999999999999999.",
    "Revenue was 123456789.",
    "Revenue was INR 123456789.",
    "Revenue exceeded 123456789 last year.",
    "In 2021 revenue was 123456789."
  ];
  assert.ok(!facts.some((fact) => fact.field === "revenue" && fact.canonicalValue === 123456789));
  for (const sentence of unsupported) {
    assert.equal(extractFinancialCandidates(sentence).length, 0, sentence);
    assert.equal(validateFinancialCandidates(sentence, facts).valid, true, sentence);
    assert.throws(() => validateNodeOutput(CombinedAnalysisSchema, analysis(sentence), "analysis node", { verifiedFacts: facts }), { code: "UNSUPPORTED_FINANCIAL_CLAIM" });
  }
});

test("characterize controls: explicit unsupported notation rejected and nonfinancial integer allowed", () => {
  const rejected = [
    "Net interest margin was 4.1%.",
    "In 2021 revenue was USD 10 million.",
    "Operating margin improved by 5 percentage points.",
    "EPS was $9.99."
  ];
  for (const sentence of rejected) {
    assert.equal(validateFinancialCandidates(sentence, []).valid, false, sentence);
    assert.throws(() => validateNodeOutput(CombinedAnalysisSchema, analysis(sentence), "analysis node", { verifiedFacts: [] }), { code: "UNSUPPORTED_FINANCIAL_CLAIM" });
  }
  const harmless = "The company operates 3 business divisions.";
  assert.equal(validateFinancialCandidates(harmless, []).valid, true);
  assert.equal(validateNodeOutput(CombinedAnalysisSchema, analysis(harmless), "analysis node", { verifiedFacts: [] }).overview, harmless);
});
