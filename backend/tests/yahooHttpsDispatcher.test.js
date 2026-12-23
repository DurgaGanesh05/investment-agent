import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import dns from 'node:dns';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createYahooBoundedSession } from '../src/prototypes/yahooFinanceBoundedTransport.js';

const tick = () => new Promise(resolve => setTimeout(resolve, 15));
const syntheticResponse = (status, rawHeaders = [], read = function () { this.push(null); }) => {
  const stream = new Readable({ read }); stream.statusCode = status; stream.rawHeaders = rawHeaders;
  return stream;
};
const withResponse = async (make, run) => {
  const original = https.request; let requestOptions; let response; let count = 0;
  https.request = (_url, options, callback) => {
    requestOptions = options; count++;
    const request = new EventEmitter();
    request.end = () => setImmediate(() => { response = make(); callback(response); });
    return request;
  };
  const session = createYahooBoundedSession({ operationTimeoutMs: 200 });
  try { return await run({session, getResponse: () => response, getOptions: () => requestOptions, count: () => count}); }
  finally { session.close(); https.request = original; }
};

test('native HTTPS adapter handles bodyless responses without uncaught exceptions', async () => {
  for (const [status, reason] of [[204,'MALFORMED_RESPONSE'],[205,'MALFORMED_RESPONSE'],[304,'REDIRECT_BLOCKED']]) {
    await withResponse(() => syntheticResponse(status), async ({session,getResponse,count}) => {
      await assert.rejects(session.quoteSummary('RELIANCE.NS'), {code:reason});
      await tick(); assert.equal(getResponse().readableEnded,true); assert.equal(count(),1);
    });
  }
});

test('native HTTPS adapter catches invalid response construction and destroys the source', async () => {
  for (const make of [() => syntheticResponse(200,['invalid\nheader','x']), () => syntheticResponse(101)]) {
    await withResponse(make, async ({session,getResponse,count}) => {
      await assert.rejects(session.quoteSummary('RELIANCE.NS'), {code:'NETWORK_ERROR'});
      assert.equal(getResponse().destroyed,true); assert.equal(count(),1);
    });
  }
});

test('native HTTPS response stream errors and cancelled body reads clean up', async () => {
  await withResponse(() => syntheticResponse(204,[],function () { this.destroy(new Error('synthetic bodyless failure')); }), async ({session,getResponse}) => {
    await assert.rejects(session.quoteSummary('RELIANCE.NS'), {code:'MALFORMED_RESPONSE'}); await tick(); assert.equal(getResponse().destroyed,true);
  });
  await withResponse(() => syntheticResponse(200,[],function () { this.destroy(new Error('synthetic stream failure')); }), async ({session,getResponse}) => {
    await assert.rejects(session.quoteSummary('RELIANCE.NS'), {code:'MALFORMED_RESPONSE'}); await tick(); assert.equal(getResponse().destroyed,true);
  });
  await withResponse(() => syntheticResponse(200,[],function () {}), async ({session,getResponse}) => {
    const controller = new AbortController(); const pending = session.quoteSummary('RELIANCE.NS',{signal:controller.signal});
    await tick(); controller.abort(); await assert.rejects(pending,{code:'CANCELLED'}); await tick(); assert.equal(getResponse().destroyed,true);
  });
});

test('connection lookup supplies only checked public DNS answers', async () => {
  await withResponse(() => syntheticResponse(503), async ({session,getOptions}) => {
    await assert.rejects(session.quoteSummary('RELIANCE.NS'),{code:'UPSTREAM_ERROR'});
    const lookup = getOptions().lookup; const original = dns.lookup;
    try {
      const run = (answers, all) => new Promise(resolve => {
        dns.lookup = (hostname, options, cb) => { assert.equal(hostname,'finance.yahoo.com'); assert.equal(options.all,true); cb(null,answers); };
        lookup('finance.yahoo.com',{all},(error,address,family) => resolve({error,address,family}));
      });
      const publicAnswers = [{address:'8.8.8.8',family:4},{address:'2606:4700:4700::1111',family:6}];
      assert.deepEqual(await run(publicAnswers,false),{error:null,address:'8.8.8.8',family:4});
      assert.deepEqual(await run(publicAnswers,true),{error:null,address:publicAnswers,family:undefined});
      for (const bad of [[],[{address:'127.0.0.1',family:4}],[publicAnswers[0],{address:'10.0.0.4',family:4}]]) {
        const result = await run(bad,true); assert.equal(result.error.code,'DESTINATION_BLOCKED'); assert.equal(result.address,undefined);
      }
    } finally { dns.lookup = original; }
  });
});

test('unauthorized runner import loads neither dotenv nor application configuration', () => {
  const runner = pathToFileURL(resolve('live/yahooVerificationRunner.js')).href;
  const script = `import {registerHooks} from 'node:module'; import net from 'node:net'; import fs from 'node:fs';
  net.Socket.prototype.connect = () => { throw Error('socket blocked'); }; globalThis.fetch = () => { throw Error('fetch blocked'); };
  for (const key of ['readFileSync','readFile','openSync','open']) { const original = fs[key]; fs[key] = function(path,...args) { if (typeof path === 'string' && /(^|\\/)\\.env(?:\\.|$)/.test(path)) throw Error('env file access'); return original.call(this,path,...args); }; }
  registerHooks({resolve(specifier,context,next) { const result = next(specifier,context); if (/node_modules\\/dotenv\\/|\\/src\\/config\\//.test(result.url)) throw Error('configuration loaded'); return result; }});
  const runner = await import(${JSON.stringify(runner)}); try { await runner.runYahooVerification(['--symbol=RELIANCE.NS']); throw Error('not blocked'); } catch (error) { if(error.message !== 'LIVE_AUTHORIZATION_REQUIRED') throw error; }`;
  const child = spawnSync(process.execPath,['--input-type=module','-e',script],{cwd:tmpdir(),env:{PATH:process.env.PATH},encoding:'utf8'});
  assert.equal(child.status,0,child.stderr); assert.equal(child.stdout,'');
});
