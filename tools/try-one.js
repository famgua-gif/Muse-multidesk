'use strict';
// Walk one country's configs one at a time and print exactly what each try did.
// This is the diagnostic for "country X holds 80 configs but nothing verifies":
// it separates a failed selector switch from a tunnel that opened but egressed
// from the wrong country from a tunnel that never opened at all.
// Usage: node tools/try-one.js NL [count]
const path = require('node:path');
const os = require('node:os');
const { CoreHub } = require('../src/subhub');
const { traceExit } = require('../src/probe');

const cc = String(process.argv[2] || 'NL').toUpperCase();
const n = Math.max(1, Number(process.argv[3] || 8));

(async () => {
  const hub = new CoreHub({
    corePath: path.join(__dirname, 'singbox', 'sing-box.exe'),
    cacheFile: path.join(os.tmpdir(), 'muse-sub-cache.txt'),
    dataDir: path.join(os.tmpdir(), 'muse-core'),
    limitPerCC: 80,
    log: (m) => console.log('[hub]', m),
  });
  await hub.load();

  const core = hub.core(cc);
  if (!core) {
    console.log(`[try] no core for ${cc} (${hub.count(cc)} configs)`);
    process.exit(1);
  }
  if (!(await core.start())) {
    console.log(`[try] core ${cc} did not start`);
    process.exit(1);
  }

  const tags = core.tags.slice(0, n);
  for (const tag of tags) {
    const picked = await core.select(tag);
    if (!picked) {
      console.log(`[try] ${tag}: selector refused`);
      continue;
    }
    const started = Date.now();
    const r = await traceExit(core.up, 9000);
    const ms = Date.now() - started;
    if (!r) {
      console.log(`[try] ${tag}: no answer (${ms}ms)`);
      continue;
    }
    const verdict = r.cc === cc ? 'OK' : `MISMATCH ${r.cc}`;
    console.log(`[try] ${tag}: ${r.ip} ${verdict} (${ms}ms)`);
    if (r.cc === cc) break;
  }

  hub.stopAll();
  process.exit(0);
})().catch((e) => {
  console.error('[try] error', e);
  process.exit(1);
});
