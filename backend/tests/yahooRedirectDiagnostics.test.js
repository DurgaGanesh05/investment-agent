import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createYahooBoundedSession } from '../src/prototypes/yahooFinanceBoundedTransport.js';

const secret = 'private_synthetic_token';
const cases = [
  { location: `https://consent.yahoo.com/collectConsent?session=${secret}#${secret}`, status: 302, reason:'DESTINATION_BLOCKED', host:'consent.yahoo.com', path:'POSSIBLE_CONSENT' },
  { location: `https://finance.yahoo.com/quote/AAPL?crumb=${secret}`, status: 301, reason:'REDIRECT_BLOCKED', host:'finance.yahoo.com', path:'BOOTSTRAP_QUOTE' },
  { location: `https://login.yahoo.com/account/login?auth=${secret}`, status: 307, reason:'DESTINATION_BLOCKED', host:'login.yahoo.com', path:'POSSIBLE_AUTHENTICATION' },
  { location: `https://finance.yahoo.com/challenge/${secret}`, status: 302, reason:'REDIRECT_BLOCKED', host:'finance.yahoo.com', path:'POSSIBLE_CHALLENGE' },
  { location: `https://${secret}.example.test/${secret}`, status: 302, reason:'DESTINATION_BLOCKED', host:null, path:'OTHER' },
  { location: 'http://[invalid', status: 302, reason:'DESTINATION_BLOCKED', host:null, path:'LOCATION_INVALID' },
  { location: null, status: 304, reason:'REDIRECT_BLOCKED', host:null, path:'LOCATION_MISSING' }
];

test('blocked redirects report sanitized status, known hostname and path category without dispatching a follow-up', async () => {
  for (const entry of cases) {
    let calls = 0;
    const dispatch = async () => { calls++; return new Response(null, {status: entry.status, headers: entry.location ? {location:entry.location, 'set-cookie':`secret=${secret}`} : {}}); };
    const session = createYahooBoundedSession({dispatch});
    try {
      await assert.rejects(session.quoteSummary('RELIANCE.NS'), {code:entry.reason});
      const diagnostics = session.diagnostics();
      assert.deepEqual(diagnostics.redirect, {status:entry.status, destinationHostname:entry.host, pathClassification:entry.path});
      assert.equal(diagnostics.attempts,1); assert.equal(diagnostics.bootstrapAttempts,1); assert.equal(calls,1);
      assert.doesNotMatch(JSON.stringify(diagnostics), new RegExp(secret));
      diagnostics.redirect.pathClassification = 'modified';
      assert.equal(session.diagnostics().redirect.pathClassification,entry.path);
    } finally { session.close(); }
  }
});

test('runner exposes sanitized redirect diagnostics without raw location or headers', () => {
  const program = `import {runYahooVerification} from './live/yahooVerificationRunner.js';
    import {createYahooBoundedSession} from './src/prototypes/yahooFinanceBoundedTransport.js';
    const result = await runYahooVerification(['--symbol=RELIANCE.NS','--operation=both','--authorize-live','--confirm-permitted-access'], {createSession: options => createYahooBoundedSession({...options,dispatch:async()=>new Response(null,{status:302,headers:{location:'https://consent.yahoo.com/collectConsent?session=${secret}','set-cookie':'synthetic=${secret}'}})})});
    console.log(JSON.stringify(result));`;
  const child = spawnSync(process.execPath, ['--input-type=module','-e',program], {cwd:process.cwd(),env:{PATH:process.env.PATH,NODE_OPTIONS:process.env.NODE_OPTIONS,SKIP_LIVE_TESTS:'0'},encoding:'utf8'});
  assert.equal(child.status,0,child.stderr);
  const output = JSON.parse(child.stdout);
  assert.equal(output.operations[0].reason,'DESTINATION_BLOCKED');
  assert.deepEqual(output.diagnostics.redirect,{status:302,destinationHostname:'consent.yahoo.com',pathClassification:'POSSIBLE_CONSENT'});
  assert.equal(output.diagnostics.attempts,1); assert.equal(output.operations.length,1);
  assert.doesNotMatch(child.stdout,new RegExp(secret));
});
