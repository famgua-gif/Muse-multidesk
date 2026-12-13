'use strict';
// One-shot harvest. Run: node tools/harvest.js DE CA AU GB
// Verifies real exits and writes them into proxies.seed.txt so the app has a
// known-good starting set instead of an empty file on first launch.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { ProxyPool } = require('../src/proxypool');

const SEED = path.join(__dirname, '..', 'proxies.seed.txt');
const countries = (process.argv.slice(2).map((c) => c.toUpperCase()).filter(Boolean)) || ['DE', 'CA', 'AU', 'GB'];
// HARVEST_VERIFY=60 digs deeper than the app's default budget for a stubborn country.
const VERIFY = Number(process.env.HARVEST_VERIFY) || 0;

(async () => {
  const tmp = path.join(os.tmpdir(), `harvest-${Date.now()}.json`);
  const pool = new ProxyPool(tmp, { seedFiles: [SEED] });

  const found = new Map(); // CC -> [{hp, proto, ms}]
  for (const cc of countries) {
    process.stdout.write(`${cc} ... `);
    const r = await pool.refresh(cc, {
      verify: VERIFY || undefined,
      onProgress: (p) => {
        if (p.phase === 'alive') process.stdout.write(`alive ${p.alive} `);
      },
    });
    const list = (r.entries || []).map((e) => ({ hp: e.hp, proto: e.proto, ms: e.ms }));
    found.set(cc, list);
    console.log(`verified ${list.length} (kept ${r.kept || 0})`);
  }

  const lines = [
    '# Muse Launcher - bundled exit seeds',
    '#',
    '# Format:  <CC> <host:port> [socks5|socks4|http]',
    '# Lines starting with # are ignored. These are checked BEFORE anything',
    '# scraped, and they stay in the pool for as long as they keep answering.',
    '# Free exits rot. If a country goes empty, harvest again or add your own.',
    '#',
    '# Your own file (survives app updates):',
    `#   ${path.join(process.env.APPDATA || '~', 'muse-launcher-desktop', 'proxies.txt')}`,
    `# harvested ${new Date().toISOString()}`,
    '',
  ];

  // Keep old seed lines that still exist, so a re-harvest is additive.
  let old = '';
  try { old = fs.readFileSync(SEED, 'utf8'); } catch {}
  const seen = new Set();
  for (const cc of countries) for (const e of found.get(cc) || []) seen.add(`${cc} ${e.hp}`);

  for (const cc of countries) {
    const list = found.get(cc) || [];
    if (!list.length) continue;
    lines.push(`# --- ${cc} ---`);
    for (const e of list) lines.push(`${cc} ${e.hp} ${e.proto}   # ${e.ms}ms`);
    lines.push('');
  }

  let reused = 0;
  for (const line of old.split(/[\r\n]+/)) {
    const t = line.replace(/#.*$/, '').trim();
    if (!t) continue;
    const [cc, hp] = t.split(/\s+/);
    if (!cc || !hp || seen.has(`${cc} ${hp}`)) continue;
    lines.push(`${cc} ${hp} ${(t.split(/\s+/)[2] || '')}`.trim());
    reused++;
  }
  if (reused) lines.splice(7, 0, `# carried over from previous harvest: ${reused}`);

  fs.writeFileSync(SEED, lines.filter((l) => l !== undefined).join('\n') + '\n');
  const total = countries.reduce((n, cc) => n + (found.get(cc) || []).length, 0);
  console.log(`\nwrote ${total} new seed line(s) -> ${SEED}`);
  try { fs.unlinkSync(tmp); } catch {}
  process.exit(0);
})();
