import test, { before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { z } from "zod";
import { AppError } from "../src/utils/appError.js";
import { recordFinancialRejection } from "../src/utils/diagnostics.js";
import { env } from "../src/config/env.js";
import { buildAnalysisPrompt } from "../src/prompts/researchPrompts.js";
import { CombinedAnalysisSchema } from "../src/schemas/researchSchemas.js";
import { generateJsonWithGroq, estimateMessagesTokens, setGroqClient, resetGroqClient, setGroqTpmLimiter } from "../src/services/groqService.js";
import { createGroqTpmLimiter } from "../src/services/groqTpmLimiter.js";
import { executeNodeWithValidationRetry } from "../src/langgraph/investmentResearchGraph.js";
import { buildMeasurementFixtures, historicalPrompt } from "./fixtures/promptMeasurementFixtures.js";

const baseline = JSON.parse(readFileSync(new URL("./fixtures/promptBaselineF122c.json", import.meta.url), "utf8"));
const sha = value => createHash("sha256").update(value).digest("hex");
let fixtures;
before(async () => { fixtures = await buildMeasurementFixtures(); });
const fixture = id => fixtures.find(item => item.id === id);
const promptFor = f => buildAnalysisPrompt({ company: f.company, financialData: f.data, financialMetrics: f.metrics, externalResearch: f.evidence });
const reserveFor = p => estimateMessagesTokens([{ role: "user", content: p }]).estimatedInputTokens + 1600;
const report = (overview = "Durable business.") => ({ overview, industry: "Technology", strengths: ["Scale"], risks: ["Competition"], fundamentalAssessment: { businessQuality: "Durable", competitiveAdvantage: "Scale", financialHealth: "Stable" }, keyCatalysts: ["Demand"], keyConcerns: ["Competition"], investmentThesis: "Balanced", bullCase: "Demand improves", bearCase: "Demand weakens", recommendation: "Hold", confidence: 50, reasoning: "Balanced risks" });
const response = (data, total) => ({ choices: [{ message: { content: JSON.stringify(data) } }], ...(total === null ? {} : { usage: { prompt_tokens: Math.floor(total * 0.7), completion_tokens: total - Math.floor(total * 0.7), total_tokens: total } }) });
const withClient = async (client, fn) => { const old = env.groqApiKey; env.groqApiKey = "synthetic-offline-key"; setGroqClient(client); try { return await fn(); } finally { resetGroqClient(); env.groqApiKey = old; } };

test("F-12.2C durable baseline checks actual estimates and exact financial and metric projections", () => {
  assert.equal(baseline.completionReservation, 1600);
  assert.equal(baseline.rows.length, 9);
  for (const f of fixtures) {
    const row = baseline.rows.find(item => item.id === f.id);
    const prompt = promptFor(f);
    const financial = prompt.split("Backend-verified financial data:\n")[1].split("\nFINANCIAL DATA INTEGRITY RULES:")[0];
    const metrics = prompt.split("VERIFIED DERIVED FINANCIAL METRICS:\n")[1].split("\nDERIVED METRICS INTEGRITY RULES:")[0];
    assert.equal(sha(financial), row.financialSha256, f.id);
    assert.equal(sha(metrics), row.derivedMetricsSha256, f.id);
    assert.equal(reserveFor(historicalPrompt(prompt)), row.reservation, f.id);
    assert.equal(reserveFor(prompt) - row.reservation, 117, f.id);
    assert.equal(row.inputEstimate + 1600, row.reservation);
    const withoutEvidence = promptFor({ ...f, evidence: null });
    assert.equal(withoutEvidence.split("Backend-verified financial data:\n")[1].split("\nFINANCIAL DATA INTEGRITY RULES:")[0], financial);
    assert.equal(withoutEvidence.split("VERIFIED DERIVED FINANCIAL METRICS:\n")[1].split("\nDERIVED METRICS INTEGRITY RULES:")[0], metrics);
  }
});

test("optimized sequential requests reconcile mocked usage and enforce exact admission boundaries", async () => {
  const bank = promptFor(fixture("bank_partial_three_evidence"));
  const corporate = promptFor(fixture("corporate_partial_three_evidence"));
  const noEvidence = promptFor(fixture("corporate_partial_no_evidence"));
  const longEvidence = promptFor(fixture("corporate_long_evidence_metadata"));
  assert.deepEqual([bank, corporate, noEvidence, longEvidence].map(reserveFor), [4774, 5054, 4082, 6163]);
  const pairs = [[bank, bank], [bank, corporate], [corporate, bank], [corporate, corporate], [noEvidence, longEvidence], [longEvidence, corporate], [bank, noEvidence]];
  for (const [first, second] of pairs) {
    const boundary = 8000 - reserveFor(second);
    for (const used of new Set([2000, 3000, 3500, boundary - 1, boundary, boundary + 1, 5789])) {
      const limiter = createGroqTpmLimiter({ now: () => 1000 });
      let calls = 0;
      await withClient({ chat: { completions: { create: async () => response({}, ++calls === 1 ? used : 1) } } }, async () => {
        await generateJsonWithGroq(first, { tpmLimiter: limiter, maxRetries: 0 });
        assert.equal(limiter.getState().usedTokens, used);
        if (used <= boundary) {
          await generateJsonWithGroq(second, { tpmLimiter: limiter, maxRetries: 0 });
          assert.equal(calls, 2);
        } else {
          await assert.rejects(generateJsonWithGroq(second, { tpmLimiter: limiter, maxRetries: 0 }), { code: "GROQ_TPM_CAPACITY_EXCEEDED", retryAfterSeconds: 60 });
          assert.equal(calls, 1);
        }
      });
    }
  }
});

test("actual SDK path: equal, excess, missing, failure and expiry reconciliation", async () => {
  const p = promptFor(fixture("bank_partial_three_evidence"));
  for (const actual of [2000, 4774, 7000, 9000, null]) {
    const limiter = createGroqTpmLimiter({ now: () => 0 });
    await withClient({ chat: { completions: { create: async () => response({}, actual) } } }, async () => {
      await generateJsonWithGroq(p, { tpmLimiter: limiter, maxRetries: 0 });
      assert.equal(limiter.getState().usedTokens, actual ?? 4774);
      assert.equal(limiter.getState().availableTokens, Math.max(0, 8000 - (actual ?? 4774)));
      assert.equal(limiter.getState().activeReservations, 1);
    });
  }
  let time = 0;
  const limiter = createGroqTpmLimiter({ now: () => time });
  await withClient({ chat: { completions: { create: async () => { throw Object.assign(new Error("synthetic timeout"), { name: "AbortError" }); } } } }, async () => {
    await assert.rejects(generateJsonWithGroq(p, { tpmLimiter: limiter, maxRetries: 0 }));
    assert.equal(limiter.getState().usedTokens, 4774);
    time = 59999; assert.equal(limiter.getState().usedTokens, 4774);
    time = 60000; assert.equal(limiter.getState().usedTokens, 0);
    assert.equal(limiter.getState().activeReservations, 0);
  });
});

test("actual concurrent optimized requests do not overcommit while first SDK call is pending", async () => {
  const bank = promptFor(fixture("bank_partial_three_evidence"));
  const corporate = promptFor(fixture("corporate_partial_three_evidence"));
  for (const [first, second] of [[bank, bank], [corporate, corporate], [bank, corporate]]) {
    const limiter = createGroqTpmLimiter({ now: () => 0 });
    let release; let notify;
    const started = new Promise(resolve => { notify = resolve; });
    let calls = 0;
    await withClient({ chat: { completions: { create: async () => { calls++; notify(); return await new Promise(resolve => { release = resolve; }); } } } }, async () => {
      const pending = generateJsonWithGroq(first, { tpmLimiter: limiter, maxRetries: 0 });
      await started;
      assert.equal(limiter.getState().usedTokens, reserveFor(first));
      await assert.rejects(generateJsonWithGroq(second, { tpmLimiter: limiter, maxRetries: 0 }), { code: "GROQ_TPM_CAPACITY_EXCEEDED" });
      assert.equal(calls, 1);
      release(response({}, 2000)); await pending;
      assert.equal(limiter.getState().usedTokens, 2000);
    });
  }
  const limiter = createGroqTpmLimiter({ now: () => 0 });
  const previous = limiter.reserveTokens({ tokens: 1000 });
  limiter.reconcileTokens(previous.id, 1000);
  limiter.reserveTokens({ tokens: 4657 });
  assert.throws(() => limiter.reserveTokens({ tokens: 4937 }), { code: "GROQ_TPM_CAPACITY_EXCEEDED" });
  assert.equal(limiter.getState().activeReservations, 2);
});

test("actual optimized workflow retries schema, finance and event errors subject to TPM", async () => {
  const f = fixture("corporate_partial_three_evidence");
  const prompt = promptFor(f);
  const eventResearch = { results: [{ title: "Proposed acquisition", content: "A proposed acquisition of TargetBeta.", announcementStatus: "PROPOSED" }] };
  const event = report("Company completed the acquisition of TargetBeta.");
  const cases = [
    { output: report(), research: null, valid: true, calls: 1 },
    { output: {}, research: null, valid: true, calls: 2 },
    { output: report("Revenue increased twofold."), research: null, valid: true, calls: 2 },
    { output: event, research: eventResearch, valid: true, calls: 2 },
    { output: report("Revenue increased twofold."), retry: report("Profit fell by half."), research: null, valid: false, code: "UNSUPPORTED_FINANCIAL_CLAIM", calls: 2 },
    { output: report("Revenue increased twofold."), research: null, valid: false, code: "GROQ_TPM_CAPACITY_EXCEEDED", calls: 1, usage: 5000 }
  ];
  for (const c of cases) {
    let calls = 0; const captured = [];
    setGroqTpmLimiter(createGroqTpmLimiter({ now: () => 1000 }));
    await withClient({ chat: { completions: { create: async ({ messages }) => { captured.push(messages[0].content); calls++; return response(calls === 1 ? c.output : c.retry ?? report(), c.usage ?? 1); } } } }, async () => {
      const execution = executeNodeWithValidationRetry({ promptBuilder: () => prompt, schema: CombinedAnalysisSchema, nodeName: "analysis node", state: { financialData: f.data, financialMetrics: f.metrics, externalResearch: c.research }, completionBudget: 1600 });
      if (c.valid) assert.equal((await execution).overview, "Durable business."); else await assert.rejects(execution, { code: c.code });
      assert.equal(calls, c.calls);
      if (c.calls === 2 && !Object.keys(c.output).length) {
        const row = baseline.rows.find(item => item.id === "actual_validation_retry");
        assert.equal(reserveFor(historicalPrompt(captured[1])), row.reservation);
      } else if (c.calls === 2 && c.output.overview === "Revenue increased twofold.") {
        assert.equal(reserveFor(captured[1]), 5087);
      } else if (c.calls === 2 && c.output.overview === event.overview) {
        assert.ok(captured[1].includes("Remove definitive external event assertions"));
        assert.equal(reserveFor(captured[1]), 5125);
      }
    });
  }
});

test("issuer guidance permits qualitative competition risk and forbids relative claims in both sectors", () => {
  for (const id of ["corporate_partial_three_evidence", "bank_partial_three_evidence"]) {
    const prompt = promptFor(fixture(id));
    assert.match(prompt, /competitive advantage claims in issuer evidence/);
    assert.match(prompt, /Competition may increase funding costs/);
    assert.match(prompt, /Never name or compare other companies.*relative performance, rankings, industry averages, sector medians, benchmarks or investment actions/);
    assert.match(prompt, /State limits separately .*Peer evidence is unavailable/);
    assert.doesNotMatch(prompt, /bypass validation|use synonyms|evade validation/i);
    assert.equal(prompt.includes("BANKING ISSUER ANALYSIS RULES"), id.startsWith("bank"));
    const shape = JSON.parse(prompt.split("Return ONLY valid JSON with this exact shape:\n")[1].split("\nRules:")[0]);
    assert.ok(CombinedAnalysisSchema.safeParse(shape).success);
  }
});

async function correctionRun({ initial, corrected = report(), usage = 1, schema = CombinedAnalysisSchema, failure }) {
  const f = fixture("bank_partial_three_evidence");
  const prompt = promptFor(f);
  const limiter = createGroqTpmLimiter({ now: () => 1000 });
  setGroqTpmLimiter(limiter);
  const calls = [];
  const client = { chat: { completions: { create: async body => {
    calls.push(body);
    return calls.length === 1 ? response(initial, usage) : response(corrected, 900);
  } } } };
  await withClient(client, async () => {
    const pending = executeNodeWithValidationRetry({
      promptBuilder: () => prompt, schema, nodeName: "analysis node", completionBudget: 1600,
      state: { financialData: f.data, financialMetrics: f.metrics, externalResearch: f.evidence }
    });
    if (failure) await assert.rejects(pending, failure);
    else assert.deepEqual(await pending, corrected);
  });
  const blocked = failure?.code === "GROQ_TPM_CAPACITY_EXCEEDED";
  assert.equal(calls.length, blocked ? 1 : 2);
  assert.equal(limiter.getState().usedTokens, usage + (blocked ? 0 : 900));
  for (const call of calls) assert.equal(call.max_completion_tokens, 1600);
  assert.deepEqual(calls[0].messages, [{ role: "user", content: prompt }]);
  if (blocked) return;
  const retry = calls[1].messages[0].content;
  assert.ok(retry.startsWith(prompt + "\n\nCORRECTION REQUIRED:\n"));
  assert.doesNotMatch(retry, /PrivateSentinel/);
  return { instruction: retry.slice(prompt.length), reservation: reserveFor(retry) };
}

test("production rejections select fixed financial guidance without copying the draft", async () => {
  const cases = [
    ["Revenue was $123.", /Remove all financial numbers/],
    ["Standalone working capital is limited.", /Use only verified facts/],
    ["The company outperformed its peers.", /Remove peer comparisons, rankings and benchmark claims/],
    ["The stock is undervalued.", /Remove valuation classifications/],
    ["Investors should buy the stock.", /Remove investment advice/],
    ["Item 123.", /Review every narrative/]
  ];
  for (const [claim, expected] of cases) {
    const initial = report();
    initial.risks = ["Demand", "Supply", claim + " PrivateSentinel."];
    const { instruction } = await correctionRun({ initial, corrected: report("Competition may increase funding costs.") });
    assert.match(instruction, expected);
    if (claim.includes("peers")) assert.doesNotMatch(instruction, /financial numbers|risks\[2\]/);
  }
});

test("missing, forged and unrecognized financial diagnostics use identical safe guidance", async () => {
  const instructions = new Set();
  for (const kind of ["missing", "forged", "unknown"]) {
    const error = new AppError("PrivateSentinel", 502, "UNSUPPORTED_FINANCIAL_CLAIM");
    if (kind === "forged") error.validationCategory = "UNSUPPORTED_PEER_CLAIM";
    if (kind === "unknown") recordFinancialRejection(error, {
      validatorSource: "financial_narrative_validator", validationCategory: "PrivateSentinel", fieldPath: "PrivateSentinel"
    });
    let first = true;
    const schema = { safeParse(data) {
      if (first) { first = false; throw error; }
      return CombinedAnalysisSchema.safeParse(data);
    } };
    const { instruction } = await correctionRun({ initial: report(), schema });
    assert.match(instruction, /Review every narrative for financial integrity/);
    instructions.add(instruction);
  }
  assert.equal(instructions.size, 1);
});

test("peer correction admits an exact fit, blocks one token over and fully validates the single retry", async () => {
  const initial = report("Margins exceed those of other banks.");
  const { reservation } = await correctionRun({ initial, corrected: report("Competitors may intensify pricing pressure.") });
  assert.equal(reservation, 4813);
  await correctionRun({ initial, usage: 8000 - reservation });
  await correctionRun({ initial, usage: 8001 - reservation, failure: {
    code: "GROQ_TPM_CAPACITY_EXCEEDED", capacityPhase: "validation_correction", retryAfterSeconds: 60
  } });
  for (const [corrected, code] of [
    [{}, "SCHEMA_VALIDATION_FAILED"],
    [report("Revenue was $123."), "UNSUPPORTED_FINANCIAL_CLAIM"],
    [report("Rivals earn lower margins."), "UNSUPPORTED_FINANCIAL_CLAIM"],
    [report("Standalone working capital is limited."), "UNSUPPORTED_FINANCIAL_CLAIM"],
    [report("Company completed the acquisition of TargetBeta."), "UNSUPPORTED_EVENT_STATUS_CLAIM"]
  ]) await correctionRun({ initial, corrected, failure: { code } });
});
