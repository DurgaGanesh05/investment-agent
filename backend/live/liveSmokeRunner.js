/**
 * Isolated, explicitly opt-in live provider smoke runner for IndianAPI and Groq.
 *
 * Excluded from `npm test` (which runs `tests/*.test.js` with SKIP_LIVE_TESTS=1).
 * Requires RUN_LIVE_TESTS=1 and refuses execution if SKIP_LIVE_TESTS=1.
 *
 * Hard request limits:
 *   - IndianAPI: max 2 HTTP requests (RELIANCE.NS + HDFCBANK.NS), maxRetries: 0
 *   - Groq:      max 1 HTTP request (bounded JSON smoke prompt), maxRetries: 0
 */

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { env } from "../src/config/env.js";
import { fetchIndianApiEndpoint } from "../src/services/providers/indianApiProvider.js";
import { createIndianApiFinancialAdapter } from "../src/services/providers/indianApiFinancialAdapter.js";
import { getFinancialData, clearFinancialCache } from "../src/services/financialDataService.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";
import { generateJsonWithGroq } from "../src/services/groqService.js";

export const assertLiveExecutionAuthorized = (settings = process.env) => {
  if (settings.SKIP_LIVE_TESTS === "1") {
    throw new Error("Refusing live provider execution because SKIP_LIVE_TESTS=1.");
  }
  if (settings.RUN_LIVE_TESTS !== "1") {
    throw new Error("Refusing live provider execution: RUN_LIVE_TESTS=1 is required.");
  }
};

export const redactSecrets = (text, credentials = env) => {
  let clean = typeof text === "string" ? text : String(text ?? "Unknown error");
  for (const secret of [credentials.indianApiApiKey, credentials.groqApiKey]) {
    if (typeof secret === "string" && secret.length > 0) {
      clean = clean.replaceAll(secret, "[REDACTED]");
    }
  }
  clean = clean.replace(/("?(?:x-api-key|authorization)"?\s*[:=]\s*"?)[^\s,;"}]+("?)/gi, "$1[REDACTED]$2");
  clean = clean.replace(/((?:api_?key|bearer)\s*[:=\s]*"?)[^\s&",;}]+("?)/gi, "$1[REDACTED]$2");
  return clean;
};

const runIndianApiSmoke = async (targets, dependencies) => {
  const { fetchEndpoint, createAdapter, getData, clearCache, metrics, log } = dependencies;
  let httpRequests = 0;
  const maxRequests = targets.length;

  const adapter = createAdapter({
    fetchEndpoint: async (path, params) => {
      httpRequests += 1;
      if (httpRequests > maxRequests) {
        throw new Error(`IndianAPI live smoke exceeded hard limit of ${maxRequests} requests.`);
      }
      return fetchEndpoint(path, params, { maxRetries: 0 });
    }
  });

  clearCache();
  const results = [];
  try {

  // 1. Corporate issuer: RELIANCE.NS (1 /stock request)
  if (targets.includes("RELIANCE.NS")) {
  const relianceData = await getData("RELIANCE.NS", {
    adapter,
    companyName: "Reliance Industries"
  });
  assert.equal(relianceData.metadata.source, "IndianAPI");
  assert.equal(relianceData.company.issuerType, "CORPORATE");
  assert.equal(relianceData.metadata.completeness.complete, true);
  assert.equal(relianceData.metadata.completeness.reportingBasis, "UNKNOWN");
  assert.equal(relianceData.metadata.completeness.consolidationCompatibility, "UNVERIFIED_UNKNOWN");
  assert.ok(relianceData.financials.annualPeriods.length > 0);
  assert.equal(relianceData.financials.annualPeriods[0]?.consolidated, null);
  assert.equal(relianceData.financials.cashAndEquivalents, null);
  assert.equal(relianceData.financials.freeCashFlow, null);

  const relianceMetrics = metrics(relianceData);
  assert.ok(Number.isFinite(relianceMetrics.current.currentRatio));
  assert.ok(Number.isFinite(relianceMetrics.current.workingCapital));
  assert.equal(relianceMetrics.metricMetadata.current.currentRatio.reportingBasis, "UNKNOWN");
  assert.equal(relianceMetrics.metricMetadata.current.workingCapital.reportingBasis, "UNKNOWN");
  for (const retired of ["operatingCashFlowMargin", "operatingCashFlowToNetIncome", "freeCashFlowToNetIncome"]) {
    assert.equal(Object.hasOwn(relianceMetrics.current, retired), false);
  }
  results.push({ ticker: "RELIANCE.NS", issuerType: relianceData.company.issuerType,
    completenessStatus: relianceData.metadata.completeness.status,
    reportingBasis: relianceData.metadata.completeness.reportingBasis,
    annualPeriodsCount: relianceData.financials.annualPeriods.length });
  }

  // 2. Bank issuer: HDFCBANK.NS (1 /stock request)
  if (targets.includes("HDFCBANK.NS")) {
  const hdfcData = await getData("HDFCBANK.NS", {
    adapter,
    companyName: "HDFC Bank"
  });
  assert.equal(hdfcData.metadata.source, "IndianAPI");
  assert.equal(hdfcData.company.issuerType, "BANK");
  assert.equal(hdfcData.metadata.completeness.complete, true);
  assert.equal(hdfcData.metadata.completeness.reportingBasis, "UNKNOWN");
  assert.equal(hdfcData.metadata.completeness.consolidationCompatibility, "UNVERIFIED_UNKNOWN");
  assert.ok(hdfcData.financials.annualPeriods.length > 0);
  assert.equal(hdfcData.financials.annualPeriods[0]?.consolidated, null);

  const hdfcMetrics = metrics(hdfcData);
  assert.ok(Number.isFinite(hdfcMetrics.current.bankingOperatingIncome));
  for (const suppressed of ["grossProfitMargin", "operatingProfitMargin", "netProfitMargin", "debtToEquityRatio", "currentRatio", "workingCapital"]) {
    assert.equal(hdfcMetrics.current[suppressed], null);
  }
  results.push({ ticker: "HDFCBANK.NS", issuerType: hdfcData.company.issuerType,
    completenessStatus: hdfcData.metadata.completeness.status,
    reportingBasis: hdfcData.metadata.completeness.reportingBasis,
    annualPeriodsCount: hdfcData.financials.annualPeriods.length });
  }

  log(
    JSON.stringify({
      suite: "indianapi_live_smoke",
      status: "PASS",
      httpRequests,
      results
    })
  );
  } finally {
    clearCache();
  }
};

const GroqSmokeSchema = z
  .object({
    status: z.literal("ok"),
    provider: z.literal("groq"),
    check: z.string().min(1)
  })
  .strict();

const runGroqSmoke = async ({ generate, log }) => {
  const prompt = [
    "Return ONLY valid JSON matching this exact shape with no markdown:",
    '{"status":"ok","provider":"groq","check":"connectivity"}'
  ].join("\n");

  const rawResult = await generate(prompt, {
    maxRetries: 0,
    maxCompletionTokens: 256,
    reasoningEffort: "low"
  });

  const parsed = GroqSmokeSchema.safeParse(rawResult);
  if (!parsed.success) {
    throw new Error(`Groq smoke response failed schema validation: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
  }

  log(
    JSON.stringify({
      suite: "groq_live_smoke",
      status: "PASS",
      httpRequests: 1,
      validatedShape: parsed.data
    })
  );
};

export const planSmoke = (args) => {
  const values = {};
  for (const arg of args) {
    const match = /^--(provider|ticker)=([^=]+)$/.exec(arg);
    if (!match) throw new Error("Invalid argument. Use --provider=<provider> and optionally --ticker=<ticker>.");
    const [, key, value] = match;
    if (Object.hasOwn(values, key)) throw new Error(`Duplicate --${key} argument.`);
    values[key] = value;
  }
  if (!["indianapi", "groq", "all"].includes(values.provider)) {
    throw new Error("Invalid or missing --provider flag. Use --provider=indianapi, --provider=groq, or --provider=all.");
  }
  if (values.ticker !== undefined) {
    if (values.provider === "groq") throw new Error("--ticker is not valid for Groq-only smoke.");
    if (!/^[A-Z0-9]+\.(?:NS|BO)$/.test(values.ticker)) throw new Error("Invalid ticker format.");
    if (!["RELIANCE.NS", "HDFCBANK.NS"].includes(values.ticker)) throw new Error("Unsupported smoke ticker.");
  }
  return {
    indianApiTargets: values.provider === "groq" ? [] : values.ticker ? [values.ticker] : ["RELIANCE.NS", "HDFCBANK.NS"],
    groq: values.provider !== "indianapi"
  };
};

export const executeSmoke = async (args, { settings = process.env, credentials = env, dependencies = {} } = {}) => {
  const plan = planSmoke(args);
  assertLiveExecutionAuthorized(settings);
  if (plan.indianApiTargets.length && !credentials.indianApiApiKey?.trim()) throw new Error("INDIANAPI_API_KEY is not configured.");
  if (plan.groq && !credentials.groqApiKey?.trim()) throw new Error("GROQ_API_KEY is not configured.");
  const deps = { fetchEndpoint: fetchIndianApiEndpoint, createAdapter: createIndianApiFinancialAdapter,
    getData: getFinancialData, clearCache: clearFinancialCache, metrics: calculateFinancialMetrics,
    generate: generateJsonWithGroq, log: console.log, ...dependencies };

  if (plan.indianApiTargets.length) {
    await runIndianApiSmoke(plan.indianApiTargets, deps);
  }
  if (plan.groq) {
    await runGroqSmoke(deps);
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
executeSmoke(process.argv.slice(2)).catch((error) => {
  console.error(
    JSON.stringify({
      suite: "live_smoke",
      status: "FAIL",
      error: redactSecrets(error?.message ?? String(error))
    })
  );
  process.exitCode = 1;
});
}
