'use strict';
// What does muse.ai answer to a browser arriving from a verified exit?
// Starts the exact country core the launcher uses, waits for a verified exit,
// then reads the pages a fresh account would land on.
//   node tools/measure-muse.js US
const path = require('node:path');
const os = require('node:os');
const { CoreHub } = require('../src/subhub');
const { tlsGetVia } = require('../src/probe');

const cc = String(process.argv[2] || 'US').toUpperCase();

const probes = [
  { host: 'muse.ai', path: '/', label: 'shell' },
  { host: 'muse.ai', path: '/signup', label: 'signup' },
  { host: 'muse.ai', path: '/login', label: 'login' },
  { host: 'muse.ai', path: '/auth/login', label: 'auth/login' },
  { host: 'muse.ai', path: '/api/auth/session', label: 'session' },
  { host: 'www.muse.ai', path: '/', label: 'www shell' },
];

function head(raw) {
  const text = String(raw || '');
  const i = text.indexOf('\r\n\r\n');
  const h = i < 0 ? text : text.slice(0, i);
  const body = i < 0 ? '' : text.slice(i + 4);
  const status = h.split('\r\n')[0] || '(no status)';
  const loc = h.split('\r\n').find((l) => /^location:/i.test(l)) || '';
  return { status, loc, body: body.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() };
}

(async () => {
  const hub = new CoreHub({
    corePath: path.join(__dirname, 'singbox', 'sing-box.exe'),
    cacheFile: path.join(process.env.APPDATA || os.homedir(), 'muse-launcher-desktop', 'subs.txt'),
    dataDir: path.join(os.tmpdir(), 'muse-measure'),
    limitPerCC: 80,
    log: (m) => console.log('[hub]', m),
  });
  await hub.load();
  console.log(`[core] ${cc}: ${hub.count(cc)} configs`);

  const hit = await hub.verify(cc, { tries: 10, timeout: 6000, deadline: Date.now() + 30000 });
  if (!hit) {
    console.log(`[core] ${cc}: no verified exit, cannot read muse from ${cc}`);
    await hub.stopAll();
    process.exit(1);
  }
  console.log(`[core] ${cc} verified ${hit.ip}`);

  const c = hub.core(cc);
  const up = c.up;

  for (const p of probes) {
    const t0 = Date.now();
    const raw = await tlsGetVia(up, p.host, p.path, 12000).catch(() => '');
    const h = head(raw);
    console.log(`\n[${p.label}] ${p.host}${p.path}  ${Date.now() - t0}ms`);
    console.log(`  ${h.status}`);
    if (h.loc) console.log(`  ${h.loc}`);
    if (h.body) console.log(`  ${h.body.slice(0, 240)}`);
  }

  await hub.stopAll();
  process.exit(0);
})().catch((e) => {
  console.error('[muse] error', e);
  process.exit(1);
});
