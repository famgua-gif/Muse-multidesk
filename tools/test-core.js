'use strict';
// Smoke test: subscription -> per-country sing-box -> verified exit.
// Usage: node tools/test-core.js DE NL SE AU CH JP
const path = require('node:path');
const os = require('node:os');
const { CoreHub } = require('../src/subhub');

const want = process.argv.slice(2).map((s) => s.toUpperCase());
const cc = want.length ? want : ['DE', 'NL', 'US', 'GB', 'SE', 'AU', 'CH', 'JP'];
const TRIES = Number(process.env.TRIES || 8);

(async () => {
  const hub = new CoreHub({
    corePath: path.join(__dirname, 'singbox', 'sing-box.exe'),
    cacheFile: path.join(os.tmpdir(), 'muse-sub-cache.txt'),
    dataDir: path.join(os.tmpdir(), 'muse-core'),
    limitPerCC: 80,
    log: (m) => console.log(`[hub] ${m}`),
  });

  const t0 = Date.now();
  const loaded = await hub.load();
  console.log(`[test] parsed in ${Date.now() - t0}ms, ${loaded.stats.kept} kept, ${loaded.countries.length} countries`);

  let good = 0;
  const t1 = Date.now();
  const results = await Promise.all(
    cc.map(async (c) => {
      const n = hub.count(c);
      if (!n) return { c, note: 'no configs' };
      const t = Date.now();
      const r = await hub.verify(c, { tries: TRIES, timeout: 7000 });
      return { c, n, ms: Date.now() - t, r };
    }),
  );
  for (const { c, n, note, r, ms } of results) {
    if (note) { console.log(`[test] ${c}: ${note}`); continue; }
    if (r) {
      good += 1;
      console.log(`[test] ${c}: OK ${r.ip} via ${r.tag} (${r.ms}ms probe, ${ms}ms total, ${n} candidates)`);
    } else {
      console.log(`[test] ${c}: none of ${TRIES} answered from ${c} (${n} candidates, ${ms}ms)`);
    }
  }
  console.log(`[test] ${good}/${cc.length} countries verified in ${Date.now() - t1}ms`);
  console.log(`[test] status ${JSON.stringify(hub.status().cores.map((x) => ({ cc: x.cc, up: x.running, n: x.configs, v: x.verified && x.verified.ip })))}`);
  hub.stopAll();
  process.exit(good ? 0 : 1);
})().catch((e) => { console.error('[test] error', e); process.exit(1); });
