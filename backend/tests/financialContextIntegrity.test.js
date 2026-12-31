import test, { before } from "node:test";
import assert from "node:assert/strict";
import { env } from "../src/config/env.js";
import { runInvestmentResearchWorkflow } from "../src/langgraph/investmentResearchGraph.js";
import { CombinedAnalysisSchema, FinalResearchOutputSchema, validateNodeOutput } from "../src/schemas/researchSchemas.js";
import { resetGroqClient, setGroqClient, setGroqTpmLimiter } from "../src/services/groqService.js";
import { createGroqTpmLimiter } from "../src/services/groqTpmLimiter.js";
import { financialCorrectionCategory } from "../src/utils/diagnostics.js";
import { logger } from "../src/utils/logger.js";
import { buildMeasurementFixtures } from "./fixtures/promptMeasurementFixtures.js";
import { validateFinancialNarratives } from "../src/utils/financialNarrativeValidator.js";
import { buildVerifiedFacts, validateFinancialCandidates } from "../src/utils/researchIntegrity.js";

let bank, corporate, complete;
before(async () => {
  const fixtures = await buildMeasurementFixtures();
  const get = id => fixtures.find(f => f.id === id);
  bank = get("bank_partial_three_evidence");
  corporate = get("corporate_partial_three_evidence");
  complete = get("corporate_complete_no_evidence");
});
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

function check(f, text, expected = null, alias) {
  const data = report(f, text);
  const options = inputs(f);
  Object.assign(options.resolution, alias);
  options.verifiedFacts = buildVerifiedFacts(f.data, f.metrics);
  const result = validateFinancialNarratives(data, options);
  assert.equal(result.category, expected, text);
  for (const schema of [CombinedAnalysisSchema, FinalResearchOutputSchema]) {
    const payload = schema === CombinedAnalysisSchema ? data : { ...options, ...data };
    const validate = () => validateNodeOutput(schema, payload, "analysis", options);
    if (!expected) assert.doesNotThrow(validate, text);
    else assert.throws(validate, error => error.code === "UNSUPPORTED_FINANCIAL_CLAIM" &&
      error.statusCode === 502 && financialCorrectionCategory(error) === expected &&
      !JSON.stringify(error).includes(text), text);
  }
}

const basis = "UNSUPPORTED_STATEMENT_BASIS";
const definition = "UNSUPPORTED_BANKING_DEFINITION";
const identity = "ISSUER_IDENTITY_MISMATCH";

test("statement claims need positive provenance, including universal and shared claims", () => {
  for (const text of ["All supplied statements are consolidated.", "The supplied annual income statement is consolidated.",
    "The supplied income statement and balance sheet share a common basis.", "Current revenue is consolidated."]) {
    check(complete, text);
    check(bank, text, basis);
  }
  check(corporate, "The reporting basis is standalone.", basis);
  check(complete, "The same annual income statement is standalone.", basis);
  check(bank, "Net interest income is standalone.", basis);
  check(bank, "Reporting basis is not established, but the balance sheet is standalone.", basis);
  check(bank, "Consolidated evidence would improve comparability. Standalone and consolidated statements may differ.");
  check(bank, "The supplied information does not establish a common basis.");
});

// Synthetic provenance variants for matcher tests, not new provider observations.
function standalone(row, year) {
  const copy = structuredClone(row);
  for (const part of [copy, copy.balanceSheet, copy.incomeStatement, copy.cashFlowStatement].filter(Boolean)) {
    part.fiscalDate = year + "-03-31";
    part.financialYear = year;
    part.consolidated = false;
    part.reportingPeriodStart = (year - 1) + "-04-01";
    part.reportingPeriodEnd = part.fiscalDate;
  }
  copy.reportingBasis = "STANDALONE";
  return copy;
}

test("independent annual balance sheets cannot lend basis to a current paired observation", () => {
  const f = structuredClone(complete);
  const rows = f.data.financials.balanceSheetAnnualPeriods;
  rows[0] = standalone(rows[0], 2025);
  check(f, "The annual balance sheet is standalone.");
  check(f, "The annual balance sheet is consolidated.", basis);
  check(f, "The current balance sheet is consolidated.");
  check(f, "The current balance sheet is standalone.", basis);
  check(f, "Income and balance sheet observations share a basis.", basis);
  check(f, "Every supplied statement is consolidated.", basis);
});

test("period-qualified claims require unique annual evidence and a matching year", () => {
  const f = structuredClone(complete);
  const rows = f.data.financials.annualPeriods;
  rows.push(standalone(rows[0], 2025));
  check(f, "The income statement is standalone for FY 2025.");
  check(f, "The income statement is consolidated for FY 2025.", basis);
  check(f, "The income statement is consolidated for FY 2024.", basis);
  check(f, "The income statement is consolidated.", basis);
  check(f, "The current income statement is consolidated.");
  rows.push(structuredClone(rows[0]));
  check(f, "The income statement is consolidated for FY 2026.", basis);
});

test("incompatible pairs, unusable flows and absent observations cannot prove basis", () => {
  const f = structuredClone(complete);
  const row = f.data.financials.annualPeriods[0];
  row.cashFlowStatement.usable = false;
  check(f, "Operating cash flow is consolidated.", basis);
  for (const value of [0, -1, null]) {
    row.revenue = value;
    check(f, "Annual revenue is consolidated.", value === null ? basis : null);
  }
  row.balanceSheet.consolidated = false;
  check(f, "The current income statement and balance sheet share the same basis.", basis);
  row.alignmentVerificationStatus = "INCOMPATIBLE";
  check(f, "The current balance sheet is consolidated.", basis);
});

test("synthetic annual working-capital facts cannot authorize ambiguous basis", () => {
  const fact = { field: "workingCapital", factType: "currency", canonicalValue: 12,
    fiscalDate: "2026-03-31", periodType: "Annual", reportingBasis: "CONSOLIDATED" };
  const validate = facts => validateFinancialCandidates("Working capital is consolidated for FY 2026.", facts);
  assert.equal(validate([fact]).valid, true);
  for (const facts of [[fact, { ...fact, reportingBasis: "STANDALONE" }], [fact, fact],
    [{ ...fact, canonicalValue: NaN }], [{ ...fact, fiscalDate: "2026-02-30" }]]) {
    assert.equal(validate(facts).unsupported[0].reason, "unsupported_reporting_basis_claim");
  }
});

test("bank definitions distinguish fields, composition, denominator and applicability", () => {
  assert.ok(bank.data.financials.nonInterestExpenseBank < 0);
  for (const text of ["Net interest income equals total interest income.", "Net interest income is net profit.",
    "Non-interest income equals non-interest expense.", "Banking operating income excludes non-interest income.",
    "Banking operating income equals interest income plus non-interest income.",
    "Banking operating income = net interest income - non-interest income.",
    "Banking operating income is net interest income minus non-interest income.",
    "The denominator of non-interest income share is interest income.",
    "Net interest income share uses net income as its denominator.",
    "NII share is non-interest income divided by banking operating income.",
    "The current ratio is applicable to banks.", "Working capital applies to this bank."]) check(bank, text, definition);
  const f = structuredClone(bank);
  f.data.financials.nonInterestExpenseBank = null;
  check(f, "Non-interest income equals non-interest expense.", definition);
});

test("bank definitions retain legitimate formulas, scenarios and distinct operating terms", () => {
  for (const text of ["Banking operating income is the sum of net interest income and non-interest income.",
    "Banking operating income equals non-interest income plus net interest income.",
    "Net interest income share is net interest income divided by banking operating income.",
    "The denominator of non-interest income share is banking operating income.",
    "The banking current ratio is not applicable.", "Interest income could rise if lending expands.",
    "Funding costs may pressure profitability.", "Operating income may differ from banking operating income."]) check(bank, text);
});

test("provider-bound issuer assignment is distinct from other entities and abbreviations", () => {
  for (const text of ["The company is Reliance Industries.", "The supplied financial data belongs to Reliance Industries.",
    "The researched issuer is Reliance Industries Limited.", "The ticker is RELIANCE.NS.",
    "The issuer's ticker is HDFCBANK.BO.", "The NSE ticker is RELIANCE."]) check(bank, text, identity);
  for (const text of ["The researched issuer is HDFC Bank.", "The company is HDFC Bank Limited.",
    "The ticker is HDFCBANK.NS.", "The NSE ticker is HDFCBANK.", "The ticker is unknown.",
    "The company is HDFC.", "The company is a private bank.", "Reliance Industries is mentioned in external research.",
    "The parent company is Example Bank.", "A subsidiary of Example Bank could enter this market."]) check(bank, text);
  check(complete, "The supplied financial observations belong to HDFC Bank.", identity);
});

test("synthetic directory alias requires a verified resolution for this listing", () => {
  const alias = { matchType: "verified-alias", matchKey: "example bank" };
  const text = "The company is Example Bank.";
  check(bank, text, null, alias);
  check(bank, text, identity, { ...alias, ticker: "OTHER.NS" });
  check(bank, text, identity, { ...alias, verified: false });
});

for (const [category, claim] of [
  [basis, "The annual income statement is consolidated."],
  [definition, "Net interest income is net profit."],
  [identity, "The ticker is RELIANCE.NS."]
]) {
  for (const outcome of ["valid", "invalid", "capacity"]) {
    test(category + " workflow — " + outcome, async t => {
      const f = bank;
      const initial = report(f, claim);
      const disclaimer = "The supplied information does not establish a common basis.";
      const corrected = report(f, disclaimer);
      if (outcome === "invalid") corrected.keyConcerns.push(claim);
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
      const failures = logs.mock.calls.map(call => call.arguments[1]).filter(entry => entry?.validationCategory === category);
      assert.deepEqual(failures.map(entry => entry.fieldPath), outcome === "invalid"
        ? ["overview", "keyConcerns[1]"] : ["overview"]);
      assert.ok(!JSON.stringify(failures).includes(initial.overview));
    });
  }
}
