import test, { before } from "node:test";
import assert from "node:assert/strict";
import { env } from "../src/config/env.js";
import { runInvestmentResearchWorkflow, validateWorkflowInputs } from "../src/langgraph/investmentResearchGraph.js";
import { IncomeStatementSchema } from "../src/schemas/normalizedFinancialSchemas.js";
import { parseFiniteNumber } from "../src/services/financial/financialNormalizationService.js";
import { CombinedAnalysisSchema, FinalResearchOutputSchema, prepareInitialNodeOutput, validateNodeOutput } from "../src/schemas/researchSchemas.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";
import { resetGroqClient, setGroqClient, setGroqTpmLimiter } from "../src/services/groqService.js";
import { createGroqTpmLimiter } from "../src/services/groqTpmLimiter.js";
import { financialCorrectionCategory } from "../src/utils/diagnostics.js";
import { logger } from "../src/utils/logger.js";
import { buildMeasurementFixtures } from "./fixtures/promptMeasurementFixtures.js";
import { validateFinancialNarratives } from "../src/utils/financialNarrativeValidator.js";
import { buildVerifiedFacts } from "../src/utils/researchIntegrity.js";

const category = "UNSUPPORTED_FINANCIAL_AVAILABILITY";
const bankClaim = "The supplied bank data includes a current ratio.";
const incomeClaim = "No bank operating income is available in the supplied metrics.";
const flowClaim = "The supplied annual data includes operating cash flow.";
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

function check(f, text, expected) {
  const data = report(f, text);
  const options = inputs(f);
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
const reject = (f, text) => check(f, text, category);
const allow = (f, text) => check(f, text, null);

test("bank applicability and available operating income use actual computed metrics", () => {
  assert.ok(Number.isFinite(bank.metrics.current.bankingOperatingIncome));
  reject(bank, bankClaim);
  reject(bank, incomeClaim);
  for (const name of ["working capital", "current ratio", "net profit margin", "gross profit margin",
    "operating profit margin", "debt-to-equity ratio"]) {
    reject(bank, "The supplied bank data includes " + name + ".");
    allow(bank, name + " is unavailable in the supplied data.");
  }
  allow(bank, "Banking operating income is available in the supplied metrics.");
  reject(bank, "The supplied metrics exclude banking operating income.");
});

test("missing supplied evidence cannot establish zero or absence of operating activity", () => {
  reject(corporate, flowClaim);
  reject(corporate, "The supplied data includes cash and equivalents.");
  allow(corporate, "Operating cash flow is unavailable in the supplied data.");
  allow(corporate, "The supplied data contains no cash and equivalents.");
  check(corporate, "Operating cash flow is zero.", "FINANCIAL_NUMBER");
  reject(corporate, "The company generates no operating cash flow.");
  reject(corporate, "The supplied data contains no revenue.");
  reject(corporate, "Net income is missing from the supplied data.");
  reject(corporate, "The supplied annual data excludes gross profit.");
  allow(corporate, "The supplied data contains net profit.");
});

test("raw income and expenses have distinct subjects and negative signs are preserved", () => {
  const f = structuredClone(bank);
  assert.ok(f.data.financials.nonInterestExpenseBank < 0);
  reject(f, "Non-interest expense is unavailable.");
  for (const row of [f.data.financials, ...f.data.financials.annualPeriods]) row.interestIncomeBank = null;
  allow(f, "Interest income is missing.");
  reject(f, "Net interest income is missing.");
  reject(f, "Non-interest income is missing.");
  reject(f, "Net income is unavailable.");
  reject(f, "Operating income is available in the supplied data.");
  allow(f, "Bank operating income is available.");
});

test("normalized zero and negative cash flows remain present, unusable cash flows stay excluded", () => {
  const f = structuredClone(corporate);
  const [latest, older] = f.data.financials.annualPeriods;
  for (const period of [latest, older]) {
    period.cashFlowStatement = { usable: true, periodType: "Annual", fiscalDate: period.fiscalDate };
    period.fieldMetadata.operatingCashFlow = { ...period.fieldMetadata.netIncome };
  }
  latest.operatingCashFlow = 0;
  older.operatingCashFlow = -50;
  assert.ok(buildVerifiedFacts(f.data, f.metrics).some(x => x.field === "operatingCashFlow" && x.canonicalValue === 0));
  reject(f, "Operating cash flow is missing for fiscal year 2026.");
  reject(f, "Operating cash flow is missing for fiscal year 2025.");
  allow(f, "The supplied annual data includes verified operating cash flow.");
  reject(f, "The supplied data includes free cash flow.");
  reject(f, "Cash and equivalents are available.");
  latest.cashFlowStatement.usable = false;
  reject(f, "The supplied annual data includes operating cash flow for fiscal year 2026.");
  allow(f, "Operating cash flow is unavailable for fiscal year 2026.");
  allow(f, flowClaim);
  allow(f, "The supplied current data contains no operating cash flow.");
  delete older.cashFlowStatement;
  reject(f, flowClaim);
});

test("current and independent annual balance inventories never substitute for each other", () => {
  const f = structuredClone(corporate);
  const fin = f.data.financials;
  fin.balanceSheetAnnualPeriods = [];
  reject(f, "The supplied annual data contains total assets.");
  allow(f, "The supplied current data includes total assets.");
  const row = structuredClone(corporate.data.financials.balanceSheetAnnualPeriods[0]);
  row.fiscalDate = row.balanceSheet.fiscalDate = "2024-03-31";
  row.cashAndEquivalents = 0;
  row.totalCurrentLiabilities = null;
  row.totalCurrentAssets = null;
  row.totalDebt = null;
  fin.balanceSheetAnnualPeriods.push(row);
  allow(f, "The supplied annual data includes cash and equivalents for FY 2024.");
  reject(f, "The supplied current data contains cash and equivalents.");
  reject(f, "The supplied annual data includes cash and equivalents for FY 2026.");
  reject(f, "The supplied annual data includes revenue for FY 2024.");
  allow(f, "The supplied annual data includes revenue for FY 2026.");
  for (const field of ["current liabilities", "current assets", "total debt"]) reject(f, "The supplied annual data includes " + field + ".");
  for (const field of ["total liabilities", "total assets"]) reject(f, "The supplied annual data excludes " + field + ".");
});

test("a present value can lack verified scale or an eligible derived metric", () => {
  assert.equal(complete.data.financials.fieldMetadata.operatingCashFlow.scaleVerification, "UNVERIFIED");
  assert.ok(Number.isFinite(complete.data.financials.operatingCashFlow));
  allow(complete, flowClaim);
  reject(complete, "The supplied annual data includes verified operating cash flow.");
  reject(complete, "The supplied data contains no operating cash flow.");
  assert.equal(complete.metrics.current.netProfitMargin, null);
  reject(complete, "The supplied metrics include net profit margin.");
  allow(complete, "Net profit margin is unavailable.");
  reject(corporate, "Net profit margin is missing.");
  const f = structuredClone(corporate);
  f.data.financials.netIncome = f.data.financials.annualPeriods[0].netIncome = 0;
  f.metrics = calculateFinancialMetrics(f.data);
  assert.equal(f.metrics.current.netProfitMargin, 0);
  reject(f, "The supplied current metrics lack net profit margin.");
  reject(f, "The supplied annual metrics lack net profit margin.");
});

test("qualifications, hypotheses and separate assertions preserve independent checks", () => {
  for (const text of ["Improved cash generation could support liquidity.",
    "Additional cash-flow information would improve the assessment.",
    "The supplied data does not establish current cash generation.",
    "Historical cash-flow information is incomplete.", "The banking current ratio is not applicable.",
    "Earnings could improve if funding costs decline.", "If operating cash flow is available, check its basis.",
    "Operating cash flow may be unavailable.", "Revenue is unavailable for this calculation."]) allow(bank, text);
  reject(corporate, "Additional data could help, but the supplied data includes operating cash flow.");
  reject(corporate, "Historical information is incomplete and operating cash flow is available.");
  allow(corporate, "If data are incomplete, revenue is unavailable.");
  reject(corporate, "Historical cash flow is incomplete; THE  SUPPLIED data includes OPERATING CASH–FLOW.");
  reject(corporate, "The supplied data includes ＯＰＥＲＡＴＩＮＧ cash flow.");
  const r = report(bank, "The banking current ratio is not applicable.");
  r.fundamentalAssessment.financialHealth = bankClaim;
  assert.deepEqual(validateFinancialNarratives(r, inputs(bank)), { valid: false, category, path: "fundamentalAssessment.financialHealth" });
  r.risks.push(incomeClaim);
  const options = { ...inputs(bank), verifiedFacts: buildVerifiedFacts(bank.data, bank.metrics) };
  const { repairPlan } = prepareInitialNodeOutput(CombinedAnalysisSchema, r, "analysis", options);
  assert.equal(repairPlan.rejectionCount, 2);
  assert.deepEqual(repairPlan.targets.map(target => target.narrativeCategories), [[category], [category]]);
});

test("unknown context does not turn absence of a verified matcher fact into missing data", () => {
  const r = report(corporate, "Revenue is missing.");
  assert.ok(validateFinancialNarratives(r, { verifiedFacts: [] }).valid);
  assert.equal(validateFinancialNarratives(r, { ...inputs(corporate), verifiedFacts: [] }).category, category);
  const f = structuredClone(corporate);
  f.data.financials.annualPeriods[0].revenue = NaN;
  assert.equal(parseFiniteNumber(NaN), null);
  assert.equal(IncomeStatementSchema.shape.revenue.safeParse(NaN).success, false);
  f.metrics = calculateFinancialMetrics(f.data);
  // Malformed values must fail before generation even with matching recalculated metrics.
  assert.throws(() => validateWorkflowInputs(inputs(f)), { code: "FINANCIAL_DATA_INCOMPLETE" });
  reject(f, "The supplied annual data includes revenue for fiscal year 2026.");
  reject(f, "Revenue is missing for fiscal year 2026.");
  allow(f, "Revenue is available for fiscal year 2025.");
  allow(f, "The data do not establish whether revenue is available.");
  allow(f, "If revenue is available, further assessment may help.");
});

function indeterminate(f, subject) {
  reject(f, "The supplied data includes " + subject + ".");
  reject(f, "The supplied data excludes " + subject + ".");
}

test("malformed, conflicting and missing evidence cannot establish either polarity", () => {
  for (const value of [Infinity, -Infinity, "100", undefined]) {
    const f = structuredClone(corporate);
    f.data.financials.revenue = value;
    indeterminate(f, "current revenue");
  }
  const f = structuredClone(corporate);
  f.data.financials.annualPeriods[0].alignmentVerificationStatus = "INCOMPATIBLE";
  indeterminate(f, "annual revenue for FY 2026");
  indeterminate(f, "current revenue");
  f.data.financials.annualPeriods.push(structuredClone(f.data.financials.annualPeriods[0]));
  indeterminate(f, "current revenue");
  indeterminate(f, "annual revenue for FY 2026");
  allow(f, "Operating cash flow may be unavailable.");
});

test("current field metadata cannot be borrowed from an annual or independent balance row", () => {
  const f = structuredClone(corporate);
  const s = f.data.financials;
  s.fieldMetadata = structuredClone(s.fieldMetadata);
  delete s.fieldMetadata.revenue;
  indeterminate(f, "verified current revenue");
  allow(f, "The supplied annual data includes verified revenue for FY 2026.");
  allow(f, "The supplied current data includes revenue.");
  allow(f, "The supplied current data includes current revenue.");
  reject(f, "The supplied current data includes historical revenue.");
  s.fieldMetadata.totalAssets.scaleVerification = "invalid";
  indeterminate(f, "verified current total assets");
  allow(f, "The supplied annual data includes verified total assets for FY 2026.");
  s.annualPeriods[1].alignmentVerificationStatus = "INCOMPATIBLE";
  s.annualPeriods.reverse();
  allow(f, "The supplied current data includes total assets.");
});

test("current operating cash flow uses only the selected snapshot's statement decision", () => {
  const f = structuredClone(complete);
  const s = f.data.financials;
  const selected = s.annualPeriods[0];
  const other = structuredClone(selected);
  other.fiscalDate = other.cashFlowStatement.fiscalDate = "2025-03-31";
  other.cashFlowStatement.usable = false;
  s.annualPeriods.unshift(other);
  allow(f, "The supplied current data includes usable operating cash flow.");
  reject(f, "The supplied current data excludes usable operating cash flow.");
  reject(f, "The supplied current data includes verified operating cash flow.");
  allow(f, "The supplied current data excludes verified operating cash flow.");
  reject(f, "The supplied annual data includes usable operating cash flow for FY 2025.");
  selected.cashFlowStatement.fiscalDate = other.fiscalDate;
  indeterminate(f, "usable current operating cash flow");
  selected.cashFlowStatement.fiscalDate = selected.fiscalDate;
  f.data.periods.fiscalDate = "2024-03-31";
  indeterminate(f, "current operating cash flow");
  f.data.periods.fiscalDate = selected.fiscalDate;
  s.annualPeriods = [];
  indeterminate(f, "current operating cash flow");
  indeterminate(f, "usable current operating cash flow");
});

test("a verified unit cannot substitute for statement usability or imply a calculation", () => {
  const f = structuredClone(corporate);
  allow(f, "The supplied current data includes verified revenue.");
  indeterminate(f, "usable current revenue");
  const row = f.data.financials.annualPeriods[0];
  for (const value of [0, -10]) {
    row.operatingCashFlow = value;
    row.fieldMetadata.operatingCashFlow = { ...row.fieldMetadata.netIncome };
    row.cashFlowStatement = { fiscalDate: row.fiscalDate, usable: false };
    reject(f, "The supplied annual data includes usable operating cash flow for FY 2026.");
    row.cashFlowStatement.usable = true;
    allow(f, "The supplied annual data includes usable operating cash flow for FY 2026.");
    allow(f, "The supplied annual data includes verified operating cash flow for FY 2026.");
  }
});

test("derived metrics use the calculator for usability and exact period facts for verification", () => {
  allow(bank, "The supplied metrics include usable banking operating income.");
  allow(bank, "The supplied metrics include verified banking operating income for FY 2026.");
  reject(bank, "The supplied metrics include usable current ratio.");
  reject(bank, "The supplied metrics include verified working capital.");
  const f = structuredClone(corporate);
  f.data.financials.netIncome = f.data.financials.annualPeriods[0].netIncome = 0;
  f.metrics = calculateFinancialMetrics(f.data);
  assert.equal(f.metrics.current.netProfitMargin, 0);
  allow(f, "The supplied current metrics include verified net profit margin.");
  reject(f, "The supplied current metrics lack usable net profit margin.");
  const facts = buildVerifiedFacts(f.data, f.metrics);
  const current = facts.find(x => x.field === "netProfitMargin" && !x.fiscalDate);
  for (const verifiedFacts of [[], facts.filter(x => x.fiscalDate), [current, current], [{ ...current, canonicalValue: 1 }]]) {
    for (const verb of ["include", "exclude"]) {
      const r = report(f, "The supplied current metrics " + verb + " verified net profit margin.");
      assert.equal(validateFinancialNarratives(r, { ...inputs(f), verifiedFacts }).category, category);
    }
  }
});

for (const outcome of ["valid", "invalid", "capacity", "corporate", "indeterminate"]) {
  test("availability workflow correction — " + outcome, async t => {
    const f = outcome === "indeterminate" ? structuredClone(corporate) : outcome === "corporate" ? corporate : bank;
    if (outcome === "indeterminate") {
      // Valid partial input with indeterminate verification, rather than malformed input.
      delete f.data.financials.annualPeriods[0].fieldMetadata.revenue;
      f.metrics = calculateFinancialMetrics(f.data);
    }
    const initial = report(f, outcome === "indeterminate" ? "Verified revenue is available for FY 2026." : f === bank ? bankClaim : flowClaim);
    const disclaimer = f === bank ? "The banking current ratio is not applicable." : "Operating cash flow is unavailable.";
    const corrected = report(f, disclaimer);
    if (outcome === "invalid") corrected.keyConcerns.push(incomeClaim);
    if (outcome === "indeterminate") corrected.keyConcerns.push("Verified revenue is unavailable for FY 2026.");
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
    if (outcome === "valid" || outcome === "corporate") {
      const result = await pending;
      assert.equal(result.overview, disclaimer);
      assert.deepEqual(result.financialData, f.data);
    } else if (outcome === "invalid" || outcome === "indeterminate") {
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
    assert.deepEqual(failures.map(entry => entry.fieldPath), outcome === "invalid" || outcome === "indeterminate"
      ? ["overview", "keyConcerns[1]"] : ["overview"]);
    assert.ok(!JSON.stringify(failures).includes(initial.overview));
  });
}
