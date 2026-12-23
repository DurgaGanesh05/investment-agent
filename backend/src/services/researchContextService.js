import { diagnostic, diagnosticNow, diagnosticElapsed } from "../utils/diagnostics.js";
import { createHmac, randomBytes } from "node:crypto";
import { env } from "../config/env.js";
import { validateWorkflowInputs } from "../langgraph/investmentResearchGraph.js";
import { assertResearchFinancialReadiness, getFinancialData, inspectFinancialSnapshot, rememberVerifiedIdentity, verifiedIdentityKey } from "./financialDataService.js";
import { indianApiConfigurationKey } from "./providers/indianApiConfiguration.js";
import { toPublicCompanyResolution } from "./companyResolution/companyResolutionService.js";
import { resolveWithFinancialReuse } from "./companyResolution/verifiedResolutionReuse.js";
import { AppError } from "../utils/appError.js";
import { calculateFinancialMetrics } from "./financialMetricsService.js";
import { tavilyResearchProvider } from "./providers/tavilyResearchProvider.js";
import { createRequestDeadline, waitForSignal } from "../utils/requestDeadline.js";

/**
 * Aggregates context required for investment research workflow.
 *
 * Financial data (IndianAPI in V1) is the primary verified financial source.
 * External research (Tavily) is an optional qualitative enrichment layer:
 * if Tavily fails for any reason, externalResearch is set to null
 * so the research workflow continues without exposing any failure.
 *
 * Supported Indian equities resolve and verify through IndianAPI when the
 * provider confirms the ticker identity and the complete required financial
 * dataset is available. Such requests remain explicitly provider-verified,
 * not directory-verified.
 */
const acquireResearchContext = async (company, options = {}, operationDeadline) => {
  const { resolution, verifiedStock, financialSnapshot, identityKey } = await waitForSignal(resolveWithFinancialReuse(company, options), operationDeadline.signal);
  operationDeadline.assertActive();
  const ticker = resolution.ticker;
  const researchCompanyName =
    typeof resolution.canonicalName === "string" && resolution.canonicalName.trim()
      ? resolution.canonicalName.trim()
      : company;

  const officialUrls = resolution.verified === true
    ? [
        ...(Array.isArray(resolution.provenance) ? resolution.provenance : []),
        ...(Array.isArray(resolution.matchProvenance) ? resolution.matchProvenance : [])
      ]
    : [];

  const [financialDataResult, externalResearchResult] = await waitForSignal(Promise.allSettled([
    financialSnapshot ? Promise.resolve(financialSnapshot) : getFinancialData(ticker, {
      expectedIdentity: resolution.verified || resolution.providerVerified ? resolution : undefined,
      ...(verifiedStock ? { verifiedStock } : {})
    }),
    tavilyResearchProvider.searchCompanyResearch({
      company: researchCompanyName,
      ticker,
      officialUrls,
      operationDeadline
    })
  ]), operationDeadline.signal);
  operationDeadline.assertActive();

  if (identityKey && identityKey !== verifiedIdentityKey(company)) throw new AppError("Financial provider configuration changed during acquisition.", 502, "FINANCIAL_PROVIDER_UNAVAILABLE");

  if (financialDataResult.status === "rejected") {
    throw financialDataResult.reason;
  }

  const financialData = financialDataResult.value;
  if (!financialData?.metadata?.providerIdentity?.verified) {
    throw new AppError(
      `Financial data provider could not independently verify ticker "${ticker}".`,
      502,
      "PROVIDER_IDENTITY_UNVERIFIED"
    );
  }
  try {
    assertResearchFinancialReadiness(financialData);
    diagnostic("acquisition", { stage: "completeness", outcome: "success" });
  } catch (error) {
    diagnostic("acquisition", { stage: "completeness", outcome: "failure" });
    throw error;
  }
  const metricsStarted = diagnosticNow();
  const financialMetrics = calculateFinancialMetrics(financialData);
  rememberVerifiedIdentity(company, identityKey, resolution, financialData);
  diagnostic("acquisition", { stage: "metrics", outcome: "success", durationMs: diagnosticElapsed(metricsStarted) });

  const externalResearch =
    externalResearchResult.status === "fulfilled"
      ? externalResearchResult.value
      : null;

  const isNoRelevantResearch =
    externalResearchResult.status === "rejected" &&
    externalResearchResult.reason?.code === "NO_RELEVANT_EXTERNAL_RESEARCH";

  const externalResearchNotice =
    externalResearchResult.status === "fulfilled"
      ? (externalResearchResult.value.metadata.partialFailure
          ? "Partial live external research coverage retrieved."
          : null)
      : isNoRelevantResearch
        ? "No company-relevant live external research was found for this request."
        : "Live external research could not be retrieved for this request.";

  return {
    company,
    ticker,
    resolution: toPublicCompanyResolution(resolution, financialData),
    financialData,
    financialMetrics,
    externalResearch,
    externalResearchNotice
  };
};

export const RESEARCH_CONTEXT_TTL_MS = 120000;
export const MAX_RESEARCH_CONTEXT_ENTRIES = 64;
const cache = new Map();
const inFlight = new Map();
const keySecret = randomBytes(32);
const cacheDiagnostic = (outcome, reason) => diagnostic("research_context_cache", { outcome, reason, processId: process.pid });
const inputFingerprint = (company) => typeof company === "string" && company.trim()
  ? createHmac("sha256", keySecret).update(company.trim()).digest("hex") : null;

// Input is deliberately exact apart from surrounding whitespace. No aliases,
// exchange suffixes, or similar company names are ever merged.
const cacheKey = (company) => {
  if (typeof company !== "string" || !company.trim()) return null;
  const configuration = [indianApiConfigurationKey(), env.tavilyApiKey,
    env.externalResearchNewsMaxAgeDays,
    env.externalResearchFinanceMaxAgeDays, env.externalResearchMinRelevanceScore];
  return createHmac("sha256", keySecret).update(JSON.stringify([company.trim(), configuration])).digest("hex");
};

const evidenceExpiry = (context, acquiredAt) => {
  const research = context.externalResearch;
  // Failed or partially failed qualitative acquisition is deliberately not
  // cached, allowing the next request to recover immediately.
  if (!research || !Array.isArray(research.results)) return { expiresAt: null, reason: "evidence_unavailable" };
  if (research.metadata?.partialFailure) return { expiresAt: null, reason: "evidence_partial" };
  const retrievedAt = Date.parse(research.metadata?.retrievedAt);
  if (!Number.isFinite(retrievedAt) || retrievedAt > acquiredAt) return { expiresAt: null, reason: "evidence_timestamp_invalid" };
  let expiry = Math.min(acquiredAt + RESEARCH_CONTEXT_TTL_MS, retrievedAt + RESEARCH_CONTEXT_TTL_MS);
  let expiryReason = "context_expired";
  for (const item of research.results) {
    // Stale and undated evidence stays explicitly historical/unknown. Fresh
    // evidence must carry the deadline calculated by the provider's policy.
    if (item.isStale !== false) continue;
    if (!Number.isFinite(item._freshnessDeadline)) return { expiresAt: null, reason: "evidence_timestamp_invalid" };
    if (item._freshnessDeadline < expiry) { expiry = item._freshnessDeadline; expiryReason = "evidence_expired"; }
  }
  return { expiresAt: expiry, reason: expiry <= acquiredAt ? "evidence_expired" : null, expiryReason };
};

export const getCachedResearchContext = (company) => {
  const key = cacheKey(company);
  const entry = key && cache.get(key);
  if (!entry) {
    const fingerprint = inputFingerprint(company);
    const configurationMismatch = fingerprint && [...cache.values()].some(item => item.inputFingerprint === fingerprint);
    cacheDiagnostic("miss", configurationMismatch ? "configuration_mismatch" : "no_entry");
    return null;
  }
  const financial = inspectFinancialSnapshot(entry.context.ticker, entry.context.financialData);
  if (Date.now() >= entry.expiresAt || financial.expiresAt === null || Date.now() >= financial.expiresAt) {
    cache.delete(key);
    cacheDiagnostic("expired", financial.reason ?? entry.expiryReason);
    return null;
  }
  cache.delete(key); cache.set(key, entry);
  cacheDiagnostic("hit", "reused");
  return structuredClone(entry.context);
};

export const clearResearchContextCache = () => cache.clear();
export const getResearchContextCacheSize = () => cache.size;

export const getResearchContext = async (company, options = {}) => {
  const acquireBounded = async () => {
    const operationDeadline = createRequestDeadline();
    try { return await acquireResearchContext(company, options, operationDeadline); }
    finally { operationDeadline.dispose(); }
  };
  // Custom resolver options may change identity semantics; do not associate them
  // with ordinary controller requests or share their acquisition work.
  if (Object.keys(options).length !== 0) return acquireBounded();
  const key = cacheKey(company);
  if (!key) return acquireBounded();
  const cached = getCachedResearchContext(company);
  if (cached) return cached;
  if (inFlight.has(key)) {
    cacheDiagnostic("joined");
    return structuredClone(await inFlight.get(key));
  }
  const acquire = async () => {
    const context = await acquireBounded();
    validateWorkflowInputs(context);
    const now = Date.now();
    const financial = inspectFinancialSnapshot(context.ticker, context.financialData);
    const research = evidenceExpiry(context, now);
    if (key === cacheKey(company) && financial.expiresAt !== null && research.expiresAt !== null) {
      const expiresAt = Math.min(financial.expiresAt, research.expiresAt);
      if (expiresAt > now) {
        const expiryReason = financial.expiresAt <= research.expiresAt ? "financial_expired" : research.expiryReason;
        cache.set(key, { context: structuredClone(context), expiresAt, expiryReason, inputFingerprint: inputFingerprint(company) });
        while (cache.size > MAX_RESEARCH_CONTEXT_ENTRIES) {
          cache.delete(cache.keys().next().value);
          cacheDiagnostic("evicted", "lru_eviction");
        }
        cacheDiagnostic("success", "admitted");
      } else cacheDiagnostic("unavailable", research.reason ?? "evidence_expired");
    } else cacheDiagnostic("unavailable", key !== cacheKey(company) ? "configuration_changed" : financial.reason ?? research.reason);
    return context;
  };
  // Bound the deduplication table as well as stored entries.
  if (inFlight.size >= MAX_RESEARCH_CONTEXT_ENTRIES) return structuredClone(await acquire());
  const promise = acquire();
  inFlight.set(key, promise);
  try { return structuredClone(await promise); }
  finally { if (inFlight.get(key) === promise) inFlight.delete(key); }
};
