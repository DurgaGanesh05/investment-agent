/**
 * Actual yahoo-finance2 4.0.6 client, confined to declarative in-memory fixtures.
 * No callback, URL transport, environment switch or real fetch is accepted.
 * This file is not imported by production. All requests must use the existing
 * prototype's attempt boundary; network access is deliberately impossible.
 */
import YahooFinance from "yahoo-finance2";
import { ExtendedCookieJar } from "yahoo-finance2/lib/cookieJar";
import { waitForSignal } from "../utils/requestDeadline.js";
import { parseFinancialFixture } from "./yahooFinanceRawParser.js";

const silentLogger = Object.freeze(Object.fromEntries(["info", "warn", "error", "debug", "dir"].map(k => [k, () => {}])));
const error = (code) => Object.assign(new Error(code), { code });
const statusCode = (status) => status === 429 ? "RATE_LIMITED" : status === 401 || status === 403 ? "AUTH_FAILED" : status >= 500 ? "UPSTREAM_ERROR" : "HTTP_ERROR";

export const createYahooFinanceActualOfflineClient = ({ fixtures, operationTimeoutMs = 8000 } = {}) => {
  if (!Array.isArray(fixtures) || fixtures.length > 30 || !Number.isFinite(operationTimeoutMs) || operationTimeoutMs < 1 || operationTimeoutMs > 8000) throw new TypeError("Invalid offline fixture configuration.");
  const script = structuredClone(fixtures);
  let dispatched = 0;
  const denyFetch = async () => { throw error("UNCONTROLLED_TRANSPORT"); };
  const yahoo = new YahooFinance({ fetch: denyFetch, cookieJar: new ExtendedCookieJar(), versionCheck: false,
    logger: silentLogger, validation: { logErrors: false, logOptionsErrors: false }, queue: { concurrency: 1, interval: 0 } });

  const run = async (method, symbol, options, context) => {
    if (!context || typeof context.attempt !== "function" || !context.signal) throw error("UNCONTROLLED_TRANSPORT");
    const operationTimeout = AbortSignal.timeout(operationTimeoutMs);
    const signal = AbortSignal.any([context.signal, operationTimeout]);
    let capturedStatements = null;
    const mockFetch = async (input, init = {}) => {
      if (signal.aborted || context.signal.aborted) throw error(operationTimeout.aborted ? "OPERATION_TIMEOUT" : "CANCELLED");
      return context.attempt(async () => {
        if (signal.aborted || context.signal.aborted) throw error(operationTimeout.aborted ? "OPERATION_TIMEOUT" : "CANCELLED");
        dispatched++;
        const step = script.shift();
        if (!step) throw error("MOCK_SCRIPT_EXHAUSTED");
        let url;
        try { url = new URL(String(input)); } catch { throw error("MALFORMED_RESPONSE"); }
        if (url.hostname !== step.host || url.pathname !== step.path) throw error("MOCK_SCRIPT_MISMATCH");
        if (step.kind === "network-error") throw error("NETWORK_ERROR");
        if (step.kind === "stall") return new Promise((_, reject) => signal.addEventListener("abort", () => reject(error("CANCELLED")), { once: true }));
        const status = step.status ?? 200;
        if (status >= 300 && status < 400) throw error("REDIRECT_BLOCKED");
        if (status < 200 || status >= 300) throw error(statusCode(status));
        if (step.path.startsWith("/ws/fundamentals-timeseries/")) {
          if (method !== "fundamentalsTimeSeries" || capturedStatements !== null || url.pathname !== `/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(symbol)}`) throw error("MALFORMED_RESPONSE");
          capturedStatements = parseFinancialFixture(step.body ?? "", symbol, options?.type);
        }
        return new Response(step.body ?? "", { status, headers: step.headers ?? {} });
      });
    };
    try {
      const result = await waitForSignal(yahoo[method](symbol, options, { fetch: mockFetch, fetchOptions: { signal, redirect: "manual" } }), signal);
      if (signal.aborted) throw error(operationTimeout.aborted ? "OPERATION_TIMEOUT" : "CANCELLED");
      if (method === "fundamentalsTimeSeries") {
        if (capturedStatements === null) throw error("MALFORMED_RESPONSE");
        return capturedStatements;
      }
      return result;
    } catch (cause) {
      if (operationTimeout.aborted && !context.signal.aborted) throw error("OPERATION_TIMEOUT");
      if (typeof cause?.code === "string" && /^[A-Z_]+$/.test(cause.code)) throw cause;
      throw error("MALFORMED_RESPONSE");
    }
  };
  return Object.freeze({
    quoteSummary: (symbol, options, context) => run("quoteSummary", symbol, options, context),
    fundamentalsTimeSeries: (symbol, options, context) => run("fundamentalsTimeSeries", symbol, options, context),
    diagnostics: () => ({ dispatched, fixturesRemaining: script.length })
  });
};
