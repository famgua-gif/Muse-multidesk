'use strict';
// Real proof: harvest a browser, then push the cookies into a throwaway Electron
// partition and read them back. A fake session would only prove my own code;
// this proves Chromium accepts the shapes `toElectronCookie` builds.
//
//   npx electron tools/e2e-sync.js brave Default
const { app, session } = require('electron');
const { harvest } = require('../src/browsersync');
const sync = require('../src/sessionimport');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const [browserId, profile] = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  let bad = 0;
  try {
    const snap = await harvest({ browserId: browserId || 'brave', profile: profile || 'Default', domains: null, origins: [] });
    console.log(`harvested ${snap.cookies.length} cookies from ${snap.browser}/${snap.profile}`);

    const part = `persist:synctest_${Date.now()}`;
    const ses = session.fromPartition(part);
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-sync-'));
    const report = await sync.apply(scratch, 1, ses, snap);
    console.log(`set=${report.cookies.set} rejected=${report.cookies.failed} storage=${report.storage.origins.length}`);
    if (report.cookies.errors.length) console.log('first errors:', JSON.stringify(report.cookies.errors.slice(0, 3)));

    const back = await ses.cookies.get({});
    console.log(`read back ${back.length} cookies from the partition`);
    // Converted cookies may have no domain (the __Host- reshape drops it), so
    // derive the host from the url when domain is absent.
    const hostOf = (c) => {
      if (c.domain) return String(c.domain).replace(/^\./, '').toLowerCase();
      try {
        return new URL(c.url).hostname.toLowerCase();
      } catch {
        return '';
      }
    };
    const wanted = new Set(snap.cookies.map((c) => `${c.name}|${hostOf(c)}`));
    let found = 0;
    for (const c of back) if (wanted.has(`${c.name}|${hostOf(c)}`)) found++;
    console.log(`matched ${found}/${back.length} landed`);
    if (found !== back.length) {
      const missing = back.filter((c) => !wanted.has(`${c.name}|${hostOf(c)}`));
      console.log('unmatched sample:', JSON.stringify(missing.slice(0, 3).map((c) => `${c.name}|${c.domain}`)));
      bad = 1;
    }
    await ses.clearStorageData();
    fs.rmSync(scratch, { recursive: true, force: true });
  } catch (e) {
    console.log('ERROR', e.code || '', e.message);
    bad = 1;
  }
  app.exit(bad);
});
