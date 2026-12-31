import test, { before } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import { getEventListeners } from "node:events";
import { env } from "../src/config/env.js";
import { executeNodeWithValidationRetry } from "../src/langgraph/investmentResearchGraph.js";
import { buildAnalysisPrompt } from "../src/prompts/researchPrompts.js";
import { CombinedAnalysisSchema } from "../src/schemas/researchSchemas.js";
import {
  estimateMessagesTokens, resetGroqClient, setGroqClient, setGroqTpmLimiter, workflowStorage
} from "../src/services/groqService.js";
import { createGroqTpmLimiter } from "../src/services/groqTpmLimiter.js";
import { createRequestDeadline } from "../src/utils/requestDeadline.js";
import { buildMeasurementFixtures } from "./fixtures/promptMeasurementFixtures.js";

let state, prompt;
before(async () => {
  const f = (await buildMeasurementFixtures()).find(item => item.id === "bank_partial_three_evidence");
  state = { financialData: f.data, financialMetrics: f.metrics, externalResearch: f.evidence };
  prompt = buildAnalysisPrompt({ company: f.company, ...state });
});

// Schema-valid except for the unsupported peer claim, forcing the real correction path.
const initial = JSON.stringify({
  overview: "Rivals earn lower margins.", industry: "Banking",
  strengths: ["Scale"], risks: ["Competition"],
  fundamentalAssessment: { businessQuality: "Durable", competitiveAdvantage: "Scale", financialHealth: "Stable" },
  keyCatalysts: ["Demand"], keyConcerns: ["Competition"], investmentThesis: "Balanced",
  bullCase: "Demand improves", bearCase: "Demand weakens", recommendation: "Hold",
  confidence: 50, reasoning: "Balanced risks"
});

for (const [phase, attempts, settlement] of [
  ["before initial", 0],
  ["during initial", 1, "reject"],
  ["before correction", 1],
  ["reentrant correction", 2],
  ["during correction", 2, "reject"],
  ["during correction", 2, "valid"],
  ["during correction", 2, "missing"],
  ["during correction", 2, "malformed"]
]) {
  test(`Groq disconnect ${phase}${settlement ? " with late " + settlement : ""}`, async t => {
    const deadline = createRequestDeadline();
    const limiter = createGroqTpmLimiter({ now: () => 0 });
    const reconcile = t.mock.method(limiter, "reconcileTokens");
    const started = Promise.withResolvers();
    const work = Promise.withResolvers();
    const reservations = [];
    const oldKey = env.groqApiKey;
    t.after(() => {
      deadline.dispose();
      resetGroqClient();
      env.groqApiKey = oldKey;
    });
    env.groqApiKey = "offline-only";
    setGroqTpmLimiter(limiter);
    function create(body, { signal }) {
      reservations.push(estimateMessagesTokens(body.messages).estimatedInputTokens + body.max_completion_tokens);
      if (reservations.length === 1 && phase !== "during initial") {
        return Promise.resolve({
          usage: { total_tokens: 2000 },
          choices: [{ message: { get content() {
            if (phase === "before correction") deadline.disconnect();
            return initial;
          } } }]
        });
      }
      if (phase === "reentrant correction") {
        deadline.disconnect();
        return Promise.reject(signal.reason);
      }
      started.resolve(signal);
      return work.promise;
    }
    setGroqClient({ chat: { completions: { create } } });
    if (phase === "before initial") deadline.disconnect();
    const generation = workflowStorage.run({ requestDeadline: deadline, deadline: Date.now() + 45000 },
      () => executeNodeWithValidationRetry({
        promptBuilder: () => prompt, schema: CombinedAnalysisSchema, nodeName: "analysis node",
        completionBudget: 1600, state
      }));
    if (settlement) {
      const signal = await Promise.race([started.promise, generation]);
      deadline.disconnect();
      assert.equal(signal.aborted, true);
    }
    await assert.rejects(generation, { code: "CLIENT_DISCONNECTED", statusCode: 499 });
    const completed = phase === "before correction" || attempts === 2;
    const retained = (completed ? 2000 : 0) + (settlement || phase === "reentrant correction" ? reservations.at(-1) : 0);
    assert.equal(limiter.getState().usedTokens, retained);
    if (settlement === "reject") work.reject(new Error("late SDK failure"));
    if (settlement === "missing") work.resolve({});
    if (settlement === "malformed") work.resolve({ usage: { total_tokens: "500" } });
    if (settlement === "valid") work.resolve({ usage: { total_tokens: 500 } });
    await nextTurn();
    assert.equal(reservations.length, attempts);
    assert.equal(limiter.getState().usedTokens, settlement === "valid" ? 2500 : retained);
    assert.deepEqual(reconcile.mock.calls.map(call => call.arguments[1]),
      settlement === "valid" ? [2000, 500] : completed ? [2000] : []);
    assert.equal(getEventListeners(deadline.signal, "abort").length, 0);
    t.diagnostic(`dispatches=${attempts} retained=${retained} final=${limiter.getState().usedTokens}`);
  });
}
