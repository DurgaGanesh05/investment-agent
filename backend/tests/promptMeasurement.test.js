import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { buildAnalysisPrompt, formatVerifiedFinancialContext } from "../src/prompts/researchPrompts.js";
import { estimateMessagesTokens, validateGroqRequestBudget, DEFAULT_GROQ_COMPLETION_TOKENS, DEFAULT_GROQ_MAX_REQUEST_TOKENS, setGroqClient, resetGroqClient } from "../src/services/groqService.js";
import { ANALYSIS_COMPLETION_BUDGET, executeNodeWithValidationRetry } from "../src/langgraph/investmentResearchGraph.js";
import { createGroqTpmLimiter } from "../src/services/groqTpmLimiter.js";
import { env } from "../src/config/env.js";
import { validateExternalResearch } from "../src/schemas/externalResearchSchemas.js";
import { buildMeasurementFixtures } from "./fixtures/promptMeasurementFixtures.js";

// Partition only the output of the real builder; boundaries retain every character.
const splitPrompt = (prompt) => {
  const marker = (text) => { const at = prompt.indexOf(text); assert.notEqual(at, -1, `Missing marker ${text}`); return at; };
  const finance = marker("VERIFIED FINANCIAL CONTEXT:");
  const derived = marker("VERIFIED DERIVED FINANCIAL METRICS:");
  const financialRules = marker("FINANCIAL DATA INTEGRITY RULES:");
  const metricsRules = marker("DERIVED METRICS INTEGRITY RULES:");
  const future = marker("NO FUTURE QUANTITATIVE CLAIMS");
  const narrative = marker("NARRATIVE RULES (override");
  const output = marker("Return ONLY valid JSON with this exact shape:");
  const evidence = prompt.indexOf("EXTERNAL RESEARCH EVIDENCE (UNVERIFIED QUALITATIVE CONTEXT):");
  const important = marker("IMPORTANT DATA INTEGRITY RULES:");
  const evidenceRules = evidence >= 0 ? marker("EXTERNAL RESEARCH INTEGRITY RULES:") : -1;
  const cuts = [["analyst_task", 0], ...(evidence >= 0 ? [["external_evidence", evidence], ["external_evidence_rules", evidenceRules]] : []),
    ["intro_integrity", important], ["financial_projection", finance], ["financial_rules", financialRules],
    ["derived_metrics", derived], ["metric_rules_and_bank_guidance", metricsRules], ["future_rules", future],
    ["narrative_rules", narrative], ["output_schema_and_instructions", output], ["end", prompt.length]];
  return Object.fromEntries(cuts.slice(0, -1).map(([name, at], i) => [name, prompt.slice(at, cuts[i + 1][1])]));
};
const counts = (s, total) => ({ chars: s.length, bytes: Buffer.byteLength(s), estimatedContentTokens: Number((s.length / 3.8).toFixed(2)), pctChars: Number((100 * s.length / total).toFixed(2)) });
const summary = (fixture, prompt) => {
  const estimated = estimateMessagesTokens([{ role: "user", content: prompt }]).estimatedInputTokens;
  const reservation = estimated + ANALYSIS_COMPLETION_BUDGET;
  return { id: fixture.id, chars: prompt.length, bytes: Buffer.byteLength(prompt), inputEstimate: estimated,
    completion: ANALYSIS_COMPLETION_BUDGET, reservation, tpmPct: Number((reservation / 80).toFixed(2)),
    requestBudgetFits: reservation <= DEFAULT_GROQ_MAX_REQUEST_TOKENS, twoReservationsFit: reservation * 2 <= 8000,
    remainingAfterOne: reservation <= 8000 ? 8000 - reservation : null };
};
const build = (fixture) => buildAnalysisPrompt({ company: fixture.company, financialData: fixture.data, financialMetrics: fixture.metrics, externalResearch: fixture.evidence });
const hash = (s) => createHash("sha256").update(s).digest("hex");

test("offline prompt baseline uses production builder, estimator and authentic retry", async () => {
  const baseline = JSON.parse(readFileSync(new URL("./fixtures/promptBaselineF122a.json", import.meta.url), "utf8"));
  const acceptedProjectionBaseline = JSON.parse(readFileSync(new URL("./fixtures/promptBaselineF122b.json", import.meta.url), "utf8"));
  const fixtures = await buildMeasurementFixtures();
  const rows = [];
  const sectionTables = {};
  const projections = {};
  const sectionHashes = {};
  for (const fixture of fixtures) {
    if (fixture.evidence) validateExternalResearch(fixture.evidence);
    assert.equal(fixture.data.metadata.completeness.complete, true);
    if (fixture.id.includes("complete")) assert.equal(fixture.data.metadata.completeness.status, "COMPLETE");
    else assert.equal(fixture.data.metadata.completeness.status, "PARTIAL");
    const prompt = build(fixture);
    const sections = splitPrompt(prompt);
    assert.equal(Object.values(sections).join(""), prompt);
    assert.equal(hash(build(fixture)), hash(prompt));
    assert.equal(prompt.includes("CANONICAL FINANCIAL FACTS (quote exactly"), false);
    assert.equal(ANALYSIS_COMPLETION_BUDGET, 1600);
    assert.equal(DEFAULT_GROQ_COMPLETION_TOKENS, 1600);
    const row = summary(fixture, prompt);
    assert.equal(row.inputEstimate, 8 + Math.ceil((prompt.length + "user".length) / 3.8));
    const capacity = createGroqTpmLimiter({ now: () => 1000 });
    if (row.reservation <= 8000) {
      capacity.reserveTokens({ tokens: row.reservation });
      assert.equal(capacity.getState().availableTokens, row.remainingAfterOne);
      if (row.twoReservationsFit) capacity.reserveTokens({ tokens: row.reservation });
      else assert.throws(() => capacity.reserveTokens({ tokens: row.reservation }), { code: "GROQ_TPM_CAPACITY_EXCEEDED" });
    }
    if (row.requestBudgetFits) assert.equal(validateGroqRequestBudget({ messages: [{ role: "user", content: prompt }], maxCompletionTokens: 1600 }).totalEstimatedTokens, row.reservation);
    else assert.throws(() => validateGroqRequestBudget({ messages: [{ role: "user", content: prompt }], maxCompletionTokens: 1600 }), { code: "REQUEST_TOKEN_BUDGET_EXCEEDED" });
    assert.ok(fixture.data.financials.annualPeriods.some((p) => p.cashAndEquivalents === null) || fixture.id.includes("complete"));
    assert.ok(baseline.sectionHashes[fixture.id], `Missing F-12.2A section baseline for ${fixture.id}`);
    row.financialProjectionChars = sections.financial_projection.length;
    row.derivedMetricsChars = sections.derived_metrics.length;
    sectionHashes[fixture.id] = Object.fromEntries(Object.entries(sections)
      .filter(([name]) => name !== "financial_projection" && name !== "derived_metrics")
      .map(([name, value]) => [name, hash(value)]));
    rows.push(row);
    if (["corporate_partial_three_evidence", "bank_partial_three_evidence"].includes(fixture.id)) {
      sectionTables[fixture.id] = Object.fromEntries(Object.entries(sections).map(([name, text]) => [name, counts(text, prompt.length)]));
      const financialJson = sections.financial_projection.split("Backend-verified financial data:\n")[1].trim();
      const financial = JSON.parse(financialJson);
      const metricText = sections.derived_metrics.split("\n")[1];
      const metrics = JSON.parse(metricText);
      projections[fixture.id] = {
        company: counts(JSON.stringify(financial.company), prompt.length), market: counts(JSON.stringify(financial.market), prompt.length),
        current_statement: counts(JSON.stringify(financial.financials.annualPeriods[0]), prompt.length),
        historical_statements: counts(JSON.stringify(financial.financials.annualPeriods.slice(1)), prompt.length),
        current_metrics: counts(JSON.stringify(metrics.current), prompt.length), historical_metrics: counts(JSON.stringify(metrics.annual), prompt.length),
        provenance_metadata: counts(JSON.stringify({ metadata: financial.metadata, periods: financial.periods, metricMetadata: metrics.metricMetadata }), prompt.length)
      };
    }
  }
  const maxHistory = fixtures.find((f) => f.id === "corporate_five_year_history");
  assert.equal(maxHistory.data.financials.annualPeriods.length, 5);
  const keptPeriods = JSON.parse(formatVerifiedFinancialContext(maxHistory.data, 0)).financials.annualPeriods;
  assert.equal(keptPeriods.length, 3);
  assert.deepEqual(keptPeriods.map((p) => p.fiscalDate), ["2026-03-31", "2025-03-31", "2024-03-31"]);
  const base = fixtures[1];
  const prompt = build(base);
  const captured = [];
  const oldKey = env.groqApiKey;
  env.groqApiKey = "synthetic-measurement-key";
  setGroqClient({ chat: { completions: { create: async ({ messages }) => {
    captured.push(messages[0].content);
    return { choices: [{ message: { content: captured.length === 1 ? "{}" : '{"answer":"ok"}' } }], usage: { total_tokens: 1 } };
  } } } });
  try {
    const output = await executeNodeWithValidationRetry({ promptBuilder: () => prompt, schema: z.object({ answer: z.string() }).strict(), nodeName: "measurement", state: { financialData: base.data, financialMetrics: base.metrics }, completionBudget: 1600, reasoningEffort: "low" });
    assert.deepEqual(output, { answer: "ok" });
    assert.equal(captured.length, 2);
    assert.equal(captured[0], prompt);
    assert.ok(captured[1].startsWith(`${prompt}\n\n`));
    const retry = summary({ id: "actual_validation_retry" }, captured[1]);
    retry.correction = counts(captured[1].slice(prompt.length), captured[1].length);
    rows.push(retry);
  } finally { resetGroqClient(); env.groqApiKey = oldKey; }
  const limiter = createGroqTpmLimiter({ now: () => 1000 });
  assert.equal(limiter.tpmLimit, 8000);
  assert.equal(limiter.windowMs, 60000);
  const comparison = rows.map((row) => {
    const accepted = acceptedProjectionBaseline.rows.find((item) => item.id === row.id);
    assert.ok(accepted, `Missing F-12.2B baseline for ${row.id}`);
    for (const key of ["financialProjectionChars", "derivedMetricsChars"]) {
      if (Object.hasOwn(accepted, key)) assert.equal(row[key], accepted[key], `${row.id} ${key}`);
    }
    assert.ok(row.inputEstimate < accepted.inputEstimate, `Instruction optimization did not reduce ${row.id}`);
    const before = baseline.rows.find((item) => item.id === row.id);
    assert.ok(before, `Missing durable baseline for ${row.id}`);
    return { id: row.id, f122aInput: before.inputEstimate, f122bInput: accepted.inputEstimate, f122cInput: row.inputEstimate,
      savingsFromB: accepted.inputEstimate - row.inputEstimate,
      savingsFromBPct: Number(((accepted.inputEstimate - row.inputEstimate) / accepted.inputEstimate * 100).toFixed(2)),
      cumulativeSavings: before.inputEstimate - row.inputEstimate,
      cumulativeSavingsPct: Number(((before.inputEstimate - row.inputEstimate) / before.inputEstimate * 100).toFixed(2)),
      f122bReservation: accepted.reservation, f122cReservation: row.reservation,
      beforeFinancialChars: before.financialProjectionChars ?? null, afterFinancialChars: row.financialProjectionChars ?? null,
      beforeMetricsChars: before.derivedMetricsChars ?? null, afterMetricsChars: row.derivedMetricsChars ?? null,
      requestBudgetFits: row.requestBudgetFits, twoReservationsFit: row.twoReservationsFit,
      tpmPct: row.tpmPct };
  });
  // Only numeric aggregates and synthetic fixture identifiers leave the test.
  const sectionComparison = Object.fromEntries(Object.entries(sectionTables).map(([id, sections]) => [id,
    Object.fromEntries(Object.entries(sections).map(([name, after]) => [name, {
      beforeB: name === "financial_projection" ? acceptedProjectionBaseline.rows.find(row => row.id === id).financialProjectionChars / 3.8 :
        name === "derived_metrics" ? acceptedProjectionBaseline.rows.find(row => row.id === id).derivedMetricsChars / 3.8 :
          baseline.sectionTables[id][name].estimatedContentTokens,
      afterC: after.estimatedContentTokens
    }]))]));
  console.log(`PROMPT_COMPARISON ${JSON.stringify({ comparison, sectionComparison })}`);
});
