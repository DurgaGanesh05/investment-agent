import test from "node:test";
import assert from "node:assert/strict";
import { planSmoke, executeSmoke, redactSecrets } from "../live/liveSmokeRunner.js";

const authorized = { RUN_LIVE_TESTS: "1" };
const credentials = { indianApiApiKey: "synthetic-indian-secret", groqApiKey: "synthetic-groq-secret" };

const harness = () => {
  const requests = [];
  const generations = [];
  const logs = [];
  let clears = 0;
  const dependencies = {
    createAdapter: ({ fetchEndpoint }) => ({ fetchEndpoint }),
    fetchEndpoint: async (path, params, options) => { requests.push({ path, params, options }); return {}; },
    getData: async (ticker, { adapter, companyName }) => {
      await adapter.fetchEndpoint("stock", { name: companyName });
      return {
        company: { issuerType: ticker === "RELIANCE.NS" ? "CORPORATE" : "BANK" },
        metadata: { source: "IndianAPI", completeness: { complete: true, status: "COMPLETE", reportingBasis: "UNKNOWN", consolidationCompatibility: "UNVERIFIED_UNKNOWN" } },
        financials: { annualPeriods: [{ consolidated: null }], cashAndEquivalents: null, freeCashFlow: null }
      };
    },
    metrics: (data) => data.company.issuerType === "BANK"
      ? { current: { bankingOperatingIncome: 1, grossProfitMargin: null, operatingProfitMargin: null, netProfitMargin: null, debtToEquityRatio: null, currentRatio: null, workingCapital: null } }
      : { current: { currentRatio: 1, workingCapital: 1 }, metricMetadata: { current: { currentRatio: { reportingBasis: "UNKNOWN" }, workingCapital: { reportingBasis: "UNKNOWN" } } } },
    clearCache: () => { clears++; },
    generate: async (prompt, options) => { generations.push({ prompt, options }); return { status: "ok", provider: "groq", check: "connectivity" }; },
    log: (line) => logs.push(JSON.parse(line))
  };
  return { requests, generations, logs, dependencies, get clears() { return clears; } };
};

const run = (args, h, overrides = {}) => executeSmoke(args, { settings: authorized, credentials, dependencies: h.dependencies, ...overrides });

test("smoke planning selects explicit fixtures and preserves provider defaults", () => {
  assert.deepEqual(planSmoke(["--provider=indianapi", "--ticker=HDFCBANK.NS"]), { indianApiTargets: ["HDFCBANK.NS"], groq: false });
  assert.deepEqual(planSmoke(["--provider=indianapi", "--ticker=RELIANCE.NS"]), { indianApiTargets: ["RELIANCE.NS"], groq: false });
  assert.deepEqual(planSmoke(["--provider=indianapi"]), { indianApiTargets: ["RELIANCE.NS", "HDFCBANK.NS"], groq: false });
  assert.deepEqual(planSmoke(["--provider=groq"]), { indianApiTargets: [], groq: true });
  assert.deepEqual(planSmoke(["--provider=all"]), { indianApiTargets: ["RELIANCE.NS", "HDFCBANK.NS"], groq: true });
  assert.deepEqual(planSmoke(["--provider=all", "--ticker=HDFCBANK.NS"]), { indianApiTargets: ["HDFCBANK.NS"], groq: true });
});

test("smoke planning rejects invalid, duplicate, conflicting and irrelevant arguments", () => {
  for (const args of [[], ["--provider"], ["--provider="], ["--provider=other"], ["--provider=indianapi", "--other=x"], ["--provider=indianapi", "--ticker"], ["--provider=indianapi", "--ticker="], ["--provider=indianapi", "--ticker=abc"], ["--provider=indianapi", "--ticker=INFY.NS"], ["--provider=groq", "--ticker=HDFCBANK.NS"], ["--provider=all", "--provider=groq"], ["--provider=all", "--provider=all"], ["--provider=all", "--ticker=RELIANCE.NS", "--ticker=HDFCBANK.NS"], ["--provider=all", "positional"], ["--provider=all=groq"]]) {
    assert.throws(() => planSmoke(args), Error, JSON.stringify(args));
  }
});

test("smoke execution invokes only selected IndianAPI fixture with zero retries", async () => {
  for (const [ticker, name] of [["HDFCBANK.NS", "HDFC Bank"], ["RELIANCE.NS", "Reliance Industries"]]) {
    const h = harness();
    await run(["--provider=indianapi", `--ticker=${ticker}`], h);
    assert.deepEqual(h.requests, [{ path: "stock", params: { name }, options: { maxRetries: 0 } }]);
    assert.equal(h.generations.length, 0);
    assert.deepEqual(h.logs[0].results.map((item) => item.ticker), [ticker]);
    assert.equal(h.logs[0].httpRequests, 1);
    assert.equal(h.clears, 2);
  }
});

test("default and combined smoke execution respect provider request budgets", async () => {
  for (const [args, stocks, groq] of [
    [["--provider=indianapi"], 2, 0], [["--provider=groq"], 0, 1],
    [["--provider=all"], 2, 1], [["--provider=all", "--ticker=HDFCBANK.NS"], 1, 1]
  ]) {
    const h = harness();
    await run(args, h);
    assert.equal(h.requests.length, stocks);
    assert.equal(h.generations.length, groq);
    for (const request of h.requests) assert.equal(request.options.maxRetries, 0);
    for (const generation of h.generations) assert.equal(generation.options.maxRetries, 0);
  }
});

test("invalid arguments, authorization and missing credentials cause zero provider calls", async () => {
  for (const [args, overrides] of [
    [["--provider=all", "--unknown=x"], {}],
    [["--provider=all"], { settings: {} }],
    [["--provider=all"], { settings: { SKIP_LIVE_TESTS: "1" } }],
    [["--provider=all"], { settings: { RUN_LIVE_TESTS: "1", SKIP_LIVE_TESTS: "1" } }],
    [["--provider=all"], { credentials: { indianApiApiKey: "", groqApiKey: credentials.groqApiKey } }],
    [["--provider=all"], { credentials: { indianApiApiKey: credentials.indianApiApiKey, groqApiKey: "" } }],
    [["--provider=groq"], { credentials: { groqApiKey: " " } }]
  ]) {
    const h = harness();
    await assert.rejects(run(args, h, overrides));
    assert.equal(h.requests.length, 0);
    assert.equal(h.generations.length, 0);
    assert.equal(h.clears, 0);
  }
});

test("provider failures propagate without later calls and clear smoke cache", async () => {
  const h = harness();
  h.dependencies.fetchEndpoint = async () => { throw new Error("synthetic provider failure"); };
  await assert.rejects(run(["--provider=all"], h), /synthetic provider failure/);
  assert.equal(h.generations.length, 0);
  assert.equal(h.clears, 2);
  const g = harness();
  g.dependencies.generate = async () => { throw new Error("synthetic Groq failure"); };
  await assert.rejects(run(["--provider=groq"], g), /synthetic Groq failure/);
});

test("smoke error redaction removes synthetic credentials", () => {
  const result = redactSecrets(`failure ${credentials.indianApiApiKey} ${credentials.groqApiKey} authorization: BearerSecret`, credentials);
  assert.ok(!result.includes(credentials.indianApiApiKey));
  assert.ok(!result.includes(credentials.groqApiKey));
  assert.ok(!result.includes("BearerSecret"));
});

test("importing smoke helpers does not invoke providers", async () => {
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = () => { calls++; throw new Error("unexpected fetch"); };
  try { await import(`../live/liveSmokeRunner.js?import-check=${Date.now()}`); }
  finally { globalThis.fetch = original; }
  assert.equal(calls, 0);
});
