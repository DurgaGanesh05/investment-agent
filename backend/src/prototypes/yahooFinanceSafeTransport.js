/** Guarded transport for the optional supplementary client; no automatic retries. */
import { httpsDispatch, validateUrl, boundedBody } from './yahooFinanceBoundedTransport.js';
import { waitForSignal } from '../utils/requestDeadline.js';
const error = code => Object.assign(new Error(code),{code});
const MAX_ATTEMPTS=12, MAX_REDIRECTS=2, MAX_BYTES=2_000_000;
const guardDestination = value => {
  const url=validateUrl(value);
  if (/consent|captcha|challenge|(?:^|\/)(?:login|signin|authenticate)(?:\/|$)/i.test(url.pathname)) throw error('ACCESS_RESTRICTED');
  return url;
};

/** dispatch is an offline test seam; production uses the checked Node HTTPS dispatcher. */
export const createYahooSafeTransport = ({dispatch = httpsDispatch} = {}) => {
  if (typeof dispatch !== 'function') throw new TypeError('Invalid dispatch');
  let attempts=0, redirectResponses=0, followedRedirects=0;
  const responses=[];
  const fetch = async (input, init={}) => {
    let url=guardDestination(input);
    if (init.method && init.method.toUpperCase()!=='GET') throw error('ACCESS_RESTRICTED');
    const signal=init.signal;
    const headers=new Headers(init.headers);
    // Avoid transparent decompression outside the byte limiter. Unexpected
    // compression is rejected rather than parsed without an expansion limit.
    headers.set('accept-encoding','identity');
    const mode=init.redirect ?? 'follow';
    if (!['manual','follow','error'].includes(mode)) throw error('INVALID_REDIRECT_MODE');
    const visited=new Set([url.href]);let hops=0;
    while(true){
      if(signal?.aborted) throw signal.reason ?? error('CANCELLED');
      if(attempts>=MAX_ATTEMPTS)throw error('ATTEMPT_LIMIT');
      attempts++;
      let response;
      try {response=await waitForSignal(dispatch(url,{headers:Object.fromEntries(headers),signal,redirect:'manual'}),signal);}
      catch(e){if(signal?.aborted)throw signal.reason ?? error('CANCELLED');throw e?.code ? e : error('NETWORK_ERROR');}
      if(!(response instanceof Response))throw error('MALFORMED_RESPONSE');
      const encoding=response.headers.get('content-encoding');
      const rawLength=response.headers.get('content-length');
      const diagnostic={status:response.status,encoding:!encoding?'identity':['identity','gzip','x-gzip','br','deflate','zstd','compress'].includes(encoding.toLowerCase())?encoding.toLowerCase():'OTHER',declaredBytes:rawLength && /^\d{1,9}$/.test(rawLength)?Number(rawLength):null,observedBytes:null};
      responses.push(diagnostic);
      if(encoding && encoding.toLowerCase()!=='identity'){void response.body?.cancel().catch(()=>{});throw error('UNSUPPORTED_ENCODING');}
      if(response.status>=300 && response.status<400 && response.headers.has('location')){
        redirectResponses++;
        let target;
        try {target=guardDestination(new URL(response.headers.get('location'),url));}
        catch(e){void response.body?.cancel().catch(()=>{});throw e;}
        if(mode==='error'){void response.body?.cancel().catch(()=>{});throw error('REDIRECT_BLOCKED');}
        if(mode==='follow'){
          if(hops>=MAX_REDIRECTS || visited.has(target.href)){void response.body?.cancel().catch(()=>{});throw error('REDIRECT_LIMIT');}
          void response.body?.cancel().catch(()=>{});
          if(target.origin!==url.origin){headers.delete('cookie');headers.delete('authorization');}
          url=target;visited.add(url.href);hops++;followedRedirects++;continue;
        }
      }
      diagnostic.observedBytes=0;
      const body=await boundedBody(response,MAX_BYTES,signal,bytes=>{diagnostic.observedBytes=bytes;});
      if(signal?.aborted)throw signal.reason ?? error('CANCELLED');
      return new Response([204,205,304].includes(response.status)?null:body,{status:response.status,headers:response.headers});
    }
  };
  return Object.freeze({fetch,diagnostics:()=>({attempts,redirectResponses,followedRedirects,responses:responses.map(item=>({...item}))})});
};
