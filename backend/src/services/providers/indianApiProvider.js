import { diagnostic, diagnosticNow, diagnosticElapsed, diagnosticReason } from "../../utils/diagnostics.js";
import { env } from "../../config/env.js";
import { assertActiveIndianApiConfiguration } from "./indianApiConfiguration.js";
import { AppError } from "../../utils/appError.js";
import { logger } from "../../utils/logger.js";
import { waitForSignal, delayWithSignal, createRequestDeadline, requestTimeoutError } from "../../utils/requestDeadline.js";

export const FINANCIAL_PROVIDER_SOURCE = "IndianAPI";

const REQUEST_TIMEOUT_MS = 8000;
const MAX_RETRIES = 2;
const INITIAL_RETRY_DELAY_MS = 500;

const safeRetryLog = (meta) => {
  try {
    logger.warn("financial_provider_retry", meta);
  } catch {
    // Logging failures must never interrupt retries or alter provider behavior.
  }
};

const isTimeoutError = (error) =>
  error?.name === "AbortError" || error?.name === "TimeoutError";

const isRetryableNetworkError = (error) => {
  const code = error?.code ?? error?.cause?.code ?? "";

  return (
    isTimeoutError(error) ||
    code === "ECONNRESET" ||
    code === "ETIMEDOUT" ||
    code === "ENOTFOUND" ||
    code === "EAI_AGAIN" ||
    code === "ECONNREFUSED" ||
    code === "UND_ERR_CONNECT_TIMEOUT"
  );
};

const redactSecrets = (message, apiKey = env.indianApiApiKey) => {
  if (typeof message !== "string") {
    return "Upstream request failed.";
  }

  let clean = message;

  for (const secret of [apiKey, env.indianApiApiKey]) {
    if (typeof secret === "string" && secret.length > 0) {
      clean = clean.replaceAll(secret, "[REDACTED]");
    }
  }

  clean = clean.replace(/("?x-api-key"?\s*[:=]\s*"?)[^\s,;"}]+("?)/gi, "$1[REDACTED]$2");
  clean = clean.replace(/((?:api_?key)\s*[:=]\s*"?)[^\s&",;}]+("?)/gi, "$1[REDACTED]$2");
  return clean;
};

const flattenErrorText = (value) => {
  if (typeof value === "string") {
    return value.trim();
  }
  if (Array.isArray(value)) {
    return value.map(flattenErrorText).filter(Boolean).join(" ");
  }
  if (value && typeof value === "object") {
    return [value.message, value.error, value.detail, value.code]
      .map(flattenErrorText)
      .filter(Boolean)
      .join(" ");
  }
  return "";
};

const API_FAILURE_MESSAGE_PATTERN =
  /\b(?:api\s*error|unauthorized|invalid\s+api[\s_-]?key|authentication\s+failed|rate\s+limit(?:\s+exceeded)?|quota\s+exceeded|credits?\s+exhausted|subscription\s+required)\b/i;

const isApiErrorPayload = (data) => {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return false;
  }

  if (data.error || data.errors) {
    return true;
  }

  if (data.status === "error" || data.success === false) {
    return true;
  }

  const messageText = [data.message, data.detail]
    .filter((v) => typeof v === "string")
    .join(" ");

  if (messageText) {
    return API_FAILURE_MESSAGE_PATTERN.test(messageText);
  }

  return false;
};

const getApiErrorCode = (data) => {
  const message = [
    flattenErrorText(data?.error),
    flattenErrorText(data?.errors),
    flattenErrorText(data?.detail),
    flattenErrorText(data?.message)
  ]
    .filter(Boolean)
    .join(" ");

  if (/\b(?:subscription\s+required|upgrade\s+your\s+plan|not\s+available\s+under\s+your\s+current\s+subscription)\b/i.test(message)) {
    return "SUBSCRIPTION_REQUIRED";
  }

  if (/api[\s_-]?key|unauthorized|authentication|forbidden/i.test(message)) {
    return "AUTH_ERROR";
  }

  if (/rate[\s_-]?limit|quota|credits?\s+exhausted/i.test(message)) {
    return "RATE_LIMIT_EXCEEDED";
  }

  return "FINANCIAL_PROVIDER_ERROR";
};

const readResponseTextWithSignal = async (response, signal) => {
  if (!signal) {
    return response.text();
  }
  if (signal.aborted) {
    const abortError = new Error("The operation was aborted.");
    abortError.name = "AbortError";
    throw abortError;
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      const abortError = new Error("The operation was aborted.");
      abortError.name = "AbortError";
      reject(abortError);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve()
      .then(() => response.text())
      .then(
        (text) => {
          signal.removeEventListener("abort", onAbort);
          resolve(text);
        },
        (err) => {
          signal.removeEventListener("abort", onAbort);
          reject(err);
        }
      );
  });
};

const parseResponseBody = async (response, signal, trace) => {
  trace.phase = "body";
  const started = diagnosticNow();
  let text;
  try { text = await readResponseTextWithSignal(response, signal); }
  finally { trace.bodyMs = diagnosticElapsed(started); }
  trace.phase = "parse";

  if (!text.trim()) {
    throw new AppError(
      "IndianAPI returned an empty response.",
      502,
      "MALFORMED_PROVIDER_RESPONSE"
    );
  }

  const parseStarted = diagnosticNow();
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError(
      "IndianAPI returned malformed JSON.",
      502,
      "MALFORMED_PROVIDER_RESPONSE"
    );
  } finally { trace.parseMs = diagnosticElapsed(parseStarted); }
};

/**
 * Makes an authenticated IndianAPI request.
 *
 * This transport accepts JSON objects and arrays because IndianAPI
 * endpoints may return different response structures.
 *
 * No live request is made until a caller invokes this function.
 */
const fetchIndianApiEndpointInternal = async (
  path,
  parameters = {},
  options = {},
  trace
) => {
  const apiKey = env.indianApiApiKey;
  const baseUrl = env.indianApiBaseUrl;

  if (!apiKey) {
    throw new AppError(
      "INDIANAPI_API_KEY is not configured.",
      500,
      "FINANCIAL_PROVIDER_NOT_CONFIGURED"
    );
  }

  if (!baseUrl) {
    throw new AppError(
      "INDIANAPI_BASE_URL is not configured.",
      500,
      "FINANCIAL_PROVIDER_NOT_CONFIGURED"
    );
  }

  if (typeof path !== "string" || !path.trim()) {
    throw new AppError(
      "IndianAPI endpoint path is invalid.",
      500,
      "INVALID_PROVIDER_ENDPOINT"
    );
  }

  let url;

  try {
    const normalizedPath = path.trim().replace(/^\/+/, "");
    url = new URL(normalizedPath, `${baseUrl}/`);

    for (const [key, value] of Object.entries(parameters)) {
      if (value !== null && value !== undefined && value !== "") {
        url.searchParams.set(key, String(value));
      }
    }
  } catch {
    throw new AppError(
      "IndianAPI endpoint configuration is invalid.",
      500,
      "INVALID_PROVIDER_ENDPOINT"
    );
  }

  const timeoutMs = Number.isFinite(options.timeoutMs)
    ? Math.max(1, options.timeoutMs)
    : REQUEST_TIMEOUT_MS;
  const maxRetries =
    Number.isInteger(options.maxRetries) && options.maxRetries >= 0
      ? options.maxRetries
      : MAX_RETRIES;
  const operationDeadline = options.operationDeadline ?? null;

  let attempt = 0;

  while (attempt <= maxRetries) {
    operationDeadline?.assertActive();
    let timeoutId;
    let operationAbort;
    const attemptStarted = diagnosticNow();
    let emitted = false;
    let statusCode;
    let attemptOutcome = "failure";
    trace.phase = "headers";
    trace.bodyMs = undefined;
    trace.parseMs = undefined;
    trace.headerMs = undefined;
    const finishAttempt = () => {
      if (emitted || !trace.dispatchedThisAttempt) return;
      emitted = true;
      diagnostic("provider_attempt", { provider: "indianapi", operation: trace.operation, attempt: trace.attemptCount,
        outcome: attemptOutcome, durationMs: diagnosticElapsed(attemptStarted), headerMs: trace.headerMs,
        bodyMs: trace.bodyMs, parseMs: trace.parseMs, statusCode,
        ...(trace.timedOut ? { timeoutPhase: trace.phase } : {}) });
    };
    trace.dispatchedThisAttempt = false;
    trace.timedOut = false;

    try {
      const controller = new AbortController();
      operationAbort = () => controller.abort(operationDeadline.signal.reason);
      operationDeadline?.signal.addEventListener("abort", operationAbort, { once: true });
      operationDeadline?.assertActive();
      let response;

      timeoutId = setTimeout(
        () => controller.abort(),
        Math.min(timeoutMs, operationDeadline?.remainingMs() ?? Infinity)
      );

      let data;
      try {
        trace.dispatchedThisAttempt = true;
        trace.attemptCount++;
        response = await waitForSignal(fetch(url, {
          method: "GET",
          headers: {
            Accept: "application/json",
            "X-Api-Key": apiKey
          },
          signal: controller.signal
        }), controller.signal);

        trace.headerMs = diagnosticElapsed(attemptStarted);
        statusCode = response.status;
        if (response.status === 401 || response.status === 403) {
          throw new AppError(
            "IndianAPI authentication failed. Check the API key and subscription host.",
            500,
            "AUTH_ERROR"
          );
        }

        if (response.status === 429) {
          throw new AppError(
            "IndianAPI rate limit or available credits have been exceeded.",
            429,
            "RATE_LIMIT_EXCEEDED"
          );
        }

        if (response.status === 402) {
          throw new AppError(
            "IndianAPI subscription does not permit this request.",
            402,
            "SUBSCRIPTION_REQUIRED"
          );
        }

        if (response.status >= 400 && response.status < 500) {
          throw new AppError(
            `IndianAPI rejected the request (HTTP ${response.status}).`,
            response.status,
            "FINANCIAL_PROVIDER_REQUEST_REJECTED"
          );
        }

        if (response.status >= 500) {
          if (attempt < maxRetries) {
            attempt += 1;
            const delayMs = INITIAL_RETRY_DELAY_MS * 2 ** (attempt - 1);
            clearTimeout(timeoutId);
            timeoutId = undefined;
            safeRetryLog({
              provider: FINANCIAL_PROVIDER_SOURCE,
              attempt,
              maxAttempts: maxRetries + 1,
              errorCode: "HTTP_5XX",
              ...(response.status >= 500 && response.status <= 599
                ? { statusCode: response.status }
                : {}),
              delayMs
            });
            finishAttempt();
            if (operationDeadline && delayMs >= operationDeadline.remainingMs()) {
              diagnostic("provider_retry_diagnostic", { provider: "indianapi", operation: trace.operation, attempt: trace.attemptCount, reason: "retry_suppressed" });
              throw requestTimeoutError();
            }
            await delayWithSignal(delayMs, operationDeadline?.signal);
            continue;
          }

          throw new AppError(
            `IndianAPI is temporarily unavailable (HTTP ${response.status}).`,
            502,
            "FINANCIAL_PROVIDER_UNAVAILABLE"
          );
        }

        if (!response.ok) {
          throw new AppError(
            "IndianAPI returned an unsuccessful response.",
            502,
            "FINANCIAL_PROVIDER_ERROR"
          );
        }

        data = await parseResponseBody(response, controller.signal, trace);
      } finally {
        if (timeoutId) {
          clearTimeout(timeoutId);
          timeoutId = undefined;
        }
      }

      if (
        data === null ||
        (typeof data !== "object")
      ) {
        throw new AppError(
          "IndianAPI returned an unsupported response structure.",
          502,
          "MALFORMED_PROVIDER_RESPONSE"
        );
      }

      if (isApiErrorPayload(data)) {
        const code = getApiErrorCode(data);

        if (code === "AUTH_ERROR") {
          throw new AppError(
            "IndianAPI authentication failed.",
            500,
            code
          );
        }

        if (code === "SUBSCRIPTION_REQUIRED") {
          throw new AppError(
            "IndianAPI subscription does not permit this request.",
            402,
            code
          );
        }

        if (code === "RATE_LIMIT_EXCEEDED") {
          throw new AppError(
            "IndianAPI rate limit or available credits have been exceeded.",
            429,
            code
          );
        }

        throw new AppError(
          "IndianAPI reported an upstream API error.",
          502,
          code
        );
      }

      attemptOutcome = "success";
      return data;
    } catch (error) {
      operationDeadline?.assertActive();
      trace.timedOut = isTimeoutError(error);
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = undefined;
      }

      if (error instanceof AppError) {
        throw error;
      }

      if (isRetryableNetworkError(error) && attempt < maxRetries) {
        attempt += 1;
        const delayMs = INITIAL_RETRY_DELAY_MS * 2 ** (attempt - 1);
        safeRetryLog({
          provider: FINANCIAL_PROVIDER_SOURCE,
          attempt,
          maxAttempts: maxRetries + 1,
          errorCode: isTimeoutError(error) ? "FINANCIAL_PROVIDER_TIMEOUT" : "NETWORK_ERROR",
          delayMs
        });
        finishAttempt();
        if (operationDeadline && delayMs >= operationDeadline.remainingMs()) {
          diagnostic("provider_retry_diagnostic", { provider: "indianapi", operation: trace.operation, attempt: trace.attemptCount, reason: "retry_suppressed" });
          throw requestTimeoutError();
        }
        await delayWithSignal(delayMs, operationDeadline?.signal);
        continue;
      }

      if (isTimeoutError(error)) {
        throw new AppError(
          "IndianAPI request timed out.",
          504,
          "FINANCIAL_PROVIDER_TIMEOUT"
        );
      }

      const message = redactSecrets(error?.message ?? "Upstream request failed.", apiKey);

      throw new AppError(
        `IndianAPI fetch failed: ${message}`,
        502,
        "FINANCIAL_PROVIDER_ERROR"
      );
    } finally { if (operationAbort) operationDeadline?.signal.removeEventListener("abort", operationAbort); finishAttempt(); }
  }

  throw new AppError(
    "IndianAPI request failed after retries.",
    502,
    "FINANCIAL_PROVIDER_UNAVAILABLE"
  );
};

export const fetchIndianApiEndpoint = async (path, parameters = {}, options = {}) => {
  assertActiveIndianApiConfiguration();
  const started = diagnosticNow();
  const normalized = typeof path === "string" ? path.replace(/^\/+/, "") : "";
  const trace = { operation: normalized === "industry_search" ? "industry_search" : normalized === "stock" ? "stock" : "other_endpoint", attemptCount: 0 };
  const retries = Number.isInteger(options.maxRetries) && options.maxRetries >= 0 ? options.maxRetries : MAX_RETRIES;
  const attemptTimeout = Number.isFinite(options.timeoutMs) ? Math.max(1, options.timeoutMs) : REQUEST_TIMEOUT_MS;
  const backoffBudget = INITIAL_RETRY_DELAY_MS * (2 ** Math.min(retries, 31) - 1);
  const operationBudget = Math.min(2147483647, attemptTimeout * (retries + 1) + backoffBudget + 1000);
  const ownedDeadline = options.operationDeadline ? null : createRequestDeadline(operationBudget);
  try {
    const result = await fetchIndianApiEndpointInternal(path, parameters, { ...options, operationDeadline: options.operationDeadline ?? ownedDeadline }, trace);
    diagnostic("provider_operation", { provider: "indianapi", operation: trace.operation, outcome: "success", durationMs: diagnosticElapsed(started), attemptCount: trace.attemptCount });
    return result;
  } catch (error) {
    diagnostic("provider_operation", { provider: "indianapi", operation: trace.operation, outcome: "failure", durationMs: diagnosticElapsed(started), attemptCount: trace.attemptCount, reason: diagnosticReason(error) });
    throw error;
  } finally { ownedDeadline?.dispose(); }
};
