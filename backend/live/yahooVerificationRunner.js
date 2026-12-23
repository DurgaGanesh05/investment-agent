/** Explicitly authorized, isolated Yahoo verification; not a production provider. */
import { pathToFileURL } from 'node:url';
import { createYahooBoundedSession } from '../src/prototypes/yahooFinanceBoundedTransport.js';

const symbols = new Set(['RELIANCE.NS', 'HDFCBANK.NS', 'RELIANCE.BO']);
const operations = new Set(['both', 'quoteSummary', 'fundamentalsTimeSeries']);
const fields = ['totalRevenue','netIncome','basicEPS','dilutedEPS','EBIT','EBITDA','operatingCashFlow','capitalExpenditure','freeCashFlow','cashAndCashEquivalents','totalDebt','commonStockEquity','ordinarySharesNumber','interestExpense','investedCapital'];
const summaryFields = { priceToBook: 'defaultKeyStatistics', enterpriseValue: 'defaultKeyStatistics', targetMeanPrice: 'financialData', targetMedianPrice: 'financialData', targetHighPrice: 'financialData', targetLowPrice: 'financialData', numberOfAnalystOpinions: 'financialData' };
const safeString = value => typeof value === 'string' && value.length <= 150 && !/[\r\n\x00-\x1f]/.test(value) ? value : null;
const observation = value => typeof value === 'number' && Number.isFinite(value) ? { availability: 'PRESENT', providerReportedValue: value } : { availability: value == null ? 'MISSING' : 'INVALID', providerReportedValue: null };
export const parseYahooRunnerArguments = args => {
  let symbol, operation = 'both', authorized = false, permitted = false; const seen = new Set();
  for (const arg of args) {
    const key = arg.split('=')[0];
    if (seen.has(key)) throw new Error('INVALID_ARGUMENT'); seen.add(key);
    if (arg.startsWith('--symbol=')) symbol = arg.slice(9);
    else if (arg.startsWith('--operation=')) operation = arg.slice(12);
    else if (arg === '--authorize-live') authorized = true;
    else if (arg === '--confirm-permitted-access') permitted = true;
    else throw new Error('INVALID_ARGUMENT');
  }
  if (!symbols.has(symbol) || !operations.has(operation)) throw new Error('INVALID_ARGUMENT');
  return { symbol, operation, authorized, permitted };
};
export const runYahooVerification = async (args, { offline = false, createSession = createYahooBoundedSession } = {}) => {
  const config = parseYahooRunnerArguments(args);
  if (offline || process.env.SKIP_LIVE_TESTS === '1') throw new Error('OFFLINE_PROTECTION');
  if (!config.authorized || !config.permitted) throw new Error('LIVE_AUTHORIZATION_REQUIRED');
  const session = createSession({ maxOperations: config.operation === 'both' ? 2 : 1 });
  const output = { requestedSymbol: config.symbol, source: 'YAHOO_FINANCE_UNVERIFIED', productionFactEligible: false, financialSemantics: 'UNVERIFIED', operations: [] };
  try {
    for (const method of config.operation === 'both' ? ['quoteSummary', 'fundamentalsTimeSeries'] : [config.operation]) {
      const start = performance.now();
      try {
        const { data, durationMs } = await session[method](config.symbol);
        if (method === 'quoteSummary') {
          if (data?.price?.symbol !== config.symbol) throw Object.assign(new Error('IDENTITY_MISMATCH'), { code: 'IDENTITY_MISMATCH' });
          output.identity = { returnedSymbol: safeString(data.price.symbol), issuerName: safeString(data.price.longName), exchange: safeString(data.price.exchangeName), identifiers: { symbol: safeString(data.price.symbol), underlyingSymbol: safeString(data.price.underlyingSymbol) }, assurance: 'PROVIDER_REPORTED_UNVERIFIED' };
          output.reportedCurrency = safeString(data.financialData?.financialCurrency);
          output.quoteSummary = Object.fromEntries(Object.entries(summaryFields).map(([field, module]) => [field, observation(data[module]?.[field])]));
        } else {
          output.statements = data.map(row => ({ date: row.date.toISOString().slice(0,10), periodType: 'ANNUAL', accountingBasis: 'UNKNOWN', currency: 'UNKNOWN', monetaryScale: 'UNKNOWN', fieldDefinitions: 'UNVERIFIED', fields: Object.fromEntries(fields.map(field => [field, observation(row[field])])) }));
        }
        output.operations.push({ operation: method, status: 'available', durationMs });
      } catch (e) {
        const allowed = new Set(['SESSION_TIMEOUT','OPERATION_TIMEOUT','ATTEMPT_LIMIT','OPERATION_LIMIT','CANCELLED','DESTINATION_BLOCKED','REDIRECT_BLOCKED','RESPONSE_TOO_LARGE','CONSENT_REQUIRED','AUTH_FAILED','RATE_LIMITED','UPSTREAM_ERROR','HTTP_ERROR','NETWORK_ERROR','MALFORMED_RESPONSE','IDENTITY_MISMATCH','PERIOD_MISMATCH','CONFLICTING_OBSERVATIONS']);
        output.operations.push({ operation: method, status: 'unavailable', reason: allowed.has(e?.code) ? e.code : 'PROVIDER_UNAVAILABLE', durationMs: Math.round(performance.now() - start) });
        break;
      }
    }
    output.diagnostics = session.diagnostics();
    return output;
  } finally { session.close(); }
};
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await runYahooVerification(process.argv.slice(2)), null, 2)); }
  catch (e) { console.error(JSON.stringify({ status: 'disabled', reason: ['INVALID_ARGUMENT','OFFLINE_PROTECTION','LIVE_AUTHORIZATION_REQUIRED'].includes(e.message) ? e.message : 'PROVIDER_UNAVAILABLE' })); process.exitCode = 1; }
}
