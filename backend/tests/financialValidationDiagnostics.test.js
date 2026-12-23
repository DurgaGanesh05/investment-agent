import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { z } from "zod";
import { env } from "../src/config/env.js";
import { executeNodeWithValidationRetry, runInvestmentResearchWorkflow, workflow } from "../src/langgraph/investmentResearchGraph.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { requestIdMiddleware } from "../src/middleware/requestId.js";
import { CombinedAnalysisSchema, validateNodeOutput } from "../src/schemas/researchSchemas.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";
import { resetGroqClient, setGroqClient, setGroqTpmLimiter } from "../src/services/groqService.js";
import { createGroqTpmLimiter } from "../src/services/groqTpmLimiter.js";
import { AppError } from "../src/utils/appError.js";
import { diagnostic, diagnosticValidationFailure, recordFinancialRejection } from "../src/utils/diagnostics.js";
import { createLogger, logger } from "../src/utils/logger.js";
import { validateFinancialCandidates } from "../src/utils/researchIntegrity.js";
import { GLOBAL_COMPANY_FIXTURES, toLegacyFinancialData } from "./fixtures/globalCompanyFixtures.js";

const report = () => ({
  overview: 'A business with "quoted" language and a backslash \\.',
  industry: "Technology",
  strengths: ["Durable demand"],
  risks: ["Competition"],
  fundamentalAssessment: { businessQuality: "Durable", competitiveAdvantage: "Scale", financialHealth: "Stable" },
  keyCatalysts: ["Demand"],
  keyConcerns: ["Competition"],
  investmentThesis: "Balanced",
  bullCase: "Demand improves",
  bearCase: "Demand weakens",
  recommendation: "Hold",
  confidence: 0,
  reasoning: "Balanced risks"
});

const captureLogs = async (run) => {
  const entries = [];
  const stream = { write: line => entries.push(JSON.parse(line)) };
  const capture = createLogger({ level: "info", stdout: stream, stderr: stream });
  const previous = { info: logger.info, warn: logger.warn, error: logger.error };
  Object.assign(logger, { info: capture.info, warn: capture.warn, error: capture.error });
  try { await run(entries); }
  finally { Object.assign(logger, previous); }
};

const failures = entries => entries.filter(entry => entry.event === "research_validation" && entry.outcome === "failure");
const details = ({ validatorSource, validationCategory, fieldPath, rejectionReason }) =>
  [validatorSource, validationCategory, fieldPath, rejectionReason];

const logBoundaryRejection = (schema, payload, options = { verifiedFacts: [] }) => {
  assert.throws(() => validateNodeOutput(schema, payload, "analysis node", options), error => {
    assert.equal(error.code, "UNSUPPORTED_FINANCIAL_CLAIM");
    assert.equal(error.statusCode, 502);
    assert.equal(error.message, "AI analysis node produced unsupported financial claims.");
    diagnosticValidationFailure("output", error);
    return true;
  });
};

test("narrative policy logs its category and exact nested and indexed paths", async () => {
  await captureLogs(entries => {
    const payload = report();
    payload.fundamentalAssessment.financialHealth = "Revenue was ₹39478561.";
    logBoundaryRejection(CombinedAnalysisSchema, payload, {
      verifiedFacts: [{ field: "revenue", factType: "currency", canonicalValue: 39478561 }]
    });
    logBoundaryRejection(CombinedAnalysisSchema, { ...report(), keyConcerns: ["Competition", "The stock looks cheap."] });
    assert.deepEqual(failures(entries).map(details), [
      ["financial_narrative_validator", "FINANCIAL_NUMBER", "fundamentalAssessment.financialHealth", "unknown"],
      ["financial_narrative_validator", "UNSUPPORTED_VALUATION_CLASSIFICATION", "keyConcerns[1]", "unknown"]
    ]);
    assert.doesNotMatch(JSON.stringify(entries), /39478561|stock looks cheap/);
    assert.deepEqual(validateNodeOutput(CombinedAnalysisSchema, report(), "analysis node", { verifiedFacts: [] }), report());
  });
});

test("verified-fact rejections map candidate spans in escaped JSON and keep the matcher's reason", async () => {
  await captureLogs(entries => {
    const payload = { ...report(), strengths: ["Diversification", 'The "standalone" working capital looks healthy.'] };
    logBoundaryRejection(CombinedAnalysisSchema, payload);
    assert.deepEqual(details(failures(entries)[0]), ["verified_fact_matcher", "unknown", "strengths[1]", "unsupported_reporting_basis_claim"]);
    assert.doesNotMatch(JSON.stringify(entries), /working capital|looks healthy|standalone/);
    const verifiedFacts = [{ field: "workingCapital", factType: "currency", canonicalValue: 14, reportingBasis: "STANDALONE" }];
    assert.deepEqual(validateNodeOutput(CombinedAnalysisSchema, payload, "analysis node", { verifiedFacts }), payload);
  });
});

test("a real matcher span wholly inside a field maps through JSON escapes", async () => {
  await captureLogs(entries => {
    const payload = {
      ...report(),
      overview: 'Earlier "quoted" context\\\t\n\u0001',
      industry: 'Technology \\ "standalone" working capital'
    };
    const serialized = JSON.stringify([payload.overview, payload.industry]);
    const startIndex = serialized.indexOf("standalone");
    const endIndex = serialized.lastIndexOf('"');
    const { unsupported } = validateFinancialCandidates(serialized, []);
    assert.equal(unsupported.length, 1);
    assert.deepEqual(unsupported[0].span, { startIndex, endIndex });
    assert.equal(serialized.slice(startIndex, endIndex), String.raw`standalone\" working capital`);
    assert.equal(unsupported[0].candidate.startIndex, serialized.indexOf("working capital"));
    assert.ok(endIndex > 4 + payload.overview.length + payload.industry.length,
      "using raw field lengths would place this span beyond the second field");

    logBoundaryRejection(CombinedAnalysisSchema, payload);
    assert.deepEqual(failures(entries).map(details), [
      ["verified_fact_matcher", "unknown", "industry", "unsupported_reporting_basis_claim"]
    ]);
    assert.doesNotMatch(JSON.stringify(entries), /working capital|standalone/);
    const verifiedFacts = [{ field: "workingCapital", factType: "currency", canonicalValue: 14, reportingBasis: "STANDALONE" }];
    assert.deepEqual(validateNodeOutput(CombinedAnalysisSchema, payload, "analysis node", { verifiedFacts }), payload);
  });
});

test("the real matcher keeps reporting-basis phrases in adjacent fields separate", () => {
  for (const [first, second] of [["Working capital", "Standalone operations"], ["Standalone operations", "Working capital"]]) {
    // Even when the closing quote follows an escaped backslash, the next
    // opening quote bounds the matcher context.
    const payload = { ...report(), overview: `${first}\\`, industry: second };
    const values = [payload.overview, payload.industry];
    assert.equal(validateFinancialCandidates(JSON.stringify(values), []).valid, true);
    assert.deepEqual(validateNodeOutput(CombinedAnalysisSchema, payload, "analysis node", { verifiedFacts: [] }), payload);
  }
});

test("the schema boundary logs unknown for crossing and malformed matcher offsets", async () => {
  // Load an isolated instance of the actual schema boundary with only its
  // matcher import substituted so we can exercise otherwise unreachable spans.
  const schemaUrl = new URL("../src/schemas/researchSchemas.js?offset-tests", import.meta.url);
  const matcherUrl = new URL("../src/utils/researchIntegrity.js", import.meta.url);
  const stub = `
    export { isDirectionalProjectionContext, validateEventStatusClaims } from ${JSON.stringify(matcherUrl.href)};
    export const validateFinancialCandidates = (text, [fixture]) => fixture(text);
  `;
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context);
      if (context.parentURL === schemaUrl.href && result.url === matcherUrl.href) {
        return { url: `data:text/javascript,${encodeURIComponent(stub)}`, shortCircuit: true };
      }
      return result;
    }
  });
  let boundary;
  try { boundary = await import(schemaUrl.href); }
  finally { hook.deregister(); }

  const payload = { ...report(), overview: "First narrative", industry: "Second narrative" };
  const prefix = JSON.stringify([payload.overview, payload.industry]);
  const firstStart = prefix.indexOf(payload.overview);
  const secondStart = prefix.indexOf(payload.industry);
  const cases = [
    { label: "single-field control", span: { startIndex: secondStart, endIndex: secondStart + 1 }, path: "industry" },
    { label: "crosses fields", span: { startIndex: firstStart, endIndex: secondStart + 1 }, slice: 'First narrative","S' },
    { label: "missing start", span: { endIndex: secondStart + 1 } },
    { label: "missing end", span: { startIndex: secondStart } },
    { label: "reversed", span: { startIndex: secondStart + 1, endIndex: secondStart } },
    { label: "negative", span: { startIndex: -1, endIndex: firstStart + 1 } },
    { label: "out of range", span: text => ({ startIndex: secondStart, endIndex: text.length + 1 }) }
  ];

  await captureLogs(entries => {
    for (const { label, span, path = "unknown", slice } of cases) {
      let called = false;
      assert.throws(() => boundary.validateNodeOutput(boundary.CombinedAnalysisSchema, payload, "analysis node", {
        verifiedFacts: [text => {
          called = true;
          assert.deepEqual(JSON.parse(text).slice(0, 2), [payload.overview, payload.industry]);
          const offsets = typeof span === "function" ? span(text) : span;
          if (slice) assert.equal(text.slice(offsets.startIndex, offsets.endIndex), slice, label);
          return {
            valid: false,
            unsupported: [{
              reason: "unsupported_reporting_basis_claim",
              candidate: { startIndex: secondStart, endIndex: secondStart + 1 },
              span: offsets
            }]
          };
        }]
      }), error => {
        assert.equal(error.code, "UNSUPPORTED_FINANCIAL_CLAIM");
        diagnosticValidationFailure("output", error);
        return true;
      });
      assert.equal(called, true, label);
      assert.deepEqual(details(failures(entries).at(-1)), [
        "verified_fact_matcher", "unknown", path, "unsupported_reporting_basis_claim"
      ], label);
    }
  });
});

test("missing narrative paths and arbitrary schema paths are explicitly unknown", async () => {
  await captureLogs(entries => {
    logBoundaryRejection(CombinedAnalysisSchema, { ...report(), overview: "x".repeat(20001) });
    logBoundaryRejection(z.object({ arbitraryModelKey: z.string() }), { arbitraryModelKey: "Revenue was $39478561." });
    assert.deepEqual(failures(entries).map(details), [
      ["financial_narrative_validator", "NARRATIVE_LIMIT_EXCEEDED", "unknown", "unknown"],
      ["verified_fact_matcher", "unknown", "unknown", "no_verified_facts_available"]
    ]);
    assert.doesNotMatch(JSON.stringify(entries), /arbitraryModelKey|39478561/);
  });
});

test("diagnostics accept only bounded fields and source-specific codes", async () => {
  await captureLogs(entries => {
    const emit = (metadata) => {
      const error = new AppError("private-claim-sentinel", 502, "UNSUPPORTED_FINANCIAL_CLAIM");
      recordFinancialRejection(error, { ...metadata, claim: "private-claim-sentinel", requestId: "forged-request-id" });
      diagnosticValidationFailure("output", error);
    };
    emit({ validatorSource: "private-source", validationCategory: "FINANCIAL_NUMBER", fieldPath: "overview", rejectionReason: "unsupported_numeric_claim" });
    const unsafePaths = ["financialData.revenue", "strengths[128]", "risks[01]", "overview\n", "private-field-sentinel", ["overview"], 10, "a".repeat(500)];
    for (const fieldPath of unsafePaths) {
      emit({ validatorSource: "financial_narrative_validator", validationCategory: true, fieldPath, rejectionReason: "unsupported_numeric_claim" });
    }
    emit({ validatorSource: "verified_fact_matcher", validationCategory: "FINANCIAL_NUMBER", fieldPath: "risks[127]", rejectionReason: "private-reason-sentinel" });
    const recorded = failures(entries).map(details);
    assert.deepEqual(recorded[0], ["unknown", "unknown", "unknown", "unknown"]);
    assert.deepEqual(recorded.slice(1, -1), unsafePaths.map(() => ["financial_narrative_validator", "unknown", "unknown", "unknown"]));
    assert.deepEqual(recorded.at(-1), ["verified_fact_matcher", "unknown", "risks[127]", "unknown"]);
    diagnostic("research_validation", { stage: "output", outcome: "failure", reason: "financial_claim", fieldPath: "overview", validatorSource: "verified_fact_matcher" });
    assert.equal(Object.hasOwn(entries.at(-1), "fieldPath"), false);
    assert.doesNotMatch(JSON.stringify(entries), /private-|forged-request-id|financialData\.revenue/);
  });
});

test("initial and correction diagnostics use the request ID and the 502 response keeps its public contract", async () => {
  const oldKey = env.groqApiKey;
  env.groqApiKey = "gsk_syntheticCredentialSentinel";
  let calls = 0;
  setGroqTpmLimiter(createGroqTpmLimiter());
  setGroqClient({ chat: { completions: { create: async () => ({
    choices: [{ message: { content: JSON.stringify(++calls === 1
      ? { ...report(), overview: "Revenue was ₹39478561. ClaimSentinel" }
      : { ...report(), risks: ["Standalone working capital was strong. DraftSentinel"] }) } }],
    usage: { total_tokens: 1 }, rawPayload: "ProviderPayloadSentinel"
  }) } } });
  try {
    await captureLogs(async entries => {
      const requestId = "financial-diagnostic-test";
      const req = { method: "POST", path: "/research", get: () => requestId };
      const res = {
        setHeader(name, value) { this[name] = value; },
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; }
      };
      await requestIdMiddleware(req, res, async () => {
        await assert.rejects(executeNodeWithValidationRetry({
          promptBuilder: () => "PromptSentinel",
          schema: CombinedAnalysisSchema,
          nodeName: "analysis node",
          state: {}
        }), error => {
          errorHandler(error, req, res, () => {});
          return error.code === "UNSUPPORTED_FINANCIAL_CLAIM";
        });
      });
      assert.equal(calls, 2);
      assert.equal(res["X-Request-Id"], requestId);
      assert.equal(res.statusCode, 502);
      assert.deepEqual(res.body, {
        status: "ERROR", code: "UNSUPPORTED_FINANCIAL_CLAIM", requestId,
        message: "The report could not be verified against the financial data."
      });
      const events = failures(entries);
      assert.deepEqual(events.map(entry => [entry.stage, entry.requestId, ...details(entry)]), [
        ["output", requestId, "financial_narrative_validator", "FINANCIAL_NUMBER", "overview", "unknown"],
        ["correction", requestId, "verified_fact_matcher", "unknown", "risks[0]", "unsupported_reporting_basis_claim"]
      ]);
      assert.doesNotMatch(JSON.stringify([entries, res.body]), /39478561|Sentinel|Remove all financial numbers|quoted/);
    });
  } finally {
    resetGroqClient();
    env.groqApiKey = oldKey;
  }
});

test("final report validation logs the rejection without starting a correction", async () => {
  const fixture = GLOBAL_COMPANY_FIXTURES.AAPL;
  const financialData = toLegacyFinancialData(fixture);
  const originalInvoke = workflow.invoke;
  workflow.invoke = async state => ({ ...state, ...report(), reasoning: "Profit was ₹39478561." });
  try {
    await captureLogs(async entries => {
      await assert.rejects(runInvestmentResearchWorkflow({
        company: fixture.companyName,
        ticker: fixture.providerSymbol,
        resolution: { status: "ACTIVE", verified: true, directoryVerified: true, providerVerified: true, canonicalName: fixture.companyName, ticker: fixture.providerSymbol, exchange: fixture.exchange },
        financialData,
        financialMetrics: calculateFinancialMetrics(financialData)
      }), { code: "UNSUPPORTED_FINANCIAL_CLAIM" });
      const events = failures(entries);
      assert.deepEqual(events.map(entry => [entry.stage, ...details(entry)]), [
        ["final", "financial_narrative_validator", "FINANCIAL_NUMBER", "reasoning", "unknown"]
      ]);
      assert.equal(entries.some(entry => entry.event === "workflow_validation_retry" || entry.event === "groq_generation"), false);
    });
  } finally { workflow.invoke = originalInvoke; }
});
