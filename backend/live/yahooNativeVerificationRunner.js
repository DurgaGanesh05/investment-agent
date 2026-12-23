/** Isolated native-library verification. No production registration. */
import { pathToFileURL } from 'node:url';
import { createYahooNativeVerification } from '../src/prototypes/yahooFinanceNativeVerification.js';

const numericFields = ['totalRevenue','netIncome','basicEPS','dilutedEPS','EBIT','EBITDA','normalizedEBITDA','operatingCashFlow','capitalExpenditure','freeCashFlow','cashAndCashEquivalents','totalDebt','commonStockEquity','ordinarySharesNumber','interestExpense','investedCapital'];
const number = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const string = value => typeof value === 'string' && value.length <= 150 && !/[\r\n\x00-\x1f]/.test(value) ? value : null;
const diagnosticReasons = new Set(['INVALID_JSON','INVALID_ENVELOPE_OR_PERIOD','INVALID_SERIES','INVALID_METADATA','INVALID_SYMBOL','INVALID_EMPTY_SERIES','MISSING_TIMESTAMP_ARRAY','INVALID_OBSERVATION_FIELD','INVALID_FIELD_IDENTIFIER','FIELD_PERIOD_MISMATCH','METADATA_TYPE_MISMATCH','ARRAY_LENGTH_MISMATCH','MISSING_OBSERVATION','INVALID_NUMERIC_VALUE','OBSERVATION_PERIOD_MISMATCH','INVALID_TIMESTAMP','REPORTING_DATE_MISMATCH','DUPLICATE_CONFLICT','EMPTY_AND_POPULATED_SERIES']);
const safeParserDiagnostic = value => {
  if (!value || !diagnosticReasons.has(value.reason)) return null;
  return {reason:value.reason, ...Object.fromEntries(['seriesIndex','observationIndex','dataKeyCount','timestampCount','observationCount'].filter(key => Number.isSafeInteger(value[key]) && value[key] >= 0 && value[key] <= 1000000).map(key => [key,value[key]]))};
};
const safeQuote = value => ({symbol:string(value?.symbol), issuerName:string(value?.longName), exchange:string(value?.fullExchangeName ?? value?.exchangeName ?? value?.exchange), currency:string(value?.currency), price:number(value?.regularMarketPrice)});
const safeSummary = data => ({identity:safeQuote(data?.price),reportedFinancialCurrency:string(data?.financialData?.financialCurrency),priceToBook:number(data?.defaultKeyStatistics?.priceToBook), enterpriseValue:number(data?.defaultKeyStatistics?.enterpriseValue), enterpriseToEbitda:number(data?.defaultKeyStatistics?.enterpriseToEbitda), targetMeanPrice:number(data?.financialData?.targetMeanPrice), targetMedianPrice:number(data?.financialData?.targetMedianPrice), targetHighPrice:number(data?.financialData?.targetHighPrice), targetLowPrice:number(data?.financialData?.targetLowPrice), analystOpinionCount:number(data?.financialData?.numberOfAnalystOpinions)});
const safeStatements = rows => rows.map(row => ({date:row.date.toISOString().slice(0,10),periodType:'Annual',accountingBasis:'UNKNOWN',currency:'UNKNOWN',monetaryScale:'UNKNOWN',fieldDefinitions:'UNVERIFIED',fields:Object.fromEntries(numericFields.map(field => [field,number(row[field])]))}));
export const runNativeVerification = async ({authorized = false, permitted = false, client = null, symbol: selectedSymbol = null} = {}) => {
  if (process.env.SKIP_LIVE_TESTS === '1') throw Error('OFFLINE_PROTECTION');
  if (!authorized || !permitted) throw Error('LIVE_AUTHORIZATION_REQUIRED');
  if (selectedSymbol !== null && !['RELIANCE.NS','HDFCBANK.NS'].includes(selectedSymbol)) throw Error('INVALID_ARGUMENT');
  const native = client ?? createYahooNativeVerification();
  const output = {source:'YAHOO_FINANCE_UNVERIFIED',productionFactEligible:false,financialSemantics:'UNVERIFIED',listings:[]};
  for (const symbol of selectedSymbol ? [selectedSymbol] : ['RELIANCE.NS','HDFCBANK.NS']) {
    const item = {requestedSymbol:symbol,operations:[]}; output.listings.push(item);
    for (const method of ['quote','quoteSummary','fundamentalsTimeSeries']) {
      const options = method === 'quoteSummary' ? {modules:['price','financialData','defaultKeyStatistics','summaryDetail']} : method === 'fundamentalsTimeSeries' ? {period1:'2021-01-01',period2:'2027-01-01',type:'annual',module:'all'} : {};
      const started = performance.now();
      try {
        const data = await native.execute(method,symbol,options);
        if ((method === 'quote' && data?.symbol !== symbol) || (method === 'quoteSummary' && data?.price?.symbol !== symbol)) throw Object.assign(Error('IDENTITY_MISMATCH'),{code:'IDENTITY_MISMATCH'});
        if (method === 'fundamentalsTimeSeries' && (!Array.isArray(data) || data.length === 0)) throw Object.assign(Error('EMPTY_FINANCIAL_DATA'),{code:'EMPTY_FINANCIAL_DATA'});
        item.operations.push({operation:method,status:'available',durationMs:Math.round(performance.now()-started),data:method === 'quote' ? safeQuote(data) : method === 'quoteSummary' ? safeSummary(data) : safeStatements(data)});
      } catch (error) {
        const safe = new Set(['CANCELLED','OPERATION_TIMEOUT','NETWORK_ERROR','CONSENT_REQUIRED','AUTH_REQUIRED','CHALLENGE_REQUIRED','AUTH_FAILED','RATE_LIMITED','UPSTREAM_ERROR','HTTP_ERROR','MALFORMED_RESPONSE','EMPTY_FINANCIAL_DATA','IDENTITY_MISMATCH','PERIOD_MISMATCH','CONFLICTING_OBSERVATIONS']);
        const parserDiagnostic = safeParserDiagnostic(error?.parserDiagnostic);
        item.operations.push({operation:method,status:'unavailable',reason:safe.has(error?.code) ? error.code : 'PROVIDER_UNAVAILABLE',durationMs:Math.round(performance.now()-started), ...(parserDiagnostic ? {parserDiagnostic} : {})});
        output.diagnostics = native.diagnostics(); return output;
      }
    }
  }
  output.diagnostics = native.diagnostics(); return output;
};
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  try {
    if (!args.includes('--authorize-live') || !args.includes('--confirm-permitted-access')) throw Error('LIVE_AUTHORIZATION_REQUIRED');
    const symbolArgs = args.filter(arg => arg.startsWith('--symbol='));
    if (args.length !== 2 + symbolArgs.length || symbolArgs.length > 1) throw Error('INVALID_ARGUMENT');
    console.log(JSON.stringify(await runNativeVerification({authorized:true,permitted:true,symbol:symbolArgs.length ? symbolArgs[0].slice(9) : null}),null,2));
  } catch (error) { console.error(JSON.stringify({status:'disabled',reason:['OFFLINE_PROTECTION','LIVE_AUTHORIZATION_REQUIRED','INVALID_ARGUMENT'].includes(error.message) ? error.message : 'PROVIDER_UNAVAILABLE'})); process.exitCode=1; }
}
