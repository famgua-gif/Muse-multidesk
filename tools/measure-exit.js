'use strict';
// What does the launcher actually have for one country right now?
// Reads the *live* files under userData, not a fresh scrape, so the answer
// matches what accounts:activate would see on the next click.
//   node tools/measure-exit.js CA
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { ProxyPool } = require('../src/proxypool');
const { traceExit } = require('../src/probe');

const cc = String(process.argv[2] || 'CA').toUpperCase();
const userData = path.join(process.env.APPDATA || os.homedir(), 'muse-launcher-desktop');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

(async () => {
  const accs = readJson(path.join(userData, 'accounts.json'));
  console.log('[accounts]');
  for (const a of (accs && accs.accounts) || []) {
    console.log(`  id=${a.id} name=${JSON.stringify(a.name)} region=${a.region || '(missing -> direct)'} strict=${a.strict !== false}`);
  }

  const pool = new ProxyPool(path.join(userData, 'proxypool.json'), {
    seedFiles: [
      path.join(path.dirname(__dirname), 'proxies.seed.txt'),
      path.join(userData, 'proxies.txt'),
    ],
  });
  pool.load();

  const entries = pool.entries(cc);
  console.log(`\n[pool] ${cc}: ${entries.length} cached, fresh=${pool.fresh(cc)}`);
  for (const e of entries) {
    console.log(`  ${e.proto}://${e.hp}  cachedMs=${e.ms}  exitIp=${e.ip}`);
  }
  console.log(`[pool] ${cc} pick() -> ${JSON.stringify(pool.pick(cc))}`);

  console.log(`\n[probe] live check of each cached ${cc} entry (that is what the tunnel gets)`);
  let live = 0;
  await Promise.all(
    entries.map(async (e) => {
      const up = {
        type: e.proto,
        host: e.hp.split(':')[0],
        port: Number(e.hp.split(':')[1]),
        label: e.hp,
      };
      const t0 = Date.now();
      const r = await traceExit(up, 9000).catch(() => null);
      const ms = Date.now() - t0;
      if (r && r.cc === cc) {
        live++;
        console.log(`  OK   ${e.hp}  ${r.ip}  cc=${r.cc}  ${ms}ms`);
      } else if (r) {
        console.log(`  WRONG ${e.hp}  cc=${r.cc} (want ${cc})  ${ms}ms`);
      } else {
        console.log(`  DEAD ${e.hp}  no answer  ${ms}ms`);
      }
    })
  );

  console.log(`\n[verdict] ${cc}: ${live}/${entries.length} cached entries carry a real ${cc} exit`);

  const subs = fs.existsSync(path.join(userData, 'subs.txt'));
  console.log(`[core] subs cache present=${subs}`);
  process.exit(0);
})().catch((e) => {
  console.error('[measure] error', e);
  process.exit(1);
});
