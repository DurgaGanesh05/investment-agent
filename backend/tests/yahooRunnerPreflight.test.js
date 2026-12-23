import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('runner applies operation-specific hard limits and preserves selected statement values', () => {
  // The subprocess keeps the offline socket guard while exercising the runner
  // with a synthetic dispatcher and the actual bounded-session budget.
  const program = `
    import assert from 'node:assert/strict';
    import {runYahooVerification} from './live/yahooVerificationRunner.js';
    import {createYahooBoundedSession} from './src/prototypes/yahooFinanceBoundedTransport.js';
    const symbol = 'RELIANCE.NS', t = Date.parse('2026-03-31T00:00:00Z') / 1000;
    const series = (name, value, time=t) => ({meta:{symbol:[symbol],type:[name]},timestamp:[time],[name]:[{asOfDate:new Date(time*1000).toISOString().slice(0,10),periodType:'12M',reportedValue:{raw:value}}]});
    const quote = {price:{maxAge:1,priceHint:2,quoteType:'EQUITY',symbol,underlyingSymbol:null,shortName:'Reliance',longName:'Reliance Industries Limited',lastMarket:null,fromCurrency:null,exchangeName:'NSI'},financialData:{maxAge:1,recommendationKey:'none',financialCurrency:'INR'},defaultKeyStatistics:{maxAge:1,priceHint:2,category:null,fundFamily:null,legalType:null,lastSplitFactor:null},summaryDetail:{maxAge:1,priceHint:2,fulldayPrice:1,currency:'INR',algorithm:null,tradeable:false,fromCurrency:null,lastMarket:null}};
    for (const [operation,limit] of [['quoteSummary',1],['fundamentalsTimeSeries',1],['both',2]]) {
      let session, received, dispatches = 0;
      const createSession = options => {
        received = options;
        const dispatch = async url => {
          dispatches++;
          if (url.pathname === '/quote/AAPL') return new Response('',{headers:{'set-cookie':'A3=synthetic; Domain=.yahoo.com; Path=/; Secure'}});
          if (url.pathname === '/v1/test/getcrumb') return new Response('synthetic');
          if (url.pathname.includes('/quoteSummary/')) return new Response(JSON.stringify({quoteSummary:{result:[quote],error:null}}));
          return new Response(JSON.stringify({timeseries:{result:[series('annualTotalRevenue',100),series('annualNetIncome',-5),series('annualBasicEPS',0),series('annualDilutedEPS',1.5),series('annualTotalRevenue',90,Date.parse('2025-03-31T00:00:00Z')/1000)],error:null}}));
        };
        session = createYahooBoundedSession({...options,dispatch});
        return {...session,close(){}};
      };
      const args=['--symbol='+symbol,'--operation='+operation,'--authorize-live','--confirm-permitted-access'];
      const result=await runYahooVerification(args,{createSession});
      assert.deepEqual(received,{maxOperations:limit});
      assert.equal(result.operations.length,limit);
      assert.ok(result.operations.every(op=>op.status==='available'),JSON.stringify(result));
      assert.equal(result.diagnostics.operations,limit);
      const before=dispatches;
      await assert.rejects(session.fundamentalsTimeSeries(symbol),{code:'OPERATION_LIMIT'});
      assert.equal(dispatches,before);
      if (operation !== 'quoteSummary') {
        const row=result.statements[0];
        assert.equal(row.date,'2026-03-31');
        assert.equal(row.accountingBasis,'UNKNOWN'); assert.equal(row.currency,'UNKNOWN'); assert.equal(row.monetaryScale,'UNKNOWN'); assert.equal(row.fieldDefinitions,'UNVERIFIED');
        assert.deepEqual(row.fields.totalRevenue,{availability:'PRESENT',providerReportedValue:100});
        assert.deepEqual(row.fields.netIncome,{availability:'PRESENT',providerReportedValue:-5});
        assert.deepEqual(row.fields.basicEPS,{availability:'PRESENT',providerReportedValue:0});
        assert.deepEqual(row.fields.dilutedEPS,{availability:'PRESENT',providerReportedValue:1.5});
        assert.deepEqual(row.fields.EBIT,{availability:'MISSING',providerReportedValue:null});
        assert.equal(result.statements[1].date,'2025-03-31');
        assert.deepEqual(result.statements[1].fields.basicEPS,{availability:'MISSING',providerReportedValue:null});
        assert.deepEqual(result.statements[1].fields.netIncome,{availability:'MISSING',providerReportedValue:null});
        assert.equal(result.productionFactEligible,false);
      }
      session.close();
    }
  `;
  const child = spawnSync(process.execPath, ['--input-type=module','-e',program], {cwd:process.cwd(),env:{PATH:process.env.PATH,NODE_OPTIONS:process.env.NODE_OPTIONS,SKIP_LIVE_TESTS:'0'},encoding:'utf8'});
  assert.equal(child.status,0,child.stderr);
});
