import test from "node:test";
import assert from "node:assert/strict";

import { env } from "../src/config/env.js";
import { AppError } from "../src/utils/appError.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import {
  DEFAULT_GROQ_TPM_LIMIT,
  DEFAULT_GROQ_TPM_WINDOW_MS,
  createGroqTpmLimiter,
  getDefaultGroqTpmLimiter,
  resetDefaultGroqTpmLimiter
} from "../src/services/groqTpmLimiter.js";
import {
  formatGroqError,
  generateJsonWithGroq,
  isRetryableError,
  setGroqClient,
  resetGroqClient,
  setGroqTpmLimiter,
  resetGroqTpmLimiter
} from "../src/services/groqService.js";
import { runInvestmentResearchWorkflow } from "../src/langgraph/investmentResearchGraph.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";
import { GLOBAL_COMPANY_FIXTURES, toLegacyFinancialData } from "./fixtures/globalCompanyFixtures.js";

const createMockRes = () => {
  const headers = {};
  let statusCode = null;
  let body = null;
  return {
    set(name, value) {
      headers[String(name).toLowerCase()] = value;
      return this;
    },
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    },
    getHeaders: () => headers,
    getStatus: () => statusCode,
    getBody: () => body
  };
};

const withMockedEnvAndClient = async (createImpl, fn) => {
  const originalKey = env.groqApiKey;
  env.groqApiKey = "gsk_mock_tpm_test_key_000";
  setGroqClient({
    chat: {
      completions: {
        create: createImpl
      }
    }
  });
  try {
    return await fn();
  } finally {
    resetGroqClient();
    env.groqApiKey = originalKey;
  }
};

test("1 & 2 & 3. TPM limiter reserves within capacity, at exact boundary, and rejects over capacity", () => {
  let nowMs = 100_000;
  const limiter = createGroqTpmLimiter({ now: () => nowMs });

  assert.equal(limiter.tpmLimit, DEFAULT_GROQ_TPM_LIMIT);
  assert.equal(limiter.windowMs, DEFAULT_GROQ_TPM_WINDOW_MS);

  const first = limiter.reserveTokens({ tokens: 5000 });
  assert.equal(first.tokens, 5000);
  assert.equal(first.remainingTokens, 3000);

  // Exact boundary: 5000 + 3000 = 8000
  const second = limiter.reserveTokens({ tokens: 3000 });
  assert.equal(second.tokens, 3000);
  assert.equal(second.remainingTokens, 0);

  // Over capacity by 1 token
  assert.throws(
    () => limiter.reserveTokens({ tokens: 1 }),
    (err) =>
      err instanceof AppError &&
      err.statusCode === 429 &&
      err.code === "GROQ_TPM_CAPACITY_EXCEEDED" &&
      err.retryAfterSeconds === 60
  );
});

test("4 & 5. Rolling 60-second window expires and prunes multiple reservations accurately", () => {
  let nowMs = 10_000;
  const limiter = createGroqTpmLimiter({ now: () => nowMs });

  limiter.reserveTokens({ tokens: 3000 }); // expires at 70_000
  nowMs = 25_000;
  limiter.reserveTokens({ tokens: 4000 }); // expires at 85_000

  assert.equal(limiter.getState().usedTokens, 7000);
  assert.equal(limiter.getState().activeReservations, 2);

  // At 69_999ms, first reservation has not expired yet
  nowMs = 69_999;
  assert.throws(
    () => limiter.reserveTokens({ tokens: 2000 }),
    (err) => err.code === "GROQ_TPM_CAPACITY_EXCEEDED" && err.retryAfterMs === 1 && err.retryAfterSeconds === 1
  );

  // At 70_000ms, first reservation expires and is pruned; 3000 freed -> 4000 remaining
  nowMs = 70_000;
  const next = limiter.reserveTokens({ tokens: 4000 });
  assert.equal(next.usedTokens, 8000);
  assert.equal(limiter.getState().activeReservations, 2);

  // At 85_000ms, second reservation expires -> only `next` (4000) remains
  nowMs = 85_000;
  assert.equal(limiter.getState().usedTokens, 4000);
  assert.equal(limiter.getState().activeReservations, 1);

  // At 130_000ms, all reservations are pruned
  nowMs = 130_000;
  assert.equal(limiter.getState().usedTokens, 0);
  assert.equal(limiter.getState().activeReservations, 0);
});

test("6. Invalid token values and invalid configuration are rejected safely", () => {
  for (const badConfig of [
    { tpmLimit: 0 },
    { tpmLimit: -100 },
    { tpmLimit: 100.5 },
    { tpmLimit: NaN },
    { tpmLimit: Infinity },
    { tpmLimit: "8000" },
    { windowMs: 0 },
    { windowMs: -1 },
    { windowMs: 1.5 },
    { now: "not-a-function" }
  ]) {
    assert.throws(
      () => createGroqTpmLimiter(badConfig),
      (err) => err instanceof AppError && err.code === "INVALID_TPM_LIMITER_CONFIG"
    );
  }

  const limiter = createGroqTpmLimiter({ now: () => 1000 });
  for (const badTokens of [0, -1, 1.5, NaN, Infinity, null, undefined, "100", false, true]) {
    assert.throws(
      () => limiter.reserveTokens({ tokens: badTokens }),
      (err) => err instanceof AppError && err.code === "INVALID_TPM_RESERVATION_TOKENS"
    );
  }

  const res = limiter.reserveTokens({ tokens: 100 });
  for (const badActual of [-1, 1.5, NaN, Infinity, null, undefined, "100", false]) {
    assert.throws(
      () => limiter.reconcileTokens(res.id, badActual),
      (err) => err instanceof AppError && err.code === "INVALID_TPM_RECONCILIATION_TOKENS"
    );
  }
});

test("7. Concurrent reservation attempts never exceed 8,000 TPM", async () => {
  let nowMs = 50_000;
  const limiter = createGroqTpmLimiter({ now: () => nowMs });

  const requests = Array.from({ length: 10 }, () =>
    Promise.resolve().then(() => {
      try {
        return { ok: true, res: limiter.reserveTokens({ tokens: 1500 }) };
      } catch (err) {
        return { ok: false, err };
      }
    })
  );

  const outcomes = await Promise.all(requests);
  const accepted = outcomes.filter((o) => o.ok);
  const rejected = outcomes.filter((o) => !o.ok);

  // 5 * 1500 = 7500 <= 8000; 6th (9000) must reject
  assert.equal(accepted.length, 5);
  assert.equal(rejected.length, 5);
  assert.ok(limiter.getState().usedTokens <= 8000);
  assert.equal(limiter.getState().usedTokens, 7500);
  for (const r of rejected) {
    assert.equal(r.err.code, "GROQ_TPM_CAPACITY_EXCEEDED");
    assert.equal(r.err.statusCode, 429);
  }
});

test("8 & 9. Successful reconciliation frees unused tokens; missing usage retains conservative estimate", async () => {
  let nowMs = 10_000;
  const limiter = createGroqTpmLimiter({ now: () => nowMs });

  let callCount = 0;
  await withMockedEnvAndClient(
    async () => {
      callCount += 1;
      if (callCount === 1) {
        return {
          choices: [{ message: { content: "{\"ok\":1}" } }],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 }
        };
      }
      // Second call omits usage
      return {
        choices: [{ message: { content: "{\"ok\":2}" } }]
      };
    },
    async () => {
      // First call reserves ~1612 (prompt + 1600 completion), then reconciles to 150
      await generateJsonWithGroq("Short prompt", { maxCompletionTokens: 1600, tpmLimiter: limiter });
      assert.equal(limiter.getState().usedTokens, 150);

      // Second call reserves ~1612 and retains full estimate because usage is missing
      await generateJsonWithGroq("Short prompt", { maxCompletionTokens: 1600, tpmLimiter: limiter });
      assert.ok(limiter.getState().usedTokens > 150 + 1600);
    }
  );
});

test("10. Timeout, abort, and 5xx errors retain reservations after dispatch", async () => {
  let nowMs = 10_000;
  const limiter = createGroqTpmLimiter({ now: () => nowMs });

  // 5xx exhausts retries (3 attempts -> 3 retained reservations)
  await withMockedEnvAndClient(
    async () => {
      const err = new Error("Upstream 503");
      err.status = 503;
      throw err;
    },
    async () => {
      await assert.rejects(
        () => generateJsonWithGroq("Hi", { maxCompletionTokens: 500, tpmLimiter: limiter }),
        (err) => err.statusCode === 502
      );
      // 3 attempts * (8 + ceil((4+2)/3.8) + 500 = 510) = 1530 retained
      assert.equal(limiter.getState().activeReservations, 3);
      assert.equal(limiter.getState().usedTokens, 3 * 510);
    }
  );

  // AbortError / timeout retains reservation
  const limiter2 = createGroqTpmLimiter({ now: () => nowMs });
  await withMockedEnvAndClient(
    async () => {
      const err = new Error("Request aborted");
      err.name = "AbortError";
      throw err;
    },
    async () => {
      await assert.rejects(
        () => generateJsonWithGroq("Hi", { maxCompletionTokens: 500, tpmLimiter: limiter2 }),
        (err) => err.statusCode === 504 && err.code === "REQUEST_TIMEOUT"
      );
      assert.equal(limiter2.getState().activeReservations, 1);
      assert.equal(limiter2.getState().usedTokens, 510);
    }
  );
});

test("11. Groq HTTP 429 retains reservation and is not automatically retried", async () => {
  let nowMs = 10_000;
  const limiter = createGroqTpmLimiter({ now: () => nowMs });
  let apiCalls = 0;

  assert.equal(isRetryableError({ status: 429 }), false);

  await withMockedEnvAndClient(
    async () => {
      apiCalls += 1;
      const err = new Error("Rate limit reached");
      err.status = 429;
      err.headers = { "retry-after": "17" };
      throw err;
    },
    async () => {
      await assert.rejects(
        () => generateJsonWithGroq("Hi", { maxCompletionTokens: 500, tpmLimiter: limiter }),
        (err) =>
          err instanceof AppError &&
          err.statusCode === 503 &&
          err.code === "RATE_LIMIT_EXCEEDED" &&
          err.retryAfterSeconds === 17
      );
      assert.equal(apiCalls, 1);
      assert.equal(limiter.getState().activeReservations, 1);
      assert.equal(limiter.getState().usedTokens, 510);
    }
  );
});

test("12. Application retries reserve separately for every attempt", async () => {
  let nowMs = 10_000;
  const limiter = createGroqTpmLimiter({ now: () => nowMs });
  let attempts = 0;

  await withMockedEnvAndClient(
    async () => {
      attempts += 1;
      if (attempts < 3) {
        const err = new Error("Transient 502");
        err.status = 502;
        throw err;
      }
      return {
        choices: [{ message: { content: "{\"ok\":true}" } }],
        usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 }
      };
    },
    async () => {
      const result = await generateJsonWithGroq("Hi", { maxCompletionTokens: 500, tpmLimiter: limiter });
      assert.deepEqual(result, { ok: true });
      assert.equal(attempts, 3);
      // 2 failed attempts (510 each) + 1 reconciled attempt (30) = 1050
      assert.equal(limiter.getState().activeReservations, 3);
      assert.equal(limiter.getState().usedTokens, 510 + 510 + 30);
    }
  );
});

test("13. Validation retries share the same production limiter", async () => {
  resetDefaultGroqTpmLimiter();
  const productionLimiter = getDefaultGroqTpmLimiter();
  const aaplData = toLegacyFinancialData(GLOBAL_COMPANY_FIXTURES.AAPL);
  const aaplMetrics = calculateFinancialMetrics(aaplData);

  const validReport = {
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

  let calls = 0;
  await withMockedEnvAndClient(
    async () => {
      calls += 1;
      if (calls === 1) {
        // Trigger validation retry via out-of-bounds confidence (>100 or invalid schema)
        return {
          choices: [{ message: { content: JSON.stringify({ ...validReport, confidence: "invalid" }) } }],
          usage: { prompt_tokens: 500, completion_tokens: 200, total_tokens: 700 }
        };
      }
      return {
        choices: [{ message: { content: JSON.stringify(validReport) } }],
        usage: { prompt_tokens: 520, completion_tokens: 210, total_tokens: 730 }
      };
    },
    async () => {
      const output = await runInvestmentResearchWorkflow({
        company: "Apple Inc.",
        ticker: "AAPL",
        resolution: {
          status: "ACTIVE",
          verified: true,
          providerVerified: true,
          canonicalName: "Apple Inc.",
          ticker: "AAPL",
          exchange: "NASDAQ"
        },
        financialData: aaplData,
        financialMetrics: aaplMetrics
      });

      assert.equal(calls, 2);
      assert.ok(output.overview);
      assert.equal(productionLimiter.getState().activeReservations, 2);
      assert.equal(productionLimiter.getState().usedTokens, 700 + 730);
    }
  );
});

test("14 & 15. Local capacity exhaustion prevents Groq API call and is not retried", async () => {
  let nowMs = 10_000;
  const limiter = createGroqTpmLimiter({ tpmLimit: 1000, now: () => nowMs });
  limiter.reserveTokens({ tokens: 800 }); // only 200 remaining

  let apiCalls = 0;
  await withMockedEnvAndClient(
    async () => {
      apiCalls += 1;
      return { choices: [{ message: { content: "{\"ok\":true}" } }] };
    },
    async () => {
      setGroqTpmLimiter(limiter);
      await assert.rejects(
        () => generateJsonWithGroq("Hi", { maxCompletionTokens: 500 }),
        (err) =>
          err instanceof AppError &&
          err.statusCode === 429 &&
          err.code === "GROQ_TPM_CAPACITY_EXCEEDED"
      );
      assert.equal(apiCalls, 0);
      assert.equal(isRetryableError(new AppError("Exhausted", 429, "GROQ_TPM_CAPACITY_EXCEEDED")), false);
    }
  );
});

test("16. Retry-after calculation and public error mapping distinguish local TPM exhaustion from provider 429", () => {
  let nowMs = 10_000;
  const limiter = createGroqTpmLimiter({ tpmLimit: 8000, now: () => nowMs });

  limiter.reserveTokens({ tokens: 2000 }); // expires at 70_000 (in 60s)
  nowMs = 30_000;
  limiter.reserveTokens({ tokens: 5000 }); // expires at 90_000 (in 60s from 30_000)

  // Requesting 2500 requires freeing 1500 -> earliest expiry that frees >=1500 is first entry at 70_000 -> 40s away
  let localErr = null;
  try {
    limiter.reserveTokens({ tokens: 2500 });
  } catch (err) {
    localErr = err;
  }
  assert.ok(localErr);
  assert.equal(localErr.code, "GROQ_TPM_CAPACITY_EXCEEDED");
  assert.equal(localErr.statusCode, 429);
  assert.equal(localErr.retryAfterMs, 40_000);
  assert.equal(localErr.retryAfterSeconds, 40);

  const localRes = createMockRes();
  errorHandler(localErr, {}, localRes, () => {});
  assert.equal(localRes.getStatus(), 429);
  assert.equal(localRes.getHeaders()["retry-after"], "40");
  assert.deepEqual(localRes.getBody(), {
    status: "ERROR",
    message: "AI service token-per-minute capacity is temporarily exhausted. Please try again shortly.",
    code: "GROQ_TPM_CAPACITY_EXCEEDED",
    retryAfterSeconds: 40,
    capacityPhase: "initial_generation"
  });

  // Provider 429 maps to 503 RATE_LIMIT_EXCEEDED
  const providerErr = new AppError("AI service rate limit reached. Please try again shortly.", 503, "RATE_LIMIT_EXCEEDED");
  providerErr.retryAfterSeconds = 12;
  const providerRes = createMockRes();
  errorHandler(providerErr, {}, providerRes, () => {});
  assert.equal(providerRes.getStatus(), 503);
  assert.equal(providerRes.getHeaders()["retry-after"], "12");
  assert.deepEqual(providerRes.getBody(), {
    status: "ERROR",
    message: "A service is temporarily rate limited. Please try again later.",
    code: "RATE_LIMIT_EXCEEDED",
    retryAfterSeconds: 12
  });
});

test("17. Reconciliation edge cases: zero tokens, duplicate updates, unknown IDs, and expired IDs", () => {
  let nowMs = 10_000;
  const limiter = createGroqTpmLimiter({ now: () => nowMs });

  const first = limiter.reserveTokens({ tokens: 2000 });
  const second = limiter.reserveTokens({ tokens: 1500 });
  assert.equal(limiter.getState().usedTokens, 3500);

  // Reconciling to 0 succeeds and reduces that reservation's usage to 0
  assert.equal(limiter.reconcileTokens(first.id, 0), true);
  assert.equal(limiter.getState().usedTokens, 1500);

  // Calling reconcileTokens twice on the same valid reservation updates without duplicating usage
  assert.equal(limiter.reconcileTokens(second.id, 600), true);
  assert.equal(limiter.getState().usedTokens, 600);
  assert.equal(limiter.reconcileTokens(second.id, 400), true);
  assert.equal(limiter.getState().usedTokens, 400);

  // Unknown reservation ID returns false without changing limiter usage
  assert.equal(limiter.reconcileTokens("unknown", 10), false);
  assert.equal(limiter.getState().usedTokens, 400);

  // Advance clock past 60s window so reservations expire
  nowMs = 70_000;
  const activeAfterExpiry = limiter.reserveTokens({ tokens: 500 });
  assert.equal(limiter.reconcileTokens(first.id, 10), false);
  assert.equal(limiter.reconcileTokens(second.id, 10), false);
  assert.equal(limiter.getState().usedTokens, 500);
  assert.equal(limiter.getState().activeReservations, 1);
  assert.ok(activeAfterExpiry.id);
});

test("18. HTTP-date and integer-seconds Retry-After parsing on provider 429", () => {
  // Valid future HTTP-date parses into a positive integer number of seconds
  const futureHttpDate = new Date(Date.now() + 120_000).toUTCString();
  const futureErr = formatGroqError({
    status: 429,
    headers: { "retry-after": futureHttpDate }
  });
  assert.equal(futureErr.statusCode, 503);
  assert.equal(futureErr.code, "RATE_LIMIT_EXCEEDED");
  assert.equal(Number.isInteger(futureErr.retryAfterSeconds), true);
  assert.ok(futureErr.retryAfterSeconds >= 115 && futureErr.retryAfterSeconds <= 120);

  // Past HTTP-date is ignored (retryAfterSeconds remains unset)
  const pastErr = formatGroqError({
    status: 429,
    headers: { "retry-after": "Wed, 21 Oct 2015 07:28:00 GMT" }
  });
  assert.equal(pastErr.statusCode, 503);
  assert.equal(pastErr.code, "RATE_LIMIT_EXCEEDED");
  assert.equal(pastErr.retryAfterSeconds, undefined);

  // Integer seconds behavior remains unchanged
  const intErr = formatGroqError({
    status: 429,
    headers: { "Retry-After": "25" }
  });
  assert.equal(intErr.statusCode, 503);
  assert.equal(intErr.code, "RATE_LIMIT_EXCEEDED");
  assert.equal(intErr.retryAfterSeconds, 25);
});

test("19. Reconciling a reservation preserves its original 60-second rolling-window expiry", () => {
  let nowMs = 10_000;
  const limiter = createGroqTpmLimiter({ windowMs: 60_000, now: () => nowMs });

  const reservation = limiter.reserveTokens({ tokens: 3000 });
  assert.equal(limiter.getState().usedTokens, 3000);

  nowMs = 40_000;
  assert.equal(limiter.reconcileTokens(reservation.id, 1200), true);
  assert.equal(limiter.getState().usedTokens, 1200);

  // Still active 1 ms before original expiry (10_000 + 60_000 = 70_000)
  nowMs = 69_999;
  assert.equal(limiter.getState().usedTokens, 1200);
  assert.equal(limiter.getState().activeReservations, 1);

  // Expired at 70_000 ms (not extended to 40_000 + 60_000 = 100_000)
  nowMs = 70_000;
  assert.equal(limiter.getState().usedTokens, 0);
  assert.equal(limiter.getState().activeReservations, 0);
});
