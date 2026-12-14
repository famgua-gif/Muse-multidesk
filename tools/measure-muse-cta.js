'use strict';
// Dumps the part of the muse.ai landing page around its "log in" call to action,
// so the destination of the sign-in link is read from the markup.
//   node tools/measure-muse-cta.js US
const path = require('node:path');
const os = require('node:os');
const { CoreHub } = require('../src/subhub');
const { tlsGetVia } = require('../src/probe');

const cc = String(process.argv[2] || 'US').toUpperCase();

(async () => {
  const hub = new CoreHub({
    corePath: path.join(__dirname, 'singbox', 'sing-box.exe'),
    cacheFile: path.join(process.env.APPDATA || os.homedir(), 'muse-launcher-desktop', 'subs.txt'),
    dataDir: path.join(os.tmpdir(), 'muse-measure'),
    limitPerCC: 80,
  });
  await hub.load();
  const hit = await hub.verify(cc, { tries: 10, timeout: 6000, deadline: Date.now() + 30000 });
  if (!hit) {
    console.log('no verified exit');
    await hub.stopAll();
    process.exit(1);
  }
  const raw = await tlsGetVia(hub.core(cc).up, 'muse.ai', '/', 12000).catch(() => '');
  const text = String(raw);
  const cut = text.indexOf('\r\n\r\n');
  const body = cut < 0 ? text : text.slice(cut + 4);

  const i = body.toLowerCase().indexOf('log in');
  console.log(i < 0 ? '(log in not found)' : body.slice(Math.max(0, i - 700), i + 400).replace(/\s+/g, ' '));

  const forms = [...body.matchAll(/<form[\s\S]{0,400}?<\/form>/gi)].map((m) => m[0]);
  console.log(`\n[forms] ${forms.length}`);
  for (const f of forms.slice(0, 3)) console.log(f.replace(/\s+/g, ' ').slice(0, 400));

  await hub.stopAll();
  process.exit(0);
})().catch((e) => {
  console.error('[cta] error', e);
  process.exit(1);
});
