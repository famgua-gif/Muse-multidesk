'use strict';
// Where a sign-in that started inside the app should continue inside a real
// browser.
//
// Google refuses its own OAuth flow inside an embedded browser, so the login has
// to be replayed in Brave/Chrome with the account's cookies already in it. That
// replay cannot use Google's URL: the URL carries a `dsh` token minted for the
// popup that asked for it, and Google answers "this browser or app may not be
// secure" for any other client.
//
// What survives the move is the *provider's* own entry page. Firebase's auth
// handler, the thing that opens the popup, carries `redirectUrl`; Google carries
// `continue`. Both name where the flow would have gone after a successful login.
// Landing there makes the provider mint a fresh sign-in for this browser, and
// because the account's session cookies are already in the bridge profile the
// handshake can finish without a password at all.

const LOGIN_HOSTS = /^(accounts\.google\.[a-z.]+|accounts\.youtube\.com|appleid\.apple\.com|login\.microsoftonline\.com|accounts\.meta\.com)$/i;

// Facebook/Meta opens its login as a Meta dialog on a regular www/m subdomain
// rather than on a dedicated accounts host, so the host alone cannot decide:
// a plain facebook.com page in a popup is not a sign-in, but the OAuth/login
// dialog is. These are the paths the dialog and its recovery branches use.
const FACEBOOK_HOSTS = /^(?:[a-z0-9-]+\.)?facebook\.com$/i;
const FACEBOOK_LOGIN_PATH = /^\/(?:v\d+\.\d+\/dialog\/oauth|dialog\/oauth|login(?:\.php)?\/?|r\.php|checkpoint|recover|oauth|platform\/dialog\/oauth)/i;

function isLoginUrl(url) {
  try {
    const u = new URL(url);
    if (LOGIN_HOSTS.test(u.hostname)) return true;
    if (FACEBOOK_HOSTS.test(u.hostname) && FACEBOOK_LOGIN_PATH.test(u.pathname)) return true;
    return false;
  } catch {
    return false;
  }
}

// Firebase's auth handler is the page that opens the sign-in popup. It lives on
// the provider's own host (elevenlabs.io/__/auth/handler) rather than on an IdP,
// so isLoginUrl does not see it - but it is the very first thing the popup loads.
// Letting it through means an in-app window exists for a second or two before
// the redirect to Google arrives, and when the redirect never fires the window
// just sits there. Treat it as the start of the login and hand it off at once.
function isAuthPopupUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    if (isProviderHandlerUrl(url)) return true;
    // Meta's OAuth dialog: the sign-in page for "connect Facebook" integrations.
    if (FACEBOOK_HOSTS.test(u.hostname) && FACEBOOK_LOGIN_PATH.test(u.pathname)) return true;
    return false;
  } catch {
    return false;
  }
}

// The provider's own popup shim (Firebase auth handler). It carries redirectUrl
// naming where the flow was headed, which is what returnUrl() rewrites to.
// Meta's OAuth dialog is a real provider page and must be opened as-is.
function isProviderHandlerUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    if (u.pathname === '/__/auth/handler') return true;
    return u.searchParams.get('authType') === 'signInViaPopup';
  } catch {
    return false;
  }
}

// Parameters that describe "where to go afterwards", in the order they are worth
// trusting. `redirectUrl` is the provider's own page; `continue` is Google's.
const RETURN_PARAMS = ['redirectUrl', 'continueUrl', 'continue', 'next'];

function returnUrl(idpUrl, fromUrl) {
  let idp;
  try {
    idp = new URL(idpUrl);
  } catch {
    return idpUrl;
  }
  if (!/^accounts\.google\./i.test(idp.hostname)) {
    // Handed over straight from the provider's popup handler: the redirectUrl
    // it carries is the page the flow would have resumed on after sign-in.
    // Google carries the account cookies' path through the handler, not this
    // URL, so landing here directly would just show the handler in a real
    // browser. Prefer redirectUrl; the handler's own host is the fallback.
    if (isProviderHandlerUrl(idpUrl)) {
      for (const key of RETURN_PARAMS) {
        const value = idp.searchParams.get(key);
        if (!value) continue;
        let target;
        try {
          target = new URL(value, idp);
        } catch {
          continue;
        }
        if (target.protocol !== 'https:') continue;
        if (isLoginUrl(target.toString())) continue;
        return target.toString();
      }
      return idp.origin + '/';
    }
    return idpUrl;
  }

  const candidates = [];

  // The handler page we were on a moment before the redirect.
  if (fromUrl) {
    try {
      const from = new URL(fromUrl);
      for (const key of RETURN_PARAMS) {
        const value = from.searchParams.get(key);
        if (value) candidates.push(value);
      }
    } catch {}
  }

  // Google's own copy, when the handler had nothing usable.
  for (const key of RETURN_PARAMS) {
    const value = idp.searchParams.get(key);
    if (value) candidates.push(value);
  }

  for (const raw of candidates) {
    let target;
    try {
      target = new URL(raw, idp);
    } catch {
      continue;
    }
    if (target.protocol !== 'https:') continue;
    // Bouncing straight back into the IdP is exactly what we are escaping.
    if (isLoginUrl(target.toString())) continue;
    return target.toString();
  }

  // Nothing usable was named. Land on the provider's front door instead of
  // replaying the IdP URL: the bare origin always mints a fresh sign-in for this
  // browser, which is the whole point of the move.
  const origin = providerOrigin(idp, fromUrl);
  if (origin) return origin;

  return idpUrl;
}

// The provider behind the flow, read from `redirect_uri` first (it names the
// provider's own callback), then from the page the popup was on.
function providerOrigin(idp, fromUrl) {
  const sources = [];
  const redirectUri = idp.searchParams.get('redirect_uri');
  if (redirectUri) sources.push(redirectUri);
  if (fromUrl) sources.push(fromUrl);

  for (const raw of sources) {
    let u;
    try {
      u = new URL(raw, idp);
    } catch {
      continue;
    }
    if (u.protocol !== 'https:') continue;
    if (isLoginUrl(u.toString())) continue;
    if (!u.hostname) continue;
    return u.origin + '/';
  }
  return null;
}

module.exports = { LOGIN_HOSTS, RETURN_PARAMS, isLoginUrl, isAuthPopupUrl, isProviderHandlerUrl, returnUrl, providerOrigin };
