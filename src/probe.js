'use strict';
// Exit-country probe. ip-api's free tier allows about 45 lookups a minute and
// starts answering "Rate limited", which caps how many candidate proxies a
// refresh can even test. Cloudflare's plain-text trace endpoint answers the same
// question with no key and no quota: it returns the IP that reached it plus
// `loc=<country>`, so one request proves both protocol and country.
//
// The trace is HTTPS-only, so the socket from dial() is wrapped in TLS here.
const tls = require('node:tls');
const { dial } = require('./localproxy');

function parseTrace(text) {
  const out = {};
  for (const line of String(text).split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

// Opens `host:443` through `up`, speaks HTTP/1.1 over TLS, returns the body.
function tlsGetVia(up, host, pathname, timeout = 9000) {
  return new Promise((resolve) => {
    let raw = null;
    let secure = null;
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      try { secure && secure.destroy(); } catch {}
      try { raw && raw.destroy(); } catch {}
      resolve(v);
    };
    const timer = setTimeout(() => done(''), timeout);

    dial(up, host, 443)
      .then((sock) => {
        raw = sock;
        sock.setTimeout(timeout, () => done(''));
        secure = tls.connect({ socket: sock, servername: host, ALPNProtocols: ['http/1.1'] });
        secure.setTimeout(timeout, () => done(''));
        secure.once('error', () => done(''));
        secure.once('secureConnect', () => {
          let body = '';
          try {
            secure.write(
              `GET ${pathname} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: curl/8.0\r\nAccept: */*\r\nConnection: close\r\n\r\n`,
            );
          } catch {
            return done('');
          }
          secure.setEncoding('latin1');
          secure.on('data', (c) => {
            body += c;
            if (body.length > 32768) done(body);
          });
          secure.once('end', () => {
            clearTimeout(timer);
            done(body);
          });
        });
      })
      .catch(() => {
        clearTimeout(timer);
        done('');
      });
  });
}

/**
 * Returns { ip, cc, ms } for the exit behind `up`, or null.
 * cc is the two-letter country Cloudflare resolved for that exit.
 */
async function traceExit(up, timeout = 9000) {
  const started = Date.now();
  const body = await tlsGetVia(up, 'www.cloudflare.com', '/cdn-cgi/trace', timeout);
  const i = String(body).indexOf('\r\n\r\n');
  if (i < 0) return null;
  const t = parseTrace(String(body).slice(i + 4));
  if (!t.ip || !t.loc) return null;
  return { ip: t.ip, cc: String(t.loc).toUpperCase(), ms: Date.now() - started };
}

module.exports = { traceExit, tlsGetVia, parseTrace };
