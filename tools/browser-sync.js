'use strict';
// CLI: inspect installed browser profiles and pull a session snapshot.
//   node tools/browser-sync.js                 -> list what is available
//   node tools/browser-sync.js brave Default   -> harvest into session-snapshot.json
const fs = require('fs');
const path = require('path');
const { detectBrowsers, harvest } = require('../src/browsersync');

const outFile = () =>
  process.env.MUSE_SNAPSHOT_OUT ||
  path.join(process.env.APPDATA || path.join(require('os').homedir(), 'AppData', 'Roaming'), 'muse-launcher-desktop', 'session-snapshot.json');

async function main() {
  const [browserId, profile] = process.argv.slice(2);
  const found = detectBrowsers();
  if (!found.length) {
    console.log('no Chromium browser with a profile found');
    return;
  }
  console.log('browsers:');
  for (const b of found) {
    console.log(`  ${b.id} (${b.name}) ${b.exe}`);
    for (const p of b.profiles) console.log(`    ${p.profile}  cookies=${p.cookiesBytes}`);
  }
  if (!browserId) return;

  console.log(`\nharvesting ${browserId}/${profile || '(largest profile)'} ...`);
  const t0 = Date.now();
  const snap = await harvest({ browserId, profile });
  const file = outFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(snap, null, 2));
  const hosts = new Map();
  for (const c of snap.cookies) hosts.set(c.domain, (hosts.get(c.domain) || 0) + 1);
  console.log(`ok ${Date.now() - t0}ms -> ${file}`);
  console.log('cookies:', snap.cookies.length, 'storage origins:', Object.keys(snap.storage));
  for (const [h, n] of [...hosts].sort((a, b) => b[1] - a[1])) console.log('  ', String(n).padStart(4), h);
  console.log('ua:', snap.userAgent);
}

main().catch((e) => {
  if (e.code === 'LOCKED') {
    console.error(`LOCKED: ${e.file} is open. close the browser and run again.`);
  } else {
    console.error(e.code || 'ERR', e.message);
  }
  process.exit(1);
});
