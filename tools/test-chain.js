'use strict';
// End-to-end chain test: the exact path an account takes.
//   sing-box country core  ->  local SOCKS5 (createLocalProxy)  ->  TLS trace
// If this prints a real IP whose country matches, the launcher path is sound.
// Usage: node tools/test-chain.js DE
const path = require('node:path');
const os = require('node:os');
const { CoreHub } = require('../src/subhub');
const { createLocalProxy } = require('../src/localproxy');
const { traceExit } = require('../src/probe');

const cc = String(process.argv[2] || 'DE').toUpperCase();

(async () => {
  const hub = new CoreHub({
    corePath: path.join(__dirname, 'singbox', 'sing-box.exe'),
    cacheFile: path.join(os.tmpdir(), 'muse-sub-cache.txt'),
    dataDir: path.join(os.tmpdir(), 'muse-core'),
    limitPerCC: 80,
    log: (m) => console.log('[hub]', m),
  });

  await hub.load();
  console.log(`[chain] configs for ${cc}: ${hub.count(cc)}`);
  if (!hub.count(cc)) { console.log('[chain] FAIL nothing to try'); process.exit(1); }

  const hit = await hub.verify(cc, { tries: 10, timeout: 8000, deadline: Date.now() + 30000 });
  if (!hit) { console.log(`[chain] FAIL no ${cc} exit`); hub.stopAll(); process.exit(1); }
  console.log(`[chain] core verified ${hit.ip} via ${hit.tag} (${hit.ms}ms)`);

  // Same shape main.js builds: descriptor from the country core, resolved per
  // connection. A failed resolve must not fall through to the real address.
  let dropped = 0;
  const rec = await createLocalProxy({
    port: 0,
    resolveUpstream: () => {
      const c = hub.core(cc);
      if (c && c.running) return c.up;
      dropped += 1;
      return { type: 'none', label: `core ${cc} down` };
    },
  });

  const viaLocal = await traceExit({ type: 'socks5', host: '127.0.0.1', port: rec.port, user: '', pass: '', label: 'local' }, 12000);
  console.log(`[chain] through local proxy: ${JSON.stringify(viaLocal)} dropped=${dropped}`);

  await rec.close();
  hub.stopAll();

  if (!viaLocal) { console.log('[chain] FAIL local proxy carried nothing'); process.exit(1); }
  if (viaLocal.cc !== cc) { console.log(`[chain] FAIL exit country ${viaLocal.cc} != ${cc}`); process.exit(1); }
  console.log(`[chain] OK ${cc} ${viaLocal.ip} end to end`);
  process.exit(0);
})().catch((e) => { console.error('[chain] error', e); process.exit(1); });
