'use strict';
// Where the browser bridge lands, tested against the URLs the real flow produces.
//   node test/loginurl.test.js
const assert = require('node:assert');
const { returnUrl, isLoginUrl, LOGIN_HOSTS } = require('../src/loginurl');

let pass = 0;
function ok(name, fn) {
  fn();
  pass++;
  console.log(`  ok  ${name}`);
}

const enc = encodeURIComponent;

// The provider page the popup was sitting on right before Google.
const HANDLER =
  'https://elevenlabs.io/__/auth/handler?apiKey=AIzaFake&appName=%5BDEFAULT%5D' +
  '&authType=signInViaPopup' +
  '&redirectUrl=' +
  enc('https://elevenlabs.io/app/sign-in?redirect=' + enc('/app/oauth/authorize?response_type=code&client_id=f29'));

// The Google URL the handler redirects to.
function googleUrl(extra = {}) {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: '265222077342-m6.apps.googleusercontent.com',
    redirect_uri: 'https://elevenlabs.io/__/auth/handler',
    scope: 'openid email profile',
    state: 'st',
    dsh: 'S-1894386896:1797211461386240',
    ...extra,
  });
  return `https://accounts.google.com/o/oauth2/auth?${q.toString()}`;
}

ok('detects the IdPs it hands off', () => {
  assert.equal(isLoginUrl('https://accounts.google.com/o/oauth2/auth?x=1'), true);
  assert.equal(isLoginUrl('https://accounts.google.co.uk/signin'), true);
  assert.equal(isLoginUrl('https://elevenlabs.io/__/auth/handler'), false);
  assert.equal(isLoginUrl('not a url'), false);
  assert.ok(LOGIN_HOSTS.test('login.microsoftonline.com'));
});

ok('a provider redirectUrl wins over the IdP continue', () => {
  const landed = returnUrl(googleUrl({ continue: 'https://elevenlabs.io/__/auth/handler' }), HANDLER);
  assert.ok(landed.startsWith('https://elevenlabs.io/app/sign-in?redirect='), landed);
  assert.ok(!/accounts\.google\./.test(landed), 'must not bounce back to Google');
});

ok('falls back to the IdP continue when nothing else is known', () => {
  const landed = returnUrl(googleUrl({ continue: 'https://elevenlabs.io/app/oauth/authorize?x=1' }), '');
  assert.equal(landed, 'https://elevenlabs.io/app/oauth/authorize?x=1');
});

ok('never returns a login host', () => {
  const landed = returnUrl(
    googleUrl({ continue: 'https://accounts.google.com/v3/signin/identifier' }),
    'https://accounts.google.com/o/oauth2/auth?continue=1'
  );
  assert.ok(!isLoginUrl(landed), `landed on ${landed}`);
});

ok('non-IdP input is left exactly as it was', () => {
  const url = 'https://elevenlabs.io/app/sign-in?redirect=%2Fapp';
  assert.equal(returnUrl(url, HANDLER), url);
});

ok('nothing usable named -> the provider origin, never the IdP url', () => {
  assert.equal(returnUrl(googleUrl(), ''), 'https://elevenlabs.io/');
});

ok('non-https candidates are refused', () => {
  const url = googleUrl({ continue: 'http://elevenlabs.io/app/sign-in' });
  assert.equal(returnUrl(url, ''), 'https://elevenlabs.io/');
});

ok('the provider popup handler is recognised as a login popup', () => {
  const { isAuthPopupUrl } = require('../src/loginurl');
  assert.equal(isAuthPopupUrl(HANDLER), true);
  assert.equal(isAuthPopupUrl('https://elevenlabs.io/app/sign-in'), false);
  assert.equal(isAuthPopupUrl('about:blank'), false);
  assert.equal(isAuthPopupUrl('not a url'), false);
});

ok('a handler handed over directly lands on its redirectUrl, not the handler', () => {
  const landed = returnUrl(HANDLER, 'https://elevenlabs.io/app/sign-in');
  assert.ok(landed.startsWith('https://elevenlabs.io/app/sign-in?redirect='), landed);
  assert.ok(!/__\/auth\/handler/.test(landed), landed);
});

ok('Facebook and Meta sign-in popups are recognised as login popups', () => {
  const { isAuthPopupUrl } = require('../src/loginurl');
  const fb = 'https://www.facebook.com/v19.0/dialog/oauth?client_id=1&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb&state=x';
  assert.equal(isLoginUrl(fb), true);
  assert.equal(isAuthPopupUrl(fb), true);
  assert.equal(isLoginUrl('https://www.facebook.com/login.php?next=x'), true);
  assert.equal(isLoginUrl('https://accounts.meta.com/login'), true);
  // A plain Facebook page in a popup is not a sign-in.
  assert.equal(isLoginUrl('https://www.facebook.com/museai/photos'), false);
  assert.equal(isAuthPopupUrl('https://www.facebook.com/museai/photos'), false);
});

ok('a Facebook dialog URL is handed to the browser as-is', () => {
  const fb = 'https://www.facebook.com/v19.0/dialog/oauth?client_id=1&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb&state=x';
  assert.equal(returnUrl(fb, 'https://muse.ai/'), fb);
});

console.log(`\nRESULT: loginurl ${pass}/11`);
