'use strict';
// Proves the new-account country picker actually behaves: random when nothing
// is known, weighted toward live exits when something is, spreading out when a
// country is already crowded, and never emitting `direct`.
const assert = require('node:assert');
const { pickSignupRegion, signupRegions, REGIONS } = require('./regions');

const N = 20000;
const tally = (fn) => {
  const out = {};
  for (let i = 0; i < N; i++) {
    const id = pickSignupRegion(fn()).id;
    out[id] = (out[id] || 0) + 1;
  }
  return out;
};
const pct = (t) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, +((v / N) * 100).toFixed(1)]));

let failed = 0;
const check = (name, cond, detail) => {
  if (cond) console.log(`PASS  ${name.padEnd(22)} ${detail}`);
  else { failed++; console.log(`FAIL  ${name.padEnd(22)} ${detail}`); }
};

// 1. cold start: no pool data at all -> every signup country reachable, never direct
const cold = tally(() => ({}));
check('cold spread', Object.keys(cold).length === signupRegions().length,
  `${Object.keys(cold).length}/${signupRegions().length} countries hit`);
check('no direct', !cold.direct, 'never picks direct');

// 2. a live country must dominate
const warm = pct(tally(() => ({
  entries: (cc) => (cc === 'DE' ? 6 : 0),
  fresh: (cc) => cc === 'DE',
})));
check('live exit wins', warm.de >= 60, `DE ${warm.de}% vs ${warm.us}% US`);

// 3. thin pools stay rarer than deep ones when both have the same exits
const thin = tally(() => ({ entries: () => 2, fresh: () => true }));
const thinPct = +(thin.jp / N * 100).toFixed(1);
const deepPct = +(thin.de / N * 100).toFixed(1);
check('thin suppressed', thinPct < deepPct / 2, `JP ${thinPct}% < DE ${deepPct}%`);

// 4. crowding one country pushes the next account elsewhere
const crowded = pct(tally(() => ({ used: (id) => (id === 'us' ? 6 : 0) })));
check('spreads out', crowded.us < 5, `US only ${crowded.us}% when 6 accounts already there`);

// 4b. bundled seeds alone (nothing verified yet) still beat a country with none
const seeded = pct(tally(() => ({ seeded: (cc) => (cc === 'NL' ? 4 : 0) })));
check('seeds tip the odds', seeded.nl > seeded.au * 2, `NL ${seeded.nl}% vs AU ${seeded.au}%`);

// 5. rand()==0 still returns a country, not undefined
check('edge rand=0', !!pickSignupRegion({ rand: () => 0 }).cc, 'deterministic floor works');
check('edge rand=1', !!pickSignupRegion({ rand: () => 1 }).cc, 'deterministic ceiling works');

// 6. every picked region is a complete fingerprint
const bad = signupRegions().filter((r) => !r.cc || !r.locale || !r.timezone || !r.acceptLanguage);
check('fingerprint complete', bad.length === 0, bad.length ? bad.map((r) => r.id).join(',') : 'cc+locale+tz+AL all set');

console.log(`\nspread (cold): ${JSON.stringify(pct(cold))}`);
console.log(failed ? `\n${failed} FAILED` : '\nall picker checks passed');
process.exit(failed ? 1 : 0);
