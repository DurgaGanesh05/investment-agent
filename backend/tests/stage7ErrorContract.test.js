import test from "node:test";
import assert from "node:assert/strict";
import { AppError } from "../src/utils/appError.js";
import { logger } from "../src/utils/logger.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { createGroqTpmLimiter, createGroqTpmCapacityError } from "../src/services/groqTpmLimiter.js";
import { setGroqClient, resetGroqClient, setGroqTpmLimiter } from "../src/services/groqService.js";
import { executeNodeWithValidationRetry } from "../src/langgraph/investmentResearchGraph.js";
import { CombinedAnalysisSchema } from "../src/schemas/researchSchemas.js";
import { env } from "../src/config/env.js";

const serialize = (error) => {
  const response = { headers: {}, set(name, value) { this.headers[name] = value; }, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  errorHandler(error, { method: "POST", path: "/research", requestId: "stage7-request-123" }, response, () => {});
  return response;
};
const invalid = () => ({ overview: "Revenue was 123456789.", industry: "Technology", strengths: ["Scale"], risks: ["Competition"], fundamentalAssessment: { businessQuality: "Durable", competitiveAdvantage: "Scale", financialHealth: "Stable" }, keyCatalysts: ["Demand"], keyConcerns: ["Competition"], investmentThesis: "Balanced", bullCase: "Demand improves", bearCase: "Demand weakens", recommendation: "Hold", confidence: 50, reasoning: "Balanced risks" });

test("F-05 serializes operational classifications with safe bounded messages", () => {
  for (const [code, status] of [["FINANCIAL_PROVIDER_UNAVAILABLE", 502], ["MALFORMED_PROVIDER_RESPONSE", 502], ["FINANCIAL_PROVIDER_TIMEOUT", 504], ["REQUEST_TIMEOUT", 504], ["MODEL_UNAVAILABLE", 502], ["JSON_EXTRACTION_FAILED", 502], ["SCHEMA_VALIDATION_FAILED", 502], ["UNSUPPORTED_FINANCIAL_CLAIM", 502], ["UNSUPPORTED_EVENT_STATUS_CLAIM", 502], ["UPSTREAM_TPM_LIMIT_EXCEEDED", 413], ["REQUEST_TOKEN_BUDGET_EXCEEDED", 413]]) {
    const response = serialize(new AppError("RAW_PROVIDER_PAYLOAD /private/secret", status, code));
    assert.equal(response.statusCode, status); assert.equal(response.body.code, code);
    assert.doesNotMatch(JSON.stringify(response.body), /RAW_PROVIDER_PAYLOAD|\/private\/secret/);
    assert.equal(response.body.requestId, "stage7-request-123");
  }
});

test("F-05 excludes raw unexpected details from response and logs", () => {
  const captured = []; const old = logger.error;
  logger.error = (event, values) => captured.push({ event, values });
  try {
    const error = new Error("RAW_NARRATIVE_SENTINEL /private/synthetic/path Authorization: Bearer TOKEN");
    error.stack = "RAW_NARRATIVE_SENTINEL /private/synthetic/path";
    const response = serialize(error);
    assert.equal(response.statusCode, 500);
    assert.doesNotMatch(JSON.stringify([response.body, captured]), /RAW_NARRATIVE_SENTINEL|\/private\/synthetic\/path|Bearer TOKEN/);
  } finally { logger.error = old; }
});

test("F-05 ambiguity fields and retry guidance are bounded", () => {
  const error = new AppError("private", 409, "AMBIGUOUS_COMPANY");
  error.candidates = Array.from({ length: 30 }, () => ({ canonicalName: "HDFC Bank", nseTicker: "HDFCBANK.NS", bseTicker: "500180.BO", secret: "RAW_PAYLOAD" }));
  const response = serialize(error);
  assert.equal(response.body.candidates.length, 20);
  assert.equal(response.body.candidates[0].ticker, "HDFCBANK.NS");
  assert.doesNotMatch(JSON.stringify(response.body), /RAW_PAYLOAD/);
  const limiter = createGroqTpmLimiter({ now: () => 0 }); limiter.reserveTokens({ tokens: 7000 });
  const initial = serialize(createGroqTpmCapacityError(limiter.inspectCapacity({ tokens: 2000 }), { preflight: true }));
  assert.equal(initial.statusCode, 429); assert.equal(initial.body.capacityPhase, "initial_generation");
  assert.equal(initial.body.retryAfterSeconds, 60); assert.equal(initial.headers["Retry-After"], "60");
});

test("capacity blocked during validation correction reports its phase without another SDK call", async () => {
  const oldKey = env.groqApiKey; env.groqApiKey = "synthetic";
  const limiter = createGroqTpmLimiter({ now: () => 0 }); setGroqTpmLimiter(limiter);
  let calls = 0;
  setGroqClient({ chat: { completions: { create: async () => { calls++; return { choices: [{ message: { content: JSON.stringify(invalid()) } }], usage: { total_tokens: 7000 } }; } } } });
  try {
    let caught;
    try { await executeNodeWithValidationRetry({ promptBuilder: () => "Synthetic", schema: CombinedAnalysisSchema, nodeName: "analysis node", state: { financialData: null, financialMetrics: null, externalResearch: null }, completionBudget: 1600 }); } catch (error) { caught = error; }
    assert.equal(caught.code, "GROQ_TPM_CAPACITY_EXCEEDED");
    assert.equal(caught.capacityPhase, "validation_correction");
    assert.equal(calls, 1); assert.equal(limiter.getState().usedTokens, 7000);
    const response = serialize(caught);
    assert.equal(response.body.capacityPhase, "validation_correction");
    assert.equal(response.body.retryAfterSeconds, 60);
    assert.doesNotMatch(JSON.stringify(response.body), /123456789/);
  } finally { resetGroqClient(); env.groqApiKey = oldKey; }
});
