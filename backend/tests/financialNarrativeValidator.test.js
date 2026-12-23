import test from "node:test";
import assert from "node:assert/strict";
import { validateFinancialNarratives, selectModelNarratives, NARRATIVE_SCALARS, NARRATIVE_ARRAYS, ASSESSMENT_FIELDS } from "../src/utils/financialNarrativeValidator.js";
import { CombinedAnalysisSchema } from "../src/schemas/researchSchemas.js";
import { validateFinancialCandidates, extractFinancialCandidates } from "../src/utils/researchIntegrity.js";

const report = (overview = "A durable business.") => ({
  overview, industry: "Industry", strengths: ["Scale", "Network"], risks: ["Competition", "Supply"],
  fundamentalAssessment: { businessQuality: "Durable", competitiveAdvantage: "Scale", financialHealth: "Stable" },
  keyCatalysts: ["Demand", "Innovation"], keyConcerns: ["Competition", "Execution"],
  investmentThesis: "Balanced", bullCase: "Demand improves", bearCase: "Demand weakens",
  recommendation: "Hold", confidence: 50, reasoning: "Balanced risks"
});

const rejected = [
  "Revenue was 999999999999999999999.", "Revenue was 123456789.",
  "Revenue was INR 123456789.", "Revenue exceeded 123456789 last year.",
  "In 2021 revenue was 123456789.", "Revenue was ₹123456789.",
  "Revenue was INR 500 crore.", "Revenue was 1e9.", "Revenue was one hundred crore.",
  "Revenue doubled during the year.", "Revenue was USD 100.",
  "Net interest margin was 4.1%.", "Operating margin improved by 5 percentage points.",
  "The P/E ratio was 12x.", "Revenue was ₹1,23,45,678.",
  "Revenue ranged from 100 to 200.", "Revenue was -100.", "Revenue was (100).",
  "Revenue was １２３，４５６.", "Revenue was ١٢٣٫٤٥.",
  `Revenue was ${"9".repeat(1000)}.`, "Revenue was $1e9999.",
  "Revenue was 100 and assets were 200.", "Founded in 2001; revenue was 123456789.",
  "The company operates 3 divisions and earned INR 500 crore.",
  "Its unfamiliar proprietary metric was ₹900.", "The company reported 700.",
  "Profit was three times higher.", "Sales are forecast to rise to 30.",
  "Revenue was 3 divisions.", "Revenue was 2021.", "Net income was 0.",
  "Revenue was on 100.", "Revenue model 100."
];

test("adversarial financial and ambiguous numeric narratives are rejected independently of facts", () => {
  for (const text of rejected) {
    const r = report(text);
    r.financialData = { revenue: 100, totalAssets: 100 };
    assert.equal(validateFinancialNarratives(r).valid, false, text);
  }
});

test("explicit nonfinancial contexts and qualitative narratives remain accepted", () => {
  const allowed = ["Founded in 2001.", "Published in 2020.", "The transaction was completed in 2022.", "Published on 2023-06-15.",
    "Fiscal year 2023 was challenging.", "The company operates 3 divisions.",
    "The company has 4 product categories.", "The company operates 50 branches.",
    "The company employs 100 employees.", "The company serves 500 customers.",
    "The company launched 3 products.", "Model 5 is popular.", "Regulation 42 applies.",
    "Profitability and cash flow improved qualitatively."];
  for (const text of allowed) assert.equal(validateFinancialNarratives(report(text)).valid, true, text);
});

test("schema inventory, all narrative fields and array positions are covered", () => {
  const baseline = report();
  assert.equal(CombinedAnalysisSchema.safeParse(baseline).success, true);
  const selection = selectModelNarratives(baseline);
  assert.equal(selection.valid, true);
  assert.equal(selection.fields.length, NARRATIVE_SCALARS.length + ASSESSMENT_FIELDS.length + 2 * NARRATIVE_ARRAYS.length);
  for (const { path } of selection.fields) {
    const changed = structuredClone(baseline);
    const segments = path.replace(/\[(\d+)\]/g, ".$1").split(".");
    let obj = changed;
    for (const segment of segments.slice(0, -1)) obj = obj[segment];
    obj[segments.at(-1)] = "Revenue was 100.";
    assert.deepEqual(validateFinancialNarratives(changed), { valid: false, category: "FINANCIAL_NUMBER", path });
  }
  assert.deepEqual(Object.keys(CombinedAnalysisSchema.shape).sort(), [...NARRATIVE_SCALARS, ...NARRATIVE_ARRAYS, "fundamentalAssessment", "recommendation", "confidence"].sort());
});

test("structured data, identities, recommendation and confidence remain outside scanning", () => {
  const value = report();
  Object.assign(value, { company: "Revenue 999", ticker: "XYZ1", confidence: 100, financialData: { revenue: 999 }, financialMetrics: { margin: 99 } });
  const original = structuredClone(value);
  assert.equal(validateFinancialNarratives(value).valid, true);
  assert.deepEqual(value, original);
});

test("verified values do not authorize financial narrative figures", () => {
  const claim = "Revenue was USD 100.";
  for (const field of ["revenue", "totalAssets"]) {
    const facts = [{ field, factType: "currency", canonicalValue: 100 }];
    assert.equal(validateFinancialCandidates(claim, facts).valid, true);
    const input = report(claim);
    input.financialData = { financials: { [field]: 100 } };
    assert.equal(validateFinancialNarratives(input).valid, false);
  }
});

test("malformed required fields and bounded input fail closed with sanitized diagnostics", () => {
  for (const value of [null, {}, { ...report(), risks: [] }, { ...report(), risks: [null] }, { ...report(), fundamentalAssessment: {} }]) {
    assert.equal(validateFinancialNarratives(value).category, "MALFORMED_NARRATIVE");
  }
  assert.deepEqual(validateFinancialNarratives(report("x".repeat(20001))), { valid: false, category: "NARRATIVE_LIMIT_EXCEEDED", path: null });
  assert.deepEqual(validateFinancialNarratives(report("Secret revenue was 123.")), { valid: false, category: "FINANCIAL_NUMBER", path: "overview" });
});

test("characterize existing matcher: cross-metric, ambiguous, overflow and Indian currency", () => {
  const facts = [{ field: "totalAssets", factType: "currency", canonicalValue: 100 }];
  assert.equal(validateFinancialCandidates("Revenue was USD 100.", facts).valid, true);
  assert.equal(validateFinancialCandidates("Revenue and assets were USD 100.", facts).valid, true);
  assert.equal(extractFinancialCandidates("Revenue was $1e9999.").length, 0);
  assert.equal(validateFinancialCandidates("Revenue was $1e9999.", []).valid, true);
  assert.equal(validateFinancialCandidates("Revenue was ₹123456789.", []).valid, true);
  assert.equal(validateFinancialCandidates("Revenue was INR 500 crore.", []).valid, true);
});

test('unsupported valuation conclusions and numerical valuation claims are rejected', () => {
  for (const text of ['The stock is undervalued.', 'Shares appear overvalued.', 'The company is fairly valued.', 'The stock trades at a discount to fair value.']) {
    assert.equal(validateFinancialNarratives(report(text)).category, 'UNSUPPORTED_VALUATION_CLASSIFICATION', text);
  }
  for (const text of ['Fair value is INR 100.', 'The price target is ₹200.', 'The discount rate is 9%.', 'The valuation benchmark is 12.']) {
    assert.equal(validateFinancialNarratives(report(text)).valid, false, text);
  }
});

test('F30 accepts precise valuation limitations without exempting separate conclusions', () => {
  for (const text of [
    'The company cannot be classified as undervalued.',
    'The shares cannot be classified as undervalued or overvalued.',
    'A compatible benchmark is unavailable.',
    'The company cannot be classified as fairly valued.'
  ]) assert.equal(validateFinancialNarratives(report(text)).valid, true, text);

  for (const text of [
    'The stock is significantly cheap.',
    'Shares trade below intrinsic value.',
    'The market price exceeds fair value.',
    'The stock is a bargain at current levels.',
    'The company cannot be classified as undervalued, but the stock is significantly cheap.',
    'The company cannot be classified as undervalued but is significantly cheap.',
    'The company cannot be classified as undervalued, but it is a bargain.',
    'The company cannot be classified as undervalued; shares trade below intrinsic value.',
    'The company cannot be classified as undervalued. The stock is overvalued.',
    'The company cannot be classified as undervalued or overvalued, but the stock is a bargain.'
  ]) assert.equal(validateFinancialNarratives(report(text)).category, 'UNSUPPORTED_VALUATION_CLASSIFICATION', text);

  for (const text of [
    'The company cannot be classified as undervalued, and fair value is INR 100.',
    'A compatible benchmark is unavailable; the target is ₹200.',
    'The company cannot be classified as undervalued and the discount rate is 9%.'
  ]) assert.equal(validateFinancialNarratives(report(text)).valid, false, text);
});

test('deterministic peer results cannot be supplied by model narrative', () => {
  for (const text of ['Its peers include Fictional Steel.', 'The industry average exceeds its earnings.', 'The company competes with Fictional Steel.']) {
    assert.equal(validateFinancialNarratives(report(text)).category,'UNSUPPORTED_PEER_CLAIM');
  }
});
