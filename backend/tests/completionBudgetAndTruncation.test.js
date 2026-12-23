import test, { before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { env } from "../src/config/env.js";
import { CombinedAnalysisSchema, validateNodeOutput } from "../src/schemas/researchSchemas.js";
import { generateJsonWithGroq, estimateMessagesTokens, setGroqClient, resetGroqClient, setGroqTpmLimiter } from "../src/services/groqService.js";
import { createGroqTpmLimiter } from "../src/services/groqTpmLimiter.js";
import { ANALYSIS_COMPLETION_BUDGET, executeNodeWithValidationRetry, runInvestmentResearchWorkflow } from "../src/langgraph/investmentResearchGraph.js";
import { MINIMUM_RESEARCH_RESERVATION } from "../src/controllers/researchController.js";
import { buildAnalysisPrompt } from "../src/prompts/researchPrompts.js";
import { buildMeasurementFixtures } from "./fixtures/promptMeasurementFixtures.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";
import { GLOBAL_COMPANY_FIXTURES, toLegacyFinancialData } from "./fixtures/globalCompanyFixtures.js";

const baseline = JSON.parse(readFileSync(new URL("./fixtures/promptBaselineF122c.json", import.meta.url), "utf8"));
const scenarios = JSON.parse(readFileSync(new URL("./fixtures/completionBudgetScenariosF124.json", import.meta.url), "utf8"));
const budgets = [1600, 1400, 1200, 1000, 900, 800];
let fixtures;
before(async () => { fixtures = await buildMeasurementFixtures(); });
const promptFor = f => buildAnalysisPrompt({ company: f.company, financialData: f.data, financialMetrics: f.metrics, externalResearch: f.evidence });
const narrative = (phrase, repeats = 1) => Array(repeats).fill(phrase).join(" ");
const report = (n = 1, bank = false) => ({
  overview: narrative(bank ? "The bank serves retail and business customers through its branch and digital channels." : "The company serves consumers through established products and distribution channels.", n),
  industry: bank ? "Banking" : "Consumer goods",
  strengths: ["Established distribution network", "Recognized brand", "Customer relationships"],
  risks: ["Competition", "Regulatory scrutiny", "Demand uncertainty"],
  fundamentalAssessment: { businessQuality: narrative("The business benefits from customer relationships and an established operating model.", n), competitiveAdvantage: narrative("Its distribution and reputation can support a durable competitive position.", n), financialHealth: narrative("The available financial context indicates a balanced position with some information unavailable.", n) },
  keyCatalysts: ["Customer adoption", "Product development", "Operational improvements"], keyConcerns: ["Competition", "Execution risk", "Economic uncertainty"],
  investmentThesis: narrative("The investment case depends on sustained execution and the durability of its competitive position.", n),
  bullCase: narrative("The business could benefit from stronger customer demand and improved execution.", n),
  bearCase: narrative("Competition and weaker demand could constrain its operating performance.", n), recommendation: "Hold", confidence: 50,
  reasoning: narrative("The potential benefits are balanced by material uncertainty and execution risks.", n)
});
const makeResponse = (content, finishReason, total = 1000) => ({
  choices: [{ message: { content }, ...(finishReason === undefined ? {} : { finish_reason: finishReason }) }],
  usage: { prompt_tokens: total > 2000 ? total - 1000 : 400, completion_tokens: total > 2000 ? 1000 : total - 400, total_tokens: total, completion_tokens_details: { reasoning_tokens: 100 } }
});
const withClient = async (client, fn) => { const old = env.groqApiKey; env.groqApiKey = "synthetic-key"; setGroqClient(client); try { return await fn(); } finally { resetGroqClient(); env.groqApiKey = old; } };

test("candidate budget scenarios match the production limiter without changing configured budgets", () => {
  assert.equal(ANALYSIS_COMPLETION_BUDGET, 1600);
  assert.equal(MINIMUM_RESEARCH_RESERVATION, 1610);
  assert.deepEqual(scenarios.budgets, budgets);
  const expected = [...baseline.rows, { id: "actual_financial_retry", inputEstimate: 3458 }, { id: "actual_event_retry", inputEstimate: 3431 }];
  for (const f of fixtures) {
    const prompt = promptFor(f);
    const policyLine = "- Do not assert external events as facts in any narrative; discuss risks or hypothetical future scenarios instead. Source evidence is provided separately.\n";
    const input = estimateMessagesTokens([{ role: "user", content: prompt }]).estimatedInputTokens;
    const historical = estimateMessagesTokens([{ role: "user", content: prompt.replace(policyLine, "") }]).estimatedInputTokens;
    assert.equal(historical, baseline.rows.find(row => row.id === f.id).inputEstimate);
    assert.ok(input - historical >= 40 && input - historical <= 41);
  }
  for (const item of expected) {
    const row = scenarios.rows.find(entry => entry.id === item.id);
    assert.equal(row.inputEstimate, item.inputEstimate);
    for (const budget of budgets) {
      const cell = row.candidates[String(budget)]; const total = item.inputEstimate + budget;
      assert.equal(cell.reservation, total);
      assert.equal(cell.capacityPercent, Number((total / 80).toFixed(2)));
      assert.equal(cell.maximumPriorUsage, 8000 - total);
      assert.equal(cell.withinRequestBudget, total <= 7500);
      const atBoundary = createGroqTpmLimiter({ now: () => 0 });
      atBoundary.reserveTokens({ tokens: cell.maximumPriorUsage });
      atBoundary.reserveTokens({ tokens: total });
      const overBoundary = createGroqTpmLimiter({ now: () => 0 });
      overBoundary.reserveTokens({ tokens: cell.maximumPriorUsage + 1 });
      assert.throws(() => overBoundary.reserveTokens({ tokens: total }), { code: "GROQ_TPM_CAPACITY_EXCEEDED" });
      const limiter = createGroqTpmLimiter({ now: () => 0 });
      limiter.reserveTokens({ tokens: total });
      if (total * 2 <= 8000) { limiter.reserveTokens({ tokens: total }); assert.equal(cell.twoEqualFit, true); }
      else { assert.throws(() => limiter.reserveTokens({ tokens: total }), { code: "GROQ_TPM_CAPACITY_EXCEEDED" }); assert.equal(cell.twoEqualFit, false); }
    }
  }
});

test("synthetic corporate and bank reports remain schema valid across lengths and data completeness", () => {
  const cases = [["corporate_complete_no_evidence", 1, false], ["corporate_partial_no_evidence", 3, false], ["bank_partial_three_evidence", 1, true], ["bank_partial_three_evidence", 3, true]];
  const output = [];
  for (const [id, length, bank] of cases) {
    const f = fixtures.find(item => item.id === id); const sample = report(length, bank);
    assert.equal(f.data.metadata.completeness.status, id.includes("complete") ? "COMPLETE" : "PARTIAL");
    assert.deepEqual(validateNodeOutput(CombinedAnalysisSchema, sample, "analysis node", { verifiedFacts: [] }), sample);
    const json = JSON.stringify(sample);
    output.push({ id, length, chars: json.length, approximateVisibleTokens: estimateMessagesTokens([{ role: "assistant", content: json }]).estimatedInputTokens });
  }
  console.log(`SYNTHETIC_VISIBLE_OUTPUT ${JSON.stringify(output)}`);
});

test("completion reasons reject truncation and unsupported outcomes after accounting for usage", async () => {
  const sentinel = "PRIVATE_OUTPUT_SENTINEL";
  const values = [
    { content: '{"answer":', reason: "length", valid: false },
    { content: JSON.stringify({ answer: sentinel }), reason: "length", valid: false },
    { content: '{"answer":"ok"}', reason: "stop", valid: true },
    { content: '{"answer":', reason: "stop", valid: false },
    { content: '{"answer":"ok"}', reason: undefined, valid: true },
    { content: '{"answer":"ok"}', reason: null, valid: true },
    { content: '{"answer":"ok"}', reason: "tool_calls", valid: false },
    { content: '{"answer":"ok"}', reason: "function_call", valid: false },
    { content: '{"answer":"ok"}', reason: "unknown", valid: false },
    { content: null, reason: "stop", valid: false },
    { content: "", reason: "stop", valid: false }
  ];
  for (const item of values) {
    const limiter = createGroqTpmLimiter({ now: () => 0 }); let calls = 0;
    await withClient({ chat: { completions: { create: async () => { calls++; return makeResponse(item.content, item.reason); } } } }, async () => {
      const pending = generateJsonWithGroq("prompt", { tpmLimiter: limiter, maxRetries: 0 });
      if (item.valid) assert.deepEqual(await pending, { answer: "ok" });
      else await assert.rejects(pending, error => error.code === "JSON_EXTRACTION_FAILED" && !error.message.includes(sentinel));
      assert.equal(calls, 1); assert.equal(limiter.getState().usedTokens, 1000);
    });
  }
});

test("truncated response without usage retains its original reservation", async () => {
  const limiter = createGroqTpmLimiter({ now: () => 0 });
  await withClient({ chat: { completions: { create: async () => ({ choices: [{ finish_reason: "length", message: { content: "{}" } }] }) } } }, async () => {
    await assert.rejects(generateJsonWithGroq("prompt", { tpmLimiter: limiter, maxRetries: 0 }), { code: "JSON_EXTRACTION_FAILED" });
    const expected = 1600 + estimateMessagesTokens([{ role: "user", content: "prompt" }]).estimatedInputTokens;
    assert.equal(limiter.getState().usedTokens, expected);
  });
});

test("truncated valid JSON uses at most one correction, preserves usage and fails closed if repeated or capacity blocks retry", async () => {
  const f = fixtures.find(item => item.id === "corporate_partial_three_evidence");
  const prompt = promptFor(f); const sample = JSON.stringify(report());
  for (const scenario of ["normal", "corrected", "persistent", "capacity"]) {
    let calls = 0; const limiter = createGroqTpmLimiter({ now: () => 0 }); setGroqTpmLimiter(limiter);
    await withClient({ chat: { completions: { create: async body => {
      calls++; assert.equal(body.max_completion_tokens, 1600);
      return makeResponse(sample, scenario !== "normal" && (calls === 1 || scenario === "persistent") ? "length" : "stop", scenario === "capacity" ? 5000 : 1000);
    } } } }, async () => {
      const output = executeNodeWithValidationRetry({ promptBuilder: () => prompt, schema: CombinedAnalysisSchema, nodeName: "analysis node", state: { financialData: f.data, financialMetrics: f.metrics, externalResearch: f.evidence }, completionBudget: 1600 });
      if (scenario === "normal" || scenario === "corrected") { assert.deepEqual(await output, report()); assert.equal(calls, scenario === "normal" ? 1 : 2); assert.equal(limiter.getState().usedTokens, scenario === "normal" ? 1000 : 2000); }
      else { await assert.rejects(output, { code: scenario === "capacity" ? "GROQ_TPM_CAPACITY_EXCEEDED" : "JSON_EXTRACTION_FAILED" }); assert.equal(calls, scenario === "capacity" ? 1 : 2); assert.equal(limiter.getState().usedTokens, scenario === "capacity" ? 5000 : 2000); }
    });
  }
});

test("complete mocked research workflow never returns a length-finished report", async () => {
  const f = GLOBAL_COMPANY_FIXTURES.AAPL;
  const data = toLegacyFinancialData(f);
  const args = { company: f.companyName, ticker: f.providerSymbol, resolution: { status: "ACTIVE", verified: true, directoryVerified: true, providerVerified: true, canonicalName: f.companyName, ticker: f.providerSymbol, exchange: f.exchange }, financialData: data, financialMetrics: calculateFinancialMetrics(data), externalResearch: null };
  for (const corrected of [true, false]) {
    let calls = 0; setGroqTpmLimiter(createGroqTpmLimiter({ now: () => 0 }));
    await withClient({ chat: { completions: { create: async () => { calls++; return makeResponse(JSON.stringify(report()), calls === 2 && corrected ? "stop" : "length"); } } } }, async () => {
      const workflow = runInvestmentResearchWorkflow(args);
      if (corrected) assert.equal((await workflow).overview, report().overview);
      else await assert.rejects(workflow, { code: "JSON_EXTRACTION_FAILED" });
      assert.equal(calls, 2);
    });
  }
});
