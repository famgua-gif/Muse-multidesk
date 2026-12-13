'use strict';
// Diagnostic: what does a country's config set actually look like inside the core?
// Usage: node tools/inspect-cc.js NL
const path = require('node:path');
const os = require('node:os');
const { CoreHub } = require('../src/subhub');

const cc = String(process.argv[2] || 'NL').toUpperCase();

(async () => {
  const hub = new CoreHub({
    corePath: path.join(__dirname, 'singbox', 'sing-box.exe'),
    cacheFile: path.join(os.tmpdir(), 'muse-sub-cache.txt'),
    dataDir: path.join(os.tmpdir(), 'muse-core'),
    limitPerCC: 80,
    log: () => {},
  });
  await hub.load();

  const list = (hub.byCC.get(cc) || []).map((e) => (e && e.out) || e);
  console.log(`${cc} entries: ${list.length}`);
  const tally = {};
  for (const o of list) {
    const security = o.tls ? (o.tls.reality ? 'reality' : 'tls') : 'plain';
    const transport = (o.transport && o.transport.type) || 'tcp';
    const k = `${o.type}|${security}|${transport}`;
    tally[k] = (tally[k] || 0) + 1;
  }
  console.log(tally);
  const servers = new Set(list.map((o) => o.server));
  console.log(`unique servers: ${servers.size}`);
  console.log(`sample: ${[...servers].slice(0, 6).join(', ')}`);
  console.log(JSON.stringify(list.slice(0, 2)));
})();
