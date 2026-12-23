import test from "node:test";
import assert from "node:assert/strict";

import { env } from "../src/config/env.js";
import {
  DEFAULT_GROQ_TPM_LIMIT,
  DEFAULT_GROQ_MAX_REQUEST_TOKENS,
  DEFAULT_GROQ_COMPLETION_TOKENS,
  estimateMessagesTokens,
  validateGroqRequestBudget,
  isRetryableError,
  formatGroqError,
  generateJsonWithGroq,
  setGroqClient,
  resetGroqClient
} from "../src/services/groqService.js";
import { buildAnalysisPrompt } from "../src/prompts/researchPrompts.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";
import { createIndianApiFinancialAdapter } from "../src/services/providers/indianApiFinancialAdapter.js";
import { clearFinancialCache, getFinancialData } from "../src/services/financialDataService.js";

test("1 & 2 & 3. Request within budget is allowed; oversized request (including completion reservation) is rejected before calling Groq", async () => {
  const originalKey = env.groqApiKey;
  env.groqApiKey = "gsk_test_secret_12345";
  let groqCalls = 0;

  setGroqClient({
    chat: {
      completions: {
        create: async () => {
          groqCalls += 1;
          return { choices: [{ message: { content: "{\"ok\":true}" } }] };
        }
      }
    }
  });

  try {
    // Within budget -> calls Groq
    const okResult = await generateJsonWithGroq("Small prompt", {
      maxCompletionTokens: 1600
    });
    assert.deepEqual(okResult, { ok: true });
    assert.equal(groqCalls, 1);

    // Input alone fits (< 7500), but input + 1600 completion reservation exceeds 7500 -> rejected before Groq call
    const borderlinePrompt = "A".repeat(23_000); // ~6,061 tokens + 1,600 = ~7,661 > 7,500
    await assert.rejects(
      () => generateJsonWithGroq(borderlinePrompt, { maxCompletionTokens: 1600 }),
      (err) =>
        err.statusCode === 413 &&
        err.code === "REQUEST_TOKEN_BUDGET_EXCEEDED" &&
        err.reservedCompletionTokens === 1600 &&
        err.maxRequestTokens === DEFAULT_GROQ_MAX_REQUEST_TOKENS &&
        err.isExact === false
    );
    assert.equal(groqCalls, 1, "Groq client must not be called when preflight budget is exceeded");
  } finally {
    resetGroqClient();
    env.groqApiKey = originalKey;
  }
});

test("4 & 5 & 6. Counts both system and user messages, uses deterministic fallback estimator when no tokenizer is present, and supports injected tokenizer", () => {
  const userOnly = [{ role: "user", content: "Hello world" }];
  const withSystem = [
    { role: "system", content: "System rules here" },
    { role: "user", content: "Hello world" }
  ];

  const estA = estimateMessagesTokens(userOnly);
  const estB = estimateMessagesTokens(userOnly);
  assert.deepEqual(estA, estB);
  assert.equal(estA.estimationMethod, "conservative_char_fallback");
  assert.equal(estA.isExact, false);

  const estSys = estimateMessagesTokens(withSystem);
  assert.ok(estSys.estimatedInputTokens > estA.estimatedInputTokens);

  const exactCheck = validateGroqRequestBudget({
    messages: withSystem,
    maxCompletionTokens: 1600,
    maxRequestTokens: 2000,
    tokenizer: () => 250
  });
  assert.equal(exactCheck.estimatedInputTokens, 250);
  assert.equal(exactCheck.totalEstimatedTokens, 1850);
  assert.equal(exactCheck.estimationMethod, "tokenizer");
  assert.equal(exactCheck.isExact, true);
});

test("7 & 8 & 9 & 10. HTTP 413 is classified cleanly (TPM vs payload), never retried, 429 is not blindly retried, 503 retries, and never exposes secrets", async () => {
  const originalKey = env.groqApiKey;
  env.groqApiKey = "gsk_super_secret_key_value";

  // isRetryableError checks
  assert.equal(isRetryableError({ status: 413 }), false);
  assert.equal(isRetryableError({ status: 429 }), false);
  assert.equal(isRetryableError({ status: 503 }), true);

  // formatGroqError distinguishes TPM 413 vs non-TPM 413 and redacts secrets
  const tpmErr = formatGroqError({
    status: 413,
    error: { code: "rate_limit_exceeded", message: "Request too large for model on tokens per minute (TPM): Limit 8000, Requested 10121" }
  });
  assert.equal(tpmErr.statusCode, 413);
  assert.equal(tpmErr.code, "UPSTREAM_TPM_LIMIT_EXCEEDED");
  assert.equal(tpmErr.message.includes("gsk_"), false);

  const payloadErr = formatGroqError({
    status: 413,
    message: "Payload too large for gsk_super_secret_key_value"
  });
  assert.equal(payloadErr.statusCode, 413);
  assert.equal(payloadErr.code, "UPSTREAM_PAYLOAD_TOO_LARGE");
  assert.equal(payloadErr.message.includes("gsk_super_secret_key_value"), false);

  // Verify HTTP 413 is NOT retried during generateJsonWithGroq
  let calls413 = 0;
  setGroqClient({
    chat: {
      completions: {
        create: async () => {
          calls413 += 1;
          const err = new Error("Request too large for TPM");
          err.status = 413;
          err.error = { code: "rate_limit_exceeded" };
          throw err;
        }
      }
    }
  });

  try {
    await assert.rejects(
      () => generateJsonWithGroq("Small prompt", { maxCompletionTokens: 1600 }),
      (err) => err.statusCode === 413 && err.code === "UPSTREAM_TPM_LIMIT_EXCEEDED"
    );
    assert.equal(calls413, 1, "HTTP 413 must not be retried");

    // Verify provider 429 is NOT blindly retried and maps to 503 RATE_LIMIT_EXCEEDED
    let calls429 = 0;
    setGroqClient({
      chat: {
        completions: {
          create: async () => {
            calls429 += 1;
            const err = new Error("Rate limit");
            err.status = 429;
            throw err;
          }
        }
      }
    });
    await assert.rejects(
      () => generateJsonWithGroq("Small prompt", { maxCompletionTokens: 1600 }),
      (err) => err.statusCode === 503 && err.code === "RATE_LIMIT_EXCEEDED"
    );
    assert.equal(calls429, 1, "Provider HTTP 429 must not be blindly retried");

    // Verify 503 IS retried and succeeds on retry
    let calls503 = 0;
    setGroqClient({
      chat: {
        completions: {
          create: async () => {
            calls503 += 1;
            if (calls503 === 1) {
              const err = new Error("Service unavailable");
              err.status = 503;
              throw err;
            }
            return { choices: [{ message: { content: "{\"recovered\":true}" } }] };
          }
        }
      }
    });
    const recovered = await generateJsonWithGroq("Small prompt", { maxCompletionTokens: 1600 });
    assert.deepEqual(recovered, { recovered: true });
    assert.equal(calls503, 2);
  } finally {
    resetGroqClient();
    env.groqApiKey = originalKey;
  }
});

test("11 & 12. Stage 5.1B compacted RELIANCE.NS prompt with 3 external snippets passes preflight without mutating data", async () => {
  clearFinancialCache();
  const adapter = createIndianApiFinancialAdapter({
    fetchEndpoint: async () => ({
      companyName: "Reliance Industries",
      industry: "Oil & Gas Operations",
      companyProfile: { isInId: "INE002A01018", exchangeCodeBse: "500325", exchangeCodeNse: "RELIANCE" },
      currentPrice: { NSE: "1341.60", BSE: "1341.00" },
      stockDetailsReusableData: { close: "1334.85", marketCap: "1814713.45" },
      financials: [{
        FiscalYear: "2026",
        EndDate: "2026-03-31",
        Type: "Annual",
        stockFinancialMap: {
          INC: [
            { key: "TotalRevenue", value: "1075675.00" },
            { key: "GrossProfit", value: "337540.00" },
            { key: "OperatingIncome", value: "121342.00" },
            { key: "NetIncome", value: "80775.00" },
            { key: "DilutedEPSExcludingExtraOrdItems", value: "59.69" }
          ],
          BAL: [
            { key: "TotalAssets", value: "2178140.00" },
            { key: "TotalLiabilities", value: "1274110.00" },
            { key: "TotalEquity", value: "904030.00" }
          ],
          CAS: []
        }
      }]
    })
  });

  const financialData = await getFinancialData("RELIANCE.NS", { adapter, companyName: "Reliance Industries" });
  const financialMetrics = calculateFinancialMetrics(financialData);
  const dataSnapshot = structuredClone(financialData);
  const metricsSnapshot = structuredClone(financialMetrics);

  const prompt = buildAnalysisPrompt({
    company: "Reliance Industries",
    externalResearch: {
      metadata: { retrievedAt: "2026-12-06T00:00:00Z" },
      results: [1, 2, 3].map((i) => ({
        title: `Reliance Industries update ${i}`,
        url: `https://example.com/${i}`,
        domain: "example.com",
        sourceType: "independent_news",
        announcementStatus: "CONFIRMED",
        relevanceScore: 0.9,
        publishedDate: "2026-11-20",
        ageInDays: 16,
        isStale: false,
        content: "C".repeat(300)
      }))
    },
    financialData,
    financialMetrics
  });

  const budgetCheck = validateGroqRequestBudget({
    messages: [{ role: "user", content: prompt }],
    maxCompletionTokens: 1600
  });
  assert.ok(budgetCheck.totalEstimatedTokens <= DEFAULT_GROQ_MAX_REQUEST_TOKENS);
  assert.deepEqual(financialData, dataSnapshot);
  assert.deepEqual(financialMetrics, metricsSnapshot);
});

test("Hardening A: Malformed tokenizer outputs are rejected before Groq call; empty content permits 0", async () => {
  const originalKey = env.groqApiKey;
  env.groqApiKey = "gsk_test_secret_12345";
  let groqCalls = 0;

  setGroqClient({
    chat: {
      completions: {
        create: async () => {
          groqCalls += 1;
          return { choices: [{ message: { content: "{\"ok\":true}" } }] };
        }
      }
    }
  });

  try {
    const nonEmpty = [{ role: "user", content: "Analyze Reliance" }];
    for (const badReturn of [null, undefined, "", false, [], {}, NaN, -1, Infinity, 1.5, 0]) {
      assert.throws(
        () => estimateMessagesTokens(nonEmpty, { tokenizer: () => badReturn }),
        (err) => err.statusCode === 500 && err.code === "INVALID_TOKENIZER_OUTPUT"
      );
      await assert.rejects(
        () => generateJsonWithGroq("Analyze Reliance", { tokenizer: () => badReturn }),
        (err) => err.statusCode === 500 && err.code === "INVALID_TOKENIZER_OUTPUT"
      );
    }
    assert.equal(groqCalls, 0);

    // Genuine empty content permits 0
    const emptyRes = estimateMessagesTokens([], { tokenizer: () => 0 });
    assert.equal(emptyRes.estimatedInputTokens, 0);
    assert.equal(emptyRes.isExact, true);

    // Valid positive integer tokenizer result works cleanly
    const validRes = await generateJsonWithGroq("Analyze Reliance", {
      tokenizer: () => 42,
      maxCompletionTokens: 1600
    });
    assert.deepEqual(validRes, { ok: true });
    assert.equal(groqCalls, 1);
  } finally {
    resetGroqClient();
    env.groqApiKey = originalKey;
  }
});

test("Hardening B: Request-budget overrides enforce positive integer <= 7500 and reject invalid/excessive values", async () => {
  assert.equal(DEFAULT_GROQ_TPM_LIMIT, 8000);
  assert.equal(DEFAULT_GROQ_MAX_REQUEST_TOKENS, 7500);
  assert.equal(DEFAULT_GROQ_TPM_LIMIT - DEFAULT_GROQ_MAX_REQUEST_TOKENS, 500);

  const originalKey = env.groqApiKey;
  env.groqApiKey = "gsk_test_secret_12345";
  let groqCalls = 0;
  setGroqClient({
    chat: {
      completions: {
        create: async () => {
          groqCalls += 1;
          return { choices: [{ message: { content: "{\"ok\":true}" } }] };
        }
      }
    }
  });

  try {
    // Valid lower override accepted
    const lowerOk = await generateJsonWithGroq("Hi", {
      maxRequestTokens: 3000,
      maxCompletionTokens: 1600
    });
    assert.deepEqual(lowerOk, { ok: true });
    assert.equal(groqCalls, 1);

    for (const badBudget of [0, -1, "8000", NaN, Infinity, null, 12.5, 8001, 50000]) {
      await assert.rejects(
        () => generateJsonWithGroq("Hi", { maxRequestTokens: badBudget }),
        (err) => err.statusCode === 500 && err.code === "INVALID_REQUEST_BUDGET_CONFIG"
      );
    }
    assert.equal(groqCalls, 1);
  } finally {
    resetGroqClient();
    env.groqApiKey = originalKey;
  }
});

test("Hardening C: Completion reservation defaults to 1600, rejects invalid values, and matches requestBody.max_completion_tokens", async () => {
  assert.equal(DEFAULT_GROQ_COMPLETION_TOKENS, 1600);

  const originalKey = env.groqApiKey;
  env.groqApiKey = "gsk_test_secret_12345";
  const seenMaxCompletions = [];
  setGroqClient({
    chat: {
      completions: {
        create: async (body) => {
          seenMaxCompletions.push(body.max_completion_tokens);
          return { choices: [{ message: { content: "{\"ok\":true}" } }] };
        }
      }
    }
  });

  try {
    // Default 1600 applied when omitted
    await generateJsonWithGroq("Hi");
    // Valid explicit positive integer forwarded identically
    await generateJsonWithGroq("Hi", { maxCompletionTokens: 1200 });
    assert.deepEqual(seenMaxCompletions, [1600, 1200]);

    for (const badComp of [0, -1, "1600", NaN, Infinity, null, 12.5]) {
      await assert.rejects(
        () => generateJsonWithGroq("Hi", { maxCompletionTokens: badComp }),
        (err) => err.statusCode === 500 && err.code === "INVALID_COMPLETION_BUDGET_CONFIG"
      );
    }
    assert.equal(seenMaxCompletions.length, 2);

    // Combined input + default 1600 completion exceeding 7500 is rejected before Groq call
    await assert.rejects(
      () => generateJsonWithGroq("B".repeat(23_000)),
      (err) =>
        err.statusCode === 413 &&
        err.code === "REQUEST_TOKEN_BUDGET_EXCEEDED" &&
        err.reservedCompletionTokens === 1600
    );
    assert.equal(seenMaxCompletions.length, 2);
  } finally {
    resetGroqClient();
    env.groqApiKey = originalKey;
  }
});
