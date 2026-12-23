// Opt-in preload for offline test commands; never imported by production.
const dotenv = require('../node_modules/dotenv');
dotenv.config = () => ({ parsed: {} });

const net = require('node:net');
const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  let first = args[0];
  let host;
  let port;
  if (Array.isArray(first)) {
    if (args.length !== 1 || first.length !== 2 ||
        (first[1] !== null && typeof first[1] !== 'function')) {
      throw new Error('Offline test guard blocked ambiguous connection arguments');
    }
    first = first[0];
  }
  if (first && typeof first === 'object' && !Array.isArray(first)) {
    if (args.length > 2 || (args.length === 2 && typeof args[1] !== 'function') ||
        first.path != null || first.fd != null || first.lookup != null ||
        (first.host != null && first.hostname != null && first.host !== first.hostname)) {
      throw new Error('Offline test guard blocked ambiguous connection arguments');
    }
    port = first.port;
    host = first.host ?? first.hostname ?? 'localhost';
  } else if (typeof first === 'number') {
    if (args.length > 3 || (args.length === 3 && typeof args[2] !== 'function') ||
        (args.length >= 2 && typeof args[1] !== 'string' && typeof args[1] !== 'function')) {
      throw new Error('Offline test guard blocked ambiguous connection arguments');
    }
    port = first;
    host = typeof args[1] === 'string' ? args[1] : 'localhost';
  } else {
    throw new Error('Offline test guard blocked ambiguous connection arguments');
  }
  if (!((typeof port === 'number' && Number.isInteger(port)) ||
        (typeof port === 'string' && /^\d+$/.test(port))) ||
      Number(port) < 0 || Number(port) > 65535 ||
      !['localhost', '127.0.0.1', '::1'].includes(host)) {
    throw new Error('Offline test guard blocked a non-loopback connection');
  }
  return originalConnect.apply(this, args);
};

const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('Offline test guard blocked an external fetch');
  }
  return originalFetch(input, init);
};
