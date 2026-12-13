'use strict';
// List what each muse partition actually holds. The partitions are Electron's
// own cookie jars, so this reads them the way the app does - no decryption
// guesswork, no touching Brave.
//
//   npx electron tools/partition-cookies.js
//   npx electron tools/partition-cookies.js acc_3
const { app, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

app.setPath('userData', path.join(app.getPath('appData'), 'muse-launcher-desktop'));
app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const only = process.argv.slice(2).filter((a) => !a.startsWith('-'))[0];
  const root = path.join(app.getPath('userData'), 'Partitions');
  let names = [];
  try {
    names = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    console.log('no Partitions folder');
    app.exit(1);
    return;
  }
  if (only) names = names.filter((n) => n === only);

  for (const name of names.sort()) {
    const part = `persist:${name}`;
    const ses = session.fromPartition(part);
    let cookies = [];
    try {
      cookies = await ses.cookies.get({});
    } catch (e) {
      console.log(`${name}: unreadable (${e.message})`);
      continue;
    }
    const byDomain = new Map();
    for (const c of cookies) {
      const d = String(c.domain || '').replace(/^\./, '');
      byDomain.set(d, (byDomain.get(d) || 0) + 1);
    }
    const google = [...byDomain.keys()].filter((d) => /(^|\.)google\.com$|googleusercontent|gstatic/.test(d));
    const muse = [...byDomain.keys()].filter((d) => /muse\.ai|elevenlabs\.io/.test(d));
    console.log(`\n${name}: ${cookies.length} cookies / ${byDomain.size} domains`);
    console.log(`  google: ${google.length ? google.map((d) => `${d}(${byDomain.get(d)})`).join(', ') : 'none'}`);
    console.log(`  muse/11l: ${muse.length ? muse.map((d) => `${d}(${byDomain.get(d)})`).join(', ') : 'none'}`);
    const top = [...byDomain].sort((a, b) => b[1] - a[1]).slice(0, 6);
    console.log(`  top: ${top.map(([d, n]) => `${d}(${n})`).join(', ')}`);
    const auth = cookies.filter((c) => /^(SID|HSID|SSID|APISID|SAPISID|__Secure-1PSID|__Secure-3PSID)$/.test(c.name));
    if (auth.length) {
      const when = auth[0].expirationDate ? new Date(auth[0].expirationDate * 1000).toISOString().slice(0, 10) : 'session';
      console.log(`  google auth cookies: ${auth.map((c) => c.name).join(', ')} (exp ${when})`);
    }
  }
  app.exit(0);
});
