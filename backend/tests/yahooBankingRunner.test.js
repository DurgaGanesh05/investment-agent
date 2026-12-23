import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('single-symbol native runner distinguishes normalized EBITDA and rejects empty statements', () => {
  const program=`import assert from 'node:assert/strict'; import {runNativeVerification} from './live/yahooNativeVerificationRunner.js';
    for (const empty of [false,true]) {
      const calls=[]; const client={execute:async(method,symbol)=>{calls.push([method,symbol]);if(method==='quote')return {symbol};if(method==='quoteSummary')return {price:{symbol}};return empty?[]:[{date:new Date('2026-03-31T00:00:00Z'),EBITDA:7,normalizedEBITDA:0}];},diagnostics:()=>({fetchCalls:0})};
      const result=await runNativeVerification({authorized:true,permitted:true,client,symbol:'HDFCBANK.NS'});
      assert.equal(result.listings.length,1);assert.ok(calls.every(([,s])=>s==='HDFCBANK.NS'));
      const op=result.listings[0].operations[2];
      if(empty){assert.equal(op.status,'unavailable');assert.equal(op.reason,'EMPTY_FINANCIAL_DATA');assert.equal(Object.hasOwn(op,'data'),false);}
      else{assert.equal(op.status,'available');assert.equal(op.data[0].fields.EBITDA,7);assert.equal(op.data[0].fields.normalizedEBITDA,0);assert.equal(op.data[0].currency,'UNKNOWN');assert.equal(result.productionFactEligible,false);}
    }
    await assert.rejects(runNativeVerification({authorized:true,permitted:true,symbol:'INVALID'}),/INVALID_ARGUMENT/);`;
  const child=spawnSync(process.execPath,['--input-type=module','-e',program],{cwd:process.cwd(),env:{PATH:process.env.PATH,NODE_OPTIONS:process.env.NODE_OPTIONS,SKIP_LIVE_TESTS:'0'},encoding:'utf8'});
  assert.equal(child.status,0,child.stderr);
});
