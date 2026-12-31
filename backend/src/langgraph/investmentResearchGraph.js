import { diagnostic, diagnosticNow, diagnosticElapsed, diagnosticReason, diagnosticValidationFailure, financialCorrectionCategory } from "../utils/diagnostics.js";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { generateJsonWithGroq, workflowStorage } from "../services/groqService.js";
import { workflowTimeLeft } from "../utils/requestDeadline.js";
import { correctWithCloudflare } from "../services/cloudflareCorrection.js";
import { buildAnalysisPrompt } from "../prompts/researchPrompts.js";
import { AppError } from "../utils/appError.js";
import { logger } from "../utils/logger.js";
import {
  CombinedAnalysisSchema,
  FinalResearchOutputSchema,
  prepareInitialNodeOutput,
  validateNodeOutput
} from "../schemas/researchSchemas.js";
import { buildVerifiedFacts } from "../utils/researchIntegrity.js";
import {
  assertResearchFinancialReadiness,
  assertFinancialDataMatchesResolution
} from "../services/financialDataService.js";
import { calculateFinancialMetrics } from "../services/financialMetricsService.js";
import { normalizeTickerInput } from "../services/companyResolution/companyNameNormalizer.js";

export const WORKFLOW_TIMEOUT_MS = 45000;

// Per-node completion-token caps forwarded to Groq as `max_completion_tokens`
// (D4 max-reduction pass). The configured model (openai/gpt-oss-120b) is a
// reasoning model: reasoning tokens count toward the completion budget, so
// these caps are aggressive and sized against the tightened output contracts:
// Completion-token cap for the single analysis call, forwarded to Groq as
// `max_completion_tokens` (D4 one-call consolidation). The call produces the
// full 13-field research profile; measured per-section completions summed to
// ~1,100-1,300 tokens at "low" reasoning effort (research ~192, fundamental
// ~470-620, thesis ~251, recommendation ~169), so 1600 carries measured
// headroom. The same cap applies to the validation retry.
export const ANALYSIS_COMPLETION_BUDGET = 1600;

// Reasoning effort sent as `reasoning_effort` for every node call (D4
// reasoning-optimization pass). The measured gpt-oss-120b default ("medium")
// spends ~440 reasoning tokens even on trivial JSON tasks, which exhausted
// the aggressive completion budgets; "low" reduces that overhead without
// touching the budgets. The same effort applies to a node's validation retry.
// (The fundamental "medium" experiment was reverted: medium reasoning alone
// consumed the entire 1024-token budget before any JSON was generated.)
export const REASONING_EFFORT = "low";

const GraphState = Annotation.Root({
  company: Annotation(),
  ticker: Annotation(),
  resolution: Annotation(),
  financialData: Annotation(),
  financialMetrics: Annotation(),
  externalResearch: Annotation(),
  overview: Annotation(),
  industry: Annotation(),
  strengths: Annotation(),
  risks: Annotation(),
  fundamentalAssessment: Annotation(),
  keyCatalysts: Annotation(),
  keyConcerns: Annotation(),
  investmentThesis: Annotation(),
  bullCase: Annotation(),
  bearCase: Annotation(),
  recommendation: Annotation(),
  confidence: Annotation(),
  reasoning: Annotation()
});

export const parseStringArray = (value) => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter((item) => item.length > 0);
};

export const parseConfidence = (value) => {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const num = Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num)) {
    return null;
  }
  if (num < 0 || num > 100) {
    return null;
  }
  return num;
};

export const parseFundamentalAssessment = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const businessQuality = typeof value.businessQuality === "string" ? value.businessQuality.trim() : "";
  const competitiveAdvantage =
    typeof value.competitiveAdvantage === "string" ? value.competitiveAdvantage.trim() : "";
  const financialHealth = typeof value.financialHealth === "string" ? value.financialHealth.trim() : "";

  if (!businessQuality || !competitiveAdvantage || !financialHealth) {
    return null;
  }

  return {
    businessQuality,
    competitiveAdvantage,
    financialHealth
  };
};

const SCHEMA_CORRECTION_PROMPT = `
CORRECTION REQUIRED:
Your previous response failed output validation.
Return ONLY valid JSON matching the required schema.
Do not include markdown or extra text.
`.trim();

const financialCorrectionGuidance = (error) => {
  switch (financialCorrectionCategory(error)) {
    case "FINANCIAL_NUMBER":
      return "Remove all financial numbers from narratives, even verified figures.";
    case "UNSUPPORTED_FINANCIAL_AVAILABILITY":
    case "UNSUPPORTED_STATEMENT_BASIS":
    case "UNSUPPORTED_BANKING_DEFINITION":
    case "ISSUER_IDENTITY_MISMATCH":
    case "VERIFIED_FACT_MISMATCH":
      return "Use only verified facts within their periods and reporting basis. Remove unsupported claims.";
    case "UNSUPPORTED_PEER_CLAIM":
      return "Remove peer comparisons, rankings and benchmark claims. Keep competition risks qualitative.";
    case "UNSUPPORTED_VALUATION_CLASSIFICATION":
      return "Remove valuation classifications, fair-value judgments and price comparisons.";
    case "UNSUPPORTED_FINANCIAL_GUARANTEE":
      return "Remove guarantees of returns, profitability or safety. Keep risks conditional.";
    case "UNSUPPORTED_INVESTMENT_ACTION":
      return "Remove investment advice, trading instructions and implied ratings such as a neutral stance from all narratives. Describe qualitative tradeoffs and evidence limits without assigning a stance.";
    default:
      return "Review every narrative for financial integrity. Keep only grounded qualitative claims.";
  }
};

const EVENT_STATUS_CORRECTION_PROMPT = `
CORRECTION REQUIRED:
Remove definitive external event assertions from every narrative field, even if evidence appears to confirm them.
Omit governance claims. Discuss business risks or hypothetical situations.
Return the same JSON structure with all requested fields.
`.trim();

const isValidationError = (error) => {
  if (!(error instanceof AppError) || error.statusCode !== 502) {
    return false;
  }
  return (
    error.code === "JSON_EXTRACTION_FAILED" ||
    error.code === "SCHEMA_VALIDATION_FAILED" ||
    error.code === "UNSUPPORTED_FINANCIAL_CLAIM" ||
    error.code === "UNSUPPORTED_EVENT_STATUS_CLAIM"
  );
};

const assertWithinDeadline = () => {
  const context = workflowStorage.getStore();
  workflowTimeLeft(context?.deadline, context?.requestDeadline);
};

// TEMPORARY D4 DIAGNOSTIC (node-level observability for the live Groq 429
// investigation). Logs only the node label, outcome, provider-error
// classification, and elapsed milliseconds. Never logs prompts, responses,
// financial data, or credentials. Does not alter error handling, retry
// behavior, timing, or the returned response. Remove once the
// token-rate-limit bottleneck is resolved.
const NODE_LOG_LABELS = {
  "analysis node": "analysis"
};

const diagnosticErrorType = (error) =>
  error instanceof AppError
    ? error.code ?? `APP_ERROR_${error.statusCode}`
    : error?.code ?? error?.name ?? "UNKNOWN_ERROR";

const safeWorkflowLog = (level, event, meta) => {
  try {
    logger[level](event, meta);
  } catch {
    // Logging failures must never alter workflow execution.
  }
};

export const executeNodeWithValidationRetry = async ({
  promptBuilder,
  schema,
  nodeName,
  state,
  completionBudget,
  reasoningEffort
}) => {
  const diagnosticLabel = NODE_LOG_LABELS[nodeName] ?? nodeName;
  const diagnosticStartedAt = Date.now();
  safeWorkflowLog("info", "workflow_node_started", { node: diagnosticLabel });

  assertWithinDeadline();

  const validationOptions = {
    resolution: state.resolution,
    verifiedFacts: buildVerifiedFacts(state.financialData, state.financialMetrics),
    externalResearch: state.externalResearch,
    financialData: state.financialData,
    financialMetrics: state.financialMetrics
  };
  const initialPrompt = promptBuilder(state);
  // One shared options object guarantees the validation retry runs under the
  // exact same Groq options (completion budget and reasoning effort) as the
  // initial attempt. Omitted values leave the request unchanged.
  const groqOptions = {
    ...(completionBudget == null ? {} : { maxCompletionTokens: completionBudget }),
    ...(reasoningEffort == null ? {} : { reasoningEffort })
  };

  let validationStarted;
  try {
    const result = await generateJsonWithGroq(initialPrompt, groqOptions);
    validationStarted = diagnosticNow();
    const initial = prepareInitialNodeOutput(schema, result, nodeName, validationOptions, assertWithinDeadline);
    if (initial.error) throw initial.error;
    assertWithinDeadline();
    diagnostic("research_validation", { stage: "output", outcome: "success", durationMs: diagnosticElapsed(validationStarted) });
    safeWorkflowLog("info", "workflow_node_completed", {
      node: diagnosticLabel,
      elapsedMs: Math.max(0, Date.now() - diagnosticStartedAt),
      validationRetried: false
    });
    return initial.draft;
  } catch (error) {
    if (validationStarted !== undefined) diagnosticValidationFailure("output", error, diagnosticElapsed(validationStarted));
    if (!isValidationError(error)) {
      throw error;
    }

    safeWorkflowLog("warn", "workflow_validation_retry", {
      node: diagnosticLabel,
      errorCode: diagnosticErrorType(error)
    });

    const correctionInstruction =
      error.code === "UNSUPPORTED_FINANCIAL_CLAIM"
        ? `CORRECTION REQUIRED:\n${financialCorrectionGuidance(error)}\nReturn complete JSON as specified.`
        : error.code === "UNSUPPORTED_EVENT_STATUS_CLAIM"
          ? EVENT_STATUS_CORRECTION_PROMPT
          : SCHEMA_CORRECTION_PROMPT;

    assertWithinDeadline();

    const retryPrompt = `${initialPrompt}\n\n${correctionInstruction}`;
    let retryResult;
    try {
      retryResult = await generateJsonWithGroq(retryPrompt, {
        ...groqOptions,
        onCorrectionRefusal: schema === CombinedAnalysisSchema ? correctWithCloudflare : undefined
      });
    } catch (retryError) {
      if (retryError?.code === "GROQ_TPM_CAPACITY_EXCEEDED") retryError.capacityPhase = "validation_correction";
      throw retryError;
    }
    let validated;
    try {
      validated = validateNodeOutput(schema, retryResult, nodeName, validationOptions);
    } catch (correctionError) {
      if (correctionError?.code === "UNSUPPORTED_FINANCIAL_CLAIM") {
        diagnosticValidationFailure("correction", correctionError);
      }
      throw correctionError;
    }
    assertWithinDeadline();
    safeWorkflowLog("info", "workflow_node_completed", {
      node: diagnosticLabel,
      elapsedMs: Math.max(0, Date.now() - diagnosticStartedAt),
      validationRetried: true
    });
    return validated;
  }
};

export const analysisNode = async (state) => {
  return executeNodeWithValidationRetry({
    promptBuilder: (s) =>
      buildAnalysisPrompt({
        company: s.company,
        externalResearch: s.externalResearch,
        financialData: s.financialData,
        financialMetrics: s.financialMetrics
      }),
    schema: CombinedAnalysisSchema,
    nodeName: "analysis node",
    completionBudget: ANALYSIS_COMPLETION_BUDGET,
    reasoningEffort: REASONING_EFFORT,
    state
  });
};

const workflowBoundaryError = (message, statusCode = 400, code = "WORKFLOW_INPUT_INVALID") =>
  new AppError(message, statusCode, code);

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const valuesMatch = (expected, actual) => {
  if (expected === actual) return typeof actual !== "number" || Number.isFinite(actual);
  if (typeof expected !== typeof actual || expected === null || actual === null) return false;
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && expected.length === actual.length && expected.every((value, index) => valuesMatch(value, actual[index]));
  }
  if (typeof expected === "object") {
    const expectedKeys = Object.keys(expected);
    const actualKeys = Object.keys(actual);
    return expectedKeys.length === actualKeys.length && expectedKeys.every((key) =>
      Object.hasOwn(actual, key) && valuesMatch(expected[key], actual[key])
    );
  }
  return false;
};

/**
 * Validates the complete, already-resolved workflow contract before LangGraph
 * can invoke the AI analysis node. Directory verification and provider
 * verification are deliberately separate: a direct ticker may proceed only
 * when its provider identity and complete financial data are independently
 * verified, without being treated as directory coverage.
 */
export const validateWorkflowInputs = ({
  company,
  ticker,
  resolution,
  financialData,
  financialMetrics
}) => {
  if (typeof company !== "string" || !company.trim()) {
    throw workflowBoundaryError("Workflow requires a non-empty company identity.");
  }

  if (!isPlainObject(resolution)) {
    throw workflowBoundaryError(
      "Workflow requires a resolved, unambiguous company identity.",
      400,
      "COMPANY_RESOLUTION_REQUIRED"
    );
  }

  const directoryVerified = resolution.directoryVerified === true || resolution.verified === true;
  const resolutionStatus = resolution.status;
  if (resolutionStatus === "AMBIGUOUS" || resolutionStatus === "UNRESOLVED") {
    throw workflowBoundaryError(
      "Workflow cannot start with an ambiguous or unresolved company identity.",
      resolutionStatus === "AMBIGUOUS" ? 409 : 400,
      resolutionStatus === "AMBIGUOUS" ? "AMBIGUOUS_COMPANY" : "COMPANY_RESOLUTION_REQUIRED"
    );
  }

  if (
    (directoryVerified && resolutionStatus !== "ACTIVE") ||
    (!directoryVerified && resolutionStatus !== "UNVERIFIED_DIRECT_TICKER")
  ) {
    throw workflowBoundaryError(
      "Workflow requires an active directory resolution or an explicitly provider-verified direct ticker.",
      400,
      "COMPANY_RESOLUTION_UNVERIFIED"
    );
  }

  if (resolution.providerVerified === false) {
    throw workflowBoundaryError(
      "Workflow requires successful financial-provider identity verification.",
      502,
      "PROVIDER_IDENTITY_UNVERIFIED"
    );
  }

  const resolvedTicker = normalizeTickerInput(resolution.ticker);
  const suppliedTicker = normalizeTickerInput(ticker);
  if (!resolvedTicker || !suppliedTicker || resolvedTicker !== suppliedTicker) {
    throw workflowBoundaryError(
      "Workflow ticker does not match the resolved company listing.",
      502,
      "PROVIDER_IDENTITY_MISMATCH"
    );
  }

  if (directoryVerified && (typeof resolution.canonicalName !== "string" || !resolution.canonicalName.trim())) {
    throw workflowBoundaryError(
      "Directory verification requires a canonical company identity.",
      400,
      "COMPANY_RESOLUTION_REQUIRED"
    );
  }

  // Reuse the existing completeness policy before any metrics or AI work.
  assertResearchFinancialReadiness(financialData);
  assertFinancialDataMatchesResolution(financialData, {
    ...resolution,
    directoryVerified,
    ticker: resolvedTicker
  });

  if (!isPlainObject(financialMetrics)) {
    throw workflowBoundaryError(
      "Workflow requires financial metrics derived from the supplied financial data.",
      502,
      "FINANCIAL_METRICS_INVALID"
    );
  }

  const derivedMetrics = calculateFinancialMetrics(financialData);
  if (
    !isPlainObject(financialMetrics.current) ||
    !Array.isArray(financialMetrics.annual) ||
    !valuesMatch(derivedMetrics.current, financialMetrics.current) ||
    !valuesMatch(derivedMetrics.annual, financialMetrics.annual) ||
    (Object.hasOwn(financialMetrics, "metricMetadata") &&
      !valuesMatch(derivedMetrics.metricMetadata, financialMetrics.metricMetadata)) ||
    Object.keys(derivedMetrics.current).some(key =>
      Object.hasOwn(financialMetrics, key) && financialMetrics[key] !== derivedMetrics.current[key])
  ) {
    throw workflowBoundaryError(
      "Supplied financial metrics are invalid or are not derived from the supplied financial data.",
      502,
      "FINANCIAL_METRICS_INVALID"
    );
  }

  return {
    company: company.trim(),
    ticker: resolvedTicker,
    resolution,
    financialData,
    financialMetrics
  };
};

export const workflow = new StateGraph(GraphState)
  .addNode("analysis_step", analysisNode)
  .addEdge(START, "analysis_step")
  .addEdge("analysis_step", END)
  .compile();

export const runInvestmentResearchWorkflow = async ({
  company,
  ticker,
  resolution,
  financialData,
  financialMetrics,
  externalResearch,
  requestDeadline = null
}) => {
  requestDeadline?.assertActive();
  const validationStarted = diagnosticNow();
  let validatedInputs;
  try {
  validatedInputs = validateWorkflowInputs({
    company,
    ticker,
    resolution,
    financialData,
    financialMetrics
  });

  diagnostic("research_validation", { stage: "input", outcome: "success", durationMs: diagnosticElapsed(validationStarted) });
  } catch (error) { diagnostic("research_validation", { stage: "input", outcome: "failure", reason: diagnosticReason(error), durationMs: diagnosticElapsed(validationStarted) }); throw error; }

  const trimmedCompany = validatedInputs.company;
  const workflowStartedAt = Date.now();
  const deadline = Math.min(workflowStartedAt + WORKFLOW_TIMEOUT_MS,
    requestDeadline ? workflowStartedAt + requestDeadline.remainingMs() : Infinity);
  safeWorkflowLog("info", "workflow_started", {});

  return workflowStorage.run({ deadline, requestDeadline }, async () => {
    const initialState = {
      company: trimmedCompany,
      ticker: validatedInputs.ticker,
      resolution: validatedInputs.resolution,
      financialData: validatedInputs.financialData,
      financialMetrics: validatedInputs.financialMetrics,
      externalResearch: externalResearch ?? null,
      overview: "",
      industry: "",
      strengths: [],
      risks: [],
      fundamentalAssessment: null,
      keyCatalysts: [],
      keyConcerns: [],
      investmentThesis: "",
      bullCase: "",
      bearCase: "",
      recommendation: "Hold",
      confidence: 0,
      reasoning: ""
    };

    let validatingFinalOutput = false;
    try {
      const result = await workflow.invoke(initialState);

      assertWithinDeadline();
      validatingFinalOutput = true;
      const finalResult = validateNodeOutput(FinalResearchOutputSchema, result, "workflow pipeline", {
        resolution: validatedInputs.resolution,
        verifiedFacts: buildVerifiedFacts(validatedInputs.financialData, validatedInputs.financialMetrics),
        financialData: validatedInputs.financialData,
        financialMetrics: validatedInputs.financialMetrics,
        externalResearch: externalResearch ?? null
      });
      assertWithinDeadline();
      diagnostic("research_validation", { stage: "final", outcome: "success" });

      safeWorkflowLog("info", "workflow_completed", {
        durationMs: Math.max(0, Date.now() - workflowStartedAt)
      });

      return {
        company: validatedInputs.company,
        ticker: validatedInputs.ticker,
        financialData: validatedInputs.financialData,
        financialMetrics: validatedInputs.financialMetrics,
        overview: finalResult.overview,
        industry: finalResult.industry,
        investmentThesis: finalResult.investmentThesis,
        fundamentalAssessment: finalResult.fundamentalAssessment,
        strengths: finalResult.strengths,
        risks: finalResult.risks,
        keyCatalysts: finalResult.keyCatalysts,
        keyConcerns: finalResult.keyConcerns,
        bullCase: finalResult.bullCase,
        bearCase: finalResult.bearCase,
        reasoning: finalResult.reasoning
      };
    } catch (error) {
      if (validatingFinalOutput) diagnosticValidationFailure("final", error);
      safeWorkflowLog("error", "workflow_failed", {
        durationMs: Math.max(0, Date.now() - workflowStartedAt),
        errorCode: diagnosticErrorType(error)
      });
      throw error;
    }
  });
};
