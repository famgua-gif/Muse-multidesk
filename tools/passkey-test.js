'use strict';
// Proves popup-preload.js actually intercepts WebAuthn in the page's own world.
//
// The native "insert your security key" dialog cannot be asserted from a script,
// so this checks the layer just above it: the capability probes must report
// false and a public-key request must be rejected before Chromium ever hands it
// to Windows. If the preload were running in the isolated world instead, the
// page would still see the untouched API and this would print "resolved".
//
//   npx electron tools/passkey-test.js
const { app, BrowserWindow, ipcMain } = require('electron');
const http = require('node:http');
const path = require('node:path');

app.disableHardwareAcceleration();

const PAGE = `<!doctype html><meta charset=utf-8><title>passkey test</title><body>
<script>
(async () => {
  const out = { pkc: typeof window.PublicKeyCredential, cond: null, get: null, create: null };
  try {
    out.cond = await PublicKeyCredential.isConditionalMediationAvailable();
  } catch (e) { out.cond = 'threw:' + e.name; }
  try {
    await navigator.credentials.get({ publicKey: { challenge: new Uint8Array([1,2,3]).buffer } });
    out.get = 'resolved';
  } catch (e) { out.get = e.name; }
  try {
    await navigator.credentials.create({ publicKey: {
      challenge: new Uint8Array([1,2,3]).buffer,
      rp: { name: 'test' },
      user: { id: new Uint8Array([1]).buffer, name: 'a', displayName: 'a' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
    } });
    out.create = 'resolved';
  } catch (e) { out.create = e.name; }
  window.__passkeyTest = out;
})();
<\/script>`;

const blocked = [];
ipcMain.on('popup:passkey-blocked', (_e, what) => blocked.push(String(what)));

app.whenReady().then(async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));

  const win = new BrowserWindow({
    show: false,
    webPreferences: { preload: path.join(__dirname, '..', 'popup-preload.js') },
  });
  await win.loadURL(`http://127.0.0.1:${server.address().port}/`);

  let out = null;
  for (let i = 0; i < 40 && !out; i++) {
    await new Promise((r) => setTimeout(r, 50));
    out = await win.webContents
      .executeJavaScript('window.__passkeyTest || null')
      .catch(() => null);
  }

  console.log('page  :', JSON.stringify(out));
  console.log('ipc   :', JSON.stringify(blocked));
  const ok =
    out &&
    out.cond === false &&
    out.get === 'NotAllowedError' &&
    out.create === 'NotAllowedError' &&
    blocked.includes('get') &&
    blocked.includes('create');
  console.log(ok ? 'RESULT: passkey suppressed' : 'RESULT: NOT suppressed');
  server.close();
  app.exit(ok ? 0 : 1);
});
