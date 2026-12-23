/** Isolated verification client. Never imported by the production provider registry. */
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { Readable } from 'node:stream';
import YahooFinance from 'yahoo-finance2';
import { ExtendedCookieJar } from 'yahoo-finance2/lib/cookieJar';
import { waitForSignal } from '../utils/requestDeadline.js';
import { parseFinancialFixture } from './yahooFinanceRawParser.js';

const fail = code => Object.assign(new Error(code), { code });
const SYMBOLS = new Set(['RELIANCE.NS', 'HDFCBANK.NS', 'RELIANCE.BO']);
const HOSTS = new Set(['finance.yahoo.com', 'query1.finance.yahoo.com', 'query2.finance.yahoo.com']);
// Only publish known static hostnames: an arbitrary hostname can itself
// contain a secret. Paths, URL credentials, query and fragment never leave.
const DIAGNOSTIC_HOSTS = new Set([...HOSTS, 'guce.yahoo.com', 'consent.yahoo.com', 'login.yahoo.com']);
const silent = Object.freeze(Object.fromEntries(['info', 'warn', 'error', 'debug', 'dir'].map(k => [k, () => {}])));
const badNetworks = new net.BlockList();
const badNetworks6 = new net.BlockList();
for (const [network, bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]]) badNetworks.addSubnet(network, bits, 'ipv4');
for (const [network, bits] of [['::',128],['::1',128],['::ffff:0:0',96],['64:ff9b::',96],['100::',64],['2001::',23],['2001:db8::',32],['2002::',16],['fc00::',7],['fe80::',10],['ff00::',8]]) badNetworks6.addSubnet(network, bits, 'ipv6');
export const isPublicYahooAddress = (address, family) => {
  if (family === 4) return net.isIP(address) === 4 && !badNetworks.check(address, 'ipv4');
  // Only global unicast IPv6 is considered; translated, documentation and
  // other special-use blocks above are rejected as well.
  return family === 6 && net.isIP(address) === 6 && /^[23]/i.test(address) && !badNetworks6.check(address, 'ipv6');
};
const checkedLookup = (hostname, options, callback) => dns.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
  if (err || !addresses.length || addresses.some(({address, family}) => !isPublicYahooAddress(address, family))) return callback(fail('DESTINATION_BLOCKED'));
  if (options.all) return callback(null, addresses);
  callback(null, addresses[0].address, addresses[0].family);
});

// Node HTTPS does not follow redirects or retry. The lookup validates the actual
// address passed to connect, preventing a DNS answer from targeting local IPs.
export const httpsDispatch = (url, init) => new Promise((resolve, reject) => {
  const request = https.request(url, { method: 'GET', headers: init.headers, signal: init.signal, lookup: checkedLookup, agent: false }, response => {
    try {
      const headers = new Headers();
      for (let i = 0; i < response.rawHeaders.length; i += 2) headers.append(response.rawHeaders[i], response.rawHeaders[i + 1]);
      const bodyless = [204, 205, 304].includes(response.statusCode);
      const adapted = new Response(bodyless ? null : Readable.toWeb(response), { status: response.statusCode, headers });
      if (bodyless) {
        // No body can be exposed to Fetch consumers, but the underlying Node
        // stream can still fail while it is being drained.
        response.on('error', () => {});
        response.resume();
      }
      resolve(adapted);
    } catch (error) {
      response.destroy();
      reject(error);
    }
  });
  request.once('error', reject);
  request.end();
});
export const validateUrl = input => {
  let url;
  try { url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url); } catch { throw fail('DESTINATION_BLOCKED'); }
  if (url.protocol !== 'https:' || !HOSTS.has(url.hostname) || url.port || url.username || url.password || url.hash) throw fail('DESTINATION_BLOCKED');
  return url;
};
const validPath = (url, method, symbol) =>
  (url.hostname === 'finance.yahoo.com' && url.pathname === '/quote/AAPL') ||
  (url.hostname === 'query1.finance.yahoo.com' && url.pathname === '/v1/test/getcrumb') ||
  (method === 'quoteSummary' && url.hostname === 'query2.finance.yahoo.com' && url.pathname === `/v10/finance/quoteSummary/${symbol}`) ||
  (method === 'fundamentalsTimeSeries' && url.hostname === 'query1.finance.yahoo.com' && url.pathname === `/ws/fundamentals-timeseries/v1/finance/timeseries/${symbol}`);
const redirectDiagnostic = (status, location, source) => {
  if (!location) return { status, destinationHostname: null, pathClassification: 'LOCATION_MISSING' };
  let target;
  try { target = new URL(location, source); }
  catch { return { status, destinationHostname: null, pathClassification: 'LOCATION_INVALID' }; }
  const host = DIAGNOSTIC_HOSTS.has(target.hostname) ? target.hostname : null;
  const path = target.pathname.toLowerCase();
  let pathClassification = 'OTHER';
  if (/captcha|challenge/.test(path)) pathClassification = 'POSSIBLE_CHALLENGE';
  else if (target.hostname === 'login.yahoo.com' || /(?:^|\/)(?:login|signin|authenticate)(?:\/|$)/.test(path)) pathClassification = 'POSSIBLE_AUTHENTICATION';
  else if (['guce.yahoo.com', 'consent.yahoo.com'].includes(target.hostname) || /consent/.test(path)) pathClassification = 'POSSIBLE_CONSENT';
  else if (path === '/quote/aapl') pathClassification = 'BOOTSTRAP_QUOTE';
  else if (path === '/v1/test/getcrumb') pathClassification = 'CRUMB';
  return { status, destinationHostname: host, pathClassification };
};
export const boundedBody = async (response, limit, signal, onBytes = () => {}) => {
  const length = response.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > limit)) { void response.body?.cancel().catch(() => {}); throw fail('RESPONSE_TOO_LARGE'); }
  if (!response.body) return '';
  const reader = response.body.getReader(); const chunks = []; let bytes = 0;
  try {
    while (true) {
      const { value, done } = await waitForSignal(reader.read(), signal);
      if (done) break;
      bytes += value.byteLength;
      onBytes(bytes);
      if (bytes > limit) throw fail('RESPONSE_TOO_LARGE');
      chunks.push(value);
    }
    return Buffer.concat(chunks.map(c => Buffer.from(c)), bytes).toString('utf8');
  } finally { if (signal?.aborted || bytes > limit) void reader.cancel().catch(() => {}); }
};
const numberOption = (value, max) => Number.isInteger(value) && value > 0 && value <= max;

/** The optional dispatcher is an in-memory test seam. The CLI never accepts one. */
export const createYahooBoundedSession = ({ maxAttempts = 12, maxOperations = 6, operationTimeoutMs = 8000, sessionTimeoutMs = 45000, maxResponseBytes = 2_000_000, dispatch = httpsDispatch } = {}) => {
  if (!numberOption(maxAttempts, 12) || !numberOption(maxOperations, 6) || !numberOption(operationTimeoutMs, 8000) || !numberOption(sessionTimeoutMs, 45000) || !numberOption(maxResponseBytes, 2_000_000) || typeof dispatch !== 'function') throw new TypeError('Invalid bounded session configuration');
  const started = performance.now(); const sessionExpires = started + sessionTimeoutMs; const sessionController = new AbortController();
  const timer = setTimeout(() => sessionController.abort(fail('SESSION_TIMEOUT')), sessionTimeoutMs); timer.unref?.();
  let attempts = 0, operations = 0, bootstrapAttempts = 0, closed = false, redirect = null;
  const yahoo = new YahooFinance({ fetch: async () => { throw fail('UNCONTROLLED_TRANSPORT'); }, cookieJar: new ExtendedCookieJar(), versionCheck: false, logger: silent, validation: { logErrors: false, logOptionsErrors: false }, queue: { concurrency: 1, interval: 0 } });
  const run = async (method, symbol, { signal: callerSignal } = {}) => {
    if (!SYMBOLS.has(symbol) || !['quoteSummary','fundamentalsTimeSeries'].includes(method)) throw fail('INVALID_ARGUMENT');
    if (closed) throw fail('SESSION_CLOSED');
    if (sessionController.signal.aborted || performance.now() >= sessionExpires) throw fail('SESSION_TIMEOUT');
    if (callerSignal?.aborted) throw fail('CANCELLED');
    if (operations >= maxOperations) throw fail('OPERATION_LIMIT');
    operations++;
    const controller = new AbortController();
    const opTimer = setTimeout(() => controller.abort(fail('OPERATION_TIMEOUT')), operationTimeoutMs); opTimer.unref?.();
    const signal = AbortSignal.any([sessionController.signal, controller.signal, ...(callerSignal ? [callerSignal] : [])]);
    const opStart = performance.now(), opExpires = opStart + operationTimeoutMs; let statements = null; let active = true;
    const assertDeadline = () => {
      if (performance.now() >= sessionExpires) throw fail('SESSION_TIMEOUT');
      if (performance.now() >= opExpires) throw fail('OPERATION_TIMEOUT');
      if (!active || signal.aborted) throw signal.reason ?? fail('CANCELLED');
    };
    const fetchBoundary = async (input, init = {}) => {
      assertDeadline();
      const url = validateUrl(input);
      if (!validPath(url, method, symbol) || (init.method && init.method !== 'GET')) throw fail('DESTINATION_BLOCKED');
      if (attempts >= maxAttempts) throw fail('ATTEMPT_LIMIT');
      attempts++;
      if (url.pathname === '/quote/AAPL' || url.pathname === '/v1/test/getcrumb') bootstrapAttempts++;
      let response;
      try { response = await waitForSignal(dispatch(url, { headers: init.headers, signal, redirect: 'manual' }), signal); }
      catch (e) { if (signal.aborted) throw signal.reason; throw e?.code === 'DESTINATION_BLOCKED' ? e : fail('NETWORK_ERROR'); }
      if (!(response instanceof Response)) throw fail('MALFORMED_RESPONSE');
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        redirect = redirectDiagnostic(response.status, location, url);
        try { if (location) { let destination; try { destination = new URL(location, url); } catch { throw fail('DESTINATION_BLOCKED'); } validateUrl(destination); } }
        finally { void response.body?.cancel().catch(() => {}); }
        throw fail('REDIRECT_BLOCKED');
      }
      if (!response.ok) { void response.body?.cancel().catch(() => {}); throw fail(response.status === 429 ? 'RATE_LIMITED' : response.status === 401 || response.status === 403 ? 'AUTH_FAILED' : response.status >= 500 ? 'UPSTREAM_ERROR' : 'HTTP_ERROR'); }
      const body = await boundedBody(response, maxResponseBytes, signal);
      assertDeadline();
      if (/consent\.yahoo|guce\.yahoo|collectConsent/i.test(body) && /<html|<!doctype|<form/i.test(body)) throw fail('CONSENT_REQUIRED');
      if (method === 'fundamentalsTimeSeries' && url.pathname.startsWith('/ws/fundamentals-timeseries/')) {
        if (statements !== null) throw fail('MALFORMED_RESPONSE');
        statements = parseFinancialFixture(body, symbol, 'annual');
      }
      return new Response([204, 205, 304].includes(response.status) ? null : body, { status: response.status, headers: response.headers });
    };
    try {
      const options = method === 'quoteSummary' ? { modules: ['price','financialData','defaultKeyStatistics','summaryDetail'] } : { period1: '2021-01-01', period2: '2027-01-01', type: 'annual', module: 'all' };
      const result = await waitForSignal(yahoo[method](symbol, options, { fetch: fetchBoundary, fetchOptions: { signal, redirect: 'manual' } }), signal);
      assertDeadline();
      if (method === 'fundamentalsTimeSeries' && statements === null) throw fail('MALFORMED_RESPONSE');
      return { data: method === 'fundamentalsTimeSeries' ? statements : result, durationMs: Math.round(performance.now() - opStart) };
    } catch (e) {
      if (sessionController.signal.aborted) throw fail('SESSION_TIMEOUT');
      if (callerSignal?.aborted) throw fail('CANCELLED');
      if (controller.signal.aborted) throw fail('OPERATION_TIMEOUT');
      if (typeof e?.code === 'string' && /^[A-Z_]+$/.test(e.code)) throw e;
      throw fail('MALFORMED_RESPONSE');
    } finally { active = false; clearTimeout(opTimer); }
  };
  return Object.freeze({ quoteSummary: (symbol, options) => run('quoteSummary', symbol, options), fundamentalsTimeSeries: (symbol, options) => run('fundamentalsTimeSeries', symbol, options), diagnostics: () => ({ operations, attempts, bootstrapAttempts, sessionDurationMs: Math.round(performance.now() - started), ...(redirect ? { redirect: { ...redirect } } : {}) }), close: () => { closed = true; clearTimeout(timer); sessionController.abort(fail('SESSION_CLOSED')); } });
};
