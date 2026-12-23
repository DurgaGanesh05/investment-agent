import test from 'node:test';
import assert from 'node:assert/strict';
import { createYahooBoundedSession, isPublicYahooAddress } from '../src/prototypes/yahooFinanceBoundedTransport.js';
import { spawnSync } from 'node:child_process';
import { parseYahooRunnerArguments, runYahooVerification } from '../live/yahooVerificationRunner.js';

const symbol = 'RELIANCE.NS';
const timestamp = Date.parse('2026-03-31T00:00:00Z') / 1000;
const series = (value = 0, overrides = {}) => ({ meta: { symbol: [symbol], type: ['annualNetIncome'] }, timestamp: [timestamp], annualNetIncome: [{ asOfDate:'2026-03-31', periodType:'12M', reportedValue:{raw:value} }], ...overrides });
const financial = rows => new Response(JSON.stringify({ timeseries:{ result: rows ?? [series()], error:null } }));
const quote = () => new Response(JSON.stringify({ quoteSummary: { result: [{ price: {maxAge:1,priceHint:2,quoteType:'EQUITY',symbol,underlyingSymbol:null,shortName:'Reliance',longName:'Reliance Industries Limited',lastMarket:null,fromCurrency:null,exchangeName:'NSI'}, financialData:{maxAge:1,recommendationKey:'none',financialCurrency:'INR',targetMeanPrice:0},defaultKeyStatistics:{maxAge:1,priceHint:2,category:null,fundFamily:null,legalType:null,lastSplitFactor:null,priceToBook:2},summaryDetail:{maxAge:1,priceHint:2,fulldayPrice:1,currency:'INR',algorithm:null,tradeable:false,fromCurrency:null,lastMarket:null,trailingPE:10} }], error:null } }));
const cookie = () => new Response('', { headers: {'set-cookie':'A3=synthetic; Domain=.yahoo.com; Path=/; Secure'} });
const dispatcher = (...factories) => { let count = 0; const fn = async (url, init) => { assert.equal(init.redirect, 'manual'); assert.ok(url.protocol === 'https:'); const factory = factories[count++]; assert.ok(factory, 'unexpected dispatch'); return factory(url, init); }; fn.count = () => count; return fn; };
const crumb = () => new Response('synthetic');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('actual library uses one bounded budget for bootstrap, quote and parsed financial response', async () => {
  const dispatch = dispatcher(cookie, crumb, quote, () => financial()); const session = createYahooBoundedSession({dispatch});
  try {
    const q = await session.quoteSummary(symbol); assert.equal(q.data.price.symbol, symbol);
    const f = await session.fundamentalsTimeSeries(symbol); assert.equal(f.data[0].netIncome, 0);
    const d = session.diagnostics(); assert.deepEqual([d.operations,d.attempts,d.bootstrapAttempts], [2,4,2]);
  } finally { session.close(); }
});

test('attempt and logical ceilings stop work before dispatch', async () => {
  const dispatch = dispatcher(cookie, crumb, quote); const session = createYahooBoundedSession({dispatch,maxAttempts:2});
  try { await assert.rejects(session.quoteSummary(symbol), {code:'ATTEMPT_LIMIT'}); assert.equal(dispatch.count(),2); assert.equal(session.diagnostics().attempts,2); } finally {session.close();}
  const dispatch2 = dispatcher(() => financial()); const limited = createYahooBoundedSession({dispatch:dispatch2,maxOperations:1});
  try { await limited.fundamentalsTimeSeries(symbol); await assert.rejects(limited.fundamentalsTimeSeries(symbol), {code:'OPERATION_LIMIT'}); assert.equal(dispatch2.count(),1); } finally {limited.close();}
  for (const value of [0,13,1.5]) assert.throws(() => createYahooBoundedSession({maxAttempts:value}));
  assert.throws(() => createYahooBoundedSession({maxOperations:7})); assert.throws(() => createYahooBoundedSession({operationTimeoutMs:8001})); assert.throws(() => createYahooBoundedSession({sessionTimeoutMs:45001}));
});

test('redirects and consent are stopped and unsafe redirect destinations rejected', async () => {
  for (const [location,code] of [['https://query1.finance.yahoo.com/a','REDIRECT_BLOCKED'],['http://127.0.0.1/private','DESTINATION_BLOCKED'],['https://consent.yahoo.com/','DESTINATION_BLOCKED']]) {
    const dispatch = dispatcher(() => new Response('',{status:302,headers:{location}})); const session = createYahooBoundedSession({dispatch});
    try { await assert.rejects(session.quoteSummary(symbol), {code}); assert.equal(dispatch.count(),1); } finally {session.close();}
  }
  const dispatch = dispatcher(() => new Response('<html><form action="https://consent.yahoo.com/collectConsent"></form></html>'));
  const session = createYahooBoundedSession({dispatch}); try {await assert.rejects(session.quoteSummary(symbol),{code:'CONSENT_REQUIRED'}); assert.equal(dispatch.count(),1);} finally {session.close();}
});

test('DNS destination classification rejects local, private and embedded-address ranges', () => {
  for (const ip of ['127.0.0.1','10.0.0.1','192.168.1.1','169.254.169.254','100.64.0.1']) assert.equal(isPublicYahooAddress(ip,4),false);
  for (const ip of ['::1','fc00::1','fe80::1','::ffff:127.0.0.1','2002:7f00:1::1','2001:db8::1']) assert.equal(isPublicYahooAddress(ip,6),false);
  assert.equal(isPublicYahooAddress('8.8.8.8',4),true); assert.equal(isPublicYahooAddress('2606:4700:4700::1111',6),true);
});

test('HTTP errors and malformed statements fail safely without retry', async () => {
  for (const [status,code] of [[401,'AUTH_FAILED'],[403,'AUTH_FAILED'],[429,'RATE_LIMITED'],[503,'UPSTREAM_ERROR']]) {
    const dispatch = dispatcher(() => new Response('secret raw body',{status})); const session = createYahooBoundedSession({dispatch});
    try { await assert.rejects(session.fundamentalsTimeSeries(symbol), {code}); assert.equal(dispatch.count(),1); } finally {session.close();}
  }
  const dispatch = dispatcher(() => new Response('{bad')); const session = createYahooBoundedSession({dispatch});
  try {await assert.rejects(session.fundamentalsTimeSeries(symbol),{code:'MALFORMED_RESPONSE'}); assert.equal(dispatch.count(),1);} finally {session.close();}
});

test('cancellation and deadlines cover queue and response body', async () => {
  const before = new AbortController(); before.abort(); const never = dispatcher(() => financial()); const a = createYahooBoundedSession({dispatch:never});
  try { await assert.rejects(a.fundamentalsTimeSeries(symbol,{signal:before.signal}), {code:'CANCELLED'}); assert.equal(never.count(),0); } finally {a.close();}
  const stalled = () => new Response(new ReadableStream({start(){}}));
  const controller = new AbortController(); const b = createYahooBoundedSession({dispatch:dispatcher(stalled)});
  try { const p = b.fundamentalsTimeSeries(symbol,{signal:controller.signal}); await wait(10); controller.abort(); await assert.rejects(p,{code:'CANCELLED'}); } finally {b.close();}
  for (const [settings,code] of [[{operationTimeoutMs:15,sessionTimeoutMs:500},'OPERATION_TIMEOUT'],[{operationTimeoutMs:500,sessionTimeoutMs:15},'SESSION_TIMEOUT']]) {
    const session = createYahooBoundedSession({dispatch:dispatcher(stalled), ...settings});
    try { const p = session.fundamentalsTimeSeries(symbol); const keepAlive = wait(40); await assert.rejects(p,{code}); await keepAlive; } finally {session.close();}
  }
});

test('body size limits reject declared and streamed overflows', async () => {
  for (const make of [() => new Response('long',{headers:{'content-length':'999'}}), () => new Response('long')]) {
    const dispatch = dispatcher(make); const session = createYahooBoundedSession({dispatch,maxResponseBytes:3});
    try { await assert.rejects(session.fundamentalsTimeSeries(symbol),{code:'RESPONSE_TOO_LARGE'}); assert.equal(dispatch.count(),1); } finally {session.close();}
  }
});

test('financial integrity checks and concurrent operation ownership are retained', async () => {
  const dispatch = dispatcher(() => financial([series(0)]), () => financial([series(-2)])); const session = createYahooBoundedSession({dispatch});
  try {const [a,b] = await Promise.all([session.fundamentalsTimeSeries(symbol),session.fundamentalsTimeSeries(symbol)]); assert.equal(a.data[0].netIncome,0); assert.equal(b.data[0].netIncome,-2);} finally {session.close();}
  const wrong = series(1); wrong.meta.symbol = ['HDFCBANK.NS'];
  const extra = series(1); extra.annualNetIncome.push(structuredClone(extra.annualNetIncome[0]));
  const trailing = {meta:{symbol:[symbol],type:['trailingNetIncome']},timestamp:[timestamp],trailingNetIncome:[{asOfDate:'2026-03-31',periodType:'12M',reportedValue:{raw:3}}]};
  for (const [rows,code] of [[[wrong],'IDENTITY_MISMATCH'],[[extra],'MALFORMED_RESPONSE'],[[series(1),trailing],'PERIOD_MISMATCH'],[[series(1),series(2)],'CONFLICTING_OBSERVATIONS']]) {
    const s = createYahooBoundedSession({dispatch:dispatcher(() => financial(rows))}); try {await assert.rejects(s.fundamentalsTimeSeries(symbol),{code});} finally {s.close();}
  }
});

test('runner validates arguments and remains disabled, including under offline override', async () => {
  for (const args of [[],['--symbol=OTHER'],['--symbol=RELIANCE.NS','--operation=unknown'],['--symbol=RELIANCE.NS','--oops'],['--symbol=RELIANCE.NS','--symbol=HDFCBANK.NS']]) assert.throws(() => parseYahooRunnerArguments(args), /INVALID_ARGUMENT/);
  let created = 0; const createSession = () => {created++; throw new Error('must not create');};
  await assert.rejects(runYahooVerification(['--symbol=RELIANCE.NS'], {offline:false,createSession}), /OFFLINE_PROTECTION/);
  await assert.rejects(runYahooVerification(['--symbol=RELIANCE.NS','--authorize-live','--confirm-permitted-access'], {offline:true,createSession}), /OFFLINE_PROTECTION/);
  assert.equal(created,0);
});

test('runner emits bounded provider observations and no raw payload or credentials', async () => {
  // Child retains the offline socket preload, while the fake session exercises
  // output formatting without relying on the production live gate.
  const program = `import {runYahooVerification} from './live/yahooVerificationRunner.js';
  const fake = {quoteSummary:async()=>({data:{price:{symbol:'RELIANCE.NS',longName:'Reliance',exchangeName:'NSI'},financialData:{financialCurrency:'INR',targetMeanPrice:0}},durationMs:1}),fundamentalsTimeSeries:async()=>({data:[{date:new Date('2026-03-31'),netIncome:0}],durationMs:1}),diagnostics:()=>({attempts:4,operations:2,bootstrapAttempts:2,sessionDurationMs:2}),close(){}};
  try { await runYahooVerification(['--symbol=RELIANCE.NS'],{createSession:()=>fake}); throw Error('expected failure'); } catch(e) { if(e.message!=='LIVE_AUTHORIZATION_REQUIRED') throw e; }
  console.log(JSON.stringify(await runYahooVerification(['--symbol=RELIANCE.NS','--authorize-live','--confirm-permitted-access'],{createSession:()=>fake})));`;
  const child = spawnSync(process.execPath, ['--input-type=module','-e',program], {cwd:process.cwd(),env:{PATH:process.env.PATH,NODE_OPTIONS:process.env.NODE_OPTIONS,SKIP_LIVE_TESTS:'0'},encoding:'utf8'});
  assert.equal(child.status,0,child.stderr); const output = JSON.parse(child.stdout);
  assert.equal(output.identity.returnedSymbol,symbol); assert.equal(output.statements[0].fields.EBIT.availability,'MISSING'); assert.equal(output.diagnostics.attempts,4);
  assert.doesNotMatch(JSON.stringify(output), /synthetic|cookie|crumb/); assert.equal(output.productionFactEligible,false);
});
