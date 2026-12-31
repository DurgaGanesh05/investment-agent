export const INVALID_RESEARCH_RESPONSE_MESSAGE = "Research service returned an invalid or incomplete report.";

export const getResearchErrorMessage = (error) => {
  const data = error?.response?.data;
  if (data?.code === "GROQ_TPM_CAPACITY_EXCEEDED") {
    const seconds = data.retryAfterSeconds;
    if (Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 86400) {
      return `AI research is temporarily at capacity. Try again manually in about ${seconds} seconds; capacity may still be limited.`;
    }
    return "AI research is temporarily at capacity. Please try again manually later; capacity may still be limited.";
  }
  if (typeof data?.message === "string" && data.message.trim()) return data.message;
  if (error?.message === INVALID_RESEARCH_RESPONSE_MESSAGE) return "The research service returned an invalid or incomplete report. Please try again.";
  if (error?.code === "ECONNABORTED" || error?.message === "Network Error") return "Unable to reach the research service. Please try again.";
  return "Unable to analyze company. Please try again.";
};

const titles = new Map([
  ["API_RATE_LIMIT_EXCEEDED", "Request limit reached"],
  ["GROQ_TPM_CAPACITY_EXCEEDED", "Research capacity reached"],
  ["RATE_LIMIT_EXCEEDED", "Provider rate limit reached"],
  ["UPSTREAM_TPM_LIMIT_EXCEEDED", "Provider capacity reached"],
  ["REQUEST_TIMEOUT", "Research timed out"],
  ["FINANCIAL_PROVIDER_TIMEOUT", "Financial provider timed out"],
  ["AMBIGUOUS_COMPANY", "Which company did you mean?"],
  ["INVALID_INPUT", "Check the company name"],
  ["INVALID_COMPANY_INPUT", "Check the company name"],
  ["COMPANY_NOT_FOUND", "Company not found"],
  ["FINANCIAL_DATA_INCOMPLETE", "Incomplete financial data"],
  ["SCHEMA_VALIDATION_FAILED", "Report validation failed"],
  ["JSON_EXTRACTION_FAILED", "Incomplete report"],
  ["UNSUPPORTED_FINANCIAL_CLAIM", "Financial claims could not be verified"],
  ["UNSUPPORTED_EVENT_STATUS_CLAIM", "Evidence check failed"]
]);

export function describeResearchError(error) {
  const data = error?.response?.data;
  const code = data?.code;
  let title = titles.get(code) ?? "Research unavailable";
  if (!error?.response) {
    if (error?.code === "ECONNABORTED" || error?.code === "ETIMEDOUT") title = "Research timed out";
    else if (error?.message === "Network Error" || error?.code === "ERR_NETWORK") title = "Connection interrupted";
    else if (error?.message === INVALID_RESEARCH_RESPONSE_MESSAGE) title = "Report validation failed";
  }
  const seconds = data?.retryAfterSeconds;
  const timedLimit = code === "API_RATE_LIMIT_EXCEEDED" || code === "RATE_LIMIT_EXCEEDED";
  const candidates = code === "AMBIGUOUS_COMPANY" && Array.isArray(data.candidates)
    ? data.candidates.slice(0, 20).map(candidate =>
        [candidate?.canonicalName, candidate?.ticker, candidate?.exchange, candidate?.shareClass]
          .filter(field => typeof field === "string" && field.trim() && field.length <= 120)
          .join(" · ")
      ).filter(Boolean)
    : [];
  return {
    title,
    message: getResearchErrorMessage(error),
    retryAfter: timedLimit && Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 86400 ? seconds : null,
    candidates
  };
}
