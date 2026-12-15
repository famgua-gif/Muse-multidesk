'use strict';
// "Is the user signed in yet?" tested against the cookie names a real jar holds.
//   node test/authcookies.test.js
const assert = require('node:assert');
const { isAuthCookie, signature, namesOf } = require('../src/authcookies');

let pass = 0;
function ok(name, fn) {
  fn();
  pass++;
  console.log(`  ok  ${name}`);
}

const cookie = (domain, name, value = 'v') => ({ domain, name, value, path: '/', secure: true });

// Everything a fresh, signed-out elevenlabs page drops on load. Any of these
// ending the wait is the bug this file guards.
const NOISE = [
  [' .try.elevenlabs.io', '__cf_bm'],
  ['.elevenlabs.io', '_ga'],
  ['.elevenlabs.io', '_ga_82RG1PXYVW'],
  ['.elevenlabs.io', '_gcl_au'],
  ['.elevenlabs.io', '_fbp'],
  ['.elevenlabs.io', '_twpid'],
  ['.elevenlabs.io', 'CookieConsent'],
  ['.elevenlabs.io', 'GCLB'],
  ['.elevenlabs.io', 'wcs_bt'],
  ['.elevenlabs.io', '_ttp'],
  ['.elevenlabs.io', '_tt_enable_cookie'],
  ['.elevenlabs.io', '_uetsid'],
  ['.elevenlabs.io', '_uetvid'],
  ['.elevenlabs.io', '_rdt_uuid'],
  ['.elevenlabs.io', 'dynamic-env-variables'],
  ['.elevenlabs.io', 'ph_phc_KQDh5IkRcTsPOoUtwmVxoATdOqNYCo0vTdwE77aNOQv_posthog'],
  ['.elevenlabs.io', 'ttcsid'],
  ['.elevenlabs.io', '__ps_did'],
  ['.elevenlabs.io', 'claydar_device_id'],
  ['.elevenlabs.io', '__stripe_mid'],
  ['.muse.ai', 'datr'],
  ['.muse.ai', 'dpr'],
  ['.muse.ai', 'theme'],
  ['.muse.ai', 'layout_state'],
  ['.muse.ai', 'wd'],
  ['.muse.ai', '_fbp'],
  ['accounts.google.com', 'OTZ'],
  ['.google.com', 'NID'],
  ['www.google.com', '_GRECAPTCHA'],
];

const SESSION = [
  ['.muse.ai', 'hatch_sess'],
  ['.muse.ai', 'hatch_gw'],
  ['.muse.ai', 'hatch_vml'],
  ['.muse.ai', 'hatch_native_auth_device'],
  ['muse.ai', '__Host-hatch_one_tap'],
  ['.elevenlabs.io', '__sec__token'],
  ['.elevenlabs.io', 'sequelSessionId'],
  ['.elevenlabs.io', 'sequelUserId'],
  ['.elevenlabs.io', '__sec__cid'],
  ['elevenlabs.io', '__sec_token'],
];

ok('noise cookies never count as a session', () => {
  for (const [domain, name] of NOISE) {
    assert.equal(isAuthCookie(cookie(domain.trim(), name)), false, `${name} must not count`);
  }
});

ok('real session cookies do count', () => {
  for (const [domain, name] of SESSION) {
    assert.equal(isAuthCookie(cookie(domain, name)), true, `${name} must count`);
  }
});

ok('a session cookie on an unrelated host does not count', () => {
  assert.equal(isAuthCookie(cookie('.evil.example', 'hatch_sess')), false);
  assert.equal(isAuthCookie(cookie('.elevenlabs.io.evil.example', 'hatch_sess')), false);
});

ok('an emptied cookie is a deletion, not a login', () => {
  assert.equal(isAuthCookie(cookie('.muse.ai', 'hatch_sess', '')), false);
  assert.equal(isAuthCookie({ domain: '.muse.ai', name: 'hatch_sess' }), false);
});

ok('a jar of only noise has an empty signature', () => {
  const jar = NOISE.map(([d, n]) => cookie(d.trim(), n));
  assert.equal(signature(jar), '');
  assert.deepEqual(namesOf(jar), []);
});

// The exact failing run: brand new profile, page load, twelve seconds in.
ok('a fresh profile load cannot be mistaken for a finished login', () => {
  const before = NOISE.map(([d, n]) => cookie(d.trim(), n));
  assert.equal(signature(before), '', 'nothing to pull');
});

ok('the same jar polled twice produces the same signature', () => {
  const jar = NOISE.map(([d, n]) => cookie(d.trim(), n)).concat([cookie('.muse.ai', 'hatch_sess', 'a')]);
  assert.equal(signature(jar), signature(jar.map((c) => ({ ...c }))));
});

ok('a rewritten session changes the signature', () => {
  const one = [cookie('.muse.ai', 'hatch_sess', 'a')];
  const two = [cookie('.muse.ai', 'hatch_sess', 'b')];
  assert.notEqual(signature(one), signature(two));
});

ok('signature ignores ordering', () => {
  const a = [cookie('.muse.ai', 'hatch_sess', 'a'), cookie('.elevenlabs.io', 'sequelSessionId', 'b')];
  assert.equal(signature(a), signature([...a].reverse()));
});

ok('a muse login alone is a pullable session', () => {
  const jar = NOISE.map(([d, n]) => cookie(d.trim(), n)).concat([cookie('.muse.ai', 'hatch_sess', 'x')]);
  assert.ok(signature(jar).includes('hatch_sess'));
  assert.deepEqual(namesOf(jar), ['hatch_sess']);
});

ok('an elevenlabs login alone is a pullable session', () => {
  const jar = NOISE.map(([d, n]) => cookie(d.trim(), n)).concat([cookie('.elevenlabs.io', '__sec__token', 'x')]);
  assert.deepEqual(namesOf(jar), ['__sec__token']);
});

console.log(`\nRESULT: authcookies ${pass}/11`);
