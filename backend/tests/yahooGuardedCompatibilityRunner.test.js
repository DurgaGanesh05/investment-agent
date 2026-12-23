import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { runGuardedCompatibility } from '../live/yahooGuardedCompatibilityRunner.js';

test('offline protection overrides authorization without constructing transport', async () => {
  let constructed=0;
  await assert.rejects(runGuardedCompatibility({authorized:true,permitted:true,createTransport:()=>{constructed++;}}),/OFFLINE_PROTECTION/);
  assert.equal(constructed,0);
});

test('guarded entry point reports sanitized attempts, redirects, sizes and financial availability', () => {
  const program=`import assert from 'node:assert/strict';
    import {runGuardedCompatibility} from './live/yahooGuardedCompatibilityRunner.js';
    import {createYahooSafeTransport} from './src/prototypes/yahooFinanceSafeTransport.js';
    let created=0;try{await runGuardedCompatibility({createTransport:()=>{created++}});throw Error('expected');}catch(e){assert.equal(e.message,'LIVE_AUTHORIZATION_REQUIRED');}assert.equal(created,0);
    const symbol='RELIANCE.NS',ts=Date.parse('2026-03-31T00:00:00Z')/1000;
    const quote={price:{maxAge:1,priceHint:2,quoteType:'EQUITY',symbol,underlyingSymbol:null,shortName:'Reliance',longName:'Reliance Industries Limited',lastMarket:null,fromCurrency:null,exchangeName:'NSI'},financialData:{maxAge:1,recommendationKey:'none',financialCurrency:'INR'},defaultKeyStatistics:{maxAge:1,priceHint:2,category:null,fundFamily:null,legalType:null,lastSplitFactor:null,priceToBook:2},summaryDetail:{maxAge:1,priceHint:2,fulldayPrice:1,currency:'INR',algorithm:null,tradeable:false,fromCurrency:null,lastMarket:null}};
    let step=0;const dispatch=async()=>{step++;if(step===1)return new Response(null,{status:301,headers:{location:'https://finance.yahoo.com/quote/AAPL/?secret=PRIVATE','set-cookie':'A3=PRIVATE; Domain=.yahoo.com; Path=/; Secure'}});if(step===2)return new Response('PRIVATE');if(step===3)return new Response(JSON.stringify({quoteSummary:{result:[quote],error:null}}));const series={meta:{symbol:[symbol],type:['annualNetIncome']},timestamp:[ts],annualNetIncome:[{asOfDate:'2026-03-31',periodType:'12M',reportedValue:{raw:0}}]};return new Response(JSON.stringify({timeseries:{result:[series],error:null}}));};
    const result=await runGuardedCompatibility({authorized:true,permitted:true,createTransport:()=>createYahooSafeTransport({dispatch})});
    assert.deepEqual(result.operations.map(x=>x.status),['available','available']);assert.equal(result.transport.attempts,4);assert.equal(result.transport.redirectResponses,1);assert.equal(result.transport.followedRedirects,0);
    assert.equal(result.operations[1].availability[0].fields.netIncome,'PRESENT');assert.equal(result.operations[1].availability[0].fields.EBIT,'MISSING');assert.ok(result.transport.responses.every(x=>x.encoding==='identity'&&Number.isInteger(x.observedBytes)));
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|crumb|cookie|https:/);
    const compressed=await runGuardedCompatibility({authorized:true,permitted:true,createTransport:()=>createYahooSafeTransport({dispatch:async()=>new Response('data',{headers:{'content-encoding':'gzip'}})})});
    assert.equal(compressed.operations[0].reason,'UNSUPPORTED_ENCODING');assert.equal(compressed.transport.attempts,1);assert.equal(compressed.transport.responses[0].encoding,'gzip');
  `;
  const child=spawnSync(process.execPath,['--input-type=module','-e',program],{cwd:process.cwd(),env:{PATH:process.env.PATH,NODE_OPTIONS:process.env.NODE_OPTIONS,SKIP_LIVE_TESTS:'0'},encoding:'utf8'});
  assert.equal(child.status,0,child.stderr);
});
