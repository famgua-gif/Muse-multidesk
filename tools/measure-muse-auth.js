'use strict';
// Where does muse.ai actually send a browser that wants an account?
// Reads the landing shell and follows every auth-ish link it mentions, so the
// answer comes from the site instead of from a guess.
//   node tools/measure-muse-auth.js US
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
    console.log(`[core] ${cc}: no verified exit`);
    await hub.stopAll();
    process.exit(1);
  }
  console.log(`[core] ${cc} verified ${hit.ip}`);
  const up = hub.core(cc).up;

  const raw = await tlsGetVia(up, 'muse.ai', '/', 12000).catch(() => '');
  const html = String(raw);
  const i = html.indexOf('\r\n\r\n');
  const body = i < 0 ? html : html.slice(i + 4);
  console.log(`[shell] ${body.length} bytes`);

  const urls = new Set();
  for (const m of body.matchAll(/https?:\/\/[a-z0-9.\-]+(?:\/[^"'<>\s)]*)?/gi)) {
    const u = m[0].replace(/\\u0026/g, '&').replace(/\\\//g, '/');
    if (/google|apple|auth|login|signup|sign-in|oauth|account|app\.muse|clerk|auth0|supabase|firebase/i.test(u)) urls.add(u);
  }
  console.log('\n[auth urls in shell]');
  for (const u of [...urls].slice(0, 25)) console.log('  ' + u.slice(0, 160));

  const scripts = [...body.matchAll(/src="([^"]+\.js[^"]*)"/g)].map((m) => m[1]);
  console.log(`\n[scripts] ${scripts.length}`);
  for (const s of scripts.slice(0, 8)) console.log('  ' + s.slice(0, 140));

  // The sign-in widget usually lives in the main bundle.
  const main = scripts.find((s) => /main|index|app|_next/i.test(s)) || scripts[0];
  if (main) {
    const p = main.startsWith('http') ? new URL(main) : new URL(main, 'https://muse.ai');
    const js = await tlsGetVia(up, p.hostname, p.pathname + p.search, 15000).catch(() => '');
    const text = String(js);
    const cut = text.indexOf('\r\n\r\n');
    const jsBody = cut < 0 ? text : text.slice(cut + 4);
    console.log(`\n[bundle] ${p.pathname} ${jsBody.length} bytes`);
    const hits = new Set();
    for (const m of jsBody.matchAll(/["'`]([^"'`\s]{0,80}(?:google|apple|oauth|signin|sign-in|signup|auth\/)[^"'`\s]{0,80})["'`]/gi)) {
      hits.add(m[1]);
    }
    for (const h of [...hits].slice(0, 30)) console.log('  ' + h.slice(0, 150));
  }

  await hub.stopAll();
  process.exit(0);
})().catch((e) => {
  console.error('[auth] error', e);
  process.exit(1);
});
