/**
 * Offline-only Yahoo interface experiment. This module has no network client,
 * production adapter interface, cache, registry entry or financial facts.
 * The injected synthetic client MUST route its simulated transport through
 * context.attempt; this does not establish control over a real library.
 */
import { isDeepStrictEqual } from "node:util";
import { normalizeCurrencyCode, normalizeIsoDate } from "../services/financial/financialNormalizationService.js";
import { normalizeTickerInput, verifyCompanyNameIdentity } from "../services/companyResolution/companyNameNormalizer.js";
import { createRequestDeadline, waitForSignal } from "../utils/requestDeadline.js";

import { STATEMENT_FIELDS } from './yahooFinanceRawParser.js';
const SUMMARY_FIELDS = Object.freeze({
  summaryDetail: ["trailingPE"],
  defaultKeyStatistics: ["priceToBook", "enterpriseValue", "enterpriseToEbitda"],
  financialData: ["targetMeanPrice", "targetMedianPrice", "targetHighPrice", "targetLowPrice", "numberOfAnalystOpinions"]
});
const MODULES = Object.freeze(["price", ...Object.keys(SUMMARY_FIELDS)]);
const COUNT_FIELDS = new Set(["ordinarySharesNumber", "numberOfAnalystOpinions"]);
const PERIODS = Object.freeze({ annual: { source: "12M", label: "Annual" }, quarterly: { source: "3M", label: "Quarterly" }, trailing: { source: "12M", label: "Trailing" } });
const SAFE_LIBRARY_FAILURES = new Set(["RATE_LIMITED", "AUTH_FAILED", "UPSTREAM_ERROR", "HTTP_ERROR", "NETWORK_ERROR", "OPERATION_TIMEOUT", "REDIRECT_BLOCKED", "MALFORMED_RESPONSE", "CONFLICTING_OBSERVATIONS", "IDENTITY_MISMATCH", "PERIOD_MISMATCH", "UNCONTROLLED_TRANSPORT", "MOCK_SCRIPT_EXHAUSTED", "MOCK_SCRIPT_MISMATCH"]);

class PrototypeFailure extends Error {
  constructor(code) { super(code); this.code = code; }
}
const fail = (code) => { throw new PrototypeFailure(code); };
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const asDate = (value) => {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? normalizeIsoDate(value.toISOString()) : null;
  return normalizeIsoDate(value);
};
const toObservation = (record, field) => {
  const input = record?.[field];
  let state = input == null ? "MISSING" : "INVALID";
  if (typeof input === "number" && Number.isFinite(input) && (!COUNT_FIELDS.has(field) || (input >= 0 && Number.isInteger(input)))) state = "PRESENT";
  return {
    value: state === "PRESENT" ? input : null,
    state,
    definition: "UNVERIFIED",
    currency: null,
    monetaryScale: "UNKNOWN",
    accountingBasis: "UNKNOWN",
    productionFactEligible: false
  };
};

const assertIdentity = (summary, expected) => {
  const price = summary?.price;
  const expectedSymbol = normalizeTickerInput(expected?.yahooSymbol);
  const symbol = normalizeTickerInput(price?.symbol);
  if (!isRecord(price) || !expectedSymbol || !/\.(?:NS|BO)$/.test(expectedSymbol) ||
      symbol !== expectedSymbol || typeof expected?.companyName !== "string" ||
      typeof price.longName !== "string" || !verifyCompanyNameIdentity(expected.companyName, price.longName) ||
      !["NSI", "BSE"].includes(expected?.exchangeCode) || price.exchangeName !== expected.exchangeCode ||
      (expectedSymbol.endsWith(".NS") !== (expected.exchangeCode === "NSI")) ||
      (expected?.shareClass != null && (typeof expected.shareClass !== "string" || !expected.shareClass.trim() ||
        typeof price.shareClass !== "string" || price.shareClass.trim().toUpperCase() !== expected.shareClass.trim().toUpperCase()))) {
    fail("IDENTITY_MISMATCH");
  }
  return { symbol, companyName: price.longName, exchangeCode: price.exchangeName,
    shareClass: expected.shareClass == null ? null : price.shareClass.trim(), assurance: "SYNTHETIC_COMPARISON_ONLY" };
};

const mapStatements = (records, period) => {
  if (!Array.isArray(records) || records.length > 32) fail("MALFORMED_RESPONSE");
  const selected = new Map();
  const originalRecords = new Map();
  for (const record of records) {
    if (!isRecord(record) || record.TYPE !== "ALL" || record.periodType !== PERIODS[period].source) fail("PERIOD_MISMATCH");
    const date = asDate(record.date);
    if (!date) fail("MALFORMED_RESPONSE");
    const fields = Object.fromEntries(STATEMENT_FIELDS.map(field => [field, toObservation(record, field)]));
    const row = { sourceModule: "fundamentalsTimeSeries", date, periodType: PERIODS[period].label, accountingBasis: "UNKNOWN", currency: null, monetaryScale: "UNKNOWN", fields };
    // Do not discard a difference in unrecognised source metadata and then
    // accidentally deduplicate records that may represent different bases.
    if (selected.has(date) && (!isDeepStrictEqual(originalRecords.get(date), record) || !isDeepStrictEqual(selected.get(date), row))) fail("CONFLICTING_OBSERVATIONS");
    selected.set(date, row);
    originalRecords.set(date, record);
  }
  return [...selected.values()].sort((a, b) => b.date.localeCompare(a.date));
};

/**
 * Expected listing is test input, not an authoritative cross-provider identity.
 * Client methods are Yahoo-shaped but accept an extra synthetic context.
 */
export const createYahooFinanceOfflinePrototype = ({ client, maxAttempts = 4, timeoutMs = 1000, now = () => new Date() } = {}) => {
  if (!client || typeof client.quoteSummary !== "function" || typeof client.fundamentalsTimeSeries !== "function" ||
      !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20 ||
      !Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 50000 || typeof now !== "function") {
    throw new TypeError("Invalid offline prototype configuration.");
  }
  return Object.freeze({
    async inspect({ expectedListing, period = "annual", signal } = {}) {
      let logicalOperations = 0;
      let syntheticAttempts = 0;
      const deadline = createRequestDeadline(timeoutMs);
      let active = true;
      const operationSignal = signal ? AbortSignal.any([deadline.signal, signal]) : deadline.signal;
      const attempt = async (operation) => {
        if (!active || operationSignal.aborted) fail("CANCELLED");
        if (typeof operation !== "function") fail("MALFORMED_CLIENT");
        if (syntheticAttempts >= maxAttempts) fail("ATTEMPT_LIMIT");
        syntheticAttempts++;
        return waitForSignal(Promise.resolve().then(() => {
          if (!active || operationSignal.aborted) fail("CANCELLED");
          return operation(operationSignal);
        }), operationSignal);
      };
      const invoke = async (method, symbol, options) => {
        if (!active || operationSignal.aborted) fail("CANCELLED");
        logicalOperations++;
        return waitForSignal(Promise.resolve().then(() => {
          if (!active || operationSignal.aborted) fail("CANCELLED");
          return client[method](symbol, options, { signal: operationSignal, attempt });
        }), operationSignal);
      };
      const counters = () => ({ logicalOperations, syntheticAttempts });
      try {
        if (!Object.hasOwn(PERIODS, period)) fail("INVALID_PERIOD");
        if (!expectedListing || !normalizeTickerInput(expectedListing.yahooSymbol)) fail("IDENTITY_MISMATCH");
        const summary = await invoke("quoteSummary", expectedListing.yahooSymbol, { modules: [...MODULES] });
        if (!isRecord(summary)) fail("MALFORMED_RESPONSE");
        const identity = assertIdentity(summary, expectedListing);
        const records = await invoke("fundamentalsTimeSeries", identity.symbol, { period1: "2021-01-01", type: period, module: "all" });
        const statements = mapStatements(records, period);
        const quoteSummary = Object.fromEntries(Object.entries(SUMMARY_FIELDS).flatMap(([module, fields]) =>
          fields.map(field => [field, { sourceModule: module, asOf: null, ...toObservation(summary[module], field) }])
        ));
        const retrievedAt = now();
        if (!(retrievedAt instanceof Date) || !Number.isFinite(retrievedAt.getTime())) fail("MALFORMED_CLIENT");
        return { status: "available", provider: "YAHOO_FINANCE_OFFLINE_PROTOTYPE", identity, retrievedAt: retrievedAt.toISOString(),
          reportedFinancialCurrency: normalizeCurrencyCode(summary.financialData?.financialCurrency),
          accountingBasis: "UNKNOWN", monetaryScale: "UNKNOWN", productionFactEligible: false,
          statements, quoteSummary, ...counters() };
      } catch (error) {
        const code = deadline.signal.aborted ? "TIMEOUT" : signal?.aborted ? "CANCELLED" :
          error instanceof PrototypeFailure ? error.code : SAFE_LIBRARY_FAILURES.has(error?.code) ? error.code : "PROVIDER_UNAVAILABLE";
        return { status: "unavailable", provider: "YAHOO_FINANCE_OFFLINE_PROTOTYPE", reason: code, ...counters() };
      } finally {
        active = false;
        deadline.dispose();
      }
    }
  });
};
