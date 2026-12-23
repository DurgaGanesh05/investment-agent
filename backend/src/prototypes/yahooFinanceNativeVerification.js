/** Separate, non-production native yahoo-finance2 verification client. */
import YahooFinance from 'yahoo-finance2';
import { ExtendedCookieJar } from 'yahoo-finance2/lib/cookieJar';
import { waitForSignal } from '../utils/requestDeadline.js';
import { parseFinancialFixture } from './yahooFinanceRawParser.js';

const failure = code => Object.assign(new Error(code), {code});
const logger = Object.freeze(Object.fromEntries(['info','warn','error','debug','dir'].map(key => [key, () => {}])));
const restricted = value => {
  let url;
  try { url = new URL(value); } catch { return null; }
  const hostname = url.hostname.toLowerCase(), path = url.pathname.toLowerCase();
  if (hostname === 'guce.yahoo.com' || hostname.startsWith('consent.') || /consent/.test(path)) return 'CONSENT_REQUIRED';
  if (hostname.startsWith('login.') || /(?:^|\/)(?:login|signin|authenticate)(?:\/|$)/.test(path)) return 'AUTH_REQUIRED';
  if (/captcha|challenge/.test(path)) return 'CHALLENGE_REQUIRED';
  return null;
};

/** Any installed library module may be invoked; no host, path, attempt or hop allowlist. */
export const createYahooNativeVerification = ({ fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) => {
  if (typeof fetchImpl !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) throw new TypeError('Invalid native client configuration');
  const yahoo = new YahooFinance({fetch: async () => { throw failure('UNCONTROLLED_TRANSPORT'); }, cookieJar: new ExtendedCookieJar(), versionCheck: false, logger, validation:{logErrors:false,logOptionsErrors:false}});
  let requests = 0;
  const execute = async (method, query, options = {}, {signal: callerSignal} = {}) => {
    if (typeof method !== 'string' || method.startsWith('_') || typeof yahoo[method] !== 'function' || method === 'constructor') throw failure('INVALID_METHOD');
    const timer = AbortSignal.timeout(timeoutMs);
    const signal = callerSignal ? AbortSignal.any([timer, callerSignal]) : timer;
    if (signal.aborted) throw failure('CANCELLED');
    let statements = null, active = true;
    const guardedFetch = async (input, init = {}) => {
      if (!active || signal.aborted) throw failure('CANCELLED');
      const url = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
      const denied = restricted(url); if (denied) throw failure(denied);
      // The library's consent form submission is never performed automatically.
      if (init.method && init.method.toUpperCase() !== 'GET') throw failure('CONSENT_REQUIRED');
      requests++;
      let response;
      // Preserve the library's own manual bootstrap redirect handling. Forcing
      // automatic following discards intermediate cookies used by getCrumb.
      try { response = await waitForSignal(fetchImpl(input, {...init, signal}), signal); }
      catch (error) { if (signal.aborted) throw failure('CANCELLED'); if (['DESTINATION_BLOCKED','ACCESS_RESTRICTED','ATTEMPT_LIMIT','REDIRECT_LIMIT','REDIRECT_BLOCKED','RESPONSE_TOO_LARGE','UNSUPPORTED_ENCODING'].includes(error?.code)) throw error; throw failure('NETWORK_ERROR'); }
      if (!active || signal.aborted) { void response.body?.cancel().catch(() => {}); throw failure('CANCELLED'); }
      const restriction = restricted(response.url || url) || restricted(response.headers.get('location') ? new URL(response.headers.get('location'), response.url || url).href : url);
      if (restriction) { void response.body?.cancel().catch(() => {}); throw failure(restriction); }
      if (!response.ok && !(init.redirect === 'manual' && response.status >= 300 && response.status < 400)) { void response.body?.cancel().catch(() => {}); throw failure(response.status === 429 ? 'RATE_LIMITED' : response.status === 401 || response.status === 403 ? 'AUTH_FAILED' : response.status >= 500 ? 'UPSTREAM_ERROR' : 'HTTP_ERROR'); }
      if ((response.headers.get('content-type') || '').includes('text/html')) {
        const html = await waitForSignal(response.clone().text(), signal);
        if (/(?:collectconsent|consent\.yahoo|guce\.yahoo)/i.test(html)) { void response.body?.cancel().catch(() => {}); throw failure('CONSENT_REQUIRED'); }
        if (/(?:captcha|<form[^>]+(?:login|signin))/i.test(html)) { void response.body?.cancel().catch(() => {}); throw failure('CHALLENGE_REQUIRED'); }
      }
      if (method === 'fundamentalsTimeSeries' && new URL(response.url || url).pathname.includes('/fundamentals-timeseries/')) {
        if (statements !== null) throw failure('MALFORMED_RESPONSE');
        const body = await waitForSignal(response.clone().text(), signal);
        statements = parseFinancialFixture(body, query, options.type);
      }
      return response;
    };
    try {
      const result = await waitForSignal(yahoo[method](query, options, {fetch:guardedFetch,fetchOptions:{signal}}),signal);
      if (signal.aborted) throw failure('CANCELLED');
      if (method === 'fundamentalsTimeSeries') { if (statements === null) throw failure('MALFORMED_RESPONSE'); return statements; }
      return result;
    } catch (error) {
      if (callerSignal?.aborted) throw failure('CANCELLED');
      if (timer.aborted) throw failure('OPERATION_TIMEOUT');
      if (typeof error?.code === 'string' && /^[A-Z_]+$/.test(error.code)) throw error;
      throw failure('MALFORMED_RESPONSE');
    } finally { active = false; }
  };
  return Object.freeze({execute, diagnostics:() => ({fetchCalls:requests})});
};
