'use strict';
// Two things have to be true at once:
//   1. an account nobody chose anything for must not leave from the real IP
//   2. an account where the user said "no proxy" must actually stay unproxied
// The first is a gap, the second is a decision. `regionPicked` is what tells
// them apart.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../src/store');

const tmp = path.join(os.tmpdir(), `muse-store-${Date.now()}.json`);
fs.writeFileSync(tmp, JSON.stringify({
  settings: {},
  accounts: [
    // legacy: no region key at all, never touched -> a gap
    { id: 1, name: 'Muse1', tag: '', avatar: { type: 'text', value: 'Mu' }, proxy: '', proxyEnc: '' },
    // region says direct but nobody picked it -> also a gap
    { id: 2, name: 'muse4', tag: '', avatar: { type: 'text', value: 'mu' }, proxy: '', proxyEnc: '', region: 'direct', strict: true },
    // the user picked "no proxy" -> a decision, stays unproxied
    { id: 3, name: 'noproxy', tag: '', avatar: { type: 'text', value: 'no' }, proxy: '', proxyEnc: '', region: 'direct', regionPicked: true },
    // manual proxy wins over everything
    { id: 4, name: 'manual', tag: '', avatar: { type: 'text', value: 'ma' }, proxy: '1.2.3.4:1080', proxyEnc: '', region: 'direct' },
    // already lives in a country
    { id: 5, name: 'backed', tag: '', avatar: { type: 'text', value: 'ba' }, proxy: '', proxyEnc: '', region: 'de' },
  ],
}, null, 2));

const store = createStore(tmp, null);
let fail = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
};

const before = store.list();
check('legacy no-region needs exit', before.find((a) => a.id === 1).needsExit, true);
check('untouched direct needs exit', before.find((a) => a.id === 2).needsExit, true);
check('user-picked no-proxy is respected', before.find((a) => a.id === 3).needsExit, false);
check('manual proxy kept', before.find((a) => a.id === 4).needsExit, false);
check('already regional kept', before.find((a) => a.id === 5).needsExit, false);

const done = store.fillMissingRegions(() => 'nl', () => false);
check('filled count', done.length, 2);
const after = store.list();
check('legacy got region', after.find((a) => a.id === 1).region, 'nl');
check('untouched direct got region', after.find((a) => a.id === 2).region, 'nl');
check('picked no-proxy untouched', after.find((a) => a.id === 3).region, 'direct');
check('nothing left needing exit', after.filter((a) => a.needsExit).length, 0);

// A new account created with "no proxy" is a decision, not a gap.
const off = store.add('offgrid', { region: 'direct', picked: true });
check('new account can be unproxied', store.get(off.id).needsExit, false);
check('unproxied account survives a fill', (store.fillMissingRegions(() => 'de'), store.get(off.id).region), 'direct');

// ...but an auto-picked country stays replaceable when it measures dead.
const fresh = store.add('autoau', { region: 'au', picked: false });
store.fillMissingRegions(() => 'de', (cc) => cc === 'au');
check('auto dead country replaced', store.get(fresh.id).region, 'de');

// A country the user picked by hand is kept even when it measures dead.
store.update(2, { region: 'au' });
check('picked country kept', store.get(2).needsExit, false);
check('picked dead country kept', store.get(2).region, 'au');

// Turning an account back to no-proxy from the Edit modal must stick.
store.update(2, { region: 'direct' });
check('edit back to no proxy sticks', store.get(2).region, 'direct');
check('edit back to no proxy needs no exit', store.get(2).needsExit, false);

// Automation path ignores the user's pick; only explicit assignment uses it.
store.assignRegion(5, 'se');
check('assignRegion', store.get(5).region, 'se');
check('assignRegion keeps it replaceable', (store.fillMissingRegions(() => 'gb', (cc) => cc === 'se'), store.get(5).region), 'gb');

const saved = JSON.parse(fs.readFileSync(tmp, 'utf8'));
check('persisted auto fill', saved.accounts.find((a) => a.id === 1).region, 'nl');
check('persisted user choice', saved.accounts.find((a) => a.id === 3).regionPicked, true);

try { fs.unlinkSync(tmp); } catch {}
console.log(fail ? `\n${fail} failed` : '\nall store checks passed');
process.exit(fail ? 1 : 0);
