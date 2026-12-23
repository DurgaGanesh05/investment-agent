import test from "node:test";
import assert from "node:assert/strict";
import { createYahooFinanceOfflinePrototype } from "../src/prototypes/yahooFinanceOfflinePrototype.js";
import { clearFinancialCache, getFinancialCacheSize, getFinancialData } from "../src/services/financialDataService.js";

const listing = (symbol = "RELIANCE.NS") => ({ yahooSymbol: symbol, companyName: symbol === "HDFCBANK.NS" ? "HDFC Bank Limited" : "Reliance Industries Limited", exchangeCode: symbol.endsWith(".BO") ? "BSE" : "NSI", shareClass: "ORDINARY" });
const summary = expected => ({ price: { symbol: expected.yahooSymbol, longName: expected.companyName, exchangeName: expected.exchangeCode, shareClass: "ORDINARY" }, financialData: { financialCurrency: "INR", targetMeanPrice: 50, targetMedianPrice: 48, targetHighPrice: 70, targetLowPrice: 25, numberOfAnalystOpinions: 3 }, defaultKeyStatistics: { priceToBook: 2, enterpriseValue: 100, enterpriseToEbitda: 8 }, summaryDetail: { trailingPE: 10 } });
const row = (overrides = {}) => ({ date: new Date("2026-03-31T00:00:00.000Z"), TYPE: "ALL", periodType: "12M", totalRevenue: 1000, netIncome: -20, basicEPS: 0, dilutedEPS: -2, EBIT: 30, EBITDA: 60, normalizedEBITDA: 55, operatingCashFlow: 80, capitalExpenditure: -30, capitalExpenditureReported: -30, freeCashFlow: 50, cashAndCashEquivalents: 40, totalDebt: 20, commonStockEquity: 200, ordinarySharesNumber: 10, interestExpense: 4, investedCapital: 220, workingCapital: 0, ...overrides });
const client = (data, records, capture = []) => ({
  quoteSummary: async (symbol, options, context) => { capture.push({ symbol, options, signal: context.signal }); return context.attempt(async () => structuredClone(data)); },
  fundamentalsTimeSeries: async (symbol, options, context) => { capture.push({ symbol, options, signal: context.signal }); return context.attempt(async () => structuredClone(records)); }
});
const inspect = (expected, data = summary(expected), records = [row()], options = {}) => createYahooFinanceOfflinePrototype({ client: client(data, records), now: () => new Date("2026-12-11T00:00:00Z"), ...options }).inspect({ expectedListing: expected });

test("offline prototype maps corporate observations without verified-fact promotion", async () => {
  const expected = listing(); const capture = [];
  const result = await createYahooFinanceOfflinePrototype({ client: client(summary(expected), [row()], capture), now: () => new Date("2026-12-11T00:00:00Z") }).inspect({ expectedListing: expected });
  assert.equal(result.status, "available"); assert.equal(result.provider, "YAHOO_FINANCE_OFFLINE_PROTOTYPE");
  assert.equal(result.logicalOperations, 2); assert.equal(result.syntheticAttempts, 2);
  assert.equal(capture[0].options.modules.includes("financialData"), true);
  assert.deepEqual(capture[1].options, { period1: "2021-01-01", type: "annual", module: "all" });
  assert.equal(result.statements[0].date, "2026-03-31"); assert.equal(result.statements[0].periodType, "Annual");
  assert.equal(result.statements[0].fields.netIncome.value, -20); assert.equal(result.statements[0].fields.basicEPS.value, 0);
  assert.equal(result.statements[0].fields.capitalExpenditure.value, -30);
  assert.equal(result.statements[0].fields.freeCashFlow.definition, "UNVERIFIED");
  assert.equal(result.statements[0].currency, null); assert.equal(result.reportedFinancialCurrency, "INR");
  assert.equal(result.statements[0].accountingBasis, "UNKNOWN"); assert.equal(result.statements[0].monetaryScale, "UNKNOWN");
  assert.equal(result.productionFactEligible, false); assert.equal(result.quoteSummary.targetMeanPrice.sourceModule, "financialData");
  assert.equal(result.quoteSummary.targetMeanPrice.asOf, null); assert.equal(result.quoteSummary.trailingPE.value, 10);
});

test("banking and BSE examples keep their separately supplied listing and source fields", async () => {
  for (const symbol of ["HDFCBANK.NS", "RELIANCE.BO"]) {
    const expected = listing(symbol); const result = await inspect(expected);
    assert.equal(result.status, "available"); assert.equal(result.identity.symbol, symbol);
    assert.equal(result.identity.exchangeCode, symbol.endsWith(".BO") ? "BSE" : "NSI");
    assert.equal(result.identity.assurance, "SYNTHETIC_COMPARISON_ONLY");
    assert.equal(result.statements[0].fields.EBIT.productionFactEligible, false);
  }
});

test("incorrect issuer, exchange, symbol, share class and unverified BSE mappings fail closed", async () => {
  const expected = listing();
  for (const price of [
    { ...summary(expected).price, longName: "Different Issuer" },
    { ...summary(expected).price, exchangeName: "BSE" },
    { ...summary(expected).price, symbol: "HDFCBANK.NS" },
    { ...summary(expected).price, shareClass: "PREFERENCE" },
    { ...summary(expected).price, shareClass: undefined }
  ]) assert.equal((await inspect(expected, { ...summary(expected), price })).reason, "IDENTITY_MISMATCH");
  const bse = listing("RELIANCE.BO");
  assert.equal((await inspect({ ...bse, yahooSymbol: "500325.BO" }, summary(bse))).reason, "IDENTITY_MISMATCH");
});

test("missing currency, scale, basis and optional numbers remain unknown, not zero", async () => {
  const expected = listing(); const data = summary(expected); delete data.financialData.financialCurrency;
  const result = await inspect(expected, data, [row({ totalRevenue: undefined, EBIT: null, EBITDA: Infinity, netIncome: NaN, ordinarySharesNumber: -1 })]);
  assert.equal(result.status, "available"); assert.equal(result.reportedFinancialCurrency, null);
  const fields = result.statements[0].fields;
  assert.equal(fields.totalRevenue.state, "MISSING"); assert.equal(fields.totalRevenue.value, null);
  assert.equal(fields.EBIT.state, "MISSING"); assert.equal(fields.EBITDA.state, "INVALID");
  assert.equal(fields.netIncome.state, "INVALID"); assert.equal(fields.ordinarySharesNumber.state, "INVALID");
  assert.equal(fields.workingCapital.value, 0); assert.equal(fields.capitalExpenditure.value, -30);
  assert.equal(fields.EBITDA.accountingBasis, "UNKNOWN"); assert.equal(fields.EBITDA.monetaryScale, "UNKNOWN");
});

test("annual, quarterly and trailing periods are explicit and never inferred from 12M alone", async () => {
  const expected = listing();
  for (const [period, source, label] of [["annual", "12M", "Annual"], ["quarterly", "3M", "Quarterly"], ["trailing", "12M", "Trailing"]]) {
    const prototype = createYahooFinanceOfflinePrototype({ client: client(summary(expected), [row({ periodType: source })]) });
    const result = await prototype.inspect({ expectedListing: expected, period });
    assert.equal(result.statements[0].periodType, label); assert.equal(result.statements[0].accountingBasis, "UNKNOWN");
  }
  assert.equal((await inspect(expected, summary(expected), [row({ periodType: "3M" })])).reason, "PERIOD_MISMATCH");
});

test("same-period conflicts fail closed in both orders; exact duplicates deduplicate", async () => {
  const expected = listing();
  for (const reversed of [false, true]) {
    const rows = [row(), row({ totalRevenue: 2000 })]; if (reversed) rows.reverse();
    assert.equal((await inspect(expected, summary(expected), rows)).reason, "CONFLICTING_OBSERVATIONS");
    const differentMetadata = [row({ sourceBasis: "CONSOLIDATED" }), row({ sourceBasis: "STANDALONE" })];
    if (reversed) differentMetadata.reverse();
    assert.equal((await inspect(expected, summary(expected), differentMetadata)).reason, "CONFLICTING_OBSERVATIONS");
  }
  assert.equal((await inspect(expected, summary(expected), [row(), row()])).statements.length, 1);
  assert.equal((await inspect(expected, summary(expected), [row(), row({ date: new Date("2025-03-31T00:00:00Z") })])).statements.length, 2);
});

test("synthetic attempt ceiling counts every invoked attempt separately from logical operations", async () => {
  const expected = listing(); let dispatched = 0;
  const fake = {
    quoteSummary: async (_symbol, _opts, { attempt }) => { await attempt(() => { dispatched++; }); return attempt(() => { dispatched++; return summary(expected); }); },
    fundamentalsTimeSeries: async (_symbol, _opts, { attempt }) => attempt(() => { dispatched++; return [row()]; })
  };
  const result = await createYahooFinanceOfflinePrototype({ client: fake, maxAttempts: 2 }).inspect({ expectedListing: expected });
  assert.equal(result.status, "unavailable"); assert.equal(result.reason, "ATTEMPT_LIMIT");
  assert.equal(result.logicalOperations, 2); assert.equal(result.syntheticAttempts, 2); assert.equal(dispatched, 2);
});

test("synthetic deadline, cancellation and upstream errors fail safely without leaking raw content", async () => {
  const expected = listing(); let release;
  const stalled = { quoteSummary: (_s, _o, { attempt }) => attempt(() => new Promise(resolve => { release = resolve; })), fundamentalsTimeSeries: async () => [] };
  const pending = createYahooFinanceOfflinePrototype({ client: stalled, timeoutMs: 20 }).inspect({ expectedListing: expected });
  const [result] = await Promise.all([pending, new Promise(resolve => setTimeout(resolve, 30))]);
  assert.equal(result.reason, "TIMEOUT"); release(summary(expected));
  const controller = new AbortController(); controller.abort();
  assert.equal((await createYahooFinanceOfflinePrototype({ client: stalled }).inspect({ expectedListing: expected, signal: controller.signal })).reason, "CANCELLED");
  const bad = { quoteSummary: async () => { throw new Error("SECRET_RAW_RESPONSE"); }, fundamentalsTimeSeries: async () => [] };
  const unavailable = await createYahooFinanceOfflinePrototype({ client: bad }).inspect({ expectedListing: expected });
  assert.equal(unavailable.reason, "PROVIDER_UNAVAILABLE"); assert.equal(JSON.stringify(unavailable).includes("SECRET_RAW_RESPONSE"), false);
});

test("prototype is not a registered production financial provider and does not populate cache", async () => {
  clearFinancialCache();
  await assert.rejects(getFinancialData("RELIANCE.NS", { expectedIdentity: { providerSource: "YAHOO_FINANCE_OFFLINE_PROTOTYPE" } }), { code: "INVALID_PROVIDER_ADAPTER" });
  await inspect(listing());
  assert.equal(getFinancialCacheSize(), 0);
});
