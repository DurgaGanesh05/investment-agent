import test from "node:test";
import assert from "node:assert/strict";
import YahooFinance from "yahoo-finance2";
import { createYahooFinanceActualOfflineClient } from "../src/prototypes/yahooFinanceActualOfflineClient.js";
import { createYahooFinanceOfflinePrototype } from "../src/prototypes/yahooFinanceOfflinePrototype.js";
import { getFinancialData, getFinancialCacheSize, clearFinancialCache } from "../src/services/financialDataService.js";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SYMBOL = "RELIANCE.NS";
const listing = { yahooSymbol: SYMBOL, companyName: "Reliance Industries Limited", exchangeCode: "NSI" };
const timestamp = Date.parse("2026-03-31T00:00:00.000Z") / 1000;
const step = (host, path, body = "", extras = {}) => ({ host, path, body: typeof body === "string" ? body : JSON.stringify(body), ...extras });
const cookie = () => step("finance.yahoo.com", "/quote/AAPL", "", { headers: { "set-cookie": "A3=synthetic; Domain=.yahoo.com; Path=/; Secure" } });
const crumb = () => step("query1.finance.yahoo.com", "/v1/test/getcrumb", "synthetic_crumb");
const quote = (result = { price: { maxAge: 1, priceHint: 2, quoteType: "EQUITY", symbol: SYMBOL, underlyingSymbol: null, shortName: "Reliance", longName: "Reliance Industries Limited", lastMarket: null, fromCurrency: null, exchangeName: "NSI" }, financialData: { maxAge: 1, recommendationKey: "none", financialCurrency: "INR", targetMeanPrice: 50 }, defaultKeyStatistics: { maxAge: 1, priceHint: 2, category: null, fundFamily: null, legalType: null, lastSplitFactor: null, priceToBook: 2 }, summaryDetail: { maxAge: 1, priceHint: 2, fulldayPrice: 1, currency: "INR", algorithm: null, tradeable: false, fromCurrency: null, lastMarket: null, trailingPE: 10 } }) => step("query2.finance.yahoo.com", `/v10/finance/quoteSummary/${SYMBOL}`, { quoteSummary: { result: [result], error: null } });
const series = (name, value, extra = {}) => ({ meta: { symbol: [SYMBOL], type: [name] }, timestamp: [timestamp], [name]: [{ asOfDate: "2026-03-31", periodType: "12M", reportedValue: { raw: value }, ...extra }] });
const fundamentals = (rows = [series("annualTotalRevenue", 1000), series("annualNetIncome", -20), series("annualCapitalExpenditure", -30)]) => step("query1.finance.yahoo.com", `/ws/fundamentals-timeseries/v1/finance/timeseries/${SYMBOL}`, { timeseries: { result: rows, error: null } });
const inspect = (fixtures, config = {}, signal) => {
  const client = createYahooFinanceActualOfflineClient({ fixtures, operationTimeoutMs: config.operationTimeoutMs ?? 200 });
  const prototype = createYahooFinanceOfflinePrototype({ client, maxAttempts: config.maxAttempts ?? 12, timeoutMs: config.timeoutMs ?? 1000, now: () => new Date("2026-12-11T00:00:00Z") });
  return { client, pending: prototype.inspect({ expectedListing: listing, period: config.period ?? "annual", signal }) };
};
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test("actual library initializes offline then parses mocked cookie, crumb, quote and fundamentals", async () => {
  const { client, pending } = inspect([cookie(), crumb(), quote(), fundamentals()]);
  assert.equal(client.diagnostics().dispatched, 0);
  const result = await pending;
  assert.equal(result.status, "available", JSON.stringify(result));
  assert.equal(result.logicalOperations, 2); assert.equal(result.syntheticAttempts, 4);
  assert.deepEqual(client.diagnostics(), { dispatched: 4, fixturesRemaining: 0 });
  assert.equal(result.identity.symbol, SYMBOL); assert.equal(result.identity.assurance, "SYNTHETIC_COMPARISON_ONLY");
  assert.equal(result.statements[0].fields.totalRevenue.value, 1000);
  assert.equal(result.statements[0].fields.netIncome.value, -20);
  assert.equal(result.statements[0].fields.capitalExpenditure.value, -30);
  assert.equal(result.statements[0].fields.EBIT.state, "MISSING");
  assert.equal(result.statements[0].fields.capitalExpenditure.definition, "UNVERIFIED");
  assert.equal(result.statements[0].accountingBasis, "UNKNOWN"); assert.equal(result.statements[0].currency, null);
  assert.equal(result.statements[0].monetaryScale, "UNKNOWN"); assert.equal(result.productionFactEligible, false);
  assert.equal(result.quoteSummary.targetMeanPrice.value, 50);
});

test("actual client initialization and validation never fall back to global fetch", async () => {
  const original = globalThis.fetch; let uncontrolled = 0;
  globalThis.fetch = async () => { uncontrolled++; throw new Error("UNCONTROLLED_GLOBAL_FETCH"); };
  try {
    const { client, pending } = inspect([cookie(), crumb(), quote(), fundamentals()]);
    assert.equal((await pending).status, "available");
    assert.equal(client.diagnostics().dispatched, 4); assert.equal(uncontrolled, 0);
    const broken = inspect([cookie(), crumb(), quote({ price: {} })]);
    assert.equal((await broken.pending).reason, "MALFORMED_RESPONSE");
    await delay(5); assert.equal(uncontrolled, 0);
  } finally { globalThis.fetch = original; }
});

test("actual library malformed response and 401, 403, 429, 5xx and network failures are safely classified without retry", async () => {
  for (const [status, reason] of [[401,"AUTH_FAILED"], [403,"AUTH_FAILED"], [429,"RATE_LIMITED"], [503,"UPSTREAM_ERROR"]]) {
    const first = step("finance.yahoo.com", "/quote/AAPL", "PRIVATE_RAW_SECRET", { status });
    const { client, pending } = inspect([first, cookie()]); const result = await pending;
    assert.equal(result.reason, reason); assert.equal(result.syntheticAttempts, 1); assert.equal(client.diagnostics().dispatched, 1);
    assert.equal(client.diagnostics().fixturesRemaining, 1); assert.equal(JSON.stringify(result).includes("PRIVATE_RAW_SECRET"), false);
  }
  const network = inspect([step("finance.yahoo.com", "/quote/AAPL", "", { kind: "network-error" }), cookie()]);
  assert.equal((await network.pending).reason, "NETWORK_ERROR"); assert.equal(network.client.diagnostics().dispatched, 1);
  const broken = inspect([cookie(), crumb(), step("query2.finance.yahoo.com", `/v10/finance/quoteSummary/${SYMBOL}`, "PRIVATE_RAW_SECRET")]);
  const malformed = await broken.pending;
  assert.equal(malformed.reason, "MALFORMED_RESPONSE"); assert.equal(JSON.stringify(malformed).includes("PRIVATE_RAW_SECRET"), false);
  const quoteRateLimit = inspect([cookie(), crumb(), { ...quote(), status: 429 }, quote()]);
  assert.equal((await quoteRateLimit.pending).reason, "RATE_LIMITED");
  assert.equal(quoteRateLimit.client.diagnostics().dispatched, 3);
  assert.equal(quoteRateLimit.client.diagnostics().fixturesRemaining, 1);
  const financialError = inspect([cookie(), crumb(), quote(), { ...fundamentals(), status: 503 }]);
  assert.equal((await financialError.pending).reason, "UPSTREAM_ERROR");
  assert.equal(financialError.client.diagnostics().dispatched, 4);
});

test("actual library HTTPError exposes status; fixture boundary sanitizes it", async () => {
  const yahoo = new YahooFinance({ fetch: async () => new Response("synthetic private body", { status: 429 }), versionCheck: false, validation: { logErrors: false, logOptionsErrors: false } });
  const original = console.error; let logs = 0;
  try {
    console.error = () => { logs++; };
    await assert.rejects(yahoo.fundamentalsTimeSeries(SYMBOL, { period1: "2021-01-01", type: "annual", module: "all" }), error => error.name === "HTTPError" && error.code === 429);
    assert.equal(logs, 1);
  } finally { console.error = original; }
});

test("redirect and consent paths fail closed before a follow-up request", async () => {
  const redirect = step("finance.yahoo.com", "/quote/AAPL", "", { status: 302, headers: { location: "https://consent.yahoo.com/" } });
  const { client, pending } = inspect([redirect, cookie()]); const result = await pending;
  assert.equal(result.reason, "REDIRECT_BLOCKED"); assert.equal(result.syntheticAttempts, 1);
  assert.equal(client.diagnostics().dispatched, 1); assert.equal(client.diagnostics().fixturesRemaining, 1);
});

test("attempt ceiling blocks library's next actual mock dispatch before it occurs", async () => {
  const { client, pending } = inspect([cookie(), crumb(), quote(), fundamentals()], { maxAttempts: 2 });
  const result = await pending;
  assert.equal(result.reason, "ATTEMPT_LIMIT"); assert.equal(result.syntheticAttempts, 2);
  assert.equal(client.diagnostics().dispatched, 2); assert.equal(client.diagnostics().fixturesRemaining, 2);
});

test("operation timeout, overall deadline and cancellation prevent subsequent dispatch", async () => {
  const stall = () => step("finance.yahoo.com", "/quote/AAPL", "", { kind: "stall" });
  const timeout = inspect([stall(), crumb()], { operationTimeoutMs: 20 });
  const [timed] = await Promise.all([timeout.pending, delay(30)]);
  assert.equal(timed.reason, "OPERATION_TIMEOUT"); assert.equal(timeout.client.diagnostics().dispatched, 1);
  const session = inspect([stall(), crumb()], { operationTimeoutMs: 1000, timeoutMs: 20 });
  const [expired] = await Promise.all([session.pending, delay(30)]);
  assert.equal(expired.reason, "TIMEOUT"); assert.equal(session.client.diagnostics().dispatched, 1);
  const controller = new AbortController();
  const cancelled = inspect([stall(), crumb()], { operationTimeoutMs: 1000 }, controller.signal);
  await delay(5); controller.abort();
  assert.equal((await cancelled.pending).reason, "CANCELLED"); assert.equal(cancelled.client.diagnostics().dispatched, 1);
  await delay(5); assert.equal(cancelled.client.diagnostics().dispatched, 1);
});

test("queued actual-library work cancelled before dispatch does not consume another fixture", async () => {
  const client = createYahooFinanceActualOfflineClient({ fixtures: [step("finance.yahoo.com", "/quote/AAPL", "", { kind: "stall" }), cookie()], operationTimeoutMs: 1000 });
  const proto = createYahooFinanceOfflinePrototype({ client, maxAttempts: 12, timeoutMs: 1000 });
  const first = new AbortController(), second = new AbortController();
  const a = proto.inspect({ expectedListing: listing, signal: first.signal }); await delay(5);
  const b = proto.inspect({ expectedListing: listing, signal: second.signal }); await delay(5);
  second.abort(); assert.equal((await b).reason, "CANCELLED");
  first.abort(); assert.equal((await a).reason, "CANCELLED"); await delay(10);
  assert.deepEqual(client.diagnostics(), { dispatched: 1, fixturesRemaining: 1 });
});

test("actual library drops raw zero, while the fixture parser preserves it", async () => {
  const raw = JSON.stringify({ timeseries: { result: [series("annualTotalRevenue", 1000), series("annualNetIncome", 0)], error: null } });
  const yahoo = new YahooFinance({ fetch: async () => new Response(raw), versionCheck: false, validation: { logErrors: false, logOptionsErrors: false } });
  const transformed = await yahoo.fundamentalsTimeSeries(SYMBOL, { period1: "2021-01-01", type: "annual", module: "all" });
  assert.equal(transformed[0].totalRevenue, 1000); assert.equal(Object.hasOwn(transformed[0], "netIncome"), false);
  const { pending } = inspect([cookie(), crumb(), quote(), fundamentals([series("annualTotalRevenue", 1000), series("annualNetIncome", 0)])]);
  const result = await pending; assert.equal(result.status, "available");
  assert.equal(result.statements[0].fields.netIncome.value, 0);
  assert.equal(result.statements[0].fields.netIncome.state, "PRESENT");
});

test("zero-only and mixed financial fixtures preserve zero, negative, and missing separately", async () => {
  for (const rows of [[series("annualNetIncome", 0)], [series("annualNetIncome", 0), series("annualTotalRevenue", 12), series("annualCapitalExpenditure", -4)]]) {
    const result = await inspect([cookie(), crumb(), quote(), fundamentals(rows)]).pending;
    assert.equal(result.status, "available", JSON.stringify(result));
    const fields = result.statements[0].fields;
    assert.deepEqual([fields.netIncome.state, fields.netIncome.value], ["PRESENT", 0]);
    assert.deepEqual([fields.EBIT.state, fields.EBIT.value], ["MISSING", null]);
    if (rows.length > 1) assert.deepEqual([fields.totalRevenue.value, fields.capitalExpenditure.value], [12, -4]);
  }
});

test("raw issuer must be present, unambiguous and match the requested listing", async () => {
  for (const symbols of [["HDFCBANK.NS"], undefined, [], [SYMBOL, "HDFCBANK.NS"]]) {
    const row = series("annualNetIncome", 20); row.meta.symbol = symbols;
    assert.equal((await inspect([cookie(), crumb(), quote(), fundamentals([row])]).pending).reason, "IDENTITY_MISMATCH");
  }
});

test("source type and period prefixes are validated before normalized collisions", async () => {
  for (const rows of [
    [series("annualNetIncome", 20), series("trailingNetIncome", 30)],
    [series("trailingNetIncome", 30), series("annualNetIncome", 20)],
    [series("quarterlyNetIncome", 20)]
  ]) assert.equal((await inspect([cookie(), crumb(), quote(), fundamentals(rows)]).pending).reason, "PERIOD_MISMATCH");
  for (const types of [undefined, [], ["annualTotalRevenue"], ["annualNetIncome", "annualTotalRevenue"]]) {
    const row = series("annualNetIncome", 20); row.meta.type = types;
    assert.equal((await inspect([cookie(), crumb(), quote(), fundamentals([row])]).pending).reason, "MALFORMED_RESPONSE");
  }
});

test("requested quarterly and trailing raw prefixes retain their distinct periods", async () => {
  for (const [period, sourcePeriod] of [["quarterly", "3M"], ["trailing", "12M"]]) {
    const row = series(`${period}NetIncome`, 0, { periodType: sourcePeriod });
    const result = await inspect([cookie(), crumb(), quote(), fundamentals([row])], { period }).pending;
    assert.equal(result.status, "available", JSON.stringify(result));
    assert.equal(result.statements[0].periodType, period === "quarterly" ? "Quarterly" : "Trailing");
    assert.equal(result.statements[0].fields.netIncome.value, 0);
  }
});

test("identical raw duplicates deduplicate; contradictory metadata does not", async () => {
  const row = series("annualNetIncome", 20);
  const accepted = await inspect([cookie(), crumb(), quote(), fundamentals([row, structuredClone(row)])]).pending;
  assert.equal(accepted.status, "available"); assert.equal(accepted.statements[0].fields.netIncome.value, 20);
  const changed = structuredClone(row); changed.annualNetIncome[0].reportedValue.extra = "different";
  for (const rows of [[row, changed], [changed, row]]) assert.equal((await inspect([cookie(), crumb(), quote(), fundamentals(rows)]).pending).reason, "CONFLICTING_OBSERVATIONS");
});

test("financial arrays require exact alignment, valid dates and finite numeric observations", async () => {
  const extraValue = series("annualNetIncome", 20); extraValue.annualNetIncome.push(structuredClone(extraValue.annualNetIncome[0]));
  const extraTime = series("annualNetIncome", 20); extraTime.timestamp.push(timestamp);
  const missing = series("annualNetIncome", 20); missing.annualNetIncome[0] = null;
  const wrongDate = series("annualNetIncome", 20, { asOfDate: "2025-03-31" });
  for (const row of [extraValue, extraTime, missing, wrongDate, series("annualNetIncome", "20"), series("annualNetIncome", NaN), series("annualNetIncome", Infinity)]) {
    assert.equal((await inspect([cookie(), crumb(), quote(), fundamentals([row])]).pending).reason, "MALFORMED_RESPONSE");
  }
  const multiple = series("annualNetIncome", 20);
  multiple.timestamp.push(Date.parse("2025-03-31T00:00:00Z") / 1000);
  multiple.annualNetIncome.push({ asOfDate: "2025-03-31", periodType: "12M", reportedValue: { raw: 0 } });
  const result = await inspect([cookie(), crumb(), quote(), fundamentals([multiple])]).pending;
  assert.equal(result.status, "available"); assert.deepEqual(result.statements.map(s => s.fields.netIncome.value), [20, 0]);
});

test("concurrent actual-client operations retain their own raw fixture observations", async () => {
  const client = createYahooFinanceActualOfflineClient({ fixtures: [fundamentals([series("annualNetIncome", 11)]), fundamentals([series("annualNetIncome", 22)])] });
  const signal = new AbortController().signal;
  const context = { signal, attempt: operation => operation(signal) };
  const options = { period1: "2021-01-01", type: "annual", module: "all" };
  const [first, second] = await Promise.all([client.fundamentalsTimeSeries(SYMBOL, options, context), client.fundamentalsTimeSeries(SYMBOL, options, context)]);
  assert.equal(first[0].netIncome, 11); assert.equal(second[0].netIncome, 22);
  await assert.rejects(client.fundamentalsTimeSeries(SYMBOL, options, context), { code: "MOCK_SCRIPT_EXHAUSTED" });
});

test("actual quoteSummary fixture retains related numeric zero values", async () => {
  for (const zero of [0, { raw: 0, fmt: "0" }]) {
    const summary = JSON.parse(quote().body).quoteSummary.result[0];
    summary.financialData.targetMeanPrice = zero; summary.summaryDetail.trailingPE = zero;
    const result = await inspect([cookie(), crumb(), quote(summary), fundamentals()]).pending;
    assert.equal(result.status, "available", JSON.stringify(result));
    assert.deepEqual([result.quoteSummary.targetMeanPrice.state, result.quoteSummary.targetMeanPrice.value], ["PRESENT", 0]);
    assert.deepEqual([result.quoteSummary.trailingPE.state, result.quoteSummary.trailingPE.value], ["PRESENT", 0]);
  }
});

test("raw duplicate or incompatible periods fail before library silently merges them", async () => {
  for (const rows of [
    [series("annualTotalRevenue", 1000), series("annualTotalRevenue", 2000)],
    [series("annualTotalRevenue", 2000), series("annualTotalRevenue", 1000)],
    [series("annualTotalRevenue", 1000), series("annualNetIncome", 20, { periodType: "3M" })]
  ]) {
    const { pending } = inspect([cookie(), crumb(), quote(), fundamentals(rows)]);
    assert.equal((await pending).reason, "CONFLICTING_OBSERVATIONS");
  }
});

test("raw period dates that disagree with timestamps fail closed", async () => {
  const { pending } = inspect([cookie(), crumb(), quote(), fundamentals([series("annualTotalRevenue", 1000, { asOfDate: "2025-03-31" })])]);
  assert.equal((await pending).reason, "MALFORMED_RESPONSE");
});

test("real client bridge is fixture-only, unregistered and cannot populate production cache", async () => {
  assert.throws(() => createYahooFinanceActualOfflineClient({ fixtures: [() => {}] }));
  clearFinancialCache();
  await assert.rejects(getFinancialData(SYMBOL, { expectedIdentity: { providerSource: "YAHOO_FINANCE_OFFLINE_PROTOTYPE" } }), { code: "INVALID_PROVIDER_ADAPTER" });
  const { pending } = inspect([cookie(), crumb(), quote(), fundamentals()]); assert.equal((await pending).status, "available");
  assert.equal(getFinancialCacheSize(), 0);
});

test("production source never imports or initializes the isolated Yahoo prototype", () => {
  const root = fileURLToPath(new URL("../src/", import.meta.url));
  const scan = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (directory === root && entry.name === "prototypes") continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) scan(path);
      else if (entry.name.endsWith(".js")) assert.doesNotMatch(readFileSync(path, "utf8"), /yahoo-finance2|yahooFinanceActualOfflineClient|yahooFinanceOfflinePrototype/);
    }
  };
  scan(root);
});
