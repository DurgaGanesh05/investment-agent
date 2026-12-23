import test from "node:test";
import assert from "node:assert/strict";

import { env } from "../src/config/env.js";
import { runWithRequestContext } from "../src/utils/requestContext.js";
import { createGroqTpmLimiter } from "../src/services/groqTpmLimiter.js";
import {
  generateJsonWithGroq,
  setGroqClient,
  resetGroqClient,
  setGroqTpmLimiter
} from "../src/services/groqService.js";
import { runInvestmentResearchWorkflow } from "../src/langgraph/investmentResearchGraph.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";
import { GLOBAL_COMPANY_FIXTURES, toLegacyFinancialData } from "./fixtures/globalCompanyFixtures.js";

const VALID_REPORT = {
  overview: "Established enterprise generating recurring revenue across diversified global segments.",
  industry: "Technology",
  strengths: ["Strong brand equity.", "High customer retention.", "Disciplined capital allocation."],
  risks: ["Regulatory scrutiny.", "Intense competition.", "Supply chain concentration."],
  fundamentalAssessment: {
    businessQuality: "High-margin business model.",
    competitiveAdvantage: "Deep ecosystem moat.",
    financialHealth: "Solid liquidity based on verified data."
  },
  keyCatalysts: ["Services expansion.", "Operating leverage.", "Emerging market growth."],
  keyConcerns: ["Input cost inflation.", "Mature hardware cycles.", "FX headwinds."],
  investmentThesis: "Durable compounder with strong cash generation.",
  bullCase: "Services adoption expands margins over time.",
  bearCase: "Competitive pressure compresses margins.",
  recommendation: "Invest",
  confidence: 80,
  reasoning: "Strong fundamentals outweigh manageable risks."
};

const AAPL_RESOLUTION = {
  status: "ACTIVE",
  verified: true,
  providerVerified: true,
  canonicalName: "Apple Inc.",
  ticker: "AAPL",
  exchange: "NASDAQ"
};

const captureStructuredLogsDuring = async (fn) => {
  const originalOut = process.stdout.write.bind(process.stdout);
  const originalErr = process.stderr.write.bind(process.stderr);
  const outChunks = [];
  const errChunks = [];

  process.stdout.write = (chunk, encoding, cb) => {
    outChunks.push(Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk));
    if (typeof encoding === "function") encoding();
    else if (typeof cb === "function") cb();
    return true;
  };
  process.stderr.write = (chunk, encoding, cb) => {
    errChunks.push(Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk));
    if (typeof encoding === "function") encoding();
    else if (typeof cb === "function") cb();
    return true;
  };

  try {
    const result = await fn();
    const parse = (chunks) =>
      chunks
        .join("")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.startsWith("{"))
        .map((l) => JSON.parse(l));
    return { result, logs: [...parse(outChunks), ...parse(errChunks)] };
  } finally {
    process.stdout.write = originalOut;
    process.stderr.write = originalErr;
  }
};

test("1 & 2 & 5 & 6 & 8 & 9. Workflow & Groq observability emit correlated JSON events with durations, usage, and TPM metrics", async () => {
  const originalKey = env.groqApiKey;
  env.groqApiKey = "gsk_obs_secret_key_000";
  const aaplData = toLegacyFinancialData(GLOBAL_COMPANY_FIXTURES.AAPL);
  const aaplMetrics = calculateFinancialMetrics(aaplData);
  const limiter = createGroqTpmLimiter({ tpmLimit: 8000, now: () => 10_000 });

  setGroqTpmLimiter(limiter);
  setGroqClient({
    chat: {
      completions: {
        create: async () => ({
          model: "openai/gpt-oss-120b",
          id: "chatcmpl_obs_1",
          choices: [{ message: { content: JSON.stringify(VALID_REPORT) } }],
          usage: {
            prompt_tokens: 450,
            completion_tokens: 180,
            total_tokens: 630,
            completion_tokens_details: { reasoning_tokens: 40 },
            prompt_tokens_details: { cached_tokens: 100 }
          }
        })
      }
    }
  });

  try {
    const { result, logs } = await captureStructuredLogsDuring(() =>
      runWithRequestContext({ requestId: "obs-workflow-req-100" }, () =>
        runInvestmentResearchWorkflow({
          company: "Apple Inc.",
          ticker: "AAPL",
          resolution: AAPL_RESOLUTION,
          financialData: aaplData,
          financialMetrics: aaplMetrics
        })
      )
    );

    assert.equal(Object.hasOwn(result, "recommendation"), false);
    assert.equal(Object.hasOwn(result, "confidence"), false);

    const byEvent = (name) => logs.filter((l) => l.event === name);
    assert.equal(byEvent("workflow_started").length, 1);
    assert.equal(byEvent("workflow_node_started").length, 1);
    assert.equal(byEvent("workflow_node_completed").length, 1);
    assert.equal(byEvent("workflow_completed").length, 1);
    assert.equal(byEvent("groq_tpm_reserved").length, 1);
    assert.equal(byEvent("groq_tpm_reconciled").length, 1);
    assert.equal(byEvent("groq_usage").length, 1);

    // Request ID correlation across all events
    for (const entry of logs) {
      assert.equal(entry.requestId, "obs-workflow-req-100");
    }

    // Durations
    assert.ok(byEvent("workflow_node_completed")[0].elapsedMs >= 0);
    assert.equal(byEvent("workflow_node_completed")[0].validationRetried, false);
    assert.ok(byEvent("workflow_completed")[0].durationMs >= 0);

    // TPM reservation & reconciliation
    const reserved = byEvent("groq_tpm_reserved")[0];
    assert.ok(reserved.estimatedTokens > 1600);
    assert.equal(reserved.reservedTokens, reserved.estimatedTokens);
    assert.equal(reserved.usedTokens, reserved.reservedTokens);
    assert.equal(reserved.tpmLimit, 8000);
    assert.equal(reserved.activeReservations, 1);

    const reconciled = byEvent("groq_tpm_reconciled")[0];
    assert.equal(reconciled.totalTokens, 630);
    assert.equal(reconciled.usedTokens, 630);
    assert.equal(reconciled.availableTokens, 8000 - 630);
    assert.equal(reconciled.activeReservations, 1);

    // Groq usage
    const usage = byEvent("groq_usage")[0];
    assert.equal(usage.usageAvailable, true);
    assert.equal(usage.model, "openai/gpt-oss-120b");
    assert.equal(usage.promptTokens, 450);
    assert.equal(usage.completionTokens, 180);
    assert.equal(usage.totalTokens, 630);
    assert.equal(usage.reasoningTokens, 40);
    assert.equal(usage.cachedTokens, 100);

    // No secrets, prompts, reservation IDs, or financial payloads leaked
    const serialized = JSON.stringify(logs);
    assert.equal(serialized.includes("gsk_obs_secret_key_000"), false);
    assert.equal(serialized.includes("groq_tpm_1"), false);
    assert.equal(serialized.includes("Established enterprise"), false);
  } finally {
    resetGroqClient();
    env.groqApiKey = originalKey;
  }
});

test("3. Validation retry emits workflow_validation_retry with safe errorCode", async () => {
  const originalKey = env.groqApiKey;
  env.groqApiKey = "gsk_obs_retry_key_000";
  const aaplData = toLegacyFinancialData(GLOBAL_COMPANY_FIXTURES.AAPL);
  const aaplMetrics = calculateFinancialMetrics(aaplData);
  setGroqTpmLimiter(createGroqTpmLimiter({ tpmLimit: 1_000_000 }));

  let calls = 0;
  setGroqClient({
    chat: {
      completions: {
        create: async () => {
          calls += 1;
          if (calls === 1) {
            return {
              choices: [{ message: { content: JSON.stringify({ ...VALID_REPORT, confidence: "bad" }) } }],
              usage: { prompt_tokens: 400, completion_tokens: 100, total_tokens: 500 }
            };
          }
          return {
            choices: [{ message: { content: JSON.stringify(VALID_REPORT) } }],
            usage: { prompt_tokens: 420, completion_tokens: 110, total_tokens: 530 }
          };
        }
      }
    }
  });

  try {
    const { logs } = await captureStructuredLogsDuring(() =>
      runWithRequestContext({ requestId: "obs-retry-req-200" }, () =>
        runInvestmentResearchWorkflow({
          company: "Apple Inc.",
          ticker: "AAPL",
          resolution: AAPL_RESOLUTION,
          financialData: aaplData,
          financialMetrics: aaplMetrics
        })
      )
    );

    const retryEvents = logs.filter((l) => l.event === "workflow_validation_retry");
    assert.equal(retryEvents.length, 1);
    assert.equal(retryEvents[0].level, "warn");
    assert.equal(retryEvents[0].requestId, "obs-retry-req-200");
    assert.equal(retryEvents[0].node, "analysis");
    assert.equal(retryEvents[0].errorCode, "SCHEMA_VALIDATION_FAILED");

    const completedNodes = logs.filter((l) => l.event === "workflow_node_completed");
    assert.equal(completedNodes.length, 1);
    assert.equal(completedNodes[0].validationRetried, true);
  } finally {
    resetGroqClient();
    env.groqApiKey = originalKey;
  }
});

test("4. Workflow failure emits workflow_failed without leaking sensitive data", async () => {
  const originalKey = env.groqApiKey;
  env.groqApiKey = "gsk_obs_fail_key_000";
  const aaplData = toLegacyFinancialData(GLOBAL_COMPANY_FIXTURES.AAPL);
  const aaplMetrics = calculateFinancialMetrics(aaplData);
  setGroqTpmLimiter(createGroqTpmLimiter({ tpmLimit: 1_000_000 }));

  setGroqClient({
    chat: {
      completions: {
        create: async () => {
          const err = new Error("Upstream 401 with gsk_obs_fail_key_000");
          err.status = 401;
          throw err;
        }
      }
    }
  });

  try {
    const { logs } = await captureStructuredLogsDuring(async () => {
      await assert.rejects(
        () =>
          runWithRequestContext({ requestId: "obs-fail-req-300" }, () =>
            runInvestmentResearchWorkflow({
              company: "Apple Inc.",
              ticker: "AAPL",
              resolution: AAPL_RESOLUTION,
              financialData: aaplData,
              financialMetrics: aaplMetrics
            })
          ),
        (err) => err.statusCode === 500 && err.code === "AUTH_ERROR"
      );
    });

    const failedEvents = logs.filter((l) => l.event === "workflow_failed");
    assert.equal(failedEvents.length, 1);
    assert.equal(failedEvents[0].level, "error");
    assert.equal(failedEvents[0].requestId, "obs-fail-req-300");
    assert.equal(failedEvents[0].errorCode, "AUTH_ERROR");
    assert.ok(failedEvents[0].durationMs >= 0);
    assert.equal(JSON.stringify(logs).includes("gsk_obs_fail_key_000"), false);
  } finally {
    resetGroqClient();
    env.groqApiKey = originalKey;
  }
});

test("7. Missing Groq usage emits usageAvailable: false without fabricating token counts", async () => {
  const originalKey = env.groqApiKey;
  env.groqApiKey = "gsk_obs_nousage_key_000";
  const limiter = createGroqTpmLimiter({ tpmLimit: 8000, now: () => 10_000 });

  setGroqClient({
    chat: {
      completions: {
        create: async () => ({
          model: "openai/gpt-oss-120b",
          choices: [{ message: { content: "{\"ok\":true}" } }]
        })
      }
    }
  });

  try {
    const { result, logs } = await captureStructuredLogsDuring(() =>
      runWithRequestContext({ requestId: "obs-nousage-req-400" }, () =>
        generateJsonWithGroq("Short prompt", { maxCompletionTokens: 500, tpmLimiter: limiter })
      )
    );

    assert.deepEqual(result, { ok: true });
    const usageEvents = logs.filter((l) => l.event === "groq_usage");
    assert.equal(usageEvents.length, 1);
    assert.equal(usageEvents[0].usageAvailable, false);
    assert.equal(usageEvents[0].promptTokens, undefined);
    assert.equal(usageEvents[0].totalTokens, undefined);
    assert.equal(logs.filter((l) => l.event === "groq_tpm_reconciled").length, 0);
  } finally {
    resetGroqClient();
    env.groqApiKey = originalKey;
  }
});

test("10 & 11. Logging stream failures never break Groq or workflow execution", async () => {
  const originalKey = env.groqApiKey;
  env.groqApiKey = "gsk_obs_stream_err_000";
  const originalOut = process.stdout.write.bind(process.stdout);
  const originalErr = process.stderr.write.bind(process.stderr);

  setGroqClient({
    chat: {
      completions: {
        create: async () => ({
          model: "openai/gpt-oss-120b",
          choices: [{ message: { content: "{\"resilient\":true}" } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
        })
      }
    }
  });

  process.stdout.write = () => {
    throw new Error("Simulated stdout failure");
  };
  process.stderr.write = () => {
    throw new Error("Simulated stderr failure");
  };

  try {
    const result = await generateJsonWithGroq("Hi", {
      maxCompletionTokens: 500,
      tpmLimiter: createGroqTpmLimiter({ tpmLimit: 8000 })
    });
    assert.deepEqual(result, { resilient: true });
  } finally {
    process.stdout.write = originalOut;
    process.stderr.write = originalErr;
    resetGroqClient();
    env.groqApiKey = originalKey;
  }
});
