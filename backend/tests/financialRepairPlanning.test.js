import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { env } from "../src/config/env.js";
import { executeNodeWithValidationRetry } from "../src/langgraph/investmentResearchGraph.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { CombinedAnalysisSchema, prepareInitialNodeOutput, proposeFinancialRepairs, validateNodeOutput } from "../src/schemas/researchSchemas.js";
import { resetGroqClient, setGroqClient, workflowStorage } from "../src/services/groqService.js";
import { diagnosticValidationFailure } from "../src/utils/diagnostics.js";
import { validateFinancialCandidates } from "../src/utils/researchIntegrity.js";
import { createLogger, logger } from "../src/utils/logger.js";
import { runWithRequestContext } from "../src/utils/requestContext.js";
import { createRequestDeadline } from "../src/utils/requestDeadline.js";

const report = (overrides = {}) => ({
  overview: "Durable business.", industry: "Technology", strengths: ["Scale"], risks: ["Competition"],
  fundamentalAssessment: { businessQuality: "Durable", competitiveAdvantage: "Distribution", financialHealth: "Stable" },
  keyCatalysts: ["Demand"], keyConcerns: ["Execution"], investmentThesis: "Balanced", bullCase: "Demand improves",
  bearCase: "Demand weakens", recommendation: "Hold", confidence: 0, reasoning: "Balanced risks", ...overrides
});
const prepare = (payload, assertActive) => prepareInitialNodeOutput(
  CombinedAnalysisSchema, payload, "analysis node", { verifiedFacts: [] }, assertActive
);

const captureLogs = async (run) => {
  const entries = [];
  const stream = { write: line => entries.push(JSON.parse(line)) };
  const capture = createLogger({ level: "info", stdout: stream, stderr: stream });
  const previous = { info: logger.info, warn: logger.warn, error: logger.error };
  Object.assign(logger, { info: capture.info, warn: capture.warn, error: capture.error });
  try { await run(entries); }
  finally { Object.assign(logger, previous); }
};

const assertIneligible = (result, reason) => {
  assert.equal(result.error.code, "UNSUPPORTED_FINANCIAL_CLAIM");
  assert.deepEqual(result.repairPlan, { eligible: false, reason, targets: [] });
  assert.equal(Object.hasOwn(result, "draft"), false);
};

test("retains the schema-parsed draft and groups every financial rejection by authorized field", () => {
  const overview = "The stock appears fairly valued and peers lag while revenue was $123 and profit was $45. Investors should buy the stock.";
  const payload = report({ overview: ` ${overview} `, risks: ["Competition", "Standalone working capital is limited."] });
  const result = prepare(payload);

  assert.equal(result.error.code, "UNSUPPORTED_FINANCIAL_CLAIM");
  assert.deepEqual(result.draft, { ...payload, overview });
  assert.notEqual(result.draft.risks, payload.risks);
  assert.equal(payload.overview, ` ${overview} `);
  assert.deepEqual(result.repairPlan, {
    eligible: true,
    rejectionCount: 8,
    targets: [
      {
        path: "overview",
        narrativeCategories: ["UNSUPPORTED_PEER_CLAIM", "UNSUPPORTED_VALUATION_CLASSIFICATION", "FINANCIAL_NUMBER", "UNSUPPORTED_INVESTMENT_ACTION"],
        matcherReasons: ["no_verified_facts_available"]
      },
      { path: "risks[1]", narrativeCategories: [], matcherReasons: ["unsupported_reporting_basis_claim"] }
    ]
  });

  const matcherOnly = prepare(report({ risks: ["Standalone working capital is limited."] }));
  assert.deepEqual(matcherOnly.repairPlan, {
    eligible: true,
    rejectionCount: 1,
    targets: [{ path: "risks[0]", narrativeCategories: [], matcherReasons: ["unsupported_reporting_basis_claim"] }]
  });
});

test("schema and inventory failures cannot retain an eligible draft; valid reports need no plan", () => {
  const invalid = report({ overview: "Revenue was $123.", confidence: "wrong" });
  assert.throws(() => prepare(invalid), { code: "SCHEMA_VALIDATION_FAILED", message: "AI analysis node failed output schema validation: invalid report structure" });
  const malformed = report({ overview: "Revenue was $123.", risks: Array(129).fill("Competition") });
  assert.throws(() => prepare(malformed), { code: "SCHEMA_VALIDATION_FAILED", message: "AI analysis node failed narrative schema validation." });
  assert.deepEqual(prepare(report({ overview: " Durable business. " })), { draft: report() });
});

test("serialized input, verified facts, rejection count and unique target limits fail closed", () => {
  const repeated = count => Array(count).fill("Revenue was 123.").join(" ");
  const atRejectionLimit = prepare(report({ overview: repeated(32) }));
  assert.equal(atRejectionLimit.repairPlan.rejectionCount, 32);
  assert.equal(atRejectionLimit.repairPlan.targets.length, 1);
  assertIneligible(prepare(report({ overview: repeated(33) })), "rejection_limit");

  const atTargetLimit = report({ overview: repeated(1), keyConcerns: [repeated(1)], risks: [repeated(1)] });
  assert.equal(prepare(atTargetLimit).repairPlan.targets.length, 3);
  assertIneligible(prepare({ ...atTargetLimit, reasoning: repeated(1) }), "target_limit");
  assertIneligible(prepare(report({ overview: repeated(1), reasoning: "\\".repeat(6000) })), "input_limit");
  assertIneligible(prepare(report({ overview: "x".repeat(20001) })), "narrative_inventory_unavailable");

  const verifiedFacts = Array(1024).fill({ field: "revenue", factType: "currency", canonicalValue: 123 });
  const prepareWithFacts = facts => prepareInitialNodeOutput(
    CombinedAnalysisSchema, report({ overview: repeated(1) }), "analysis node", { verifiedFacts: facts }
  );
  assert.equal(prepareWithFacts(verifiedFacts).repairPlan.eligible, true);
  assertIneligible(prepareWithFacts([...verifiedFacts, verifiedFacts[0]]), "verified_fact_limit");
});

test("a real projection rejection that depends on the previous field is ineligible", () => {
  const payload = report({ overview: "Revenue could rise materially", industry: "$123 in sales." });
  const serialized = JSON.stringify([payload.overview, payload.industry]);
  const { unsupported } = validateFinancialCandidates(serialized, []);
  assert.equal(unsupported.length, 1);
  assert.equal(unsupported[0].reason, "directional_projection_claim");
  assert.equal(serialized.slice(unsupported[0].candidate.startIndex, unsupported[0].candidate.endIndex), "$123");
  assertIneligible(prepare(payload), "unlocatable_rejection");
});

test("one unknown or unsafe location invalidates the entire plan", async () => {
  const schemaUrl = new URL("../src/schemas/researchSchemas.js?plan-location-tests", import.meta.url);
  const matcherUrl = new URL("../src/utils/researchIntegrity.js", import.meta.url);
  const narrativeUrl = new URL("../src/utils/financialNarrativeValidator.js", import.meta.url);
  const substitutes = new Map([
    [matcherUrl.href, `export * from ${JSON.stringify(matcherUrl.href)};
      export const validateFinancialCandidates = (text, [fixture]) => fixture(text);`],
    [narrativeUrl.href, `export * from ${JSON.stringify(narrativeUrl.href)};
      export function* iterateNarrativeRejections(report, fields) {
        yield { path: fields[0].path, category: "FINANCIAL_NUMBER" };
        if (report.reasoning !== "Balanced risks") {
          yield { path: report.reasoning, category: "FINANCIAL_NUMBER" };
        }
      }`]
  ]);
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context);
      const substitute = substitutes.get(result.url);
      if (context.parentURL === schemaUrl.href && substitute) {
        return { url: `data:text/javascript,${encodeURIComponent(substitute)}`, shortCircuit: true };
      }
      return result;
    }
  });
  let schema;
  try { schema = await import(schemaUrl.href); }
  finally { hook.deregister(); }

  const payload = report({ overview: "Revenue was 123.", industry: "Technology" });
  const run = (draft, fixture, assertActive) => schema.prepareInitialNodeOutput(
    schema.CombinedAnalysisSchema, draft, "analysis node", { verifiedFacts: [fixture] }, assertActive
  );
  const values = text => {
    const overviewStart = text.indexOf(payload.overview);
    const industryStart = text.indexOf(payload.industry);
    return { overviewStart, industryStart };
  };
  const rejected = spans => text => ({ valid: false, unsupported: spans(values(text), text).map(span => ({
    span, reason: "unsupported_numeric_claim"
  })) });
  const eligible = run(payload, rejected(({ industryStart }) => [{ startIndex: industryStart, endIndex: industryStart + 2 }]));
  assert.deepEqual(eligible.repairPlan.targets.map(target => target.path), ["overview", "industry"]);

  for (const spanFor of [
    ({ overviewStart, industryStart }, text) => {
      assert.equal(text.slice(overviewStart, industryStart + 2), 'Revenue was 123.","Te');
      return { startIndex: overviewStart, endIndex: industryStart + 2 };
    },
    ({ industryStart }) => ({ startIndex: industryStart }),
    ({ industryStart }) => ({ startIndex: industryStart + 1, endIndex: industryStart }),
    () => null
  ]) {
    const fixture = rejected((offsets, text) => [
      { startIndex: offsets.industryStart, endIndex: offsets.industryStart + 2 }, spanFor(offsets, text)
    ]);
    assertIneligible(run(payload, fixture), "unlocatable_rejection");
  }

  for (const unsafePath of ["unknown", "risks[01]", "risks[1]", "overview.extra", "__proto__.overview", "financialData.revenue"]) {
    assertIneligible(run({ ...payload, reasoning: unsafePath }, () => assert.fail("matcher ran after unauthorized path")), "unlocatable_rejection");
  }

  const failedPlan = run(payload, () => { throw new Error("PrivateMatcherFailure"); });
  assertIneligible(failedPlan, "planning_unavailable");
  assert.doesNotMatch(JSON.stringify(failedPlan), /PrivateMatcherFailure/);
  let checkpoints = 0;
  assertIneligible(run(payload, () => ({ valid: true, unsupported: [] }), () => {
    if (++checkpoints === 2) throw new Error("Request expired during planning");
  }), "planning_unavailable");
  assert.equal(checkpoints, 2);
});

test("financial precedence, public error shape and Task 1 first-rejection logs are preserved", async () => {
  await captureLogs(entries => {
    const payload = report({
      overview: "Peers lag and revenue was $39478561. PrivateDraftSentinel.",
      reasoning: "The company completed the acquisition of TargetBeta.",
      risks: ["Standalone working capital is limited."]
    });
    const { error, repairPlan } = prepare(payload);
    assert.equal(repairPlan.eligible, true);
    assert.throws(() => validateNodeOutput(CombinedAnalysisSchema, payload, "analysis node", { verifiedFacts: [] }), {
      code: "UNSUPPORTED_FINANCIAL_CLAIM", message: error.message, statusCode: 502
    });
    assert.throws(() => prepare({ ...payload, overview: "Durable business.", risks: ["Competition"] }), {
      code: "UNSUPPORTED_EVENT_STATUS_CLAIM"
    });
    const res = {
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; }
    };
    const requestId = "repair-planning-request";
    runWithRequestContext({ requestId }, () => {
      diagnosticValidationFailure("output", error);
      errorHandler(error, { method: "POST", path: "/research", requestId }, res, () => {});
    });
    assert.equal(res.statusCode, 502);
    assert.deepEqual(res.body, {
      status: "ERROR", message: "The report could not be verified against the financial data.",
      code: "UNSUPPORTED_FINANCIAL_CLAIM", requestId
    });
    const diagnostic = entries.filter(entry => entry.event === "research_validation");
    assert.equal(diagnostic.length, 1);
    assert.equal(diagnostic[0].fieldPath, "overview");
    assert.equal(diagnostic[0].validationCategory, "UNSUPPORTED_PEER_CLAIM");
    assert.equal(diagnostic[0].requestId, requestId);
    assert.doesNotMatch(JSON.stringify([entries, res.body, error, repairPlan]), /PrivateDraftSentinel|39478561|TargetBeta|completed the acquisition/);
    assert.doesNotMatch(error.stack, /PrivateDraftSentinel|39478561/);
  });
});

test("concurrent invocations keep drafts isolated and cancellation leaves the other full correction intact", { timeout: 7000 }, async () => {
  const previousKey = env.groqApiKey;
  env.groqApiKey = "synthetic-offline-key";
  const deadline = createRequestDeadline(5000);
  const otherDeadline = createRequestDeadline(5000);
  const bothCorrections = Promise.withResolvers();
  const finishOther = Promise.withResolvers();
  const calls = [];
  const sdkResponse = payload => ({ choices: [{ message: { content: JSON.stringify(payload) } }], usage: { total_tokens: 1 } });
  setGroqClient({ chat: { completions: { async create({ messages }, { signal }) {
    const text = messages[0].content;
    calls.push(text);
    const first = text.startsWith("Prompt A");
    if (text === "Prompt A") return sdkResponse(report({ overview: "Revenue was 123. PrivateDraftA." }));
    if (text === "Prompt B") return sdkResponse(report({ risks: ["Standalone working capital is limited. PrivateDraftB."] }));
    if (calls.length === 4) bothCorrections.resolve();
    if (first) {
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    }
    await finishOther.promise;
    return sdkResponse(report({ overview: "The other invocation completed." }));
  } } } });
  const run = (name, requestDeadline) => runWithRequestContext({ requestId: `planning-request-${name}` }, () =>
    workflowStorage.run({ requestDeadline }, () => executeNodeWithValidationRetry({
      promptBuilder: () => `Prompt ${name}`, schema: CombinedAnalysisSchema, nodeName: "analysis node", state: {}
    })));
  try {
    await captureLogs(async entries => {
      const first = assert.rejects(run("A", deadline), { code: "CLIENT_DISCONNECTED" });
      const other = run("B", otherDeadline);
      await bothCorrections.promise;
      deadline.disconnect();
      finishOther.resolve();
      await first;
      assert.equal((await other).overview, "The other invocation completed.");
      assert.equal(calls.length, 4);
      for (const name of ["A", "B"]) {
        const correction = calls.find(text => text.startsWith(`Prompt ${name}\n\n`));
        assert.match(correction, name === "A" ? /Remove all financial numbers/ : /Use only verified facts/);
      }
      const outputRejections = entries.filter(entry => entry.event === "research_validation" && entry.stage === "output");
      assert.deepEqual(outputRejections.map(entry => [entry.requestId, entry.fieldPath]), [
        ["planning-request-A", "overview"], ["planning-request-B", "risks[0]"]
      ]);
      assert.doesNotMatch(JSON.stringify([entries, calls]), /PrivateDraftA|PrivateDraftB|repairPlan/);
    });
  } finally {
    finishOther.resolve();
    deadline.dispose();
    otherDeadline.dispose();
    resetGroqClient();
    env.groqApiKey = previousKey;
  }
});

test("deterministic proposals preserve complete field-specific sentences in either order", async () => {
  const risk = "Delivery interruptions are an operational risk.";
  const assessment = "Service reliability can affect customer retention.";
  const bear = "Weaker demand could constrain operating performance.";
  const original = report();
  original.risks.push(risk);
  original.fundamentalAssessment.businessQuality = assessment;
  original.bearCase = bear;
  const draft = structuredClone(original);
  draft.risks[1] += " Revenue was $39478561.";
  draft.fundamentalAssessment.businessQuality = "The stock is undervalued. " + assessment;
  draft.bearCase = "Revenue was $123. " + bear;
  const snapshot = structuredClone(draft);
  await captureLogs(entries => {
    const result = proposeFinancialRepairs(draft, []);
    assert.equal(result.eligible, true);
    const replacements = Object.fromEntries(result.proposals.map(({path, replacement}) => [path, replacement]));
    assert.deepEqual(replacements, {
      bearCase: bear, "risks[1]": risk, "fundamentalAssessment.businessQuality": assessment
    });
    const candidate = structuredClone(draft);
    candidate.bearCase = replacements.bearCase;
    candidate.risks[1] = replacements["risks[1]"];
    candidate.fundamentalAssessment.businessQuality = replacements["fundamentalAssessment.businessQuality"];
    assert.deepEqual(validateNodeOutput(CombinedAnalysisSchema, candidate, "analysis node", { verifiedFacts: [] }), original);
    assert.deepEqual(draft, snapshot);
    assert.deepEqual(entries, []);
    assert.doesNotMatch(JSON.stringify(result), /39478561|undervalued/);
  });
});

test("unsupported categories, qualifiers, dependencies and uncertain boundaries yield no proposals", () => {
  const risk = "Delivery interruptions are an operational risk.";
  const unsafe = [
    "Revenue could rise to $123.", "Revenue fell in 2024.", "Standalone working capital is strong.",
    "The company outperformed its peers.", "Investors should buy the stock.", "Revenue was not $123.",
    "Reported revenue was $123.", "If demand improves, revenue could reach $123.",
    "Revenue was $123. The stock is undervalued.", "Revenue was $123; " + risk,
    "Revenue was $123 because deliveries slowed.", "Revenue was $123. However, " + risk,
    "Revenue was $123.50.", "Revenue was $123 according to management."
  ];
  for (const sentence of unsafe) {
    const draft = report({ risks: [risk + " " + sentence] });
    assert.deepEqual(proposeFinancialRepairs(draft, []), { eligible: false, proposals: [] }, sentence);
  }
  for (const overrides of [
    { risks: ["Revenue was $123."] },
    { industry: risk + " Revenue was $123." },
    { bearCase: risk + " Revenue was $123." },
    { risks: [risk + " Revenue was $123.", "The company outperformed its peers."] },
    { overview: "Revenue could rise materially", industry: "$123 in sales." },
    { risks: [risk + " Revenue was $123."], overview: "a".repeat(20001) },
    { confidence: "invalid", risks: [risk + " Revenue was $123."] }
  ]) assert.deepEqual(proposeFinancialRepairs(report(overrides), []), { eligible: false, proposals: [] });
  assert.deepEqual(proposeFinancialRepairs(report(), Array(1025).fill(null)), { eligible: false, proposals: [] });
});
