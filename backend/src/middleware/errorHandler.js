import { logger, redactSecrets } from "../utils/logger.js";
import { getRequestId } from "../utils/requestContext.js";

const PUBLIC_ERROR_CODES = new Set([
  "AMBIGUOUS_COMPANY",
  "API_RATE_LIMIT_EXCEEDED",
  "AUTH_ERROR",
  "COMPANY_NOT_FOUND",
  "FINANCIAL_DATA_INCOMPLETE",
  "FINANCIAL_DATA_NOT_FOUND",
  "FINANCIAL_PROVIDER_TIMEOUT",
  "FINANCIAL_PROVIDER_UNAVAILABLE", "FINANCIAL_PROVIDER_ERROR", "FINANCIAL_PROVIDER_REQUEST_REJECTED", "MALFORMED_PROVIDER_RESPONSE",
  "INVALID_INPUT", "INVALID_COMPANY_INPUT", "INVALID_TICKER_INPUT",
  "GROQ_TPM_CAPACITY_EXCEEDED",
  "PROVIDER_IDENTITY_MISMATCH",
  "PROVIDER_IDENTITY_UNVERIFIED",
  "RATE_LIMIT_EXCEEDED",
  "REQUEST_TOKEN_BUDGET_EXCEEDED",
  "REQUEST_TIMEOUT",
  "MODEL_UNAVAILABLE", "CONNECTION_ERROR", "UPSTREAM_BAD_REQUEST", "UPSTREAM_ERROR",
  "JSON_EXTRACTION_FAILED", "SCHEMA_VALIDATION_FAILED", "UNSUPPORTED_FINANCIAL_CLAIM", "UNSUPPORTED_EVENT_STATUS_CLAIM",
  "SUBSCRIPTION_REQUIRED",
  "UNSUPPORTED_MARKET",
  "UPSTREAM_PAYLOAD_TOO_LARGE",
  "UPSTREAM_TPM_LIMIT_EXCEEDED"
]);

const PUBLIC_MESSAGES = {
  INVALID_INPUT: "Enter a valid company name or ticker.", INVALID_COMPANY_INPUT: "Enter a valid company name or ticker.", INVALID_TICKER_INPUT: "Enter a valid ticker.",
  AMBIGUOUS_COMPANY: "Multiple companies or listings match this input.", COMPANY_NOT_FOUND: "No company or ticker could be verified for this input.",
  UNSUPPORTED_MARKET: "This company is outside the supported market.",
  PROVIDER_IDENTITY_MISMATCH: "The company or listing could not be verified safely.", PROVIDER_IDENTITY_UNVERIFIED: "The company or listing could not be verified safely.",
  FINANCIAL_DATA_INCOMPLETE: "The financial data is incomplete for this request.", FINANCIAL_DATA_NOT_FOUND: "Financial data was not found for this request.",
  FINANCIAL_PROVIDER_TIMEOUT: "The financial data provider timed out. Please try again.",
  FINANCIAL_PROVIDER_UNAVAILABLE: "The financial data provider is temporarily unavailable.", FINANCIAL_PROVIDER_ERROR: "The financial data provider is temporarily unavailable.",
  FINANCIAL_PROVIDER_REQUEST_REJECTED: "The financial data provider could not verify this request.", MALFORMED_PROVIDER_RESPONSE: "The data provider returned an invalid response.",
  REQUEST_TIMEOUT: "Request timed out. Please try again.", API_RATE_LIMIT_EXCEEDED: "Too many requests. Please try again shortly.",
  GROQ_TPM_CAPACITY_EXCEEDED: "AI service token-per-minute capacity is temporarily exhausted. Please try again shortly.", RATE_LIMIT_EXCEEDED: "A service is temporarily rate limited. Please try again later.",
  REQUEST_TOKEN_BUDGET_EXCEEDED: "The research request exceeds the available size limit.", UPSTREAM_TPM_LIMIT_EXCEEDED: "The AI service could not accept this request at its current capacity.",
  UPSTREAM_PAYLOAD_TOO_LARGE: "The AI service could not accept this request because it was too large.",
  JSON_EXTRACTION_FAILED: "The AI service returned an invalid or incomplete response.", SCHEMA_VALIDATION_FAILED: "The AI service returned an invalid or incomplete response.",
  UNSUPPORTED_FINANCIAL_CLAIM: "The report could not be verified against the financial data.", UNSUPPORTED_EVENT_STATUS_CLAIM: "The report could not be verified against the available evidence.",
  MODEL_UNAVAILABLE: "The AI service is temporarily unavailable.", CONNECTION_ERROR: "The AI service is temporarily unavailable.",
  UPSTREAM_BAD_REQUEST: "The AI service could not accept this request.", UPSTREAM_ERROR: "The AI service encountered an error. Details [REDACTED].",
  AUTH_ERROR: "A service could not authenticate the request.", SUBSCRIPTION_REQUIRED: "The data service subscription does not permit this request."
};

const safeText = (value, pattern, max = 120) => {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text && text.length <= max && pattern.test(text) && redactSecrets(text) === text ? text : null;
};
const safeTicker = (value) => safeText(value, /^[A-Za-z0-9]+(?:[-.][A-Za-z0-9]+)*$/, 24);
const safeName = (value) => safeText(value, /^[\p{L}\p{N} .,&'()\-]+$/u);
const safeExchange = (value) => value === "NSE" || value === "BSE" ? value : null;

export const publicCompanyCandidates = candidates => candidates
  .filter((candidate) => candidate && typeof candidate === "object")
  .slice(0, 20)
  .map((candidate) => {
    const ticker = safeTicker(candidate.ticker);
    const exchange = safeExchange(candidate.exchange);
    const nseTicker = safeTicker(candidate.nseTicker);
    const bseTicker = safeTicker(candidate.bseTicker);

    return {
      canonicalName: safeName(candidate.canonicalName),
      ticker: ticker ?? nseTicker ?? bseTicker ?? null,
      exchange:
        exchange ??
        (ticker
          ? null
          : nseTicker
            ? "NSE"
            : bseTicker
              ? "BSE"
              : null),
      ...(nseTicker !== null ? { nseTicker } : {}),
      ...(bseTicker !== null ? { bseTicker } : {}),
      shareClass: safeName(candidate.shareClass)
    };
  });

export const errorHandler = (err, req, res, _next) => {
  const candidateRequestId = getRequestId() ?? (typeof req?.requestId === "string" ? req.requestId : null);
  const requestId = safeText(candidateRequestId, /^[A-Za-z0-9._-]{8,64}$/, 64);
  const reqMethod = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].includes(req?.method) ? req.method : undefined;
  const reqPath = req?.path === "/research" ? "/research" : typeof req?.path === "string" && req.path.startsWith("/financial-data/") ? "/financial-data/:ticker" : undefined;

  // Handle request body size limit exceeded
  if (err.type === "entity.too.large") {
    logger.warn("api_error", {
      requestId,
      statusCode: 413,
      errorCode: "PAYLOAD_TOO_LARGE",
      isOperational: true,
      method: reqMethod,
      path: reqPath,
      message: "Request body exceeds allowed size limit."
    });
    return res.status(413).json({
      status: "ERROR",
      code: "PAYLOAD_TOO_LARGE",
      message: "Request body exceeds allowed size limit.",
      ...(requestId ? { requestId } : {})
    });
  }

  // Handle malformed JSON in request body
  if (err.type === "entity.parse.failed" || (err instanceof SyntaxError && ("body" in err || err.status === 400))) {
    logger.warn("api_error", {
      requestId,
      statusCode: 400,
      errorCode: "INVALID_JSON",
      isOperational: true,
      method: reqMethod,
      path: reqPath,
      message: "Invalid JSON format in request body."
    });
    return res.status(400).json({
      status: "ERROR",
      code: "INVALID_JSON",
      message: "Invalid JSON format in request body.",
      ...(requestId ? { requestId } : {})
    });
  }

  const rawStatusCode = Number(err.statusCode ?? err.status);
  const statusCode = Number.isInteger(rawStatusCode) && rawStatusCode >= 400 && rawStatusCode <= 599
    ? rawStatusCode
    : 500;

  const isOperational = Boolean(err.isOperational) || statusCode < 500;
  const publicCode = PUBLIC_ERROR_CODES.has(err.code) ? err.code : null;
  const safeMessage = err.code === "GROQ_TPM_CAPACITY_EXCEEDED" && err.capacityPreflight === true
    ? "AI service capacity is temporarily insufficient for even the minimum research request. Please try again later."
    : PUBLIC_MESSAGES[publicCode] ?? (statusCode < 500 ? "The request could not be processed." : "An unexpected internal server error occurred.");

  if (!isOperational && statusCode >= 500) {
    logger.error("unhandled_api_error", {
      requestId,
      statusCode,
      errorName: "Error",
      errorCode: publicCode ?? "INTERNAL_ERROR",
      isOperational: false,
      method: reqMethod,
      path: reqPath,
      message: safeMessage,
      stackSummary: "Stack details withheld."
    });
  } else if (statusCode >= 500) {
    logger.error("api_error", {
      requestId,
      statusCode,
      errorCode: publicCode ?? "INTERNAL_ERROR",
      isOperational: true,
      method: reqMethod,
      path: reqPath,
      message: safeMessage
    });
  } else {
    logger.warn("api_error", {
      requestId,
      statusCode,
      errorCode: publicCode ?? "INTERNAL_ERROR",
      isOperational: true,
      method: reqMethod,
      path: reqPath,
      message: safeMessage
    });
  }

  const response = {
    status: "ERROR",
    message: safeMessage,
    ...(requestId ? { requestId } : {})
  };

  if (PUBLIC_ERROR_CODES.has(err.code)) {
    response.code = err.code;
  }

  if (err.code === "FINANCIAL_DATA_INCOMPLETE") {
    if (safeTicker(err.ticker)) {
      response.ticker = safeTicker(err.ticker);
    }
    if (Array.isArray(err.missingFields)) {
      response.missingFields = err.missingFields.slice(0, 50).map(field => safeText(field, /^[A-Za-z0-9_.\[\]]+$/, 120)).filter(Boolean);
    }
  }

  if (err.code === "UNSUPPORTED_MARKET") {
    if (safeName(err.recognizedCompany)) {
      response.recognizedCompany = safeName(err.recognizedCompany);
    }
    if (safeTicker(err.recognizedTicker)) {
      response.recognizedTicker = safeTicker(err.recognizedTicker);
    }
  }

  if (err.code === "AMBIGUOUS_COMPANY" && Array.isArray(err.candidates)) {
    response.candidates = publicCompanyCandidates(err.candidates);
  }

  if (
    (err.code === "API_RATE_LIMIT_EXCEEDED" ||
      err.code === "GROQ_TPM_CAPACITY_EXCEEDED" ||
      err.code === "RATE_LIMIT_EXCEEDED") &&
    Number.isSafeInteger(err.retryAfterSeconds) &&
    err.retryAfterSeconds > 0
  ) {
    res.set("Retry-After", String(err.retryAfterSeconds));
    response.retryAfterSeconds = err.retryAfterSeconds;
  }

  if (err.code === "GROQ_TPM_CAPACITY_EXCEEDED" && ["initial_generation", "validation_correction"].includes(err.capacityPhase)) {
    response.capacityPhase = err.capacityPhase;
  }

  return res.status(statusCode).json(response);
};
