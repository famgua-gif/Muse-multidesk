'use strict';
// Can a fresh account actually complete a muse.ai signup through the tunnel?
// Builds the exact chain an account gets (pool -> local SOCKS5 -> TLS) and then
// asks muse what it answers: the app shell, the auth config and the signup gate.
//   node tools/measure-signup.js CA
const path = require('node:path');
const os = require('node:os');
const { ProxyPool } = require('../src/proxypool');
const { createLocalProxy } = require('../src/localproxy');
const { tlsGetVia } = require('../src/probe');

const cc = String(process.argv[2] || 'CA').toUpperCase();
const userData = path.join(process.env.APPDATA || os.homedir(), 'muse-launcher-desktop');

const probes = [
  { host: 'muse.ai', path: '/', label: 'app shell' },
  { host: 'muse.ai', path: '/signup', label: 'signup page' },
  { host: 'muse.ai', path: '/login', label: 'login page' },
  { host: 'api.muse.ai', path: '/v1/auth/config', label: 'auth config' },
  { host: 'hatch-api.muse.ai', path: '/v1/auth/providers', label: 'providers' },
];

function summary(text) {
  const head = String(text || '').split('\r\n\r\n')[0];
  const status = head.split('\r\n')[0] || '(no status line)';
  const loc = head.split('\r\n').find((l) => /^location:/i.test(l));
  const setc = head.split('\r\n').filter((l) => /^set-cookie:/i.test(l)).length;
  return { status, loc: loc || '', cookies: setc, bytes: String(text || '').length };
}

(async () => {
  const pool = new ProxyPool(path.join(userData, 'proxypool.json'), {
    seedFiles: [
      path.join(path.dirname(__dirname), 'proxies.seed.txt'),
      path.join(userData, 'proxies.txt'),
    ],
  });
  pool.load();

  const entries = pool.entries(cc);
  console.log(`[pool] ${cc}: ${entries.length} cached`);

  // Mirror ensureLocal: pick once, dial through the local proxy, keep failing over.
  let tried = 0;
  const rec = await createLocalProxy({
    port: 0,
    resolveUpstream: () => {
      const up = pool.pick(cc);
      if (!up) return { type: 'none', label: `no ${cc} exit` };
      tried++;
      return up;
    },
  });
  console.log(`[local] socks5://127.0.0.1:${rec.port}`);

  const up = { type: 'socks5', host: '127.0.0.1', port: rec.port, label: `local:${rec.port}` };

  for (const p of probes) {
    const t0 = Date.now();
    const raw = await tlsGetVia(up, p.host, p.path, 12000).catch((e) => `ERR ${e.message}`);
    const ms = Date.now() - t0;
    const s = summary(raw);
    console.log(`\n[${p.label}] ${p.host}${p.path}  ${ms}ms`);
    console.log(`  ${s.status}  bytes=${s.bytes}  set-cookie=${s.cookies}`);
    if (s.loc) console.log(`  ${s.loc}`);
    const body = String(raw).slice(String(raw).indexOf('\r\n\r\n') + 4);
    const snippet = body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220);
    if (snippet) console.log(`  body: ${snippet}`);
  }

  console.log(`\n[picks] ${tried} upstream pick(s) during the run`);
  rec.close();
  process.exit(0);
})().catch((e) => {
  console.error('[signup] error', e);
  process.exit(1);
});
