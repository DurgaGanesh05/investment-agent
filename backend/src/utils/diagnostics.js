import { logger } from "./logger.js";

// Diagnostic metadata is deliberately restricted to these fixed events and fields.
const fields = {
  resolution: ["inputKind", "exchange", "outcome", "reason", "durationMs"],
  discovery: ["stage", "outcome", "reason", "candidateCount", "matchCount"],
  provider_attempt: ["provider", "operation", "attempt", "outcome", "durationMs", "headerMs", "bodyMs", "parseMs", "statusCode", "timeoutPhase"],
  provider_operation: ["provider", "operation", "outcome", "durationMs", "attemptCount", "reason"],
  provider_retry_diagnostic: ["provider", "operation", "attempt", "reason", "delayMs"],
  acquisition: ["stage", "outcome", "durationMs", "reason", "operationId"],
  research_context_cache: ["outcome", "reason", "processId"],
  request_deadline: ["stage", "outcome", "reason"],
  research_validation: ["stage", "outcome", "durationMs", "reason"],
  qualitative_research: ["outcome", "durationMs", "attemptedCount", "successCount", "failureCount"],
  capacity_preflight: ["outcome", "estimatedTokens", "availableTokens", "retryAfterSeconds"],
  groq_generation: ["outcome", "durationMs", "attemptCount", "reason", "model", "estimatedInputTokens", "estimationMethod", "maxCompletionTokens", "promptTokens", "completionTokens", "totalTokens", "usageAvailable", "retryAfterSeconds"]
};
const allowedValues = new Set([
  "company_name", "ticker", "suffixed_ticker", "numeric_exchange_code", "NSE", "BSE", "none",
  "success", "failure", "partial", "hit", "miss", "expired", "joined", "reused", "unavailable",
  "admitted", "no_entry", "configuration_mismatch", "configuration_changed", "financial_missing", "financial_expired", "financial_mismatch", "context_expired", "evidence_expired", "evidence_unavailable", "evidence_partial", "evidence_timestamp_invalid", "evicted", "lru_eviction",
  "search", "selection", "identity", "exchange", "resolution", "capability", "cache", "wait", "adapter", "normalization", "schema", "completeness", "metrics", "input", "output", "correction", "final", "parse", "response", "acquisition", "generation", "disconnected",
  "no_candidates", "no_exact_match", "multiple_matches", "unsupported_market", "identity_mismatch", "exchange_mismatch", "malformed_response", "transport_failure", "other", "timeout", "retry_suppressed", "network", "server", "rate_limit", "local_budget", "local_tpm", "upstream_tpm", "schema", "financial_claim", "required_fields", "json", "unknown",
  "indianapi", "tavily", "groq", "industry_search", "stock", "other_endpoint", "baseline_news", "baseline_finance", "targeted_issuer", "targeted_exchange", "headers", "body", "tokenizer", "conservative_chars", "openai/gpt-oss-120b"
]);

const narrativeCategories = new Set([
  "UNSUPPORTED_FINANCIAL_AVAILABILITY", "UNSUPPORTED_FINANCIAL_GUARANTEE",
  "UNSUPPORTED_STATEMENT_BASIS", "UNSUPPORTED_BANKING_DEFINITION", "ISSUER_IDENTITY_MISMATCH",
  "UNSUPPORTED_INVESTMENT_ACTION", "UNSUPPORTED_PEER_CLAIM", "UNSUPPORTED_VALUATION_CLASSIFICATION",
  "FINANCIAL_NUMBER", "AMBIGUOUS_NUMBER", "NARRATIVE_LIMIT_EXCEEDED"
]);
const matcherReasons = new Set([
  "unsupported_historical_direction", "directional_projection_claim", "historical_period_not_available",
  "no_verified_facts_available", "unsupported_numeric_claim", "unsupported_reporting_basis_claim"
]);
export const isNarrativeRejectionCategory = (category) => narrativeCategories.has(category);
export const isVerifiedFactRejectionReason = (reason) => matcherReasons.has(reason);
// Only paths in the production narrative inventory are eligible. Array indices
// are canonical and capped at the validator's last possible item (127).
const narrativePath = /^(?:overview|industry|investmentThesis|bullCase|bearCase|reasoning|fundamentalAssessment\.(?:businessQuality|competitiveAdvantage|financialHealth)|(?:strengths|risks|keyCatalysts|keyConcerns)\[(?:0|[1-9]\d?|1[01]\d|12[0-7])\])$/u;
// Keep metadata out of the error's serializable properties.
const financialRejections = new WeakMap();

// Only expose a routing key. Keep paths and matcher details private.
export const financialCorrectionCategory = (error) => {
  const rejection = financialRejections.get(error);
  if (rejection?.validatorSource === "verified_fact_matcher") return "VERIFIED_FACT_MISMATCH";
  return rejection?.validationCategory ?? "unknown";
};

export const recordFinancialRejection = (error, { validatorSource, validationCategory, fieldPath, rejectionReason }) => {
  const narrative = validatorSource === "financial_narrative_validator";
  const matcher = validatorSource === "verified_fact_matcher";
  financialRejections.set(error, {
    validatorSource: narrative || matcher ? validatorSource : "unknown",
    validationCategory: narrative && isNarrativeRejectionCategory(validationCategory) ? validationCategory : "unknown",
    fieldPath: (narrative || matcher) && typeof fieldPath === "string" && fieldPath.length <= 48 &&
      narrativePath.exec(fieldPath)?.[0] === fieldPath ? fieldPath : "unknown",
    rejectionReason: matcher && isVerifiedFactRejectionReason(rejectionReason) ? rejectionReason : "unknown"
  });
  return error;
};

export const diagnosticNow = () => process.hrtime.bigint();
export const diagnosticElapsed = (start) => Math.max(0, Number(process.hrtime.bigint() - start) / 1e6);
export const diagnostic = (event, values = {}, validationError) => {
  try {
    const keys = fields[event];
    if (!keys) return;
    const safe = {};
    for (const key of keys) {
      const value = values[key];
      if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1e9) safe[key] = value;
      else if (typeof value === "boolean") safe[key] = value;
      else if (typeof value === "string" && allowedValues.has(value)) safe[key] = value;
    }
    if (event === "research_validation" && safe.outcome === "failure" && safe.reason === "financial_claim") {
      Object.assign(safe, financialRejections.get(validationError));
    }
    logger.info(event, safe);
  } catch {
    // Diagnostics must not affect acquisition or research.
  }
};

export const diagnosticValidationFailure = (stage, error, durationMs) => {
  diagnostic("research_validation", { stage, outcome: "failure", durationMs, reason: diagnosticReason(error) }, error);
};
export const diagnosticReason = (error) => {
  switch (error?.code) {
    case "AMBIGUOUS_COMPANY": return "multiple_matches";
    case "UNSUPPORTED_MARKET": return "unsupported_market";
    case "PROVIDER_IDENTITY_MISMATCH": return "identity_mismatch";
    case "MALFORMED_PROVIDER_RESPONSE": return "malformed_response";
    case "FINANCIAL_PROVIDER_TIMEOUT": case "TIMEOUT_ERROR": case "REQUEST_TIMEOUT": return "timeout";
    case "RATE_LIMIT_EXCEEDED": return "rate_limit";
    case "REQUEST_TOKEN_BUDGET_EXCEEDED": return "local_budget";
    case "GROQ_TPM_CAPACITY_EXCEEDED": return "local_tpm";
    case "UPSTREAM_TPM_LIMIT_EXCEEDED": return "upstream_tpm";
    case "UNSUPPORTED_FINANCIAL_CLAIM": return "financial_claim";
    case "JSON_EXTRACTION_FAILED": return "json";
    case "SCHEMA_VALIDATION_FAILED": return "schema";
    case "UNSUPPORTED_EVENT_STATUS_CLAIM": return "required_fields";
    case "FINANCIAL_PROVIDER_ERROR": case "FINANCIAL_PROVIDER_UNAVAILABLE": case "NETWORK_ERROR": return "transport_failure";
    default: return "other";
  }
};
