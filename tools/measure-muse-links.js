'use strict';
// Reads muse.ai landing HTML and prints its links plus any sign-in call to
// action, so the signup entry point comes from the site itself.
//   node tools/measure-muse-links.js US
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
  const up = hub.core(cc).up;

  for (const url of ['/', '/signup', '/login', '/pricing']) {
    const raw = await tlsGetVia(up, 'muse.ai', url, 12000).catch(() => '');
    const text = String(raw);
    const cut = text.indexOf('\r\n\r\n');
    const body = cut < 0 ? text : text.slice(cut + 4);
    const links = [...new Set([...body.matchAll(/href="([^"]+)"/g)].map((m) => m[1]))];
    const ctas = [...new Set(
      [...body.matchAll(/[>"](sign ?up|sign ?in|log ?in|create an? account|get started|try (?:it )?free)[<"]/gi)].map((m) => m[1].toLowerCase()),
    )];
    console.log(`\n[${url}] ${body.length} bytes`);
    console.log('  links: ' + (links.slice(0, 14).join(' | ') || '(none)'));
    console.log('  cta:   ' + (ctas.join(', ') || '(none)'));
  }

  await hub.stopAll();
  process.exit(0);
})().catch((e) => {
  console.error('[links] error', e);
  process.exit(1);
});
