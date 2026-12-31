import { diagnostic, diagnosticNow, diagnosticElapsed, diagnosticReason } from "../utils/diagnostics.js";
import { AsyncLocalStorage } from "node:async_hooks";
import Groq from "groq-sdk";
import { env } from "../config/env.js";
import { AppError } from "../utils/appError.js";
import { extractFirstJsonObject } from "../utils/json.js";
import { logger } from "../utils/logger.js";
import { getDefaultGroqTpmLimiter, resetDefaultGroqTpmLimiter } from "./groqTpmLimiter.js";
import { waitForSignal, delayWithSignal, workflowTimeLeft } from "../utils/requestDeadline.js";

export const DEFAULT_TIMEOUT_MS = 12000;
export const MAX_RETRIES = 2; // total attempts = 3
export const INITIAL_RETRY_DELAY_MS = 500;

// Conservative fallback token-estimation constants used when no local BPE
// tokenizer dependency is installed. Observed compact JSON + prompt prose on
// gpt-oss-120b averaged ~4.47 chars/token; 3.8 chars/token provides ~15%
// conservative safety margin, and DEFAULT_GROQ_MAX_REQUEST_TOKENS (7,500)
// leaves 500 tokens of headroom below an 8,000 TPM limit.
export const CHARS_PER_TOKEN_CONSERVATIVE_ESTIMATE = 3.8;
export const PER_MESSAGE_OVERHEAD_TOKENS = 8;
export const DEFAULT_GROQ_TPM_LIMIT = 8000;
export const DEFAULT_GROQ_MAX_REQUEST_TOKENS = 7500;
export const DEFAULT_GROQ_COMPLETION_TOKENS = 1600;

const hasMessageContent = (messages) =>
  messages.some(
    (msg) =>
      msg &&
      typeof msg === "object" &&
      ((typeof msg.role === "string" && msg.role.length > 0) ||
        (typeof msg.content === "string" && msg.content.length > 0))
  );

/**
 * Deterministically estimates token count for an array of chat messages.
 * Uses an injected local `tokenizer` if provided; otherwise applies the
 * conservative character-based fallback estimator. Clearly distinguishes
 * approximate fallback estimates (`isExact: false`) from exact counts.
 */
export const estimateMessagesTokens = (messages, { tokenizer = null } = {}) => {
  const list = Array.isArray(messages) ? messages : [];
  if (tokenizer !== null && tokenizer !== undefined) {
    if (typeof tokenizer !== "function") {
      throw new AppError("Groq token estimator must be a function.", 500, "INVALID_TOKENIZER_CONFIG");
    }
    const rawCount = tokenizer(list);
    if (
      typeof rawCount !== "number" ||
      !Number.isFinite(rawCount) ||
      !Number.isInteger(rawCount) ||
      rawCount < 0
    ) {
      throw new AppError(
        "Groq tokenizer returned an invalid token count.",
        500,
        "INVALID_TOKENIZER_OUTPUT"
      );
    }
    if (rawCount === 0 && hasMessageContent(list)) {
      throw new AppError(
        "Groq tokenizer returned 0 tokens for non-empty message content.",
        500,
        "INVALID_TOKENIZER_OUTPUT"
      );
    }
    return {
      estimatedInputTokens: rawCount,
      estimationMethod: "tokenizer",
      isExact: true
    };
  }

  let totalTokens = 0;
  for (const msg of list) {
    if (!msg || typeof msg !== "object") continue;
    const roleText = typeof msg.role === "string" ? msg.role : "";
    const contentText = typeof msg.content === "string" ? msg.content : "";
    const charCount = roleText.length + contentText.length;
    totalTokens += PER_MESSAGE_OVERHEAD_TOKENS + Math.ceil(charCount / CHARS_PER_TOKEN_CONSERVATIVE_ESTIMATE);
  }

  return {
    estimatedInputTokens: totalTokens,
    estimationMethod: "conservative_char_fallback",
    isExact: false
  };
};

const resolveValidatedMaxRequestTokens = (maxRequestTokens) => {
  if (maxRequestTokens === undefined) {
    return DEFAULT_GROQ_MAX_REQUEST_TOKENS;
  }
  if (
    typeof maxRequestTokens !== "number" ||
    !Number.isFinite(maxRequestTokens) ||
    !Number.isInteger(maxRequestTokens) ||
    maxRequestTokens <= 0 ||
    maxRequestTokens > DEFAULT_GROQ_MAX_REQUEST_TOKENS
  ) {
    throw new AppError(
      `Invalid Groq maxRequestTokens configuration: must be a positive integer <= ${DEFAULT_GROQ_MAX_REQUEST_TOKENS}.`,
      500,
      "INVALID_REQUEST_BUDGET_CONFIG"
    );
  }
  return maxRequestTokens;
};

const resolveValidatedCompletionTokens = (maxCompletionTokens) => {
  if (maxCompletionTokens === undefined) {
    return DEFAULT_GROQ_COMPLETION_TOKENS;
  }
  if (
    typeof maxCompletionTokens !== "number" ||
    !Number.isFinite(maxCompletionTokens) ||
    !Number.isInteger(maxCompletionTokens) ||
    maxCompletionTokens <= 0
  ) {
    throw new AppError(
      "Invalid Groq maxCompletionTokens configuration: must be a positive integer.",
      500,
      "INVALID_COMPLETION_BUDGET_CONFIG"
    );
  }
  return maxCompletionTokens;
};

/**
 * Preflight request-size guard for Groq chat completions.
 * Accounts for all messages (system + user) plus `max_completion_tokens`.
 * Rejects oversized requests locally before any upstream API call.
 */
export const validateGroqRequestBudget = ({
  messages,
  maxCompletionTokens = undefined,
  maxRequestTokens = undefined,
  tokenizer = null
}) => {
  const budget = resolveValidatedMaxRequestTokens(maxRequestTokens);
  const reservedCompletion = resolveValidatedCompletionTokens(maxCompletionTokens);

  const estimate = estimateMessagesTokens(messages, { tokenizer });
  const totalEstimatedTokens = estimate.estimatedInputTokens + reservedCompletion;

  if (totalEstimatedTokens > budget) {
    const error = new AppError(
      `AI research request exceeds the safe local token budget (${estimate.isExact ? "exact" : "estimated"} ${totalEstimatedTokens} tokens including ${reservedCompletion} completion reservation; limit ${budget}).`,
      413,
      "REQUEST_TOKEN_BUDGET_EXCEEDED"
    );
    error.estimatedTokens = totalEstimatedTokens;
    error.estimatedInputTokens = estimate.estimatedInputTokens;
    error.reservedCompletionTokens = reservedCompletion;
    error.maxRequestTokens = budget;
    error.estimationMethod = estimate.estimationMethod;
    error.isExact = estimate.isExact;
    throw error;
  }

  return {
    ...estimate,
    reservedCompletionTokens: reservedCompletion,
    totalEstimatedTokens,
    maxRequestTokens: budget
  };
};

// Reasoning-effort values accepted by the current Groq SDK/API
// (openai/gpt-oss-* supports 'low' | 'medium' | 'high'; 'medium' is the
// default). Any other supplied value is treated as absent so a malformed
// effort can never silently change request behavior.
const VALID_REASONING_EFFORTS = new Set(["none", "default", "low", "medium", "high"]);

export const workflowStorage = new AsyncLocalStorage();

let groqClientInstance = null;
let activeTpmLimiter = null;

export const getActiveGroqTpmLimiter = () => activeTpmLimiter ?? getDefaultGroqTpmLimiter();

export const setGroqTpmLimiter = (limiter) => {
  activeTpmLimiter = limiter;
};

export const resetGroqTpmLimiter = () => {
  activeTpmLimiter = null;
  resetDefaultGroqTpmLimiter();
};

export const getGroqClient = () => {
  if (!env.groqApiKey) {
    throw new AppError("GROQ_API_KEY is not configured.", 500);
  }

  if (!groqClientInstance) {
    groqClientInstance = new Groq({
      apiKey: env.groqApiKey,
      timeout: DEFAULT_TIMEOUT_MS,
      // Transport retries are owned exclusively by executeWithRetry below. The SDK
      // must not retry 429/5xx on its own: its hidden retries run with their own
      // backoff and timeout windows, so one application attempt could silently
      // become up to three HTTP requests and blow past the workflow deadline.
      maxRetries: 0
    });
  }

  return groqClientInstance;
};

export const setGroqClient = (client) => {
  groqClientInstance = client;
};

export const resetGroqClient = () => {
  groqClientInstance = null;
  resetGroqTpmLimiter();
};

export const isRetryableError = (error) => {
  if (!error) return false;
  if (error.code === "GROQ_TPM_CAPACITY_EXCEEDED") return false;

  const status = error.status ?? error.statusCode;
  const name = error.name ?? "";
  const code = error.code ?? error.cause?.code ?? "";

  // Explicit non-retryable HTTP client errors (400, 401, 403, 404, 413, 422, 429)
  if (
    status === 400 ||
    status === 401 ||
    status === 403 ||
    status === 404 ||
    status === 413 ||
    status === 422 ||
    status === 429
  ) {
    return false;
  }

  // 5xx Server Errors are retryable
  if (typeof status === "number") {
    if (status >= 500 && status <= 599) return true;
    return false;
  }

  // Network, connection, and timeout errors are retryable
  if (
    name === "APIConnectionError" ||
    name === "APIConnectionTimeoutError" ||
    name === "FetchError" ||
    code === "ECONNRESET" ||
    code === "ETIMEDOUT" ||
    code === "ENOTFOUND" ||
    code === "EAI_AGAIN" ||
    code === "ECONNREFUSED" ||
    code === "UND_ERR_CONNECT_TIMEOUT"
  ) {
    return true;
  }

  return false;
};

export const executeWithRetry = async (
  fn,
  maxRetries = MAX_RETRIES,
  delayMs = INITIAL_RETRY_DELAY_MS,
  deadline = null,
  requestDeadline = null
) => {
  let attempt = 0;

  while (attempt <= maxRetries) {
    requestDeadline?.assertActive();
    if (deadline && Date.now() >= deadline) {
      throw new AppError("AI research request timed out. Please try again.", 504, "REQUEST_TIMEOUT");
    }

    try {
      return await fn();
    } catch (error) {
      attempt++;

      if (attempt > maxRetries || !isRetryableError(error)) {
        throw error;
      }

      const remainingMs = deadline ? deadline - Date.now() : Infinity;
      if (remainingMs <= 500) {
        throw new AppError("AI research request timed out. Please try again.", 504, "REQUEST_TIMEOUT");
      }

      // Exponential backoff with random jitter (±20%)
      const jitter = 0.8 + Math.random() * 0.4;
      const waitTime = Math.round(delayMs * Math.pow(2, attempt - 1) * jitter);

      if (waitTime >= remainingMs) {
        throw new AppError("AI research request timed out. Please try again.", 504, "REQUEST_TIMEOUT");
      }

      await delayWithSignal(waitTime, requestDeadline?.signal);
    }
  }
};

const parseRetryAfterSeconds = (headers) => {
  if (!headers || typeof headers !== "object") return null;
  const raw =
    typeof headers.get === "function"
      ? headers.get("retry-after")
      : headers["retry-after"] ?? headers["Retry-After"];
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
  }
  const targetMs = Date.parse(trimmed);
  if (Number.isFinite(targetMs)) {
    const diffSeconds = Math.ceil((targetMs - Date.now()) / 1000);
    return diffSeconds > 0 ? diffSeconds : null;
  }
  return null;
};

export const formatGroqError = (error) => {
  if (error instanceof AppError) {
    return error;
  }

  const status = error?.status ?? error?.statusCode;
  const name = error?.name ?? "";
  const code = error?.code ?? "";

  if (
    name === "APIConnectionTimeoutError" ||
    name === "APIUserAbortError" ||
    name === "AbortError" ||
    code === "ETIMEDOUT"
  ) {
    return new AppError("AI research request timed out. Please try again.", 504, "REQUEST_TIMEOUT");
  }

  if (status === 413) {
    const providerCode = String(error?.error?.code ?? error?.code ?? "").toLowerCase();
    const rawMsg = String(error?.error?.message ?? error?.message ?? "");
    const isTpmLimit =
      providerCode === "rate_limit_exceeded" ||
      /\btpm\b|tokens\s+per\s+minute|rate_limit_exceeded/i.test(rawMsg);
    if (isTpmLimit) {
      return new AppError(
        "AI service rejected the request because it exceeded the model token-per-minute (TPM) limit.",
        413,
        "UPSTREAM_TPM_LIMIT_EXCEEDED"
      );
    }
    return new AppError(
      "AI service rejected the request because the payload was too large.",
      413,
      "UPSTREAM_PAYLOAD_TOO_LARGE"
    );
  }

  if (status === 429) {
    const formatted = new AppError("AI service rate limit reached. Please try again shortly.", 503, "RATE_LIMIT_EXCEEDED");
    const retryAfterSeconds = parseRetryAfterSeconds(error?.headers);
    if (retryAfterSeconds !== null) {
      formatted.retryAfterSeconds = retryAfterSeconds;
    }
    return formatted;
  }

  if (status === 401 || status === 403) {
    return new AppError("AI service authentication failed.", 500, "AUTH_ERROR");
  }

  if (status === 404) {
    return new AppError("Configured AI model is currently unavailable.", 502, "MODEL_UNAVAILABLE");
  }

  if (status === 400 || status === 422) {
    return new AppError("Upstream AI service rejected the request.", 502, "UPSTREAM_BAD_REQUEST");
  }

  if (name === "APIConnectionError" || code === "ENOTFOUND" || code === "ECONNRESET" || code === "ECONNREFUSED") {
    return new AppError("Unable to connect to AI service. Please try again.", 502, "CONNECTION_ERROR");
  }

  let rawMessage = error?.message ?? "Upstream AI request failed.";
  if (env.groqApiKey && rawMessage.includes(env.groqApiKey)) {
    rawMessage = rawMessage.replaceAll(env.groqApiKey, "[REDACTED]");
  }
  rawMessage = rawMessage.replace(/gsk_[A-Za-z0-9]+/g, "[REDACTED]");

  return new AppError(`AI research service error: ${rawMessage}`, 502, "UPSTREAM_ERROR");
};

const generateJsonWithGroqInternal = async (prompt, options, trace, admission) => {
  const client = getGroqClient();
  const model = options.model ?? env.groqModel;

  const maxCompletionTokens = resolveValidatedCompletionTokens(options.maxCompletionTokens);
  const maxRequestTokens = resolveValidatedMaxRequestTokens(options.maxRequestTokens);
  const maxRetries =
    Number.isInteger(options.maxRetries) && options.maxRetries >= 0
      ? options.maxRetries
      : MAX_RETRIES;

  // Optional per-request reasoning-effort control (`reasoning_effort`).
  // Lowering the effort reduces the hidden reasoning tokens a reasoning
  // model spends inside the completion budget. When omitted the request is
  // unchanged (the provider default applies).
  const reasoningEffort = VALID_REASONING_EFFORTS.has(options.reasoningEffort)
    ? options.reasoningEffort
    : null;

  const messages = Array.isArray(options.messages) && options.messages.length > 0
    ? options.messages
    : [
        ...(typeof options.systemPrompt === "string" && options.systemPrompt.trim()
          ? [{ role: "system", content: options.systemPrompt }]
          : []),
        { role: "user", content: prompt }
      ];

  trace.maxCompletionTokens = maxCompletionTokens;
  const budgetEstimate = validateGroqRequestBudget({
    messages,
    maxCompletionTokens,
    maxRequestTokens,
    tokenizer: options.tokenizer ?? null
  });
  trace.estimatedInputTokens = budgetEstimate.estimatedInputTokens;
  trace.estimationMethod = budgetEstimate.estimationMethod === "tokenizer" ? "tokenizer" : "conservative_chars";
  trace.maxCompletionTokens = maxCompletionTokens;
  const limiter = options.tpmLimiter ?? getActiveGroqTpmLimiter();

  const requestBody = {
    model,
    temperature: 0.2,
    response_format: {
      type: "json_object"
    },
    messages,
    max_completion_tokens: maxCompletionTokens
  };
  if (reasoningEffort !== null) {
    requestBody.reasoning_effort = reasoningEffort;
  }

  const context = workflowStorage.getStore();
  const deadline = options.deadline ?? context?.deadline ?? null;
  const requestDeadline = context?.requestDeadline ?? null;
  try {
    const response = await executeWithRetry(
      async () => {
        workflowTimeLeft(deadline, requestDeadline, 500);
        let reservation;
        try {
          reservation = limiter.reserveTokens({ tokens: budgetEstimate.totalEstimatedTokens });
        } catch (error) {
          // Only the atomic admission site can attest to a refusal. The same
          // public code can also escape after an earlier dispatched attempt.
          if (trace.attemptCount === 0 && error instanceof AppError && error.code === "GROQ_TPM_CAPACITY_EXCEEDED") {
            admission.refusal = error;
            admission.messages = messages;
            admission.budget = budgetEstimate;
          }
          throw error;
        }
        try {
          const state = typeof limiter.getState === "function" ? limiter.getState() : null;
          logger.info("groq_tpm_reserved", {
            estimatedTokens: budgetEstimate.totalEstimatedTokens,
            reservedTokens: reservation.tokens,
            ...(state
              ? {
                  usedTokens: state.usedTokens,
                  availableTokens: state.availableTokens,
                  tpmLimit: state.tpmLimit,
                  activeReservations: state.activeReservations
                }
              : {})
          });
        } catch {
          // Logging failures must never alter Groq request behavior.
        }
        const attemptAbort = new AbortController();
        let abortTimer;
        const onRequestAbort = () => attemptAbort.abort(requestDeadline.signal.reason);
        requestDeadline?.signal.addEventListener("abort", onRequestAbort, { once: true });
        let dispatched = false;

        try {
          const attemptTimeout = Math.min(DEFAULT_TIMEOUT_MS, workflowTimeLeft(deadline, requestDeadline, 500));
          // Cover the complete SDK call, including body consumption after headers.
          abortTimer = setTimeout(() => attemptAbort.abort(), attemptTimeout);
          dispatched = true;
          const sdkStarted = diagnosticNow();
          trace.attemptCount++;
          let attemptResponse;
          try {
          const sdkWork = Promise.resolve(client.chat.completions.create(
            requestBody,
            {
              timeout: attemptTimeout,
              signal: attemptAbort.signal
            }
          )).then((response) => {
            const actual = response?.usage?.total_tokens;
            if (typeof actual === "number" && Number.isInteger(actual) && Number.isFinite(actual) && actual >= 0) {
              limiter.reconcileTokens(reservation.id, actual);
            }
            return response;
          });
          attemptResponse = await waitForSignal(sdkWork, attemptAbort.signal);
          workflowTimeLeft(deadline, requestDeadline);
          diagnostic("provider_attempt", { provider: "groq", operation: "other_endpoint", attempt: trace.attemptCount, outcome: "success", durationMs: diagnosticElapsed(sdkStarted) });
          } catch (error) {
            diagnostic("provider_attempt", { provider: "groq", operation: "other_endpoint", attempt: trace.attemptCount, outcome: "failure", durationMs: diagnosticElapsed(sdkStarted), statusCode: error?.status ?? error?.statusCode });
            throw error;
          }
          const actualTotalTokens = attemptResponse?.usage?.total_tokens;
          if (
            typeof actualTotalTokens === "number" &&
            Number.isFinite(actualTotalTokens) &&
            Number.isInteger(actualTotalTokens) &&
            actualTotalTokens >= 0
          ) {
            try {
              const state = typeof limiter.getState === "function" ? limiter.getState() : null;
              logger.info("groq_tpm_reconciled", {
                totalTokens: actualTotalTokens,
                ...(state
                  ? {
                      usedTokens: state.usedTokens,
                      availableTokens: state.availableTokens,
                      tpmLimit: state.tpmLimit,
                      activeReservations: state.activeReservations
                    }
                  : {})
              });
            } catch {
              // Logging failures must never alter Groq request behavior.
            }
          }
          return attemptResponse;
        } catch (error) {
          if (!dispatched) {
            limiter.releaseTokens(reservation.id);
          }
          // groq-sdk error classes do not set `name`, so its timeout/abort
          // errors cannot be classified by shape. Detect our own abort
          // directly and map it onto the existing timeout AppError path.
          if (attemptAbort.signal.aborted) {
            requestDeadline?.assertActive();
            throw new AppError("AI research request timed out. Please try again.", 504, "REQUEST_TIMEOUT");
          }
          throw error;
        } finally {
          clearTimeout(abortTimer);
          requestDeadline?.signal.removeEventListener("abort", onRequestAbort);
        }
      },
      maxRetries,
      INITIAL_RETRY_DELAY_MS,
      deadline,
      requestDeadline
    );

    trace.usageAvailable = Boolean(response.usage);
    if (response.usage) {
      trace.promptTokens = response.usage.prompt_tokens;
      trace.completionTokens = response.usage.completion_tokens;
      trace.totalTokens = response.usage.total_tokens;
    }
    const text = response.choices?.[0]?.message?.content ?? "";

    // Capture and log token usage for observability (safe to log, no sensitive data).
    // Every successful completion generates a record. Logging failures never affect the response.
    try {
      const usage = response.usage;
      if (usage) {
        logger.info("groq_usage", {
          model: response.model ?? model,
          usageAvailable: true,
          promptTokens: usage.prompt_tokens ?? null,
          completionTokens: usage.completion_tokens ?? null,
          totalTokens: usage.total_tokens ?? null,
          reasoningTokens: usage.completion_tokens_details?.reasoning_tokens ?? null,
          cachedTokens: usage.prompt_tokens_details?.cached_tokens ?? null
        });
      } else {
        logger.info("groq_usage", {
          model: response.model ?? model,
          usageAvailable: false
        });
      }
    } catch {
      // Logging failures must never cause a successful Groq completion to fail.
    }

    try {
      // Reconciliation happens before content validation: the provider has
      // consumed the reported tokens even when this output cannot be used.
      // The SDK documents "length" as a token-limit termination. Tool/function
      // finishes are also not completed JSON reports. Missing/null remains
      // compatible with providers and existing responses that omit metadata.
      const finishReason = response.choices?.[0]?.finish_reason;
      if (finishReason !== undefined && finishReason !== null && finishReason !== "stop") {
        throw new AppError(
          finishReason === "length" ? "AI service returned an incomplete response." : "AI service returned an unsupported completion outcome.",
          502,
          "JSON_EXTRACTION_FAILED"
        );
      }
      const parsed = extractFirstJsonObject(text);
      diagnostic("research_validation", { stage: "parse", outcome: "success" });
      return parsed;
    } catch (error) {
      diagnostic("research_validation", { stage: "parse", outcome: "failure", reason: "json" });
      throw error;
    }
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw formatGroqError(error);
  }
};

export const generateJsonWithGroq = async (prompt, options = {}) => {
  const started = diagnosticNow();
  const model = options.model ?? env.groqModel;
  const trace = { attemptCount: 0, model: model === "openai/gpt-oss-120b" ? model : "other" };
  const admission = {};
  try {
    const result = await generateJsonWithGroqInternal(prompt, options, trace, admission);
    const context = workflowStorage.getStore();
    workflowTimeLeft(options.deadline ?? context?.deadline, context?.requestDeadline);
    diagnostic("groq_generation", { ...trace, outcome: "success", durationMs: diagnosticElapsed(started) });
    return result;
  } catch (error) {
    diagnostic("groq_generation", { ...trace, estimatedInputTokens: trace.estimatedInputTokens ?? error?.estimatedInputTokens, outcome: "failure", durationMs: diagnosticElapsed(started), reason: diagnosticReason(error), retryAfterSeconds: error?.retryAfterSeconds });
    // Outside the retry loop. The graph supplies this only for its sole correction.
    if (admission.refusal === error && trace.attemptCount === 0 && options.onCorrectionRefusal) {
      return options.onCorrectionRefusal(admission, workflowStorage.getStore());
    }
    throw error;
  }
};
