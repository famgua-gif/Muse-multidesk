'use strict';
// Live probe for the sign-in bridge.
//
// Opens Brave on a throwaway profile, pushes an account's real cookie jar into
// it the same way the app does, lands on the provider page, then reports what
// actually made it into the profile and where the page ended up.
//
//   npx electron tools/bridge-probe.js [accountId] [seconds]
//
// Closes itself. Nothing is written back into the app.
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

app.disableHardwareAcceleration();

const userData = path.join(app.getPath('appData'), 'muse-launcher-desktop');
const accId = Number(process.argv.find((a) => /^\d+$/.test(a)) || 1);
const seconds = Number(process.argv.find((a) => /^--wait=\d+$/.test(a))?.split('=')[1] || 25);

const log = (...a) => console.log('[probe]', ...a);

app.whenReady().then(async () => {
  const bridge = require('../src/loginbridge');
  const authcookies = require('../src/authcookies');
  const { detectBrowsers } = require('../src/browsersync');

  const sumFile = path.join(userData, 'synced', `acc_${accId}.json`);
  if (!fs.existsSync(sumFile)) {
    log(`no synced jar at ${sumFile}; run Sinkron dari browser first`);
    app.exit(2);
    return;
  }
  const jar = JSON.parse(fs.readFileSync(sumFile, 'utf8'));
  const cookies = jar.cookies || [];
  log(`jar acc_${accId}: ${cookies.length} cookies, session=${authcookies.namesOf(cookies).join(',') || 'NONE'}`);

  const found = detectBrowsers();
  log(`browsers: ${found.map((b) => `${b.id}(${b.name})`).join(', ') || 'none'}`);
  if (!found.length) {
    app.exit(3);
    return;
  }

  const profileDir = path.join(userData, 'bridge', found[0].id, `probe_acc_${accId}`);
  fs.rmSync(profileDir, { recursive: true, force: true });

  const seedProfile = found[0].profiles && found[0].profiles[0] ? found[0].profiles[0].profile : null;
  log(`seed profile: ${seedProfile || 'none'}`);

  let bridgeRef = null;
  try {
    bridgeRef = await bridge.open({
      browserId: found[0].id,
      profileDir,
      url: 'https://elevenlabs.io/app',
      cookies,
      seed: seedProfile ? { userData: found[0].userData, profile: seedProfile } : null,
    });
  } catch (e) {
    log(`open failed: ${e.message}`);
    app.exit(4);
    return;
  }

  log(`injected ${bridgeRef.injected} of ${bridgeRef.requested} cookies actually landed (seeded=${bridgeRef.seeded})`);
  if (!bridgeRef.injected) log('*** NOTHING LANDED - this is the bug');

  const step = Math.max(2, Math.round(seconds / 5));
  let n = 0;
  const timer = setInterval(async () => {
    n++;
    const where = await bridgeRef.url().catch(() => '');
    let snap = { cookies: [] };
    try {
      snap = await bridgeRef.snapshot();
    } catch {}
    const names = authcookies.namesOf(snap.cookies);
    log(
      `t+${n * step}s url=${String(where).slice(0, 110)} jar=${snap.cookies.length} session=${names.join(',') || 'none'}`
    );
    if (bridgeRef.isClosed() || n * step >= seconds) {
      clearInterval(timer);
      log(`final: injected=${bridgeRef.injected} url=${String(where).slice(0, 160)}`);
      try {
        bridgeRef.close();
      } catch {}
      app.exit(0);
    }
  }, step * 1000);
});
