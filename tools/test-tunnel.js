'use strict';
// Same verdict applyProxy now makes before it hands a port to Chromium:
//   pool pick -> local SOCKS5 -> real TLS trace -> country match?
// Fails over to the next candidate and prunes the ones that cannot carry a
// connection, so this run leaves the live pool.json cleaner than it found it.
//   node tools/test-tunnel.js CA
const path = require('node:path');
const os = require('node:os');
const { ProxyPool } = require('../src/proxypool');
const { createLocalProxy } = require('../src/localproxy');
const { traceExit } = require('../src/probe');

const cc = String(process.argv[2] || 'CA').toUpperCase();
const userData = path.join(process.env.APPDATA || os.homedir(), 'muse-launcher-desktop');

(async () => {
  const pool = new ProxyPool(path.join(userData, 'proxypool.json'), {
    seedFiles: [
      path.join(path.dirname(__dirname), 'proxies.seed.txt'),
      path.join(userData, 'proxies.txt'),
    ],
  });
  pool.load();
  const start = pool.entries(cc).length;
  console.log(`[pool] ${cc}: ${start} cached`);

  for (let attempt = 1; attempt <= 4; attempt++) {
    const up = pool.pick(cc);
    if (!up) {
      console.log(`[attempt ${attempt}] nothing left to try`);
      break;
    }
    const rec = await createLocalProxy({ port: 0, resolveUpstream: () => up });
    const local = { type: 'socks5', host: '127.0.0.1', port: rec.port, label: `local:${rec.port}` };
    const t0 = Date.now();
    const r = await traceExit(local, 7000).catch(() => null);
    const ms = Date.now() - t0;
    await rec.close();
    if (r && String(r.cc).toUpperCase() === cc) {
      console.log(`[attempt ${attempt}] OK  ${up.label}  exit=${r.ip}  ${ms}ms  -> applyProxy would use this`);
      process.exit(0);
    }
    pool.markDead(cc, `${up.host}:${up.port}`);
    console.log(`[attempt ${attempt}] DEAD ${up.label}  ${ms}ms  pruned, ${pool.entries(cc).length} left`);
  }

  console.log(`[verdict] ${cc}: no usable exit (${start} -> ${pool.entries(cc).length} after pruning)`);
  process.exit(1);
})().catch((e) => {
  console.error('[tunnel] error', e);
  process.exit(1);
});
