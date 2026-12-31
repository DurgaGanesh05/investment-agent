import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createPeerComparisonHandler } from '../src/controllers/peerComparisonController.js';
import { describePeer, comparePeers } from '../src/services/peerComparisonService.js';

function snapshot(name, profit = 10, date = '2025-03-31', consolidated = true) {
  const meta = {currency:'INR',unit:'CURRENCY',scale:'FULL',scaleVerification:'VERIFIED',scaleSource:'synthetic test fixture',currencySource:'EXPLICIT'};
  const company = {name,ticker:name+'.NS',issuerType:'CORPORATE',issuerTypeBasis:'VERIFIED_CORPORATE_INDUSTRY_AND_STATEMENTS',
    industry:'Steel',industrySource:'INDIANAPI_STOCK_INDUSTRY'};
  const period = {fiscalDate:date,periodType:'Annual',reportingBasis:consolidated?'CONSOLIDATED':'STANDALONE',currency:'INR',
    netIncome:profit,revenue:100,totalCurrentAssets:40,totalCurrentLiabilities:20,
    fieldMetadata:Object.fromEntries(['revenue','netIncome','totalCurrentAssets','totalCurrentLiabilities'].map(key=>[key,meta])),
    balanceSheet:{fiscalDate:date,consolidated},incomeStatement:{fiscalDate:date,consolidated,reportingPeriodStart:'2024-04-01',reportingPeriodEnd:date}};
  return {company,financials:{...period, annualPeriods:[period]},metadata:{source:'IndianAPI',
    providerIdentity:{companyName:name,ticker:company.ticker,provider:'IndianAPI',verified:true}}};
}
const describe = (...args) => describePeer(snapshot(...args));
test('manual sample median excludes the primary and preserves zero, losses and source period', () => {
  const result = comparePeers(describe('Main'), [describe('One',0), describe('Two',-10), describe('Three',null)]);
  const row = result.metrics.netProfitMargin;
  assert.equal(row.sampleSize,2);
  assert.equal(row.benchmark.value,-0.05);
  assert.deepEqual(row.benchmark.tickers,['Two.NS','One.NS']);
  assert.equal(row.benchmark.periodStart,'2024-04-01');
  assert.equal(row.comparisons[2].reason,'METRIC_UNAVAILABLE');
  assert.equal(result.metrics.niiShare.benchmark,null);
  assert.equal(comparePeers(describe('Main'),[describe('One')]).metrics.currentRatio.benchmarkReason,'INSUFFICIENT_COMPARABLE_PEERS');
});
test('period, basis, units, denominator and sector gates are metric-specific', () => {
  const data=snapshot('Peer');
  const check=(data,key='netProfitMargin')=>comparePeers(describe('Main'),[describePeer(data)]).metrics[key].comparisons[0].reason;
  assert.equal(check(snapshot('Peer',5,'2025-04-30')),'PERIOD_MISMATCH');
  assert.equal(check(snapshot('Peer',5,'2025-03-31',false)),'BASIS_MISMATCH');
  data.financials.annualPeriods[0].incomeStatement.reportingPeriodStart=null;
  assert.equal(check(data),'PERIOD_UNVERIFIED');
  assert.equal(check(data,'currentRatio'),null);
  data.financials.annualPeriods[0].balanceSheet.consolidated=null;
  assert.equal(check(data,'currentRatio'),'BASIS_UNVERIFIED');
  data.company.industry='Oil';
  assert.equal(check(data),'SECTOR_MISMATCH');
  const negative=snapshot('Peer');
  negative.financials.revenue=negative.financials.annualPeriods[0].revenue=-100;
  assert.equal(check(negative),'INVALID_DENOMINATOR');
  const units=snapshot('Peer'); units.financials.fieldMetadata.revenue.scale='UNKNOWN';
  assert.equal(check(units),'METRIC_UNAVAILABLE');
  const bank=snapshot('Bank'); bank.company.issuerType='BANK';
  assert.equal(check(bank),'SECTOR_MISMATCH');
});
function cached(input) {
  const name=input==='Alias'?'Main':input;
  return {resolution:{ticker:name+'.NS',canonicalName:name,verified:true},financialSnapshot:snapshot(name)};
}
function invoke(body, options, onStart) {
  const res=new EventEmitter();
  res.status = n => {res.statusCode=n;return res};
  res.json = value => {res.body=value};
  let error;
  const work=createPeerComparisonHandler({remember:()=>{}, ...options})({body},res,e=>{error=e});
  onStart?.(res);
  return work.then(()=>({res,error}));
}
test('resolved snapshots are reused and exact/alias self and duplicate selections excluded', async () => {
  const calls=[];
  const options={resolve:async input=>{calls.push(input);return cached(input)},getData:()=>assert.fail('warm snapshot was reacquired')};
  const {res}=await invoke({company:'Main',peers:['Peer','Peer','Alias']},options);
  assert.equal(res.statusCode,200);
  assert.deepEqual(calls,['Main','Peer','Alias']);
  assert.deepEqual(res.body.peers.map(p=>p.reason??p.status),['AVAILABLE','DUPLICATE_PEER','SELF_COMPARISON']);
  const bad=await invoke({company:'Main',peers:['A','B','C','D']},options);
  assert.equal(bad.error.code,'INVALID_INPUT');assert.equal(calls.length,3);
});
test('ambiguity, failed lookup and mismatched identity leave primary observations usable', async () => {
  const resolve=async input=>{
    if(input==='Several') throw Object.assign(new Error(),{code:'AMBIGUOUS_COMPANY',candidates:[{ticker:'AAA.NS',canonicalName:'AAA',raw:'private'}]});
    if(input==='Failed') throw new Error('private');
    const match=cached(input);
    if(input==='Wrong') match.financialSnapshot.metadata.providerIdentity.ticker='OTHER.NS';
    return match;
  };
  const {res}=await invoke({company:'Main',peers:['Several','Failed','Wrong']},{resolve});
  assert.equal(res.body.primary.observations.netProfitMargin.value,0.1);
  assert.equal(res.body.peers[0].candidates[0].ticker,'AAA.NS');
  assert.deepEqual(res.body.peers.map(p=>p.reason),['AMBIGUOUS_COMPANY','PEER_UNAVAILABLE','PROVIDER_IDENTITY_MISMATCH']);
  assert.ok(!JSON.stringify(res.body).includes('private'));
});
test('deadline and disconnect stop scheduling and suppress a disconnected response', async () => {
  for(const disconnect of [true,false]){
    const calls=[];let done;
    const resolve=async input=>{calls.push(input);if(input==='Slow')return new Promise(r=>{done=r});return cached(input)};
    const {res,error}=await invoke({company:'Main',peers:['Slow','Later']},{resolve,timeoutMs:disconnect?500:15},
      res=>setTimeout(()=>{if(disconnect)res.emit('close');},25));
    assert.equal(error?.code,disconnect?undefined:'REQUEST_TIMEOUT');assert.equal(res.body,undefined);
    assert.deepEqual(calls,['Main','Slow']);done(cached('Slow'));
  }
});
