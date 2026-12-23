import test from "node:test";
import assert from "node:assert/strict";

import { AppError } from "../src/utils/appError.js";
import { extractFirstJsonObject } from "../src/utils/json.js";
import {
  parseConfidence,
  parseStringArray,
  parseFundamentalAssessment
} from "../src/langgraph/investmentResearchGraph.js";
import {
  ResearchNodeSchema,
  FundamentalNodeSchema,
  ThesisNodeSchema,
  RecommendationNodeSchema,
  CombinedAnalysisSchema
} from "../src/schemas/researchSchemas.js";

test("Group 1: parseConfidence, parseStringArray, and parseFundamentalAssessment handle valid and malformed inputs", () => {
  // parseConfidence
  assert.equal(parseConfidence("85"), 85);
  assert.equal(parseConfidence(85), 85);
  assert.equal(parseConfidence(0), 0);
  assert.equal(parseConfidence(100), 100);
  assert.equal(parseConfidence(-1), null);
  assert.equal(parseConfidence(101), null);
  assert.equal(parseConfidence("abc"), null);
  assert.equal(parseConfidence(null), null);
  assert.equal(parseConfidence(undefined), null);
  assert.equal(parseConfidence(""), null);

  // parseStringArray
  assert.deepEqual(parseStringArray(["a", "b", "  c  ", ""]), ["a", "b", "c"]);
  assert.deepEqual(parseStringArray("not an array"), []);
  assert.deepEqual(parseStringArray([null, undefined, 123, "valid"]), ["valid"]);

  // parseFundamentalAssessment
  assert.deepEqual(
    parseFundamentalAssessment({
      businessQuality: " High quality moat ",
      competitiveAdvantage: " Strong brand ",
      financialHealth: " Disciplined balance sheet "
    }),
    {
      businessQuality: "High quality moat",
      competitiveAdvantage: "Strong brand",
      financialHealth: "Disciplined balance sheet"
    }
  );
  assert.equal(parseFundamentalAssessment(null), null);
  assert.equal(parseFundamentalAssessment("string"), null);
  assert.equal(parseFundamentalAssessment([]), null);
  assert.equal(
    parseFundamentalAssessment({
      businessQuality: "High",
      competitiveAdvantage: ""
    }),
    null
  );
});

test("Group 2: extractFirstJsonObject extracts JSON objects and rejects non-object or malformed text", () => {
  assert.deepEqual(extractFirstJsonObject('{"foo": "bar"}'), { foo: "bar" });
  assert.deepEqual(extractFirstJsonObject('```json\n{"foo": "bar"}\n```'), { foo: "bar" });
  assert.deepEqual(extractFirstJsonObject('Here is the response: {"foo": "bar"} Thanks!'), { foo: "bar" });

  for (const bad of ["", "Not json at all", "```json\n[1, 2, 3]\n```"]) {
    assert.throws(
      () => extractFirstJsonObject(bad),
      (err) => err instanceof AppError && err.statusCode === 502 && err.code === "JSON_EXTRACTION_FAILED"
    );
  }
});

test("Group 6: Zod node schemas and CombinedAnalysisSchema enforce strict field, type, range, and enum constraints", () => {
  // ResearchNodeSchema
  const validResearch = {
    overview: "Reliance Industries operates energy, retail, and telecom businesses.",
    industry: "Oil & Gas Operations",
    strengths: ["Scale advantage", "Integrated refining"],
    risks: ["Commodity cyclicality", "Capex intensity"]
  };
  assert.deepEqual(ResearchNodeSchema.parse(validResearch), validResearch);
  assert.throws(() => ResearchNodeSchema.parse({ ...validResearch, overview: undefined }));
  assert.throws(() => ResearchNodeSchema.parse({ ...validResearch, overview: 123 }));
  assert.throws(() => ResearchNodeSchema.parse({ ...validResearch, overview: "   " }));
  assert.throws(() => ResearchNodeSchema.parse({ ...validResearch, strengths: [] }));
  assert.throws(() => ResearchNodeSchema.parse({ ...validResearch, strengths: ["valid", 123] }));

  // FundamentalNodeSchema
  const validFundamental = {
    fundamentalAssessment: {
      businessQuality: "High quality moat",
      competitiveAdvantage: "Strong distribution",
      financialHealth: "Disciplined balance sheet"
    },
    keyCatalysts: ["Retail expansion"],
    keyConcerns: ["Tariff competition"]
  };
  assert.deepEqual(FundamentalNodeSchema.parse(validFundamental), validFundamental);
  assert.throws(() =>
    FundamentalNodeSchema.parse({
      ...validFundamental,
      fundamentalAssessment: { businessQuality: "High quality moat", competitiveAdvantage: "Strong distribution" }
    })
  );
  assert.throws(() =>
    FundamentalNodeSchema.parse({
      ...validFundamental,
      fundamentalAssessment: {
        businessQuality: 123,
        competitiveAdvantage: "Strong distribution",
        financialHealth: "Disciplined balance sheet"
      }
    })
  );
  assert.throws(() =>
    FundamentalNodeSchema.parse({
      ...validFundamental,
      fundamentalAssessment: {
        businessQuality: "High quality moat",
        competitiveAdvantage: "Strong distribution",
        financialHealth: "Disciplined balance sheet",
        unexpectedProperty: "extra"
      }
    })
  );

  // ThesisNodeSchema
  const validThesis = {
    investmentThesis: "Strong thesis statement.",
    bullCase: "Strong bull case scenario.",
    bearCase: "Risky bear case scenario."
  };
  assert.deepEqual(ThesisNodeSchema.parse(validThesis), validThesis);
  assert.throws(() => ThesisNodeSchema.parse({ ...validThesis, investmentThesis: undefined }));
  assert.throws(() => ThesisNodeSchema.parse({ ...validThesis, investmentThesis: "  " }));

  // RecommendationNodeSchema
  const validRec = {
    recommendation: "Invest",
    confidence: 85,
    reasoning: "Solid fundamentals and strong moat."
  };
  assert.deepEqual(RecommendationNodeSchema.parse(validRec), validRec);
  assert.throws(() => RecommendationNodeSchema.parse({ ...validRec, recommendation: "Buy" }));
  assert.throws(() => RecommendationNodeSchema.parse({ ...validRec, confidence: -1 }));
  assert.throws(() => RecommendationNodeSchema.parse({ ...validRec, confidence: 101 }));
  assert.throws(() => RecommendationNodeSchema.parse({ ...validRec, confidence: 85.5 }));
  assert.throws(() => RecommendationNodeSchema.parse({ ...validRec, confidence: "85" }));
  assert.throws(() => RecommendationNodeSchema.parse({ ...validRec, reasoning: "" }));
  assert.throws(() => RecommendationNodeSchema.parse({ ...validRec, unexpectedProp: "bad" }));

  // CombinedAnalysisSchema
  const validAnalysis = {
    ...validResearch,
    ...validFundamental,
    ...validThesis,
    recommendation: "Invest",
    confidence: 80,
    reasoning: "Solid business"
  };
  assert.deepEqual(CombinedAnalysisSchema.parse(validAnalysis), validAnalysis);
  for (const field of Object.keys(validAnalysis)) {
    const partial = { ...validAnalysis };
    delete partial[field];
    assert.throws(() => CombinedAnalysisSchema.parse(partial), `missing ${field} must fail`);
  }
  assert.throws(() => CombinedAnalysisSchema.parse({ ...validAnalysis, unexpectedProp: "bad" }));
  assert.throws(() => CombinedAnalysisSchema.parse({ ...validAnalysis, recommendation: "Buy" }));
  assert.throws(() => CombinedAnalysisSchema.parse({ ...validAnalysis, confidence: 101 }));
  assert.throws(() => CombinedAnalysisSchema.parse({ ...validAnalysis, overview: "" }));
});
