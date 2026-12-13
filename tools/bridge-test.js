'use strict';
// Exercises the sign-in bridge without a real sign-in: launch the installed
// browser on a throwaway profile, confirm DevTools answers, confirm the cookie
// jar round-trips, then close it. A failure here means the bridge would have
// failed in the app too.
//
//   npx electron tools/bridge-test.js
const { app } = require('electron');
const os = require('node:os');
const path = require('node:path');
const fsp = require('node:fs/promises');

const bridge = require('../src/loginbridge');

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  let code = 1;
  let handle = null;
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'muse-bridge-'));
  try {
    handle = await bridge.open({
      profileDir: dir,
      url: 'about:blank',
      cookies: [
        // __Host- shape is the one that used to be rejected outright.
        { name: '__Host-test', value: 'v1', domain: '.muse.ai', path: '/', secure: true, sameSite: 'no_restriction' },
        { name: 'plain', value: 'v2', domain: '.muse.ai', path: '/', secure: true, httpOnly: true },
      ],
    });
    const snap = await handle.snapshot();
    const names = snap.cookies.map((c) => c.name);
    console.log('browser     :', handle.browserName);
    console.log('closed?     :', handle.isClosed());
    console.log('cookies     :', names.join(',') || '(none)');
    const ok = handle.browserName === 'Brave' || !!handle.browserName;
    const sawHost = names.includes('__Host-test');
    console.log('injected    :', sawHost ? '__Host-test landed' : 'NOT landed');
    code = ok && sawHost ? 0 : 1;
  } catch (e) {
    console.log('error       :', e && e.message);
  } finally {
    if (handle) {
      handle.close();
      await new Promise((r) => setTimeout(r, 800));
      console.log('closed after:', handle.isClosed());
    }
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  console.log(code === 0 ? 'RESULT: bridge works' : 'RESULT: bridge broken');
  app.exit(code);
});
