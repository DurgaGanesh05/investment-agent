import test from 'node:test';
import assert from 'node:assert/strict';
import { createYahooNativeVerification } from '../src/prototypes/yahooFinanceNativeVerification.js';

const symbol='RELIANCE.NS';
test('native client preserves zero and negative raw financial observations using the installed library', async () => {
  const ts=Date.parse('2026-03-31T00:00:00Z')/1000;
  const row=(name,value)=>({meta:{symbol:[symbol],type:[name]},timestamp:[ts],[name]:[{asOfDate:'2026-03-31',periodType:'12M',reportedValue:{raw:value}}]});
  let calls=0;
  const native=createYahooNativeVerification({fetchImpl:async (_url,init)=>{calls++;assert.equal(init.redirect,undefined);return new Response(JSON.stringify({timeseries:{result:[row('annualNetIncome',0),row('annualCapitalExpenditure',-3)],error:null}}));}});
  const result=await native.execute('fundamentalsTimeSeries',symbol,{period1:'2021-01-01',period2:'2027-01-01',type:'annual',module:'all'});
  assert.equal(result[0].netIncome,0); assert.equal(result[0].capitalExpenditure,-3); assert.equal(calls,1);
});

test('native client preserves library redirect mode but stops at consent and rate limiting', async () => {
  for (const [response,code] of [[new Response('',{status:302,headers:{location:'https://consent.yahoo.com/collectConsent?private=secret'}}),'CONSENT_REQUIRED'],[new Response('',{status:429}),'RATE_LIMITED'],[new Response('<html><form>captcha</form></html>',{headers:{'content-type':'text/html'}}),'CHALLENGE_REQUIRED']]) {
    let calls=0;const native=createYahooNativeVerification({fetchImpl:async (_url,init)=>{calls++;assert.equal(init.redirect,'manual');return response;}});
    await assert.rejects(native.execute('quote',symbol),{code});assert.equal(calls,1);
  }
});

test('native bootstrap retains cookies on a non-consent 301 before fetching crumb and quote summary', async () => {
  const quote = {price:{maxAge:1,priceHint:2,quoteType:'EQUITY',symbol,underlyingSymbol:null,shortName:'Reliance',longName:'Reliance Industries Limited',lastMarket:null,fromCurrency:null,exchangeName:'NSI'},financialData:{maxAge:1,recommendationKey:'none',financialCurrency:'INR'},defaultKeyStatistics:{maxAge:1,priceHint:2,category:null,fundFamily:null,legalType:null,lastSplitFactor:null},summaryDetail:{maxAge:1,priceHint:2,fulldayPrice:1,currency:'INR',algorithm:null,tradeable:false,fromCurrency:null,lastMarket:null}};
  const requests=[];
  const native=createYahooNativeVerification({fetchImpl:async (url,init)=>{
    requests.push({url:new URL(url),init});
    if(requests.length===1)return new Response(null,{status:301,headers:{location:'https://finance.yahoo.com/quote/AAPL/', 'set-cookie':'A3=synthetic; Domain=.yahoo.com; Path=/; Secure'}});
    if(requests.length===2)return new Response('synthetic_crumb');
    return new Response(JSON.stringify({quoteSummary:{result:[quote],error:null}}));
  }});
  const result=await native.execute('quoteSummary',symbol,{modules:['price','financialData','defaultKeyStatistics','summaryDetail']});
  assert.equal(result.price.symbol,symbol); assert.equal(requests.length,3);
  assert.equal(requests[0].init.redirect,'manual');
  assert.equal(requests[1].url.pathname,'/v1/test/getcrumb');
  assert.match(requests[1].init.headers.cookie,/A3=synthetic/);
});

test('raw statement issuer mismatch is rejected before library transformation', async () => {
  const ts=Date.parse('2026-03-31T00:00:00Z')/1000;
  const row={meta:{symbol:['HDFCBANK.NS'],type:['annualNetIncome']},timestamp:[ts],annualNetIncome:[{asOfDate:'2026-03-31',periodType:'12M',reportedValue:{raw:0}}]};
  const native=createYahooNativeVerification({fetchImpl:async()=>new Response(JSON.stringify({timeseries:{result:[row],error:null}}))});
  await assert.rejects(native.execute('fundamentalsTimeSeries',symbol,{period1:'2021-01-01',type:'annual',module:'all'}),{code:'IDENTITY_MISMATCH'});
});

test('native client enforces timeout and cancellation without retry', async () => {
  const keepAlive=setTimeout(()=>{},100);
  try {
    let calls=0; const native=createYahooNativeVerification({timeoutMs:15,fetchImpl:async ()=>{calls++;return new Promise(()=>{});}});
    await assert.rejects(native.execute('quote',symbol),{code:'OPERATION_TIMEOUT'});assert.equal(calls,1);
    const controller=new AbortController();controller.abort();await assert.rejects(native.execute('quote',symbol,{}, {signal:controller.signal}),{code:'CANCELLED'});assert.equal(calls,1);
  } finally {clearTimeout(keepAlive);}
});
