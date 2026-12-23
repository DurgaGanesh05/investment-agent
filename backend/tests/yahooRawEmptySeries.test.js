import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFinancialFixture } from '../src/prototypes/yahooFinanceRawParser.js';
import { createYahooNativeVerification } from '../src/prototypes/yahooFinanceNativeVerification.js';
import { spawnSync } from 'node:child_process';
const symbol='RELIANCE.NS', ts=Date.parse('2026-03-31T00:00:00Z')/1000;
const empty = (type='annualTotalRevenue', listing=symbol) => ({meta:{symbol:[listing],type:[type]}});
const series = (name,value) => ({meta:{symbol:[symbol],type:[name]},timestamp:[ts],[name]:[{asOfDate:'2026-03-31',periodType:'12M',reportedValue:{raw:value}}]});
const body = rows => JSON.stringify({timeseries:{result:rows,error:null}});

test('actual metadata-only shape is absent, preserving zero and negative neighboring values', async () => {
  const rows=[empty(),empty(),series('annualNetIncome',0),series('annualCapitalExpenditure',-5)];
  const parsed=parseFinancialFixture(body(rows),symbol,'annual');
  assert.equal(parsed.length,1); assert.equal(parsed[0].netIncome,0); assert.equal(parsed[0].capitalExpenditure,-5); assert.equal(Object.hasOwn(parsed[0],'totalRevenue'),false);
  const client=createYahooNativeVerification({fetchImpl:async()=>new Response(body(rows))});
  const result=await client.execute('fundamentalsTimeSeries',symbol,{period1:'2021-01-01',type:'annual',module:'all'});
  assert.equal(result[0].netIncome,0); assert.equal(result[0].capitalExpenditure,-5);
});

test('empty-series acceptance fails closed for invalid issuer, type, shape and conflicting evidence', () => {
  const extra=empty(); extra.meta.extra='unverified';
  const missingData=empty(); missingData.annualTotalRevenue=[{asOfDate:'2026-03-31'}];
  const scenarios=[
    [[empty('annualTotalRevenue','WRONG.NS')],'IDENTITY_MISMATCH','INVALID_SYMBOL'],
    [[empty('quarterlyTotalRevenue')],'PERIOD_MISMATCH','FIELD_PERIOD_MISMATCH'],
    [[{meta:{symbol:[symbol]}}],'MALFORMED_RESPONSE','INVALID_EMPTY_SERIES'],
    [[extra],'MALFORMED_RESPONSE','INVALID_EMPTY_SERIES'],
    [[missingData],'MALFORMED_RESPONSE','MISSING_TIMESTAMP_ARRAY'],
    [[empty('annualNetIncome'),series('annualNetIncome',1)],'CONFLICTING_OBSERVATIONS','EMPTY_AND_POPULATED_SERIES'],
    [[series('annualNetIncome',1),empty('annualNetIncome')],'CONFLICTING_OBSERVATIONS','EMPTY_AND_POPULATED_SERIES']
  ];
  for(const [input,code,reason] of scenarios) assert.throws(()=>parseFinancialFixture(body(input),symbol,'annual'),e=>e.code===code&&e.parserDiagnostic.reason===reason);
});

test('diagnostics classify mismatched arrays and missing observations without exposing source values', () => {
  const a=series('annualNetIncome',1);a.annualNetIncome.push({});
  assert.throws(()=>parseFinancialFixture(body([a]),symbol,'annual'),e=>e.code==='MALFORMED_RESPONSE'&&e.parserDiagnostic.reason==='ARRAY_LENGTH_MISMATCH'&&e.parserDiagnostic.timestampCount===1&&e.parserDiagnostic.observationCount===2);
  const b=series('annualNetIncome',1);b.annualNetIncome=[null];
  assert.throws(()=>parseFinancialFixture(body([b]),symbol,'annual'),e=>e.code==='MALFORMED_RESPONSE'&&e.parserDiagnostic.reason==='MISSING_OBSERVATION'&&!JSON.stringify(e.parserDiagnostic).includes(symbol));
});

test('runner returns only allowlisted parser diagnostics', () => {
  const program = `import {runNativeVerification} from './live/yahooNativeVerificationRunner.js';
    const client={execute:async(method,symbol)=>{if(method==='quote')return {symbol};if(method==='quoteSummary')return {price:{symbol}};throw Object.assign(Error('x'),{code:'MALFORMED_RESPONSE',parserDiagnostic:{reason:'MISSING_TIMESTAMP_ARRAY',seriesIndex:169,extra:'SECRET'}});},diagnostics:()=>({fetchCalls:1})};
    console.log(JSON.stringify(await runNativeVerification({authorized:true,permitted:true,client})));`;
  const result=spawnSync(process.execPath,['--input-type=module','-e',program],{cwd:process.cwd(),env:{PATH:process.env.PATH,NODE_OPTIONS:process.env.NODE_OPTIONS,SKIP_LIVE_TESTS:'0'},encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const output=JSON.parse(result.stdout); assert.deepEqual(output.listings[0].operations[2].parserDiagnostic,{reason:'MISSING_TIMESTAMP_ARRAY',seriesIndex:169});
  assert.doesNotMatch(result.stdout,/SECRET/);
});
