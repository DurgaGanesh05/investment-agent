import { AppError } from "../utils/appError.js";
import { extractFirstJsonObject } from "../utils/json.js";
import { waitForSignal, workflowTimeLeft } from "../utils/requestDeadline.js";
import { performance } from "node:perf_hooks";
import { cloudflareCorrectionConfig } from "../config/env.js";
import { readEnvelope } from "../utils/cloudflareEnvelope.js";
import { trackAccounting } from "../utils/processLifecycle.js";
import { ACCOUNTING_MS, createNeuronStore } from "./cloudflareNeuronStore.js";

const MODEL = "@cf/openai/gpt-oss-120b";
const MIN_ATTEMPT_MS = 12000;
const MAX_ATTEMPT_MS = 15000;
const FINALIZE_MS = 500;
const timeout = () => new AppError("AI request timed out.", 504, "REQUEST_TIMEOUT");

export function attemptBudget(remaining, accountingMs = 0) {
  const ms = Math.floor(remaining - accountingMs - FINALIZE_MS);
  if (!(ms >= MIN_ATTEMPT_MS)) throw timeout();
  return Math.min(MAX_ATTEMPT_MS, ms);
}
export const correctionNeurons = createNeuronStore();
const invalid = () => new AppError("AI service returned an invalid response.", 502, "JSON_EXTRACTION_FAILED");

async function rateCode(response, observe) {
  try {
    const data = await readEnvelope(response, observe, 8192);
    const errors = data?.errors;
    if (data?.success === false && Array.isArray(errors) && errors.length === 1 &&
        [3036, 3040].includes(errors[0]?.code)) return errors[0].code;
  } catch { /* Never propagate an untrusted error body. */ }
  return null;
}

// Invoked only by the graph's correction call after a first local admission refusal.
export function correctWithCloudflare(operation, context) {
  return trackAccounting(() => runCorrection(operation, context));
}

async function runCorrection({ refusal, messages, budget }, context) {
  const { deadline, requestDeadline } = context ?? {};
  workflowTimeLeft(deadline, requestDeadline);
  const config = cloudflareCorrectionConfig();
  if (!config || !requestDeadline || !Number.isFinite(deadline) ||
      budget.reservedCompletionTokens !== 1600) throw refusal;
  const { account, token } = config;
  const check = (operations = 1) =>
    attemptBudget(workflowTimeLeft(deadline, requestDeadline), operations * ACCOUNTING_MS);
  const body = JSON.stringify({
    model: MODEL, messages, temperature: 0.2, reasoning_effort: "low",
    response_format: { type: "json_object" }, max_tokens: budget.reservedCompletionTokens, stream: false
  });
  check(2);
  const hold = await correctionNeurons.reserve(config, budget.estimatedInputTokens,
    budget.reservedCompletionTokens, requestDeadline.signal);
  if (!hold) requestDeadline.assertActive();
  if (!hold) throw new AppError("AI service capacity unavailable.", 429, "RATE_LIMIT_EXCEEDED");

  const controller = new AbortController();
  const cancel = () => controller.abort(requestDeadline.signal.reason);
  let timer, expires;
  let expired = false;
  // Still collect bounded billing evidence after cancellation or expiration.
  const observe = () => { if (performance.now() >= expires) expired = true; };
  const assertActive = () => {
    workflowTimeLeft(deadline, requestDeadline);
    observe();
    if (expired || controller.signal.aborted) throw timeout();
  };
  let dispatched = false;
  async function send() {
    let header, usage, code;
    try {
      dispatched = true;
      const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1/chat/completions`, {
        method: "POST", redirect: "error", signal: controller.signal, body,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }
      });
      observe();
      header = response.headers.get("cf-ai-neurons");
      if (response.status !== 200) {
        if (response.status === 429) {
          code = await rateCode(response, observe);
          throw new AppError("AI service rate limit reached.", 503, "RATE_LIMIT_EXCEEDED");
        }
        await response.body?.cancel();
        throw new AppError("AI service unavailable.", 502, "UPSTREAM_ERROR");
      }
      const data = await readEnvelope(response, observe);
      if (data?.model === MODEL && !data.error) usage = data.usage;
      const choice = data?.choices?.[0];
      if (data?.model !== MODEL || data.error || !Array.isArray(data.choices) || data.choices.length !== 1 ||
          choice?.message?.role !== "assistant" || choice.finish_reason !== "stop" ||
          typeof choice.message.content !== "string" || choice.message.refusal || choice.message.function_call || choice.message.tool_calls?.length) {
        throw invalid();
      }
      assertActive();
      const result = extractFirstJsonObject(choice.message.content);
      assertActive();
      return result;
    } finally {
      // Runs even when cancellation has already stopped the caller waiting.
      clearTimeout(timer);
      await hold.settle(header, usage, code);
    }
  }

  try {
    requestDeadline.signal.addEventListener("abort", cancel, { once: true });
    if (hold.day !== Math.floor(Date.now() / 86400000)) throw timeout();
    const ms = check();
    expires = performance.now() + ms;
    timer = setTimeout(() => controller.abort(), ms);
    // send() owns settlement and can outlive the cancelled caller.
    const result = await waitForSignal(trackAccounting(send), controller.signal);
    assertActive();
    return result;
  } catch (error) {
    assertActive();
    if (error instanceof AppError) throw error;
    throw new AppError("AI service unavailable.", 502, "UPSTREAM_ERROR");
  } finally {
    hold.forget();
    clearTimeout(timer);
    requestDeadline.signal.removeEventListener("abort", cancel);
    if (!dispatched) {
      // Failure leaves a durable pending row. Preserve the original timeout
      // or disconnect even if cleanup cannot commit.
      try { await hold.release(); } catch { /* fail closed */ }
    }
  }
}
