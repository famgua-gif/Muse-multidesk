'use strict';
// Offline check of the session-import half: snapshot file round-trip, summary
// shape, cookie handoff against a fake session, and the generated preload
// (including the localStorage seed block) actually being valid JS.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const sync = require('../src/sessionimport');
const { buildSource } = require('../src/fingerprint');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-test-'));
const snap = {
  browser: 'brave',
  browserName: 'Brave',
  profile: 'Default',
  harvestedAt: new Date().toISOString(),
  userAgent: 'Chrome/159',
  cookies: [
    { url: 'https://muse.ai/', name: 'sid', value: 'abc', domain: '.muse.ai', path: '/', secure: true },
    { url: 'https://google.com/', name: 'SID', value: 'zzz', domain: '.google.com', path: '/', secure: true },
    { url: 'https://muse.ai/', name: '__bad', value: 'x', domain: '.muse.ai', path: '/' },
  ],
  storage: { 'https://muse.ai': { token: 'one', theme: 'dark' } },
};

sync.save(tmp, 7, snap);
const back = sync.load(tmp, 7);
assert(back && back.cookies.length === 3, 'snapshot round-trip');

const sum = sync.summary(back);
assert(sum.cookies === 3, 'summary cookie count');
assert(sum.domains.find((d) => d.domain === 'muse.ai').count === 2, 'summary domain grouping');
assert(sum.origins.length === 1, 'summary origins');

// Fake session: refuse one cookie to prove failures are counted, not thrown.
const seen = [];
const fakeSes = {
  cookies: {
    set: async (c) => {
      if (c.name === '__bad') throw new Error('rejected by store');
      seen.push(c);
    },
  },
};

(async () => {
  const report = await sync.apply(tmp, 9, fakeSes, back);
  assert(report.ok, 'apply ok');
  assert(report.cookies.set === 2, `2 set, got ${report.cookies.set}`);
  assert(report.cookies.failed === 1, `1 failed, got ${report.cookies.failed}`);
  assert(seen.length === 2, 'fake session saw 2');
  assert(sync.load(tmp, 9), 'apply persisted the snapshot');

  const src = buildSource({
    timezone: 'America/Toronto',
    locale: 'en-CA',
    languages: ['en-CA', 'en'],
    storage: sync.storageOf(back),
  });
  assert(/SEED = \{"https:\/\/muse\.ai"/.test(src), 'preload carries the seed');
  assert(/en-CA/.test(src) && /America\/Toronto/.test(src), 'preload still carries the region patch');
  const { execFileSync } = require('child_process');
  const probe = path.join(tmp, 'probe.js');
  fs.writeFileSync(probe, src);
  execFileSync(process.execPath, ['--check', probe], { stdio: 'pipe' });

  // No seed key -> SEED is an empty object, block short-circuits.
  const plain = buildSource({ timezone: 'UTC', locale: 'en-US', languages: ['en-US'], storage: null });
  assert(/SEED = \{\};/.test(plain), 'empty seed when nothing synced');

  assert(sync.remove(tmp, 7) === true, 'remove works');
  assert(sync.load(tmp, 7) === null, 'gone after remove');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('session-import checks passed');
})().catch((e) => {
  console.error('FAIL', e.message);
  process.exit(1);
});
