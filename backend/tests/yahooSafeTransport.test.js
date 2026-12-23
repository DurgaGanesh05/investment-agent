import test from 'node:test';
import assert from 'node:assert/strict';
import { createYahooSafeTransport } from '../src/prototypes/yahooFinanceSafeTransport.js';
import { createYahooNativeVerification } from '../src/prototypes/yahooFinanceNativeVerification.js';
import { supplementaryFinancialService } from '../src/services/supplementaryFinancialService.js';
import { env } from '../src/config/env.js';
const symbol='RELIANCE.NS';
const quote={price:{maxAge:1,priceHint:2,quoteType:'EQUITY',symbol,underlyingSymbol:null,shortName:'Reliance',longName:'Reliance Industries Limited',lastMarket:null,fromCurrency:null,exchangeName:'NSI'},financialData:{maxAge:1,recommendationKey:'none',financialCurrency:'INR'},defaultKeyStatistics:{maxAge:1,priceHint:2,category:null,fundFamily:null,legalType:null,lastSplitFactor:null},summaryDetail:{maxAge:1,priceHint:2,fulldayPrice:1,currency:'INR',algorithm:null,tradeable:false,fromCurrency:null,lastMarket:null}};

test('native library receives bootstrap 301 and cookie and completes crumb and summary', async () => {
  const requests=[];const transport=createYahooSafeTransport({dispatch:async(url,init)=>{
    requests.push({url,init});
    if(requests.length===1)return new Response(null,{status:301,headers:{location:'https://finance.yahoo.com/quote/AAPL/','set-cookie':'A3=synthetic; Domain=.yahoo.com; Path=/; Secure'}});
    if(requests.length===2)return new Response('synthetic_crumb');
    return new Response(JSON.stringify({quoteSummary:{result:[quote],error:null}}));
  }});
  const native=createYahooNativeVerification({fetchImpl:transport.fetch});
  const value=await native.execute('quoteSummary',symbol,{modules:['price','financialData','defaultKeyStatistics','summaryDetail']});
  assert.equal(value.price.symbol,symbol);assert.equal(requests.length,3);assert.equal(transport.diagnostics().attempts,3);
  assert.equal(requests[1].url.pathname,'/v1/test/getcrumb');assert.match(requests[1].init.headers.cookie,/A3=synthetic/);
  assert.ok(requests.every(req=>req.init.redirect==='manual' && req.init.headers['accept-encoding']==='identity'));
});

test('followed redirects are validated, capped and counted; manual redirects remain manual', async () => {
  let calls=0;const transport=createYahooSafeTransport({dispatch:async()=>{calls++;return calls<3?new Response(null,{status:302,headers:{location:`/allowed-${calls}`}}):new Response('ok');}});
  const response=await transport.fetch('https://query1.finance.yahoo.com/start');assert.equal(await response.text(),'ok');assert.equal(transport.diagnostics().attempts,3);
  let manualCalls=0;const manual=createYahooSafeTransport({dispatch:async()=>{manualCalls++;return new Response(null,{status:301,headers:{location:'/quote/AAPL/','set-cookie':'A3=synthetic'}});}});
  const m=await manual.fetch('https://finance.yahoo.com/quote/AAPL',{redirect:'manual'});assert.equal(m.status,301);assert.equal(m.headers.get('set-cookie'),'A3=synthetic');assert.equal(manualCalls,1);
  const loop=createYahooSafeTransport({dispatch:async()=>new Response(null,{status:302,headers:{location:'/start'}})});
  await assert.rejects(loop.fetch('https://query1.finance.yahoo.com/start'),{code:'REDIRECT_LIMIT'});assert.equal(loop.diagnostics().attempts,1);
  let count=0;const many=createYahooSafeTransport({dispatch:async()=>new Response(null,{status:302,headers:{location:`/hop-${++count}`}})});
  await assert.rejects(many.fetch('https://query1.finance.yahoo.com/start'),{code:'REDIRECT_LIMIT'});assert.equal(count,3);
  const seen=[];const crossOrigin=createYahooSafeTransport({dispatch:async(url,init)=>{seen.push(init.headers);return seen.length===1?new Response(null,{status:302,headers:{location:'https://query2.finance.yahoo.com/next'}}):new Response('ok');}});
  await crossOrigin.fetch('https://query1.finance.yahoo.com/start',{headers:{cookie:'secret',authorization:'secret'}});
  assert.equal(seen[0].cookie,'secret');assert.equal(seen[1].cookie,undefined);assert.equal(seen[1].authorization,undefined);
});

test('local, unrelated and consent destinations are blocked before dispatch or redirect follow-up', async () => {
  let calls=0;const transport=createYahooSafeTransport({dispatch:async()=>{calls++;return new Response(null,{status:302,headers:{location:'http://127.0.0.1/private'}});}});
  for(const url of ['http://finance.yahoo.com/','https://127.0.0.1/','https://example.com/','https://finance.yahoo.com/consent'])await assert.rejects(transport.fetch(url));
  assert.equal(calls,0);await assert.rejects(transport.fetch('https://finance.yahoo.com/'),{code:'DESTINATION_BLOCKED'});assert.equal(calls,1);
  const consent=createYahooSafeTransport({dispatch:async()=>new Response(null,{status:302,headers:{location:'https://consent.yahoo.com/'}})});
  await assert.rejects(consent.fetch('https://finance.yahoo.com/',{redirect:'manual'}),{code:'DESTINATION_BLOCKED'});assert.equal(consent.diagnostics().attempts,1);
});

test('attempt, body-size, encoding and cancellation limits stop work safely', async () => {
  let calls=0;const transport=createYahooSafeTransport({dispatch:async()=>{calls++;return new Response('ok');}});
  for(let i=0;i<12;i++)await transport.fetch('https://query1.finance.yahoo.com/');
  await assert.rejects(transport.fetch('https://query1.finance.yahoo.com/'),{code:'ATTEMPT_LIMIT'});assert.equal(calls,12);
  const large=createYahooSafeTransport({dispatch:async()=>new Response('x',{headers:{'content-length':'2000001'}})});
  await assert.rejects(large.fetch('https://query1.finance.yahoo.com/'),{code:'RESPONSE_TOO_LARGE'});
  const stream=createYahooSafeTransport({dispatch:async()=>new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(2000001));c.close();}}))});
  await assert.rejects(stream.fetch('https://query1.finance.yahoo.com/'),{code:'RESPONSE_TOO_LARGE'});
  const compressed=createYahooSafeTransport({dispatch:async()=>new Response('x',{headers:{'content-encoding':'gzip'}})});
  await assert.rejects(compressed.fetch('https://query1.finance.yahoo.com/'),{code:'UNSUPPORTED_ENCODING'});
  const controller=new AbortController();controller.abort();await assert.rejects(transport.fetch('https://query1.finance.yahoo.com/',{signal:controller.signal}));assert.equal(calls,12);
  let cancelled=false;const stalled=createYahooSafeTransport({dispatch:async()=>new Response(new ReadableStream({start(){},cancel(){cancelled=true;}}))});
  const during=new AbortController();const pending=stalled.fetch('https://query1.finance.yahoo.com/',{signal:during.signal});
  await new Promise(resolve=>setTimeout(resolve,5));during.abort();await assert.rejects(pending);await new Promise(resolve=>setTimeout(resolve,5));assert.equal(cancelled,true);
});

test('production singleton stays disabled even if the configuration flag is set', async () => {
  const old=env.yahooSupplementaryEnabled;try{env.yahooSupplementaryEnabled=true;const result=await supplementaryFinancialService.get({});assert.equal(result.status,'DISABLED');}finally{env.yahooSupplementaryEnabled=old;}
});
