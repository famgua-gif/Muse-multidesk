'use strict';
// Legacy accounts had no region field: they opened on the real connection while
// the UI claimed nothing. This checks the migration and the auto-assign path.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../src/store');

const tmp = path.join(os.tmpdir(), `muse-store-${Date.now()}.json`);
fs.writeFileSync(tmp, JSON.stringify({
  accounts: [
    { id: 1, name: 'Muse1', tag: '', avatar: { type: 'text', value: 'Mu' }, proxy: '', proxyEnc: '' },
    { id: 2, name: 'muse4', tag: '', avatar: { type: 'text', value: 'mu' }, proxy: '', proxyEnc: '', region: 'direct', strict: true },
    { id: 3, name: 'picked', tag: '', avatar: { type: 'text', value: 'pi' }, proxy: '', proxyEnc: '', region: 'direct', regionPicked: true },
    { id: 4, name: 'manual', tag: '', avatar: { type: 'text', value: 'ma' }, proxy: '1.2.3.4:1080', proxyEnc: '', region: 'direct' },
    { id: 5, name: 'backed', tag: '', avatar: { type: 'text', value: 'ba' }, proxy: '', proxyEnc: '', region: 'de' },
  ],
  settings: {},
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
check('direct untouched needs exit', before.find((a) => a.id === 2).needsExit, true);
check('direct always needs exit', before.find((a) => a.id === 3).needsExit, true);
check('manual proxy kept', before.find((a) => a.id === 4).needsExit, false);
check('already regional kept', before.find((a) => a.id === 5).needsExit, false);

const done = store.fillMissingRegions(() => 'nl', () => false);
check('filled count', done.length, 3);
const after = store.list();
check('legacy got region', after.find((a) => a.id === 1).region, 'nl');
check('direct got region', after.find((a) => a.id === 2).region, 'nl');
check('explicit direct also filled', after.find((a) => a.id === 3).region, 'nl');
check('nothing left needing exit', after.filter((a) => a.needsExit).length, 0);

// A country the user picked is respected until it measures dead.
store.update(1, { region: 'au' });
check('picked country kept', store.get(1).needsExit, false);
check('picked dead country kept', store.fillMissingRegions(() => 'de', (cc) => cc === 'au').length, 0);

const saved = JSON.parse(fs.readFileSync(tmp, 'utf8'));
check('persisted', saved.accounts.find((a) => a.id === 2).region, 'nl');

store.assignRegion(2, 'se');
check('assignRegion', store.get(2).region, 'se');

// A country measured dead right now is swapped out, unless the user picked it.
store.update(3, { region: 'au' });        // explicit -> kept even if dead
check('user-picked dead country kept', store.get(3).region, 'au');
store.assignRegion(4, 'au');              // has a manual proxy: never touched
const freshAcc = store.add('autoau', { region: 'au' }); // auto-assigned, replaceable
store.fillMissingRegions(() => 'de', (cc) => cc === 'au');
check('manual-proxy account untouched', store.get(4).region, 'au');
check('auto dead country replaced', store.get(freshAcc.id).region, 'de');
check('user-picked dead country untouched', store.get(3).region, 'au');

try { fs.unlinkSync(tmp); } catch {}
console.log(fail ? `\n${fail} failed` : '\nall store checks passed');
process.exit(fail ? 1 : 0);
