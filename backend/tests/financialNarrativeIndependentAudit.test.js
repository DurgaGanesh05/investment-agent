import test from "node:test";
import assert from "node:assert/strict";
import { validateFinancialNarratives, selectModelNarratives, NARRATIVE_SCALARS, NARRATIVE_ARRAYS } from "../src/utils/financialNarrativeValidator.js";
import { CombinedAnalysisSchema, validateNodeOutput } from "../src/schemas/researchSchemas.js";
import { validateFinancialCandidates } from "../src/utils/researchIntegrity.js";
import { executeNodeWithValidationRetry, runInvestmentResearchWorkflow } from "../src/langgraph/investmentResearchGraph.js";
import { env } from "../src/config/env.js";
import { setGroqClient, resetGroqClient, setGroqTpmLimiter } from "../src/services/groqService.js";
import { createGroqTpmLimiter } from "../src/services/groqTpmLimiter.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";
import { GLOBAL_COMPANY_FIXTURES, toLegacyFinancialData } from "./fixtures/globalCompanyFixtures.js";

const report = (overview = "x") => ({ overview, industry: "x", strengths: ["x"], risks: ["x"], fundamentalAssessment: { businessQuality: "x", competitiveAdvantage: "x", financialHealth: "x" }, keyCatalysts: ["x"], keyConcerns: ["x"], investmentThesis: "x", bullCase: "x", bearCase: "x", recommendation: "Hold", confidence: 50, reasoning: "x" });
const integrated = text => {
  try { validateNodeOutput(CombinedAnalysisSchema, report(text), "analysis node", { verifiedFacts: [] }); return true; }
  catch (error) { assert.equal(error.code, "UNSUPPORTED_FINANCIAL_CLAIM"); return false; }
};

// Historical F-25.3 defect: these claims were accepted before F-25.3R.
test("F-25.3R rejects the historical word-based financial quantity bypasses", () => {
  for (const text of ["Revenue increased twofold.", "Profit fell by half.", "Debt declined by a third.", "Earnings increased by a quarter.", "Revenue was in the low millions."]) {
    assert.equal(validateFinancialNarratives(report(text)).valid, false, text);
    assert.equal(integrated(text), false, text);
  }
});

// Historical F-25.3 defect: the local date exception previously accepted this.
test("F-25.3R rejects the historical ambiguous date-exception bypass", () => {
  assert.equal(validateFinancialNarratives(report("Revenue was on 2024.")).valid, false);
  assert.equal(integrated("Revenue was on 2024."), false);
});

test("historical twofold workflow bypass now requires a qualitative correction", async () => {
  const fixture = GLOBAL_COMPANY_FIXTURES.AAPL;
  const data = toLegacyFinancialData(fixture);
  const previousKey = env.groqApiKey;
  let calls = 0;
  env.groqApiKey = "synthetic-audit-key";
  setGroqTpmLimiter(createGroqTpmLimiter());
  setGroqClient({ chat: { completions: { create: async () => {
    calls++;
    return { choices: [{ message: { content: JSON.stringify(report(calls === 1 ? "Revenue increased twofold." : "Revenue improved.")) } }], usage: { total_tokens: 1 } };
  } } } });
  try {
    const result = await runInvestmentResearchWorkflow({ company: fixture.companyName, ticker: fixture.providerSymbol, resolution: { status: "ACTIVE", verified: true, directoryVerified: true, providerVerified: true, canonicalName: fixture.companyName, ticker: fixture.providerSymbol, exchange: fixture.exchange }, financialData: data, financialMetrics: calculateFinancialMetrics(data), externalResearch: null });
    assert.equal(result.overview, "Revenue improved.");
    assert.equal(calls, 2);
  } finally { resetGroqClient(); env.groqApiKey = previousKey; }
});

test("independent numeric notation and mixed-context controls reject", () => {
  const cases = ["Revenue was .75.", "Revenue was ₹−１２３.", "Revenue was 2\u200b00.", "Revenue was\n200.", "Revenue was 5%–10%.", "Revenue was ⅓.", "Revenue was ²⁵.", "Revenue was 10\u00a0000.", "Revenue was 1e309.", "Revenue was (−300).", "Revenue was 7/8.", "Net sales were 5:1.", "EBITDA rose 45%.", "Net interest spread was 0.5.", "Receipts were INR 400.", "Proceeds were $50.", "Enterprise value was ₹100.", "Three business divisions generated revenue of 500.", "Model 5 drove profit of 500.", "Regulation 42 and revenue of 500.", "Founded in 2001 and earned INR 500 crore.", "Financial year 2024 with profit of 500.", "Revenue was 500; founded in 2001.", "Founded in 2001, revenue was 500."];
  for (const text of cases) assert.equal(integrated(text), false, text);
});

test("synthetic nonfinancial corpus measures standalone and integrated acceptance", () => {
  const cases = [
    ["Founded in 2001.", true], ["Published on 2024-05-12.", true], ["The transaction completed on 2023-06-15.", true],
    ["Fiscal year 2024 was challenging.", true], ["Model X5 is popular.", true], ["Product version 2.1 is popular.", true],
    ["Regulation 42 applies.", true], ["The company operates 3 divisions.", true], ["The company has 4 product categories.", true],
    ["The company operates 50 branches.", true], ["The company employs 500 employees.", true], ["The company serves 500 customers.", true],
    ["The company launched 3 products.", true], ["In 2024 the company expanded.", true], ["The company served one million customers.", true],
    ["Customer satisfaction was 90%.", false], ["The company serves 10 million customers.", false, true], ["The company employs 500 staff.", true],
    ["The company operates three business divisions.", true]
  ];
  let standaloneAccepted = 0; let integratedAccepted = 0;
  for (const [text, expected, standaloneExpected = expected] of cases) {
    const s = validateFinancialNarratives(report(text)).valid;
    const p = integrated(text);
    assert.equal(s, standaloneExpected, text); assert.equal(p, expected, text);
    standaloneAccepted += Number(s); integratedAccepted += Number(p);
  }
  assert.equal(standaloneAccepted, 18); assert.equal(integratedAccepted, 17);
  console.log(JSON.stringify({ syntheticNonfinancialCases: cases.length, historicalAccepted: 13, standaloneAccepted, integratedAccepted, integratedRejected: cases.length - integratedAccepted }));
});

test("legacy serialized and selected narrative inputs retain tested trend, basis and projection safeguards", () => {
  for (const text of ["Revenue increased in 2021.", "Standalone working capital is strong.", "Revenue will reach $500."]) {
    const value = report(text);
    const selected = Object.fromEntries([...NARRATIVE_SCALARS, ...NARRATIVE_ARRAYS, "fundamentalAssessment"].map(key => [key, value[key]]));
    assert.equal(validateFinancialCandidates(JSON.stringify(value), []).valid, false, text);
    assert.equal(validateFinancialCandidates(JSON.stringify(selected), []).valid, false, text);
  }
});

test("bounded resource limits at exact and over-boundary values", () => {
  let value = report("x".repeat(20000));
  assert.equal(validateFinancialNarratives(value).valid, true);
  value.overview += "x";
  assert.equal(selectModelNarratives(value).category, "NARRATIVE_LIMIT_EXCEEDED");
  value = report();
  for (const key of ["overview", "industry", "investmentThesis", "bullCase"]) value[key] = "x".repeat(20000);
  value.bearCase = "x".repeat(19992);
  assert.equal(selectModelNarratives(value).valid, true);
  value.bearCase += "x";
  assert.equal(selectModelNarratives(value).category, "NARRATIVE_LIMIT_EXCEEDED");
  value = report(); value.strengths = Array(116).fill("x");
  assert.equal(selectModelNarratives(value).fields.length, 128);
  value.strengths.push("x");
  assert.equal(selectModelNarratives(value).category, "NARRATIVE_LIMIT_EXCEEDED");
  value.strengths = Array(129).fill("x");
  assert.equal(selectModelNarratives(value).category, "MALFORMED_NARRATIVE");
  for (const text of ["ﬃ".repeat(20000), "9".repeat(20000), ";".repeat(20000), "?".repeat(20000)]) {
    for (let i = 0; i < 3; i++) assert.equal(typeof validateFinancialNarratives(report(text)).valid, "boolean");
  }
  for (const input of [null, [], "x", 10, {}]) assert.equal(selectModelNarratives(input).valid, false);
});

test("schema and financial errors do not disclose synthetic sentinel content", () => {
  const sentinel = "SYNTHETIC_SECRET_SENTINEL";
  for (const data of [{ ...report(), [sentinel]: "x" }, report(`Revenue was 123 ${sentinel}.`)]) {
    assert.throws(() => validateNodeOutput(CombinedAnalysisSchema, data, "analysis node", { verifiedFacts: [] }), error => !error.message.includes(sentinel));
  }
});

test("financial rejection followed by local TPM exhaustion makes no second logical generation", async () => {
  const previousKey = env.groqApiKey;
  let calls = 0;
  env.groqApiKey = "synthetic-audit-key";
  setGroqTpmLimiter(createGroqTpmLimiter({ tpmLimit: 2000 }));
  setGroqClient({ chat: { completions: { create: async () => {
    calls++;
    return { choices: [{ message: { content: JSON.stringify(report("Revenue was 500.")) } }] };
  } } } });
  try {
    await assert.rejects(executeNodeWithValidationRetry({ promptBuilder: () => "short prompt", schema: CombinedAnalysisSchema, nodeName: "analysis node", state: {}, completionBudget: 1600 }), { code: "GROQ_TPM_CAPACITY_EXCEEDED" });
    assert.equal(calls, 1);
  } finally { resetGroqClient(); env.groqApiKey = previousKey; }
});

test("unexpected narrative-validator failure rejects and is not retried", async () => {
  const previousKey = env.groqApiKey;
  const normalize = String.prototype.normalize;
  let calls = 0;
  env.groqApiKey = "synthetic-audit-key";
  setGroqTpmLimiter(createGroqTpmLimiter({ tpmLimit: 1000000 }));
  setGroqClient({ chat: { completions: { create: async () => {
    calls++;
    return { choices: [{ message: { content: JSON.stringify(report("AUDIT_NORMALIZE_TRIGGER")) } }], usage: { total_tokens: 1 } };
  } } } });
  String.prototype.normalize = function (...args) {
    if (String(this) === "AUDIT_NORMALIZE_TRIGGER") throw new Error("synthetic validator failure");
    return normalize.apply(this, args);
  };
  try {
    await assert.rejects(executeNodeWithValidationRetry({ promptBuilder: () => "short prompt", schema: CombinedAnalysisSchema, nodeName: "analysis node", state: {}, completionBudget: 1600 }), /synthetic validator failure/);
    assert.equal(calls, 1);
  } finally { String.prototype.normalize = normalize; resetGroqClient(); env.groqApiKey = previousKey; }
});
