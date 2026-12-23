import test from "node:test";
import assert from "node:assert/strict";

import { env } from "../src/config/env.js";
import { AppError } from "../src/utils/appError.js";
import {
  DEFAULT_TIMEOUT_MS,
  executeWithRetry,
  generateJsonWithGroq,
  resetGroqClient,
  setGroqClient,
  setGroqTpmLimiter,
  resetGroqTpmLimiter
} from "../src/services/groqService.js";
import { createGroqTpmLimiter } from "../src/services/groqTpmLimiter.js";
import {
  ANALYSIS_COMPLETION_BUDGET,
  REASONING_EFFORT,
  analysisNode
} from "../src/langgraph/investmentResearchGraph.js";

test("Group 3: executeWithRetry skips non-retryable errors, retries transient 503s, and enforces deadlines", async () => {
  // Non-retryable 401 and 429 fail fast without retrying
  for (const status of [401, 429]) {
    let attempts = 0;
    await assert.rejects(
      () =>
        executeWithRetry(
          async () => {
            attempts += 1;
            const err = new Error(`HTTP ${status}`);
            err.status = status;
            throw err;
          },
          2,
          10
        ),
      (err) => err.status === status
    );
    assert.equal(attempts, 1, `HTTP ${status} must not be retried`);
  }

  // Transient 503 retries up to maxRetries and succeeds
  let transientAttempts = 0;
  const result = await executeWithRetry(
    async () => {
      transientAttempts += 1;
      if (transientAttempts < 3) {
        const err = new Error("Service Unavailable");
        err.status = 503;
        throw err;
      }
      return "success";
    },
    2,
    10
  );
  assert.equal(result, "success");
  assert.equal(transientAttempts, 3);

  // Past deadline aborts immediately with 504 without calling fn
  let ranPastDeadline = false;
  await assert.rejects(
    () =>
      executeWithRetry(
        async () => {
          ranPastDeadline = true;
          return "should not run";
        },
        2,
        100,
        Date.now() - 1000
      ),
    (err) => err instanceof AppError && err.statusCode === 504
  );
  assert.equal(ranPastDeadline, false);

  // Tight deadline aborts retry backoff with 504
  await assert.rejects(
    () =>
      executeWithRetry(
        async () => {
          const err = new Error("503 error");
          err.status = 503;
          throw err;
        },
        2,
        200,
        Date.now() + 40
      ),
    (err) => err instanceof AppError && err.statusCode === 504
  );
});

test("Group 5: ANALYSIS_COMPLETION_BUDGET and REASONING_EFFORT propagate through generateJsonWithGroq and analysisNode", async () => {
  const originalGroqKey = env.groqApiKey;
  env.groqApiKey = "unit-test-groq-key";
  setGroqTpmLimiter(createGroqTpmLimiter({ tpmLimit: 1_000_000 }));

  const makeRecordingClient = (payloads) => {
    const calls = [];
    const client = {
      chat: {
        completions: {
          create: async (body, requestOptions) => {
            calls.push({ body, requestOptions });
            const payload = payloads[Math.min(calls.length - 1, payloads.length - 1)];
            return { choices: [{ message: { content: JSON.stringify(payload) } }] };
          }
        }
      }
    };
    return { client, calls };
  };

  const validPayload = {
    overview: "Reliance Industries operates energy, retail, and digital services in India.",
    industry: "Oil & Gas Operations",
    strengths: ["Scale advantage", "Integrated refining", "Broad retail footprint"],
    risks: ["Commodity cyclicality", "Capex intensity", "Telecom competition"],
    fundamentalAssessment: {
      businessQuality: "High-quality diversified Indian conglomerate.",
      competitiveAdvantage: "Scale moat across refining and digital distribution.",
      financialHealth: "Solid balance sheet with disciplined capital allocation."
    },
    keyCatalysts: ["Retail expansion", "Digital ARPU growth"],
    keyConcerns: ["Refining margin volatility", "Elevated capex"],
    investmentThesis: "Diversified cash-flow generation across energy and consumer platforms supports long-term compounding.",
    bullCase: "Strong retail and telecom margin expansion accelerates consolidated earnings.",
    bearCase: "Prolonged refining downturn and higher leverage weigh on returns.",
    recommendation: "Invest",
    confidence: 85,
    reasoning: "Strong qualitative moat and diversified earnings drivers support a constructive outlook."
  };

  const state = {
    company: "Reliance Industries",
    financialData: {
      company: { name: "Reliance Industries Limited", ticker: "RELIANCE.NS", exchange: "NSE", currency: "INR", issuerType: "CORPORATE" },
      market: { price: 1341.6, marketCap: 18147134500000 },
      financials: {
        revenue: 10756750000000,
        netIncome: 807750000000,
        eps: 59.69,
        totalAssets: 21781400000000,
        totalLiabilities: 10751400000000,
        cashAndEquivalents: null
      },
      periods: { fiscalDate: "2026-03-31", periodType: "Annual" },
      metadata: { source: "IndianAPI", retrievedAt: "2026-12-06T00:00:00.000Z" }
    },
    financialMetrics: { current: { peRatio: 22.48, netProfitMargin: 0.0751 }, annual: [] }
  };

  try {
    // Direct generateJsonWithGroq budget plumbing
    const { client: directClient, calls: directCalls } = makeRecordingClient([{ result: "ok" }]);
    setGroqClient(directClient);
    await generateJsonWithGroq("budget prompt", { maxCompletionTokens: 1234 });
    assert.equal(directCalls.length, 1);
    assert.equal(directCalls[0].body.max_completion_tokens, 1234);
    assert.equal("max_tokens" in directCalls[0].body, false);
    assert.equal(directCalls[0].body.temperature, 0.2);
    assert.deepEqual(directCalls[0].body.response_format, { type: "json_object" });
    assert.equal(directCalls[0].requestOptions.timeout, DEFAULT_TIMEOUT_MS);
    assert.ok(directCalls[0].requestOptions.signal instanceof AbortSignal);

    // Node constants
    assert.equal(ANALYSIS_COMPLETION_BUDGET, 1600);
    assert.equal(REASONING_EFFORT, "low");

    // analysisNode initial attempt
    const { client: nodeClient, calls: nodeCalls } = makeRecordingClient([validPayload]);
    setGroqClient(nodeClient);
    const nodeResult = await analysisNode(state);
    assert.equal(nodeCalls.length, 1);
    assert.equal(nodeCalls[0].body.max_completion_tokens, ANALYSIS_COMPLETION_BUDGET);
    assert.equal(nodeCalls[0].body.reasoning_effort, REASONING_EFFORT);
    assert.deepEqual(nodeResult, validPayload);

    // analysisNode validation retry reuses same budget & reasoning_effort
    const { client: retryClient, calls: retryCalls } = makeRecordingClient([{}, validPayload]);
    setGroqClient(retryClient);
    const retryResult = await analysisNode(state);
    assert.equal(retryCalls.length, 2);
    assert.equal(retryCalls[0].body.max_completion_tokens, ANALYSIS_COMPLETION_BUDGET);
    assert.equal(retryCalls[1].body.max_completion_tokens, ANALYSIS_COMPLETION_BUDGET);
    assert.equal(retryCalls[0].body.reasoning_effort, REASONING_EFFORT);
    assert.equal(retryCalls[1].body.reasoning_effort, REASONING_EFFORT);
    assert.ok(retryCalls[1].body.messages[0].content.includes("CORRECTION REQUIRED"));
    assert.deepEqual(retryResult, validPayload);
  } finally {
    resetGroqClient();
    resetGroqTpmLimiter();
    env.groqApiKey = originalGroqKey;
  }
});
