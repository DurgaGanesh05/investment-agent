import test, { before } from "node:test";
import assert from "node:assert/strict";
import { env } from "../src/config/env.js";
import { runInvestmentResearchWorkflow } from "../src/langgraph/investmentResearchGraph.js";
import { CombinedAnalysisSchema, FinalResearchOutputSchema, validateNodeOutput } from "../src/schemas/researchSchemas.js";
import { resetGroqClient, setGroqClient, setGroqTpmLimiter } from "../src/services/groqService.js";
import { createGroqTpmLimiter } from "../src/services/groqTpmLimiter.js";
import { financialCorrectionCategory } from "../src/utils/diagnostics.js";
import { logger } from "../src/utils/logger.js";
import { buildVerifiedFacts, validateFinancialCandidates as match } from "../src/utils/researchIntegrity.js";
import { buildMeasurementFixtures } from "./fixtures/promptMeasurementFixtures.js";

// Matcher inputs only. The production builder does not emit retired growth metrics.
const annual = (field, canonicalValue, options = {}) => ({
  field, canonicalValue, factType: "ratio", fiscalDate: "2026-03-31", periodType: "Annual", ...options
});
const unsupported = (text, facts = []) => {
  const result = match(text, facts);
  assert.equal(result.valid, false, text);
  assert.equal(result.unsupported[0].reason, "unsupported_historical_direction", text);
};

test("signed, zero and missing levels never prove historical movement", () => {
  for (const [measure, field] of [["Net income", "netIncome"], ["Revenue", "revenue"],
    ["EPS", "eps"], ["Cash", "cashAndEquivalents"], ["Liabilities", "totalLiabilities"]]) {
    for (const value of [1, -1, 0, null]) {
      const raw = annual(field, value, { factType: field === "eps" ? "perShare" : "currency" });
      for (const verb of ["improved", "deteriorated", "increased", "decreased"]) {
        unsupported(measure + " " + verb + " in 2026.", [raw]);
      }
    }
  }
});

test("all supported movement subjects use the correct derived field and direction", () => {
  for (const [measure, field, evaluative] of [
    ["Revenue", "revenueGrowth", true], ["Net income", "netIncomeGrowth", true],
    ["EPS", "epsGrowth", true], ["Cash", "cashGrowth", false],
    ["Liabilities", "liabilityGrowth", false], ["Net profit margin", "netProfitMarginChange", true],
    ["Return on assets", "returnOnAssetsChange", true], ["Liability-to-asset ratio", "liabilityToAssetRatioChange", false],
    ["Cash-to-liability ratio", "cashToLiabilityRatioChange", false]
  ]) {
    for (const [verb, sign] of Object.entries({
      increased: 1, decreased: -1, grew: 1, declined: -1, rose: 1, fell: -1, improved: 1, deteriorated: -1
    })) {
      const text = measure + " " + verb + " in 2026.";
      const fact = annual(field, sign * 0.1);
      if (!evaluative && ["improved", "deteriorated"].includes(verb)) unsupported(text, [fact]);
      else {
        const result = match(text, [fact]);
        assert.equal(result.valid, true, text);
        assert.deepEqual(result.supported[0].matchedFact, fact, text);
      }
      unsupported(text, [annual(field, -fact.canonicalValue)]);
      unsupported(text, [annual(field, 0)]);
    }
  }
});

test("annual wording requires movement evidence even with a positive raw level", () => {
  for (const period of ["2026", "in 2026", "fiscal 2026", "in fiscal 2026", "in fiscal year 2026",
    "in financial year 2026", "in FY 2026", "in FY2026"]) {
    const text = "Net income improved " + period + ".";
    const level = annual("netIncome", 10, { factType: "currency" });
    unsupported(text, [level]);
    const valid = match(text, [level, annual("netIncomeGrowth", 0.2)]);
    assert.equal(valid.valid, true, text);
    assert.equal(valid.supported[0].matchedFact.field, "netIncomeGrowth");
  }
});

test("movement must be unique, finite, annual and compatible with the claimed period and basis", () => {
  const text = "Net income increased in 2026.";
  const good = annual("netIncomeGrowth", 0.1);
  unsupported(text);
  for (const canonicalValue of [null, undefined, NaN, Infinity, -Infinity, "0.1"]) {
    unsupported(text, [{ ...good, canonicalValue }]);
  }
  for (const override of [{ field: "revenueGrowth" }, { factType: "currency" }, { periodType: "Quarterly" },
    { fiscalDate: "2025-03-31" }, { fiscalDate: "2026-02-30" }, { fiscalDate: null }]) {
    unsupported(text, [{ ...good, ...override }]);
  }
  unsupported(text, [good, good]);
  unsupported(text, [good, { ...good, fiscalDate: "2026-12-31" }]);
  unsupported("Net income increased in 2026 and 2025.", [good]);
  unsupported("Net income increased in 2026 Q1.", [good]);
  unsupported("Net income increased in 2026-12-31.", [good]);
  for (const reportingBasis of ["UNKNOWN", "STANDALONE", undefined]) {
    unsupported("Consolidated net income increased in 2026.", [{ ...good, reportingBasis }]);
  }
  assert.ok(match("Consolidated net income increased in 2026.", [{ ...good, reportingBasis: "CONSOLIDATED" }]).valid);
});

const disclaimer = "The data do not establish whether revenue increased in 2026.";
test("only a complete evidence disclaimer is exempt and surrounding claims remain checked", () => {
  assert.equal(match(disclaimer, []).totalCandidates, 0);
  for (const text of [disclaimer + " EPS declined in 2026.", disclaimer.replace(".", ", but EPS declined in 2026."),
    'The report says "Revenue increased in 2026."', "It is uncertain whether revenue increased in 2026.",
    "If revenue increased in 2026, costs could rise.", "It is not true that revenue increased in 2026."]) {
    unsupported(text);
  }
  const result = match(disclaimer + " EPS declined in 2026.", []);
  assert.equal(result.unsupported[0].candidate.rawText, "EPS declined in 2026");
  unsupported(JSON.stringify(["Demand is uncertain.\nRevenue rose in 2026."]));
});

test("separate periods, measures and scenarios do not inherit each other's direction", () => {
  const facts = [annual("revenueGrowth", 0.2), annual("netIncomeGrowth", -0.1),
    annual("revenueGrowth", -0.1, { fiscalDate: "2025-03-31" })];
  const result = match("Revenue rose in 2026. Net income fell in 2026. Revenue declined in 2025.", facts);
  assert.ok(result.valid);
  assert.equal(result.supported.length, 3);
  unsupported("EPS fell in 2026.", facts);
  unsupported("Liabilities rose in 2026.", [annual("liabilityGrowth", 0.1, { fiscalDate: "2025-12-31" }), ...facts]);
});

let fixtures;
before(async () => { fixtures = await buildMeasurementFixtures(); });
const fixture = id => fixtures.find(f => f.id === id);
const report = (f, overview) => ({
  overview, industry: f.data.company.industry, strengths: ["Scale"], risks: ["Competition"],
  fundamentalAssessment: { businessQuality: "Durable", competitiveAdvantage: "Scale", financialHealth: "Evidence is limited." },
  keyCatalysts: ["Demand"], keyConcerns: ["Costs"], investmentThesis: "Balanced",
  bullCase: "Demand may improve if prices fall.", bearCase: "Demand could weaken if prices rise.",
  recommendation: "Hold", confidence: 0, reasoning: "Balanced risks"
});
const inputs = f => {
  const ticker = f.data.company.ticker;
  return { company: f.company, ticker, financialData: f.data, financialMetrics: f.metrics, externalResearch: f.evidence,
    resolution: { status: "ACTIVE", verified: true, directoryVerified: true, providerVerified: true,
      canonicalName: f.company, ticker, exchange: f.data.company.exchange } };
};

for (const id of ["bank_partial_three_evidence", "corporate_partial_three_evidence",
  "corporate_complete_no_evidence", "corporate_five_year_history"]) {
  test(id + " cannot substitute financial levels at either report boundary", () => {
    const f = fixture(id);
    const verifiedFacts = buildVerifiedFacts(f.data, f.metrics);
    assert.equal(verifiedFacts.some(fact => /(?:Growth|Change)$/.test(fact.field)), false);
    if (id.startsWith("bank")) assert.equal(f.data.financials.annualPeriods.length, 1);
    const options = { verifiedFacts, externalResearch: f.evidence };
    for (const schema of [CombinedAnalysisSchema, FinalResearchOutputSchema]) {
      const check = r => validateNodeOutput(schema, schema === CombinedAnalysisSchema ? r : { ...inputs(f), ...r }, "analysis", options);
      for (const subject of ["Revenue", "Net income", "EPS", "Liabilities"]) {
        const text = subject + " improved in 2026.";
        unsupported(text, verifiedFacts);
        assert.throws(() => check(report(f, text)), error =>
          error.code === "UNSUPPORTED_FINANCIAL_CLAIM" && financialCorrectionCategory(error) === "VERIFIED_FACT_MISMATCH");
      }
      const safe = report(f, disclaimer);
      safe.reasoning = id.startsWith("bank") ? "Interest income may rise while net interest income could fall."
        : "Revenue may rise while profit could decline.";
      check(safe);
      safe.risks.push("Net income decreased in fiscal year 2026.");
      assert.throws(() => check(safe), { code: "UNSUPPORTED_FINANCIAL_CLAIM" });
    }
  });
}

for (const outcome of ["valid", "invalid", "capacity"]) {
  test("historical direction workflow correction — " + outcome, async t => {
    const f = fixture("bank_partial_three_evidence");
    const initial = report(f, "Net income improved in 2026.");
    const corrected = report(f, disclaimer);
    if (outcome === "invalid") corrected.keyConcerns.push("EPS decreased in financial year 2026.");
    const requests = [];
    const limiter = createGroqTpmLimiter({ now: () => 0 });
    const oldKey = env.groqApiKey;
    t.after(() => { resetGroqClient(); env.groqApiKey = oldKey; });
    env.groqApiKey = "offline-only";
    const logs = t.mock.method(logger, "info", () => {});
    setGroqTpmLimiter(limiter);
    const firstUsage = outcome === "capacity" ? 4000 : 2000;
    setGroqClient({ chat: { completions: { create: async body => {
      requests.push(body);
      return { choices: [{ message: { content: JSON.stringify(requests.length === 1 ? initial : corrected) } }],
        usage: { total_tokens: requests.length === 1 ? firstUsage : 500 } };
    } } } });
    const pending = runInvestmentResearchWorkflow(inputs(f));
    if (outcome === "valid") {
      const result = await pending;
      assert.equal(result.overview, disclaimer);
      assert.deepEqual(result.financialData, f.data);
    } else if (outcome === "invalid") {
      await assert.rejects(pending, { code: "UNSUPPORTED_FINANCIAL_CLAIM", statusCode: 502 });
    } else {
      await assert.rejects(pending, { code: "GROQ_TPM_CAPACITY_EXCEEDED", statusCode: 429, capacityPhase: "validation_correction" });
    }
    assert.equal(requests.length, outcome === "capacity" ? 1 : 2);
    assert.equal(limiter.getState().usedTokens, outcome === "capacity" ? firstUsage : firstUsage + 500);
    if (requests[1]) {
      const prompt = requests[1].messages.at(-1).content;
      assert.match(prompt, /Use only verified facts within their periods and reporting basis/);
      assert.ok(!prompt.includes(initial.overview));
    }
    const failures = logs.mock.calls.map(call => call.arguments[1]).filter(entry => entry?.rejectionReason === "unsupported_historical_direction");
    assert.deepEqual(failures.map(entry => entry.fieldPath), outcome === "invalid" ? ["overview", "keyConcerns[1]"] : ["overview"]);
    assert.ok(!JSON.stringify(failures).includes(initial.overview));
  });
}
