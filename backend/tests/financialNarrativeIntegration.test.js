import test from "node:test";
import assert from "node:assert/strict";
import { CombinedAnalysisSchema, FinalResearchOutputSchema, FundamentalAssessmentSchema, validateNodeOutput } from "../src/schemas/researchSchemas.js";
import { executeNodeWithValidationRetry, runInvestmentResearchWorkflow, workflow } from "../src/langgraph/investmentResearchGraph.js";
import { env } from "../src/config/env.js";
import { setGroqClient, resetGroqClient, setGroqTpmLimiter } from "../src/services/groqService.js";
import { createGroqTpmLimiter } from "../src/services/groqTpmLimiter.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";
import { GLOBAL_COMPANY_FIXTURES, toLegacyFinancialData } from "./fixtures/globalCompanyFixtures.js";
import { iterateNarrativeRejections, selectModelNarratives, validateFinancialNarratives } from "../src/utils/financialNarrativeValidator.js";
import { buildVerifiedFacts } from "../src/utils/researchIntegrity.js";
import { buildMeasurementFixtures } from "./fixtures/promptMeasurementFixtures.js";

const valid = () => ({ overview: "Durable business.", industry: "Technology", strengths: ["Scale", "Network"], risks: ["Competition", "Supply"], fundamentalAssessment: { businessQuality: "Durable", competitiveAdvantage: "Scale", financialHealth: "Stable" }, keyCatalysts: ["Demand", "Innovation"], keyConcerns: ["Competition", "Execution"], investmentThesis: "Balanced", bullCase: "Demand improves", bearCase: "Demand weakens", recommendation: "Hold", confidence: 50, reasoning: "Balanced risks" });
const proposed = { results: [{ title: "Proposed acquisition of TargetBeta", content: "The acquisition is proposed.", announcementStatus: "PROPOSED" }] };
const event = () => ({ ...valid(), overview: "Apple completed the acquisition of TargetBeta." });
const bad = (text = "Revenue was 123456789.") => ({ ...valid(), overview: text });
const withGroq = async (responses, fn) => {
  let calls = 0;
  const oldKey = env.groqApiKey;
  env.groqApiKey = "synthetic-test-key";
  setGroqTpmLimiter(createGroqTpmLimiter());
  setGroqClient({ chat: { completions: { create: async () => {
    const payload = responses[calls++];
    assert.ok(payload, "Unexpected extra generation");
    return { choices: [{ message: { content: JSON.stringify(payload) } }], usage: { total_tokens: 1 } };
  } } } });
  try { return await fn(() => calls); } finally { resetGroqClient(); env.groqApiKey = oldKey; }
};
const execute = (externalResearch = null) => executeNodeWithValidationRetry({ promptBuilder: () => "Synthetic prompt", schema: CombinedAnalysisSchema, nodeName: "analysis node", state: { financialData: null, financialMetrics: null, externalResearch }, completionBudget: 1600 });

test("all confirmed and representative financial forms fail at the actual report boundary, even without options", () => {
  const claims = ["Revenue was 999999999999999999999.", "Revenue was 123456789.", "Revenue was INR 123456789.", "Revenue exceeded 123456789 last year.", "In 2021 revenue was 123456789.", "Revenue was USD 100.", "Revenue and assets were USD 100.", "Revenue was ₹123456789.", "Revenue was INR 500 crore.", "Revenue was $1e9999.", "Revenue was ₹1,23,45,678.", "Revenue was one hundred crore.", "Revenue doubled during the year."];
  for (const claim of claims) for (const options of [{}, { verifiedFacts: [] }, { verifiedFacts: [{ field: "revenue", factType: "currency", canonicalValue: 100 }, { field: "totalAssets", factType: "currency", canonicalValue: 100 }] }]) {
    assert.throws(() => validateNodeOutput(CombinedAnalysisSchema, bad(claim), "analysis node", options), { code: "UNSUPPORTED_FINANCIAL_CLAIM" }, claim);
  }
});

test("all selected fields and array positions use production validation", () => {
  for (const { path } of selectModelNarratives(valid()).fields) {
    const payload = valid();
    const keys = path.replace(/\[(\d+)\]/g, ".$1").split(".");
    let parent = payload;
    for (const key of keys.slice(0, -1)) parent = parent[key];
    parent[keys.at(-1)] = "Revenue was 123456789.";
    assert.throws(() => validateNodeOutput(CombinedAnalysisSchema, payload, "analysis node"), { code: "UNSUPPORTED_FINANCIAL_CLAIM" }, path);
  }
});

test("nonfinancial numbers and structured final data traverse the integrated layers", () => {
  for (const text of ["Founded in 2001.", "Published on 2023-06-15.", "The company operates 3 divisions.", "The company operates 50 branches.", "The company employs 100 employees.", "Model 5 is popular.", "Profitability remains strong."]) {
    assert.equal(validateNodeOutput(CombinedAnalysisSchema, { ...valid(), overview: text }, "analysis node", { verifiedFacts: [] }).overview, text);
  }
  const data = { ...valid(), company: "Revenue 999", ticker: "ABC1", financialData: { revenue: 123456789 }, financialMetrics: { revenue: 123456789 }, confidence: 100 };
  assert.deepEqual(validateNodeOutput(FinalResearchOutputSchema, data, "final", { verifiedFacts: [] }), data);
});

test("malformed schema and schema inventory changes cannot bypass validation", () => {
  for (const payload of [{ ...valid(), overview: undefined }, { ...valid(), risks: [5] }, { ...valid(), newNarrative: "Revenue was 10" }, { ...valid(), fundamentalAssessment: { ...valid().fundamentalAssessment, extra: "x" } }]) {
    assert.throws(() => validateNodeOutput(CombinedAnalysisSchema, payload, "analysis node"), { code: "SCHEMA_VALIDATION_FAILED" });
  }
  const shape = CombinedAnalysisSchema.shape;
  shape.futureNarrative = shape.overview;
  try { assert.equal(selectModelNarratives(valid()).category, "SCHEMA_INVENTORY_MISMATCH"); }
  finally { delete shape.futureNarrative; }
  const finalShape = FinalResearchOutputSchema.shape;
  finalShape.futureNarrative = shape.overview;
  try { assert.equal(selectModelNarratives(valid()).category, "SCHEMA_INVENTORY_MISMATCH"); }
  finally { delete finalShape.futureNarrative; }
  const nestedShape = FundamentalAssessmentSchema.shape;
  nestedShape.futureNarrative = nestedShape.businessQuality;
  try { assert.equal(selectModelNarratives(valid()).category, "SCHEMA_INVENTORY_MISMATCH"); }
  finally { delete nestedShape.futureNarrative; }
  const secret = "RAW_SECRET_CLAIM";
  assert.throws(() => validateNodeOutput(CombinedAnalysisSchema, { ...valid(), [secret]: "x" }, "analysis node"), error => error.code === "SCHEMA_VALIDATION_FAILED" && !error.message.includes(secret));
});

test("aggregate limits bound direct callers before normalization", () => {
  const payload = valid();
  payload.strengths = Array.from({ length: 100 }, () => "a".repeat(1001));
  assert.equal(selectModelNarratives(payload).category, "NARRATIVE_LIMIT_EXCEEDED");
  payload.strengths = Array.from({ length: 128 }, () => "x");
  assert.equal(selectModelNarratives(payload).category, "NARRATIVE_LIMIT_EXCEEDED");
});

test("one generation succeeds; financial failure retries once and repeated invalid output fails", async () => {
  await withGroq([valid()], async calls => { await execute(); assert.equal(calls(), 1); });
  await withGroq([bad(), valid()], async calls => { assert.equal((await execute()).overview, "Durable business."); assert.equal(calls(), 2); });
  await withGroq([bad(), bad("Revenue was ₹500.")], async calls => { await assert.rejects(execute(), { code: "UNSUPPORTED_FINANCIAL_CLAIM" }); assert.equal(calls(), 2); });
});

test("retry reapplies financial and event policies after either failure type", async () => {
  await withGroq([{}, bad()], async calls => { await assert.rejects(execute(), { code: "UNSUPPORTED_FINANCIAL_CLAIM" }); assert.equal(calls(), 2); });
  await withGroq([event(), bad()], async calls => { await assert.rejects(execute(proposed), { code: "UNSUPPORTED_FINANCIAL_CLAIM" }); assert.equal(calls(), 2); });
  await withGroq([bad(), event()], async calls => { await assert.rejects(execute(proposed), { code: "UNSUPPORTED_EVENT_STATUS_CLAIM" }); assert.equal(calls(), 2); });
});

test("actual workflow rejects then corrects corporate COMPLETE and PARTIAL and bank PARTIAL reports", async () => {
  const fixtures = await buildMeasurementFixtures();
  for (const id of ["corporate_partial_no_evidence", "corporate_complete_no_evidence", "bank_partial_three_evidence"]) {
    const f = fixtures.find(item => item.id === id);
    const ticker = f.data.company.ticker;
    const resolution = { status: "ACTIVE", verified: true, directoryVerified: true, providerVerified: true, canonicalName: f.company, ticker, exchange: f.data.company.exchange };
    await withGroq([bad("Revenue increased twofold."), valid()], async calls => {
      const result = await runInvestmentResearchWorkflow({ company: f.company, ticker, resolution, financialData: f.data, financialMetrics: f.metrics, externalResearch: f.evidence });
      assert.equal(result.overview, "Durable business.");
      assert.equal(calls(), 2);
      assert.deepEqual(result.financialData, f.data);
      assert.deepEqual(result.financialMetrics, f.metrics);
    });
  }
});

test("actual final workflow boundary independently checks narrative, basis and event context with no generation", async () => {
  const fixture = GLOBAL_COMPANY_FIXTURES.AAPL;
  const financialData = toLegacyFinancialData(fixture);
  const args = { company: fixture.companyName, ticker: fixture.providerSymbol, resolution: { status: "ACTIVE", verified: true, directoryVerified: true, providerVerified: true, canonicalName: fixture.companyName, ticker: fixture.providerSymbol, exchange: fixture.exchange }, financialData, financialMetrics: calculateFinancialMetrics(financialData), externalResearch: proposed };
  const originalInvoke = workflow.invoke;
  try {
    for (const [output, code] of [[bad(), "UNSUPPORTED_FINANCIAL_CLAIM"], [event(), "UNSUPPORTED_EVENT_STATUS_CLAIM"], [{ ...valid(), overview: "Standalone working capital is strong." }, "UNSUPPORTED_FINANCIAL_CLAIM"]]) {
      workflow.invoke = async state => ({ ...state, ...output, externalResearch: null });
      await withGroq([], async calls => { await assert.rejects(runInvestmentResearchWorkflow(args), { code }); assert.equal(calls(), 0); });
    }
    workflow.invoke = async state => ({ ...state, ...valid(), financialData: { forged: 1 }, financialMetrics: { forged: 1 }, ticker: "FORGED" });
    await withGroq([], async calls => {
      const result = await runInvestmentResearchWorkflow(args);
      assert.deepEqual(result.financialData, financialData);
      assert.deepEqual(result.financialMetrics, args.financialMetrics);
      assert.equal(result.ticker, args.ticker);
      assert.equal(calls(), 0);
    });
  } finally { workflow.invoke = originalInvoke; }
});

test("quantity categories, temporal exceptions and mixed contexts enforce policy at both report boundaries", () => {
  const prohibited = [
    "Revenue increased twofold.", "Profit fell by half.", "Debt declined by a third.",
    "Earnings increased by a quarter.", "Revenue was in the low millions.", "Revenue was on 2024.",
    "Revenue was 2024.", "Profit was in 2024.", "Revenue increased on 2024.", "Assets rose THREE-FOLD.",
    "Sales grew four fold.", "Debt fell by two-thirds.", "Earnings rose three quarters.",
    "Cash flow doubled.", "Operating income quadrupled.", "Revenue increased twice.",
    "Revenue was double the prior amount.", "Income fell by a fifth.", "Sales grew a dozen times.",
    "Revenue was twice the previous year's amount.", "Debt was reduced by one half.",
    "Sales rose by hundreds of crores.", "Income fell by tens of lakhs.",
    "Revenue increased nine‑fold.", "Profit grew severalfold.", "Revenue increased\ntwofold.",
    "In 2024 revenue reached 500 crore.", "Founded in 2001; profit fell by half.",
    "Three divisions generated revenue of 500.", "Model X5 contributed to revenue of 500.",
    "The company operates 3 divisions and earnings increased twofold.",
    "In the third quarter revenue rose by a third.", "The proprietary metric was twice the USD amount."
  ];
  for (const text of prohibited) {
    const payload = { ...valid(), overview: text };
    assert.equal(validateFinancialNarratives(payload).valid, false, text);
    for (const options of [{}, { verifiedFacts: [] }, { verifiedFacts: [{ field: "revenue", factType: "currency", canonicalValue: 500 }] }]) {
      assert.throws(() => validateNodeOutput(CombinedAnalysisSchema, payload, "analysis node", options), { code: "UNSUPPORTED_FINANCIAL_CLAIM" }, text);
      assert.throws(() => validateNodeOutput(FinalResearchOutputSchema, { ...payload, company: "Issuer", ticker: "ID1", financialData: { revenue: 500 }, financialMetrics: {} }, "final", options), { code: "UNSUPPORTED_FINANCIAL_CLAIM" }, text);
    }
  }
  const permitted = ["Revenue improved.", "Revenue increased significantly.", "Profitability remains under pressure.", "The quarter was challenging.", "The company reported results for the third quarter.", "Revenue performance improved in 2024.", "In 2024 the company expanded.", "The company was founded in 2024.", "The company reported results for FY2024."];
  for (const text of permitted) {
    const payload = { ...valid(), overview: text };
    assert.equal(validateFinancialNarratives(payload).valid, true, text);
    assert.equal(validateNodeOutput(CombinedAnalysisSchema, payload, "analysis node", { verifiedFacts: [] }).overview, text);
  }
  const sentinel = "SYNTHETIC_PRIVATE_SENTINEL";
  assert.throws(() => validateNodeOutput(CombinedAnalysisSchema, { ...valid(), overview: `Profit fell by half ${sentinel}.` }, "analysis node"), error => error.code === "UNSUPPORTED_FINANCIAL_CLAIM" && !error.message.includes(sentinel));
});

test("repeated twofold violations fail the actual workflow after two generations", async () => {
  const fixture = GLOBAL_COMPANY_FIXTURES.AAPL;
  const data = toLegacyFinancialData(fixture);
  const args = { company: fixture.companyName, ticker: fixture.providerSymbol, resolution: { status: "ACTIVE", verified: true, directoryVerified: true, providerVerified: true, canonicalName: fixture.companyName, ticker: fixture.providerSymbol, exchange: fixture.exchange }, financialData: data, financialMetrics: calculateFinancialMetrics(data), externalResearch: null };
  await withGroq([bad("Revenue increased twofold."), bad("Profit fell by half.")], async calls => {
    await assert.rejects(runInvestmentResearchWorkflow(args), { code: "UNSUPPORTED_FINANCIAL_CLAIM" });
    assert.equal(calls(), 2);
  });
  await withGroq([valid()], async calls => {
    assert.equal((await runInvestmentResearchWorkflow(args)).overview, "Durable business.");
    assert.equal(calls(), 1);
  });
});

test("actual final workflow rejects a twofold claim without generation", async () => {
  const fixture = GLOBAL_COMPANY_FIXTURES.AAPL;
  const data = toLegacyFinancialData(fixture);
  const args = { company: fixture.companyName, ticker: fixture.providerSymbol, resolution: { status: "ACTIVE", verified: true, directoryVerified: true, providerVerified: true, canonicalName: fixture.companyName, ticker: fixture.providerSymbol, exchange: fixture.exchange }, financialData: data, financialMetrics: calculateFinancialMetrics(data), externalResearch: null };
  const originalInvoke = workflow.invoke;
  try {
    for (const text of ["Revenue increased twofold.", "Profit fell by half.", "Debt declined by a third.", "Earnings increased by a quarter.", "Revenue was in the low millions.", "Revenue was on 2024."]) {
      workflow.invoke = async state => ({ ...state, ...bad(text) });
      await withGroq([], async calls => {
        await assert.rejects(runInvestmentResearchWorkflow(args), { code: "UNSUPPORTED_FINANCIAL_CLAIM" });
        assert.equal(calls(), 0);
      });
    }
  } finally { workflow.invoke = originalInvoke; }
});

test("each historical bypass is rejected in actual initial and retry workflow generation", async () => {
  const fixture = GLOBAL_COMPANY_FIXTURES.AAPL;
  const data = toLegacyFinancialData(fixture);
  const args = { company: fixture.companyName, ticker: fixture.providerSymbol, resolution: { status: "ACTIVE", verified: true, directoryVerified: true, providerVerified: true, canonicalName: fixture.companyName, ticker: fixture.providerSymbol, exchange: fixture.exchange }, financialData: data, financialMetrics: calculateFinancialMetrics(data), externalResearch: null };
  for (const text of ["Revenue increased twofold.", "Profit fell by half.", "Debt declined by a third.", "Earnings increased by a quarter.", "Revenue was in the low millions.", "Revenue was on 2024."]) {
    await withGroq([bad(text), valid()], async calls => {
      assert.equal((await runInvestmentResearchWorkflow(args)).overview, "Durable business.");
      assert.equal(calls(), 2);
    });
    await withGroq([bad("Revenue was 100."), bad(text)], async calls => {
      await assert.rejects(runInvestmentResearchWorkflow(args), { code: "UNSUPPORTED_FINANCIAL_CLAIM" });
      assert.equal(calls(), 2);
    });
  }
});

test("F-26 absent or empty evidence rejects unsupported completion while preserving qualitative and hypothetical analysis", () => {
  const invalidClaims = ["Apple completed the acquisition of TargetBeta.", "Apple reportedly completed the acquisition of TargetBeta.", "Apple acquired TargetBeta.", "Apple was fined by regulators.", "Regulatory approval was granted.", "Apple may face headwinds, but completed the acquisition of TargetBeta.", "Apple was found guilty after an investigation."];
  for (const evidence of [undefined, null, { results: [] }, { results: null }]) {
    for (const claim of invalidClaims) {
      assert.throws(() => validateNodeOutput(CombinedAnalysisSchema, { ...valid(), overview: claim }, "analysis", { externalResearch: evidence }), { code: "UNSUPPORTED_EVENT_STATUS_CLAIM" });
      assert.throws(() => validateNodeOutput(FinalResearchOutputSchema, { ...valid(), company: "Apple", ticker: "AAPL", overview: claim }, "final", { externalResearch: evidence }), { code: "UNSUPPORTED_EVENT_STATUS_CLAIM" });
    }
    assert.equal(validateNodeOutput(CombinedAnalysisSchema, { ...valid(), overview: "The company has a diversified business model and could pursue acquisitions." }, "analysis", { externalResearch: evidence }).overview.includes("diversified"), true);
  }
});

test("F-26 stale and undated confirmed evidence does not authorize an unqualified current event", () => {
  const item = { title: "Apple completed the acquisition of TargetBeta", content: "Apple completed the acquisition of TargetBeta.", announcementStatus: "CONFIRMED" };
  for (const isStale of [true, null]) {
    assert.throws(() => validateNodeOutput(CombinedAnalysisSchema, event(), "analysis", { externalResearch: { results: [{ ...item, isStale }] } }), { code: "UNSUPPORTED_EVENT_STATUS_CLAIM" });
  }
  assert.throws(() => validateNodeOutput(CombinedAnalysisSchema, event(), "analysis", { externalResearch: { results: [{ ...item, isStale: false, publishedDate: null }] } }), { code: "UNSUPPORTED_EVENT_STATUS_CLAIM" });
  assert.throws(() => validateNodeOutput(CombinedAnalysisSchema, event(), "analysis", { externalResearch: { results: [{ ...item, isStale: false }] } }), { code: "UNSUPPORTED_EVENT_STATUS_CLAIM" });
});

test("F-26 absent evidence is enforced on initial, correction and final workflow boundaries", async () => {
  await withGroq([event(), valid()], async calls => { assert.equal((await execute(null)).overview, "Durable business."); assert.equal(calls(), 2); });
  await withGroq([event(), event()], async calls => { await assert.rejects(execute(null), { code: "UNSUPPORTED_EVENT_STATUS_CLAIM" }); assert.equal(calls(), 2); });
  const fixture = GLOBAL_COMPANY_FIXTURES.AAPL;
  const financialData = toLegacyFinancialData(fixture);
  const args = { company: fixture.companyName, ticker: fixture.providerSymbol, resolution: { status: "ACTIVE", verified: true, directoryVerified: true, providerVerified: true, canonicalName: fixture.companyName, ticker: fixture.providerSymbol, exchange: fixture.exchange }, financialData, financialMetrics: calculateFinancialMetrics(financialData), externalResearch: null };
  const original = workflow.invoke;
  try {
    workflow.invoke = async state => ({ ...state, ...event() });
    await withGroq([], async calls => { await assert.rejects(runInvestmentResearchWorkflow(args), { code: "UNSUPPORTED_EVENT_STATUS_CLAIM" }); assert.equal(calls(), 0); });
  } finally { workflow.invoke = original; }
});

test("IR-03 original event bypasses and mismatched evidence fail at both report boundaries", () => {
  const items = [
    { title: "Approval granted", content: "Regulators approved TargetBeta acquisition by Apple.", announcementStatus: "CONFIRMED", publishedDate: "2026-11-01T00:00:00Z", isStale: false },
    { title: "Unrelated settlement", content: "A different issuer settled an unrelated employment case.", announcementStatus: "CONFIRMED", publishedDate: "2026-11-01T00:00:00Z", isStale: false },
    { title: "Proposed deal", content: "Apple proposed TargetBeta acquisition.", announcementStatus: "PROPOSED", publishedDate: "2026-11-01T00:00:00Z", isStale: false },
    { title: "Contradiction", content: "Apple denied completing the acquisition of TargetBeta.", announcementStatus: "CONFIRMED", publishedDate: "2026-11-01T00:00:00Z", isStale: false },
    { title: "Other issuer", content: "Other Corp completed the acquisition of TargetBeta.", announcementStatus: "CONFIRMED", publishedDate: "2026-11-01T00:00:00Z", isStale: false },
    { title: "Other target", content: "Apple completed the acquisition of TargetAlpha.", announcementStatus: "CONFIRMED", publishedDate: "2026-11-01T00:00:00Z", isStale: false },
    { title: "Matching item", content: "Apple completed the acquisition of TargetBeta.", announcementStatus: "CONFIRMED", publishedDate: "2026-11-01T00:00:00Z", isStale: false }
  ];
  const claims = [
    "The company completed the acquisition of TargetBeta and may expand.",
    "The acquisition was completed.",
    "Regulatory approval was granted.",
    "The company was fined for fraud.",
    "The company may expand and completed the acquisition of TargetBeta.",
    "The acquisition may be approved and the merger was completed.",
    "The company proposed an acquisition of TargetBeta.",
    "The acquisition was cancelled."
  ];
  for (const evidence of [null, { results: [] }, ...items.map(item => ({ results: [item] })), { results: items }, { results: [{ ...items[6], isStale: true }] }, { results: [{ ...items[6], publishedDate: null }] }]) {
    for (const claim of claims) for (const schema of [CombinedAnalysisSchema, FinalResearchOutputSchema]) {
      const data = { ...valid(), overview: claim, ...(schema === FinalResearchOutputSchema ? { company: "Apple", ticker: "AAPL" } : {}) };
      assert.throws(() => validateNodeOutput(schema, data, "report", { externalResearch: evidence }), { code: "UNSUPPORTED_EVENT_STATUS_CLAIM" }, claim);
    }
  }
});

test("IR-03 every selected narrative field is covered without inspecting backend identity or finance", () => {
  for (const { path } of selectModelNarratives(valid()).fields) for (const schema of [CombinedAnalysisSchema, FinalResearchOutputSchema]) {
    const payload = { ...valid(), ...(schema === FinalResearchOutputSchema ? { company: "Apple", ticker: "AAPL" } : {}) };
    const keys = path.replace(/\[(\d+)\]/g, ".$1").split("."); let parent = payload;
    for (const key of keys.slice(0, -1)) parent = parent[key];
    parent[keys.at(-1)] = "The acquisition was completed.";
    assert.throws(() => validateNodeOutput(schema, payload, "report"), { code: "UNSUPPORTED_EVENT_STATUS_CLAIM" }, path);
  }
  const payload = { ...valid(), company: "The acquisition was completed", ticker: "AAPL", financialData: { note: "The acquisition was completed." } };
  assert.doesNotThrow(() => validateNodeOutput(FinalResearchOutputSchema, payload, "report"));
  for (const overview of ["The company could pursue an acquisition.", "If the acquisition is completed, competition could increase.", "The company may face regulatory investigation.", "The company has a durable business model and faces competition."]) {
    assert.doesNotThrow(() => validateNodeOutput(CombinedAnalysisSchema, { ...valid(), overview }, "report"), overview);
  }
});

test("IR-03 mixed and passive claims are checked on initial, correction and final validation", async () => {
  const invalid = { ...valid(), industry: "The acquisition was completed and demand may expand." };
  const matching = { results: [{ title: "Apple acquired TargetBeta", content: "Apple completed the acquisition of TargetBeta", announcementStatus: "CONFIRMED", isStale: false, publishedDate: "2026-11-01T00:00:00Z" }] };
  await withGroq([invalid, valid()], async calls => { assert.equal((await execute(matching)).overview, "Durable business."); assert.equal(calls(), 2); });
  await withGroq([invalid, invalid], async calls => { await assert.rejects(execute(matching), { code: "UNSUPPORTED_EVENT_STATUS_CLAIM" }); assert.equal(calls(), 2); });
  const fixture = GLOBAL_COMPANY_FIXTURES.AAPL; const financialData = toLegacyFinancialData(fixture);
  const args = { company: fixture.companyName, ticker: fixture.providerSymbol, resolution: { status: "ACTIVE", verified: true, directoryVerified: true, providerVerified: true, canonicalName: fixture.companyName, ticker: fixture.providerSymbol, exchange: fixture.exchange }, financialData, financialMetrics: calculateFinancialMetrics(financialData), externalResearch: matching };
  const original = workflow.invoke;
  try {
    workflow.invoke = async state => ({ ...state, ...invalid, externalResearch: null });
    await withGroq([], async calls => { await assert.rejects(runInvestmentResearchWorkflow(args), { code: "UNSUPPORTED_EVENT_STATUS_CLAIM" }); assert.equal(calls(), 0); });
  } finally { workflow.invoke = original; }
});

test("10R-B final: independent A–F scenarios at both production report boundaries", () => {
  const rejected = [
    "The completion of the acquisition of TargetBeta strengthens the business.",
    "The company completes its acquisition of TargetBeta.",
    "The regulator granted approval for the acquisition.",
    "The fraud penalty imposed on the company harms its reputation.",
    "The company launched a new subsidiary yesterday."
  ];
  const evidence = { results: [{ title: "Synthetic source", content: "A source describes TargetBeta.", announcementStatus: "CONFIRMED", publishedDate: "2026-12-01T00:00:00Z", isStale: false }] };
  for (const schema of [CombinedAnalysisSchema, FinalResearchOutputSchema]) {
    for (const claim of rejected) for (const externalResearch of [null, evidence]) {
      const report = { ...valid(), overview: claim, ...(schema === FinalResearchOutputSchema ? { company: "Apple", ticker: "AAPL" } : {}) };
      assert.throws(() => validateNodeOutput(schema, report, "report", { externalResearch }), { code: "UNSUPPORTED_EVENT_STATUS_CLAIM" }, claim);
    }
    const operational = { ...valid(), overview: "The company purchased office supplies.", ...(schema === FinalResearchOutputSchema ? { company: "Apple", ticker: "AAPL" } : {}) };
    assert.equal(validateNodeOutput(schema, operational, "report").overview, operational.overview);
  }
});

test("10R-B final: event forms, fields and local hypothetical scope remain bounded", () => {
  const rejected = [
    "The closing of the merger may strengthen the business.",
    "The acquisition was completed and the company could expand.",
    "The company acquires TargetBeta and may grow.",
    "The regulator grants approval for the merger.",
    "A regulatory penalty was imposed on the company.",
    "The firm established a subsidiary last week.",
    "A subsidiary was launched yesterday.",
    "The launch of a new subsidiary may improve distribution.",
    "The company bought TargetBeta.",
    "The company purchased a subsidiary."
  ];
  for (const schema of [CombinedAnalysisSchema, FinalResearchOutputSchema]) for (const text of rejected) {
    const report = { ...valid(), industry: text, ...(schema === FinalResearchOutputSchema ? { company: "Apple", ticker: "AAPL" } : {}) };
    assert.throws(() => validateNodeOutput(schema, report, "report"), { code: "UNSUPPORTED_EVENT_STATUS_CLAIM" }, text);
  }
  for (const text of [
    "The company purchased office supplies.",
    "The firm bought raw materials for operations.",
    "The company could launch a new subsidiary.",
    "If the acquisition is completed, competition could increase.",
    "The potential completion of the acquisition could alter competition.",
    "The company has a durable business model and faces competition."
  ]) assert.doesNotThrow(() => validateNodeOutput(CombinedAnalysisSchema, { ...valid(), risks: [text] }, "analysis"), text);
});

test("10R-B final: nominal and corporate events fail correction and final assembly without extra generations", async () => {
  const nominal = { ...valid(), overview: "The completion of the acquisition of TargetBeta strengthens the business." };
  const launch = { ...valid(), industry: "The company launched a new subsidiary yesterday." };
  await withGroq([nominal, valid()], async calls => { assert.equal((await execute(null)).overview, "Durable business."); assert.equal(calls(), 2); });
  await withGroq([nominal, launch], async calls => { await assert.rejects(execute(null), { code: "UNSUPPORTED_EVENT_STATUS_CLAIM" }); assert.equal(calls(), 2); });
  const fixture = GLOBAL_COMPANY_FIXTURES.AAPL; const financialData = toLegacyFinancialData(fixture);
  const args = { company: fixture.companyName, ticker: fixture.providerSymbol, resolution: { status: "ACTIVE", verified: true, directoryVerified: true, providerVerified: true, canonicalName: fixture.companyName, ticker: fixture.providerSymbol, exchange: fixture.exchange }, financialData, financialMetrics: calculateFinancialMetrics(financialData), externalResearch: null };
  const original = workflow.invoke;
  try {
    workflow.invoke = async state => ({ ...state, ...launch });
    await withGroq([], async calls => { await assert.rejects(runInvestmentResearchWorkflow(args), { code: "UNSUPPORTED_EVENT_STATUS_CLAIM" }); assert.equal(calls(), 0); });
  } finally { workflow.invoke = original; }
});

test("unsupported governance assertions fail both production narrative boundaries", () => {
  const confirmed = { results: [{ title: "Example Industries auditor", announcementStatus: "CONFIRMED" }] };
  for (const claim of [
    "Promoters hold a majority stake.",
    "The company has no promoter pledging.",
    "The board is independent.",
    "The auditor issued a clean opinion.",
    "Related-party transactions were abusive.",
    "SEBI found disclosure lapses.",
    "The company committed misconduct.",
    "The company has strong corporate governance."
  ]) {
    assert.throws(() => validateNodeOutput(CombinedAnalysisSchema, bad(claim), "analysis", { externalResearch: confirmed }),
      { code: "UNSUPPORTED_EVENT_STATUS_CLAIM" }, claim);
    const final = { ...valid(), company: "Example Industries", ticker: "EXAMPLE.NS", financialData: {}, financialMetrics: {}, keyConcerns: [claim] };
    assert.throws(() => validateNodeOutput(FinalResearchOutputSchema, final, "final"), { code: "UNSUPPORTED_EVENT_STATUS_CLAIM" }, claim);
  }
  for (const overview of ["Governance information is unavailable.", "Disclosure quality warrants monitoring."]) {
    assert.equal(validateNodeOutput(CombinedAnalysisSchema, { ...valid(), overview }, "analysis").overview, overview);
  }
});

test("direct investment actions cannot be substituted for deterministic rating eligibility in narrative fields", () => {
  for (const claim of ["Investors should buy the shares.", "The stock is a strong buy.", "We recommend holding this stock.", "A sell recommendation is warranted."]) {
    assert.throws(() => validateNodeOutput(CombinedAnalysisSchema, bad(claim), "analysis"), { code: "UNSUPPORTED_FINANCIAL_CLAIM" }, claim);
    const final = { ...valid(), company: "Example", reasoning: claim };
    assert.throws(() => validateNodeOutput(FinalResearchOutputSchema, final, "final"), { code: "UNSUPPORTED_FINANCIAL_CLAIM" }, claim);
  }
  assert.equal(validateNodeOutput(CombinedAnalysisSchema, bad("Execution risks remain material."), "analysis").overview,
    "Execution risks remain material.");
});

test("implied rating stances are rejected across every narrative field", () => {
  const claims = [
    "The thesis balances durable competitive strengths against macro and regulatory uncertainties; limited quantitative detail restricts precise valuation, leading to a neutral stance.",
    "We maintain a neutral rating.", "A hold stance is warranted.",
    "Our investment stance is neutral.", "We remain neutral on the stock.",
    "The recommendation remains neutral.", "We adopt a buy stance.",
    "The investment stance is sell.", "A NEUTRAL investment stance is appropriate.",
    "A neutral-stance is appropriate.", "A ｎｅｕｔｒａｌ stance is warranted.",
    "Evidence is insufficient, but a neutral stance is warranted."
  ];
  for (const claim of claims) {
    for (const { path } of selectModelNarratives(valid()).fields) {
      const payload = valid();
      const keys = path.replace(/\[(\d+)\]/g, ".$1").split(".");
      let parent = payload;
      for (const key of keys.slice(0, -1)) parent = parent[key];
      parent[keys.at(-1)] = claim;
      assert.deepEqual(validateFinancialNarratives(payload), {
        valid: false, category: "UNSUPPORTED_INVESTMENT_ACTION", path
      }, `${path}: ${claim}`);
      assert.throws(() => validateNodeOutput(CombinedAnalysisSchema, payload, "analysis"),
        { code: "UNSUPPORTED_FINANCIAL_CLAIM" });
      assert.throws(() => validateNodeOutput(FinalResearchOutputSchema,
        { ...payload, company: "Example" }, "final"), { code: "UNSUPPORTED_FINANCIAL_CLAIM" });
    }
  }
});

test("rating evidence limits and qualitative scenarios remain valid", () => {
  for (const reasoning of [
    "The evidence is insufficient to establish a recommendation.",
    "No recommendation can be established.",
    "The report remains unrated because valuation evidence is incomplete.",
    "The thesis balances competitive strengths against macroeconomic risks.",
    "The bank may hold additional liquidity.",
    "A neutral monetary-policy stance could affect funding conditions.",
    "In a bullish scenario demand strengthens; in a bearish scenario demand weakens."
  ]) {
    const payload = { ...valid(), reasoning };
    assert.equal(validateNodeOutput(CombinedAnalysisSchema, payload, "analysis").reasoning, reasoning);
  }
});

test("implied rating uses the existing bounded correction and fails closed when repeated", async () => {
  const invalid = { ...valid(), reasoning: "Limited evidence leads to a neutral stance." };
  const corrected = { ...valid(), reasoning: "Evidence is insufficient to establish a recommendation." };
  await withGroq([invalid, corrected], async calls => {
    assert.equal((await execute()).reasoning, corrected.reasoning);
    assert.equal(calls(), 2);
  });
  await withGroq([invalid, invalid], async calls => {
    await assert.rejects(execute(), { code: "UNSUPPORTED_FINANCIAL_CLAIM" });
    assert.equal(calls(), 2);
  });
});

test("banking risk policy at the narrative and combined boundaries, including the 24 diagnostic cases", async () => {
  const bank = (await buildMeasurementFixtures()).find(f => f.id === "bank_partial_three_evidence");
  const options = { verifiedFacts: buildVerifiedFacts(bank.data, bank.metrics), externalResearch: bank.evidence };
  const cases = [
    [false, "The bank outperforms its peers."],
    [false, "It ranks first among competitors."],
    [false, "Returns exceed the industry average."],
    [false, "Profitability exceeds the sector median."],
    [false, "Its margins exceed those of other banks."],
    [false, "Rivals earn lower margins."],
    [true, "Competition may raise funding costs."],
    [true, "Competitors may intensify pricing pressure."],
    [true, "Peer evidence is unavailable."],
    [true, "Peer comparisons cannot be established."],
    [true, "Industry-wide liquidity stress may raise funding costs."],
    [false, "It does not outperform peers."],
    [true, "If peers cut fees, retention may suffer."],
    [false, "The bank competes against new entrants."],
    [true, "The bank competes in retail lending."],
    [false, "The bank competes  with other lenders."],
    [true, "PEER–GROUP results are unavailable."],
    [true, "The bank faces competitive pressure."],
    [true, "The industry benchmark is unavailable."],
    [true, "Outperformance relative to other lenders is unverified."],
    [false, "The bank has a higher profit margin than other lenders."],
    [false, "The bank competes with other lenders."],
    [false, "The bank may compete against other lenders."],
    [true, "Peer-to-peer lending may attract scrutiny."],
    [true, "Available data does not establish relative financial performance."],
    [false, "Peer data is unavailable, but the bank outperforms other lenders."],
    [false, "Although benchmarks are unavailable, the company is clearly superior."],
    [false, "The bank does not outperform its peers."],
    [false, "The company may have higher margins than its rivals."],
    [false, "The bank competes\twith Example Bank."],
    [false, "The issuer ranks first in its sector."],
    [false, "The bank is a leading lender."],
    [false, "Peer evidence is unavailable. Margins exceed those of other banks."],
    [true, "The issuer has higher costs than last year."],
    [false, "The issuer is financially stronger than competing institutions."],
    [false, "Pricing is better than industry standards."],
    [false, "The bank leads the market."],
    [false, "The firm may underperform."],
    [false, "The company is the market leader."],
    [false, "The company has superior financial strength."],
    [false, "The bank outperforms; other lenders lag."],
    [false, "The issuer trades at a premium to other companies."],
    [true, "ＰＥＥＲ‑ＴＯ‑ＰＥＥＲ lending may raise costs."],
    [true, "Competitors may increase customer acquisition costs."],
    [true, "Competition for deposits may raise funding costs."],
    [false, "Peer evidence is unavailable, yet profits exceed sector norms."],
    [false, "The bank has worse returns than similar institutions."],
    [false, "Financial strength is inferior to that of competing banks."],
    [false, "The firm holds a leading position."],
    [false, "Its relative valuation looks attractive."],
    [false, "Net margins beat the SECTOR—MEDIAN."],
    [false, "It COMPETES   \tAGAINST New Bank."],
    [false, "The bank competes\nwith New Bank."],
    [false, "Its profitability exceeds the sector; median by far."],
    [false, "It is stronger than other\nlenders."],
    [false, "Peer-to-peer lending is more profitable than competing institutions."],
    [false, "Peer comparisons cannot be established and yet the bank leads the market."],
    [false, "The bank may rank first in its market."],
    [false, "A rival earns higher returns."],
    [false, "Its margins exceed the industry’s benchmark."],
    [true, "Industry-wide pressures could increase funding costs."],
    [true, "Competitors could hurt customer retention."],
    [true, "Competition for funding may increase pricing pressure."],
    [true, "Comparative information is unavailable."],
    [true, "Relative financial performance cannot be established."],
    [true, "Competition could lead to lower margins."],
    [true, "Peer evidence is unavailable. Competition may intensify."],
    [false, "Market-leading AI GPU architecture and software ecosystem"]
  ];
  for (const [allowed, text] of cases) {
    const draft = valid();
    draft.risks.push(text);
    const result = validateFinancialNarratives(draft);
    const validate = () => validateNodeOutput(CombinedAnalysisSchema, draft, "analysis node", options);
    if (allowed) {
      assert.equal(result.valid, true, text);
      assert.deepEqual(validate(), draft);
    } else {
      assert.deepEqual(result, { valid: false, category: "UNSUPPORTED_PEER_CLAIM", path: "risks[2]" }, text);
      assert.throws(validate, { code: "UNSUPPORTED_FINANCIAL_CLAIM", statusCode: 502 }, text);
    }
  }
});

test("competition qualifications do not exempt financial facts, events, governance or other fields", () => {
  for (const [suffix, code] of [
    ["Revenue was $123.", "UNSUPPORTED_FINANCIAL_CLAIM"],
    ["Standalone working capital is limited.", "UNSUPPORTED_FINANCIAL_CLAIM"],
    ["The company completed the acquisition of TargetBeta.", "UNSUPPORTED_EVENT_STATUS_CLAIM"],
    ["The board has independent directors.", "UNSUPPORTED_EVENT_STATUS_CLAIM"]
  ]) {
    const draft = bad("Peer evidence is unavailable. " + suffix);
    assert.throws(() => validateNodeOutput(CombinedAnalysisSchema, draft, "analysis node",
      { verifiedFacts: [], externalResearch: proposed }), { code });
  }
  const draft = bad("Peer comparisons cannot be established.");
  draft.risks[1] = "Rivals earn lower margins. It ranks first. Revenue was $123.";
  const failures = [...iterateNarrativeRejections(draft, selectModelNarratives(draft).fields)];
  assert.deepEqual(failures.map(f => [f.category, f.path]), [
    ["UNSUPPORTED_PEER_CLAIM", "risks[1]"], ["UNSUPPORTED_PEER_CLAIM", "risks[1]"], ["FINANCIAL_NUMBER", "risks[1]"]
  ]);
  assert.throws(() => validateNodeOutput(CombinedAnalysisSchema, draft, "analysis node"), { code: "UNSUPPORTED_FINANCIAL_CLAIM" });
});

test("qualitative competition risk succeeds without correction and a prohibited comparison still gets one retry", async () => {
  const accepted = bad("Competitors may intensify pricing pressure.");
  for (const outputs of [[accepted], [bad("Rivals earn lower margins."), accepted]]) {
    await withGroq(outputs, async count => {
      assert.deepEqual(await execute(), accepted);
      assert.equal(count(), outputs.length);
    });
  }
});
