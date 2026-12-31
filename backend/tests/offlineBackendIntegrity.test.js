import test, { before } from "node:test";
import assert from "node:assert/strict";
import { env } from "../src/config/env.js";
import { runInvestmentResearchWorkflow, validateWorkflowInputs } from "../src/langgraph/investmentResearchGraph.js";
import { CombinedAnalysisSchema, FinalResearchOutputSchema, validateNodeOutput } from "../src/schemas/researchSchemas.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";
import { resetGroqClient, setGroqClient, setGroqTpmLimiter } from "../src/services/groqService.js";
import { createGroqTpmLimiter } from "../src/services/groqTpmLimiter.js";
import { financialCorrectionCategory } from "../src/utils/diagnostics.js";
import { extractFirstJsonObject } from "../src/utils/json.js";
import { logger } from "../src/utils/logger.js";
import { buildVerifiedFacts } from "../src/utils/researchIntegrity.js";
import { buildMeasurementFixtures } from "./fixtures/promptMeasurementFixtures.js";

let bank, corporate;
before(async () => {
  const fixtures = await buildMeasurementFixtures();
  bank = fixtures.find(f => f.id === "bank_partial_three_evidence");
  corporate = fixtures.find(f => f.id === "corporate_partial_three_evidence");
});

function input(f, change = () => {}) {
  const data = structuredClone(f.data);
  change(data.financials, data);
  const { ticker, exchange } = data.company;
  return { company: f.company, ticker, financialData: data, externalResearch: f.evidence,
    financialMetrics: calculateFinancialMetrics(data),
    resolution: { status: "ACTIVE", verified: true, directoryVerified: true, providerVerified: true,
      canonicalName: f.company, ticker, exchange } };
}

const report = {
  overview: "Evidence remains limited.", industry: "Banking", strengths: ["Scale"], risks: ["Competition"],
  fundamentalAssessment: { businessQuality: "Durable", competitiveAdvantage: "Scale", financialHealth: "Uncertain" },
  keyCatalysts: ["Demand"], keyConcerns: ["Costs"], investmentThesis: "Balanced",
  bullCase: "Demand could improve if prices fall.", bearCase: "Deposit competition may raise funding costs if customers switch.",
  recommendation: "Hold", confidence: 0, reasoning: "Balanced risks"
};
const invalidInput = { code: "FINANCIAL_DATA_INCOMPLETE", statusCode: 502 };
const invalidJson = { code: "JSON_EXTRACTION_FAILED", statusCode: 502 };
const absolute = "Deposit competition will never raise funding costs if customers switch.";

function mockGeneration(t, responses, usage = 1000) {
  const requests = [];
  const limiter = createGroqTpmLimiter({ now: () => 0 });
  const old = env.groqApiKey;
  t.after(() => { resetGroqClient(); env.groqApiKey = old; });
  env.groqApiKey = "offline-only";
  const logs = t.mock.method(logger, "info", () => {});
  setGroqTpmLimiter(limiter);
  setGroqClient({ chat: { completions: { create: async body => {
    const content = responses[requests.length];
    requests.push(body);
    return { choices: [{ message: { content }, finish_reason: "stop" }], usage: { total_tokens: usage } };
  } } } });
  return { requests, limiter, logs };
}

test("malformed supplied observations fail before dispatch despite recalculated metrics", async t => {
  const { requests, limiter } = mockGeneration(t, []);
  for (const value of [NaN, Infinity, -Infinity, "12", false, {}, []]) {
    for (const change of [
      s => { s.netIncome = value; },
      s => { s.annualPeriods[0].revenue = value; },
      s => { s.balanceSheetAnnualPeriods[0].totalAssets = value; },
      s => { s.annualPeriods[0].operatingCashFlow = value; },
      (s, data) => { data.market.price = value; }
    ]) {
      const args = input(corporate, change);
      assert.throws(() => validateWorkflowInputs(args), invalidInput);
      await assert.rejects(runInvestmentResearchWorkflow(args), invalidInput);
    }
  }
  assert.equal(requests.length, 0);
  assert.equal(limiter.getState().usedTokens, 0);
});

test("invalid statement dates, period types, basis, provenance and bank observations fail closed", () => {
  for (const mutate of [
    row => { row.fiscalDate = "2026-02-30"; },
    row => { row.fiscalDate = 2026; },
    row => { row.periodType = "Quarterly"; },
    row => { row.reportingBasis = "ESTIMATED"; },
    row => { row.incomeStatement.fiscalDate = "2023-12-31"; },
    row => { row.incomeStatement.reportingPeriodStart = "2025-02-29"; },
    row => { row.cashFlowStatement.usable = "true"; },
    row => { row.fieldMetadata.netIncome.scaleVerification = "trusted"; },
    row => { row.netInterestIncome = "0"; }
  ]) {
    const args = input(bank);
    mutate(args.financialData.financials.annualPeriods[0]);
    assert.throws(() => validateWorkflowInputs(args), invalidInput);
  }
});

test("invalid projection metadata cannot assert verified coverage", () => {
  for (const mutate of [
    data => { data.metadata.completeness.historicalGrowthAvailable = "yes"; },
    data => { data.metadata.providerIdentity.verified = "true"; },
    data => { data.metadata.retrievedAt = "unknown"; },
    data => { data.company.currency = "bad"; },
    data => { data.financials.fieldMetadata.netIncome.scaleSource = null; }
  ]) {
    const args = input(corporate);
    mutate(args.financialData);
    assert.throws(() => validateWorkflowInputs(args), invalidInput);
  }
});

test("partial coverage, signed values, empty histories and independent annual dates stay eligible", () => {
  for (const f of [corporate, bank]) {
    const args = input(f);
    assert.equal(args.financialData.financials.annualPeriods[0].reportingBasis, "UNKNOWN");
    assert.doesNotThrow(() => validateWorkflowInputs(args));
    for (const value of [null, 0, -4]) {
      const partial = input(f, s => {
        delete s.ebitda;
        s.netIncome = s.annualPeriods[0].netIncome = value;
        s.annualPeriods[0].operatingCashFlow = null;
        s.annualPeriods[0].cashFlowStatement.usable = false;
      });
      assert.equal(validateWorkflowInputs(partial).financialData.financials.netIncome, value);
    }
    const separate = input(f, s => {
      s.annualPeriods = [];
      const row = s.balanceSheetAnnualPeriods[0];
      row.fiscalDate = row.balanceSheet.fiscalDate = "2024-03-31";
      row.balanceSheet.financialYear = 2024;
    });
    assert.doesNotThrow(() => validateWorkflowInputs(separate));
  }
});

test("calculator output, legacy metric aliases and metric provenance must agree", () => {
  for (const mutate of [
    m => { m.current.peRatio = NaN; },
    m => { m.annual[0].netProfitMargin = Infinity; },
    m => { m.currentRatio = "0"; },
    m => { m.metricMetadata.current.currentRatio.reportingBasis = "MADE_UP"; }
  ]) {
    const args = input(corporate);
    mutate(args.financialMetrics);
    assert.throws(() => validateWorkflowInputs(args), { code: "FINANCIAL_METRICS_INVALID" });
  }
});

test("decoded duplicate keys fail even for equal values, nested objects, wrappers and escaped names", () => {
  for (const raw of [
    '{"overview":"x","overview":"x"}', '{"confidence":101,"confidence":0}',
    '{"recommendation":"Buy","recommendation":"Hold"}',
    '{"fundamentalAssessment":{"financialHealth":"x","financialHealth":"y"}}',
    '{"items":[{"a":1,"a":2}]}', '{"overview":"x","over\\u0076iew":"y"}',
    '{"a\\"b":1,"a\\u0022b":2}', '{"__proto__":1,"__proto__":2}'
  ]) {
    for (const wrapped of [raw, "before " + raw + " after", "```json\n" + raw + "\n```"]) {
      assert.throws(() => extractFirstJsonObject(wrapped), invalidJson);
    }
  }
});

test("valid sibling keys and property-like quoted text survive tolerant extraction", () => {
  const object = { data: [{ key: 1 }, { key: 2 }], key: 'escaped \\ "key":{} ```json{}```' };
  assert.deepEqual(extractFirstJsonObject(JSON.stringify(object)), object);
  assert.deepEqual(extractFirstJsonObject("before " + JSON.stringify(object) + " after"), object);
  assert.deepEqual(extractFirstJsonObject('{note} ```json{"x":1}``` {end}'), { x: 1 });
  for (const raw of ['before {"x":1} after', '```json\n{"x":1}\n```']) {
    assert.deepEqual(extractFirstJsonObject(raw), { x: 1 });
  }
  for (const bad of ['{"x":', '{"a":"unterminated}', '{"x":1,}']) {
    assert.throws(() => extractFirstJsonObject(bad), invalidJson);
  }
});

test("unsupported financial absolutes fail both schema boundaries under trusted context", () => {
  for (const f of [bank, corporate]) {
    const state = input(f);
    state.verifiedFacts = buildVerifiedFacts(state.financialData, state.financialMetrics);
    for (const text of [absolute, "The investment guarantees positive returns.",
      "The company cannot experience financial losses.", "Profitability will definitely improve.",
      "Funding costs can never pressure profitability.", "The investment is risk-free.",
      "Financial risks cannot materialize.", "Evidence is limited, but profits are guaranteed."]) {
      for (const schema of [CombinedAnalysisSchema, FinalResearchOutputSchema]) {
        const payload = { ...(schema === FinalResearchOutputSchema ? state : {}), ...report, risks: [text] };
        assert.throws(() => validateNodeOutput(schema, payload, "analysis", state),
          err => err.code === "UNSUPPORTED_FINANCIAL_CLAIM" && err.statusCode === 502 &&
            financialCorrectionCategory(err) === "UNSUPPORTED_FINANCIAL_GUARANTEE" &&
            !JSON.stringify(err).includes(text), text);
      }
    }
  }
});

test("uncertainty, distinct horizons, attributed guarantees and conditional scenarios remain available", () => {
  const state = input(bank);
  state.verifiedFacts = buildVerifiedFacts(state.financialData, state.financialMetrics);
  for (const overview of ["The investment does not guarantee returns.", "No assurance of financial safety is available.",
    "Profitability may improve if funding costs decline.", "The supplied evidence does not establish that profits are guaranteed.",
    "The filing describes a contractual guarantee on a subsidiary loan.",
    "According to the contract, the bank guarantees returns on the deposit.",
    "Near-term funding pressure could coexist with longer-term lending opportunities.",
    "Revenue may rise while profitability falls.", "The company will report earnings."]) {
    assert.doesNotThrow(() => validateNodeOutput(CombinedAnalysisSchema, { ...report, overview }, "analysis", state), overview);
  }
});

const good = JSON.stringify(report);
const duplicate = '{"confidence":101,' + good.slice(1);
const unsafe = JSON.stringify({ ...report, risks: [absolute] });
for (const [scenario, responses, failure, usage = 1000] of [
  ["valid", [good]], ["duplicate corrected", [duplicate, good]], ["guarantee corrected", [unsafe, good]],
  ["duplicate repeated", [duplicate, duplicate], invalidJson],
  ["duplicate after guarantee", [unsafe, duplicate], invalidJson],
  ["guarantee after duplicate", [duplicate, unsafe], { code: "UNSUPPORTED_FINANCIAL_CLAIM", statusCode: 502 }],
  ["capacity", [unsafe], { code: "GROQ_TPM_CAPACITY_EXCEEDED", statusCode: 429, capacityPhase: "validation_correction" }, 4000]
]) {
  test("offline production workflow — " + scenario, async t => {
    const { requests, limiter, logs } = mockGeneration(t, responses, usage);
    const result = runInvestmentResearchWorkflow(input(bank));
    if (failure) await assert.rejects(result, failure);
    else assert.equal((await result).overview, report.overview);
    assert.equal(requests.length, responses.length);
    assert.equal(limiter.getState().usedTokens, responses.length * usage);
    if (requests[1]) {
      const prompt = requests[1].messages[0].content;
      assert.match(prompt, responses[0] === unsafe ? /Remove guarantees/ : /previous response failed output validation/);
      assert.ok(!prompt.includes(absolute));
    }
    const entries = logs.mock.calls.map(call => call.arguments[1]);
    if (responses[0] === unsafe) assert.ok(entries.some(entry =>
      entry?.validationCategory === "UNSUPPORTED_FINANCIAL_GUARANTEE" && entry.fieldPath === "risks[0]"));
    assert.ok(!JSON.stringify(entries).includes(absolute));
  });
}
