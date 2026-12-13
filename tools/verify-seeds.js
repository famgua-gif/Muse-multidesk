'use strict';
// Checks every bundled seed line for real, through the proxy itself.
//   node tools/verify-seeds.js            report only
//   node tools/verify-seeds.js --prune    drop lines that no longer answer
const fs = require('node:fs');
const path = require('node:path');
const { traceExit } = require('../src/probe');

const SEED = path.join(__dirname, '..', 'proxies.seed.txt');
const PRUNE = process.argv.includes('--prune');

function parse(text) {
  const out = [];
  for (const raw of String(text).split(/[\r\n]+/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const [cc, hp, proto] = line.split(/\s+/);
    if (!/^[A-Z]{2}$/.test(cc || '') || !/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(hp || '')) continue;
    out.push({ cc, hp, proto: /^(socks5|socks4|http)$/i.test(proto || '') ? proto.toLowerCase() : 'socks5', raw });
  }
  return out;
}

async function mapLimit(list, limit, fn) {
  let i = 0;
  await Promise.all(
    new Array(Math.min(limit, list.length)).fill(0).map(async () => {
      for (;;) {
        const idx = i++;
        if (idx >= list.length) return;
        await fn(list[idx], idx);
      }
    }),
  );
}

(async () => {
  const seeds = parse(fs.readFileSync(SEED, 'utf8'));
  const result = new Map(); // hp -> { ok, cc, ms, ip }
  await mapLimit(seeds, 8, async (s) => {
    const [host, port] = s.hp.split(':');
    const t = await traceExit({ type: s.proto, host, port: Number(port), label: s.proto + '://' + s.hp }, 8000);
    result.set(s.hp, { ok: !!t, cc: t ? t.cc : '', ms: t ? t.ms : 0, ip: t ? t.ip : '' });
  });

  const perCc = {};
  let alive = 0;
  for (const s of seeds) {
    const r = result.get(s.hp);
    perCc[s.cc] = perCc[s.cc] || { total: 0, alive: 0 };
    perCc[s.cc].total++;
    if (r && r.ok) {
      perCc[s.cc].alive++;
      alive++;
      const tag = r.cc === s.cc ? 'OK ' : 'MISMATCH->' + r.cc;
      console.log(`${s.cc} ${s.hp.padEnd(21)} ${s.proto.padEnd(6)} ${String(r.ms).padStart(5)}ms  ${tag}  ${r.ip}`);
    }
  }

  console.log(`\n${alive}/${seeds.length} seed line(s) answering right now`);
  for (const [cc, v] of Object.entries(perCc).sort()) {
    console.log(`  ${cc}  ${v.alive}/${v.total} alive`);
  }

  if (PRUNE) {
    const keep = new Set(seeds.filter((s) => result.get(s.hp) && result.get(s.hp).ok).map((s) => s.hp));
    const lines = fs.readFileSync(SEED, 'utf8').split(/[\r\n]+/);
    const out = [];
    for (const line of lines) {
      const t = line.replace(/#.*$/, '').trim();
      if (!t) { out.push(line); continue; }
      const hp = t.split(/\s+/)[1];
      if (keep.has(hp)) out.push(line);
    }
    fs.writeFileSync(SEED, out.join('\n').replace(/\n{3,}/g, '\n\n') + '\n');
    console.log(`pruned -> kept ${keep.size} line(s)`);
  }
  process.exit(0);
})();
