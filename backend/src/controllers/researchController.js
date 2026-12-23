import { ANALYSIS_COMPLETION_BUDGET, runInvestmentResearchWorkflow } from "../langgraph/investmentResearchGraph.js";
import { getCachedResearchContext, getResearchContext } from "../services/researchContextService.js";
import { buildAnalysisPrompt } from "../prompts/researchPrompts.js";
import { estimateMessagesTokens, getActiveGroqTpmLimiter, validateGroqRequestBudget } from "../services/groqService.js";
import { createGroqTpmCapacityError } from "../services/groqTpmLimiter.js";
import { diagnostic } from "../utils/diagnostics.js";
import { createRequestDeadline, waitForSignal, RESEARCH_REQUEST_TIMEOUT_MS } from "../utils/requestDeadline.js";
import { supplementaryFinancialService, supplementaryResponseSchema } from "../services/supplementaryFinancialService.js";
import { assessValuation } from "../services/valuationAssessmentService.js";
import { assessGovernance } from "../services/governanceAssessmentService.js";
import { assessRating } from "../services/ratingAssessmentService.js";

// Production analysis always sends a user message and reserves 1600 completion
// tokens. Even empty user content incurs the estimator's role/overhead cost.
// This is a lower bound, not an estimate of the as-yet-unknown actual prompt.
export const MINIMUM_RESEARCH_RESERVATION = ANALYSIS_COMPLETION_BUDGET +
  estimateMessagesTokens([{ role: "user", content: "" }]).estimatedInputTokens;

export const sanitizeExternalResearch = (externalResearch) => {
  if (!externalResearch || !Array.isArray(externalResearch.results) || externalResearch.results.length === 0) {
    return null;
  }

  return {
    results: externalResearch.results.map((item) => ({
      title: item.title,
      url: item.url,
      domain: item.domain,
      sourceType: item.sourceType ?? "other",
      announcementStatus: item.announcementStatus ?? "UNKNOWN",
      publishedDate: item.publishedDate ?? null,
      ageInDays: item.ageInDays ?? null,
      isStale: item.isStale ?? null
    })),
    metadata: {
      retrievedAt: externalResearch.metadata?.retrievedAt ?? null
    }
  };
};

export const createResearchHandler = (timeoutMs = RESEARCH_REQUEST_TIMEOUT_MS, { supplementary = supplementaryFinancialService } = {}) => async (req, res, next) => {
  const requestDeadline = createRequestDeadline(timeoutMs);
  const supplementaryController = new AbortController();
  let stage = "acquisition";
  const onDisconnect = () => {
    if (res.writableFinished) return;
    requestDeadline.disconnect();
    diagnostic("request_deadline", { stage, outcome: "failure", reason: "disconnected" });
  };
  res.on?.("close", onDisconnect);
  try {
    requestDeadline.assertActive();
    const company = req.body.company;
    let context = getCachedResearchContext(company);
    const required = context
      ? validateGroqRequestBudget({ messages: [{ role: "user", content: buildAnalysisPrompt(context) }], maxCompletionTokens: ANALYSIS_COMPLETION_BUDGET }).totalEstimatedTokens
      : MINIMUM_RESEARCH_RESERVATION;
    const capacity = getActiveGroqTpmLimiter().inspectCapacity({ tokens: required });
    if (!capacity.canReserve) {
      diagnostic("capacity_preflight", { outcome: "failure", estimatedTokens: capacity.requestedTokens,
        availableTokens: capacity.availableTokens, retryAfterSeconds: capacity.retryAfterSeconds });
      if (context) diagnostic("research_context_cache", { outcome: "failure", reason: "local_tpm" });
      throw createGroqTpmCapacityError(capacity, { preflight: !context });
    }
    requestDeadline.assertActive();
    context ??= await waitForSignal(getResearchContext(company), requestDeadline.signal);
    requestDeadline.assertActive();
    const budget = Math.max(1, Math.floor(Math.min(2000, requestDeadline.remainingMs() - 300)));
    const supplementaryTimeout = AbortSignal.timeout(budget);
    const supplementarySignal = AbortSignal.any([requestDeadline.signal, supplementaryController.signal, supplementaryTimeout]);
    const supplementaryExpiresAt = performance.now() + budget;
    const unavailable = (reason = 'PROVIDER_UNAVAILABLE') => supplementaryResponseSchema.parse({provider:'YAHOO_FINANCE',status:'UNAVAILABLE',reason,identity:null,retrievedAt:null,reportedFinancialCurrency:null,observations:[]});
    const acquisition = Promise.resolve().then(() => {
      if (supplementarySignal.aborted) throw supplementarySignal.reason;
      return supplementary.get({resolution:context.resolution,financialData:context.financialData,signal:supplementarySignal});
    });
    // Resolve the acquisition deadline immediately. Its settled result remains
    // valid even if model generation finishes after the supplementary timer.
    const supplementaryWork = waitForSignal(acquisition, supplementarySignal).then(value => {
      if (performance.now() >= supplementaryExpiresAt) return unavailable('TIMEOUT');
      const parsed = supplementaryResponseSchema.safeParse(value);
      return parsed.success ? parsed.data : unavailable();
    }).catch(() => unavailable(requestDeadline.signal.aborted || supplementaryController.signal.aborted ? 'CANCELLED' : supplementaryTimeout.aborted ? 'TIMEOUT' : 'PROVIDER_UNAVAILABLE'));
    stage = "generation";

    const result = await waitForSignal(runInvestmentResearchWorkflow({
      company: context.company,
      ticker: context.ticker,
      resolution: context.resolution,
      financialData: context.financialData,
      financialMetrics: context.financialMetrics,
      externalResearch: context.externalResearch,
      requestDeadline
    }), requestDeadline.signal);
    requestDeadline.assertActive();
    const supplementaryFinancialData = await supplementaryWork;
    requestDeadline.assertActive();
    const valuationAssessment = assessValuation({ financialData: context.financialData, supplementaryFinancialData });
    const ratingAssessment = assessRating({
      financialData: context.financialData,
      valuationAssessment,
      externalResearch: context.externalResearch
    });
    requestDeadline.assertActive();

    return res.status(200).json({
      ...result,
      recommendation: ratingAssessment.rating,
      confidence: null,
      ratingAssessment,
      resolution: context.resolution,
      supplementaryFinancialData,
      valuationAssessment,
      governanceAssessment: assessGovernance({ financialData: context.financialData, externalResearch: context.externalResearch }),
      externalResearch: sanitizeExternalResearch(context.externalResearch),
      notice: context.externalResearchNotice ?? null
    });
  } catch (error) {
    if (error?.code === "CLIENT_DISCONNECTED" || res.destroyed) return;
    if (error?.code === "REQUEST_TIMEOUT") diagnostic("request_deadline", { stage, outcome: "failure", reason: "timeout" });
    return next(error);
  } finally {
    supplementaryController.abort();
    requestDeadline.dispose();
    res.removeListener?.("close", onDisconnect);
  }
};

export const postResearch = createResearchHandler();
