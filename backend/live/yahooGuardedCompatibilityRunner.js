/** Explicitly authorized F28-L probe; not the unrestricted native runner. */
import { pathToFileURL } from 'node:url';
import { createYahooSafeTransport } from '../src/prototypes/yahooFinanceSafeTransport.js';
import { createYahooNativeVerification } from '../src/prototypes/yahooFinanceNativeVerification.js';
const fields=['totalRevenue','netIncome','basicEPS','dilutedEPS','EBIT','EBITDA','normalizedEBITDA','interestExpense','operatingCashFlow','capitalExpenditure','freeCashFlow','cashAndCashEquivalents','totalDebt','commonStockEquity','ordinarySharesNumber','investedCapital'];
const reasons=new Set(['NETWORK_ERROR','CANCELLED','OPERATION_TIMEOUT','SESSION_TIMEOUT','DESTINATION_BLOCKED','ACCESS_RESTRICTED','CONSENT_REQUIRED','AUTH_REQUIRED','CHALLENGE_REQUIRED','AUTH_FAILED','RATE_LIMITED','UPSTREAM_ERROR','HTTP_ERROR','MALFORMED_RESPONSE','IDENTITY_MISMATCH','PERIOD_MISMATCH','CONFLICTING_OBSERVATIONS','ATTEMPT_LIMIT','REDIRECT_LIMIT','REDIRECT_BLOCKED','RESPONSE_TOO_LARGE','UNSUPPORTED_ENCODING','EMPTY_FINANCIAL_DATA']);
export const runGuardedCompatibility = async ({authorized=false,permitted=false,createTransport=createYahooSafeTransport}={}) => {
  if(process.env.SKIP_LIVE_TESTS==='1')throw Error('OFFLINE_PROTECTION');
  if(!authorized||!permitted)throw Error('LIVE_AUTHORIZATION_REQUIRED');
  const started=performance.now(),session=AbortSignal.timeout(45000),transport=createTransport();
  const client=createYahooNativeVerification({fetchImpl:transport.fetch,timeoutMs:8000});
  const output={symbol:'RELIANCE.NS',source:'YAHOO_FINANCE_UNVERIFIED',productionFactEligible:false,operations:[]};
  for(const method of ['quoteSummary','fundamentalsTimeSeries']){
    const start=performance.now(),before=transport.diagnostics();
    try {
      const options=method==='quoteSummary'?{modules:['price','financialData','defaultKeyStatistics','summaryDetail']}:{period1:'2021-01-01',period2:'2027-01-01',type:'annual',module:'all'};
      const data=await client.execute(method,'RELIANCE.NS',options,{signal:session});
      if(method==='quoteSummary' && data?.price?.symbol!=='RELIANCE.NS')throw Object.assign(Error('IDENTITY_MISMATCH'),{code:'IDENTITY_MISMATCH'});
      if(method==='fundamentalsTimeSeries' && (!Array.isArray(data)||!data.length))throw Object.assign(Error('EMPTY_FINANCIAL_DATA'),{code:'EMPTY_FINANCIAL_DATA'});
      const availability=method==='quoteSummary'?Object.fromEntries([['priceToBook',data.defaultKeyStatistics?.priceToBook],['enterpriseValue',data.defaultKeyStatistics?.enterpriseValue],['enterpriseToEbitda',data.defaultKeyStatistics?.enterpriseToEbitda]].map(([k,v])=>[k,typeof v==='number'&&Number.isFinite(v)?'PRESENT':'MISSING'])):data.map(row=>({date:row.date.toISOString().slice(0,10),period:'ANNUAL',fields:Object.fromEntries(fields.map(field=>[field,typeof row[field]==='number'&&Number.isFinite(row[field])?'PRESENT':'MISSING']))}));
      const after=transport.diagnostics();output.operations.push({operation:method,status:'available',durationMs:Math.round(performance.now()-start),httpAttempts:after.attempts-before.attempts,redirectResponses:after.redirectResponses-before.redirectResponses,followedRedirects:after.followedRedirects-before.followedRedirects,availability});
    } catch(error) {
      const after=transport.diagnostics();output.operations.push({operation:method,status:'unavailable',reason:session.aborted?'SESSION_TIMEOUT':reasons.has(error?.code)?error.code:'PROVIDER_UNAVAILABLE',durationMs:Math.round(performance.now()-start),httpAttempts:after.attempts-before.attempts,redirectResponses:after.redirectResponses-before.redirectResponses,followedRedirects:after.followedRedirects-before.followedRedirects});
      break;
    }
  }
  output.sessionDurationMs=Math.round(performance.now()-started);output.transport=transport.diagnostics();return output;
};
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{const args=process.argv.slice(2);if(args.length!==2||!args.includes('--authorize-guarded-live')||!args.includes('--confirm-permitted-access'))throw Error('LIVE_AUTHORIZATION_REQUIRED');console.log(JSON.stringify(await runGuardedCompatibility({authorized:true,permitted:true}),null,2));}
  catch(error){console.error(JSON.stringify({status:'disabled',reason:['OFFLINE_PROTECTION','LIVE_AUTHORIZATION_REQUIRED'].includes(error.message)?error.message:'PROVIDER_UNAVAILABLE'}));process.exitCode=1;}
}
