'use strict';
// Does a Chromium switch actually remove WebAuthn from the page?
//
// Google falls back to password when `PublicKeyCredential` is missing, so a
// switch that hides it turns "insert your security key" into a plain login.
// Unknown --disable-features names are ignored silently, which is why this
// probes instead of trusting the flag name.
//
//   npx electron tools/webauthn-probe.js
//   npx electron tools/webauthn-probe.js --disable-features=WebAuthentication
//
// 127.0.0.1 counts as a secure context, so a plain HTTP server is enough for
// navigator.credentials to exist when it is not disabled.
const { app, BrowserWindow } = require('electron');
const http = require('node:http');

const flags = process.argv.slice(2).filter((a) => a.startsWith('--'));
for (const f of flags) {
  const body = f.slice(2);
  const eq = body.indexOf('=');
  if (eq === -1) app.commandLine.appendSwitch(body);
  else app.commandLine.appendSwitch(body.slice(0, eq), body.slice(eq + 1));
}
app.disableHardwareAcceleration();

const PAGE = '<!doctype html><meta charset=utf-8><title>probe</title><body>probe</body>';

app.whenReady().then(async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  let result = 'load failed';
  try {
    await win.loadURL(`http://127.0.0.1:${port}/`);
    result = await win.webContents.executeJavaScript(
      `JSON.stringify({
         secure: window.isSecureContext,
         pkc: typeof window.PublicKeyCredential,
         cred: typeof navigator.credentials,
         create: typeof (navigator.credentials && navigator.credentials.create),
       })`
    );
  } catch (e) {
    result = 'error: ' + e.message;
  }
  console.log((flags.join(' ') || '(baseline)') + ' -> ' + result);
  server.close();
  app.exit(0);
});
