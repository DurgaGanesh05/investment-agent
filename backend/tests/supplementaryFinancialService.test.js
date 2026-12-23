import test from 'node:test';
import assert from 'node:assert/strict';
import { createSupplementaryFinancialService, supplementaryResponseSchema } from '../src/services/supplementaryFinancialService.js';
import { assertResearchFinancialReadiness } from '../src/services/financialDataService.js';
import { buildVerifiedFacts, validateFinancialCandidates } from '../src/utils/researchIntegrity.js';
import { env } from '../src/config/env.js';

const resolution = {ticker:'RELIANCE.NS',canonicalName:'Reliance Industries Limited',providerVerified:true};
const financialData = {company:{ticker:'RELIANCE.NS',name:'Reliance Industries Limited',issuerType:'CORPORATE'},metadata:{providerIdentity:{verified:true,provider:'IndianAPI',ticker:'RELIANCE.NS',companyName:'Reliance Industries Limited'},source:'IndianAPI'},financials:{revenue:999}};
const summary = {price:{symbol:'RELIANCE.NS',longName:'Reliance Industries Limited',exchangeName:'NSE'},financialData:{financialCurrency:'INR',targetMeanPrice:0},defaultKeyStatistics:{priceToBook:2}};
const row = {TYPE:'ALL',date:new Date('2026-03-31T00:00:00Z'),periodType:'12M',totalRevenue:100,netIncome:0,capitalExpenditure:-4,normalizedEBITDA:5};
const mkClient = (handler = async method => method==='quoteSummary'?summary:[row]) => ({execute:handler});
const service = options => createSupplementaryFinancialService({enabled:()=>true,clientFactory:async()=>mkClient(),...options});

test('disabled default and unresolved BSE identity perform no supplementary fetch', async () => {
  assert.equal(env.yahooSupplementaryEnabled,false);
  let calls=0;const disabled=service({enabled:()=>false,clientFactory:async()=>{calls++;}});
  assert.equal((await disabled.get({resolution,financialData})).status,'DISABLED');
  const active=service({clientFactory:async()=>{calls++;}});
  const result=await active.get({resolution:{...resolution,ticker:'500325.BO'},financialData:{...financialData,company:{...financialData.company,ticker:'500325.BO'}}});
  assert.equal(result.reason,'IDENTITY_UNRESOLVED');assert.equal(calls,0);
});

test('validated supplementary observations remain source-separated and ineligible for facts', async () => {
  let calls=0;const svc=service({clientFactory:async()=>mkClient(async method=>{calls++;return method==='quoteSummary'?summary:[row];})});
  const result=await svc.get({resolution,financialData});
  assert.equal(result.status,'PARTIAL'); assert.equal(result.reportedFinancialCurrency,'INR');
  const value=field=>result.observations.find(x=>x.field===field && x.sourceModule==='fundamentalsTimeSeries');
  assert.equal(value('netIncome').value,0);assert.equal(value('capitalExpenditure').value,-4);assert.equal(value('EBITDA').availability,'MISSING');assert.equal(value('normalizedEBITDA').value,5);
  assert.equal(value('totalRevenue').value,100);assert.equal(financialData.financials.revenue,999);
  assert.equal(value('totalRevenue').currency,null);assert.equal(value('totalRevenue').accountingBasis,'UNKNOWN');assert.equal(value('totalRevenue').calculationEligible,false);
  assert.equal(value('totalRevenue').observationDate,'2026-03-31');assert.equal(supplementaryResponseSchema.safeParse(result).success,true);
  assert.equal(buildVerifiedFacts({financials:{}}, {current:{},annual:[]}).some(f=>f.canonicalValue===100),false);
  assert.equal(validateFinancialCandidates('Operating margin was 15%.',buildVerifiedFacts({financials:{}},{current:{},annual:[]})).valid,false);
  const again=await svc.get({resolution,financialData});assert.deepEqual(again,result);assert.equal(calls,2);
});

test('wrong symbol, exchange, ISIN, conflicting rows and ambiguous listing fail closed', async () => {
  for(const price of [{...summary.price,symbol:'OTHER.NS'},{...summary.price,exchangeName:'BSE'},{...summary.price,isin:'INE000A00000'}]) {
    const svc=service({clientFactory:async()=>mkClient(async()=>({...summary,price}))});
    const data={...financialData,company:{...financialData.company,isin:'INE001A00000'}};
    assert.equal((await svc.get({resolution,financialData:data})).reason,'IDENTITY_MISMATCH');
  }
  const duplicate=service({clientFactory:async()=>mkClient(async method=>method==='quoteSummary'?summary:[row,{...row,netIncome:2}])});
  assert.equal((await duplicate.get({resolution,financialData})).reason,'PROVIDER_UNAVAILABLE');
  const ambiguous=service();assert.equal((await ambiguous.get({resolution:{...resolution,status:'AMBIGUOUS'},financialData})).reason,'IDENTITY_UNRESOLVED');
});

test('cache expires and identity changes do not reuse entries', async () => {
  let clock=1000,calls=0;const svc=service({now:()=>clock,ttlMs:10,clientFactory:async()=>mkClient(async method=>{calls++;return method==='quoteSummary'?summary:[row];})});
  await svc.get({resolution,financialData}); await svc.get({resolution,financialData}); assert.equal(calls,2);
  clock+=11; await svc.get({resolution,financialData}); assert.equal(calls,4);
  const changed={...financialData,company:{...financialData.company,isin:'INE001A00000'}};
  await svc.get({resolution,financialData:changed});assert.equal(calls,6);
});

test('supplementary cache is bound to primary-provider configuration', async () => {
  let calls=0; const old=env.indianApiBaseUrl;
  const svc=service({clientFactory:async()=>mkClient(async method=>{calls++;return method==='quoteSummary'?summary:[row];})});
  try {
    await svc.get({resolution,financialData}); assert.equal(calls,2);
    env.indianApiBaseUrl='https://synthetic-other.invalid';
    await svc.get({resolution,financialData}); assert.equal(calls,4);
  } finally { env.indianApiBaseUrl=old;svc.clear(); }
});

test('issuer mismatch, empty data, rate limit and timeout fail without affecting primary input', async () => {
  const mismatch=service({clientFactory:async()=>mkClient(async()=>({...summary,price:{...summary.price,longName:'Other Company Limited'}}))});
  assert.equal((await mismatch.get({resolution,financialData})).reason,'IDENTITY_MISMATCH');
  const empty=service({clientFactory:async()=>mkClient(async method=>method==='quoteSummary'?{...summary,financialData:{},defaultKeyStatistics:{}}:[])});
  assert.equal((await empty.get({resolution,financialData})).reason,'EMPTY_DATA');
  const limited=service({clientFactory:async()=>mkClient(async()=>{throw Object.assign(Error('secret'),{code:'RATE_LIMITED'});})});
  assert.equal((await limited.get({resolution,financialData})).reason,'RATE_LIMITED');
  const keep=setTimeout(()=>{},100);try{const stalled=service({timeoutMs:15,clientFactory:async()=>mkClient(()=>new Promise(()=>{}))});assert.equal((await stalled.get({resolution,financialData})).reason,'TIMEOUT');}finally{clearTimeout(keep);}
  assert.equal(financialData.financials.revenue,999);
});

test('concurrent requests share work, isolate identities, and cancellation blocks later dispatch', async () => {
  let calls=0, release;const gate=new Promise(r=>{release=r;});
  const svc=service({clientFactory:async()=>mkClient(async method=>{calls++;if(method==='quoteSummary'){await gate;return summary;}return [row];})});
  const abort=new AbortController();const first=svc.get({resolution,financialData,signal:abort.signal});const second=svc.get({resolution,financialData});
  await new Promise(r=>setTimeout(r,5));abort.abort();assert.equal((await first).reason,'CANCELLED');release();assert.equal((await second).status,'PARTIAL');assert.equal(calls,2);
  const other={...resolution,canonicalName:'Different Company'};assert.equal((await svc.get({resolution:other,financialData})).reason,'IDENTITY_UNRESOLVED');assert.equal(calls,2);
  const otherClass={...resolution,shareClass:'A'};assert.equal((await svc.get({resolution:otherClass,financialData})).reason,'IDENTITY_MISMATCH');assert.equal(calls,3);
  const cancelled=new AbortController();cancelled.abort();assert.equal((await svc.get({resolution,financialData,signal:cancelled.signal})).reason,'CANCELLED');assert.equal(calls,3);
});

test('research accepts missing coverage but rejects incompatible financial evidence', () => {
  const partial={company:{name:'Example',ticker:'EXAMPLE.NS',issuerType:'CORPORATE'},market:{price:null},financials:{annualPeriods:[]},metadata:{source:'IndianAPI',providerIdentity:{verified:true}}};
  assert.doesNotThrow(()=>assertResearchFinancialReadiness(partial));
  const conflict=structuredClone(partial);conflict.metadata.completeness={calculationGaps:['crossStatementAlignment (incompatible basis)']};
  assert.throws(()=>assertResearchFinancialReadiness(conflict),{code:'FINANCIAL_DATA_INCOMPLETE'});
});
