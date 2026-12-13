'use strict';
// Scratch: dump every cookie domain the harvest sees, unfiltered.
const { harvest } = require('../src/browsersync');

(async () => {
  const snap = await harvest({ browserId: 'brave', profile: 'Default', domains: null, origins: [] });
  const hosts = new Map();
  for (const c of snap.cookies) hosts.set(c.domain, (hosts.get(c.domain) || 0) + 1);
  console.log('cookies:', snap.cookies.length, 'domains:', hosts.size);
  for (const [h, n] of [...hosts].sort((a, b) => b[1] - a[1])) console.log(String(n).padStart(4), h);
})().catch((e) => {
  console.error(e.code || 'ERR', e.message);
  process.exit(1);
});

